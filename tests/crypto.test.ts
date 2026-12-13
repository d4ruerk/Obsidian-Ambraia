import fs from 'fs';
import { describe, it, expect } from 'vitest';
import {
	createVaultKeyfileV2,
	decryptBlobV2,
	decryptIndexRecordV2,
	deriveBucketNames,
	deriveMetaDirName,
	encryptBlobV2,
	encryptIndexRecordV2,
	generateMasterKey,
	KEYFILE_V2,
	openWithKey,
	padmeSize,
	parseKeyfileV2,
	randomHex,
	rewrapVaultKeyfileV2,
	sealWithKey,
	sha256Hex,
	signHmac512,
	strength,
	unlockVaultKeyfileV2,
	verifyHmac512,
	WrongKeyError,
} from '../src/sync/crypto';
import { EncryptionStateError, PlainGuardRemote, readKeyfileV2, VfsRemoteStorage, writeKeyfileV2 } from '../src/sync/secureRemote';
import { IntegrityError } from '../src/sync/engine';
import { FakeDrive } from './app-fake';

const te = new TextEncoder();
const dek = () => crypto.getRandomValues(new Uint8Array(32));
const FAST_KDF = { type: 'argon2id' as const, m: 8192, t: 1, p: 1 };

describe('Crypto v2: ABX2 blobs, Padmé padding, key commitment & AAD', () => {
	it('round-trips ABX2 blobs across sizes with random nonces and Padmé size hiding', async () => {
		const k = dek();
		const vaultId = randomHex(16);
		for (const size of [0, 1, 15, 16, 17, 1000, 70_000]) {
			const data = crypto.getRandomValues(new Uint8Array(Math.min(size, 65536)));
			const big = new Uint8Array(size);
			for (let i = 0; i < size; i += 65536) big.set(data.subarray(0, Math.min(65536, size - i)), i);
			const meta = {
				nodeId: 'node-1',
				path: 'Cartella/Nota Segreta.md',
				mtime: 1765378000000,
				sha256: await sha256Hex(big),
				parentBlob: null,
			};
			const e1 = await encryptBlobV2(k, vaultId, meta, big.buffer);
			const e2 = await encryptBlobV2(k, vaultId, meta, big.buffer);
			expect(e1.objectId).not.toBe(e2.objectId);
			expect(new Uint8Array(e1.data)).not.toEqual(new Uint8Array(e2.data));
			// Header (110) + Poly1305 tag (16) + Padmé-padded plaintext
			expect(e1.data.byteLength).toBeGreaterThanOrEqual(110 + 16 + 4096);
			if (size < 3000) {
				// Short notes of different exact byte lengths produce identical 4 KiB padded size
				expect(e1.data.byteLength).toBe(110 + 16 + 4096);
			}

			const dec = await decryptBlobV2(k, vaultId, e1.data, e1.objectId);
			expect(dec.objectId).toBe(e1.objectId);
			expect(dec.meta).toEqual(meta);
			expect(new Uint8Array(dec.content)).toEqual(big);

			// Flip any bit -> IntegrityError
			for (const pos of [0, 4, 10, 40, 80, Math.floor(e1.data.byteLength / 2), e1.data.byteLength - 1]) {
				const tampered = new Uint8Array(e1.data.slice(0));
				tampered[pos] ^= 1;
				await expect(decryptBlobV2(k, vaultId, tampered.buffer, e1.objectId)).rejects.toBeInstanceOf(IntegrityError);
			}
			// Truncated -> IntegrityError
			await expect(decryptBlobV2(k, vaultId, e1.data.slice(0, e1.data.byteLength - 1), e1.objectId)).rejects.toBeInstanceOf(IntegrityError);
		}
	});

	it('detects AAD swap attacks (wrong objectId or wrong vaultId) and wrong key commitment', async () => {
		const k = dek();
		const otherKey = dek();
		const vaultA = randomHex(16);
		const vaultB = randomHex(16);
		const meta = { nodeId: 'n1', path: 'a.md', mtime: 1000, sha256: await sha256Hex('hi'), parentBlob: null };
		const enc = await encryptBlobV2(k, vaultA, meta, te.encode('hi').buffer);

		// Renaming the blob file on the cloud must fail expectedObjectId check
		await expect(decryptBlobV2(k, vaultA, enc.data, randomHex(16))).rejects.toBeInstanceOf(IntegrityError);
		// Moving blob into another vault must fail AAD check
		await expect(decryptBlobV2(k, vaultB, enc.data, enc.objectId)).rejects.toBeInstanceOf(IntegrityError);
		// Another key fails key commitment check
		await expect(decryptBlobV2(otherKey, vaultA, enc.data, enc.objectId)).rejects.toBeInstanceOf(IntegrityError);
	});

	it('Padmé padding buckets grow sub-linearly and never shrink', () => {
		expect(padmeSize(0)).toBe(4096);
		expect(padmeSize(10)).toBe(4096);
		expect(padmeSize(4096)).toBe(4096);
		expect(padmeSize(4097)).toBe(8192);
		for (const n of [65536, 65537, 100_000, 1_000_000]) {
			const p = padmeSize(n);
			expect(p).toBeGreaterThanOrEqual(n);
			expect(p / n).toBeLessThanOrEqual(1.15);
		}
	});

	it('index records and sealed records round-trip and reject tampering', async () => {
		const k = dek();
		const vaultId = randomHex(16);
		const rec = { v: 2, deltaId: 'd1', ops: [{ nodeId: 'n1', path: 'Note.md' }] };
		const buf = await encryptIndexRecordV2(k, vaultId, 'dlt_1.abx', rec);
		expect(await decryptIndexRecordV2(k, vaultId, 'dlt_1.abx', buf)).toEqual(rec);
		await expect(decryptIndexRecordV2(k, vaultId, 'dlt_2.abx', buf)).rejects.toBeInstanceOf(IntegrityError);

		const sealed = await sealWithKey(k, { hello: 'world' }, 'aad-1');
		expect(sealed.v).toBe(2);
		expect(await openWithKey(k, sealed, 'aad-1')).toEqual({ hello: 'world' });
		expect(await openWithKey(k, sealed, 'aad-2')).toBeNull();
	});

	it('HMAC-SHA-512 authenticates canonical JSON without P-256', async () => {
		const k = dek();
		const sig = await signHmac512(k, { b: 2, a: 1 });
		expect(await verifyHmac512(k, { a: 1, b: 2 }, sig)).toBe(true);
		expect(await verifyHmac512(k, { a: 1, b: 3 }, sig)).toBe(false);
		expect(await verifyHmac512(dek(), { a: 1, b: 2 }, sig)).toBe(false);

		const cryptoSrc = fs.readFileSync('src/sync/crypto.ts', 'utf8');
		const devicesSrc = fs.readFileSync('src/sync/devices.ts', 'utf8');
		expect(cryptoSrc).not.toMatch(/P-256|ECDH|ECDSA/);
		expect(devicesSrc).not.toMatch(/P-256|ECDH|ECDSA/);
	});
});

describe('Crypto v2: Keyfile v2 (.ambraia-vault.json) & Master Key', () => {
	it('creates, parses, unlocks and rewraps without re-uploading files', async () => {
		const { keyfile, dek: k } = await createVaultKeyfileV2('una chiave principale lunga 2026!', { kdf: FAST_KDF });
		expect(keyfile.format).toBe('ambraia-vault');
		expect(keyfile.v).toBe(2);
		expect(keyfile.lockedProtected).toBe(true);
		const parsed = parseKeyfileV2(JSON.stringify(keyfile));
		expect(await unlockVaultKeyfileV2(parsed, 'una chiave principale lunga 2026!')).toEqual(k);
		await expect(unlockVaultKeyfileV2(parsed, 'chiave sbagliata 2026!')).rejects.toBeInstanceOf(WrongKeyError);

		const next = await rewrapVaultKeyfileV2(parsed, k, 'nuova chiave principale 2027!');
		expect(next.vaultId).toBe(parsed.vaultId);
		expect(next.kid).toBe(parsed.kid);
		expect(next.salt).not.toBe(parsed.salt);
		expect(await unlockVaultKeyfileV2(next, 'nuova chiave principale 2027!')).toEqual(k);
		await expect(unlockVaultKeyfileV2(next, 'una chiave principale lunga 2026!')).rejects.toBeInstanceOf(WrongKeyError);
	});

	it('rejects tampered keyfile parameters (AAD / commitment / bounds)', async () => {
		const { keyfile } = await createVaultKeyfileV2('una chiave principale lunga 2026!', { kdf: FAST_KDF });
		await expect(unlockVaultKeyfileV2({ ...keyfile, vaultId: randomHex(16) }, 'una chiave principale lunga 2026!')).rejects.toBeInstanceOf(WrongKeyError);
		await expect(unlockVaultKeyfileV2({ ...keyfile, kdf: { ...FAST_KDF, m: 8193 } }, 'una chiave principale lunga 2026!')).rejects.toBeInstanceOf(WrongKeyError);
		expect(() => parseKeyfileV2(JSON.stringify({ ...keyfile, lockedProtected: false }))).toThrow();
		expect(() => parseKeyfileV2(JSON.stringify({ ...keyfile, kdf: { type: 'argon2id', m: 100, t: 1, p: 1 } }))).toThrow();
		expect(() => parseKeyfileV2('not json')).toThrow();
	});

	it('generated keys are strong and unique', () => {
		const a = generateMasterKey();
		expect(a).toMatch(/^[A-Z2-7]{5}(-[A-Z2-7]{5}){4}$/);
		expect(generateMasterKey()).not.toBe(a);
		expect(strength(a)).toBeGreaterThanOrEqual(3);
		expect(strength('password')).toBeLessThan(2);
		expect(strength('')).toBe(0);
	});
});

describe('VfsRemoteStorage & PlainGuardRemote', () => {
	it('stores only opaque random buckets & blobs and blocks if keyfile is missing/tampered', async () => {
		const drive = new FakeDrive('feed');
		const inner = drive.api();
		const { keyfile, dek: k } = await createVaultKeyfileV2('master key for vfs test!', { kdf: FAST_KDF });
		const root = await inner.createRoot();
		const kf = await writeKeyfileV2(inner, root.id, keyfile);

		// Plain device refuses protected folder
		await expect(new PlainGuardRemote(inner).listAll(root.id)).rejects.toMatchObject({ kind: 'remote-encrypted' });

		const storage = new VfsRemoteStorage(inner, k, keyfile, true, kf.rev);
		storage.rootId = root.id;
		const buckets = await deriveBucketNames(k, keyfile.vaultId, 16);
		const metaDir = await deriveMetaDirName(k, keyfile.vaultId);
		expect(buckets.every((b) => /^d_[a-f0-9]{12}$/.test(b))).toBe(true);
		expect(metaDir).toMatch(/^m_[a-f0-9]{12}$/);

		const up = await storage.uploadBlob(
			{ nodeId: 'n1', path: 'Segreti/Diario.md', mtime: 1234, sha256: await sha256Hex('contenuto segreto'), parentBlob: null },
			te.encode('contenuto segreto').buffer,
		);
		expect(up.objectId).toMatch(/^[a-f0-9]{32}$/);
		const rawFiles = [...drive.files.values()].filter((f) => !f.root && f.name !== KEYFILE_V2);
		for (const f of rawFiles) {
			expect(f.name).not.toMatch(/Segreti|Diario/);
			if (f.data) expect(new TextDecoder().decode(f.data)).not.toContain('contenuto segreto');
		}

		const inv = await storage.scanInventory(root.id);
		expect(inv.blobs.has(up.objectId)).toBe(true);
		expect(await readKeyfileV2(inner, root.id)).not.toBeNull();

		// Removing keyfile triggers irreversible keyfile-missing-tamper error
		drive.remoteTrash(KEYFILE_V2);
		await expect(storage.scanInventory(root.id)).rejects.toBeInstanceOf(EncryptionStateError);
		await expect(storage.scanInventory(root.id)).rejects.toMatchObject({ kind: 'keyfile-missing-tamper' });
	});
});
