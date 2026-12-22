import { requestUrl } from 'obsidian';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import type { Credentials, ProviderId } from './providers';
import type { DeviceIntro } from './devices';
import { deviceId, deviceName } from './devices';
import {
	b64,
	b64u,
	bytesToHex,
	canonical,
	concat,
	constantTimeEqual,
	DEFAULT_KDF_V2,
	derivePairCheckKey,
	hkdfSha512,
	hmacSha256,
	KeyfileV2,
	parseKeyfileV2,
	unb64,
	unb64u,
	unlockVaultKeyfileV2,
	WrongKeyError,
	zeroize,
} from './crypto';
import { deriveArgon2id } from './kdfWorker';
import type { SyncHub } from './hub';

export const PAIR_VIEWER_URL = 'https://d4ruerk.github.io/Obsidian-Ambraia/pair/';
export const DEFAULT_RELAY_URL = 'https://ntfy.sh';
export const PAIR_TTL_SEC = 300;
export const REDEEM_CACHE_TTL_MS = 60_000;
export const REDEEM_MAX_ATTEMPTS = 5;

const te = new TextEncoder();
const td = new TextDecoder();
const rnd = (n: number) => window.crypto.getRandomValues(new Uint8Array(n));

export interface BootstrapTarget {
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
}

export interface BootstrapBundle {
	v: 2;
	ticketId: string;
	exp: number;
	fromDevice: { id: string; name: string };
	targets: BootstrapTarget[];
	syncSettings: {
		pollSeconds: number;
		conflictMode: 'merge' | 'copy';
		syncConfigSettings: boolean;
		syncConfigAppearance: boolean;
		syncConfigPlugins: boolean;
		ignorePatterns: string;
	};
}

export interface PinHeader {
	type: 'pin';
	kdf: { type: 'argon2id'; m: number; t: number; p: number };
	salt: string;
	wrapNonce: string;
	wrapCt: string;
	commit: string;
}

type GrantHeaderPayload =
	| { kind: 'keyfile'; keyfile: KeyfileV2 }
	| { kind: 'pin'; pinHeader: PinHeader };

interface HelloPacket {
	nonceB: string;
	devIdB: string;
	devNameB: string;
}

interface GrantPacket {
	v: 2;
	headerNonce: string;
	headerCt: string;
	bundleNonce: string;
	bundleCt: string;
}

export interface RelayTransport {
	post(topic: string, data: unknown, relayUrl: string): Promise<void>;
	poll<T = unknown>(topic: string, relayUrl: string): Promise<T[]>;
}

async function defaultRelayHttp(url: string, method: string, body?: string, throwOnError = false): Promise<string | null> {
	try {
		const r = await requestUrl({
			url,
			method,
			...(body !== undefined ? { body } : {}),
			headers: {
				'User-Agent': 'Ambraia/1.1.7 (+https://github.com/d4ruerk/Obsidian-Ambraia)',
				'X-Firebase': 'no',
				'X-UnifiedPush': '0',
			},
			throw: false,
		});
		if (r.status >= 200 && r.status < 300) return r.text;
		if (throwOnError) throw new Error(`Relay HTTP ${r.status}`);
		return null;
	} catch (e) {
		if (throwOnError) throw e;
		/* offline or relay unreachable */
	}
	return null;
}

export const defaultRelayTransport: RelayTransport = {
	async post(topic: string, data: unknown, relayUrl: string) {
		const url = `${relayUrl.replace(/\/+$/, '')}/${topic}`;
		await defaultRelayHttp(url, 'POST', JSON.stringify(data), true);
	},
	async poll<T = unknown>(topic: string, relayUrl: string): Promise<T[]> {
		const url = `${relayUrl.replace(/\/+$/, '')}/${topic}/json?poll=1&since=10m`;
		const text = await defaultRelayHttp(url, 'GET');
		if (!text) return [];
		const out: T[] = [];
		for (const line of text.trim().split('\n')) {
			if (!line) continue;
			try {
				const m = JSON.parse(line) as { message?: string };
				if (m?.message) out.push(JSON.parse(m.message) as T);
			} catch {
				/* ignore malformed lines */
			}
		}
		return out;
	},
};

export interface ParsedPairLink {
	v: 2;
	ticketId: string;
	linkKey: Uint8Array;
	expUnixSec: number;
	relayUrl: string;
	fragment: string;
}

function encodeRelayTag(relayUrl: string): string {
	const norm = relayUrl.trim().replace(/\/+$/, '');
	if (!norm || norm === DEFAULT_RELAY_URL) return '0';
	return b64u(te.encode(norm));
}

function decodeRelayTag(tag: string): string {
	if (!tag || tag === '0') return DEFAULT_RELAY_URL;
	try {
		const url = td.decode(unb64u(tag));
		return /^https:\/\//i.test(url) ? url.replace(/\/+$/, '') : DEFAULT_RELAY_URL;
	} catch {
		return DEFAULT_RELAY_URL;
	}
}

export async function deriveTopics(linkKey: Uint8Array, ticketId: string): Promise<{ claimTopic: string; grantTopic: string }> {
	const claim = await hmacSha256(linkKey, te.encode(`claim:${ticketId}`));
	const grant = await hmacSha256(linkKey, te.encode(`grant:${ticketId}`));
	return {
		claimTopic: `ab2-c-${bytesToHex(claim).slice(0, 24)}`,
		grantTopic: `ab2-g-${bytesToHex(grant).slice(0, 24)}`,
	};
}

function randomEightDigitPin(): string {
	// Rejection sampling to eliminate modulo bias (#97)
	const RANGE = 90_000_000;
	const LIMIT = Math.floor(0x100000000 / RANGE) * RANGE;
	for (;;) {
		const r = rnd(4);
		const val = ((r[0] << 24) | (r[1] << 16) | (r[2] << 8) | r[3]) >>> 0;
		if (val < LIMIT) return String((val % RANGE) + 10_000_000);
	}
}

async function sealPinCheckKey(pin: string, pinCheckKey: Uint8Array): Promise<PinHeader> {
	const kdf = DEFAULT_KDF_V2;
	const salt = rnd(32);
	const wrapNonce = rnd(24);
	const pw = te.encode(pin.normalize('NFC'));
	const aad = te.encode(canonical({ type: 'pin', kdf, salt: b64(salt) }));
	let kek: Uint8Array | null = null;
	let okm: Uint8Array | null = null;
	try {
		kek = await deriveArgon2id(pw, salt, { ...kdf, dkLen: 32 });
		okm = await hkdfSha512(kek, salt, 'ambraia:v2:pin-wrap', 64);
		const wrapKey = okm.subarray(0, 32);
		const commitKey = okm.subarray(32, 64);
		const wrapCt = xchacha20poly1305(wrapKey, wrapNonce, aad).encrypt(pinCheckKey);
		const commit = await hmacSha256(commitKey, concat(aad, wrapNonce, wrapCt));
		return {
			type: 'pin',
			kdf,
			salt: b64(salt),
			wrapNonce: b64(wrapNonce),
			wrapCt: b64(wrapCt),
			commit: b64(commit),
		};
	} finally {
		zeroize(pw, kek, okm);
	}
}

async function openPinCheckKey(header: PinHeader, pin: string): Promise<Uint8Array> {
	if (!header?.kdf || header.kdf.m < 8192 || header.kdf.m > 1048576 || header.kdf.t < 1 || header.kdf.t > 10 || header.kdf.p < 1 || header.kdf.p > 4) {
		throw new WrongKeyError('wrong-pin');
	}
	const pw = te.encode(pin.normalize('NFC'));
	let kek: Uint8Array | null = null;
	let okm: Uint8Array | null = null;
	try {
		const salt = unb64(header.salt);
		const wrapNonce = unb64(header.wrapNonce);
		const wrapCt = unb64(header.wrapCt);
		const commit = unb64(header.commit);
		const aad = te.encode(canonical({ type: 'pin', kdf: header.kdf, salt: header.salt }));
		kek = await deriveArgon2id(pw, salt, { ...header.kdf, dkLen: 32 });
		okm = await hkdfSha512(kek, salt, 'ambraia:v2:pin-wrap', 64);
		const wrapKey = okm.subarray(0, 32);
		const commitKey = okm.subarray(32, 64);
		const expected = await hmacSha256(commitKey, concat(aad, wrapNonce, wrapCt));
		if (!constantTimeEqual(commit, expected)) throw new WrongKeyError('wrong-pin');
		const key = xchacha20poly1305(wrapKey, wrapNonce, aad).decrypt(wrapCt);
		if (key.length !== 32) throw new WrongKeyError('wrong-pin');
		return new Uint8Array(key);
	} catch (e) {
		if (e instanceof WrongKeyError) throw e;
		throw new WrongKeyError('wrong-pin');
	} finally {
		zeroize(pw, kek, okm);
	}
}

export function parsePairPayload(rawInput: string): ParsedPairLink | null {
	let s = rawInput.trim();
	if (!s) return null;
	// Support full URL, obsidian://ambraia-pair?payload=..., or raw fragment
	if (s.includes('payload=')) {
		try {
			const idx = s.indexOf('payload=');
			const q = s.slice(idx + 'payload='.length).split('&')[0];
			s = decodeURIComponent(q);
		} catch {
			return null;
		}
	} else if (s.includes('#')) {
		s = s.slice(s.indexOf('#') + 1);
	}
	const parts = s.split('.');
	if (parts.length !== 5 || parts[0] !== 'v2') return null;
	const [, ticketId, linkKeyStr, expStr, relayTag] = parts;
	const expUnixSec = Number(expStr);
	if (!Number.isFinite(expUnixSec) || expUnixSec <= 0) return null;
	try {
		const tidBytes = unb64u(ticketId);
		const linkKey = unb64u(linkKeyStr);
		if (tidBytes.length !== 16 || linkKey.length !== 32) return null;
		return {
			v: 2,
			ticketId,
			linkKey,
			expUnixSec,
			relayUrl: decodeRelayTag(relayTag),
			fragment: s,
		};
	} catch {
		return null;
	}
}

export class PairLinkSession {
	consumed = false;
	closed = false;
	private timer: number | null = null;
	private checking = false;
	private _pin: string | undefined;
	private _headerPayload: GrantHeaderPayload | null;

	constructor(
		private hub: SyncHub,
		readonly url: string,
		readonly payload: string,
		readonly ticketId: string,
		private linkKey: Uint8Array,
		readonly expiresAt: number,
		readonly relayUrl: string,
		private claimTopic: string,
		private grantTopic: string,
		headerPayload: GrantHeaderPayload,
		private authSecretKey: Uint8Array,
		readonly requiresPin: boolean,
		pin: string | undefined,
		private transport: RelayTransport,
	) {
		this._headerPayload = headerPayload;
		this._pin = pin;
	}

	get pin(): string | undefined {
		return this._pin;
	}

	get expired(): boolean {
		return Date.now() >= this.expiresAt;
	}

	/**
	 * Checks `claimTopic` once. Validates & decrypts `HELLO` via AEAD BEFORE marking
	 * the ticket consumed (prevents unauthenticated DoS on the topic).
	 */
	async pollOnce(): Promise<{ transferred: boolean; deviceName?: string }> {
		if (this.consumed || this.closed || this.expired || this.checking) {
			if (this.expired) this.close();
			return { transferred: false };
		}
		this.checking = true;
		try {
			const msgs = await this.transport.poll<{ nonce?: string; ct?: string }>(this.claimTopic, this.relayUrl);
			if (!msgs.length) return { transferred: false };

			const helloKey = await hkdfSha512(this.linkKey, new Uint8Array(0), 'hello', 32);
			let hello: HelloPacket | null = null;
			let nonceB: Uint8Array | null = null;
			try {
				for (const m of msgs) {
					if (!m || typeof m.nonce !== 'string' || typeof m.ct !== 'string') continue;
					try {
						const pt = xchacha20poly1305(helloKey, unb64(m.nonce), te.encode(this.ticketId)).decrypt(unb64(m.ct));
						const parsed = JSON.parse(td.decode(pt)) as HelloPacket;
						if (
							parsed &&
							typeof parsed.nonceB === 'string' &&
							typeof parsed.devIdB === 'string' &&
							/^[a-f0-9]{16}$/.test(parsed.devIdB) &&
							typeof parsed.devNameB === 'string'
						) {
							const nb = unb64(parsed.nonceB);
							if (nb.length === 24) {
								hello = parsed;
								nonceB = nb;
								break;
							}
						}
					} catch {
						/* forged or malformed HELLO: ignore without burning ticket */
					}
				}
			} finally {
				zeroize(helloKey);
			}

			if (!hello || !nonceB || !this._headerPayload) return { transferred: false };

			// Build grant before marking ticket consumed so delivery errors don't burn the ticket (#50)
			const targets: BootstrapTarget[] = [];
			for (const m of this.hub.managers) {
				if (!m.connected) continue;
				const ex = await m.exportBootstrapTarget(hello.devIdB);
				if (ex) targets.push(ex.target);
			}

			const app = (this.hub as unknown as { app: import('obsidian').App }).app;
			const s = this.hub.settings;
			const bundle: BootstrapBundle = {
				v: 2,
				ticketId: this.ticketId,
				exp: this.expiresAt,
				fromDevice: { id: deviceId(app), name: deviceName(app) },
				targets,
				syncSettings: {
					pollSeconds: s.pollSeconds,
					conflictMode: s.conflictMode,
					syncConfigSettings: s.syncConfigSettings,
					syncConfigAppearance: s.syncConfigAppearance,
					syncConfigPlugins: s.syncConfigPlugins,
					ignorePatterns: s.ignorePatterns,
				},
			};

			const headerKey = await hkdfSha512(this.linkKey, new Uint8Array(0), `header:${this.ticketId}`, 32);
			const bundleKey = await hkdfSha512(
				concat(this.linkKey, this.authSecretKey),
				nonceB,
				`ambraia-pair-v2:${this.ticketId}`,
				32,
			);
			let delivered = false;
			try {
				const headerNonce = rnd(24);
				const headerCt = xchacha20poly1305(headerKey, headerNonce, te.encode(this.ticketId)).encrypt(
					te.encode(JSON.stringify(this._headerPayload)),
				);
				const bundleNonce = rnd(24);
				const bundleCt = xchacha20poly1305(
					bundleKey,
					bundleNonce,
					te.encode(`${this.ticketId}|${hello.devIdB}`),
				).encrypt(te.encode(JSON.stringify(bundle)));

				const grant: GrantPacket = {
					v: 2,
					headerNonce: b64(headerNonce),
					headerCt: b64(headerCt),
					bundleNonce: b64(bundleNonce),
					bundleCt: b64(bundleCt),
				};
				let lastErr: unknown;
				for (let attempt = 0; attempt < 3; attempt++) {
					try {
						await this.transport.post(this.grantTopic, grant, this.relayUrl);
						delivered = true;
						break;
					} catch (e) {
						lastErr = e;
						if (attempt < 2) await new Promise((r) => window.setTimeout(r, 350 * (attempt + 1)));
					}
				}
				if (!delivered) throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'grant-post-failed'));
				this.consumed = true;
				this.stopPolling();
			} finally {
				zeroize(headerKey, bundleKey);
				if (delivered) this.wipeSecrets();
			}

			return { transferred: true, deviceName: hello.devNameB };
		} finally {
			this.checking = false;
		}
	}

	startPolling(onTransferred: (deviceName: string) => void, onExpired?: () => void, intervalMs = 2000) {
		this.stopPolling();
		this.timer = window.setInterval(() => {
			if (this.expired) {
				this.close();
				onExpired?.();
				return;
			}
			void this.pollOnce()
				.then((res) => {
					if (res.transferred) onTransferred(res.deviceName ?? 'Obsidian');
				})
				.catch(() => undefined);
		}, intervalMs);
	}

	stopPolling() {
		if (this.timer) {
			window.clearInterval(this.timer);
			this.timer = null;
		}
	}

	private wipeSecrets() {
		zeroize(this.linkKey, this.authSecretKey);
		this._headerPayload = null;
	}

	close() {
		this.closed = true;
		this.stopPolling();
		this.wipeSecrets();
		this._pin = undefined;
	}
}

export async function createOneTimePairLink(
	hub: SyncHub,
	opts: {
		viewerUrl?: string;
		relayUrl?: string;
		transport?: RelayTransport;
		now?: number;
	} = {},
): Promise<PairLinkSession> {
	const connected = hub.managers.filter((m) => m.connected);
	if (!connected.length) throw new Error('No connected sync services to share');

	const now = opts.now ?? Date.now();
	const expUnixSec = Math.floor(now / 1000) + PAIR_TTL_SEC;
	const expiresAt = expUnixSec * 1000;
	const ticketId = b64u(rnd(16));
	const linkKey = rnd(32);
	const relayUrl = (opts.relayUrl ?? hub.settings.shareRelayUrl ?? DEFAULT_RELAY_URL).trim().replace(/\/+$/, '');
	const relayTag = encodeRelayTag(relayUrl);
	const fragment = `v2.${ticketId}.${b64u(linkKey)}.${expUnixSec}.${relayTag}`;
	const url = opts.viewerUrl ? `${opts.viewerUrl.replace(/#.*$/, '')}#${fragment}` : `obsidian://ambraia-pair?payload=${encodeURIComponent(fragment)}`;

	const { claimTopic, grantTopic } = await deriveTopics(linkKey, ticketId);

	let headerPayload: GrantHeaderPayload;
	let authSecretKey: Uint8Array;
	let requiresPin = false;
	let pin: string | undefined;

	const protectedMgr = connected.find((m) => m.t.protected);
	if (protectedMgr) {
		const cryptoData = await protectedMgr.getPairingCrypto();
		if (!cryptoData) throw new Error('Unlock the protected vault before linking a new device');
		headerPayload = { kind: 'keyfile', keyfile: cryptoData.keyfile };
		authSecretKey = cryptoData.pairCheckKey;
	} else {
		requiresPin = true;
		pin = randomEightDigitPin();
		authSecretKey = rnd(32);
		headerPayload = { kind: 'pin', pinHeader: await sealPinCheckKey(pin, authSecretKey) };
	}

	return new PairLinkSession(
		hub,
		url,
		fragment,
		ticketId,
		linkKey,
		expiresAt,
		relayUrl,
		claimTopic,
		grantTopic,
		headerPayload,
		authSecretKey,
		requiresPin,
		pin,
		opts.transport ?? defaultRelayTransport,
	);
}

/**
 * Device B redemption state: fetches GRANT once from the relay, caches the encrypted
 * bundle in RAM for up to 60s / 5 wrong attempts so typos don't re-hit the single-use relay.
 */
export class PairRedeemSession {
	private exhausted = false;
	private cachedGrant: {
		header: GrantHeaderPayload;
		nonceB: Uint8Array;
		bundleNonce: Uint8Array;
		bundleCt: Uint8Array;
		devIdB: string;
		cachedAt: number;
		attempts: number;
	} | null = null;

	constructor(
		private hub: SyncHub,
		readonly parsed: ParsedPairLink,
		private transport: RelayTransport = defaultRelayTransport,
	) {}

	get isExpired(): boolean {
		return Math.floor(Date.now() / 1000) >= this.parsed.expUnixSec;
	}

	get requiresPin(): boolean {
		return this.cachedGrant?.header.kind === 'pin';
	}

	get attemptsLeft(): number {
		if (this.exhausted) return 0;
		return this.cachedGrant ? Math.max(0, REDEEM_MAX_ATTEMPTS - this.cachedGrant.attempts) : REDEEM_MAX_ATTEMPTS;
	}

	async fetchGrant(opts: { maxWaitMs?: number; pollEveryMs?: number } = {}): Promise<{ requiresPin: boolean }> {
		if (this.cachedGrant && Date.now() - this.cachedGrant.cachedAt <= REDEEM_CACHE_TTL_MS) {
			return { requiresPin: this.cachedGrant.header.kind === 'pin' };
		}
		if (this.isExpired) throw new Error('link-expired');

		const { ticketId, linkKey, relayUrl } = this.parsed;
		const { claimTopic, grantTopic } = await deriveTopics(linkKey, ticketId);
		const app = (this.hub as unknown as { app: import('obsidian').App }).app;
		const devIdB = deviceId(app);
		const devNameB = deviceName(app);
		const nonceB = rnd(24);

		const helloKey = await hkdfSha512(linkKey, new Uint8Array(0), 'hello', 32);
		try {
			const helloNonce = rnd(24);
			const helloCt = xchacha20poly1305(helloKey, helloNonce, te.encode(ticketId)).encrypt(
				te.encode(JSON.stringify({ nonceB: b64(nonceB), devIdB, devNameB } satisfies HelloPacket)),
			);
			await this.transport.post(claimTopic, { nonce: b64(helloNonce), ct: b64(helloCt) }, relayUrl);
		} finally {
			zeroize(helloKey);
		}

		const deadline = Date.now() + (opts.maxWaitMs ?? 20_000);
		const every = opts.pollEveryMs ?? 600;
		const headerKey = await hkdfSha512(linkKey, new Uint8Array(0), `header:${ticketId}`, 32);
		try {
			while (Date.now() < deadline && !this.isExpired) {
				const msgs = await this.transport.poll<GrantPacket>(grantTopic, relayUrl);
				// Authenticate headerCt inside loop so forged v===2 messages don't abort pairing (#60)
				for (const m of msgs) {
					if (!m || m.v !== 2 || typeof m.headerNonce !== 'string' || typeof m.headerCt !== 'string' || typeof m.bundleNonce !== 'string' || typeof m.bundleCt !== 'string') continue;
					try {
						const hPlain = xchacha20poly1305(headerKey, unb64(m.headerNonce), te.encode(ticketId)).decrypt(
							unb64(m.headerCt),
						);
						const header = JSON.parse(td.decode(hPlain)) as GrantHeaderPayload;
						if (header.kind === 'keyfile') parseKeyfileV2(JSON.stringify(header.keyfile));
						this.cachedGrant = {
							header,
							nonceB,
							bundleNonce: unb64(m.bundleNonce),
							bundleCt: unb64(m.bundleCt),
							devIdB,
							cachedAt: Date.now(),
							attempts: 0,
						};
						return { requiresPin: header.kind === 'pin' };
					} catch {
						/* forged or malformed grant: keep polling */
					}
				}
				await new Promise((r) => window.setTimeout(r, every));
			}
		} finally {
			zeroize(headerKey);
		}
		throw new Error('grant-timeout');
	}

	async unlockAndApply(secretInput: string): Promise<{ targetsCount: number; fromDeviceName: string }> {
		const g = this.cachedGrant;
		if (!g) throw new Error('grant-missing');
		if (Date.now() - g.cachedAt > REDEEM_CACHE_TTL_MS) {
			this.wipe();
			throw new Error('grant-cache-expired');
		}
		if (g.attempts >= REDEEM_MAX_ATTEMPTS) {
			this.wipe();
			throw new Error('too-many-attempts');
		}

		let dek: Uint8Array | null = null;
		let authKey: Uint8Array | null = null;
		let bundleKey: Uint8Array | null = null;
		let keyfileKid: string | undefined;
		const s = this.hub.settings;
		const prevSettings = {
			pollSeconds: s.pollSeconds,
			conflictMode: s.conflictMode,
			syncConfigSettings: s.syncConfigSettings,
			syncConfigAppearance: s.syncConfigAppearance,
			syncConfigPlugins: s.syncConfigPlugins,
			ignorePatterns: s.ignorePatterns,
		};
		let settingsMutated = false;

		try {
			if (g.header.kind === 'keyfile') {
				dek = await unlockVaultKeyfileV2(g.header.keyfile, secretInput);
				keyfileKid = g.header.keyfile.kid;
				authKey = await derivePairCheckKey(dek, g.header.keyfile.vaultId);
			} else {
				authKey = await openPinCheckKey(g.header.pinHeader, secretInput.trim());
			}

			bundleKey = await hkdfSha512(
				concat(this.parsed.linkKey, authKey),
				g.nonceB,
				`ambraia-pair-v2:${this.parsed.ticketId}`,
				32,
			);
			const pt = xchacha20poly1305(
				bundleKey,
				g.bundleNonce,
				te.encode(`${this.parsed.ticketId}|${g.devIdB}`),
			).decrypt(g.bundleCt);
			const bundle = JSON.parse(td.decode(pt)) as BootstrapBundle;
			if (bundle.v !== 2 || bundle.ticketId !== this.parsed.ticketId) throw new WrongKeyError('invalid-bundle');

			// Apply sync settings and every target with rollback snapshot (#61)
			settingsMutated = true;
			s.pollSeconds = bundle.syncSettings.pollSeconds;
			s.conflictMode = bundle.syncSettings.conflictMode;
			s.syncConfigSettings = bundle.syncSettings.syncConfigSettings;
			s.syncConfigAppearance = bundle.syncSettings.syncConfigAppearance;
			s.syncConfigPlugins = bundle.syncSettings.syncConfigPlugins;
			s.ignorePatterns = bundle.syncSettings.ignorePatterns;

			const addedIds: string[] = [];
			for (const targetEntry of bundle.targets) {
				let mgr = this.hub.get(targetEntry.id) ?? this.hub.findUnlinked(targetEntry.provider, targetEntry.folder);
				if (!mgr) {
					mgr = await this.hub.add(
						{
							id: targetEntry.id,
							provider: targetEntry.provider,
							folder: targetEntry.folder,
							protected: targetEntry.protected,
							protectedLocked: targetEntry.protectedLocked,
							vaultId: targetEntry.vaultId,
							sharedKey: targetEntry.sharedKey,
							enabled: true,
						},
						targetEntry.credentials,
					);
					addedIds.push(mgr.id);
				}
				const kfVaultId = g.header.kind === 'keyfile' ? g.header.keyfile.vaultId : undefined;
				const targetDek = targetEntry.protected && (!kfVaultId || targetEntry.vaultId === kfVaultId) ? dek : null;
				await mgr.applyBootstrapTarget(targetEntry, targetDek, keyfileKid);
			}

			this.wipe();
			return { targetsCount: bundle.targets.length, fromDeviceName: bundle.fromDevice.name };
		} catch (e) {
			if (settingsMutated) {
				Object.assign(s, prevSettings);
				const hubWithPlugin = this.hub as unknown as { plugin?: { saveSettings?: () => Promise<void> } };
				await hubWithPlugin.plugin?.saveSettings?.().catch(() => undefined);
			}
			// Only count WrongKeyError against rate limit, not transient network errors (#61)
			if (e instanceof WrongKeyError) {
				g.attempts += 1;
				if (g.attempts >= REDEEM_MAX_ATTEMPTS) {
					this.exhausted = true;
					this.wipe();
				}
				throw e;
			}
			throw e;
		} finally {
			zeroize(dek, authKey, bundleKey);
		}
	}

	wipe() {
		if (this.cachedGrant) {
			zeroize(this.cachedGrant.nonceB, this.cachedGrant.bundleNonce, this.cachedGrant.bundleCt);
			this.cachedGrant = null;
		}
		zeroize(this.parsed.linkKey);
	}
}
