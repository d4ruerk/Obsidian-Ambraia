import type { BlobMetaV2 } from './crypto';
import { randomHex } from './crypto';

export interface VfsNode {
	nodeId: string;
	kind: 'file' | 'folder';
	/** Normalized NFC vault-relative path, e.g. "Progetti/Nota.md". */
	path: string;
	deleted: boolean;
	blobId?: string;
	bucket?: string;
	parentBlobId?: string;
	contentSha256?: string;
	size?: number;
	mtime: number;
	/** Overall monotonic Lamport clock for this node. */
	clock: number;
	/** deviceId of the last writer (deterministic tie-breaker). */
	writer: string;
	updatedAt: number;
	/** Per-aspect Lamport clocks so concurrent rename + content edit converge without loss. */
	pathClock?: number;
	pathWriter?: string;
	contentClock?: number;
	contentWriter?: string;
	deleteClock?: number;
	deleteWriter?: string;
}

export interface VfsDelta {
	v: 2;
	deltaId: string;
	deviceId: string;
	seq: number;
	createdAt: number;
	ops: VfsNode[];
}

export interface VfsSnapshot {
	v: 2;
	snapId: string;
	createdAt: number;
	maxClock: number;
	nodes: Record<string, VfsNode>;
	incorporatedDeltas: string[];
}

export interface VfsState {
	vaultId: string;
	clock: number;
	seq: number;
	nodes: Record<string, VfsNode>;
	appliedDeltas: string[];
	seenSnapId?: string;
	retiredBlobs: Record<string, { bucket: string; retiredAt: number }>;
}

export interface PathCollision {
	path: string;
	canonical: VfsNode;
	duplicate: VfsNode;
	sameContent: boolean;
}

export const emptyVfsState = (vaultId: string): VfsState => ({
	vaultId,
	clock: 0,
	seq: 0,
	nodes: {},
	appliedDeltas: [],
	retiredBlobs: {},
});

export function newNodeId(): string {
	if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
		return crypto.randomUUID();
	}
	const h = randomHex(16);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function normalizeVfsPath(p: string): string {
	return p.replace(/^\/+|\/+$/g, '').normalize('NFC');
}

function cmpClock(cA: number, wA: string, cB: number, wB: string): number {
	if (cA !== cB) return cA - cB;
	return wA === wB ? 0 : wA > wB ? 1 : -1;
}

function mergeNodeAspects(cur: VfsNode, inc: VfsNode): VfsNode {
	const curPathClock = cur.pathClock ?? cur.clock;
	const curPathWriter = cur.pathWriter ?? cur.writer;
	const incPathClock = inc.pathClock ?? inc.clock;
	const incPathWriter = inc.pathWriter ?? inc.writer;
	const takePath = cmpClock(incPathClock, incPathWriter, curPathClock, curPathWriter) > 0;

	const curContentClock = cur.contentClock ?? cur.clock;
	const curContentWriter = cur.contentWriter ?? cur.writer;
	const incContentClock = inc.contentClock ?? inc.clock;
	const incContentWriter = inc.contentWriter ?? inc.writer;
	const takeContent = cmpClock(incContentClock, incContentWriter, curContentClock, curContentWriter) > 0;

	const curDelClock = cur.deleted ? (cur.deleteClock ?? cur.clock) : 0;
	const curDelWriter = cur.deleteWriter ?? cur.writer;
	const incDelClock = inc.deleted ? (inc.deleteClock ?? inc.clock) : 0;
	const incDelWriter = inc.deleteWriter ?? inc.writer;

	const winPathClock = takePath ? incPathClock : curPathClock;
	const winPathWriter = takePath ? incPathWriter : curPathWriter;
	const winContentClock = takeContent ? incContentClock : curContentClock;
	const winContentWriter = takeContent ? incContentWriter : curContentWriter;

	const maxDelClock = cmpClock(incDelClock, incDelWriter, curDelClock, curDelWriter) > 0 ? incDelClock : curDelClock;
	const maxDelWriter = cmpClock(incDelClock, incDelWriter, curDelClock, curDelWriter) > 0 ? incDelWriter : curDelWriter;

	// Edit-wins-over-delete: deletion applies only if strictly newer than latest content/path live clock
	const latestLiveClock = Math.max(winContentClock, winPathClock);
	const deleted = maxDelClock > 0 && maxDelClock > latestLiveClock;

	const maxClock = Math.max(cur.clock, inc.clock, winPathClock, winContentClock, maxDelClock);
	const overallWin = cmpClock(inc.clock, inc.writer, cur.clock, cur.writer) >= 0 ? inc : cur;

	return {
		nodeId: cur.nodeId,
		kind: overallWin.kind,
		path: takePath ? inc.path : cur.path,
		deleted,
		blobId: takeContent ? inc.blobId : cur.blobId,
		bucket: takeContent ? inc.bucket : cur.bucket,
		parentBlobId: takeContent ? inc.parentBlobId : cur.parentBlobId,
		contentSha256: takeContent ? inc.contentSha256 : cur.contentSha256,
		size: takeContent ? inc.size : cur.size,
		mtime: takeContent ? inc.mtime : cur.mtime,
		clock: maxClock,
		writer: overallWin.writer,
		updatedAt: Math.max(cur.updatedAt, inc.updatedAt),
		pathClock: winPathClock,
		pathWriter: winPathWriter,
		contentClock: winContentClock,
		contentWriter: winContentWriter,
		...(maxDelClock > 0 ? { deleteClock: maxDelClock, deleteWriter: maxDelWriter } : {}),
	};
}

/**
 * Deterministically merges `deltas` onto `baseNodes` per `nodeId` (preserving concurrent
 * rename + edit on the same `nodeId`, enforcing tombstones & edit-wins-over-delete),
 * and detects live path collisions across distinct `nodeId`s.
 */
export function applyVfsDeltas(
	baseNodes: Record<string, VfsNode>,
	deltas: VfsDelta[],
): { nodes: Record<string, VfsNode>; collisions: PathCollision[]; maxClock: number } {
	const nodes: Record<string, VfsNode> = {};
	let maxClock = 0;
	for (const [id, n] of Object.entries(baseNodes)) {
		const copy = { ...n, path: normalizeVfsPath(n.path) };
		nodes[id] = copy;
		if (copy.clock > maxClock) maxClock = copy.clock;
	}

	const flatOps: { op: VfsNode; seq: number }[] = [];
	for (const d of deltas) {
		for (const op of d.ops ?? []) {
			if (!op || typeof op.nodeId !== 'string' || typeof op.path !== 'string') continue;
			flatOps.push({ op: { ...op, path: normalizeVfsPath(op.path) }, seq: d.seq });
		}
	}

	flatOps.sort((a, b) => {
		if (a.op.clock !== b.op.clock) return a.op.clock - b.op.clock;
		if (a.op.writer !== b.op.writer) return a.op.writer < b.op.writer ? -1 : 1;
		if (a.seq !== b.seq) return a.seq - b.seq;
		return a.op.nodeId < b.op.nodeId ? -1 : a.op.nodeId > b.op.nodeId ? 1 : 0;
	});

	for (const { op } of flatOps) {
		const cur = nodes[op.nodeId];
		const merged = cur ? mergeNodeAspects(cur, op) : { ...op };
		nodes[op.nodeId] = merged;
		if (merged.clock > maxClock) maxClock = merged.clock;
	}

	// Detect live path collisions between distinct nodeIds
	const byPath = new Map<string, VfsNode[]>();
	for (const n of Object.values(nodes)) {
		if (n.deleted || !n.path) continue;
		const arr = byPath.get(n.path);
		if (arr) arr.push(n);
		else byPath.set(n.path, [n]);
	}

	const collisions: PathCollision[] = [];
	for (const [path, list] of byPath) {
		if (list.length < 2) continue;
		const sorted = [...list].sort((a, b) => {
			if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
			if (a.clock !== b.clock) return b.clock - a.clock;
			if (a.mtime !== b.mtime) return b.mtime - a.mtime;
			return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
		});
		let canonical = sorted[0];
		for (const dup of sorted.slice(1)) {
			const sameContent =
				canonical.kind === 'folder' && dup.kind === 'folder'
					? true
					: Boolean(canonical.contentSha256 && canonical.contentSha256 === dup.contentSha256);
			if (sameContent) {
				const keep = canonical.nodeId < dup.nodeId ? canonical : dup;
				const drop = keep === canonical ? dup : canonical;
				const delClock = Math.max(keep.clock, drop.clock) + 1;
				nodes[drop.nodeId] = {
					...drop,
					deleted: true,
					clock: delClock,
					deleteClock: delClock,
					deleteWriter: keep.writer,
					updatedAt: Math.max(keep.updatedAt, drop.updatedAt),
				};
				canonical = keep;
				collisions.push({ path, canonical: keep, duplicate: drop, sameContent: true });
			} else {
				collisions.push({ path, canonical, duplicate: dup, sameContent: false });
			}
		}
	}

	return { nodes, collisions, maxClock };
}

/** Deterministic conflict filename for colliding binary files created offline. */
export function conflictCopyPath(path: string, writerDeviceId: string, conflictLabel = 'conflitto'): string {
	const tag = writerDeviceId.slice(0, 6) || 'dup';
	const slash = path.lastIndexOf('/');
	const dir = slash < 0 ? '' : path.slice(0, slash + 1);
	const base = slash < 0 ? path : path.slice(slash + 1);
	const dot = base.lastIndexOf('.');
	if (dot > 0) return `${dir}${base.slice(0, dot)} (${conflictLabel} ${tag})${base.slice(dot)}`;
	return `${dir}${base} (${conflictLabel} ${tag})`;
}

/**
 * Returns true if the number of pending delta files exceeds `threshold` and this device
 * is the elected compaction leader (lexicographically smallest active device in the last 10 min).
 */
export function shouldCompactDeltas(
	deltaCount: number,
	activeDevices: Array<{ id: string; lastSeen: number }>,
	myDeviceId: string,
	now = Date.now(),
	threshold = 40,
): boolean {
	if (deltaCount < threshold) return false;
	const recent = activeDevices.filter((d) => now - d.lastSeen <= 10 * 60_000).map((d) => d.id);
	if (!recent.includes(myDeviceId)) recent.push(myDeviceId);
	recent.sort();
	return recent[0] === myDeviceId;
}

/**
 * Plans safe garbage collection of superseded blobs after `graceMs` (default 7 days),
 * preserving `parentBlobId` for offline devices to perform clean 3-way merges.
 */
export function planBlobGc(
	nodes: Record<string, VfsNode>,
	remoteBlobs: Array<{ objectId: string; bucket: string }>,
	retiredBlobs: Record<string, { bucket: string; retiredAt: number }>,
	now = Date.now(),
	graceMs = 7 * 86400_000,
): { toDelete: Array<{ objectId: string; bucket: string }>; nextRetired: Record<string, { bucket: string; retiredAt: number }> } {
	const liveBlobs = new Set<string>();
	for (const n of Object.values(nodes)) {
		if (!n.deleted && n.blobId) liveBlobs.add(n.blobId);
		if (!n.deleted && n.parentBlobId) liveBlobs.add(n.parentBlobId);
	}
	const nextRetired: Record<string, { bucket: string; retiredAt: number }> = {};
	const toDelete: Array<{ objectId: string; bucket: string }> = [];

	for (const b of remoteBlobs) {
		if (liveBlobs.has(b.objectId)) continue;
		const prev = retiredBlobs[b.objectId];
		const retiredAt = prev?.retiredAt ?? now;
		if (now - retiredAt >= graceMs) {
			toDelete.push(b);
		} else {
			nextRetired[b.objectId] = { bucket: b.bucket, retiredAt };
		}
	}
	return { toDelete, nextRetired };
}

/**
 * Full disaster-recovery reconstruction of the virtual filesystem strictly from
 * encrypted `.abx` blob headers (even if snapshot and all deltas were lost).
 */
export function reconstructVfsFromBlobs(
	blobs: Array<{ objectId: string; bucket: string; meta: BlobMetaV2; size?: number }>,
): Record<string, VfsNode> {
	const byNode = new Map<string, Array<{ objectId: string; bucket: string; meta: BlobMetaV2; size?: number }>>();
	for (const b of blobs) {
		if (!b.meta?.nodeId || !b.meta?.path) continue;
		const arr = byNode.get(b.meta.nodeId);
		if (arr) arr.push(b);
		else byNode.set(b.meta.nodeId, [b]);
	}

	const nodes: Record<string, VfsNode> = {};
	const folderPaths = new Set<string>();

	for (const [nodeId, versions] of byNode) {
		const referencedParents = new Set(versions.map((v) => v.meta.parentBlob).filter((p): p is string => typeof p === 'string' && p.length > 0));
		const heads = versions.filter((v) => !referencedParents.has(v.objectId));
		const candidates = heads.length ? heads : versions;
		candidates.sort((a, b) => (b.meta.mtime ?? 0) - (a.meta.mtime ?? 0) || (a.objectId < b.objectId ? 1 : -1));
		const head = candidates[0];
		const path = normalizeVfsPath(head.meta.path);
		nodes[nodeId] = {
			nodeId,
			kind: 'file',
			path,
			deleted: false,
			blobId: head.objectId,
			bucket: head.bucket,
			parentBlobId: head.meta.parentBlob ?? undefined,
			contentSha256: head.meta.sha256,
			size: head.size,
			mtime: head.meta.mtime || Date.now(),
			clock: versions.length,
			writer: 'recovered',
			updatedAt: head.meta.mtime || Date.now(),
		};
		const parts = path.split('/');
		for (let i = 1; i < parts.length; i++) folderPaths.add(parts.slice(0, i).join('/'));
	}

	let folderIdx = 0;
	for (const fp of [...folderPaths].sort()) {
		const id = `recovered-dir-${(++folderIdx).toString(16).padStart(8, '0')}`;
		nodes[id] = {
			nodeId: id,
			kind: 'folder',
			path: fp,
			deleted: false,
			mtime: Date.now(),
			clock: 1,
			writer: 'recovered',
			updatedAt: Date.now(),
		};
	}

	return nodes;
}
