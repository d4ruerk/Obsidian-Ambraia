import { App, Platform } from 'obsidian';
import type { Remote } from './providers';
import type { RemoteFile } from './types';
import {
	b64,
	hkdfSha512,
	keyedTag,
	openWithKey,
	randomHex,
	randomKey,
	SealedRecord,
	sealWithKey,
	shortHash,
	signHmac512,
	unb64,
	verifyHmac512,
} from './crypto';

/**
 * Device list ("circle") management without any central server.
 *
 * Records are encrypted with XChaCha20-Poly1305 under `circleKey` (derived from `DEK` via
 * HKDF-SHA-512 on protected vaults, or a random 256-bit key in the keychain on plain vaults)
 * and stored under opaque HMAC-derived names.
 *
 * All commands, shares and device introductions are authenticated with HMAC-SHA-512 (zero
 * elliptic curve dependencies).
 */

export const CONTROL_DIR = '.ambraia';
export const PAIR_FOLDER = '.ambraia/pairing';
export const DEVICES_ROOT = '.ambraia/devices';

const inVault = (vaultFolder: string, sub: string) => {
	const f = vaultFolder.replace(/^\/+|\/+$/g, '');
	return f ? `${f}/${CONTROL_DIR}/${sub}` : `${CONTROL_DIR}/${sub}`;
};

export function pairFolder(vaultFolder: string): string {
	return inVault(vaultFolder, 'pairing');
}

export function isControlPath(path: string): boolean {
	return /(^|\/)\.ambraia(\/|$)/.test(path);
}

export const CODE_TTL = 5 * 60_000;
export const GRANT_TTL = 3 * 60_000;
export const COMMAND_TTL = 30 * 86400_000;
const ID_KEY = 'ambraia-device-id';
const NAME_KEY = 'ambraia-device-name';

type LocalStore = { loadLocalStorage(k: string): unknown; saveLocalStorage(k: string, v: unknown): void };
const store = (app: App) => app as unknown as LocalStore;

export function deviceId(app: App): string {
	const rawId: unknown = store(app).loadLocalStorage(ID_KEY);
	let id = typeof rawId === 'string' ? rawId : '';
	if (!/^[a-f0-9]{16}$/.test(id)) {
		id = randomHex(8);
		store(app).saveLocalStorage(ID_KEY, id);
	}
	return id;
}

export function platformName(): string {
	if (Platform.isIosApp) return Platform.isTablet ? 'iPad' : 'iPhone';
	if (Platform.isAndroidApp) return Platform.isTablet ? 'Android tablet' : 'Android';
	if (Platform.isMacOS) return 'Mac';
	if (Platform.isWin) return 'Windows';
	if (Platform.isLinux) return 'Linux';
	return 'Obsidian';
}

export function deviceName(app: App): string {
	const rawName: unknown = store(app).loadLocalStorage(NAME_KEY);
	const saved = (typeof rawName === 'string' ? rawName : '').trim();
	if (saved) return saved.slice(0, 60);
	try {
		if (Platform.isDesktopApp) {
			const os = (window as unknown as { require: (m: string) => { hostname(): string } }).require('os');
			const h = os.hostname().replace(/\.local$/, '').trim();
			if (h) return h.slice(0, 60);
		}
	} catch {
		/* not available */
	}
	return platformName();
}

export function setDeviceName(app: App, name: string) {
	store(app).saveLocalStorage(NAME_KEY, name.trim().slice(0, 60) || null);
}

export function resetDeviceId(app: App) {
	store(app).saveLocalStorage(ID_KEY, null);
}

// ------------------------------------------------------------------ small file helpers

const enc = new TextEncoder();
const dec = new TextDecoder();
const toBuf = (o: unknown) => {
	const u = enc.encode(JSON.stringify(o));
	return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
};

async function rootOf(r: Remote, create: boolean): Promise<RemoteFile | null> {
	const f = await r.findRoot();
	if (f || !create) return f;
	return r.createRoot();
}

async function children(r: Remote, root: RemoteFile): Promise<RemoteFile[]> {
	return (await r.listAll(root.id)).filter((f) => !f.isFolder && f.parentId === root.id);
}

async function readJson<T>(r: Remote, f: RemoteFile): Promise<T | null> {
	try {
		return JSON.parse(dec.decode(await r.download(f.id))) as T;
	} catch {
		return null;
	}
}

async function writeJson(r: Remote, root: RemoteFile, name: string, data: unknown, existing?: RemoteFile | null) {
	const cur = existing ?? (await r.findChild(root.id, name));
	if (cur) return r.update(cur.id, toBuf(data), cur);
	return r.upload(name, root.id, toBuf(data));
}

async function remove(r: Remote, f: RemoteFile | null | undefined) {
	if (!f) return;
	try {
		await r.trash(f.id);
	} catch {
		/* already gone */
	}
}

export const encodeKey = (k: Uint8Array) => b64(k);

// ------------------------------------------------------------------ device list

export interface DeviceIntro {
	id: string;
	by: string;
	at: number;
	sig: string;
	parent?: DeviceIntro;
}

export interface DeviceInfo {
	id: string;
	name: string;
	platform: string;
	version: string;
	firstSeen: number;
	lastSeen: number;
	/** Symmetric HMAC-SHA-512 introduction chain from a paired device. */
	intro?: DeviceIntro;
	/** Cloud folders this device syncs (provider + path), so new services join the same folder. */
	folders?: { p: string; f: string }[];
}

export type DeviceAction = 'disconnect' | 'wipe';
export type CommandAction = DeviceAction | 'cancel';

export interface DeviceCommand {
	target: string;
	action: CommandAction;
	from: { id: string; name: string };
	at: number;
	intro?: DeviceIntro;
	/** HMAC-SHA-512 signature over canonical { target, action, from, at }. */
	sig?: string;
}

export interface DeviceEntry {
	info: DeviceInfo;
	pending: DeviceAction | null;
	trusted: boolean;
}

export interface TrustState {
	v: 2;
	/** Trusted device ids mapped to timestamp introduced. */
	members: Record<string, number>;
	revoked: Record<string, number>;
	restored: Record<string, number>;
}

export const emptyTrust = (): TrustState => ({ v: 2, members: {}, revoked: {}, restored: {} });

export interface RegistryKeys {
	circleKey(): Uint8Array | null;
	setCircleKey(k: Uint8Array): void;
	trust(): TrustState | null;
	saveTrust(t: TrustState): void;
	intro(): DeviceIntro | null;
	setIntro(i: DeviceIntro | null): void;
}

type Rec = { t: 'device'; d: DeviceInfo } | { t: 'command'; d: DeviceCommand } | { t: 'share'; d: unknown };

const LEGACY_DEV = /^device-([a-f0-9]{16})\.json$/;
const OPAQUE = /^x[0-9a-f]{20}\.bin$/;
const KEY_FILE = 'key.json';
const MAX_CHAIN = 24;

export async function devicesFolder(vaultFolder: string): Promise<string> {
	return inVault(vaultFolder, 'devices');
}

export async function legacyDevicesFolder(vaultFolder: string): Promise<string> {
	return `${DEVICES_ROOT}/${await shortHash(vaultFolder.toLowerCase())}`;
}

export async function moveLegacyRegistry(from: Remote, to: Remote): Promise<boolean> {
	try {
		const old = await from.findRoot();
		if (!old) return false;
		const files = await children(from, old);
		const cur = await to.findRoot();
		if (!cur || !(await children(to, cur)).length) {
			const dest = cur ?? (await to.createRoot());
			for (const f of files) await to.upload(f.name, dest.id, await from.download(f.id));
		}
		await (from.trashTree ? from.trashTree(old.id) : from.trash(old.id));
		return true;
	} catch {
		return false;
	}
}

export class NotAllowedError extends Error {
	constructor(msg = 'not allowed') {
		super(msg);
		this.name = 'NotAllowedError';
	}
}

const introBody = (i: DeviceIntro) => ({ id: i.id, by: i.by, at: i.at, parentSig: i.parent?.sig ?? null });
const cmdBody = (c: DeviceCommand) => ({ target: c.target, action: c.action, from: c.from, at: c.at });

function validIntroShape(i: unknown, depth = 0): i is DeviceIntro {
	if (!i || typeof i !== 'object' || depth > MAX_CHAIN) return false;
	const x = i as DeviceIntro;
	return (
		typeof x.id === 'string' &&
		/^[a-f0-9]{16}$/.test(x.id) &&
		typeof x.by === 'string' &&
		/^[a-f0-9]{16}$/.test(x.by) &&
		typeof x.sig === 'string' &&
		typeof x.at === 'number' &&
		(x.parent === undefined || validIntroShape(x.parent, depth + 1))
	);
}

const RECORD = OPAQUE;

export class DeviceRegistry {
	private root: RemoteFile | null = null;
	private key: Uint8Array | null;
	private authKeyCache: Uint8Array | null = null;
	private plain: boolean;

	constructor(
		private remote: Remote,
		key: Uint8Array | null,
		private keys: RegistryKeys,
	) {
		this.key = key;
		this.plain = !key;
	}

	outsider = false;

	private async authKey(): Promise<Uint8Array> {
		if (!this.key) throw new Error('no circle key');
		if (!this.authKeyCache) {
			this.authKeyCache = await hkdfSha512(this.key, new Uint8Array(0), 'ambraia:v2:circle-auth', 32);
		}
		return this.authKeyCache;
	}

	private async open(create: boolean): Promise<RemoteFile | null> {
		if (!this.root) this.root = await rootOf(this.remote, create);
		if (!this.root) return null;
		if (!this.key) this.key = this.keys.circleKey();
		if (!this.key) this.key = await this.legacyKey(this.root);
		if (!this.key && create) {
			const foreign = (await children(this.remote, this.root)).filter((f) => RECORD.test(f.name));
			if (foreign.length) {
				// Never silently delete remote opaque records when local circleKey is missing (#76)
				this.outsider = true;
				return null;
			}
			this.key = randomKey();
			this.keys.setCircleKey(this.key);
		}
		if (this.key) this.outsider = false;
		return this.key ? this.root : null;
	}

	private async legacyKey(root: RemoteFile): Promise<Uint8Array | null> {
		const files = (await children(this.remote, root)).filter((f) => f.name === KEY_FILE);
		files.sort((a, b) => String(a.createdTime ?? a.modifiedTime ?? '').localeCompare(String(b.createdTime ?? b.modifiedTime ?? '')) || a.id.localeCompare(b.id));
		for (const f of files) {
			const o = await readJson<{ k?: string }>(this.remote, f);
			if (o?.k) {
				try {
					const k = unb64(o.k);
					if (k.length === 32) {
						this.keys.setCircleKey(k);
						return k;
					}
				} catch {
					/* corrupt legacy key */
				}
			}
		}
		return null;
	}

	private async nameOf(kind: 'device' | 'command' | 'share', id = ''): Promise<string> {
		return `x${await keyedTag(this.key!, `${kind}:${id}`)}.bin`;
	}

	private async readRec<T>(f: RemoteFile): Promise<T | null> {
		const raw = await readJson<SealedRecord>(this.remote, f);
		return raw && this.key ? openWithKey<T>(this.key, raw, f.name) : null;
	}

	private async write(name: string, rec: Rec, existing?: RemoteFile | null) {
		return writeJson(this.remote, this.root!, name, await sealWithKey(this.key!, rec, name), existing);
	}

	// ---------------------------------------------------------------- trust

	private trustState(): TrustState {
		const t = this.keys.trust();
		if (t && (t.v === 2 || (t.v as number) === 1) && t.members && t.revoked) {
			const members: Record<string, number> = {};
			for (const [k, v] of Object.entries(t.members as Record<string, unknown>)) members[k] = typeof v === 'number' ? v : Date.now();
			return { v: 2, members, revoked: { ...t.revoked }, restored: { ...(t.restored ?? {}) } };
		}
		return emptyTrust();
	}

	async ownIntro(me: string): Promise<DeviceIntro> {
		const saved = this.keys.intro();
		if (saved && saved.id === me && validIntroShape(saved)) return saved;
		const ak = await this.authKey();
		const at = Date.now();
		const self: DeviceIntro = { id: me, by: me, at, sig: '' };
		self.sig = await signHmac512(ak, introBody(self));
		this.keys.setIntro(self);
		const t = this.trustState();
		t.members[me] = at;
		delete t.revoked[me];
		this.keys.saveTrust(t);
		return self;
	}

	async issueIntro(me: string, targetId: string): Promise<DeviceIntro> {
		const ak = await this.authKey();
		const parent = await this.ownIntro(me);
		const at = Date.now();
		const intro: DeviceIntro = { id: targetId, by: me, at, parent, sig: '' };
		intro.sig = await signHmac512(ak, introBody(intro));
		return intro;
	}

	private async verifyIntroChain(intro: DeviceIntro, trust: TrustState): Promise<DeviceIntro[] | null> {
		if (!validIntroShape(intro)) return null;
		const ak = await this.authKey();
		const path: DeviceIntro[] = [];
		let cur: DeviceIntro | undefined = intro;
		while (cur) {
			if (trust.revoked[cur.id]) return null;
			if (!(await verifyHmac512(ak, introBody(cur), cur.sig))) return null;
			if (trust.members[cur.id]) return path;
			path.push(cur);
			if (cur.by === cur.id) break; // self-intro is only trusted if already in trust.members
			cur = cur.parent;
		}
		return null;
	}

	private async scan(me: string): Promise<{ devices: Map<string, DeviceInfo>; cmds: Map<string, DeviceCommand>; trust: TrustState; shares: { f: RemoteFile; d: unknown }[] }> {
		const root = this.root!;
		const files = await children(this.remote, root);
		const devices = new Map<string, DeviceInfo>();
		const rawCmds: DeviceCommand[] = [];
		const shares: { f: RemoteFile; d: unknown }[] = [];
		for (const f of files) {
			if (OPAQUE.test(f.name)) {
				const rec = await this.readRec<Rec>(f);
				if (!rec) continue;
				if (rec.t === 'device' && rec.d && typeof rec.d.id === 'string' && f.name === (await this.nameOf('device', rec.d.id))) devices.set(rec.d.id, rec.d);
				else if (rec.t === 'command' && rec.d && typeof rec.d.target === 'string' && f.name === (await this.nameOf('command', rec.d.target))) rawCmds.push(rec.d);
				else if (rec.t === 'share') shares.push({ f, d: rec.d });
			} else {
				const m = LEGACY_DEV.exec(f.name);
				if (!m || devices.has(m[1])) continue;
				const info = await this.readRec<DeviceInfo>(f);
				if (info && info.id === m[1]) devices.set(info.id, info);
			}
		}
		let trust = this.keys.trust() ? this.trustState() : null;
		if (!trust) {
			trust = emptyTrust();
			for (const d of devices.values()) trust.members[d.id] = d.firstSeen || Date.now();
		}
		if (/^[a-f0-9]{16}$/.test(me)) {
			await this.ownIntro(me);
			trust.members[me] = trust.members[me] ?? Date.now();
		}

		const cmds = new Map<string, DeviceCommand>();
		for (const c of rawCmds.sort((a, b) => a.at - b.at)) {
			if (!(await this.validCommand(c, trust))) continue;
			cmds.set(c.target, c);
			if (c.action === 'cancel') {
				// Require strictly newer timestamp than revocation and disallow self-cancel (#49)
				if (c.from.id !== c.target && (trust.revoked[c.target] ?? 0) < c.at) {
					delete trust.revoked[c.target];
					trust.restored[c.target] = c.at;
					trust.members[c.target] = trust.members[c.target] ?? c.at;
				}
			} else if ((trust.restored[c.target] ?? 0) < c.at && c.target !== me) {
				trust.revoked[c.target] = Math.max(trust.revoked[c.target] ?? 0, c.at);
				delete trust.members[c.target];
			}
		}

		for (let round = 0; round < MAX_CHAIN; round++) {
			let learned = false;
			for (const d of devices.values()) {
				if (!d.intro || trust.members[d.id] || trust.revoked[d.id] || d.intro.id !== d.id) continue;
				const path = await this.verifyIntroChain(d.intro, trust);
				if (!path) continue;
				for (const p of path) if (!trust.revoked[p.id]) trust.members[p.id] = p.at;
				learned = true;
			}
			if (!learned) break;
		}
		this.keys.saveTrust(trust);
		return { devices, cmds, trust, shares };
	}

	private async validCommand(c: DeviceCommand, trust: TrustState): Promise<boolean> {
		if (!c || !['disconnect', 'wipe', 'cancel'].includes(c.action) || typeof c.at !== 'number' || c.at > Date.now() + 86400_000) return false;
		if (!c.from || typeof c.from.id !== 'string' || !c.sig) return false;
		if (c.action === 'cancel' && c.from.id === c.target) return false;
		if (trust.revoked[c.from.id] && trust.revoked[c.from.id] <= c.at) return false;
		let trustedMember = !!trust.members[c.from.id];
		if (!trustedMember && c.intro && c.intro.id === c.from.id) {
			const path = await this.verifyIntroChain(c.intro, trust);
			if (path) trustedMember = true;
		}
		if (!trustedMember) return false;
		const ak = await this.authKey();
		return verifyHmac512(ak, cmdBody(c), c.sig);
	}

	isTrusted(id: string): boolean {
		const t = this.trustState();
		return !!t.members[id] && !t.revoked[id];
	}

	// ---------------------------------------------------------------- heartbeat and commands

	async heartbeat(me: Omit<DeviceInfo, 'firstSeen' | 'lastSeen' | 'intro'>): Promise<DeviceCommand | null> {
		const root = await this.open(true);
		if (!root || !this.key) return null;
		const { devices, cmds } = await this.scan(me.id);
		const mine = cmds.get(me.id);
		if (mine && mine.action !== 'cancel') return this.forMe(mine);
		const intro = await this.ownIntro(me.id);
		const name = await this.nameOf('device', me.id);
		const cur = await this.remote.findChild(root.id, name);
		const old = devices.get(me.id);
		let firstSeen = old?.firstSeen ?? 0;
		const legacy = await this.remote.findChild(root.id, `device-${me.id}.json`);
		if (legacy) {
			const l = await this.readRec<DeviceInfo>(legacy);
			if (l?.firstSeen && (!firstSeen || l.firstSeen < firstSeen)) firstSeen = l.firstSeen;
			await remove(this.remote, legacy);
		}
		const now = Date.now();
		const info: DeviceInfo = { ...me, intro, firstSeen: firstSeen || now, lastSeen: now };
		await this.write(name, { t: 'device', d: info }, cur);
		await this.dropLegacy(root);
		return null;
	}

	private forMe(c: DeviceCommand): DeviceCommand {
		if (c.action === 'wipe' && Date.now() - c.at > COMMAND_TTL) return { ...c, action: 'disconnect' };
		return c;
	}

	private async dropLegacy(root: RemoteFile, cachedFiles?: RemoteFile[]) {
		const files = cachedFiles ?? (await children(this.remote, root));
		if (files.some((f) => LEGACY_DEV.test(f.name))) return;
		if (this.plain) for (const f of files) if (f.name === KEY_FILE) await remove(this.remote, f);
	}

	async commandFor(id: string): Promise<DeviceCommand | null> {
		const root = await this.open(false);
		if (!root) return null;
		const { cmds } = await this.scan(id);
		const c = cmds.get(id);
		return c && c.action !== 'cancel' ? this.forMe(c) : null;
	}

	async list(me?: string): Promise<DeviceEntry[]> {
		const root = await this.open(false);
		if (!root) return [];
		const self = me ?? this.keys.intro()?.id ?? '';
		const { devices, cmds, trust } = await this.scan(self);
		return [...devices.values()]
			.map((info) => {
				const c = cmds.get(info.id);
				const pending = c && c.action !== 'cancel' ? c.action : null;
				return { info, pending, trusted: !!trust.members[info.id] && !trust.revoked[info.id] };
			})
			.sort((a, b) => b.info.lastSeen - a.info.lastSeen);
	}

	async send(target: string, action: CommandAction, from: { id: string; name: string }) {
		const root = await this.open(true);
		if (!root || !this.key) throw new Error('device list unavailable');
		const { trust } = await this.scan(from.id);
		if (trust.revoked[from.id] || !trust.members[from.id]) throw new NotAllowedError();
		if (target === from.id && action !== 'cancel') throw new NotAllowedError('use leave');
		const intro = await this.ownIntro(from.id);
		const ak = await this.authKey();
		const body = { target, action, from, at: Date.now() };
		const cmd: DeviceCommand = { ...body, intro, sig: await signHmac512(ak, body) };
		await this.write(await this.nameOf('command', target), { t: 'command', d: cmd });
		const t = this.trustState();
		if (action === 'cancel') {
			delete t.revoked[target];
			t.restored[target] = body.at;
		} else {
			t.revoked[target] = body.at;
			delete t.members[target];
		}
		this.keys.saveTrust(t);
	}

	async cancel(target: string, from: { id: string; name: string }) {
		await this.send(target, 'cancel', from);
	}

	async forget(id: string) {
		const root = await this.open(false);
		if (!root) return;
		// Keep the command record so other devices still learn about the revocation during scan()
		for (const n of [await this.nameOf('device', id), `device-${id}.json`]) {
			await remove(this.remote, await this.remote.findChild(root.id, n));
		}
	}

	async readmit(target: string, from: { id: string; name: string }) {
		const root = await this.open(false);
		if (!root) return;
		const { cmds } = await this.scan(from.id);
		const c = cmds.get(target);
		if (c && c.action !== 'cancel') await this.send(target, 'cancel', from);
	}

	async introduce(me: string, newDeviceId?: string): Promise<{ members: Record<string, number>; revoked: Record<string, number>; intro: DeviceIntro }> {
		const root = await this.open(true);
		if (root) await this.scan(me);
		const t = this.trustState();
		const intro = newDeviceId ? await this.issueIntro(me, newDeviceId) : await this.ownIntro(me);
		if (newDeviceId) {
			t.members[newDeviceId] = intro.at;
			delete t.revoked[newDeviceId];
			this.keys.saveTrust(t);
		}
		return { members: t.members, revoked: t.revoked, intro };
	}

	// ---------------------------------------------------------------- shared links

	async readShares(): Promise<unknown[]> {
		const root = await this.open(false);
		if (!root) return [];
		const trust = this.trustState();
		const ak = await this.authKey();
		const out: unknown[] = [];
		for (const f of await children(this.remote, root)) {
			if (!OPAQUE.test(f.name)) continue;
			const rec = await this.readRec<Rec & { by?: string; sig?: string }>(f);
			if (rec?.t !== 'share' || !rec.d || typeof (rec.d as { id?: unknown }).id !== 'string') continue;
			const id = (rec.d as { id: string }).id;
			if (f.name !== (await this.nameOf('share', id))) continue;
			const trusted = typeof rec.by === 'string' && !trust.revoked[rec.by] && !!trust.members[rec.by];
			if (!trusted || typeof rec.sig !== 'string' || !(await verifyHmac512(ak, { id, d: rec.d }, rec.sig))) continue;
			out.push(rec.d);
		}
		return out;
	}

	async writeShare(id: string, d: unknown, me: string) {
		const root = await this.open(true);
		if (!root || !this.key) return;
		const trust = this.trustState();
		if (trust.revoked[me] || !trust.members[me]) return;
		const ak = await this.authKey();
		const name = await this.nameOf('share', id);
		await this.write(name, { t: 'share', d, by: me, sig: await signHmac512(ak, { id, d }) } as Rec, await this.remote.findChild(root.id, name));
	}

	async removeShare(id: string) {
		const root = await this.open(false);
		if (root) await remove(this.remote, await this.remote.findChild(root.id, await this.nameOf('share', id)));
	}
}
