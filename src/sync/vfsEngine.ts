import { CONFLICT_COPY } from './tidy';
import { BaseEntry, emptyReport, HttpError, LocalEntry, LocalFS, SyncReport, SyncState } from './types';
import { sha256Hex, randomHex } from './crypto';
import {
	applyVfsDeltas,
	conflictCopyPath,
	emptyVfsState,
	newNodeId,
	normalizeVfsPath,
	planBlobGc,
	shouldCompactDeltas,
	VfsDelta,
	VfsNode,
	VfsSnapshot,
	VfsState,
} from './vfs';
import { VfsRemoteInventory, VfsRemoteStorage } from './secureRemote';
import { decodeText, isMergeable, merge2, merge3 } from './merge';
import {
	AuthError,
	EngineOptions,
	isNoSpace,
	LocalSpaceError,
	MassDeleteError,
	NetworkError,
	parentOf,
	QuotaError,
	unsafeName,
} from './engine';

const enc = (s: string) => new TextEncoder().encode(s).buffer;
const MAX_BASE = 1024 * 1024;
const depth = (p: string) => (p === '' ? 0 : p.split('/').length);
const isUnder = (p: string, folder: string) => p === folder || p.startsWith(folder + '/');

interface VfsLocalInfo {
	entry: LocalEntry;
	sha256?: string;
}

type VfsAction =
	| { kind: 'mkdir-remote'; path: string }
	| { kind: 'mkdir-local'; path: string; node: VfsNode }
	| { kind: 'link'; path: string; node: VfsNode; local: VfsLocalInfo }
	| { kind: 'upload-new'; path: string; local: VfsLocalInfo; existingNode?: VfsNode }
	| { kind: 'upload-update'; path: string; node: VfsNode; local: VfsLocalInfo }
	| { kind: 'download'; path: string; node: VfsNode; local: VfsLocalInfo | null }
	| { kind: 'delete-remote'; path: string; node: VfsNode; isFolder: boolean }
	| { kind: 'delete-local'; path: string; local: VfsLocalInfo; node?: VfsNode; isFolder: boolean }
	| { kind: 'conflict'; path: string; node: VfsNode; local: VfsLocalInfo }
	| { kind: 'clash-rename'; path: string; node: VfsNode; local: VfsLocalInfo }
	| { kind: 'drop-base'; path: string }
	| { kind: 'touch-base'; path: string; local: VfsLocalInfo };

const isUpload = (a: VfsAction) => a.kind === 'upload-new' || a.kind === 'upload-update' || a.kind === 'conflict';

/**
 * Deterministic VFS synchronization engine for Protected Mode v2.
 * Uses immutable random-named ABX2 blobs + append-only per-device deltas.
 */
export class VfsSyncEngine {
	private report: SyncReport = emptyReport();
	private baseRollback: Map<string, BaseEntry | undefined> | null = null;
	private curInv: VfsRemoteInventory | null = null;

	constructor(
		public state: SyncState,
		private local: LocalFS,
		private remote: VfsRemoteStorage,
		private deviceId: string,
		private deviceTag: string,
		private opts: EngineOptions,
	) {}

	private markBaseRollback(p: string) {
		if (!this.baseRollback || this.baseRollback.has(p)) return;
		const cur = this.state.base[p];
		this.baseRollback.set(p, cur ? { ...cur } : undefined);
	}

	private async vaultLock<T>(fn: () => Promise<T>): Promise<T> {
		return this.opts.withVaultLock ? this.opts.withVaultLock(fn) : fn();
	}

	private log(msg: string) {
		this.opts.log?.(msg);
	}

	private wantsBase(path: string, size: number) {
		return !!this.opts.bases && size <= MAX_BASE && isMergeable(path);
	}

	private async remember(path: string, data: ArrayBuffer, sha256: string) {
		if (!this.wantsBase(path, data.byteLength)) return;
		const t = decodeText(data);
		if (t === null) return;
		try {
			await this.opts.bases!.put(sha256, t);
		} catch {
			/* optimization only */
		}
	}

	private async baseText(shaOrMd5?: string): Promise<string | null> {
		if (!shaOrMd5 || !this.opts.bases) return null;
		try {
			return await this.opts.bases.get(shaOrMd5);
		} catch {
			return null;
		}
	}

	private async hashLocal(entry: LocalEntry, force: boolean): Promise<VfsLocalInfo> {
		if (entry.isFolder) return { entry };
		const b = this.state.base[entry.path];
		if (!force && b && !b.isFolder && b.sha256 && b.mtime === entry.mtime && b.size === entry.size) {
			return { entry, sha256: b.sha256 };
		}
		const data = await this.local.read(entry.path);
		return { entry, sha256: await sha256Hex(data) };
	}

	private async localStillMatches(p: string, expected: VfsLocalInfo | null): Promise<boolean> {
		const now = await this.local.stat(p);
		if (!expected) return !now;
		if (!now) return false;
		if (now.isFolder || expected.entry.isFolder) return now.isFolder === expected.entry.isFolder;
		if (now.mtime === expected.entry.mtime && now.size === expected.entry.size) return true;
		const data = await this.local.read(p);
		return (await sha256Hex(data)) === expected.sha256;
	}

	private moveBase(from: string, to: string) {
		const base = this.state.base;
		const moves: [string, BaseEntry][] = [];
		for (const k of Object.keys(base)) {
			if (isUnder(k, from)) {
				moves.push([to + k.slice(from.length), base[k]]);
				delete base[k];
			}
		}
		for (const [k, v] of moves) base[k] = v;
	}

	private ensureBaseAncestors(path: string, nodesByPath: Map<string, VfsNode>) {
		let p = parentOf(path);
		while (p) {
			if (!this.state.base[p]) {
				const n = nodesByPath.get(p);
				if (n && n.kind === 'folder' && !n.deleted) {
					this.state.base[p] = { id: n.nodeId, nodeId: n.nodeId, isFolder: true };
				}
			}
			p = parentOf(p);
		}
	}

	private nextClock(vfs: { clock: number }): number {
		vfs.clock += 1;
		return vfs.clock;
	}

	private async ensureVfsFolder(
		path: string,
		vfs: { clock: number; nodes: Record<string, VfsNode> },
		byPath: Map<string, VfsNode>,
		outbound: Map<string, VfsNode>,
	): Promise<VfsNode | null> {
		const norm = normalizeVfsPath(path);
		if (!norm) return null;
		const existing = byPath.get(norm);
		if (existing && !existing.deleted && existing.kind === 'folder') return existing;
		const parent = parentOf(norm);
		if (parent) await this.ensureVfsFolder(parent, vfs, byPath, outbound);
		const now = Date.now();
		const clk = this.nextClock(vfs);
		const node: VfsNode = {
			nodeId: newNodeId(),
			kind: 'folder',
			path: norm,
			deleted: false,
			mtime: now,
			clock: clk,
			writer: this.deviceId,
			updatedAt: now,
			pathClock: clk,
			pathWriter: this.deviceId,
			contentClock: clk,
			contentWriter: this.deviceId,
		};
		vfs.nodes[node.nodeId] = node;
		byPath.set(norm, node);
		outbound.set(node.nodeId, node);
		this.markBaseRollback(norm);
		this.state.base[norm] = { id: node.nodeId, nodeId: node.nodeId, isFolder: true };
		return node;
	}

	async run(_dirty: Set<string>, full = true): Promise<SyncReport> {
		this.report = emptyReport();
		const root = await this.remote.ensureRoot(true);
		this.state.rootId = root.id;
		const inv: VfsRemoteInventory = await this.remote.scanInventory(root.id);
		this.curInv = inv;

		const vfs = JSON.parse(JSON.stringify(this.state.vfs ?? emptyVfsState(this.remote.vaultId))) as VfsState;
		const appliedSet = new Set(vfs.appliedDeltas);
		const outbound = new Map<string, VfsNode>();
		this.baseRollback = new Map();
		const savedPendingRenames = [...this.state.pendingRenames];
		let wroteOrNoOutbound = false;
		let wroteDelta = false;

		try {

		// 1. Apply newest snapshot if not seen yet
		if (inv.snapshots.length > 0) {
			const sortedSnaps = [...inv.snapshots].sort((a, b) => {
				const ta = Date.parse(a.createdTime ?? a.modifiedTime ?? '') || 0;
				const tb = Date.parse(b.createdTime ?? b.modifiedTime ?? '') || 0;
				return tb - ta || (a.name < b.name ? 1 : -1);
			});
			const newest = sortedSnaps[0];
			const expectedName = vfs.seenSnapId ? `snap_${vfs.seenSnapId}.abx` : '';
			if (newest.name !== expectedName) {
				const snap = await this.remote.readSnapshot(newest);
				const snapDelta: VfsDelta = {
					v: 2,
					deltaId: snap.snapId,
					deviceId: 'snapshot',
					seq: 0,
					createdAt: snap.createdAt,
					ops: Object.values(snap.nodes),
				};
				const res = applyVfsDeltas(vfs.nodes, [snapDelta]);
				vfs.nodes = res.nodes;
				vfs.clock = Math.max(vfs.clock, res.maxClock, snap.maxClock);
				vfs.seenSnapId = snap.snapId;
				for (const dName of snap.incorporatedDeltas) appliedSet.add(dName);
			}
		}

		// 2. Fetch and apply unseen deltas (bounded parallel pool for near-real-time speed)
		const newDeltaFiles = inv.deltas.filter((f) => !appliedSet.has(f.name));
		const fetchedDeltas: VfsDelta[] = [];
		const deltaPoolSize = Math.min(4, newDeltaFiles.length || 1);
		let deltaIdx = 0;
		const fetchWorker = async () => {
			while (deltaIdx < newDeltaFiles.length) {
				const df = newDeltaFiles[deltaIdx++];
				try {
					const d = await this.remote.readDelta(df);
					fetchedDeltas.push(d);
					appliedSet.add(df.name);
				} catch (e) {
					// Rethrow NetworkError/AuthError so we never run on partial VFS state (#214)
					if (e instanceof NetworkError || e instanceof AuthError) throw e;
					this.report.errors.push({ path: df.name, error: String((e as Error)?.message ?? e) });
				}
			}
		};
		await Promise.all(Array.from({ length: deltaPoolSize }, () => fetchWorker()));

		// Disaster recovery if metadata was wiped but blobs exist
		if (inv.snapshots.length === 0 && inv.deltas.length === 0 && inv.blobs.size > 0 && Object.keys(vfs.nodes).length === 0) {
			this.log('Metadata missing on cloud: reconstructing VFS from encrypted blobs');
			vfs.nodes = await this.remote.reconstructFromBlobs(inv.blobs);
		}

		if (fetchedDeltas.length > 0) {
			const merged = applyVfsDeltas(vfs.nodes, fetchedDeltas);
			vfs.nodes = merged.nodes;
			vfs.clock = Math.max(vfs.clock, merged.maxClock);
			for (const c of merged.collisions) {
				if (c.sameContent) {
					outbound.set(c.duplicate.nodeId, vfs.nodes[c.duplicate.nodeId]);
				} else if (isMergeable(c.path) && this.opts.conflictMode !== 'copy' && c.canonical.blobId && c.duplicate.blobId && (await this.mergeNodeCollision(c.canonical, c.duplicate, vfs, outbound))) {
					// merged cleanly
				} else {
					const renamed = conflictCopyPath(c.path, c.duplicate.writer, this.opts.conflictLabel ?? 'conflitto');
					const clk = this.nextClock(vfs);
					const updated: VfsNode = {
						...c.duplicate,
						path: renamed,
						clock: clk,
						pathClock: clk,
						pathWriter: this.deviceId,
						writer: this.deviceId,
						updatedAt: Date.now(),
					};
					vfs.nodes[updated.nodeId] = updated;
					outbound.set(updated.nodeId, updated);
					this.report.conflicts.push(renamed);
				}
			}
		}
		vfs.appliedDeltas = [...appliedSet];

		// 3. Apply pending local renames to VFS nodes
		if (this.state.pendingRenames.length > 0) {
			const pending = this.state.pendingRenames;
			this.state.pendingRenames = [];
			for (const r of pending) {
				const from = normalizeVfsPath(r.from);
				const to = normalizeVfsPath(r.to);
				const b = this.state.base[from];
				if (!b || !b.nodeId) continue;
				const node = vfs.nodes[b.nodeId];
				if (!node || node.deleted) continue;
				if (!from || !to || this.local.isIgnored(to)) continue;
				// Never silently overwrite an existing distinct live node at `to` (#216)
				const occupied = Object.values(vfs.nodes).some((n) => !n.deleted && n.path === to && n.nodeId !== node.nodeId);
				if (occupied) {
					this.report.retry.push(to);
					continue;
				}
				const now = Date.now();
				const clk = this.nextClock(vfs);
				const updated: VfsNode = {
					...node,
					path: to,
					clock: clk,
					pathClock: clk,
					pathWriter: this.deviceId,
					writer: this.deviceId,
					updatedAt: now,
				};
				vfs.nodes[updated.nodeId] = updated;
				outbound.set(updated.nodeId, updated);
				for (const k of Object.keys(this.state.base)) {
					if (isUnder(k, from)) {
						this.markBaseRollback(k);
						this.markBaseRollback(to + k.slice(from.length));
					}
				}
				this.moveBase(from, to);
				if (node.kind === 'folder') {
					for (const child of Object.values(vfs.nodes)) {
						if (!child.deleted && isUnder(child.path, from) && child.nodeId !== node.nodeId) {
							const cClk = this.nextClock(vfs);
							const newChild: VfsNode = {
								...child,
								path: to + child.path.slice(from.length),
								clock: cClk,
								pathClock: cClk,
								pathWriter: this.deviceId,
								writer: this.deviceId,
								updatedAt: now,
							};
							vfs.nodes[newChild.nodeId] = newChild;
							outbound.set(newChild.nodeId, newChild);
						}
					}
				}
				this.report.renamedRemote.push(`${from} → ${to}`);
			}
		}

		// 4. Build live remote path index (deterministic winner on collision, #215) & apply remote renames locally
		const remoteByPath = new Map<string, VfsNode>();
		const liveNodes = Object.values(vfs.nodes).filter((n) => !n.deleted && n.path && !unsafeName(n.path.split('/').pop() ?? ''));
		liveNodes.sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
			if (a.clock !== b.clock) return b.clock - a.clock;
			if (a.mtime !== b.mtime) return b.mtime - a.mtime;
			return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
		});
		for (const n of liveNodes) {
			if (!remoteByPath.has(n.path)) remoteByPath.set(n.path, n);
		}

		const localRenameMoves: Array<{ from: string; to: string; node: VfsNode }> = [];
		for (const [basePath, b] of Object.entries(this.state.base)) {
			if (!b.nodeId) continue;
			const n = vfs.nodes[b.nodeId];
			if (n && !n.deleted && n.path !== basePath) {
				localRenameMoves.push({ from: basePath, to: n.path, node: n });
			}
		}
		localRenameMoves.sort((a, b) => depth(a.from) - depth(b.from));
		for (const m of localRenameMoves) {
			if (this.local.isIgnored(m.from) || this.local.isIgnored(m.to)) continue;
			const src = await this.local.stat(m.from);
			const dst = await this.local.stat(m.to);
			if (!src || dst || this.state.base[m.to]) continue;
			await this.vaultLock(async () => {
				const p = parentOf(m.to);
				if (p && !(await this.local.stat(p))) await this.local.mkdir(p);
				this.opts.onLocalWrite?.(m.from, '');
				this.opts.onLocalWrite?.(m.to, m.node.contentSha256 ?? '');
				await this.local.rename(m.from, m.to);
				for (const k of Object.keys(this.state.base)) {
					if (isUnder(k, m.from)) {
						this.markBaseRollback(k);
						this.markBaseRollback(m.to + k.slice(m.from.length));
					}
				}
				this.moveBase(m.from, m.to);
				this.ensureBaseAncestors(m.to, remoteByPath);
			});
			this.report.renamedLocal.push(`${m.from} → ${m.to}`);
		}

		// 5. Gather candidates & plan actions
		const localList = new Map((await this.local.list()).map((e) => [normalizeVfsPath(e.path), { ...e, path: normalizeVfsPath(e.path) }]));
		const candidates = new Set<string>([
			...localList.keys(),
			...remoteByPath.keys(),
			...Object.keys(this.state.base),
		]);
		candidates.delete('');

		const baseSizePrePlan = Object.keys(this.state.base).length;
		const baseFilesPrePlan = Object.entries(this.state.base).filter(([p, b]) => !b.isFolder && !CONFLICT_COPY.test(p)).length;
		const actions: VfsAction[] = [];
		for (const p of candidates) {
			if (this.local.isIgnored(p)) continue;
			const entry = localList.get(p) ?? null;
			const R = remoteByPath.get(p) ?? null;
			const B = this.state.base[p] ?? null;

			if (entry && !entry.isFolder && entry.size > this.opts.maxFileSize) {
				this.log(`Skipping large file ${p}`);
				continue;
			}
			if (R && R.kind === 'file' && (R.size ?? 0) > this.opts.maxFileSize && !entry) continue;

			// File <-> folder clash (deferred to execute phase so MassDeleteError can abort cleanly)
			if (entry && R && entry.isFolder !== (R.kind === 'folder')) {
				actions.push({ kind: 'clash-rename', path: p, node: R, local: { entry } });
				continue;
			}

			const isFolder = entry?.isFolder ?? (R ? R.kind === 'folder' : undefined) ?? B?.isFolder ?? false;
			if (isFolder) {
				if (!B) {
					if (entry && !R) actions.push({ kind: 'mkdir-remote', path: p });
					else if (!entry && R) actions.push({ kind: 'mkdir-local', path: p, node: R });
					else if (entry && R) actions.push({ kind: 'link', path: p, node: R, local: { entry } });
				} else {
					if (entry && R) {
						if (B.nodeId !== R.nodeId) this.state.base[p] = { id: R.nodeId, nodeId: R.nodeId, isFolder: true };
					} else if (entry && !R) {
						actions.push({ kind: 'delete-local', path: p, local: { entry }, isFolder: true });
					} else if (!entry && R) {
						actions.push({ kind: 'delete-remote', path: p, node: R, isFolder: true });
					} else {
						actions.push({ kind: 'drop-base', path: p });
					}
				}
				continue;
			}

			const L = entry ? await this.hashLocal(entry, full) : null;
			if (!B) {
				if (L && !R) actions.push({ kind: 'upload-new', path: p, local: L });
				else if (!L && R) actions.push({ kind: 'download', path: p, node: R, local: null });
				else if (L && R) {
					if (R.contentSha256 && L.sha256 === R.contentSha256) actions.push({ kind: 'link', path: p, node: R, local: L });
					else actions.push({ kind: 'conflict', path: p, node: R, local: L });
				}
				continue;
			}

			// Check tombstone edit-wins-over-delete
			const tombstone = !R && B.nodeId ? vfs.nodes[B.nodeId] : undefined;
			const localChanged = !L || L.sha256 !== B.sha256;
			if (tombstone && tombstone.deleted && L && localChanged) {
				actions.push({ kind: 'upload-new', path: p, local: L, existingNode: tombstone });
				continue;
			}

			const remoteChanged = !R || R.deleted || R.nodeId !== B.nodeId || R.blobId !== B.blobId || R.contentSha256 !== B.sha256;
			if (!localChanged && !remoteChanged) {
				if (L && (B.mtime !== L.entry.mtime || B.size !== L.entry.size)) actions.push({ kind: 'touch-base', path: p, local: L });
			} else if (localChanged && !remoteChanged) {
				if (L && R) actions.push({ kind: 'upload-update', path: p, node: R, local: L });
				else if (!L && R) actions.push({ kind: 'delete-remote', path: p, node: R, isFolder: false });
			} else if (!localChanged && remoteChanged) {
				if (R && !R.deleted) actions.push({ kind: 'download', path: p, node: R, local: L });
				else if (L) actions.push({ kind: 'delete-local', path: p, local: L, node: tombstone, isFolder: false });
			} else {
				if (!L && !R) actions.push({ kind: 'drop-base', path: p });
				else if (L && !R) {
					this.markBaseRollback(p);
					this.markBaseRollback(p);
				delete this.state.base[p];
					actions.push({ kind: 'upload-new', path: p, local: L });
				} else if (!L && R) {
					actions.push({ kind: 'download', path: p, node: R, local: null });
				} else if (L && R) {
					if (R.contentSha256 && L.sha256 === R.contentSha256) actions.push({ kind: 'link', path: p, node: R, local: L });
					else actions.push({ kind: 'conflict', path: p, node: R, local: L });
				}
			}
		}

		// 6. Mass-delete restore & safety guard
		if (this.opts.massDeleteMode === 'restore') {
			for (let i = 0; i < actions.length; i++) {
				const a = actions[i];
				if (a.kind === 'delete-remote') {
					this.markBaseRollback(a.path);
					delete this.state.base[a.path];
					actions[i] = a.isFolder ? { kind: 'mkdir-local', path: a.path, node: a.node } : { kind: 'download', path: a.path, node: a.node, local: null };
				} else if (a.kind === 'delete-local') {
					this.markBaseRollback(a.path);
					delete this.state.base[a.path];
					actions[i] = a.isFolder ? { kind: 'mkdir-remote', path: a.path } : { kind: 'upload-new', path: a.path, local: a.local, existingNode: a.node };
				}
			}
		}

		const deletions = actions.filter((a) => (a.kind === 'delete-local' || a.kind === 'delete-remote') && !CONFLICT_COPY.test(a.path));
		const threshold = this.opts.massDeleteThreshold ?? 25;
		const baseSize = baseSizePrePlan;
		const baseFiles = baseFilesPrePlan;
		const localDeletes = deletions.filter((d) => d.kind === 'delete-local' && !d.isFolder).length;
		const wipe = localDeletes >= 3 && localDeletes >= baseFiles;
		if (!this.opts.allowMassDelete && ((deletions.length > threshold && deletions.length > baseSize * 0.3) || wipe)) {
			throw new MassDeleteError(deletions.length, deletions.map((d) => d.path));
		}

		// 7. Execute actions
		const order = (a: VfsAction): number => (a.kind === 'mkdir-remote' || a.kind === 'mkdir-local' ? 0 : a.kind === 'delete-local' || a.kind === 'delete-remote' ? 2 : 1);
		actions.sort((a, b) => {
			const o = order(a) - order(b);
			if (o) return o;
			return order(a) === 2 ? depth(b.path) - depth(a.path) : depth(a.path) - depth(b.path);
		});

		let held = !!this.opts.noUploads;
		if (!held && this.opts.canUpload) {
			let bytes = 0;
			for (const a of actions) {
				if (a.kind === 'upload-new' || a.kind === 'conflict' || a.kind === 'upload-update') bytes += a.local.entry.size;
			}
			if (bytes > 0 && !(await this.opts.canUpload(bytes))) {
				held = true;
				this.report.quota = 'preflight';
			}
		}

		let opsDone = 0;
		for (const a of actions) {
			if (held && isUpload(a)) {
				this.report.heldBack.push(a.path);
				this.report.retry.push(a.path);
				continue;
			}
			try {
				await this.executeAction(a, vfs, remoteByPath, outbound);
				if (++opsDone % 10 === 0 && outbound.size === 0) await this.opts.onProgress?.(this.state);
			} catch (e) {
				if (e instanceof NetworkError || e instanceof AuthError) throw e;
				if (e instanceof QuotaError) {
					held = true;
					this.report.quota = e.message || 'quota';
					this.report.heldBack.push(a.path);
					this.report.retry.push(a.path);
					continue;
				}
				if (isNoSpace(e)) throw new LocalSpaceError(String((e as Error)?.message ?? e));
				this.report.errors.push({ path: a.path, error: String((e as Error)?.message ?? e) });
				this.report.retry.push(a.path);
			}
		}

		// 8. Publish single append-only delta if we made VFS mutations
		if (outbound.size > 0) {
			vfs.seq += 1;
			const delta: VfsDelta = {
				v: 2,
				deltaId: randomHex(16),
				deviceId: this.deviceId,
				seq: vfs.seq,
				createdAt: Date.now(),
				ops: [...outbound.values()],
			};
			const df = await this.remote.writeDelta(this.deviceTag, delta);
			vfs.appliedDeltas = [...new Set([...vfs.appliedDeltas, df.name])];
			wroteDelta = true;
		}
		wroteOrNoOutbound = true;
		this.state.vfs = vfs;
		} finally {
			if (!wroteOrNoOutbound) {
				for (const [p, prev] of this.baseRollback) {
					if (prev === undefined) delete this.state.base[p];
					else this.state.base[p] = prev;
				}
				if (savedPendingRenames.length) {
					this.state.pendingRenames = [...savedPendingRenames, ...this.state.pendingRenames];
				}
			}
			this.baseRollback = null;
		}

		// 9. Compaction & 7-day safe Blob GC (only leader runs compaction & GC, #202, #243)
		const totalDeltas = inv.deltas.length + (wroteDelta ? 1 : 0);
		const isLeader = shouldCompactDeltas(totalDeltas, this.opts.activeDevices ?? [], this.deviceId, Date.now(), 40);
		if (isLeader) {
			try {
				// Only compact and delete deltas that were actually read & applied (#202)
				const compactedFiles = inv.deltas.filter((d) => appliedSet.has(d.name));
				const compactedNames = compactedFiles.map((d) => d.name);
				const snap: VfsSnapshot = {
					v: 2,
					snapId: randomHex(16),
					createdAt: Date.now(),
					maxClock: vfs.clock,
					nodes: vfs.nodes,
					incorporatedDeltas: compactedNames,
				};
				await this.remote.writeSnapshot(snap);
				vfs.seenSnapId = snap.snapId;
				const compactedSet = new Set(compactedNames);
				vfs.appliedDeltas = vfs.appliedDeltas.filter((n) => !compactedSet.has(n));
				for (const d of compactedFiles) await this.remote.deleteMetaFile(d.id).catch(() => undefined);
				// Keep the 2 most recent previous snapshots for offline devices (#243)
				const oldSnaps = [...inv.snapshots].sort((a, b) => {
					const ta = Date.parse(a.createdTime ?? a.modifiedTime ?? '') || 0;
					const tb = Date.parse(b.createdTime ?? b.modifiedTime ?? '') || 0;
					return tb - ta || (a.name < b.name ? 1 : -1);
				});
				for (const s of oldSnaps.slice(1)) await this.remote.deleteMetaFile(s.id).catch(() => undefined);
			} catch (e) {
				this.log(`Delta compaction deferred: ${(e as Error)?.message ?? e}`);
			}

			const gc = planBlobGc(
				vfs.nodes,
				[...inv.blobs.values()].map((b) => ({ objectId: b.objectId, bucket: b.bucket })),
				vfs.retiredBlobs,
			);
			vfs.retiredBlobs = gc.nextRetired;
			for (const g of gc.toDelete) {
				const ref = inv.blobs.get(g.objectId);
				if (ref) await this.remote.deleteBlobFile(ref.file.id).catch(() => undefined);
			}
		}

		this.state.lastSync = Date.now();
		return this.report;
	}

	private async executeAction(
		a: VfsAction,
		vfs: { clock: number; nodes: Record<string, VfsNode> },
		remoteByPath: Map<string, VfsNode>,
		outbound: Map<string, VfsNode>,
	) {
		const base = this.state.base;
		switch (a.kind) {
			case 'mkdir-remote': {
				await this.ensureVfsFolder(a.path, vfs, remoteByPath, outbound);
				this.report.uploaded.push(a.path + '/');
				return;
			}
			case 'mkdir-local': {
				await this.vaultLock(async () => {
					if (!(await this.local.stat(a.path))) {
						this.opts.onLocalWrite?.(a.path, '');
						await this.local.mkdir(a.path);
					}
					base[a.path] = { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: true };
					this.ensureBaseAncestors(a.path, remoteByPath);
				});
				this.report.downloaded.push(a.path + '/');
				return;
			}
			case 'link': {
				base[a.path] = a.node.kind === 'folder'
					? { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: true }
					: { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: false, sha256: a.local.sha256, blobId: a.node.blobId, bucket: a.node.bucket, mtime: a.local.entry.mtime, size: a.local.entry.size };
				if (a.node.kind === 'file' && a.local.sha256 && this.wantsBase(a.path, a.local.entry.size)) {
					await this.remember(a.path, await this.local.read(a.path), a.local.sha256);
				}
				return;
			}
			case 'touch-base': {
				if (base[a.path]) {
					base[a.path].mtime = a.local.entry.mtime;
					base[a.path].size = a.local.entry.size;
				}
				return;
			}
			case 'drop-base': {
				delete base[a.path];
				return;
			}
			case 'upload-new': {
				if (!(await this.localStillMatches(a.path, a.local))) {
					this.report.retry.push(a.path);
					return;
				}
				const parent = parentOf(a.path);
				if (parent) await this.ensureVfsFolder(parent, vfs, remoteByPath, outbound);
				const data = await this.local.read(a.path);
				const sha = await sha256Hex(data);
				if (!(await this.localStillMatches(a.path, a.local))) {
					this.report.retry.push(a.path);
					return;
				}
				const st = await this.local.stat(a.path);
				const nodeId = a.existingNode?.nodeId ?? newNodeId();
				const mtime = st?.mtime ?? a.local.entry.mtime;
				const { objectId, bucket } = await this.remote.uploadBlob(
					{ nodeId, path: a.path, mtime, sha256: sha, parentBlob: a.existingNode?.blobId ?? null },
					data,
				);
				const clk = this.nextClock(vfs);
				const node: VfsNode = {
					nodeId,
					kind: 'file',
					path: a.path,
					deleted: false,
					blobId: objectId,
					bucket,
					parentBlobId: a.existingNode?.blobId,
					contentSha256: sha,
					size: data.byteLength,
					mtime,
					clock: clk,
					writer: this.deviceId,
					updatedAt: Date.now(),
					pathClock: clk,
					pathWriter: this.deviceId,
					contentClock: clk,
					contentWriter: this.deviceId,
				};
				vfs.nodes[nodeId] = node;
				remoteByPath.set(a.path, node);
				outbound.set(nodeId, node);
				this.markBaseRollback(a.path);
				base[a.path] = { id: nodeId, nodeId, isFolder: false, sha256: sha, blobId: objectId, bucket, mtime, size: data.byteLength };
				await this.remember(a.path, data, sha);
				this.report.uploaded.push(a.path);
				return;
			}
			case 'upload-update': {
				if (!(await this.localStillMatches(a.path, a.local))) {
					this.report.retry.push(a.path);
					return;
				}
				const data = await this.local.read(a.path);
				const sha = await sha256Hex(data);
				if (!(await this.localStillMatches(a.path, a.local))) {
					this.report.retry.push(a.path);
					return;
				}
				const st = await this.local.stat(a.path);
				const mtime = st?.mtime ?? a.local.entry.mtime;
				const { objectId, bucket } = await this.remote.uploadBlob(
					{ nodeId: a.node.nodeId, path: a.path, mtime, sha256: sha, parentBlob: a.node.blobId ?? null },
					data,
				);
				const clk = this.nextClock(vfs);
				const updated: VfsNode = {
					...a.node,
					deleted: false,
					blobId: objectId,
					bucket,
					parentBlobId: a.node.blobId,
					contentSha256: sha,
					size: data.byteLength,
					mtime,
					clock: clk,
					writer: this.deviceId,
					updatedAt: Date.now(),
					contentClock: clk,
					contentWriter: this.deviceId,
				};
				vfs.nodes[updated.nodeId] = updated;
				remoteByPath.set(a.path, updated);
				outbound.set(updated.nodeId, updated);
				this.markBaseRollback(a.path);
				base[a.path] = { id: updated.nodeId, nodeId: updated.nodeId, isFolder: false, sha256: sha, blobId: objectId, bucket, mtime, size: data.byteLength };
				await this.remember(a.path, data, sha);
				this.report.uploaded.push(a.path);
				return;
			}
			case 'clash-rename': {
				const baseNp = conflictCopyPath(a.path, a.node.writer, this.opts.conflictLabel ?? 'conflitto');
				let np = baseNp;
				let suffix = 2;
				while ((await this.local.stat(np)) || remoteByPath.has(np) || this.state.base[np]) {
					const bDot = baseNp.lastIndexOf('.');
					np = bDot > baseNp.lastIndexOf('/') ? `${baseNp.slice(0, bDot)} ${suffix}${baseNp.slice(bDot)}` : `${baseNp} ${suffix}`;
					suffix++;
				}
				await this.vaultLock(async () => {
					this.opts.onLocalWrite?.(a.path, '');
					this.opts.onLocalWrite?.(np, '');
					await this.local.rename(a.path, np);
				});
				this.markBaseRollback(a.path);
				delete this.state.base[a.path];
				this.report.conflicts.push(np);
				this.report.retry.push(np);
				await this.executeAction(
					a.node.kind === 'folder' ? { kind: 'mkdir-local', path: a.path, node: a.node } : { kind: 'download', path: a.path, node: a.node, local: null },
					vfs,
					remoteByPath,
					outbound,
				);
				return;
			}
			case 'download': {
				if (!a.node.bucket || !a.node.blobId) return;
				const { content, meta } = await this.remote.downloadBlob(a.node.bucket, a.node.blobId, this.curInv?.blobs.get(a.node.blobId)?.file);
				const sha = await sha256Hex(content);
				if (a.node.contentSha256 && a.node.contentSha256 !== sha && meta.sha256 !== sha) {
					this.report.retry.push(a.path);
					return;
				}
				const had = base[a.path];
				let wrote = false;
				await this.vaultLock(async () => {
					if (!(await this.localStillMatches(a.path, a.local))) {
						this.report.retry.push(a.path);
						return;
					}
					base[a.path] = { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: false, sha256: sha, blobId: a.node.blobId, bucket: a.node.bucket };
					try {
						this.opts.onLocalWrite?.(a.path, sha);
						await this.local.write(a.path, content);
						wrote = true;
					} catch (e) {
						if (had) base[a.path] = had;
						else delete base[a.path];
						throw e;
					}
					const st = await this.local.stat(a.path);
					base[a.path].mtime = st?.mtime;
					base[a.path].size = st?.size;
					this.ensureBaseAncestors(a.path, remoteByPath);
				});
				if (!wrote) return;
				await this.remember(a.path, content, sha);
				this.report.downloaded.push(a.path);
				return;
			}
			case 'delete-remote': {
				if (a.isFolder) {
					const hasRemoteKids = [...remoteByPath.keys()].some((k) => k !== a.path && k.startsWith(a.path + '/'));
					if (hasRemoteKids) {
						this.report.retry.push(a.path);
						return;
					}
				}
				const clk = this.nextClock(vfs);
				const del: VfsNode = {
					...a.node,
					deleted: true,
					clock: clk,
					writer: this.deviceId,
					updatedAt: Date.now(),
					deleteClock: clk,
					deleteWriter: this.deviceId,
				};
				vfs.nodes[del.nodeId] = del;
				remoteByPath.delete(a.path);
				outbound.set(del.nodeId, del);
				this.markBaseRollback(a.path);
				delete base[a.path];
				this.report.deletedRemote.push(a.path);
				return;
			}
			case 'delete-local': {
				let recreateFolder = false;
				let skip = false;
				await this.vaultLock(async () => {
					if (a.isFolder) {
						const kids = await this.local.children(a.path);
						if (kids.length > 0) {
							delete base[a.path];
							recreateFolder = true;
							return;
						}
					} else if (!(await this.localStillMatches(a.path, a.local))) {
						this.report.retry.push(a.path);
						skip = true;
						return;
					}
					delete base[a.path];
					this.opts.onLocalWrite?.(a.path, '');
					await this.local.remove(a.path);
					this.report.deletedLocal.push(a.path);
				});
				if (recreateFolder) await this.ensureVfsFolder(a.path, vfs, remoteByPath, outbound);
				if (skip || recreateFolder) return;
				return;
			}
			case 'conflict': {
				await this.resolveVfsConflict(a, vfs, remoteByPath, outbound);
				return;
			}
		}
	}

	private async resolveVfsConflict(
		a: Extract<VfsAction, { kind: 'conflict' }>,
		vfs: { clock: number; nodes: Record<string, VfsNode> },
		remoteByPath: Map<string, VfsNode>,
		outbound: Map<string, VfsNode>,
	) {
		if (!a.node.bucket || !a.node.blobId) return;
		const { content: remoteData } = await this.remote.downloadBlob(a.node.bucket, a.node.blobId, this.curInv?.blobs.get(a.node.blobId)?.file);
		const remoteSha = await sha256Hex(remoteData);
		const localData = await this.local.read(a.path);
		const localSha = await sha256Hex(localData);

		if (remoteSha === localSha) {
			const st = await this.local.stat(a.path);
			this.state.base[a.path] = { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: false, sha256: localSha, blobId: a.node.blobId, bucket: a.node.bucket, mtime: st?.mtime, size: st?.size };
			await this.remember(a.path, localData, localSha);
			return;
		}

		if (this.opts.conflictMode === 'copy') {
			if (!(await this.localStillMatches(a.path, a.local))) {
				this.report.retry.push(a.path);
				return;
			}
			const baseCp = conflictCopyPath(a.path, a.node.writer, this.opts.conflictLabel ?? 'conflitto');
			let cp = baseCp;
			let suffix = 2;
			let reuse = false;
			while ((await this.local.stat(cp)) || remoteByPath.has(cp) || this.state.base[cp]) {
				const existing = await this.local.stat(cp);
				if (existing && !existing.isFolder) {
					const existingSha = await sha256Hex(await this.local.read(cp)).catch(() => '');
					if (existingSha === remoteSha) {
						reuse = true;
						break;
					}
				}
				const bDot = baseCp.lastIndexOf('.');
				cp = bDot > baseCp.lastIndexOf('/') ? `${baseCp.slice(0, bDot)} ${suffix}${baseCp.slice(bDot)}` : `${baseCp} ${suffix}`;
				suffix++;
			}
			if (!reuse) {
				await this.vaultLock(async () => {
					this.opts.onLocalWrite?.(cp, remoteSha);
					await this.local.write(cp, remoteData);
				});
			}
			// Upload local version as update on node, and keep remote conflict copy as separate node
			const st = await this.local.stat(a.path);
			const { objectId, bucket } = await this.remote.uploadBlob(
				{ nodeId: a.node.nodeId, path: a.path, mtime: st?.mtime ?? a.local.entry.mtime, sha256: localSha, parentBlob: a.node.blobId },
				localData,
			);
			const clk = this.nextClock(vfs);
			const updated: VfsNode = {
				...a.node,
				blobId: objectId,
				bucket,
				parentBlobId: a.node.blobId,
				contentSha256: localSha,
				size: localData.byteLength,
				mtime: st?.mtime ?? a.local.entry.mtime,
				clock: clk,
				writer: this.deviceId,
				updatedAt: Date.now(),
				contentClock: clk,
				contentWriter: this.deviceId,
			};
			vfs.nodes[updated.nodeId] = updated;
			remoteByPath.set(a.path, updated);
			outbound.set(updated.nodeId, updated);
			this.markBaseRollback(a.path);
			this.state.base[a.path] = { id: updated.nodeId, nodeId: updated.nodeId, isFolder: false, sha256: localSha, blobId: objectId, bucket, mtime: st?.mtime, size: st?.size };

			const cpId = newNodeId();
			const cpClk = this.nextClock(vfs);
			const cpNode: VfsNode = {
				nodeId: cpId,
				kind: 'file',
				path: cp,
				deleted: false,
				blobId: a.node.blobId,
				bucket: a.node.bucket,
				contentSha256: remoteSha,
				size: remoteData.byteLength,
				mtime: a.node.mtime,
				clock: cpClk,
				writer: this.deviceId,
				updatedAt: Date.now(),
				pathClock: cpClk,
				pathWriter: this.deviceId,
				contentClock: cpClk,
				contentWriter: this.deviceId,
			};
			vfs.nodes[cpId] = cpNode;
			remoteByPath.set(cp, cpNode);
			outbound.set(cpId, cpNode);
			this.markBaseRollback(cp);
			this.state.base[cp] = { id: cpId, nodeId: cpId, isFolder: false, sha256: remoteSha, blobId: a.node.blobId, bucket: a.node.bucket, mtime: a.node.mtime, size: remoteData.byteLength };
			this.report.conflicts.push(cp);
			return;
		}

		// Deterministic 3-way merge using parentBlobId!
		// Compare real local/remote mtime (2000ms tolerance) instead of vfs.clock+1 which always favoured local (#2)
		const B = this.state.base[a.path];
		const mtimeDiff = a.local.entry.mtime - a.node.mtime;
		const localNewer =
			Number.isFinite(mtimeDiff) && Math.abs(mtimeDiff) >= 2000
				? mtimeDiff > 0
				: localSha !== remoteSha
					? this.deviceId > a.node.writer
					: true;

		let result: ArrayBuffer | null = null;
		let clean = false;
		if (isMergeable(a.path)) {
			const lt = decodeText(localData);
			const rt = decodeText(remoteData);
			if (lt !== null && rt !== null) {
				if (!B) {
					const m = localNewer ? merge2(rt, lt) : merge2(lt, rt);
					if (m !== null) {
						result = enc(m);
						clean = true;
					}
				} else {
					let bt = await this.baseText(B.sha256 ?? B.md5);
					if (bt === null && (a.node.parentBlobId || B.blobId)) {
						// Recover exact common ancestor from immutable parentBlobId on the cloud!
						const ancId = a.node.parentBlobId ?? B.blobId!;
						try {
							const ancBucket = B.bucket ?? (await this.remote.bucketForBlob(ancId));
							const anc = await this.remote.downloadBlob(ancBucket, ancId, this.curInv?.blobs.get(ancId)?.file);
							bt = decodeText(anc.content);
						} catch {
							/* fallback if ancestor already GC'd */
						}
					}
					const m = bt === null ? null : merge3(bt, lt, rt, localNewer);
					if (m) {
						result = enc(m.text);
						clean = m.clean;
					}
				}
			}
		}

		if (!result) {
			// Deterministic tie-breaker when binary or unmergeable
			result = localSha > remoteSha ? localData : remoteData;
			if (Math.abs(a.local.entry.mtime - a.node.mtime) >= 1000) {
				result = a.local.entry.mtime > a.node.mtime ? localData : remoteData;
			}
		}

		if (!(await this.localStillMatches(a.path, a.local))) {
			this.report.retry.push(a.path);
			return;
		}
		const bytes = result;
		const sha = await sha256Hex(bytes);
		if (sha !== localSha) {
			await this.vaultLock(async () => {
				this.opts.onLocalWrite?.(a.path, sha);
				await this.local.write(a.path, bytes);
			});
		}

		let blobId = a.node.blobId;
		let bucket = a.node.bucket;
		if (sha !== remoteSha) {
			const st = await this.local.stat(a.path);
			const up = await this.remote.uploadBlob(
				{ nodeId: a.node.nodeId, path: a.path, mtime: st?.mtime ?? Date.now(), sha256: sha, parentBlob: a.node.blobId },
				result,
			);
			blobId = up.objectId;
			bucket = up.bucket;
			const clk = this.nextClock(vfs);
			const updated: VfsNode = {
				...a.node,
				blobId,
				bucket,
				parentBlobId: a.node.blobId,
				contentSha256: sha,
				size: result.byteLength,
				mtime: st?.mtime ?? Date.now(),
				clock: clk,
				writer: this.deviceId,
				updatedAt: Date.now(),
				contentClock: clk,
				contentWriter: this.deviceId,
			};
			vfs.nodes[updated.nodeId] = updated;
			remoteByPath.set(a.path, updated);
			outbound.set(updated.nodeId, updated);
		}
		const st = await this.local.stat(a.path);
		if (outbound.has(a.node.nodeId)) this.markBaseRollback(a.path);
		this.state.base[a.path] = { id: a.node.nodeId, nodeId: a.node.nodeId, isFolder: false, sha256: sha, blobId, bucket, mtime: st?.mtime, size: st?.size };
		await this.remember(a.path, result, sha);
		if (clean) this.report.merged.push(a.path);
		else this.report.replaced.push({ path: a.path, kept: '' });
	}

	private async mergeNodeCollision(
		canonical: VfsNode,
		dup: VfsNode,
		vfs: { clock: number; nodes: Record<string, VfsNode> },
		outbound: Map<string, VfsNode>,
	): Promise<boolean> {
		if (!canonical.bucket || !canonical.blobId || !dup.bucket || !dup.blobId) return false;
		try {
			const [cBlob, dBlob] = await Promise.all([
				this.remote.downloadBlob(canonical.bucket, canonical.blobId, this.curInv?.blobs.get(canonical.blobId)?.file),
				this.remote.downloadBlob(dup.bucket, dup.blobId, this.curInv?.blobs.get(dup.blobId)?.file),
			]);
			const ct = decodeText(cBlob.content);
			const dt = decodeText(dBlob.content);
			if (ct === null || dt === null) return false;
			const dupFirst = dup.mtime > canonical.mtime;
			const mergedText = dupFirst ? merge2(ct, dt) : merge2(dt, ct);
			if (mergedText === null) return false;
			const mergedBuf = enc(mergedText);
			const sha = await sha256Hex(mergedBuf);
			const up = await this.remote.uploadBlob(
				{ nodeId: canonical.nodeId, path: canonical.path, mtime: Math.max(canonical.mtime, dup.mtime), sha256: sha, parentBlob: canonical.blobId },
				mergedBuf,
			);
			const clk = this.nextClock(vfs);
			const nextCanon: VfsNode = {
				...canonical,
				blobId: up.objectId,
				bucket: up.bucket,
				parentBlobId: canonical.blobId,
				contentSha256: sha,
				size: mergedBuf.byteLength,
				clock: clk,
				writer: this.deviceId,
				updatedAt: Date.now(),
				contentClock: clk,
				contentWriter: this.deviceId,
			};
			const delClk = this.nextClock(vfs);
			const tombDup: VfsNode = {
				...dup,
				deleted: true,
				clock: delClk,
				writer: this.deviceId,
				updatedAt: Date.now(),
				deleteClock: delClk,
				deleteWriter: this.deviceId,
			};
			vfs.nodes[nextCanon.nodeId] = nextCanon;
			vfs.nodes[tombDup.nodeId] = tombDup;
			outbound.set(nextCanon.nodeId, nextCanon);
			outbound.set(tombDup.nodeId, tombDup);
			this.report.merged.push(canonical.path);
			return true;
		} catch (e) {
			if (e instanceof HttpError && e.status === 404) return false;
			throw e;
		}
	}
}
