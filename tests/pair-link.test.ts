// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeApp, FakeDrive, FakeLocal, installDomShim } from './app-fake';
import { WrongKeyError } from '../src/sync/crypto';
import { createOneTimePairLink, parsePairPayload, PairRedeemSession, RelayTransport, REDEEM_MAX_ATTEMPTS } from '../src/sync/pairLink';
import { encodeQrMatrix } from '../src/sync/qr';

installDomShim();
const manifest = { id: 'ambraia', name: 'Ambraia', version: '1.1.0', dir: '.obsidian/plugins/ambraia' };
let AmbraiaPlugin: any;
beforeAll(async () => {
	AmbraiaPlugin = (await import('../src/main')).default;
});

const KEY = 'Chiave principale 5min Link 2026!';

function memRelay(): RelayTransport {
	const topics = new Map<string, unknown[]>();
	return {
		async post(topic, data) {
			const arr = topics.get(topic) ?? [];
			arr.push(data);
			topics.set(topic, arr);
		},
		async poll<T>(topic: string): Promise<T[]> {
			return (topics.get(topic) ?? []) as T[];
		},
	};
}

async function device(drive: FakeDrive, app = new FakeApp()) {
	const plugin = new AmbraiaPlugin(app, manifest);
	await plugin.onload();
	const hub = plugin.sync;
	hub.remoteFactory = (_c: unknown, folder: string) => drive.api(folder);
	const local = new FakeLocal();
	Object.assign(local, { setOptions() {}, isConfigPath: () => false, listConfigOnly: async () => [] });
	(hub as any).local = local;
	await app.workspace.fireLayoutReady();
	return { app, plugin, hub, local, get mgr() { return hub.primary!; } };
}

describe('One-time 5-minute pairing link & QR', () => {
	it('generates a valid QR matrix and #v2 link, transfers protected config & OAuth, and rejects 2nd use', async () => {
		const drive = new FakeDrive('probe');
		const transport = memRelay();
		const A = await device(drive);
		A.local.put('Benvenuto.md', 'ciao mondo v2');
		A.plugin.settings.pollSeconds = 45;
		const am = await A.hub.add({ provider: 'dropbox', folder: 'VaultPair', enabled: true }, { provider: 'dropbox', clientId: 'cid-1', refreshToken: 'rt-secret-1' });
		await am.setupProtected(KEY);
		await A.hub.idle();
		await A.hub.syncNow();
		await A.hub.idle();

		const session = await createOneTimePairLink(A.hub, { transport });
		expect(session.requiresPin).toBe(false);
		expect(session.pin).toBeUndefined();
		expect(session.url).toMatch(/^obsidian:\/\/ambraia-pair\?payload=v2\./);

		const matrix = encodeQrMatrix(session.url);
		const n = matrix.length;
		expect(n).toBeGreaterThanOrEqual(21);
		expect(matrix.every((row) => row.length === n)).toBe(true);
		// Finder pattern top-left outer ring pixels are dark
		expect(matrix[0][0]).toBe(true);
		expect(matrix[0][6]).toBe(true);
		expect(matrix[6][0]).toBe(true);
		expect(matrix[1][1]).toBe(false);
		// ISO/IEC 18004 format information copies match identically MSB->LSB
		const tlCols = [0, 1, 2, 3, 4, 5, 7];
		tlCols.forEach((col, i) => expect(matrix[8][col]).toBe(matrix[n - 1 - i][8]));
		expect(matrix[8][8]).toBe(matrix[8][n - 8]);
		expect(matrix[7][8]).toBe(matrix[8][n - 7]);
		[5, 4, 3, 2, 1, 0].forEach((row, i) => expect(matrix[row][8]).toBe(matrix[8][n - 6 + i]));
		// Handles long 320-byte payloads (Version 12+) cleanly without overflow
		expect(encodeQrMatrix('obsidian://ambraia-pair?payload=' + 'a'.repeat(300)).length).toBeGreaterThanOrEqual(61);

		const B = await device(drive);
		const parsed = parsePairPayload(session.url)!;
		expect(parsed).toBeTruthy();
		const redeem = new PairRedeemSession(B.hub, parsed, transport);
		const grantP = redeem.fetchGrant({ maxWaitMs: 2000, pollEveryMs: 10 });
		for (let i = 0; i < 40 && !session.consumed; i++) {
			await session.pollOnce();
			await new Promise((r) => setTimeout(r, 10));
		}
		const grant = await grantP;
		expect(grant.requiresPin).toBe(false);
		expect(session.consumed).toBe(true);

		const applied = await redeem.unlockAndApply(KEY);
		expect(applied.targetsCount).toBe(1);
		await B.hub.idle();
		await B.hub.syncNow();
		await B.hub.idle();
		expect(B.local.get('Benvenuto.md')).toBe('ciao mondo v2');
		expect(B.mgr.credentials).toMatchObject({ provider: 'dropbox', clientId: 'cid-1', refreshToken: 'rt-secret-1' });
		expect(B.mgr.t.protected).toBe(true);
		expect(B.mgr.t.protectedLocked).toBe(true);
		expect(B.plugin.settings.pollSeconds).toBe(45);

		// Second use of the exact same link must be refused cleanly
		const C = await device(drive);
		const redeem2 = new PairRedeemSession(C.hub, parsed, transport);
		await session.pollOnce();
		let fetched2 = false;
		try {
			await redeem2.fetchGrant({ maxWaitMs: 150, pollEveryMs: 20 });
			fetched2 = true;
		} catch {
			/* grant-timeout */
		}
		if (fetched2) await expect(redeem2.unlockAndApply(KEY)).rejects.toThrow();
		expect(C.hub.managers.length).toBe(0);

		session.close();
		redeem.wipe();
		redeem2.wipe();
		await A.plugin.onunload();
		await B.plugin.onunload();
		await C.plugin.onunload();
	}, 30_000);

	it('rejects expired links (>300s)', async () => {
		const drive = new FakeDrive('probe');
		const transport = memRelay();
		const A = await device(drive);
		await A.hub.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'c', refreshToken: 'r' });
		const session = await createOneTimePairLink(A.hub, { transport, now: Date.now() - 310_000 });
		const B = await device(drive);
		const parsed = parsePairPayload(session.url)!;
		const redeem = new PairRedeemSession(B.hub, parsed, transport);
		expect(redeem.isExpired).toBe(true);
		await expect(redeem.fetchGrant({ maxWaitMs: 150, pollEveryMs: 20 })).rejects.toThrow(/link-expired/);
		session.close();
		redeem.wipe();
		await A.plugin.onunload();
		await B.plugin.onunload();
	});

	it('wrong Master Key cannot decrypt BootstrapBundle / OAuth tokens and enforces 5-attempt RAM wipe', async () => {
		const drive = new FakeDrive('probe');
		const transport = memRelay();
		const A = await device(drive);
		const am = await A.hub.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'c', refreshToken: 'top-secret-oauth' });
		await am.setupProtected(KEY);
		await A.hub.idle();

		const session = await createOneTimePairLink(A.hub, { transport });
		const B = await device(drive);
		const redeem = new PairRedeemSession(B.hub, parsePairPayload(session.url)!, transport);
		const gp = redeem.fetchGrant({ maxWaitMs: 2000, pollEveryMs: 10 });
		for (let i = 0; i < 40 && !session.consumed; i++) {
			await session.pollOnce();
			await new Promise((r) => setTimeout(r, 10));
		}
		await gp;

		for (let i = 1; i <= REDEEM_MAX_ATTEMPTS; i++) {
			await expect(redeem.unlockAndApply('wrong-master-key-' + i)).rejects.toThrow();
			expect(redeem.attemptsLeft).toBe(REDEEM_MAX_ATTEMPTS - i);
		}
		// Even the right key fails after 5 wrong attempts because RAM state was wiped!
		await expect(redeem.unlockAndApply(KEY)).rejects.toThrow(/grant-missing|too-many-attempts/);
		expect(B.hub.managers.length).toBe(0);
		expect([...B.app.secrets.values()].join()).not.toContain('top-secret-oauth');

		session.close();
		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 40_000);

	it('malformed/forged HELLO packet does not consume the single-use ticket', async () => {
		const drive = new FakeDrive('probe');
		const transport = memRelay();
		const A = await device(drive);
		const am = await A.hub.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'c', refreshToken: 'r' });
		await am.setupProtected(KEY);
		await A.hub.idle();

		const session = await createOneTimePairLink(A.hub, { transport });
		const topic = session.payload.topic;
		await transport.post(topic, { garbage: true }, session.payload.relayUrl);
		await transport.post(topic, { v: 2, type: 'HELLO', nonce: 'AAAA', ct: 'BBBB' }, session.payload.relayUrl);
		await session.pollOnce();
		expect(session.consumed).toBe(false);

		// Genuine device can still redeem the untouched session!
		const B = await device(drive);
		const redeem = new PairRedeemSession(B.hub, parsePairPayload(session.url)!, transport);
		const gp = redeem.fetchGrant({ maxWaitMs: 2000, pollEveryMs: 10 });
		for (let i = 0; i < 40 && !session.consumed; i++) {
			await session.pollOnce();
			await new Promise((r) => setTimeout(r, 10));
		}
		await gp;
		expect(session.consumed).toBe(true);
		await redeem.unlockAndApply(KEY);
		expect(B.hub.managers.length).toBe(1);

		session.close();
		redeem.wipe();
		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);

	it('unencrypted pairing uses an 8-digit PIN and refuses wrong PINs', async () => {
		const drive = new FakeDrive('probe');
		const transport = memRelay();
		const A = await device(drive);
		A.local.put('Plain.md', 'plain content');
		await A.hub.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'c', refreshToken: 'r-plain' });
		await A.hub.idle();
		await A.hub.syncNow();
		await A.hub.idle();

		const session = await createOneTimePairLink(A.hub, { transport });
		expect(session.requiresPin).toBe(true);
		expect(session.pin).toMatch(/^\d{8}$/);

		const B = await device(drive);
		const redeem = new PairRedeemSession(B.hub, parsePairPayload(session.url)!, transport);
		const gp = redeem.fetchGrant({ maxWaitMs: 2000, pollEveryMs: 10 });
		for (let i = 0; i < 40 && !session.consumed; i++) {
			await session.pollOnce();
			await new Promise((r) => setTimeout(r, 10));
		}
		const g = await gp;
		expect(g.requiresPin).toBe(true);
		await expect(redeem.unlockAndApply('00000000' === session.pin ? '99999999' : '00000000')).rejects.toBeInstanceOf(WrongKeyError);
		await redeem.unlockAndApply(session.pin!);
		await B.hub.idle();
		await B.hub.syncNow();
		await B.hub.idle();
		expect(B.local.get('Plain.md')).toBe('plain content');

		session.close();
		redeem.wipe();
		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);
});
