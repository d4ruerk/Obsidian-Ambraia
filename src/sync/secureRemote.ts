import type { ChangeFeed, RemoteAPI, RemoteFile } from './types';
import { IntegrityError } from './engine';
import {
	BlobMetaV2,
	decryptBlobV2,
	decryptIndexRecordV2,
	deriveBucketNames,
	deriveMetaDirName,
	encryptBlobV2,
	encryptIndexRecordV2,
	KEYFILE_V1,
	KEYFILE_V2,
	KeyfileV1,
	KeyfileV2,
	parseKeyfileLegacy,
	parseKeyfileV2,
	randomHex,
} from './crypto';
import { reconstructVfsFromBlobs, VfsDelta, VfsNode, VfsSnapshot } from './vfs';

export type EncryptionErrorKind =
	| 'remote-encrypted'
	| 'keyfile-missing'
	| 'keyfile-missing-tamper'
	| 'keyfile-changed'
	| 'legacy-v1-upgrade';

export class EncryptionStateError extends Error {
	constructor(public kind: EncryptionErrorKind) {
		super(kind);
	}
}

export interface RemoteBlobRef {
	objectId: string;
	bucket: string;
	file: RemoteFile;
}

export interface VfsRemoteInventory {
	keyfileFile: RemoteFile;
	metaFolder: RemoteFile | null;
	bucketFolders: Map<string, RemoteFile>;
	snapshots: RemoteFile[];
	deltas: RemoteFile[];
	devices: RemoteFile[];
	blobs: Map<string, RemoteBlobRef>;
}

const SNAP_RE = /^snap_([a-f0-9]{32})\.abx$/;
const DELTA_RE = /^dlt_([a-f0-9]{16})_(\d{8})_([a-f0-9]{8})\.abx$/;
const DEV_RE = /^dev_([a-f0-9]{16})\.abx$/;
const BLOB_RE = /^([a-f0-9]{32})\.abx$/;

/**
 * Guarded RemoteAPI wrapper for unencrypted targets: fails immediately if a keyfile
 * appears on the cloud (so a plain device never writes plaintext over an encrypted vault).
 */
export class PlainGuardRemote implements RemoteAPI {
	constructor(readonly inner: RemoteAPI) {}

	get maxFileSize() {
		return this.inner.maxFileSize;
	}
	get probe() {
		return this.inner.probe;
	}
	get changes(): ChangeFeed | undefined {
		const inner = this.inner.changes;
		if (!inner) return undefined;
		return {
			start: () => inner.start(),
			list: async (token: string) => {
				const res = await inner.list(token);
				for (const c of res.changes) {
					if (!c.removed && c.file && !c.file.isFolder && (c.file.name === KEYFILE_V2 || c.file.name === KEYFILE_V1)) {
						throw new EncryptionStateError('remote-encrypted');
					}
				}
				return res;
			},
		};
	}
	space() {
		return this.inner.space ? this.inner.space() : Promise.resolve(null);
	}
	vaultFolders() {
		return this.inner.vaultFolders ? this.inner.vaultFolders() : Promise.resolve([]);
	}
	listFolders(parentPath = '') {
		return this.inner.listFolders ? this.inner.listFolders(parentPath) : this.vaultFolders();
	}
	findRoot() {
		return this.inner.findRoot();
	}
	createRoot() {
		return this.inner.createRoot();
	}
	async listAll(rootId: string): Promise<RemoteFile[]> {
		const all = await this.inner.listAll(rootId);
		for (const f of all) {
			if (!f.isFolder && f.parentId === rootId && (f.name === KEYFILE_V2 || f.name === KEYFILE_V1)) {
				throw new EncryptionStateError('remote-encrypted');
			}
		}
		return all;
	}
	findChild(parentId: string, name: string) {
		return this.inner.findChild(parentId, name);
	}
	createFolder(name: string, parentId: string) {
		return this.inner.createFolder(name, parentId);
	}
	upload(name: string, parentId: string, data: ArrayBuffer) {
		return this.inner.upload(name, parentId, data);
	}
	update(id: string, data: ArrayBuffer, prev?: RemoteFile) {
		return this.inner.update(id, data, prev);
	}
	move(id: string, name: string, newParentId: string, oldParentId: string | null) {
		return this.inner.move(id, name, newParentId, oldParentId);
	}
	trash(id: string) {
		return this.inner.trash(id);
	}
	trashTree(id: string) {
		return this.inner.trashTree ? this.inner.trashTree(id) : this.inner.trash(id);
	}
	permanentDelete(id: string) {
		return this.inner.permanentDelete ? this.inner.permanentDelete(id) : this.trashTree(id);
	}
	download(id: string) {
		return this.inner.download(id);
	}
}

/**
 * Opaque VFS cloud storage for Protected Mode v2.
 * All files are stored as random-named `ABX2` blobs inside 16 random bucket folders (`d_<12-hex>`)
 * plus a random metadata directory (`m_<12-hex>`) holding encrypted snapshots and per-device deltas.
 */
export class VfsRemoteStorage {
	rootId: string | null = null;
	private bucketNamesPromise: Promise<string[]> | null = null;
	private metaDirNamePromise: Promise<string> | null = null;
	private bucketCache = new Map<string, RemoteFile>();
	private bucketInFlight = new Map<string, Promise<RemoteFile>>();
	private metaDirCache: RemoteFile | null = null;
	private metaDirInFlight: Promise<RemoteFile> | null = null;

	constructor(
		readonly inner: RemoteAPI,
		readonly dek: Uint8Array,
		readonly keyfile: KeyfileV2,
		readonly protectedLocked: boolean,
		public keyRev?: string,
	) {}

	get vaultId(): string {
		return this.keyfile.vaultId;
	}

	get maxFileSize(): number | undefined {
		return this.inner.maxFileSize ? Math.floor(this.inner.maxFileSize * 0.88) - 512 : undefined;
	}

	space() {
		return this.inner.space ? this.inner.space() : Promise.resolve(null);
	}

	private bucketNames(): Promise<string[]> {
		return (this.bucketNamesPromise ??= deriveBucketNames(this.dek, this.vaultId, 16));
	}

	private metaDirName(): Promise<string> {
		return (this.metaDirNamePromise ??= deriveMetaDirName(this.dek, this.vaultId));
	}

	async ensureRoot(create = true): Promise<RemoteFile> {
		let r = await this.inner.findRoot();
		if (!r) {
			if (this.protectedLocked) throw new EncryptionStateError('keyfile-missing-tamper');
			if (!create) throw new EncryptionStateError('keyfile-missing');
			r = await this.inner.createRoot();
		}
		this.rootId = r.id;
		return r;
	}

	async verifyKeyfile(rootId: string, candidate?: RemoteFile | null): Promise<RemoteFile> {
		const f = candidate !== undefined ? candidate : await this.inner.findChild(rootId, KEYFILE_V2);
		if (!f || f.isFolder) {
			throw new EncryptionStateError(this.protectedLocked ? 'keyfile-missing-tamper' : 'keyfile-missing');
		}
		if (this.keyRev && f.rev && f.rev !== this.keyRev) {
			const parsed = parseKeyfileV2(await this.inner.download(f.id));
			if (
				parsed.vaultId !== this.vaultId ||
				parsed.kid !== this.keyfile.kid ||
				parsed.commit !== this.keyfile.commit ||
				parsed.wrapCt !== this.keyfile.wrapCt
			) {
				throw new EncryptionStateError('keyfile-changed');
			}
			this.keyRev = f.rev;
		}
		return f;
	}

	async scanInventory(rootId: string): Promise<VfsRemoteInventory> {
		this.rootId = rootId;
		const all = await this.inner.listAll(rootId);
		const kfFile = all.find((f) => !f.isFolder && f.parentId === rootId && f.name === KEYFILE_V2) ?? null;
		const keyfileFile = await this.verifyKeyfile(rootId, kfFile);

		const buckets = new Set(await this.bucketNames());
		const metaName = await this.metaDirName();

		const bucketFolders = new Map<string, RemoteFile>();
		let metaFolder: RemoteFile | null = null;
		const metaFolderIds = new Set<string>();

		const bucketIdToName = new Map<string, string>();
		for (const f of all) {
			if (!f.isFolder || f.parentId !== rootId) continue;
			if (f.name === metaName) {
				metaFolderIds.add(f.id);
				if (!metaFolder) {
					metaFolder = f;
					this.metaDirCache = f;
				}
			} else if (buckets.has(f.name)) {
				// Map all duplicate bucket folder ids so blobs in any duplicate remain visible (#72)
				bucketIdToName.set(f.id, f.name);
				if (!bucketFolders.has(f.name)) {
					bucketFolders.set(f.name, f);
					this.bucketCache.set(f.name, f);
				}
			}
		}

		const snapshots: RemoteFile[] = [];
		const deltas: RemoteFile[] = [];
		const devices: RemoteFile[] = [];
		const blobs = new Map<string, RemoteBlobRef>();

		for (const f of all) {
			if (f.isFolder || !f.parentId) continue;
			if (metaFolderIds.has(f.parentId)) {
				if (SNAP_RE.test(f.name)) snapshots.push(f);
				else if (DELTA_RE.test(f.name)) deltas.push(f);
				else if (DEV_RE.test(f.name)) devices.push(f);
			} else {
				const bName = bucketIdToName.get(f.parentId);
				if (bName) {
					const m = BLOB_RE.exec(f.name);
					if (m) blobs.set(m[1], { objectId: m[1], bucket: bName, file: f });
				}
			}
		}

		return { keyfileFile, metaFolder, bucketFolders, snapshots, deltas, devices, blobs };
	}

	private async ensureSubdir(name: string): Promise<RemoteFile> {
		const rootId = this.rootId ?? (await this.ensureRoot()).id;
		const existing = await this.inner.findChild(rootId, name);
		if (existing && existing.isFolder) return existing;
		try {
			return await this.inner.createFolder(name, rootId);
		} catch (e) {
			const retry = await this.inner.findChild(rootId, name);
			if (retry && retry.isFolder) return retry;
			throw e;
		}
	}

	async ensureBucket(bucketName: string): Promise<RemoteFile> {
		const cached = this.bucketCache.get(bucketName);
		if (cached) return cached;
		let p = this.bucketInFlight.get(bucketName);
		if (!p) {
			p = this.ensureSubdir(bucketName).then(
				(f) => {
					this.bucketCache.set(bucketName, f);
					this.bucketInFlight.delete(bucketName);
					return f;
				},
				(e) => {
					this.bucketInFlight.delete(bucketName);
					throw e;
				},
			);
			this.bucketInFlight.set(bucketName, p);
		}
		return p;
	}

	async ensureMetaDir(): Promise<RemoteFile> {
		if (this.metaDirCache) return this.metaDirCache;
		if (!this.metaDirInFlight) {
			this.metaDirInFlight = this.metaDirName()
				.then((name) => this.ensureSubdir(name))
				.then(
					(f) => {
						this.metaDirCache = f;
						this.metaDirInFlight = null;
						return f;
					},
					(e) => {
						this.metaDirInFlight = null;
						throw e;
					},
				);
		}
		return this.metaDirInFlight;
	}

	async bucketForBlob(objectId: string): Promise<string> {
		const names = await this.bucketNames();
		const idx = parseInt(objectId.slice(0, 4), 16) % names.length;
		return names[idx];
	}

	async uploadBlob(meta: BlobMetaV2, content: ArrayBuffer): Promise<{ objectId: string; bucket: string; file: RemoteFile }> {
		const { objectId, data } = await encryptBlobV2(this.dek, this.vaultId, meta, content);
		const bucket = await this.bucketForBlob(objectId);
		const dir = await this.ensureBucket(bucket);
		const file = await this.inner.upload(`${objectId}.abx`, dir.id, data);
		return { objectId, bucket, file };
	}

	async downloadBlob(bucket: string, objectId: string, file?: RemoteFile): Promise<{ objectId: string; meta: BlobMetaV2; content: ArrayBuffer }> {
		let target = file;
		if (!target) {
			const dir = await this.ensureBucket(bucket);
			target = (await this.inner.findChild(dir.id, `${objectId}.abx`)) ?? undefined;
		}
		if (!target) throw new Error(`Missing blob ${objectId}`);
		const raw = await this.inner.download(target.id);
		return decryptBlobV2(this.dek, this.vaultId, raw, objectId);
	}

	async deleteBlobFile(fileId: string): Promise<void> {
		if (this.inner.permanentDelete) await this.inner.permanentDelete(fileId);
		else await this.inner.trash(fileId);
	}

	async writeDelta(deviceTag: string, delta: VfsDelta): Promise<RemoteFile> {
		const dir = await this.ensureMetaDir();
		const seqStr = String(delta.seq).padStart(8, '0');
		const name = `dlt_${deviceTag}_${seqStr}_${randomHex(4)}.abx`;
		const buf = await encryptIndexRecordV2(this.dek, this.vaultId, name, delta);
		return this.inner.upload(name, dir.id, buf);
	}

	async readDelta(file: RemoteFile): Promise<VfsDelta> {
		const buf = await this.inner.download(file.id);
		return decryptIndexRecordV2<VfsDelta>(this.dek, this.vaultId, file.name, buf);
	}

	async writeSnapshot(snap: VfsSnapshot): Promise<RemoteFile> {
		const dir = await this.ensureMetaDir();
		const name = `snap_${snap.snapId}.abx`;
		const buf = await encryptIndexRecordV2(this.dek, this.vaultId, name, snap);
		return this.inner.upload(name, dir.id, buf);
	}

	async readSnapshot(file: RemoteFile): Promise<VfsSnapshot> {
		const buf = await this.inner.download(file.id);
		return decryptIndexRecordV2<VfsSnapshot>(this.dek, this.vaultId, file.name, buf);
	}

	async deleteMetaFile(fileId: string): Promise<void> {
		if (this.inner.permanentDelete) await this.inner.permanentDelete(fileId);
		else await this.inner.trash(fileId);
	}

	async reconstructFromBlobs(blobs: Map<string, RemoteBlobRef>): Promise<Record<string, VfsNode>> {
		const parsed: Array<{ objectId: string; bucket: string; meta: BlobMetaV2; size?: number }> = [];
		const list = [...blobs.values()];
		let idx = 0;
		const worker = async () => {
			while (idx < list.length) {
				const ref = list[idx++];
				try {
					const d = await this.downloadBlob(ref.bucket, ref.objectId, ref.file);
					parsed.push({ objectId: d.objectId, bucket: ref.bucket, meta: d.meta, size: d.content.byteLength });
				} catch (e) {
					// Skip only integrity errors; propagate network/auth errors (#73)
					if (!(e instanceof IntegrityError)) throw e;
				}
			}
		};
		const conc = Math.min(4, list.length || 1);
		await Promise.all(Array.from({ length: conc }, () => worker()));
		return reconstructVfsFromBlobs(parsed);
	}
}

export async function readKeyfileV2(remote: RemoteAPI, rootId: string): Promise<{ file: RemoteFile; keyfile: KeyfileV2 } | null> {
	const f = await remote.findChild(rootId, KEYFILE_V2);
	if (!f || f.isFolder) return null;
	return { file: f, keyfile: parseKeyfileV2(await remote.download(f.id)) };
}

export async function writeKeyfileV2(remote: RemoteAPI, rootId: string, k: KeyfileV2, existing?: RemoteFile | null): Promise<RemoteFile> {
	const data = new TextEncoder().encode(JSON.stringify(k, null, 1)).buffer;
	return existing ? remote.update(existing.id, data, existing) : remote.upload(KEYFILE_V2, rootId, data);
}

export async function readKeyfileLegacy(remote: RemoteAPI, rootId: string): Promise<{ file: RemoteFile; keyfile: KeyfileV1 } | null> {
	const f = await remote.findChild(rootId, KEYFILE_V1);
	if (!f || f.isFolder) return null;
	return { file: f, keyfile: parseKeyfileLegacy(await remote.download(f.id)) };
}

export type AnyRemoteKeyfile =
	| { version: 2; file: RemoteFile; keyfile: KeyfileV2 }
	| { version: 1; file: RemoteFile; keyfile: KeyfileV1 };

export async function readAnyKeyfile(remote: RemoteAPI, rootId: string): Promise<AnyRemoteKeyfile | null> {
	const v2 = await readKeyfileV2(remote, rootId);
	if (v2) return { version: 2, ...v2 };
	const v1 = await readKeyfileLegacy(remote, rootId);
	if (v1) return { version: 1, ...v1 };
	return null;
}
