import { chacha20poly1305, xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { IntegrityError } from './engine';
import { deriveArgon2id } from './kdfWorker';

// ------------------------------------------------------------------ constants & types

export const KEYFILE_V2 = '.ambraia-vault.json';
/** Legacy v1 keyfile name (detected for one-way upgrade/read-only migration). */
export const KEYFILE_V1 = '.ambraia-crypt.json';
export const KEYFILE = KEYFILE_V1;

const MAGIC_V2 = [0x41, 0x42, 0x58, 0x32]; // "ABX2"
const MAGIC_V1 = [0x4f, 0x42, 0x58, 0x31]; // "OBX1"
const SUITE_V2 = 0x01; // XChaCha20-Poly1305 + HKDF-SHA-512 + KeyCommit
const FLAG_PADDED = 0x02;
const ABX2_HEADER_LEN = 110; // 4 + 1 + 1 + 16 + 32 + 24 + 32

export interface Argon2Kdf {
	type: 'argon2id';
	m: number;
	t: number;
	p: number;
}

export const DEFAULT_KDF_V2: Argon2Kdf = { type: 'argon2id', m: 65536, t: 3, p: 1 };

export interface KeyfileV2 {
	format: 'ambraia-vault';
	v: 2;
	vaultId: string;
	suite: 1;
	lockedProtected: true;
	kdf: Argon2Kdf;
	salt: string;
	kid: string;
	wrapNonce: string;
	wrapCt: string;
	commit: string;
}

export interface BlobMetaV2 {
	nodeId: string;
	path: string;
	mtime: number;
	sha256: string;
	parentBlob: string | null;
}

/** Legacy v1 types kept strictly for read-only migration of 1.1.0 vaults. */
export type LegacyAlg = 'aes-gcm' | 'xchacha20' | 'chacha20' | 'aes-ctr-hmac';
export type LegacyKdf = Argon2Kdf | { type: 'pbkdf2'; i: number };
export interface KeyfileV1 {
	format: 'ambraia-crypt';
	v: 1;
	alg: LegacyAlg;
	names: boolean;
	kdf: LegacyKdf;
	salt: string;
	kid: string;
	wrap: string;
	check: string;
}
export type Alg = LegacyAlg;
export const ALGS: LegacyAlg[] = ['aes-gcm', 'xchacha20', 'chacha20', 'aes-ctr-hmac'];
export type KdfType = 'argon2id' | 'pbkdf2';

export class WrongKeyError extends Error {}

// ------------------------------------------------------------------ low-level helpers

const subtle = () => window.crypto.subtle;
const rnd = (n: number) => window.crypto.getRandomValues(new Uint8Array(n));
const te = new TextEncoder();
const td = new TextDecoder();
const tdStrict = new TextDecoder('utf-8', { fatal: true });
const u8 = (b: ArrayBuffer | Uint8Array) => (b instanceof Uint8Array ? b : new Uint8Array(b));
const own = (b: Uint8Array) => new Uint8Array(b);

export const b64 = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
	return btoa(s);
};

export const unb64 = (s: string): Uint8Array => {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
};

export const b64u = (b: Uint8Array): string => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s: string): Uint8Array => {
	const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
	return unb64(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
};

export const bytesToHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export const hexToBytes = (hex: string): Uint8Array => {
	if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new IntegrityError('Invalid hex string');
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
};

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function base32(b: Uint8Array): string {
	let out = '';
	let bits = 0;
	let val = 0;
	for (const x of b) {
		val = (val << 8) | x;
		bits += 8;
		while (bits >= 5) {
			out += B32[(val >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += B32[(val << (5 - bits)) & 31];
	return out;
}

export function unbase32(s: string): Uint8Array | null {
	const out: number[] = [];
	let bits = 0;
	let val = 0;
	for (const c of s) {
		const i = B32.indexOf(c);
		if (i < 0) return null;
		val = ((val << 5) | i) & 0xffff;
		bits += 5;
		if (bits >= 8) {
			out.push((val >>> (bits - 8)) & 255);
			bits -= 8;
		}
	}
	return new Uint8Array(out);
}

export const concat = (...parts: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
};

export function zeroize(...bufs: (Uint8Array | null | undefined)[]): void {
	for (const b of bufs) if (b) b.fill(0);
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
	return d === 0;
}

export async function hkdfSha512(ikm: Uint8Array, salt: Uint8Array, info: string | Uint8Array, bytes: number): Promise<Uint8Array> {
	const k = await subtle().importKey('raw', own(ikm), 'HKDF', false, ['deriveBits']);
	const infoBytes = typeof info === 'string' ? te.encode(info) : own(info);
	return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: own(salt), info: infoBytes }, k, bytes * 8));
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const k = await subtle().importKey('raw', own(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return new Uint8Array(await subtle().sign('HMAC', k, own(data)));
}

export async function hmacSha512(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
	const k = await subtle().importKey('raw', own(key), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
	return new Uint8Array(await subtle().sign('HMAC', k, own(data)));
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
	const bytes = typeof data === 'string' ? te.encode(data) : own(u8(data));
	const h = new Uint8Array(await subtle().digest('SHA-256', bytes));
	return bytesToHex(h);
}

async function hkdfSha256Legacy(key: Uint8Array, salt: Uint8Array, info: string, bytes: number): Promise<Uint8Array> {
	const k = await subtle().importKey('raw', own(key), 'HKDF', false, ['deriveBits']);
	return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: own(salt), info: te.encode(info) }, k, bytes * 8));
}

const aesKey = (k: Uint8Array, name: 'AES-GCM' | 'AES-CTR') => subtle().importKey('raw', own(k), { name }, false, ['encrypt', 'decrypt']);

/** Canonical JSON (sorted keys) so signer and verifier hash identical bytes. */
export function canonical(v: unknown): string {
	if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
	if (v && typeof v === 'object') {
		return `{${Object.keys(v as Record<string, unknown>)
			.filter((k) => (v as Record<string, unknown>)[k] !== undefined)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
			.join(',')}}`;
	}
	return JSON.stringify(v);
}

// ------------------------------------------------------------------ Padme padding

/**
 * Padme size hiding: rounds payloads < 64 KiB up to 4 KiB buckets (min 4096 bytes),
 * and applies the standard Padme algorithm above 64 KiB (<= 12% overhead).
 */
export function padmeSize(len: number): number {
	const n = Math.max(0, Math.floor(len));
	if (n < 65536) return Math.max(4096, Math.ceil(Math.max(1, n) / 4096) * 4096);
	const e = Math.floor(Math.log2(n));
	const s = Math.floor(Math.log2(e)) + 1;
	const lastBits = e - s;
	const step = 2 ** lastBits;
	return Math.ceil(n / step) * step;
}

// ------------------------------------------------------------------ Keyfile v2 (.ambraia-vault.json)

function validArgon2Kdf(k: unknown): k is Argon2Kdf {
	const x = k as Argon2Kdf;
	return !!x && x.type === 'argon2id' && Number.isInteger(x.m) && x.m >= 8192 && x.m <= 1048576 && Number.isInteger(x.t) && x.t >= 1 && x.t <= 10 && Number.isInteger(x.p) && x.p >= 1 && x.p <= 4;
}

function keyfileV2Aad(k: Pick<KeyfileV2, 'format' | 'v' | 'vaultId' | 'suite' | 'lockedProtected' | 'kdf' | 'salt' | 'kid'>): Uint8Array {
	return te.encode(
		canonical({
			format: k.format,
			v: k.v,
			vaultId: k.vaultId,
			suite: k.suite,
			lockedProtected: k.lockedProtected,
			kdf: k.kdf,
			salt: k.salt,
			kid: k.kid,
		}),
	);
}

async function wrapDekV2(
	meta: Omit<KeyfileV2, 'wrapNonce' | 'wrapCt' | 'commit'>,
	dek: Uint8Array,
	password: string,
): Promise<KeyfileV2> {
	const pwBytes = te.encode(password.normalize('NFC'));
	const saltBytes = unb64(meta.salt);
	const wrapNonce = rnd(24);
	const aad = keyfileV2Aad(meta);
	let kek: Uint8Array | null = null;
	let okm: Uint8Array | null = null;
	let wrapKey: Uint8Array | null = null;
	let wrapCommitKey: Uint8Array | null = null;
	try {
		kek = await deriveArgon2id(pwBytes, saltBytes, { ...meta.kdf, dkLen: 32 });
		okm = await hkdfSha512(kek, saltBytes, `ambraia:v2:keyfile-wrap:${meta.vaultId}`, 64);
		wrapKey = okm.subarray(0, 32);
		wrapCommitKey = okm.subarray(32, 64);
		const wrapCt = xchacha20poly1305(wrapKey, wrapNonce, aad).encrypt(dek);
		const commit = await hmacSha256(wrapCommitKey, concat(aad, wrapNonce, wrapCt));
		return {
			...meta,
			wrapNonce: b64(wrapNonce),
			wrapCt: b64(wrapCt),
			commit: b64(commit),
		};
	} finally {
		zeroize(pwBytes, kek, okm, wrapKey, wrapCommitKey);
	}
}

export async function createVaultKeyfileV2(
	password: string,
	opts: { vaultId?: string; dek?: Uint8Array; kdf?: Argon2Kdf; kid?: string } = {},
): Promise<{ keyfile: KeyfileV2; dek: Uint8Array }> {
	if (typeof password !== 'string' || password.length === 0) throw new IntegrityError('Empty password');
	const vaultId = opts.vaultId ?? randomHex(16);
	if (!/^[a-f0-9]{32}$/.test(vaultId)) throw new IntegrityError('Invalid vaultId');
	const dek = opts.dek ? new Uint8Array(opts.dek) : rnd(32);
	if (dek.length !== 32) throw new IntegrityError('DEK must be 32 bytes');
	const kdf = opts.kdf ?? DEFAULT_KDF_V2;
	if (!validArgon2Kdf(kdf)) throw new IntegrityError('Invalid Argon2id parameters');
	const meta: Omit<KeyfileV2, 'wrapNonce' | 'wrapCt' | 'commit'> = {
		format: 'ambraia-vault',
		v: 2,
		vaultId,
		suite: 1,
		lockedProtected: true,
		kdf,
		salt: b64(rnd(32)),
		kid: opts.kid ?? b64(rnd(12)),
	};
	return { keyfile: await wrapDekV2(meta, dek, password), dek };
}

export async function rewrapVaultKeyfileV2(k: KeyfileV2, dek: Uint8Array, newPassword: string): Promise<KeyfileV2> {
	return wrapDekV2(
		{
			format: 'ambraia-vault',
			v: 2,
			vaultId: k.vaultId,
			suite: 1,
			lockedProtected: true,
			kdf: k.kdf,
			salt: b64(rnd(32)),
			kid: k.kid,
		},
		dek,
		newPassword,
	);
}

export function parseKeyfileV2(data: ArrayBuffer | string): KeyfileV2 {
	let parsed: unknown;
	try {
		parsed = JSON.parse(typeof data === 'string' ? data : td.decode(data));
	} catch {
		throw new IntegrityError('Damaged vault keyfile JSON');
	}
	const k = parsed as KeyfileV2;
	if (
		!k ||
		k.format !== 'ambraia-vault' ||
		k.v !== 2 ||
		k.suite !== 1 ||
		k.lockedProtected !== true ||
		typeof k.vaultId !== 'string' ||
		!/^[a-f0-9]{32}$/.test(k.vaultId) ||
		!validArgon2Kdf(k.kdf) ||
		typeof k.salt !== 'string' ||
		typeof k.kid !== 'string' ||
		typeof k.wrapNonce !== 'string' ||
		typeof k.wrapCt !== 'string' ||
		typeof k.commit !== 'string'
	) {
		throw new IntegrityError('Unsupported or tampered v2 vault keyfile');
	}
	return k;
}

export async function unlockVaultKeyfileV2(k: KeyfileV2, password: string): Promise<Uint8Array> {
	if (k.format !== 'ambraia-vault' || k.v !== 2 || k.suite !== 1 || k.lockedProtected !== true || !validArgon2Kdf(k.kdf)) {
		throw new IntegrityError('Invalid v2 keyfile');
	}
	const pwBytes = te.encode(password.normalize('NFC'));
	let saltBytes: Uint8Array;
	let wrapNonce: Uint8Array;
	let wrapCt: Uint8Array;
	let commit: Uint8Array;
	try {
		saltBytes = unb64(k.salt);
		wrapNonce = unb64(k.wrapNonce);
		wrapCt = unb64(k.wrapCt);
		commit = unb64(k.commit);
	} catch {
		zeroize(pwBytes);
		throw new IntegrityError('Corrupt base64 in vault keyfile');
	}
	const aad = keyfileV2Aad(k);
	let kek: Uint8Array | null = null;
	let okm: Uint8Array | null = null;
	let wrapKey: Uint8Array | null = null;
	let wrapCommitKey: Uint8Array | null = null;
	try {
		kek = await deriveArgon2id(pwBytes, saltBytes, { ...k.kdf, dkLen: 32 });
		okm = await hkdfSha512(kek, saltBytes, `ambraia:v2:keyfile-wrap:${k.vaultId}`, 64);
		wrapKey = okm.subarray(0, 32);
		wrapCommitKey = okm.subarray(32, 64);
		const expectedCommit = await hmacSha256(wrapCommitKey, concat(aad, wrapNonce, wrapCt));
		if (!constantTimeEqual(commit, expectedCommit)) throw new WrongKeyError('wrong-key');
		let dek: Uint8Array;
		try {
			dek = xchacha20poly1305(wrapKey, wrapNonce, aad).decrypt(wrapCt);
		} catch {
			throw new WrongKeyError('wrong-key');
		}
		if (dek.length !== 32) throw new WrongKeyError('wrong-key');
		return new Uint8Array(dek);
	} finally {
		zeroize(pwBytes, kek, okm, wrapKey, wrapCommitKey);
	}
}

// ------------------------------------------------------------------ Sub-key hierarchy (HKDF-SHA-512)

export async function deriveBlobKeys(
	dek: Uint8Array,
	blobSalt: Uint8Array,
	vaultId: string,
	objectId: string,
): Promise<{ fileEncKey: Uint8Array; fileCommitKey: Uint8Array }> {
	const okm = await hkdfSha512(dek, blobSalt, `ambraia:v2:blob:${vaultId}:${objectId}`, 64);
	return {
		fileEncKey: new Uint8Array(okm.subarray(0, 32)),
		fileCommitKey: new Uint8Array(okm.subarray(32, 64)),
	};
}

export async function deriveIndexKey(dek: Uint8Array, idxSalt: Uint8Array, vaultId: string, deltaId: string): Promise<Uint8Array> {
	return hkdfSha512(dek, idxSalt, `ambraia:v2:index:${vaultId}:${deltaId}`, 32);
}

export async function deriveCircleKey(dek: Uint8Array, vaultId: string): Promise<Uint8Array> {
	return hkdfSha512(dek, new Uint8Array(0), `ambraia:v2:circle:${vaultId}`, 32);
}

export async function derivePairCheckKey(dek: Uint8Array, vaultId: string): Promise<Uint8Array> {
	return hkdfSha512(dek, new Uint8Array(0), `ambraia:v2:pair-auth:${vaultId}`, 32);
}

export async function deriveBucketNames(dek: Uint8Array, vaultId: string, count = 16): Promise<string[]> {
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const h = await hmacSha256(dek, te.encode(`ambraia:v2:bucket:${vaultId}:${i}`));
		out.push(`d_${bytesToHex(h).slice(0, 12)}`);
	}
	return out;
}

export async function deriveMetaDirName(dek: Uint8Array, vaultId: string): Promise<string> {
	const h = await hmacSha256(dek, te.encode(`ambraia:v2:meta-dir:${vaultId}`));
	return `m_${bytesToHex(h).slice(0, 12)}`;
}

export async function deriveDeviceTag(dek: Uint8Array, vaultId: string, devId: string): Promise<string> {
	const h = await hmacSha256(dek, te.encode(`ambraia:v2:devtag:${vaultId}:${devId}`));
	return bytesToHex(h).slice(0, 16);
}

// ------------------------------------------------------------------ ABX2 Binary Blob Format

function writeU32BE(buf: Uint8Array, offset: number, val: number) {
	buf[offset] = (val >>> 24) & 0xff;
	buf[offset + 1] = (val >>> 16) & 0xff;
	buf[offset + 2] = (val >>> 8) & 0xff;
	buf[offset + 3] = val & 0xff;
}

function readU32BE(buf: Uint8Array, offset: number): number {
	return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

export async function encryptBlobV2(
	dek: Uint8Array,
	vaultId: string,
	meta: BlobMetaV2,
	content: ArrayBuffer | Uint8Array,
	objectIdHex = randomHex(16),
): Promise<{ objectId: string; data: ArrayBuffer }> {
	if (!/^[a-f0-9]{32}$/.test(objectIdHex)) throw new IntegrityError('Invalid objectId');
	const objectIdBytes = hexToBytes(objectIdHex);
	const blobSalt = rnd(32);
	const nonce = rnd(24);
	const metaBytes = te.encode(JSON.stringify(meta));
	const contentBytes = u8(content);
	const rawLen = 4 + metaBytes.length + 4 + contentBytes.length;
	const paddedLen = padmeSize(rawLen);
	const plain = new Uint8Array(paddedLen);
	writeU32BE(plain, 0, metaBytes.length);
	plain.set(metaBytes, 4);
	writeU32BE(plain, 4 + metaBytes.length, contentBytes.length);
	plain.set(contentBytes, 8 + metaBytes.length);

	const headerPrefix = new Uint8Array(78);
	headerPrefix.set(MAGIC_V2, 0);
	headerPrefix[4] = SUITE_V2;
	headerPrefix[5] = FLAG_PADDED;
	headerPrefix.set(objectIdBytes, 6);
	headerPrefix.set(blobSalt, 22);
	headerPrefix.set(nonce, 54);

	let fileEncKey: Uint8Array | null = null;
	let fileCommitKey: Uint8Array | null = null;
	try {
		const keys = await deriveBlobKeys(dek, blobSalt, vaultId, objectIdHex);
		fileEncKey = keys.fileEncKey;
		fileCommitKey = keys.fileCommitKey;
		const keyCommit = await hmacSha256(fileCommitKey, headerPrefix);
		const header = concat(headerPrefix, keyCommit);
		const aad = concat(header, te.encode(vaultId));
		const ct = xchacha20poly1305(fileEncKey, nonce, aad).encrypt(plain);
		return { objectId: objectIdHex, data: concat(header, ct).buffer as ArrayBuffer };
	} finally {
		zeroize(plain, fileEncKey, fileCommitKey);
	}
}

export async function decryptBlobV2(
	dek: Uint8Array,
	vaultId: string,
	data: ArrayBuffer | Uint8Array,
	expectedObjectId?: string,
): Promise<{ objectId: string; meta: BlobMetaV2; content: ArrayBuffer }> {
	const d = u8(data);
	if (d.length < ABX2_HEADER_LEN + 16) throw new IntegrityError('Truncated ABX2 blob');
	if (MAGIC_V2.some((m, i) => d[i] !== m)) throw new IntegrityError('Not an ABX2 blob');
	if (d[4] !== SUITE_V2) throw new IntegrityError(`Unsupported ABX2 suite ${d[4]}`);
	if ((d[5] & ~FLAG_PADDED) !== 0) throw new IntegrityError(`Unsupported ABX2 flags ${d[5]}`);

	const objectIdBytes = d.subarray(6, 22);
	const objectIdHex = bytesToHex(objectIdBytes);
	if (expectedObjectId && objectIdHex !== expectedObjectId.toLowerCase()) {
		throw new IntegrityError('ABX2 objectId mismatch');
	}
	const blobSalt = d.subarray(22, 54);
	const nonce = d.subarray(54, 78);
	const commit = d.subarray(78, 110);
	const header = d.subarray(0, ABX2_HEADER_LEN);
	const body = d.subarray(ABX2_HEADER_LEN);

	let fileEncKey: Uint8Array | null = null;
	let fileCommitKey: Uint8Array | null = null;
	let plain: Uint8Array | null = null;
	try {
		const keys = await deriveBlobKeys(dek, blobSalt, vaultId, objectIdHex);
		fileEncKey = keys.fileEncKey;
		fileCommitKey = keys.fileCommitKey;
		const expectedCommit = await hmacSha256(fileCommitKey, d.subarray(0, 78));
		if (!constantTimeEqual(commit, expectedCommit)) {
			throw new IntegrityError('ABX2 key commitment mismatch');
		}
		const aad = concat(header, te.encode(vaultId));
		plain = xchacha20poly1305(fileEncKey, nonce, aad).decrypt(body);
		if (plain.length < 8) throw new IntegrityError('Corrupt ABX2 plaintext');
		const metaLen = readU32BE(plain, 0);
		if (8 + metaLen > plain.length) throw new IntegrityError('Invalid ABX2 meta length');
		const meta = JSON.parse(tdStrict.decode(plain.subarray(4, 4 + metaLen))) as BlobMetaV2;
		const contentLen = readU32BE(plain, 4 + metaLen);
		if (8 + metaLen + contentLen > plain.length) throw new IntegrityError('Invalid ABX2 content length');
		const content = own(plain.subarray(8 + metaLen, 8 + metaLen + contentLen)).buffer;
		return { objectId: objectIdHex, meta, content };
	} catch (e) {
		if (e instanceof IntegrityError) throw e;
		throw new IntegrityError('ABX2 blob failed integrity check');
	} finally {
		zeroize(fileEncKey, fileCommitKey, plain);
	}
}

/**
 * Encrypts small index / snapshot / delta / heartbeat records under `indexEncKey` (XChaCha20-Poly1305).
 * Format: "ABX2" (4) | 0x02 (index kind) | idxSalt (32) | nonce (24) | ct+tag
 */
export async function encryptIndexRecordV2(
	dek: Uint8Array,
	vaultId: string,
	recordId: string,
	payload: unknown,
): Promise<ArrayBuffer> {
	const idxSalt = rnd(32);
	const nonce = rnd(24);
	const header = new Uint8Array(61);
	header.set(MAGIC_V2, 0);
	header[4] = 0x02;
	header.set(idxSalt, 5);
	header.set(nonce, 37);
	const pt = te.encode(JSON.stringify(payload));
	const padded = new Uint8Array(padmeSize(4 + pt.length));
	writeU32BE(padded, 0, pt.length);
	padded.set(pt, 4);
	let key: Uint8Array | null = null;
	try {
		key = await deriveIndexKey(dek, idxSalt, vaultId, recordId);
		const aad = concat(header, te.encode(`${vaultId}:${recordId}`));
		const ct = xchacha20poly1305(key, nonce, aad).encrypt(padded);
		return own(concat(header, ct)).buffer;
	} finally {
		zeroize(key, padded);
	}
}

export async function decryptIndexRecordV2<T>(
	dek: Uint8Array,
	vaultId: string,
	recordId: string,
	data: ArrayBuffer | Uint8Array,
): Promise<T> {
	const d = u8(data);
	if (d.length < 61 + 16) throw new IntegrityError('Truncated ABX2 index record');
	if (MAGIC_V2.some((m, i) => d[i] !== m) || d[4] !== 0x02) throw new IntegrityError('Not an ABX2 index record');
	const idxSalt = d.subarray(5, 37);
	const nonce = d.subarray(37, 61);
	const header = d.subarray(0, 61);
	const body = d.subarray(61);
	let key: Uint8Array | null = null;
	let plain: Uint8Array | null = null;
	try {
		key = await deriveIndexKey(dek, idxSalt, vaultId, recordId);
		const aad = concat(header, te.encode(`${vaultId}:${recordId}`));
		plain = xchacha20poly1305(key, nonce, aad).decrypt(body);
		if (plain.length < 4) throw new IntegrityError('Corrupt ABX2 index plaintext');
		const len = readU32BE(plain, 0);
		if (4 + len > plain.length) throw new IntegrityError('Invalid ABX2 index length');
		return JSON.parse(tdStrict.decode(plain.subarray(4, 4 + len))) as T;
	} catch (e) {
		if (e instanceof IntegrityError) throw e;
		throw new IntegrityError('ABX2 index record failed integrity check');
	} finally {
		zeroize(key, plain);
	}
}

// ------------------------------------------------------------------ Passwords, sealed records, HMAC-SHA-512

/** 125-bit random master key, easy to copy: XXXXX-XXXXX-XXXXX-XXXXX-XXXXX */
export function generateMasterKey(): string {
	const s = base32(rnd(16)).toUpperCase().slice(0, 25);
	return s.match(/.{5}/g)!.join('-');
}

/** Rough strength estimate: 0 (weak) … 4 (excellent). */
export function strength(pw: string): number {
	if (!pw) return 0;
	let pool = 0;
	if (/[a-z]/.test(pw)) pool += 26;
	if (/[A-Z]/.test(pw)) pool += 26;
	if (/[0-9]/.test(pw)) pool += 10;
	if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
	const unique = new Set(pw).size;
	const bits = Math.log2(Math.max(pool, 2)) * Math.min(pw.length, unique * 2);
	if (pw.length < 10 || bits < 45) return pw.length < 6 ? 0 : 1;
	if (bits < 65) return 2;
	if (bits < 90) return 3;
	return 4;
}
export const MIN_STRENGTH = 2;

export interface SealedRecord {
	v: 1 | 2;
	salt?: string;
	iv: string;
	ct: string;
}

/** Encrypts a small record with a 256-bit key using XChaCha20-Poly1305 (v2). */
export async function sealWithKey(key: Uint8Array, data: unknown, aad: string): Promise<SealedRecord> {
	const nonce = rnd(24);
	const ct = xchacha20poly1305(key, nonce, te.encode(aad)).encrypt(te.encode(JSON.stringify(data)));
	return { v: 2, iv: b64(nonce), ct: b64(ct) };
}

/** Decrypts a sealed record (supports v2 XChaCha20-Poly1305 and legacy v1 AES-GCM for existing local share stores). */
export async function openWithKey<T>(key: Uint8Array, r: SealedRecord, aad: string): Promise<T | null> {
	if (!r || typeof r.iv !== 'string' || typeof r.ct !== 'string') return null;
	try {
		if (r.v === 2) {
			const pt = xchacha20poly1305(key, unb64(r.iv), te.encode(aad)).decrypt(unb64(r.ct));
			return JSON.parse(tdStrict.decode(pt)) as T;
		}
		if (r.v === 1) {
			const pt = await subtle().decrypt({ name: 'AES-GCM', iv: own(unb64(r.iv)), additionalData: te.encode(aad) }, await aesKey(key, 'AES-GCM'), own(unb64(r.ct)));
			return JSON.parse(tdStrict.decode(pt)) as T;
		}
		return null;
	} catch {
		return null;
	}
}

/** Independent sub-key derived via HKDF-SHA-512. */
export async function subKey(dek: Uint8Array, label: string): Promise<Uint8Array> {
	return hkdfSha512(dek, new Uint8Array(0), label, 32);
}

export const randomKey = () => rnd(32);
export const randomHex = (bytes: number) => bytesToHex(rnd(bytes));

/** Short, stable identifier of a string (SHA-256, hex). */
export async function shortHash(s: string, chars = 16): Promise<string> {
	return (await sha256Hex(s)).slice(0, chars);
}

/** Short hex tag of `data` under `key` (opaque file names of the device list). */
export async function keyedTag(key: Uint8Array, data: string, chars = 20): Promise<string> {
	return bytesToHex(await hmacSha256(key, te.encode(data))).slice(0, chars);
}

/** Post-quantum-safe symmetric authentication (HMAC-SHA-512 over canonical JSON). */
export async function signHmac512(key: Uint8Array, data: unknown): Promise<string> {
	const mac = await hmacSha512(key, te.encode(canonical(data)));
	return b64(mac);
}

export async function verifyHmac512(key: Uint8Array, data: unknown, sig: string): Promise<boolean> {
	try {
		const expected = await hmacSha512(key, te.encode(canonical(data)));
		const actual = unb64(sig);
		return constantTimeEqual(expected, actual);
	} catch {
		return false;
	}
}

// ------------------------------------------------------------------ Legacy v1 Read-Only Adapter (for upgrading 1.1.0 vaults)

const LEGACY_ALG_ID: Record<LegacyAlg, number> = { 'aes-gcm': 1, xchacha20: 2, 'aes-ctr-hmac': 3, chacha20: 4 };
const LEGACY_NONCE: Record<LegacyAlg, number> = { 'aes-gcm': 12, xchacha20: 24, 'aes-ctr-hmac': 16, chacha20: 12 };

function validLegacyKdf(k: LegacyKdf): boolean {
	if (k?.type === 'argon2id') return k.m >= 8192 && k.m <= 1048576 && k.t >= 1 && k.t <= 10 && k.p >= 1 && k.p <= 4;
	if (k?.type === 'pbkdf2') return k.i >= 100000 && k.i <= 10000000;
	return false;
}

export function parseKeyfileLegacy(data: ArrayBuffer | string): KeyfileV1 {
	let k: KeyfileV1;
	try {
		k = JSON.parse(typeof data === 'string' ? data : td.decode(data)) as KeyfileV1;
	} catch {
		throw new IntegrityError('Damaged legacy keyfile JSON');
	}
	if (k?.format !== 'ambraia-crypt' || k.v !== 1 || !ALGS.includes(k.alg) || !validLegacyKdf(k.kdf) || typeof k.wrap !== 'string' || typeof k.salt !== 'string') {
		throw new IntegrityError('Unsupported or damaged v1 keyfile');
	}
	return k;
}

export async function unlockKeyfileLegacy(k: KeyfileV1, password: string): Promise<Uint8Array> {
	const pw = te.encode(password.normalize('NFC'));
	let kek: Uint8Array | null = null;
	try {
		let salt: Uint8Array;
		let w: Uint8Array;
		try {
			salt = unb64(k.salt);
			w = unb64(k.wrap);
		} catch {
			throw new IntegrityError('Corrupt legacy keyfile encoding');
		}
		if (w.length < 28) throw new IntegrityError('Truncated legacy keyfile wrap');
		if (k.kdf.type === 'argon2id') {
			kek = await deriveArgon2id(pw, salt, { ...k.kdf, dkLen: 32 });
		} else {
			const bk = await subtle().importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
			kek = new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: own(salt), iterations: k.kdf.i }, bk, 256));
		}
		const aad = te.encode(
			JSON.stringify([k.format, k.v, k.alg, k.names, k.kdf.type === 'argon2id' ? [k.kdf.m, k.kdf.t, k.kdf.p] : [k.kdf.i], k.salt, k.kid]),
		);
		try {
			const dek = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: w.slice(0, 12), additionalData: aad }, await aesKey(kek, 'AES-GCM'), w.slice(12)));
			if (dek.length !== 32) throw new Error('len');
			return dek;
		} catch {
			throw new WrongKeyError('wrong-key');
		}
	} finally {
		zeroize(pw, kek);
	}
}

export async function decryptLegacyV1(dek: Uint8Array, data: ArrayBuffer): Promise<ArrayBuffer> {
	const d = u8(data);
	if (d.length < 5 || MAGIC_V1.some((m, i) => d[i] !== m)) throw new IntegrityError('Not an OBX1 file');
	const alg = (Object.keys(LEGACY_ALG_ID) as LegacyAlg[]).find((a) => LEGACY_ALG_ID[a] === d[4]);
	if (!alg) throw new IntegrityError('Unknown legacy algorithm');
	const hl = 5 + 16 + LEGACY_NONCE[alg];
	if (d.length < hl + 16) throw new IntegrityError('Truncated legacy file');
	const header = d.subarray(0, hl);
	const salt = d.subarray(5, 21);
	const nonce = d.subarray(21, hl);
	const body = d.subarray(hl);
	const keys = await hkdfSha256Legacy(dek, salt, 'ambraia file ' + alg, alg === 'aes-ctr-hmac' ? 64 : 32);
	try {
		if (alg === 'aes-gcm') return await subtle().decrypt({ name: 'AES-GCM', iv: own(nonce), additionalData: own(header) }, await aesKey(keys, 'AES-GCM'), own(body));
		if (alg === 'xchacha20') return own(xchacha20poly1305(keys, nonce, header).decrypt(body)).buffer;
		if (alg === 'chacha20') return own(chacha20poly1305(keys, nonce, header).decrypt(body)).buffer;
		const ct = body.subarray(0, body.length - 32);
		const macKey = await subtle().importKey('raw', own(keys.subarray(32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
		const ok = await subtle().verify('HMAC', macKey, own(body.subarray(body.length - 32)), own(concat(header, ct)));
		if (!ok) throw new Error('mac');
		return await subtle().decrypt({ name: 'AES-CTR', counter: own(nonce), length: 64 }, await aesKey(keys.subarray(0, 32), 'AES-CTR'), own(ct));
	} catch (e) {
		if (e instanceof IntegrityError) throw e;
		throw new IntegrityError('Legacy file failed integrity check');
	} finally {
		zeroize(keys);
	}
}

export async function decNameLegacyV1(dek: Uint8Array, enc: string): Promise<string | null> {
	const raw = enc.length >= 27 ? unbase32(enc) : null;
	if (!raw || raw.length < 17) return null;
	const e = await hkdfSha256Legacy(dek, new Uint8Array(0), 'ambraia names enc', 32);
	const m = await hkdfSha256Legacy(dek, new Uint8Array(0), 'ambraia names mac', 32);
	try {
		const ek = await aesKey(e, 'AES-CTR');
		const mk = await subtle().importKey('raw', own(m), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
		const iv = raw.subarray(0, 16);
		const pt = new Uint8Array(await subtle().decrypt({ name: 'AES-CTR', counter: own(iv), length: 64 }, ek, own(raw.subarray(16))));
		const mac = new Uint8Array(await subtle().sign('HMAC', mk, pt)).subarray(0, 16);
		if (!constantTimeEqual(mac, iv)) return null;
		return tdStrict.decode(pt);
	} catch {
		return null;
	} finally {
		zeroize(e, m);
	}
}
