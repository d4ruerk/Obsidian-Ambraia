import { ensureStateDir } from '../storage';
import { App, Notice, Platform, requestUrl, TAbstractFile, TFolder } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { SyncEngine, NetworkError, AuthError, RootMissingError, MassDeleteError, LimitError, LocalSpaceError, QuotaError } from './engine';
import { VfsSyncEngine } from './vfsEngine';
import { formatBytes } from './health';
import { cleanPath, HttpFn, redact } from './http';
import { Credentials, makeRemote, ProviderId, providerMeta, Remote } from './providers';
import { ObsidianLocal } from './obsidianLocal';
import { emptyReport, emptyState, migrateState, Space, SyncReport, SyncState } from './types';
import {
	EncryptionStateError,
	PlainGuardRemote,
	readAnyKeyfile,
	readKeyfileV2,
	VfsRemoteStorage,
	writeKeyfileV2,
} from './secureRemote';
import {
	b64,
	createVaultKeyfileV2,
	decNameLegacyV1,
	decryptLegacyV1,
	deriveCircleKey,
	deriveDeviceTag,
	derivePairCheckKey,
	KEYFILE_V1,
	KEYFILE_V2,
	KeyfileV2,
	rewrapVaultKeyfileV2,
	sha256Hex,
	unb64,
	unlockKeyfileLegacy,
	unlockVaultKeyfileV2,
} from './crypto';
import { emptyVfsState, newNodeId, normalizeVfsPath, VfsSnapshot } from './vfs';
import {
	DeviceCommand,
	DeviceIntro,
	DeviceRegistry,
	deviceId,
	deviceName,
	devicesFolder,
	isControlPath,
	legacyDevicesFolder,
	moveLegacyRegistry,
	platformName,
	RegistryKeys,
	TrustState,
} from './devices';
import { LogModal, MassDeleteModal } from './modals';
import type { SyncHub } from './hub';
import type { SyncTarget } from '../settings';
import { tx } from '../i18n';

export { LogModal };

export type SyncStatus = 'off' | 'idle' | 'syncing' | 'offline' | 'error' | 'auth' | 'paused' | 'locked' | 'full';

export interface Problem {
	kind: 'quota' | 'outage' | 'limit' | 'unexpected' | 'files' | 'local-space' | 'root';
	msg: string;
	since: number;
	notified?: boolean;
}

const HEALTH = 'ambraia-sync-health';
const MIN = 60_000;
const HOUR = 60 * MIN;
export const QUOTA_RECHECK = 30 * MIN;
export const OUTAGE_AFTER = 10 * MIN;

const SECRET_CREDS = 'ambraia-sync';
const LEGACY_CREDS = ['ambraia-google-drive'];
const SECRET_KEY = 'ambraia-sync-key';
const LOCAL_BASE = 'ambraia-sync-local-base';
export const HANDOFF_FILE = 'link.ambraia';
const BEAT_EVERY = 10 * MIN;

export const obsidianHttp: HttpFn = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, contentType: req.contentType, throw: false });
	let textCache: string | undefined;
	const text = () => {
		if (textCache === undefined) {
			try {
				textCache = res.text;
			} catch {
				textCache = '';
			}
		}
		return textCache;
	};
	return {
		status: res.status,
		headers: res.headers,
		get text() {
			return text();
		},
		get json() {
			try {
				return JSON.parse(text()) as unknown;
			} catch {
				return null;
			}
		},
		get arrayBuffer() {
			return res.arrayBuffer;
		},
	};
};

export interface LogEntry {
	time: number;
	level: 'info' | 'warn' | 'error';
	msg: string;
}

export interface ReformatHooks {
	onProgress?: (msg: string) => void;
	onCommitted?: () => void;
}

export class SyncManager {
	status: SyncStatus = 'off';
	statusDetail = '';
	private registryMoved = false;
	state: SyncState;
	log: LogEntry[] = [];
	private dirty = new Set<string>();
	private running = false;
	private blocked = false;
	private again = false;
	private againFull = false;
	private lastRemoteCheck = 0;
	private lastFull = 0;
	private lastConfigScan = 0;
	private backoffUntil = 0;
	private backoffMs = 0;
	private pushTimer: number | null = null;
	private ticker: number | null = null;
	started = false;
	private creds: Credentials | null = null;
	private inner: Remote | null = null;
	private vfsRemote: VfsRemoteStorage | null = null;
	private plainRemote: PlainGuardRemote | null = null;
	private keyfileCache: KeyfileV2 | null = null;
	/** Unlocked data key (RAM only unless target.remember is true and secretStorage is available). */
	private dek: Uint8Array | null = null;
	/** RAM-only fallback when OS secretStorage is unavailable (never written to localStorage). */
	private memSecrets = new Map<string, string>();
	private pendingMassDelete = false;
	private unlockShown = false;
	quota: { since: number; reason: string } | null = null;
	private quotaProbe = false;
	private quotaCheckAt = 0;
	space: Space | null = null;
	spaceAt = 0;
	private spaceBusy: Promise<Space | null> | null = null;
	private uploadedSinceSpace = 0;
	private plannedBytes = 0;
	problem: Problem | null = null;
	lastOk = 0;
	upgradeProgress = '';
	private upgradingBg: Promise<void> | null = null;
	private failSince = 0;
	private failCount = 0;
	private errStreak = 0;
	private fileFails = new Map<string, number>();
	private saveChain: Promise<void> = Promise.resolve();
	private firstDirtyAt = 0;
	private hotUntil = 0;
	private cachedDevTag: { key: string; tag: string } | null = null;
	statusCode: 'folder_missing' | 'quota' | 'auth' | 'locked' | 'offline' | 'error' | null = null;
	/** True once at least one sync cycle has completed successfully in this session (A3). */
	hasCompletedCycle = false;

	constructor(
		private app: App,
		private plugin: AmbraiaPlugin,
		readonly hub: SyncHub,
		public t: SyncTarget,
	) {
		this.state = emptyState(this.stateKey);
	}

	get id() {
		return this.t.id;
	}

	get settings() {
		return this.plugin.settings;
	}

	private get local(): ObsidianLocal {
		return this.hub.local;
	}

	private sfx(name: string) {
		return this.t.id === 'main' ? name : `${name}-${this.t.id}`;
	}

	get provider(): ProviderId {
		return this.creds?.provider ?? this.t.provider;
	}

	get providerName() {
		return providerMeta(this.provider).name;
	}

	get label() {
		const same = this.hub.managers.filter((m) => m.provider === this.provider).length > 1;
		return same ? `${this.providerName} · ${this.folder}` : this.providerName;
	}

	get folder() {
		return cleanPath(this.t.folder) || defaultFolder(this.app.vault.getName());
	}

	get isFolderProvider() {
		return this.provider === 'mega' || this.provider === 'proton';
	}

	get localBase(): string {
		try {
			return String(this.app.loadLocalStorage(this.sfx(LOCAL_BASE)) ?? '');
		} catch {
			return '';
		}
	}

	setLocalBase(p: string) {
		this.app.saveLocalStorage(this.sfx(LOCAL_BASE), p || null);
		this.inner = null;
		this.vfsRemote = null;
		this.plainRemote = null;
	}

	get stateKey() {
		const p = this.provider;
		if (p === 'gdrive' && this.t.id === 'main') return this.folder;
		return `${p}:${this.isFolderProvider ? this.localBase + '|' : ''}${this.folder}`;
	}

	private get statePath() {
		return `${this.plugin.stateDir}/${this.sfx('sync-state')}.json`;
	}

	private get legacyStatePath() {
		return `${this.pluginDir}/${this.sfx('sync-state')}.json`;
	}

	private get pluginDir() {
		return this.plugin.manifest.dir ?? `${this.app.vault.configDir}/plugins/ambraia`;
	}

	onChange(cb: () => void) {
		this.hub.onChange(cb);
	}

	private emit() {
		this.hub.emit();
	}

	addLog(level: LogEntry['level'], msg: string) {
		this.log.push({ time: Date.now(), level, msg: redact(msg) });
		this.hub.logChanged();
		if (this.log.length > 300) this.log.splice(0, this.log.length - 300);
	}

	// ------------------------------------------------------------ hardened secret storage (OS keychain or RAM only)

	private secret(id: string): string | null {
		try {
			const s = this.app.secretStorage?.getSecret?.(id);
			if (s) return s;
		} catch {
			/* ignore */
		}
		return this.memSecrets.get(id) ?? null;
	}

	private setSecret(id: string, v: string) {
		if (v) this.memSecrets.set(id, v);
		else this.memSecrets.delete(id);
		try {
			this.app.secretStorage?.setSecret?.(id, v);
		} catch {
			/* keychain unavailable: secret remains in RAM only */
		}
	}

	/** Migrates any legacy plaintext secrets out of localStorage and purges them permanently. */
	cleanupLegacyLocalSecrets() {
		const ls = this.app as unknown as { loadLocalStorage?: (k: string) => unknown; saveLocalStorage?: (k: string, v: unknown) => void };
		if (typeof ls.loadLocalStorage !== 'function' || typeof ls.saveLocalStorage !== 'function') return;
		const keys = [
			this.sfx(SECRET_CREDS),
			this.sfx(SECRET_KEY),
			this.sfx('ambraia-circle'),
			this.sfx('ambraia-circle-trust'),
			this.sfx('ambraia-circle-cert'),
			this.sfx('ambraia-circle-owner'),
			this.sfx('ambraia-circle-intro'),
			...LEGACY_CREDS,
			'ambraia-device-sign',
		];
		for (const k of keys) {
			try {
				const old = ls.loadLocalStorage(k);
				if (typeof old === 'string' && old) {
					if (!this.secret(k) && k !== 'ambraia-device-sign' && k !== this.sfx('ambraia-circle-cert')) {
						try {
							this.app.secretStorage?.setSecret?.(k, old);
						} catch {
							this.memSecrets.set(k, old);
						}
					}
					ls.saveLocalStorage(k, null);
				}
			} catch {
				/* ignore */
			}
		}
	}

	loadCredentials(): Credentials | null {
		let raw = this.secret(this.sfx(SECRET_CREDS));
		let legacy = false;
		if (!raw && this.t.id === 'main') {
			for (const id of LEGACY_CREDS) if ((raw = this.secret(id))) break;
			legacy = !!raw;
		}
		if (!raw) return null;
		try {
			const c = JSON.parse(raw) as Credentials;
			if (!c.provider) c.provider = 'gdrive';
			if (legacy) {
				this.setSecret(SECRET_CREDS, JSON.stringify(c));
				for (const id of LEGACY_CREDS) this.setSecret(id, '');
			}
			return c;
		} catch {
			return null;
		}
	}

	async saveCredentials(c: Credentials | null) {
		this.setSecret(this.sfx(SECRET_CREDS), c ? JSON.stringify(c) : '');
		this.creds = c;
		this.inner = null;
		this.vfsRemote = null;
		this.plainRemote = null;
		if (c && this.t.provider !== c.provider) {
			this.t.provider = c.provider;
			await this.plugin.saveSettings();
		}
	}

	get connected() {
		const c = this.creds;
		if (!c) return false;
		if (c.provider === 'mega' || c.provider === 'proton') return !!this.localBase;
		return !!(c.refreshToken || c.accessToken);
	}

	get credentials() {
		return this.creds;
	}

	private remoteFor(c: Credentials, folder = this.folder): Remote {
		if (this.hub.remoteFactory) return this.hub.remoteFactory(c, folder);
		return makeRemote(obsidianHttp, c, {
			folder,
			localBase: this.localBase,
			configDir: this.app.vault.configDir,
			onRotate: (n) => {
				this.creds = n;
				this.setSecret(this.sfx(SECRET_CREDS), JSON.stringify(n));
			},
		}).remote;
	}

	private getInner(): Remote {
		if (!this.creds) throw new AuthError('not-connected');
		if (!this.inner) this.inner = this.remoteFor(this.creds);
		return this.inner;
	}

	async test(c: Credentials): Promise<string> {
		const r = this.remoteFor(c);
		await r.findRoot();
		try {
			return (await r.account?.()) || providerMeta(c.provider).name;
		} catch {
			return providerMeta(c.provider).name;
		}
	}

	// ------------------------------------------------------------ data key

	private cachedKey(kid: string, vaultId: string): Uint8Array | null {
		if (this.dek && this.t.vaultId === vaultId && (!this.state.keyKid || this.state.keyKid === kid)) return this.dek;
		const raw = this.secret(this.sfx(SECRET_KEY));
		if (!raw) return null;
		try {
			const o = JSON.parse(raw) as { kid: string; vaultId?: string; k: string };
			if (o.kid !== kid) return null;
			if (o.vaultId && o.vaultId !== vaultId) return null;
			return unb64(o.k);
		} catch {
			return null;
		}
	}

	keepKey(kid: string, vaultId: string, dek: Uint8Array) {
		this.dek = new Uint8Array(dek);
		this.cachedDevTag = null;
		try {
			this.setSecret(this.sfx(SECRET_KEY), this.t.remember ? JSON.stringify({ kid, vaultId, k: b64(dek) }) : '');
		} catch {
			/* memory only */
		}
	}

	forgetKey() {
		if (this.dek) this.dek.fill(0);
		this.dek = null;
		this.cachedDevTag = null;
		this.keyfileCache = null;
		try {
			this.setSecret(this.sfx(SECRET_KEY), '');
		} catch {
			/* ignore */
		}
	}

	get unlocked() {
		return !!this.dek;
	}

	/** Used by pairLink.ts to obtain the cached/remote KeyfileV2 and pairCheckKey. */
	async getPairingCrypto(): Promise<{ keyfile: KeyfileV2; pairCheckKey: Uint8Array } | null> {
		if (!this.t.protected) return null;
		if (!this.dek) await this.prepare().catch(() => false);
		if (!this.dek) return null;
		let kf = this.keyfileCache;
		if (!kf) {
			const inner = this.getInner();
			const root = await inner.findRoot();
			kf = root ? (await readKeyfileV2(inner, root.id))?.keyfile ?? null : null;
			this.keyfileCache = kf;
		}
		if (!kf) return null;
		return { keyfile: kf, pairCheckKey: await derivePairCheckKey(this.dek, kf.vaultId) };
	}

	private async prepare(): Promise<boolean> {
		const inner = this.getInner();
		const root = await inner.findRoot();
		const anyKf = root ? await readAnyKeyfile(inner, root.id) : null;

		if (!anyKf) {
			if (this.t.protectedLocked) {
				this.dek = null;
				this.vfsRemote = null;
				this.stop('error');
				throw new EncryptionStateError('keyfile-missing-tamper');
			}
			if (this.t.protected) {
				this.dek = null;
				this.setLocked();
				throw new EncryptionStateError('keyfile-missing');
			}
			this.vfsRemote = null;
			this.plainRemote = new PlainGuardRemote(inner);
			return true;
		}

		// Legacy v1 vault detected: lock until unlocked & auto-upgraded to v2
		if (anyKf.version === 1) {
			if (!this.t.protected || !this.t.protectedLocked) {
				this.t.protected = true;
				this.t.protectedLocked = true;
				await this.plugin.saveSettings();
			}
			this.dek = null;
			this.setLocked();
			return false;
		}

		const kf = anyKf.keyfile;
		this.keyfileCache = kf;
		if (!this.t.protected || !this.t.protectedLocked || this.t.vaultId !== kf.vaultId) {
			this.t.protected = true;
			this.t.protectedLocked = true;
			this.t.vaultId = kf.vaultId;
			await this.plugin.saveSettings();
			this.addLog('info', tx('La cartella nel cloud ha la Protezione Completa attiva: serve la chiave principale.'));
		}

		const dek = this.cachedKey(kf.kid, kf.vaultId);
		if (!dek) {
			this.dek = null;
			this.setLocked();
			return false;
		}
		this.dek = dek;
		// Rotating keyKid within the same vaultId must not wipe the VFS index (#203)
		if (!this.state.vfs || this.state.vfs.vaultId !== kf.vaultId) {
			this.resetStateMemory();
			this.state.vfs = emptyVfsState(kf.vaultId);
		}
		this.state.keyKid = kf.kid;
		this.plainRemote = null;
		this.vfsRemote = new VfsRemoteStorage(inner, dek, kf, this.t.protectedLocked, anyKf.file.rev);
		this.vfsRemote.rootId = root!.id;
		return true;
	}

	private setLocked() {
		this.plainRemote = null;
		this.vfsRemote = null;
		this.stop('locked');
		if (!this.unlockShown) {
			this.unlockShown = true;
			this.hub.requestUnlock(this);
		}
	}

	openUnlock() {
		this.hub.openUnlock(this);
	}

	async verifyKey(password: string): Promise<Uint8Array> {
		const inner = this.getInner();
		const root = await inner.findRoot();
		const anyKf = root ? await readAnyKeyfile(inner, root.id) : null;
		if (!anyKf) throw new EncryptionStateError(this.t.protectedLocked ? 'keyfile-missing-tamper' : 'keyfile-missing');
		if (anyKf.version === 1) return unlockKeyfileLegacy(anyKf.keyfile, password);
		return unlockVaultKeyfileV2(anyKf.keyfile, password);
	}

	async unlock(password: string, remember: boolean) {
		const inner = this.getInner();
		const root = await inner.findRoot();
		const anyKf = root ? await readAnyKeyfile(inner, root.id) : null;
		if (!anyKf || !root) throw new EncryptionStateError(this.t.protectedLocked ? 'keyfile-missing-tamper' : 'keyfile-missing');

		if (anyKf.version === 1) {
			const v1Dek = await unlockKeyfileLegacy(anyKf.keyfile, password);
			await this.migrateLegacyV1ToV2(inner, root.id, anyKf.file, anyKf.keyfile, v1Dek, password, remember);
			return;
		}

		const dek = await unlockVaultKeyfileV2(anyKf.keyfile, password);
		this.t.remember = remember;
		this.t.protected = true;
		this.t.protectedLocked = true;
		this.t.vaultId = anyKf.keyfile.vaultId;
		await this.plugin.saveSettings();
		this.keyfileCache = anyKf.keyfile;
		this.keepKey(anyKf.keyfile.kid, anyKf.keyfile.vaultId, dek);
		this.plainRemote = null;
		this.vfsRemote = null;
		this.unlockShown = false;
		if (this.t.enabled) this.start();
	}

	/** Silent one-way upgrade from legacy v1.1.0 encrypted folder to v2 VFS protected vault. */
	private async migrateLegacyV1ToV2(
		inner: Remote,
		rootId: string,
		v1File: import('./types').RemoteFile,
		v1Kf: import('./crypto').KeyfileV1,
		v1Dek: Uint8Array,
		password: string,
		remember: boolean,
	) {
		const all = await inner.listAll(rootId);
		const folders = new Map<string, string>();
		for (const f of all) {
			if (!f.isFolder) continue;
			const name = v1Kf.names ? await decNameLegacyV1(v1Dek, f.name) : f.name;
			if (name !== null) folders.set(f.id, name);
		}
		const resolvePath = (f: import('./types').RemoteFile, ownNameOverride?: string | null): string | null => {
			const segs: string[] = [];
			let cur: import('./types').RemoteFile | undefined = f;
			let guard = 0;
			while (cur && cur.parentId && cur.parentId !== rootId && guard++ < 64) {
				const pname = folders.get(cur.parentId);
				if (!pname) return null;
				segs.unshift(pname);
				cur = all.find((x) => x.id === cur!.parentId);
			}
			const ownName = ownNameOverride !== undefined ? ownNameOverride : (v1Kf.names ? null : f.name);
			return ownName ? [...segs, ownName].join('/') : null;
		};

		const { keyfile, dek } = await createVaultKeyfileV2(password);
		const kfFile = await writeKeyfileV2(inner, rootId, keyfile, null);
		const vfsRemote = new VfsRemoteStorage(inner, dek, keyfile, true, kfFile.rev);
		vfsRemote.rootId = rootId;
		const vfs = emptyVfsState(keyfile.vaultId);
		const newBase: Record<string, import('./types').BaseEntry> = {};
		const me = deviceId(this.app);
		const legacyFilesToRemove: import('./types').RemoteFile[] = [];

		for (const f of all) {
			if (f.isFolder || f.id === v1File.id || f.name === KEYFILE_V1 || f.name === KEYFILE_V2) continue;
			let path = v1Kf.names ? await decNameLegacyV1(v1Dek, f.name) : f.name;
			if (path && f.parentId && f.parentId !== rootId) {
				const prefix = resolvePath(f, path);
				if (prefix) path = prefix;
			}
			if (!path) continue;
			try {
				const encData = await inner.download(f.id);
				const plain = await decryptLegacyV1(v1Dek, encData);
				const sha = await sha256Hex(plain);
				const norm = normalizeVfsPath(path);
				const nodeId = newNodeId();
				const mtime = Date.parse(f.modifiedTime ?? '') || Date.now();
				const up = await vfsRemote.uploadBlob({ nodeId, path: norm, mtime, sha256: sha, parentBlob: null }, plain);
				vfs.clock += 1;
				vfs.nodes[nodeId] = {
					nodeId,
					kind: 'file',
					path: norm,
					deleted: false,
					blobId: up.objectId,
					bucket: up.bucket,
					contentSha256: sha,
					size: plain.byteLength,
					mtime,
					clock: vfs.clock,
					writer: me,
					updatedAt: Date.now(),
					pathClock: vfs.clock,
					pathWriter: me,
					contentClock: vfs.clock,
					contentWriter: me,
				};
				newBase[norm] = { id: nodeId, nodeId, isFolder: false, sha256: sha, blobId: up.objectId, bucket: up.bucket, mtime, size: plain.byteLength };
				legacyFilesToRemove.push(f);
			} catch {
				/* skip unreadable legacy entry */
			}
		}

		const snap: VfsSnapshot = {
			v: 2,
			snapId: vfs.vaultId.slice(0, 32),
			createdAt: Date.now(),
			maxClock: vfs.clock,
			nodes: vfs.nodes,
			incorporatedDeltas: [],
		};
		await vfsRemote.writeSnapshot(snap);
		vfs.seenSnapId = snap.snapId;

		this.t.remember = remember;
		this.t.protected = true;
		this.t.protectedLocked = true;
		this.t.vaultId = keyfile.vaultId;
		await this.plugin.saveSettings();
		this.keyfileCache = keyfile;
		this.keepKey(keyfile.kid, keyfile.vaultId, dek);
		this.resetStateMemory();
		this.state.keyKid = keyfile.kid;
		this.state.vfs = vfs;
		this.state.base = newBase;
		await this.saveStateNow();
		this.plainRemote = null;
		this.vfsRemote = vfsRemote;
		this.unlockShown = false;

		await (inner.permanentDelete ? inner.permanentDelete(v1File.id) : inner.trash(v1File.id)).catch(() => undefined);
		// Remove migrated v1 ciphertext files so orphans don't linger on cloud (#205)
		const rmPool = async <T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) => {
			let idx = 0;
			await Promise.all(
				Array.from({ length: Math.min(concurrency, items.length) }, async () => {
					while (idx < items.length) await fn(items[idx++]);
				}),
			);
		};
		await rmPool(legacyFilesToRemove, 4, async (f) => {
			if (f.name === KEYFILE_V2 || f.name === '.ambraia') return;
			await (inner.permanentDelete ? inner.permanentDelete(f.id) : inner.trash(f.id)).catch(() => undefined);
		});
		if (this.t.enabled) this.start();
	}

	async vaultFolders(): Promise<string[]> {
		try {
			return ((await this.getInner().vaultFolders?.()) ?? []).filter((f) => !isControlPath(f));
		} catch {
			return [];
		}
	}

	async chainFolders(provider: string): Promise<Map<string, string[]>> {
		const out = new Map<string, string[]>();
		const me = deviceId(this.app);
		for (const m of this.hub.managers) {
			if (!m.connected || m === this) continue;
			try {
				const reg = await m.registry();
				for (const e of (await reg?.list(me)) ?? []) {
					if (e.info.id === me) continue;
					for (const x of e.info.folders ?? []) {
						if (x.p !== provider || typeof x.f !== 'string') continue;
						const names = out.get(x.f) ?? [];
						if (!names.includes(e.info.name)) names.push(e.info.name);
						out.set(x.f, names);
					}
				}
			} catch {
				/* offline */
			}
		}
		return out;
	}

	clearRemoteCache() {
		this.inner = null;
		this.plainRemote = null;
		this.vfsRemote = null;
	}

	async inspectRemote(): Promise<{ keyfile: KeyfileV2 | null; legacy: boolean; hasFiles: boolean }> {
		const inner = this.getInner();
		const root = await inner.findRoot();
		if (!root) return { keyfile: null, legacy: false, hasFiles: false };
		const anyKf = await readAnyKeyfile(inner, root.id);
		const all = await inner.listAll(root.id);
		const hasFiles = all.some((f) => !(f.parentId === root.id && (f.name === KEYFILE_V2 || f.name === KEYFILE_V1)));
		if (!anyKf) return { keyfile: null, legacy: false, hasFiles };
		if (anyKf.version === 1) return { keyfile: null, legacy: true, hasFiles };
		return { keyfile: anyKf.keyfile, legacy: false, hasFiles };
	}

	private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
		this.blocked = true;
		try {
			while (this.running) await new Promise((r) => window.setTimeout(r, 100));
			return await fn();
		} finally {
			this.blocked = false;
		}
	}

	/**
	 * Irreversible one-way migration from unencrypted (or empty) remote folder to
	 * Protected Mode v2 (`ABX2` random blobs + VFS + `.ambraia-vault.json`).
	 * Refuses any downgrade path.
	 */
	async upgradeToProtected(password: string, hooks: ReformatHooks = {}) {
		if (this.t.protected && this.t.protectedLocked) {
			throw new Error(tx('La protezione completa è già attiva e permanente per questo servizio.'));
		}
		try {
			await this.doUpgradeToProtected(password, hooks);
		} catch (e) {
			this.vfsRemote = null;
			this.setStatus('error', redact(String((e as Error)?.message ?? e)));
			throw e;
		} finally {
			if (this.t.enabled) this.start();
		}
	}

	/** Kept strictly to reject any legacy call attempting to downgrade encryption to null. */
	async reformat(target: { password: string } | null, _presync = true, hooks: ReformatHooks = {}) {
		if (!target) {
			throw new Error('Irreversible protection: disabling encryption is permanently prohibited');
		}
		return this.upgradeToProtected(target.password, hooks);
	}

	private async doUpgradeToProtected(password: string, hooks: ReformatHooks) {
		if (!this.connected || !this.folder) {
			throw new Error(tx('Configura prima la cartella di sincronizzazione nelle impostazioni.'));
		}
		const stage = (msg: string) => {
			this.statusDetail = msg;
			hooks.onProgress?.(msg);
			this.emit();
		};
		await this.exclusive(async () => {
			this.stop('syncing');
			const inner = this.getInner();
			const root = (await inner.findRoot()) ?? (await inner.createRoot());
			const existingKf = await readAnyKeyfile(inner, root.id).catch(() => null);
			if (existingKf) throw new Error(tx('Questa cartella è già cifrata: usa la sua chiave principale.'));

			const preItems = await inner.listAll(root.id);
			if (preItems.length > 0 && !this.t.protected) {
				stage(tx('Sincronizzo le ultime modifiche prima di attivare la protezione…'));
				this.plainRemote = new PlainGuardRemote(inner);
				const report = await this.plainEngine('block').run(new Set(this.dirty), true);
				this.dirty.clear();
				if (report.errors.length || report.heldBack.length) {
					for (const p of report.retry) this.dirty.add(p);
					throw new Error(tx('Alcuni file non sono stati sincronizzati: riprova prima di attivare la protezione.'));
				}
			}

			stage(tx('Controllo lo spazio disponibile nel cloud…'));
			await this.ensureRoomForEverything();

			stage(tx('Genero la chiave di cifratura (Argon2id usa 64 MB di memoria: può richiedere qualche secondo)…'));
			const { keyfile, dek } = await createVaultKeyfileV2(password);
			stage(tx('Salvo il file della chiave nel cloud…'));
			const kfFile = await writeKeyfileV2(inner, root.id, keyfile, null);

			const vfsRemote = new VfsRemoteStorage(inner, dek, keyfile, true, kfFile.rev);
			vfsRemote.rootId = root.id;
			const vfs = emptyVfsState(keyfile.vaultId);
			const me = deviceId(this.app);

			const localEntries = (await this.local.list()).filter((e) => !this.local.isIgnored(e.path));
			const newBase: Record<string, import('./types').BaseEntry> = {};
			for (const e of localEntries) {
				const norm = normalizeVfsPath(e.path);
				if (!norm || !e.isFolder) continue;
				const nodeId = newNodeId();
				vfs.clock += 1;
				vfs.nodes[nodeId] = {
					nodeId,
					kind: 'folder',
					path: norm,
					deleted: false,
					mtime: e.mtime || Date.now(),
					clock: vfs.clock,
					writer: me,
					updatedAt: Date.now(),
					pathClock: vfs.clock,
					pathWriter: me,
					contentClock: vfs.clock,
					contentWriter: me,
				};
				newBase[norm] = { id: nodeId, nodeId, isFolder: true };
			}

			const maxBytes = this.settings.maxFileSizeMB * 1024 * 1024;
			const filesOnly = localEntries.filter((e) => !e.isFolder && e.size <= maxBytes && normalizeVfsPath(e.path));
			let done = 0;
			stage(tx('Carico i file protetti sul cloud: {0} di {1}…', 0, filesOnly.length));

			const runPool = async <T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>) => {
				let idx = 0;
				const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
					while (idx < items.length) {
						const cur = items[idx++];
						await fn(cur);
					}
				});
				await Promise.all(workers);
			};

			await runPool(filesOnly, 6, async (e) => {
				const norm = normalizeVfsPath(e.path);
				const data = await this.local.read(e.path);
				const sha = await sha256Hex(data);
				const nodeId = newNodeId();
				const up = await vfsRemote.uploadBlob({ nodeId, path: norm, mtime: e.mtime, sha256: sha, parentBlob: null }, data);
				vfs.clock += 1;
				vfs.nodes[nodeId] = {
					nodeId,
					kind: 'file',
					path: norm,
					deleted: false,
					blobId: up.objectId,
					bucket: up.bucket,
					contentSha256: sha,
					size: data.byteLength,
					mtime: e.mtime,
					clock: vfs.clock,
					writer: me,
					updatedAt: Date.now(),
					pathClock: vfs.clock,
					pathWriter: me,
					contentClock: vfs.clock,
					contentWriter: me,
				};
				newBase[norm] = { id: nodeId, nodeId, isFolder: false, sha256: sha, blobId: up.objectId, bucket: up.bucket, mtime: e.mtime, size: data.byteLength };
				done++;
				if (done === filesOnly.length || done % 3 === 0) stage(tx('Carico i file protetti sul cloud: {0} di {1}…', done, filesOnly.length));
			});

			const snap: VfsSnapshot = {
				v: 2,
				snapId: keyfile.vaultId.slice(0, 32),
				createdAt: Date.now(),
				maxClock: vfs.clock,
				nodes: vfs.nodes,
				incorporatedDeltas: [],
			};
			await vfsRemote.writeSnapshot(snap);
			vfs.seenSnapId = snap.snapId;

			// Ratchet permanently after verifying all encrypted blobs + snapshot succeeded
			this.resetStateMemory();
			this.state.keyKid = keyfile.kid;
			this.state.rootId = root.id;
			this.state.vfs = vfs;
			this.state.base = newBase;
			this.keyfileCache = keyfile;
			this.keepKey(keyfile.kid, keyfile.vaultId, dek);
			this.t.protected = true;
			this.t.protectedLocked = true;
			this.t.vaultId = keyfile.vaultId;
			this.t.enabled = true;
			await this.plugin.saveSettings();
			await this.saveStateNow();
			this.plainRemote = null;
			this.vfsRemote = vfsRemote;
			hooks.onCommitted?.();

			// Permanently purge old plaintext files & folders from the cloud (bounded parallel)
			// Skip removing files that were too large to migrate (#206) and reuse invAfter (#227)
			const invAfter = await inner.listAll(root.id);
			const metaDir = await vfsRemote.ensureMetaDir();
			const bucketNames = new Set(Object.values(vfs.nodes).map((n) => n.bucket).filter((b): b is string => !!b));
			const protectedDirs = new Set([metaDir.id]);
			for (const f of invAfter) {
				if (f.isFolder && f.parentId === root.id && bucketNames.has(f.name)) protectedDirs.add(f.id);
			}
			const hasOversizedChild = (folderId: string): boolean => {
				for (const f of invAfter) {
					if (f.parentId !== folderId) continue;
					if (!f.isFolder && (f.size ?? 0) > maxBytes) return true;
					if (f.isFolder && hasOversizedChild(f.id)) return true;
				}
				return false;
			};
			const oldTop = invAfter.filter(
				(f) =>
					f.parentId === root.id &&
					f.id !== kfFile.id &&
					!protectedDirs.has(f.id) &&
					f.name !== '.ambraia' &&
					(f.isFolder ? !hasOversizedChild(f.id) : (f.size ?? 0) <= maxBytes),
			);
			if (oldTop.length) {
				let removed = 0;
				stage(tx('Elimino definitivamente i vecchi file in chiaro dal cloud: {0} di {1}…', 0, oldTop.length));
				await runPool(oldTop, 6, async (f) => {
					if (inner.permanentDelete) await inner.permanentDelete(f.id);
					else if (f.isFolder && inner.trashTree) await inner.trashTree(f.id);
					else await inner.trash(f.id);
					removed++;
					if (removed === oldTop.length || removed % 3 === 0) {
						stage(tx('Elimino definitivamente i vecchi file in chiaro dal cloud: {0} di {1}…', removed, oldTop.length));
					}
				});
			}

			this.statusDetail = '';
			this.addLog('info', tx('Protezione completa v2 attivata (permanente).'));
		});
	}

	/** Starts Protected Mode v2 activation asynchronously so the user can keep navigating Obsidian. */
	startProtectedUpgradeInBackground(password: string, hooks: ReformatHooks = {}): Promise<void> {
		if (!this.connected || !this.folder) {
			const msg = tx('Configura prima la cartella di sincronizzazione nelle impostazioni.');
			this.upgradeProgress = '';
			this.setStatus('paused', msg);
			new Notice(msg, 7000);
			return Promise.resolve();
		}
		if (this.upgradingBg) return this.upgradingBg;
		this.upgradeProgress = tx('Preparazione Protezione Completa…');
		new Notice(tx('Protezione Completa avviata in background su {0}: puoi continuare a usare Obsidian.', this.label), 6000);
		this.emit();
		const run = (async () => {
			try {
				await this.upgradeToProtected(password, {
					onProgress: (msg) => {
						this.upgradeProgress = msg;
						hooks.onProgress?.(msg);
						this.emit();
					},
					onCommitted: hooks.onCommitted,
				});
				this.upgradeProgress = '';
				this.emit();
				new Notice(tx('Protezione Completa attivata con successo su {0}.', this.label), 8000);
			} catch (e) {
				this.upgradeProgress = '';
				this.emit();
				new Notice(tx('Errore attivazione Protezione Completa su {0}: {1}', this.label, redact(String((e as Error)?.message ?? e))), 10000);
				throw e;
			} finally {
				this.upgradingBg = null;
			}
		})();
		this.upgradingBg = run;
		return run;
	}

	/** Safely switches cloud folder without triggering false keyfile-missing tamper errors on protected vaults. */
	async changeFolder(newFolder: string): Promise<'reused' | 'initialized' | 'locked'> {
		const f = cleanPath(newFolder);
		if (!f || f === this.folder) return 'reused';
		const prevFolder = this.t.folder;
		const prevDek = this.dek ? new Uint8Array(this.dek) : null;
		const prevKf = this.keyfileCache;
		this.stop('idle');
		await this.idle();
		// Validate/probe target folder before resetting local state (#207)
		const prevInner = this.inner;
		this.t.folder = f;
		this.inner = null;
		let root: Awaited<ReturnType<Remote['findRoot']>> = null;
		let anyKf: Awaited<ReturnType<typeof readAnyKeyfile>> = null;
		if (this.t.protected) {
			try {
				const inner = this.getInner();
				root = await inner.findRoot();
				anyKf = root ? await readAnyKeyfile(inner, root.id).catch(() => null) : null;
			} catch (e) {
				this.t.folder = prevFolder;
				this.inner = prevInner;
				if (prevDek) prevDek.fill(0);
				if (this.t.enabled) this.start();
				throw e;
			}
		}
		this.plainRemote = null;
		this.vfsRemote = null;
		this.problem = null;
		this.statusDetail = '';
		this.errStreak = 0;
		this.backoffMs = 0;
		this.backoffUntil = 0;
		this.keyfileCache = null;
		await this.plugin.saveSettings();
		await this.resetState();

		if (!this.t.protected) {
			this.settingsChanged();
			return 'reused';
		}

		const inner = this.getInner();
		if (anyKf) {
			this.t.protected = true;
			this.t.protectedLocked = true;
			await this.plugin.saveSettings();
			this.settingsChanged();
			return this.status === 'locked' ? 'locked' : 'reused';
		}

		// Target folder is new/empty: preserve protection ratchet by writing keyfile v2 using unlocked DEK
		if (prevDek && prevKf) {
			const targetRoot = root ?? (await inner.createRoot());
			const kfFile = await writeKeyfileV2(inner, targetRoot.id, prevKf, null);
			const vfsRemote = new VfsRemoteStorage(inner, prevDek, prevKf, true, kfFile.rev);
			vfsRemote.rootId = targetRoot.id;
			this.t.protected = true;
			this.t.protectedLocked = true;
			this.t.vaultId = prevKf.vaultId;
			this.keepKey(prevKf.kid, prevKf.vaultId, prevDek);
			this.keyfileCache = prevKf;
			this.dek = prevDek;
			this.resetStateMemory();
			this.state.keyKid = prevKf.kid;
			this.state.rootId = targetRoot.id;
			this.state.vfs = emptyVfsState(prevKf.vaultId);
			await this.plugin.saveSettings();
			await this.saveStateNow();
			this.vfsRemote = vfsRemote;
			this.plainRemote = null;
			if (this.t.enabled) this.start();
			this.emit();
			return 'initialized';
		}

		this.t.protected = true;
		this.t.protectedLocked = true;
		await this.plugin.saveSettings();
		this.setLocked();
		return 'locked';
	}

	async listCloudFolders(parentPath = ''): Promise<string[]> {
		const inner = this.getInner();
		const p = cleanPath(parentPath);
		const raw = inner.listFolders ? await inner.listFolders(p) : !p ? await this.vaultFolders() : [];
		return raw.filter((x) => x && !isControlPath(x));
	}

	private async ensureRoomForEverything() {
		this.spaceAt = 0;
		const s = await this.getSpace(0);
		if (!s) return;
		let need = 0;
		for (const e of await this.local.list()) if (!e.isFolder && !this.local.isIgnored(e.path)) need += e.size;
		const free = s.total - s.used;
		if (free < need) {
			throw new QuotaError(
				tx(
					'Spazio insufficiente su {0}: per riscrivere i file servono circa {1}, ma ne restano {2}. Libera spazio (svuota anche il cestino del cloud) e riprova.',
					this.label,
					formatBytes(need),
					formatBytes(Math.max(0, free)),
				),
			);
		}
	}

	async setupProtected(password: string, hooks: ReformatHooks = {}) {
		const { keyfile, legacy } = await this.inspectRemote();
		if (keyfile || legacy) throw new Error(tx('Questa cartella è già cifrata: usa la sua chiave principale.'));
		await this.upgradeToProtected(password, hooks);
	}

	async changeMasterKey(current: string, next: string) {
		await this.exclusive(async () => {
			const inner = this.getInner();
			const root = await inner.findRoot();
			const kf = root ? await readKeyfileV2(inner, root.id) : null;
			if (!root || !kf) throw new EncryptionStateError(this.t.protectedLocked ? 'keyfile-missing-tamper' : 'keyfile-missing');
			const dek = await unlockVaultKeyfileV2(kf.keyfile, current);
			const nk = await rewrapVaultKeyfileV2(kf.keyfile, dek, next);
			await writeKeyfileV2(inner, root.id, nk, kf.file);
			this.keyfileCache = nk;
			this.keepKey(nk.kid, nk.vaultId, dek);
			this.vfsRemote = null;
			this.addLog('info', tx('Chiave principale cambiata.'));
		});
		this.requestSync();
	}

	// ------------------------------------------------------------ device list & registry

	controlRemote(folder: string, creds: Credentials | null = this.creds): Remote {
		if (!creds) throw new AuthError('not-connected');
		return this.remoteFor(creds, folder);
	}

	private circleKey(): Uint8Array | null {
		const v = this.secret(this.sfx('ambraia-circle'));
		return v ? unb64(v) : null;
	}

	private trust(): TrustState | null {
		const raw = this.secret(this.sfx('ambraia-circle-trust'));
		if (!raw) return null;
		try {
			const t = JSON.parse(raw) as TrustState;
			return t && (t.v === 2 || (t.v as number) === 1) && t.members && t.revoked ? t : null;
		} catch {
			return null;
		}
	}

	private saveTrust(t: TrustState) {
		const v = JSON.stringify(t);
		if (this.secret(this.sfx('ambraia-circle-trust')) !== v) this.setSecret(this.sfx('ambraia-circle-trust'), v);
	}

	private registryKeys(): RegistryKeys {
		return {
			circleKey: () => this.circleKey(),
			setCircleKey: (k) => this.setSecret(this.sfx('ambraia-circle'), b64(k)),
			trust: () => this.trust(),
			saveTrust: (t) => this.saveTrust(t),
			intro: () => {
				const raw = this.secret(this.sfx('ambraia-circle-intro'));
				try {
					return raw ? (JSON.parse(raw) as DeviceIntro) : null;
				} catch {
					return null;
				}
			},
			setIntro: (i) => this.setSecret(this.sfx('ambraia-circle-intro'), i ? JSON.stringify(i) : ''),
		};
	}

	async exportBootstrapTarget(newDevId: string): Promise<{
		target: {
			id: string;
			provider: ProviderId;
			folder: string;
			protected: boolean;
			protectedLocked: boolean;
			vaultId?: string;
			sharedKey: boolean;
			credentials: Credentials;
			circleKey?: string;
			intro?: DeviceIntro;
			members?: Record<string, number>;
			revoked?: Record<string, number>;
		};
	} | null> {
		if (!this.connected || !this.creds) return null;
		if (this.t.protected && !this.dek) await this.prepare().catch(() => false);
		const reg = await this.registry().catch(() => null);
		const meId = deviceId(this.app);
		let extra: { intro?: DeviceIntro; members?: Record<string, number>; revoked?: Record<string, number> } = {};
		if (reg) {
			await reg.readmit(newDevId, { id: meId, name: deviceName(this.app) }).catch(() => undefined);
			try {
				const res = await reg.introduce(meId, newDevId);
				const rest = { ...res.revoked };
				delete rest[newDevId];
				extra = { intro: res.intro, members: { ...res.members, [newDevId]: res.intro.at }, revoked: rest };
			} catch (e) {
				this.addLog('warn', tx('Elenco dispositivi non aggiornato: {0}', (e as Error)?.message ?? e));
			}
		}
		const ck = this.t.protected ? null : this.circleKey();
		return {
			target: {
				id: this.t.id,
				provider: this.provider,
				folder: this.folder,
				protected: this.t.protected,
				protectedLocked: this.t.protectedLocked,
				vaultId: this.t.vaultId,
				sharedKey: this.t.sharedKey,
				credentials: this.creds,
				...(ck ? { circleKey: b64(ck) } : {}),
				...extra,
			},
		};
	}

	async applyBootstrapTarget(
		entry: {
			id: string;
			provider: ProviderId;
			folder: string;
			protected: boolean;
			protectedLocked: boolean;
			vaultId?: string;
			sharedKey: boolean;
			credentials: Credentials;
			circleKey?: string;
			intro?: DeviceIntro;
			members?: Record<string, number>;
			revoked?: Record<string, number>;
		},
		dek?: Uint8Array | null,
		kid?: string,
	): Promise<void> {
		this.t.provider = entry.provider;
		this.t.folder = entry.folder;
		this.t.protected = entry.protected;
		this.t.protectedLocked = entry.protectedLocked || entry.protected;
		this.t.vaultId = entry.vaultId;
		this.t.sharedKey = entry.sharedKey;
		await this.saveCredentials(entry.credentials);
		if (entry.circleKey) this.setSecret(this.sfx('ambraia-circle'), entry.circleKey);
		if (entry.intro) this.setSecret(this.sfx('ambraia-circle-intro'), JSON.stringify(entry.intro));
		if (entry.members) {
			this.saveTrust({ v: 2, members: { ...entry.members }, revoked: { ...(entry.revoked ?? {}) }, restored: {} });
		}
		this.registryCache = null;
		if (entry.protected && dek && entry.vaultId) {
			this.keepKey(kid ?? 'v2', entry.vaultId, dek);
		}
		this.t.enabled = true;
		await this.plugin.saveSettings();
		this.start();
	}

	private registryCache: { key: string; reg: DeviceRegistry } | null = null;
	private lastBeat = 0;

	async registry(): Promise<DeviceRegistry | null> {
		if (!this.connected) return null;
		if (this.t.protected && !this.dek) await this.prepare().catch(() => false);
		if (this.t.protected && (!this.dek || !this.t.vaultId)) return null;
		const cacheKey = `${this.provider}|${this.folder}|${this.t.protected ? this.t.vaultId : 'plain'}`;
		if (this.registryCache?.key === cacheKey) return this.registryCache.reg;
		const key = this.t.protected && this.dek && this.t.vaultId ? await deriveCircleKey(this.dek, this.t.vaultId) : null;
		const place = this.controlRemote(await devicesFolder(this.folder));
		if (!this.registryMoved) {
			const moved = await moveLegacyRegistry(this.controlRemote(await legacyDevicesFolder(this.folder)), place);
			if (moved) this.registryMoved = true;
		}
		const reg = new DeviceRegistry(place, key, this.registryKeys());
		this.registryCache = { key: cacheKey, reg };
		return reg;
	}

	async beat(force = false) {
		if (!force && Date.now() - this.lastBeat < BEAT_EVERY) return;
		try {
			const reg = await this.registry();
			if (!reg) return;
			const folders = this.hub.managers.filter((m) => m.connected).map((m) => ({ p: m.t.provider, f: m.folder }));
			const cmd = await reg.heartbeat({ id: deviceId(this.app), name: deviceName(this.app), platform: platformName(), version: this.plugin.manifest.version, folders });
			this.lastBeat = Date.now();
			if (cmd) return void (await this.hub.runCommand(this, cmd));
			const me = deviceId(this.plugin.app);
			await this.plugin.shares?.syncWith({ readShares: () => reg.readShares(), writeShare: (id, d) => reg.writeShare(id, d, me), removeShare: (id) => reg.removeShare(id) });
		} catch (e) {
			this.addLog('warn', tx('Elenco dispositivi non aggiornato: {0}', (e as Error)?.message ?? e));
		}
	}

	async leaveRegistry() {
		try {
			const reg = this.connected ? await this.registry() : null;
			await reg?.forget(deviceId(this.app));
		} catch {
			/* offline */
		}
		this.registryCache = null;
	}

	commandDone(_c: DeviceCommand) {
		return this.leaveRegistry();
	}

	async reauthenticate(c: Credentials) {
		this.stop('off');
		await this.saveCredentials(c);
		this.errStreak = 0;
		this.backoffUntil = 0;
		this.backoffMs = 0;
		this.problem = null;
		this.registryCache = null;
		this.addLog('info', tx('Accesso a {0} rinnovato.', this.providerName));
		if (this.t.enabled) this.start();
		this.emit();
	}

	// ------------------------------------------------------------ lifecycle

	async init(): Promise<boolean> {
		this.cleanupLegacyLocalSecrets();
		this.creds = this.loadCredentials();
		await this.loadState();
		this.loadHealth();
		if (this.t.enabled && this.connected) this.start();
		else this.setStatus('off');
		return this.connected;
	}

	private async loadState() {
		const adapter = this.app.vault.adapter;
		const candidates = [this.statePath, `${this.statePath}.bak`, this.legacyStatePath];
		for (const p of candidates) {
			try {
				if (!(await adapter.exists(p))) continue;
				const s = JSON.parse(await adapter.read(p)) as SyncState;
				if (s && s.vaultKey === this.stateKey) {
					this.state = migrateState({ ...emptyState(this.stateKey), ...s });
					return;
				}
			} catch (e) {
				this.addLog('warn', tx('Stato della sincronizzazione illeggibile, verrà ricostruito: {0}', e));
			}
		}
		this.state = emptyState(this.stateKey);
	}

	private saveStateNow = (): Promise<void> => {
		// Serialize concurrent saves with a Promise queue and keep a .bak copy (#6)
		const run = this.saveChain.then(async () => {
			try {
				await ensureStateDir(this.app);
				const adapter = this.app.vault.adapter;
				const tmp = this.statePath + '.tmp';
				const bak = this.statePath + '.bak';
				const data = JSON.stringify(this.state);
				await adapter.write(tmp, data);
				if (await adapter.exists(this.statePath)) {
					try {
						const prev = await adapter.read(this.statePath);
						await adapter.write(bak, prev);
					} catch {
						/* best-effort backup */
					}
					try {
						await adapter.rename(tmp, this.statePath);
						return;
					} catch {
						await adapter.remove(this.statePath).catch(() => undefined);
					}
				}
				await adapter.rename(tmp, this.statePath);
			} catch (e) {
				this.addLog('error', tx('Impossibile salvare lo stato: {0}', e));
			}
		});
		this.saveChain = run.catch(() => undefined);
		return run;
	};

	onDelete(f: TAbstractFile) {
		if (f instanceof TFolder) {
			for (const k of Object.keys(this.state.base)) if (k.startsWith(f.path + '/')) this.dirty.add(k);
		}
		this.onLocal(f.path);
	}

	onRename(f: TAbstractFile, oldPath: string) {
		if (!this.started) return;
		const ignoredOld = this.local.isIgnored(oldPath);
		const ignoredNew = this.local.isIgnored(f.path);
		if (!ignoredOld && !ignoredNew) this.state.pendingRenames.push({ from: oldPath, to: f.path });
		if (!ignoredOld) this.dirty.add(oldPath);
		if (f instanceof TFolder) {
			for (const k of Object.keys(this.state.base)) if (k.startsWith(oldPath + '/')) this.dirty.add(k);
		}
		this.onLocal(f.path);
	}

	wake() {
		if (this.started) this.requestSync();
	}

	flush() {
		if (this.started && this.dirty.size) this.requestSync();
	}

	markDirty(paths: string[], full = false) {
		if (!this.started) return;
		for (const p of paths) if (!this.local.isIgnored(p)) this.dirty.add(p);
		if (paths.length || full) this.requestSync(full);
	}

	onLocal(path: string) {
		if (!this.started || this.local.isIgnored(path)) return;
		this.dirty.add(path);
		const now = Date.now();
		this.hotUntil = now + 60_000;
		if (!this.firstDirtyAt) this.firstDirtyAt = now;
		this.emit();
		if (this.pushTimer) window.clearTimeout(this.pushTimer);
		// Debounce with max-wait <= 2500ms so continuous typing still pushes regularly (#232)
		const delay = Math.max(300, Math.min(this.settings.pushDelayMs, 500));
		const elapsed = now - this.firstDirtyAt;
		if (elapsed >= 2500) {
			this.pushTimer = null;
			this.firstDirtyAt = 0;
			this.requestSync();
			return;
		}
		const wait = Math.min(delay, Math.max(50, 2500 - elapsed));
		this.pushTimer = window.setTimeout(() => {
			this.pushTimer = null;
			this.firstDirtyAt = 0;
			this.requestSync();
		}, wait);
	}

	/**
	 * Silently validates the local sync index and schedules a full reconciliation once
	 * per plugin version update so corrupted entries or drift never cause lost files.
	 */
	checkHealthOnUpdate(): { repaired: boolean; upgraded: boolean } {
		let repaired = false;
		const base = this.state?.base;
		if (!this.state || this.state.vaultKey !== this.stateKey || !base || typeof base !== 'object' || Array.isArray(base)) {
			this.resetStateMemory();
			repaired = true;
		} else {
			for (const [k, v] of Object.entries(base)) {
				const e = v as { id?: unknown; nodeId?: unknown; isFolder?: unknown; mtime?: unknown } | null;
				const hasId = (typeof e?.id === 'string' && e.id.length > 0) || (typeof e?.nodeId === 'string' && e.nodeId.length > 0);
				const validFolder = typeof e?.isFolder === 'boolean';
				const validMtime = e?.mtime === undefined || (typeof e.mtime === 'number' && Number.isFinite(e.mtime));
				// Drop stray root configDir entries (#3) and truly malformed BaseEntry rows (#1)
				if (!k || k === this.local.configDir || k === `${this.local.configDir}/` || !e || typeof e !== 'object' || !hasId || !validFolder || !validMtime) {
					delete base[k];
					repaired = true;
				}
			}
			if (!Array.isArray(this.state.pendingRenames)) {
				this.state.pendingRenames = [];
				repaired = true;
			}
		}
		if (repaired) {
			this.addLog('warn', tx('Indice locale della sincronizzazione riparato automaticamente.'));
		}

		let upgraded = false;
		const curVer = String(this.plugin.manifest.version || '');
		const auditKey = this.sfx('ambraia-audit-ver');
		let prevVer = '';
		try {
			prevVer = String(this.app.loadLocalStorage(auditKey) ?? '');
		} catch {
			/* ignore */
		}
		if (curVer && prevVer !== curVer) {
			upgraded = !!prevVer;
			try {
				this.app.saveLocalStorage(auditKey, curVer);
			} catch {
				/* ignore */
			}
			if (upgraded) {
				this.again = true;
				this.againFull = true;
				this.addLog('info', tx('Controllo automatico post-aggiornamento ({0}) avviato.', curVer));
			}
		}
		return { repaired, upgraded };
	}

	start() {
		if (this.started) return;
		if (!this.connected) {
			this.setStatus('off');
			return;
		}
		if (this.state.vaultKey !== this.stateKey) this.state = emptyState(this.stateKey);
		this.checkHealthOnUpdate();
		this.started = true;
		this.setStatus('idle');
		this.ticker = window.setInterval(() => this.tick(), 1000);
		this.plugin.registerInterval(this.ticker);
		this.requestSync(true);
	}

	stop(status: SyncStatus = 'off') {
		this.started = false;
		if (this.ticker) window.clearInterval(this.ticker);
		this.ticker = null;
		if (this.pushTimer) window.clearTimeout(this.pushTimer);
		this.pushTimer = null;
		this.setStatus(status);
	}

	async unload() {
		this.started = false;
		if (this.ticker) window.clearInterval(this.ticker);
		this.ticker = null;
		if (this.pushTimer) window.clearTimeout(this.pushTimer);
		this.pushTimer = null;
		this.dek?.fill(0);
		this.dek = null;
		this.memSecrets.clear();
		await this.saveStateNow();
	}

	settingsChanged() {
		this.vfsRemote = null;
		this.plainRemote = null;
		if (this.state.vaultKey !== this.stateKey && !this.running) {
			this.inner = null;
			this.state = emptyState(this.stateKey);
		}
		if (this.t.enabled && this.connected && !this.started && this.status !== 'locked') this.start();
		if ((!this.t.enabled || !this.connected) && this.started) this.stop();
		if (!this.t.enabled && !this.started && this.status !== 'off' && this.status !== 'paused' && this.status !== 'locked') this.setStatus('off');
		this.emit();
	}

	private tick() {
		if (!this.started || this.running) return;
		const now = Date.now();
		if (this.quota && now - this.quotaCheckAt >= QUOTA_RECHECK) {
			this.quotaCheckAt = now;
			void this.recheckQuota();
		}
		if (now < this.backoffUntil) return;
		const focused = typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
		const hot = focused && now < this.hotUntil;
		const baseInterval = (focused ? this.settings.pollSeconds : this.settings.backgroundPollSeconds) * 1000;
		const interval = hot ? Math.min(baseInterval, 3000) : baseInterval;
		if (now - this.lastRemoteCheck >= Math.max(2000, interval)) {
			const full = now - this.lastFull > 10 * 60_000;
			this.requestSync(full);
			return;
		}
		const anyConfig = this.settings.syncConfigSettings || this.settings.syncConfigAppearance || this.settings.syncConfigPlugins;
		if (anyConfig && now - this.lastConfigScan > 30_000) {
			this.lastConfigScan = now;
			void this.scanConfig();
		}
	}

	private async scanConfig() {
		try {
			const entries = await this.local.listConfigOnly();
			const seen = new Set<string>();
			for (const e of entries) {
				seen.add(e.path);
				const b = this.state.base[e.path];
				if (!b || (!e.isFolder && (b.mtime !== e.mtime || b.size !== e.size))) this.dirty.add(e.path);
			}
			for (const k of Object.keys(this.state.base)) {
				if (this.local.isConfigPath(k) && k !== this.local.configDir && !seen.has(k)) this.dirty.add(k);
			}
			if (this.dirty.size) this.requestSync();
		} catch (e) {
			this.addLog('warn', tx('Scansione configurazione: {0}', e));
		}
	}

	requestSync(full = false) {
		if (!this.started) return;
		if (this.running || this.blocked) {
			this.again = true;
			this.againFull = this.againFull || full;
			return;
		}
		void this.runLoop(full);
	}

	async syncNow(full = true) {
		if (!this.connected) {
			new Notice(tx('Ambraia: collega prima un servizio cloud dalle impostazioni.'));
			return;
		}
		if (this.status === 'locked') {
			this.openUnlock();
			return;
		}
		if (!this.started) {
			if (!this.t.enabled) {
				this.t.enabled = true;
				await this.plugin.saveSettings();
			}
			this.start();
			return;
		}
		this.backoffUntil = 0;
		if (this.problem?.kind === 'root') this.errStreak = 0;
		if (this.quota) {
			this.quotaProbe = true;
			this.spaceAt = 0;
		}
		this.requestSync(full);
	}

	private async runLoop(full: boolean) {
		this.running = true;
		try {
			let doFull = full;
			do {
				this.again = false;
				await this.cycle(doFull);
				doFull = this.againFull;
				this.againFull = false;
			} while (this.again && this.started && !this.blocked && Date.now() >= this.backoffUntil);
		} finally {
			this.running = false;
			this.emit();
		}
	}

	private sharedEngineOpts(massMode: 'block' | 'allow' | 'restore') {
		return {
			maxFileSize: this.settings.maxFileSizeMB * 1024 * 1024,
			allowMassDelete: massMode !== 'block',
			massDeleteMode: massMode,
			conflictLabel: tx('conflitto'),
			log: (m: string) => this.addLog('info', m),
			conflictMode: 'merge' as const,
			bases: this.hub.bases,
			noUploads: !!this.quota && !this.quotaProbe,
			canUpload: (bytes: number) => this.checkSpace(bytes),
			withVaultLock: <T>(fn: () => Promise<T>) => this.hub.withVaultLock(fn),
			onLocalWrite: (path: string, sha: string) => this.hub.writeGuard.expect(path, sha, this.id),
			onProgress: async () => this.saveStateNow(),
		};
	}

	private plainEngine(massMode: 'block' | 'allow' | 'restore') {
		return new SyncEngine(this.state, this.local, this.plainRemote!, this.sharedEngineOpts(massMode));
	}

	private async cycle(full: boolean, massMode: 'block' | 'allow' | 'restore' = 'block') {
		const snapshot = this.dirty;
		this.dirty = new Set();
		this.lastRemoteCheck = Date.now();
		if (full) this.lastFull = Date.now();
		const busy = snapshot.size > 0 || full;
		try {
			if (!this.vfsRemote && !this.plainRemote) {
				if (!(await this.prepare())) {
					for (const p of snapshot) this.dirty.add(p);
					return;
				}
				full = true;
			}
			if (busy || full) this.setStatus('syncing');

			let report: SyncReport;
			if (this.vfsRemote && this.dek && this.t.vaultId) {
				const devId = deviceId(this.app);
				const tagKey = `${this.t.vaultId}:${devId}:${this.state.keyKid ?? ''}`;
				if (this.cachedDevTag?.key !== tagKey) {
					this.cachedDevTag = { key: tagKey, tag: await deriveDeviceTag(this.dek, this.t.vaultId, devId) };
				}
				const devTag = this.cachedDevTag.tag;
				const engine = new VfsSyncEngine(this.state, this.local, this.vfsRemote, devId, devTag, this.sharedEngineOpts(massMode));
				report = await engine.run(snapshot, full);
			} else {
				report = await this.plainEngine(massMode).run(snapshot, full);
			}

			for (const p of report.retry) this.dirty.add(p);
			this.handleReport(report);
			this.hub.localChanged(this, report);
			await this.hub.tidy(report);
			this.backoffMs = 0;
			this.backoffUntil = 0;
			await this.saveStateNow();
			this.afterCycle(report);
			await this.hub.gcBases();
		} catch (e) {
			for (const p of snapshot) this.dirty.add(p);
			await this.saveStateNow();
			this.handleError(e);
		}
	}

	private handleError(e: unknown) {
		const name = this.label;
		const now = Date.now();
		if (e instanceof LimitError) {
			const wait = Math.max(30_000, e.waitMs);
			this.backoffMs = 0;
			this.backoffUntil = now + wait;
			const at = new Date(now + wait).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
			const msg = tx('{0} ha ricevuto troppe richieste o ha raggiunto un limite di utilizzo: riprendo da solo alle {1}. Le modifiche restano su questo dispositivo.', name, at);
			this.addLog('warn', `${msg} (${e.message})`);
			this.setStatus('offline', msg);
			const since = this.problem?.kind === 'limit' ? this.problem.since : now;
			this.noteProblem('limit', msg, wait >= 30 * MIN || now - since >= 30 * MIN);
			return;
		}
		if (e instanceof NetworkError) {
			if (!this.failSince) this.failSince = now;
			this.failCount++;
			const server = (e.status ?? 0) >= 500;
			const online = typeof navigator === 'undefined' || navigator.onLine !== false;
			const othersOk = this.hub.managers.some((m) => m !== this && m.started && m.lastOk > now - 15 * MIN && m.status !== 'offline');
			this.backoffMs = Math.min(server && this.failCount > 3 ? 5 * MIN : 60_000, Math.max(3000, this.backoffMs * 2));
			this.backoffUntil = now + this.backoffMs;
			if (server || (online && othersOk)) {
				const msg = server
					? tx('{0} non risponde correttamente (errore {1} del server). Riprovo automaticamente; le modifiche restano su questo dispositivo.', name, e.status)
					: tx('{0} non è raggiungibile, mentre la connessione funziona. Riprovo automaticamente; le modifiche restano su questo dispositivo.', name);
				this.setStatus('offline', msg);
				this.noteProblem('outage', msg, now - this.failSince >= OUTAGE_AFTER && this.failCount >= 3);
				return;
			}
			this.setStatus('offline', tx('Nessuna connessione: riproverò automaticamente'));
			return;
		}
		if (e instanceof QuotaError) {
			const r = emptyReport();
			r.quota = e.message || 'quota';
			this.enterQuota(r);
			this.backoffMs = 0;
			this.backoffUntil = now + 5 * MIN;
			this.setStatus('full', tx('{0} è pieno: caricamenti sospesi', name));
			return;
		}
		if (e instanceof LocalSpaceError) {
			this.backoffMs = 0;
			this.backoffUntil = now + 10 * MIN;
			const msg = tx('Lo spazio su questo dispositivo è esaurito: non riesco a salvare i file ricevuti da {0}. Libera spazio; riprovo ogni 10 minuti.', name);
			this.addLog('error', `${msg} (${e.message})`);
			this.setStatus('error', msg);
			this.noteProblem('local-space', msg, true, true);
			return;
		}
		if (e instanceof EncryptionStateError) {
			this.vfsRemote = null;
			this.plainRemote = null;
			if (e.kind === 'keyfile-missing-tamper' || e.kind === 'keyfile-missing') {
				const msg = tx('Protezione attiva bloccata: il file .ambraia-vault.json manca o è stato alterato sul cloud. La sincronizzazione è fermata per impedire downgrade non sicuri.');
				this.addLog('error', msg);
				new Notice('Ambraia: ' + msg, 15000);
				this.stop('error');
				this.setStatus('error', msg);
				return;
			}
			this.addLog('info', tx('Impostazioni di cifratura cambiate nel cloud: le rileggo.'));
			this.again = true;
			this.againFull = true;
			return;
		}
		if (e instanceof AuthError) {
			const m = e.message;
			const msg =
				m === 'no-folder'
					? tx('Scegli la cartella dell’app {0} in Impostazioni → Sincronizzazione.', name)
					: m === 'desktop-only'
						? tx('{0} funziona solo su computer (tramite la sua app desktop).', name)
						: this.provider === 'onedrive'
							? tx('Conferma l’accesso a OneDrive su questo dispositivo dalle impostazioni.')
							: tx('Accesso a {0} scaduto o revocato: ricollega il servizio dalle impostazioni.', name) + (m && m !== 'not-connected' ? ` (${m})` : '');
			this.addLog('error', msg);
			new Notice(`Ambraia: ${msg}`, 10000);
			this.stop('auth');
			this.statusDetail = msg;
			return;
		}
		if (e instanceof RootMissingError) {
			const msg = tx('La cartella "{0}" su {1} è stata eliminata o spostata. La sincronizzazione è in pausa: puoi ricrearla dalle impostazioni per riprendere subito.', this.folder, name);
			this.backoffMs = 0;
			this.backoffUntil = now + 15 * MIN;
			this.statusCode = 'folder_missing';
			this.setStatus('error', msg);
			this.noteProblem('root', msg, true, true);
			return;
		}
		if (e instanceof MassDeleteError) {
			this.stop('paused');
			this.statusDetail = tx('In attesa di conferma: {0} eliminazioni', e.count);
			this.askMassDelete(e);
			return;
		}
		this.addLog('error', String((e as Error)?.stack ?? e));
		this.errStreak++;
		this.backoffMs = Math.min(this.errStreak >= 3 ? 30 * MIN : 120_000, Math.max(5000, this.backoffMs * 2));
		this.backoffUntil = now + this.backoffMs;
		const detail = redact(String((e as Error)?.message ?? e));
		this.setStatus('error', detail);
		if (this.errStreak >= 3) {
			const mins = Math.max(1, Math.round(this.backoffMs / MIN));
			this.noteProblem('unexpected', tx('{0} risponde in modo inatteso ({1}). Riprovo automaticamente ogni {2} minuti; se il problema continua controlla lo stato del servizio o ricollega l’account dalle impostazioni.', name, detail.slice(0, 160), mins), true);
		}
	}

	// ------------------------------------------------------------ service health

	private alertKey(kind: string) {
		return `${this.id}:${kind}`;
	}

	private noteProblem(kind: Problem['kind'], msg: string, notify: boolean, sticky = false) {
		const p = this.problem?.kind === kind ? this.problem : { kind, msg, since: Date.now() };
		p.msg = msg;
		this.problem = p;
		if (notify && !p.notified) {
			p.notified = true;
			this.addLog('warn', msg);
			this.hub.alerts.show(this.alertKey(kind), msg, { cooldownMs: 6 * HOUR, sticky });
		}
		this.emit();
	}

	private recovered() {
		this.failSince = 0;
		this.failCount = 0;
		this.errStreak = 0;
		const p = this.problem;
		if (!p || p.kind === 'quota' || p.kind === 'files') return;
		this.problem = null;
		const key = this.alertKey(p.kind);
		this.hub.alerts.dismiss(key);
		this.hub.alerts.reset(key);
		if (p.notified) {
			const msg = tx('{0} funziona di nuovo: sincronizzazione ripresa.', this.label);
			this.addLog('info', msg);
			new Notice('Ambraia: ' + msg, 6000);
		}
	}

	private afterCycle(report: SyncReport) {
		this.lastOk = Date.now();
		this.hasCompletedCycle = true;
		if (report.uploaded.length || report.downloaded.length || report.renamedLocal.length || report.renamedRemote.length) {
			this.hotUntil = Date.now() + 60_000;
		}
		this.recovered();
		if (report.uploaded.length) this.uploadedSinceSpace += this.plannedBytes;
		this.plannedBytes = 0;
		if (report.quota) this.enterQuota(report);
		else if (this.quota && (report.uploaded.length || this.quotaProbe)) {
			const s = this.space;
			const fresh = !!s && Date.now() - this.spaceAt < 5 * MIN && s.total - s.used > 0;
			this.leaveQuota(report.uploaded.length > 0 || fresh);
		}
		this.quotaProbe = false;
		this.trackFileErrors(report);
		if (this.quota) this.setStatus('full', tx('{0} è pieno: caricamenti sospesi', this.label));
		else this.setStatus(report.errors.length ? 'error' : 'idle', report.errors.length ? tx('{0} errori (verranno ritentati)', report.errors.length) : '');
		if (this.hub.deviceList && !this.hub.remoteFactory) void this.beat();
	}

	async getSpace(maxAgeMs = 15 * MIN): Promise<Space | null> {
		if (Date.now() - this.spaceAt < maxAgeMs) return this.space;
		if (this.spaceBusy) return this.spaceBusy;
		let inner: Remote;
		try {
			inner = this.getInner();
		} catch {
			return null;
		}
		if (!inner.space) return null;
		this.spaceBusy = (async () => {
			try {
				const s = await inner.space!();
				this.space = s && s.total > 0 ? s : null;
				this.uploadedSinceSpace = 0;
			} catch (e) {
				this.addLog('info', tx('Spazio disponibile non leggibile: {0}', e));
			} finally {
				this.spaceAt = Date.now();
				this.spaceBusy = null;
			}
			this.emit();
			return this.space;
		})();
		return this.spaceBusy;
	}

	private shortBy: { free: number; need: number } | null = null;

	private async checkSpace(bytes: number): Promise<boolean> {
		const s = await this.getSpace(bytes > 20 * 1024 * 1024 ? 2 * MIN : 15 * MIN);
		if (!s) return true;
		const free = s.total - s.used - this.uploadedSinceSpace - this.plannedBytes;
		if (free < bytes) {
			this.shortBy = { free: Math.max(0, free), need: bytes };
			return false;
		}
		this.plannedBytes += bytes;
		const left = free - bytes;
		if (left < Math.max(s.total * 0.03, Math.min(200 * 1024 * 1024, s.total * 0.1))) {
			const msg = tx('Su {0} restano solo {1} liberi su {2}. Quando lo spazio finirà sospenderò i caricamenti senza perdere nulla, ma conviene liberare spazio o aumentare il piano.', this.label, formatBytes(left), formatBytes(s.total));
			if (this.hub.alerts.show(this.alertKey('low'), msg, { cooldownMs: 3 * 24 * HOUR })) this.addLog('warn', msg);
		}
		return true;
	}

	private enterQuota(report: SyncReport) {
		const now = Date.now();
		const first = !this.quota;
		this.quotaCheckAt = now;
		if (first) this.quota = { since: now, reason: report.quota! };
		this.saveHealth();
		const s = this.space;
		const short = report.quota === 'preflight' ? this.shortBy : null;
		const tail = tx('Ho sospeso i caricamenti per non lasciare copie incomplete nel cloud: i file restano su questo dispositivo e le modifiche dagli altri dispositivi continuano ad arrivare. Libera spazio o aumenta il piano: riprendo da solo appena c’è posto.');
		const msg =
			short && s && s.used < s.total
				? tx('Su {0} restano {1} liberi, ma servono circa {2} per caricare le modifiche in attesa.', this.label, formatBytes(short.free), formatBytes(short.need)) + ' ' + tail
				: tx('Lo spazio su {0} è esaurito{1}.', this.label, s ? ` (${tx('{0} usati su {1}', formatBytes(s.used), formatBytes(s.total))})` : '') + ' ' + tail;
		this.problem = { kind: 'quota', msg, since: this.quota!.since, notified: true };
		if (first) {
			this.addLog('warn', msg + (report.quota !== 'preflight' ? ` (${report.quota})` : ''));
			this.hub.alerts.show(this.alertKey('quota'), msg, { cooldownMs: 12 * HOUR, sticky: true });
		}
	}

	private leaveQuota(announce: boolean) {
		this.quota = null;
		this.quotaProbe = false;
		this.shortBy = null;
		this.saveHealth();
		if (this.problem?.kind === 'quota') this.problem = null;
		const key = this.alertKey('quota');
		if (announce) {
			this.hub.alerts.dismiss(key);
			this.hub.alerts.reset(key);
			const msg = tx('Su {0} c’è di nuovo spazio: riprendo i caricamenti.', this.label);
			this.addLog('info', msg);
			new Notice('Ambraia: ' + msg, 8000);
		}
		this.requestSync();
	}

	async recheckQuota() {
		if (!this.quota) return;
		const s = await this.getSpace(0);
		if (s && s.total - s.used <= (await this.pendingBytes())) return;
		this.quotaProbe = true;
		this.requestSync();
	}

	private async pendingBytes(): Promise<number> {
		let n = 0;
		let i = 0;
		for (const p of this.dirty) {
			if (i++ > 2000) break;
			try {
				n += (await this.local.stat(p))?.size ?? 0;
			} catch {
				/* gone */
			}
		}
		return n;
	}

	private trackFileErrors(report: SyncReport) {
		const next = new Map(this.fileFails);
		const failedPaths = new Set(report.errors.map((e) => e.path));
		for (const p of [...report.uploaded, ...report.downloaded, ...report.deletedLocal, ...report.deletedRemote, ...report.merged]) {
			const clean = p.replace(/\/$/, '');
			if (!failedPaths.has(clean)) next.delete(clean);
		}
		for (const e of report.errors) next.set(e.path, (next.get(e.path) ?? 0) + 1);
		this.fileFails = next;
		const stuck = [...next].filter(([, n]) => n === 3).map(([p]) => p);
		if (stuck.length) {
			const list = stuck.slice(0, 5).join(', ') + (stuck.length > 5 ? ` (+${stuck.length - 5})` : '');
			const msg = tx('Alcuni file non riescono a sincronizzarsi con {0} e verranno ritentati: {1}. I dettagli sono nel registro della sincronizzazione.', this.label, list);
			if (this.problem?.kind !== 'quota') this.problem = { kind: 'files', msg, since: Date.now(), notified: true };
			this.hub.alerts.show(this.alertKey('files'), msg, { cooldownMs: 6 * HOUR });
		}
		if (!next.size && this.problem?.kind === 'files') this.problem = null;
	}

	private loadHealth() {
		try {
			const raw: unknown = this.app.loadLocalStorage(this.sfx(HEALTH));
			const o = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { quota?: { since: number; reason: string } } | null;
			if (o?.quota?.since) {
				this.quota = o.quota;
				this.quotaProbe = true;
			}
		} catch {
			/* ignore */
		}
	}

	private saveHealth() {
		try {
			this.app.saveLocalStorage(this.sfx(HEALTH), this.quota ? JSON.stringify({ quota: this.quota }) : null);
		} catch {
			/* ignore */
		}
	}

	private askMassDelete(e: MassDeleteError) {
		if (this.pendingMassDelete) return;
		this.pendingMassDelete = true;
		new MassDeleteModal(
			this.app,
			e,
			this.label,
			async (choice) => {
				this.pendingMassDelete = false;
				if (this.running || this.blocked) return;
				this.started = true;
				if (this.ticker) window.clearInterval(this.ticker);
				this.ticker = window.setInterval(() => this.tick(), 1000);
				this.plugin.registerInterval(this.ticker);
				this.running = true;
				try {
					for (const p of e.paths) this.dirty.add(p);
					await this.cycle(true, choice);
				} finally {
					this.running = false;
					this.emit();
				}
			},
			() => {
				this.pendingMassDelete = false;
			},
		).open();
	}

	private handleReport(r: SyncReport) {
		const parts: string[] = [];
		if (r.uploaded.length) parts.push(`↑${r.uploaded.length}`);
		if (r.downloaded.length) parts.push(`↓${r.downloaded.length}`);
		if (r.deletedLocal.length + r.deletedRemote.length) parts.push(`✕${r.deletedLocal.length + r.deletedRemote.length}`);
		if (r.renamedLocal.length + r.renamedRemote.length) parts.push(`⇄${r.renamedLocal.length + r.renamedRemote.length}`);
		if (parts.length) {
			this.addLog(
				'info',
				`${parts.join(' ')}  ${[...r.uploaded.map((x) => '↑ ' + x), ...r.downloaded.map((x) => '↓ ' + x), ...r.deletedLocal.map((x) => '✕ ' + x), ...r.deletedRemote.map((x) => '✕☁ ' + x), ...r.renamedLocal, ...r.renamedRemote].slice(0, 20).join(', ')}`,
			);
		}
		for (const err of r.errors) this.addLog('error', `${err.path}: ${err.error}`);
		if (r.merged.length) this.addLog('info', tx('Modifiche fatte su due dispositivi unite in una sola versione: {0}', r.merged.join(', ')));
		for (const x of r.replaced) this.addLog('info', tx('"{0}" modificato negli stessi punti su due dispositivi: vale la versione più recente.', x.path));
		const cfg = r.downloaded.filter((p) => this.local.isConfigPath(p) && !p.endsWith('/'));
		if (cfg.includes(`${this.pluginDir}/data.json`)) void this.plugin.onExternalSettingsChange();
		if (cfg.some((p) => p !== `${this.pluginDir}/data.json` && p !== this.local.configDir)) this.hub.offerReload();
	}

	// ------------------------------------------------------------ status UI

	private setStatus(s: SyncStatus, detail = '') {
		this.status = s;
		this.statusDetail = detail;
		if (s === 'idle' || s === 'syncing' || s === 'off' || s === 'paused') this.statusCode = null;
		else if (s === 'auth' || s === 'locked' || s === 'offline') this.statusCode = s;
		else if (s === 'full') this.statusCode = 'quota';
		else if (s === 'error' && this.statusCode !== 'folder_missing') this.statusCode = 'error';
		this.emit();
	}

	get pendingCount() {
		return this.dirty.size;
	}

	getPendingPaths(): string[] {
		return [...this.dirty].sort();
	}

	statusText(): { icon: string; text: string; tip: string } {
		const pending = this.dirty.size;
		const last = this.state.lastSync ? new Date(this.state.lastSync).toLocaleTimeString() : tx('mai');
		const lock = this.t.protected ? ' · ' + tx('protetto') : '';
		switch (this.status) {
			case 'off':
				return {
					icon: 'cloud-off',
					text: '',
					tip: this.isFolderProvider && !this.localBase
						? tx('Configura la cartella su questo dispositivo per avviare la sincronizzazione.')
						: tx('Sincronizzazione disattivata – clic per configurare'),
				};
			case 'syncing':
				return { icon: 'refresh-cw', text: pending ? String(pending) : '', tip: this.statusDetail || tx('Sincronizzazione in corso…') };
			case 'offline':
				return { icon: 'wifi-off', text: pending ? String(pending) : '', tip: this.statusDetail || tx('Offline') };
			case 'error':
				return { icon: 'alert-triangle', text: '', tip: this.statusDetail ? tx('Errore: {0}', this.statusDetail) : tx('Sincronizzazione in errore') };
			case 'auth':
				return { icon: 'key-round', text: '', tip: this.statusDetail || tx('Ricollega {0}', this.label) };
			case 'locked':
				return { icon: 'lock', text: '', tip: tx('Dati protetti: inserisci la chiave principale per sbloccare') };
			case 'paused':
				return { icon: 'pause-circle', text: '', tip: this.statusDetail || tx('In pausa') };
			case 'full':
				return {
					icon: 'hard-drive',
					text: pending ? String(pending) : '',
					tip: pending === 1
						? tx('{0} è pieno: 1 modifica in attesa di caricamento. I file dagli altri dispositivi continuano ad arrivare.', this.label)
						: tx('{0} è pieno: {1} modifiche in attesa di caricamento. I file dagli altri dispositivi continuano ad arrivare.', this.label, pending),
				};
			default:
				return pending
					? {
						icon: 'cloud-upload',
						text: String(pending),
						tip: pending === 1 ? tx('1 modifica in coda') : tx('{0} modifiche in coda', pending),
					}
					: { icon: 'cloud', text: '', tip: tx('Sincronizzato con {0}{1} · ultimo controllo {2}', this.label, lock, last) };
		}
	}

	async pause() {
		this.t.enabled = false;
		await this.plugin.saveSettings();
		this.stop('paused');
	}

	private resetStateMemory() {
		this.state = emptyState(this.stateKey);
		this.dirty.clear();
	}

	async resetState() {
		this.stop('off');
		this.resetStateMemory();
		this.inner = null;
		this.vfsRemote = null;
		this.plainRemote = null;
		await this.saveStateNow();
	}

	async recoverMissingRoot(): Promise<void> {
		this.stop('off');
		this.backoffMs = 0;
		this.backoffUntil = 0;
		this.failSince = 0;
		this.failCount = 0;
		this.errStreak = 0;
		if (this.problem) {
			const key = this.alertKey(this.problem.kind);
			this.hub.alerts.dismiss(key);
			this.hub.alerts.reset(key);
			this.problem = null;
		}
		this.statusDetail = '';
		this.resetStateMemory();
		this.inner = null;
		this.vfsRemote = null;
		this.plainRemote = null;
		await this.saveStateNow();

		const inner = this.getInner();
		let root = await inner.findRoot();
		if (!root) root = await inner.createRoot();
		if (this.t.protected && this.keyfileCache) {
			const kfData = new TextEncoder().encode(JSON.stringify(this.keyfileCache)).buffer;
			await inner.upload(KEYFILE_V2, root.id, kfData).catch(() => undefined);
		}
		this.state.rootId = root.id;
		await this.saveStateNow();

		this.setStatus('idle');
		this.start();
		this.emit();
	}

	async disconnect() {
		await this.leaveRegistry();
		await this.resetState();
		await this.saveCredentials(null);
		this.forgetKey();
		this.t.enabled = false;
		await this.plugin.saveSettings();
		this.emit();
	}

	async destroy() {
		this.stop('off');
		await this.idle();
		await this.leaveRegistry();
		try {
			await this.saveCredentials(null);
		} catch {
			/* ignore */
		}
		this.forgetKey();
		for (const k of ['ambraia-circle', 'ambraia-circle-trust', 'ambraia-circle-cert', 'ambraia-circle-owner', 'ambraia-circle-intro']) {
			try {
				if (this.secret(this.sfx(k))) this.setSecret(this.sfx(k), '');
			} catch {
				/* ignore */
			}
		}
		this.registryCache = null;
		if (this.isFolderProvider) this.app.saveLocalStorage(this.sfx(LOCAL_BASE), null);
		this.quota = null;
		this.saveHealth();
		for (const p of [this.statePath, this.legacyStatePath, `${this.statePath}.bak`, `${this.statePath}.tmp`]) {
			try {
				if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p);
			} catch {
				/* ignore */
			}
		}
	}

	async idle() {
		while (this.running || this.upgradingBg) await new Promise((r) => window.setTimeout(r, 5));
	}

	get isMobile() {
		return Platform.isMobile;
	}
}

export const defaultFolder = (_vault = '') => 'Ambraia';
