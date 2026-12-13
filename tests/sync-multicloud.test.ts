// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { TFile } from 'obsidian';
import { FakeApp, FakeDrive, FakeLocal, installDomShim } from './app-fake';

installDomShim();
const manifest = { id: 'ambraia', name: 'Ambraia', version: '1.1.0', dir: '.obsidian/plugins/ambraia' };
let AmbraiaPlugin: any;
beforeAll(async () => {
	AmbraiaPlugin = (await import('../src/main')).default;
});

const KEY = 'Chiave multicloud convergenza 2026!';

async function device(drive: FakeDrive, app = new FakeApp()) {
	const plugin = new AmbraiaPlugin(app, manifest);
	await plugin.onload();
	const hub = plugin.sync;
	hub.remoteFactory = (_c: unknown, folder: string) => drive.api(folder);
	const local = new FakeLocal();
	Object.assign(local, { setOptions() {}, isConfigPath: () => false, listConfigOnly: async () => [] });
	(hub as any).local = local;
	await app.workspace.fireLayoutReady();
	return {
		app,
		plugin,
		hub,
		local,
		get mgr() {
			return hub.primary!;
		},
	};
}
type Dev = Awaited<ReturnType<typeof device>>;
async function connect(d: Dev, folder = 'Ambraia/MC', provider = 'dropbox') {
	const m = await d.hub.add({ provider, folder, enabled: true }, { provider, clientId: 'k', refreshToken: 'r-' + provider });
	d.hub.settingsChanged();
	await m.idle();
	return m;
}
async function cycle(...ds: Dev[]) {
	for (const d of ds) {
		for (const m of d.hub.managers) {
			await m.idle();
			await m.syncNow(true);
			await m.idle();
		}
	}
}
const files = (d: Dev) => Object.fromEntries([...d.local.files.keys()].sort().map((p) => [p, d.local.get(p)]));

describe('VFS aspect clocks, parallel multi-cloud, and WriteGuard anti-echo', () => {
	it('concurrent rename on Device A + offline edit on Device B converge to Progetto.md with zero duplicates', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		A.local.put('Appunti.md', 'Riga 1\nRiga 2\n');
		await connect(A);
		await A.mgr.setupProtected(KEY);
		await connect(B);
		await cycle(B);
		await B.mgr.unlock(KEY, true);
		await cycle(A, B);
		expect(files(B)).toEqual({ 'Appunti.md': 'Riga 1\nRiga 2\n' });

		// Offline rename on Device A: Appunti.md -> Progetto.md
		await A.local.rename('Appunti.md', 'Progetto.md');
		const f = Object.assign(new TFile(), { path: 'Progetto.md', name: 'Progetto.md' });
		A.mgr.onRename(f as any, 'Appunti.md');
		await cycle(A);

		// Concurrent offline content edit on Device B while B still sees Appunti.md
		B.local.put('Appunti.md', 'Riga 1\nRiga 2 modificata da B\n');
		await cycle(B, A, B);

		const want = { 'Progetto.md': 'Riga 1\nRiga 2 modificata da B\n' };
		expect(files(A)).toEqual(want);
		expect(files(B)).toEqual(want);
		const liveFiles = Object.values(A.mgr.state.vfs!.nodes).filter((n) => !n.deleted && n.kind === 'file');
		expect(liveFiles.length).toBe(1);
		expect(liveFiles[0].path).toBe('Progetto.md');

		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);

	it('concurrent multi-note edits across 2 devices converge byte-for-byte identically', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		A.local.put('Uno.md', 'Header\n\nLinea A\nLinea M\nLinea B\n');
		A.local.put('Due.md', 'Inizio\nCorpo\nFine\n');
		await connect(A);
		await A.mgr.setupProtected(KEY);
		await connect(B);
		await cycle(B);
		await B.mgr.unlock(KEY, true);
		await cycle(A, B);

		A.local.put('Uno.md', 'Header\n\nLinea A modificata\nLinea M\nLinea B\n');
		A.local.put('Due.md', 'Inizio A\nCorpo\nFine\n');
		B.local.put('Uno.md', 'Header\n\nLinea A\nLinea M\nLinea B modificata\n');
		B.local.put('Due.md', 'Inizio B\nCorpo\nFine\n');

		await cycle(A, B, A);
		expect(files(A)).toEqual(files(B));
		expect(files(A)['Uno.md']).toBe('Header\n\nLinea A modificata\nLinea M\nLinea B modificata\n');
		expect(Object.keys(files(A))).toEqual(['Due.md', 'Uno.md']);

		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);

	it('slow/stalled Cloud A never blocks Cloud B (parallel network I/O + withVaultLock)', async () => {
		const slowDrive = new FakeDrive('probe');
		const fastDrive = new FakeDrive('probe');
		let releaseSlow!: () => void;
		const slowGate = new Promise<void>((r) => (releaseSlow = r));

		const app = new FakeApp();
		const A = await device(slowDrive, app);
		A.hub.remoteFactory = (c: any, folder: string) => {
			if (c.provider === 'gdrive') {
				const api = slowDrive.api(folder);
				const origList = api.listAll.bind(api);
				api.listAll = async (id: string) => {
					await slowGate;
					return origList(id);
				};
				return api;
			}
			return fastDrive.api(folder);
		};

		A.local.put('Fast.md', 'istantaneo');
		const mSlow = await A.hub.add({ provider: 'gdrive', folder: 'SlowFolder', enabled: true }, { provider: 'gdrive', clientId: 'g', refreshToken: 'rg' });
		const mFast = await A.hub.add({ provider: 'dropbox', folder: 'FastFolder', enabled: true }, { provider: 'dropbox', clientId: 'd', refreshToken: 'rd' });
		A.hub.settingsChanged();

		// Trigger both in parallel while Cloud A is hung on listAll()
		const tFast = (async () => {
			await mFast.syncNow(true);
			await mFast.idle();
		})();
		const mSlowSync = mSlow.syncNow(true);
		await tFast;

		// Fast Cloud B finished completely while Slow Cloud A is still stalled!
		expect(await fastDrive.snapshot()).toEqual({ 'Fast.md': 'istantaneo' });
		expect(mSlow.running).toBe(true);

		releaseSlow();
		await mSlowSync;
		await A.hub.idle();
		expect(await slowDrive.snapshot()).toEqual({ 'Fast.md': 'istantaneo' });
		await A.plugin.onunload();
	}, 20_000);

	it('WriteGuard suppresses local filesystem echoes and prevents circular 2-cloud ping-pong loops', async () => {
		const cloud1 = new FakeDrive('feed');
		const cloud2 = new FakeDrive('probe');
		const pick = (c: any, folder: string) => (c.provider === 'gdrive' ? cloud1 : cloud2).api(folder);

		const A = await device(cloud1);
		A.hub.remoteFactory = pick;
		const B = await device(cloud1);
		B.hub.remoteFactory = pick;

		await connect(A, 'Ambraia/C1', 'gdrive');
		await connect(A, 'Ambraia/C2', 'dropbox');
		await connect(B, 'Ambraia/C1', 'gdrive');
		await connect(B, 'Ambraia/C2', 'dropbox');

		// Protect Cloud 1 (Cloud 2 stays separate plain/protected or both protected)
		A.local.put('Ping.md', 'contenuto originale');
		await cycle(A, B);
		expect(files(B)).toEqual({ 'Ping.md': 'contenuto originale' });

		// Simulate Obsidian vault modify echo triggered by m0 right after m0 wrote Ping.md
		const echoSha = 'a'.repeat(64);
		A.hub.writeGuard.expect('Ping.md', echoSha, A.hub.managers[0].id);
		expect(A.hub.writeGuard.inspect('Ping.md', A.hub.managers[0].id).isEcho).toBe(true);
		// Cross-cloud forwarding still works: another manager does NOT treat it as its own echo
		expect(A.hub.writeGuard.inspect('Ping.md', A.hub.managers[1].id).isEcho).toBe(false);

		// Repeated circular sync across A <-> B on both clouds converges cleanly with zero extra uploads
		const calls1Before = cloud1.calls.filter((c) => c === 'upload' || c === 'update').length;
		const calls2Before = cloud2.calls.filter((c) => c === 'upload' || c === 'update').length;
		await cycle(A, B, A, B);
		const calls1After = cloud1.calls.filter((c) => c === 'upload' || c === 'update').length;
		const calls2After = cloud2.calls.filter((c) => c === 'upload' || c === 'update').length;

		expect(calls1After).toBe(calls1Before);
		expect(calls2After).toBe(calls2Before);
		expect(files(A)).toEqual({ 'Ping.md': 'contenuto originale' });
		expect(files(B)).toEqual({ 'Ping.md': 'contenuto originale' });

		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);
});
