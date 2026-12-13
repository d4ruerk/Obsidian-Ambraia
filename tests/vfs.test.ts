// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { FakeApp, FakeDrive, FakeLocal, installDomShim } from './app-fake';
import { KEYFILE_V2 } from '../src/sync/crypto';

installDomShim();
const manifest = { id: 'ambraia', name: 'Ambraia', version: '1.1.0', dir: '.obsidian/plugins/ambraia' };
let AmbraiaPlugin: any;
beforeAll(async () => {
	AmbraiaPlugin = (await import('../src/main')).default;
});

const KEY = 'Chiave VFS molto robusta 2026!';

async function device(drive: FakeDrive, app = new FakeApp(), data: unknown = null) {
	const plugin = new AmbraiaPlugin(app, manifest);
	plugin.data = data;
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
async function connect(d: Dev, folder = 'Ambraia/VFS') {
	const m = await d.hub.add({ provider: 'dropbox', folder, enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
	d.hub.settingsChanged();
	await m.idle();
	return m;
}
async function cycle(...ds: Dev[]) {
	for (const d of ds) {
		await d.mgr.idle();
		await d.mgr.syncNow(true);
		await d.mgr.idle();
	}
}
const files = (d: Dev) => Object.fromEntries([...d.local.files.keys()].sort().map((p) => [p, d.local.get(p)]));

describe('Protected VFS v2: zero-knowledge cloud storage & disaster recovery', () => {
	it('stores zero plaintext names, folders, contents, or exact file sizes on the cloud', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const body1 = 'C'.repeat(313);
		const body2 = 'D'.repeat(777);
		A.local.put('Cartella Privata/Diario Segreto.md', body1);
		A.local.put('Lavoro/Progetto Alpha/Spec.md', body2);
		await connect(A);
		await A.mgr.setupProtected(KEY);
		await cycle(A);

		const live = [...drive.files.values()].filter((f) => !f.root && !drive.isTrashed(f.id));
		expect(live.some((f) => f.name === KEYFILE_V2)).toBe(true);

		const buckets = live.filter((f) => f.isFolder && /^d_[a-f0-9]{12}$/.test(f.name));
		const metaDirs = live.filter((f) => f.isFolder && /^m_[a-f0-9]{12}$/.test(f.name));
		expect(buckets.length).toBeGreaterThanOrEqual(1);
		expect(metaDirs.length).toBe(1);

		const blobs = live.filter((f) => !f.isFolder && /^[a-f0-9]{32}\.abx$/.test(f.name));
		expect(blobs.length).toBe(2);

		for (const f of live) {
			expect(f.name).not.toMatch(/Cartella|Privata|Diario|Segreto|Lavoro|Progetto|Alpha|Spec/);
			if (f.name !== KEYFILE_V2 && f.data) {
				const rawText = new TextDecoder().decode(f.data);
				expect(rawText).not.toContain('Cartella');
				expect(rawText).not.toContain('Diario');
				expect(rawText).not.toContain('Progetto');
				expect(rawText).not.toContain('CCCCCCC');
				expect(rawText).not.toContain('DDDDDDD');
				// ABX2 adds binary envelope + Padme padding: never matches exact plaintext byte lengths
				if (/^[a-f0-9]{32}\.abx$/.test(f.name)) {
					const rawBytes = f.data.byteLength;
					expect(rawBytes).not.toBe(313);
					expect(rawBytes).not.toBe(777);
					expect(rawBytes).toBeGreaterThan(313 + 68);
				}
			}
		}
		await A.plugin.onunload();
	}, 30_000);

	it('reconstructs entire folder hierarchy and notes from .abx blobs after all snapshots/deltas are deleted', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		A.local.put('Area/Sub/Nota1.md', 'contenuto uno');
		A.local.put('Area/Sub/Nested/Nota2.md', 'contenuto due');
		A.local.put('Root.md', 'radice');
		await connect(A);
		await A.mgr.setupProtected(KEY);
		await cycle(A);

		// Wipe every snapshot and delta from the cloud, leaving only .ambraia-vault.json + .abx content blobs
		let metaDeleted = 0;
		for (const f of drive.files.values()) {
			if (!f.isFolder && !drive.isTrashed(f.id) && /^(snap_|dlt_).*\.abx$/.test(f.name)) {
				f.trashed = true;
				drive.touch(f.id);
				metaDeleted++;
			}
		}
		expect(metaDeleted).toBeGreaterThanOrEqual(1);

		// A fresh device connects with ONLY the Master Key and recovers the complete vault from blobs
		const B = await device(drive);
		await connect(B);
		await cycle(B);
		expect(B.mgr.status).toBe('locked');
		await B.mgr.unlock(KEY, true);
		await B.mgr.idle();
		await cycle(B);
		expect(B.mgr.status).toBe('idle');
		expect(files(B)).toEqual({
			'Area/Sub/Nested/Nota2.md': 'contenuto due',
			'Area/Sub/Nota1.md': 'contenuto uno',
			'Root.md': 'radice',
		});
		await A.plugin.onunload();
		await B.plugin.onunload();
	}, 30_000);
});
