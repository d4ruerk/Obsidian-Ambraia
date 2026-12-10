// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { Modal } from 'obsidian';
import { FakeApp, FakeDrive, FakeLocal, installDomShim } from './app-fake';
import { KEYFILE_V2 } from '../src/sync/crypto';
import type { RelayTransport } from '../src/sync/pairLink';

installDomShim();
const manifest = { id: 'ambraia', name: 'Ambraia', version: '1.1.0', dir: '.obsidian/plugins/ambraia' };
let AmbraiaPlugin: any;
let setupModal: typeof import('../src/sync/setupModal');
beforeAll(async () => {
	AmbraiaPlugin = (await import('../src/main')).default;
	setupModal = await import('../src/sync/setupModal');
	(globalThis as any).__ambraiaDeviceId = (await import('../src/sync/devices')).deviceId;
});
const KEY = 'Una chiave principale molto lunga 2024!';
const tick = async (n = 30) => {
	for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

async function device(drive: FakeDrive) {
	const app = new FakeApp();
	const plugin = new AmbraiaPlugin(app, manifest);
	await plugin.onload();
	plugin.sync.remoteFactory = (_c: unknown, folder: string) => drive.api(folder);
	const local = new FakeLocal();
	Object.assign(local, { setOptions() {}, isConfigPath: () => false, listConfigOnly: async () => [] });
	(plugin.sync as any).local = local;
	await app.workspace.fireLayoutReady();
	return { app, plugin, local };
}

const buttons = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].filter((b) => b.textContent === text) as HTMLButtonElement[];
async function click(el: HTMLElement, text: string) {
	const b = buttons(el, text)[0];
	expect(b, `button "${text}"`).toBeTruthy();
	b.click();
	await tick();
	for (let i = 0; i < 200 && b.disabled; i++) await new Promise((r) => setTimeout(r, 10));
	await tick();
}
const type = (input: Element, v: string) => (input as any).__change(v);
const settingInput = (el: HTMLElement, name: string, sel = 'input') => {
	const s = [...el.querySelectorAll('.setting-item')].find((x) => x.firstChild?.textContent === name);
	expect(s, `setting "${name}"`).toBeTruthy();
	return s!.querySelector(sel)!;
};
const step = (m: any) => m.step as string;

describe('sync setup wizard', () => {
	it('every service shows its step-by-step (?) guide', async () => {
		const { app, plugin } = await device(new FakeDrive('probe'));
		const m: any = new setupModal.SetupModal(app, plugin);
		m.open();
		const cards = [...m.contentEl.querySelectorAll('.ambraia-provider')] as HTMLElement[];
		expect(cards.map((c) => c.querySelector('.ambraia-provider-name')!.textContent)).toEqual(['Google Drive', 'Dropbox', 'Microsoft OneDrive', 'pCloud', 'MEGA', 'Proton Drive']);
		for (let i = 0; i < cards.length; i++) {
			const card = [...m.contentEl.querySelectorAll('.ambraia-provider')][i] as HTMLElement;
			if (card.classList.contains('is-disabled')) continue;
			card.click();
			await tick();
			expect(step(m)).toBe('connect');
			const help = m.contentEl.querySelector('.ambraia-help-btn') as HTMLElement | null;
			if (!help) {
				// Google Drive: the steps are on screen, no hidden guide
				expect(m.contentEl.querySelectorAll('.ambraia-steps li').length).toBeGreaterThanOrEqual(3);
				await click(m.contentEl, 'Indietro');
				continue;
			}
			help.click();
			const box = m.contentEl.querySelector('.ambraia-help')!;
			expect(box.querySelectorAll('li').length).toBeGreaterThanOrEqual(2);
			help.click();
			expect(m.contentEl.querySelector('.ambraia-help')).toBeNull();
			await click(m.contentEl, 'Indietro');
			expect(step(m)).toBe('choose');
		}
		m.close();
	});

	it('first device: folder + encryption; second device unlocks with the master key', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		A.local.put('Diario/Oggi.md', 'nota segreta');
		const m: any = new setupModal.SetupModal(A.app, A.plugin);
		m.open();
		m.provider = 'dropbox';
		m.creds = { provider: 'dropbox', clientId: 'key', refreshToken: 'refresh' };
		m.go('folder');
		type(settingInput(m.contentEl, 'Cartella nel cloud'), ' Archivio//Note UI/ ');
		await click(m.contentEl, 'Continua');
		expect(step(m)).toBe('encrypt');
		expect(A.plugin.sync.primary.t.folder).toBe('Archivio/Note UI');

		// binary protection cards: no Algoritmo select, weak key refused, strong key accepted
		expect(m.contentEl.querySelectorAll('.ambraia-protection-card').length).toBe(2);
		expect(m.contentEl.querySelectorAll('select').length).toBe(0);
		expect(m.contentEl.querySelector('.ambraia-protection-card.is-selected')!.textContent).toContain('Protezione Completa');
		type(settingInput(m.contentEl, 'Chiave principale'), 'corta');
		await click(m.contentEl, 'Attiva sincronizzazione');
		expect(m.contentEl.querySelector('.ambraia-setup-status')!.textContent).toContain('troppo debole');
		type(settingInput(m.contentEl, 'Chiave principale'), KEY);
		expect(m.contentEl.querySelector('.ambraia-meter')!.getAttribute('data-level')).toBe('4');
		expect(m.contentEl.querySelector('.ambraia-key-ack')!.textContent).toContain('gestore di password');
		await click(m.contentEl, 'Attiva sincronizzazione');
		expect(step(m)).toBe('done');
		await A.plugin.sync.idle();
		await A.plugin.sync.syncNow(true);
		await A.plugin.sync.idle();
		expect(A.plugin.sync.primary.t).toMatchObject({ enabled: true, protected: true, protectedLocked: true, provider: 'dropbox' });
		const live = [...drive.files.values()].filter((f: any) => !f.root && !drive.isTrashed(f.id)) as any[];
		expect(live.some((f) => f.name === KEYFILE_V2)).toBe(true);
		for (const f of live) {
			expect(f.name).not.toMatch(/Diario|Oggi/);
			if (f.data && f.name !== KEYFILE_V2) expect(new TextDecoder().decode(f.data)).not.toContain('segreta');
		}
		m.close();

		// second device: same folder → the wizard detects permanent v2 protection and asks for the master key
		const B = await device(drive);
		const n: any = new setupModal.SetupModal(B.app, B.plugin);
		n.open();
		n.provider = 'dropbox';
		n.creds = { provider: 'dropbox', clientId: 'key', refreshToken: 'refresh' };
		n.go('folder');
		// the folder already in the cloud is offered; written with other capitals it is still the same one
		for (let i = 0; i < 50 && !n.contentEl.querySelector('.ambraia-folder-chip'); i++) await new Promise((r) => setTimeout(r, 10));
		expect([...n.contentEl.querySelectorAll('.ambraia-folder-chip')].map((c: any) => c.dataset.folder)).toContain('Archivio/Note UI');
		type(settingInput(n.contentEl, 'Cartella nel cloud'), 'archivio/note ui');
		await click(n.contentEl, 'Continua');
		expect(B.plugin.sync.primary.t.folder).toBe('Archivio/Note UI');
		expect(step(n)).toBe('encrypt');
		expect(n.contentEl.textContent).toContain('Protezione Completa rilevata su questa cartella (permanente)');
		type(settingInput(n.contentEl, 'Chiave principale'), 'chiave sbagliata 123456');
		await click(n.contentEl, 'Sblocca e sincronizza');
		expect(n.contentEl.querySelector('.ambraia-setup-status')!.textContent).toContain('non corretta');
		type(settingInput(n.contentEl, 'Chiave principale'), KEY);
		await click(n.contentEl, 'Sblocca e sincronizza');
		expect(step(n)).toBe('done');
		await B.plugin.sync.idle();
		await B.plugin.sync.syncNow(true);
		await B.plugin.sync.idle();
		expect(B.local.get('Diario/Oggi.md')).toBe('nota segreta');
		expect(B.plugin.sync.primary.t.protected).toBe(true);
		expect(B.plugin.sync.primary.t.protectedLocked).toBe(true);
	});

	it('settings tab: sync and encryption sections render in every state, (?) guides open', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const tab = A.plugin.settingTabs[0];
		const { showSettingsPage } = (await import('obsidian')) as any;
		const render = (t = 'sync') => {
			const pageEl: HTMLElement = showSettingsPage(tab, t);
			for (const b of pageEl.querySelectorAll('.ambraia-help-btn')) (b as HTMLElement).click();
			return pageEl;
		};
		let el = render('general');
		expect(settingInput(el, 'Lingua', 'select').querySelectorAll('option').length).toBe(10);
		await A.plugin.sync.add({ provider: 'pcloud', enabled: true }, { provider: 'pcloud', clientId: 'id', clientSecret: 's', refreshToken: 't', apiHost: 'eapi.pcloud.com' });
		A.plugin.sync.settingsChanged();
		await A.plugin.sync.idle();
		el = render();
		expect(el.textContent).toContain('pCloud');
		expect(el.querySelectorAll('.ambraia-help').length).toBeGreaterThan(0);
		await A.plugin.sync.primary.setupProtected(KEY);
		await A.plugin.sync.idle();
		el = render();
		expect(buttons(el, 'Cambia chiave principale').length + buttons(el, 'Cambia').length).toBeGreaterThan(0);
		expect(el.querySelector('.ambraia-target-lock.is-locked')!.getAttribute('aria-label')).toBe('Cifratura attiva');
		expect(el.textContent).not.toContain('Ricorda la chiave su questo dispositivo');
		expect(el.textContent).not.toContain('Esclusioni avanzate per pattern');
		expect(el.textContent).not.toContain('Accedi di nuovo');
		expect(el.textContent).not.toContain('Riallinea da zero');
		expect(el.textContent).not.toContain('Ripristina cartella cloud');
		expect(el.textContent).not.toContain('Strumenti avanzati');
		expect(buttons(el, 'Disattiva').length).toBe(0);
		expect(buttons(el, 'Aggiungi').length).toBe(1);

		// When auth fails/expires, "Accedi di nuovo" DOES appear in the alert banner
		A.plugin.sync.primary.status = 'auth';
		const authEl = render();
		expect(buttons(authEl, 'Accedi di nuovo').length).toBe(1);
		A.plugin.sync.primary.status = 'idle';

		// a second service: both are listed, each with its own switch; the key can be shared or dedicated
		const second = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Altro', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		A.plugin.sync.settingsChanged();
		await A.plugin.sync.idle();
		await second.setupProtected(KEY);
		await A.plugin.sync.idle();
		el = render();
		expect(el.querySelectorAll('.ambraia-target').length).toBe(2);
		expect(el.textContent).toContain('Dropbox');
		expect(el.textContent).toContain('Uguale per tutti i servizi');
		expect(buttons(el, 'Scollega servizio').length).toBe(2);
		const addBtn = buttons(el, 'Aggiungi')[0];
		const firstTarget = el.querySelector('.ambraia-target')!;
		expect(addBtn.compareDocumentPosition(firstTarget) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('new sync UI controls: Configura notes modal, Scegli cartella modal & inline encryption panel', async () => {
		const drive = new FakeDrive('probe');
		// Seed extra folders on drive
		await drive.api('Lavoro/Note').createRoot();
		const A = await device(drive);
		A.local.put('Uno.md', 'u');
		A.local.put('Cartella/Due.md', 'd');
		const vaultFiles = [
			{ path: 'Uno.md', name: 'Uno.md', stat: { mtime: 1, size: 1 } },
			{ path: 'Cartella/Due.md', name: 'Due.md', stat: { mtime: 1, size: 1 } },
		];
		(A.app.vault as any).getFiles = () => vaultFiles;
		(A.app.vault as any).getMarkdownFiles = () => vaultFiles;
		const mgr = await A.plugin.sync.add({ provider: 'gdrive', folder: 'Ambraia', enabled: true }, { provider: 'gdrive', clientId: 'id', clientSecret: 's', refreshToken: 'r' });
		A.plugin.sync.settingsChanged();
		await A.plugin.sync.idle();

		const tab = A.plugin.settingTabs[0];
		const { showSettingsPage } = (await import('obsidian')) as any;
		let el: HTMLElement = showSettingsPage(tab, 'sync');

		// 1. "Configura" under "Note del vault" opens NoteSyncPickerModal and excludes deselected notes
		expect(buttons(el, 'Configura').length).toBe(1);
		(Modal as any).opened = [];
		await click(el, 'Configura');
		const noteModal = (Modal as any).opened.at(-1);
		expect(noteModal).toBeTruthy();
		expect(noteModal.titleEl.textContent).toBe('Note da sincronizzare');
		const checkboxes = [...noteModal.contentEl.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
		expect(checkboxes.length).toBeGreaterThanOrEqual(2);
		checkboxes[0].checked = false;
		checkboxes[0].dispatchEvent(new Event('change'));
		await click(noteModal.contentEl, 'Salva');
		expect(A.plugin.settings.syncExcludedNotes.length).toBe(1);

		// 2. "Scegli cartella…" opens CloudFolderPickerModal and changes protected/plain folder cleanly
		el = showSettingsPage(tab, 'sync');
		(Modal as any).opened = [];
		await click(el, 'Scegli cartella…');
		const folderModal = (Modal as any).opened.at(-1);
		expect(folderModal).toBeTruthy();
		await tick(40);
		expect(folderModal.contentEl.textContent).toContain('Lavoro');
		const newInput = folderModal.contentEl.querySelector('.ambraia-picker-create input') as HTMLInputElement;
		newInput.value = 'Lavoro/Note';
		newInput.dispatchEvent(new Event('input'));
		await click(folderModal.contentEl, 'Usa cartella');
		await tick(20);
		const confirmModal = (Modal as any).opened.at(-1);
		expect(confirmModal).toBeTruthy();
		await click(confirmModal.contentEl, 'Conferma');
		await tick(40);
		await mgr.idle();
		expect(mgr.t.folder).toBe('Lavoro/Note');

		// 3. Clicking "Attiva Protezione Completa" toggles inline panel instead of opening a modal
		el = showSettingsPage(tab, 'sync');
		(Modal as any).opened = [];
		await click(el, 'Attiva Protezione Completa');
		expect((Modal as any).opened.length).toBe(0);
		expect(el.querySelector('.ambraia-inline-encrypt')).toBeTruthy();
		const passInputs = [...el.querySelectorAll('.ambraia-inline-encrypt input[type="password"]')] as HTMLInputElement[];
		expect(passInputs.length).toBe(1);
		type(passInputs[0], KEY);
		await click(el, 'Avvia attivazione in background');
		await mgr.upgradingBg;
		await mgr.idle();
		expect(mgr.t.protected).toBe(true);
		await A.plugin.onunload();
	});

	it('LogModal groups files cleanly with filters; unconfigured folder upgrade does not hang', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const { LogModal } = await import('../src/sync/modals');
		const logMgr = {
			log: [
				{ time: Date.now(), level: 'info' as const, msg: '↑2  ↑ Note/Uno.md, ↑ Note/Due.md' },
				{ time: Date.now(), level: 'error' as const, msg: 'Errore di rete temporaneo' },
			],
		};
		const lm = new LogModal(A.app as any, logMgr);
		lm.open();
		expect(lm.titleEl.textContent).toBe('Registro sincronizzazione');
		expect(lm.contentEl.textContent).toContain('2 caricati');
		expect(lm.contentEl.textContent).toContain('Mostra file (2)');
		await click(lm.contentEl, 'Errori');
		expect(lm.contentEl.querySelectorAll('.ambraia-log-entry').length).toBe(1);
		expect(lm.contentEl.textContent).toContain('Errore di rete temporaneo');
		lm.close();

		// Unconfigured folder provider (MEGA without localBase) aborts cleanly without infinite Preparazione…
		const m = await A.plugin.sync.add({ provider: 'mega', folder: 'Ambraia', enabled: true }, { provider: 'mega', localBase: '' });
		await m.startProtectedUpgradeInBackground(KEY);
		expect(m.upgradeProgress).toBe('');
		expect(m.status).toBe('paused');
		await A.plugin.onunload();
	});
});

describe('simple sign-in and new devices', () => {
	const obs = () => import('obsidian') as any;
	const apps = () => import('../src/sync/apps');

	it('built-in app: one "Sign in" button, device code on phones, then the folder step', async () => {
		const { Platform, net } = await obs();
		const { BUILTIN_APPS } = await apps();
		BUILTIN_APPS.gdrive = { clientId: 'pub.apps.googleusercontent.com', clientSecret: 'installed-app' };
		Object.assign(Platform, { isDesktopApp: false, isMobile: true });
		const opened: string[] = [];
		const open = window.open;
		window.open = ((u: string) => void opened.push(u)) as any;
		const bodies: string[] = [];
		net.handler = async (req: any) => {
			bodies.push(String(req.body));
			if (req.url.endsWith('/device/code')) return { status: 200, json: { device_code: 'DEV', user_code: 'QWER-TYUI', verification_url: 'https://www.google.com/device', interval: 2, expires_in: 600 } };
			return { status: 200, json: { access_token: 'AT', refresh_token: 'RT-1', expires_in: 3600 } };
		};
		try {
			const { app, plugin } = await device(new FakeDrive('probe'));
			const m: any = new setupModal.SetupModal(app, plugin);
			m.open();
			(m.contentEl.querySelector('.ambraia-provider') as HTMLElement).click();
			await tick();
			expect(step(m)).toBe('connect');
			expect(m.contentEl.querySelectorAll('input').length).toBe(0); // no client id / secret to type
			expect(m.contentEl.textContent).toContain('drive.file');
			const login = m.contentEl.querySelector('.ambraia-login-btn') as HTMLButtonElement;
			expect(login.textContent).toBe('Accedi con Google Drive');
			login.click();
			await tick();
			for (let i = 0; i < 100 && !m.contentEl.querySelector('.ambraia-device-code'); i++) await new Promise((r) => setTimeout(r, 10));
			expect(m.contentEl.querySelector('.ambraia-device-code')!.textContent).toBe('QWER-TYUI');
			expect(opened).toEqual([]); // the code is shown first, then one tap copies it and opens the page
			await click(m.contentEl, 'Copia il codice e apri la pagina');
			expect(opened).toEqual(['https://www.google.com/device']);
			expect(m.contentEl.querySelector('.ambraia-login-btn')!.classList.contains('ambraia-hidden')).toBe(true);
			for (let i = 0; i < 400 && step(m) === 'connect'; i++) await new Promise((r) => setTimeout(r, 10));
			expect(step(m)).toBe('folder');
			expect(m.creds).toMatchObject({ provider: 'gdrive', clientId: 'pub.apps.googleusercontent.com', refreshToken: 'RT-1' });
			expect(bodies[0]).toContain('scope=https');
			m.close();
		} finally {
			delete BUILTIN_APPS.gdrive;
			Object.assign(Platform, { isDesktopApp: true, isMobile: false });
			window.open = open;
			net.handler = null;
		}
	}, 15000);

	it('own app (no built-in): fields + guide, code pasted from Dropbox is exchanged', async () => {
		const { net } = await obs();
		const open = window.open;
		window.open = (() => null) as any;
		net.handler = async (req: any) => {
			expect(req.url).toBe('https://api.dropboxapi.com/oauth2/token');
			expect(String(req.body)).toContain('code=PASTED');
			expect(String(req.body)).toContain('code_verifier=');
			return { status: 200, json: { access_token: 'a', refresh_token: 'dbx-r', expires_in: 14400 } };
		};
		try {
			const { app, plugin } = await device(new FakeDrive('probe'));
			const m: any = new setupModal.SetupModal(app, plugin);
			m.open();
			([...m.contentEl.querySelectorAll('.ambraia-provider')][1] as HTMLElement).click();
			await tick();
			expect(m.contentEl.querySelector('.ambraia-help-btn')).toBeTruthy();
			const login = m.contentEl.querySelector('.ambraia-login-btn') as HTMLButtonElement;
			login.click();
			await tick();
			expect(m.contentEl.querySelector('.ambraia-setup-status')!.textContent).toContain('Compila');
			type(settingInput(m.contentEl, 'App key'), ' my-key ');
			login.click();
			await tick();
			const ta = m.contentEl.querySelector('.ambraia-auth-box textarea') as HTMLTextAreaElement;
			ta.value = 'PASTED';
			await click(m.contentEl, 'Conferma');
			for (let i = 0; i < 100 && step(m) === 'connect'; i++) await new Promise((r) => setTimeout(r, 10));
			expect(step(m)).toBe('folder');
			expect(m.creds).toMatchObject({ provider: 'dropbox', clientId: 'my-key', refreshToken: 'dbx-r' });
			m.close();
		} finally {
			window.open = open;
			net.handler = null;
		}
	});

	it('one-time 5-min link: new device receives config via PairRedeemModal & unlocks with master key', async () => {
		const { net } = await obs();
		const topics = new Map<string, string[]>();
		net.handler = async (req: any) => {
			const u = new URL(req.url);
			const parts = u.pathname.split('/').filter(Boolean);
			if (req.method === 'POST') {
				const list = topics.get(parts[0]) ?? [];
				list.push(JSON.stringify({ id: 'm' + (list.length + 1), time: Math.floor(Date.now() / 1000), topic: parts[0], event: 'message', message: String(req.body ?? '') }));
				topics.set(parts[0], list);
				return { status: 200, text: '{}' };
			}
			const list = topics.get(parts[0]) ?? [];
			return { status: 200, text: list.join('\n') };
		};
		try {
			const drive = new FakeDrive('probe');
			const A = await device(drive);
			A.local.put('Nota.md', 'segreta');
			const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
			await am.setupProtected(KEY);
			await A.plugin.sync.idle();
			const pm: any = new setupModal.PairModal(A.app, am);
			pm.open();
			for (let i = 0; i < 300 && !pm.session; i++) await new Promise((r) => setTimeout(r, 10));
			const linkUrl: string = pm.session.url;
			expect(linkUrl).toMatch(/^obsidian:\/\/ambraia-pair\?payload=v2\./);
			expect(pm.contentEl.querySelector('.ambraia-pair-url')!.textContent).toBe(linkUrl);
			expect(pm.contentEl.querySelector('.ambraia-qr-svg')).toBeTruthy();
			expect(pm.contentEl.querySelector('.ambraia-pair-timer')!.textContent).toMatch(/\d\d:\d\d/);

			const B = await device(drive);
			const { PairRedeemModal } = await import('../src/sync/modals');
			const rm: any = new PairRedeemModal(B.app, B.plugin.sync, linkUrl);
			rm.open();
			// Wait until A's poller picks up B's HELLO and posts the GRANT and B prompts for the Master Key
			for (let i = 0; i < 300 && !rm.contentEl.querySelector('input'); i++) {
				await pm.session?.pollOnce?.();
				await new Promise((r) => setTimeout(r, 20));
			}
			expect(pm.session.consumed).toBe(true);
			expect(rm.contentEl.textContent).toContain('Inserisci la tua chiave principale');
			type(settingInput(rm.contentEl, 'Chiave principale'), 'chiave sbagliata 123!');
			await click(rm.contentEl, 'Ripristina sincronizzazione');
			expect(rm.contentEl.querySelector('.ambraia-setup-status')!.textContent).toContain('non corretta');
			type(settingInput(rm.contentEl, 'Chiave principale'), KEY);
			await click(rm.contentEl, 'Ripristina sincronizzazione');
			await B.plugin.sync.idle();
			await B.plugin.sync.syncNow(true);
			await B.plugin.sync.idle();
			const bm = B.plugin.sync.managers[0];
			expect(bm.folder).toBe('Vault');
			expect(bm.t.protected).toBe(true);
			expect(bm.t.protectedLocked).toBe(true);
			expect(bm.unlocked).toBe(true);
			expect(new TextDecoder().decode(await B.local.read('Nota.md'))).toBe('segreta');
			rm.close();
			pm.close();

			// Same link is now consumed/closed and cannot be decrypted or applied by a third device
			const C = await device(drive);
			const { parsePairPayload, PairRedeemSession } = await import('../src/sync/pairLink');
			const rs = new PairRedeemSession(C.plugin.sync, parsePairPayload(linkUrl)!);
			let fetched = false;
			try {
				await rs.fetchGrant({ maxWaitMs: 120, pollEveryMs: 30 });
				fetched = true;
			} catch {
				/* timeout is valid too */
			}
			if (fetched) await expect(rs.unlockAndApply(KEY)).rejects.toThrow();
			expect(C.plugin.sync.managers.length).toBe(0);
			rs.wipe();
		} finally {
			net.handler = null;
		}
	}, 40_000);

	it('closing the link window invalidates the pairing session', async () => {
		const { net } = await obs();
		const topics = new Map<string, string[]>();
		net.handler = async (req: any) => {
			const u = new URL(req.url);
			const parts = u.pathname.split('/').filter(Boolean);
			if (req.method === 'POST') {
				const list = topics.get(parts[0]) ?? [];
				list.push(JSON.stringify({ id: 'm' + (list.length + 1), time: Math.floor(Date.now() / 1000), topic: parts[0], event: 'message', message: String(req.body ?? '') }));
				topics.set(parts[0], list);
				return { status: 200, text: '{}' };
			}
			return { status: 200, text: (topics.get(parts[0]) ?? []).join('\n') };
		};
		try {
			const drive = new FakeDrive('probe');
			const A = await device(drive);
			const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
			const pm: any = new setupModal.PairModal(A.app, am);
			pm.open();
			for (let i = 0; i < 300 && !pm.session; i++) await new Promise((r) => setTimeout(r, 10));
			const linkUrl: string = pm.session.url;
			pm.close();
			await tick();
			const B = await device(drive);
			const { parsePairPayload, PairRedeemSession } = await import('../src/sync/pairLink');
			const rs = new PairRedeemSession(B.plugin.sync, parsePairPayload(linkUrl)!);
			await expect(rs.fetchGrant({ maxWaitMs: 120, pollEveryMs: 30 })).rejects.toThrow(/grant-timeout/);
			rs.wipe();
		} finally {
			net.handler = null;
		}
	});

	it('device list: a device can be disconnected or erased remotely', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		B.local.put('Locale.md', 'x');
		const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		const bm = await B.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r2' });
		await am.beat(true);
		// B is in A's circle (as after pairing): it shares the circle key
		for (const [k, v] of (A.app as any).secrets as Map<string, string>) if (k === 'ambraia-circle') (B.app as any).secrets.set(k, v);
		await bm.beat(true);
		const reg = (await am.registry())!;
		const list = await reg.list(deviceIdOf(A));
		expect(list.length).toBe(2);
		const { deviceId } = await import('../src/sync/devices');
		const bid = deviceId(B.app as any);
		expect(list.some((e: any) => e.info.id === bid)).toBe(true);
		await reg.send(bid, 'disconnect', { id: deviceId(A.app as any), name: 'A' });
		expect((await reg.list(deviceIdOf(A))).find((e: any) => e.info.id === bid)?.pending).toBe('disconnect');
		await bm.beat(true);
		expect(B.plugin.sync.managers.length).toBe(0);
		expect(B.plugin.settings.syncTargets.length).toBe(0);
		expect((await reg.list(deviceIdOf(A))).some((e: any) => e.info.id === bid)).toBe(false);
	});

	it('settings synced from another device keep this device’s sync switches', async () => {
		const { app, plugin } = await device(new FakeDrive('probe'));
		const mine = await plugin.sync.add({ provider: 'dropbox', folder: 'Mine', enabled: true });
		plugin.loadData = async () => ({ ...plugin.settings, syncTargets: [{ ...mine.t, folder: 'Other', enabled: false }], language: 'en', pinned: ['Home.md'] });
		const ref = plugin.settings;
		await plugin.onExternalSettingsChange();
		expect(plugin.settings).toBe(ref);
		expect(plugin.settings).toMatchObject({ language: 'en', pinned: ['Home.md'] });
		expect(plugin.settings.syncTargets[0]).toBe(mine.t);
		expect(mine.t).toMatchObject({ folder: 'Mine', enabled: true });
		void app;
	});
});

describe('several cloud services', () => {
	it('adding a second service: the wizard offers the shared master key and checks it', async () => {
		const one = new FakeDrive('probe');
		const two = new FakeDrive('probe');
		const A = await device(one);
		A.plugin.sync.remoteFactory = (c: any, folder: string) => (c.provider === 'pcloud' ? one : two).api(folder);
		A.local.put('Nota.md', 'testo');
		const first = await A.plugin.sync.add({ provider: 'pcloud', folder: 'Uno', enabled: true }, { provider: 'pcloud', clientId: 'id', clientSecret: 's', accessToken: 't' });
		A.plugin.sync.settingsChanged();
		await first.setupProtected(KEY);
		await A.plugin.sync.idle();

		const m: any = new setupModal.SetupModal(A.app, A.plugin);
		m.open();
		expect(m.titleEl.textContent).toBe('Aggiungi un servizio cloud');
		expect(m.contentEl.textContent).toContain('Già attivi: pCloud');
		m.provider = 'dropbox';
		m.creds = { provider: 'dropbox', clientId: 'key', refreshToken: 'refresh' };
		m.go('folder');
		type(settingInput(m.contentEl, 'Cartella nel cloud'), 'Due');
		await click(m.contentEl, 'Continua');
		expect(step(m)).toBe('encrypt');
		expect(A.plugin.sync.managers.length).toBe(2);
		expect(m.contentEl.textContent).toContain('Stessa chiave principale degli altri servizi');
		type(settingInput(m.contentEl, 'Chiave principale condivisa'), 'una chiave diversa e lunga 99!');
		await click(m.contentEl, 'Attiva sincronizzazione');
		expect(m.contentEl.querySelector('.ambraia-setup-status')!.textContent).toContain('non coincide');
		type(settingInput(m.contentEl, 'Chiave principale condivisa'), KEY);
		await click(m.contentEl, 'Attiva sincronizzazione');
		expect(step(m)).toBe('done');
		const second = A.plugin.sync.managers[1];
		await second.idle();
		expect(second.t).toMatchObject({ provider: 'dropbox', folder: 'Due', protected: true, protectedLocked: true, sharedKey: true, enabled: true });
		expect(m.contentEl.textContent).toContain('Servizi attivi insieme');
		m.close();
		await A.plugin.sync.syncNow();
		await A.plugin.sync.idle();
		const stored = [...two.files.values()].filter((f: any) => f.data && !f.root && !two.isTrashed(f.id)) as any[];
		expect(stored.some((f) => f.name === KEYFILE_V2)).toBe(true);
		expect(stored.length).toBeGreaterThan(1);
		for (const f of stored) {
			expect(f.name).not.toContain('Nota');
			if (f.name !== KEYFILE_V2) expect(new TextDecoder().decode(f.data)).not.toContain('testo');
		}
	});
});

const deviceIdOf = (d: { app: unknown }) => (globalThis as any).__ambraiaDeviceId(d.app);

describe('devices without roles', () => {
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

	/** Real pairing through 5-min 1-click link: A generates link, B redeems via relay. */
	async function pair(_drive: FakeDrive, inviter: any, newcomer: { app: any; plugin: any }) {
		const { createOneTimePairLink, parsePairPayload, PairRedeemSession } = await import('../src/sync/pairLink');
		const transport = memRelay();
		const session = await createOneTimePairLink(inviter.hub, { transport });
		const parsed = parsePairPayload(session.url)!;
		const redeem = new PairRedeemSession(newcomer.plugin.sync, parsed, transport);
		const grantPromise = redeem.fetchGrant({ timeoutMs: 2000, intervalMs: 10 });
		for (let i = 0; i < 40 && !session.consumed; i++) {
			await session.pollOnce();
			await new Promise((r) => setTimeout(r, 10));
		}
		await grantPromise;
		const secret = session.pin ?? KEY;
		await redeem.unlockAndApply(secret);
		session.close();
		redeem.wipe();
		await newcomer.plugin.sync.idle();
		return newcomer.plugin.sync.managers[0];
	}

	it('every device can link devices and remove any other one, the first one too', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		const C = await device(drive);
		const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		await am.beat(true);
		const bm = await pair(drive, am, B);
		await bm.beat(true);
		// B (not the first device) links C: no owner or administrator is needed
		const cm = await pair(drive, bm, C);
		await cm.beat(true);
		await am.beat(true);
		const regA = (await am.registry())!;
		const listA = await regA.list(deviceIdOf(A));
		expect(listA.length).toBe(3);
		expect(listA.every((e: any) => e.trusted)).toBe(true);
		// C removes A, the first device
		const regC = (await cm.registry())!;
		await regC.send(deviceIdOf(A), 'disconnect', { id: deviceIdOf(C), name: 'C' });
		expect((await regC.list(deviceIdOf(C))).find((e: any) => e.info.id === deviceIdOf(A))?.pending).toBe('disconnect');
		await am.beat(true);
		expect(A.plugin.sync.managers.length).toBe(0);
		// B learns that A is gone: a command forged by the removed A using HMAC-SHA-512 is ignored everywhere
		const regB = (await bm.registry())!;
		const listB = await regB.list(deviceIdOf(B));
		expect(listB.some((e: any) => e.info.id === deviceIdOf(A))).toBe(false);
		const { signHmac512, hkdfSha512, sealWithKey, keyedTag } = await import('../src/sync/crypto');
		const key = (regB as any).key as Uint8Array;
		const ak = await hkdfSha512(key, new Uint8Array(0), 'ambraia:v2:circle-auth', 32);
		const body = { target: deviceIdOf(B), action: 'wipe', from: { id: deviceIdOf(A), name: 'A' }, at: Date.now() };
		const name = `x${await keyedTag(key, `command:${deviceIdOf(B)}`)}.bin`;
		const root = await (regB as any).remote.findRoot();
		const forged = { t: 'command', d: { ...body, sig: await signHmac512(ak, body) } };
		await (regB as any).remote.upload(name, root.id, new TextEncoder().encode(JSON.stringify(await sealWithKey(key, forged, name))).buffer);
		expect(await regB.commandFor(deviceIdOf(B))).toBeNull();
		await bm.beat(true);
		expect(B.plugin.sync.managers.length).toBe(1);
	}, 30_000);

	it('shared links travel signed in the device list; records written by other keys are ignored', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		await am.beat(true);
		const bm = await pair(drive, am, B);
		await bm.beat(true);
		await am.beat(true);
		await A.plugin.shares.store.load();
		await B.plugin.shares.store.load();
		const r = await A.plugin.shares.store.create('n.md', 'n', { expires: null, profiles: [{ label: 'L', canEdit: false, maxUses: null, expires: null, password: '' }] });
		await am.beat(true);
		await bm.beat(true);
		expect(B.plugin.shares.store.get(r.id)?.secret).toBe(r.secret);
		// a new service set up on B sees which folder the other devices of the chain use on that provider
		const chain = await bm.chainFolders.call({ hub: B.plugin.sync, app: B.app } as any, 'dropbox');
		expect([...chain.entries()].some(([f, who]) => f === 'Vault' && who.length === 1)).toBe(true);
		// B revokes it: A learns it
		B.plugin.shares.store.revoke(r.id);
		await bm.beat(true);
		await am.beat(true);
		expect(A.plugin.shares.store.get(r.id)?.revoked).toBe(true);
		// a record written with the circle key but forged HMAC by an unknown key is ignored
		const { signHmac512, sealWithKey, keyedTag, randomKey } = await import('../src/sync/crypto');
		const regB = (await bm.registry())!;
		const key = (regB as any).key as Uint8Array;
		const fake = { ...r, id: 'f'.repeat(16), path: 'secret.md', revoked: false, updated: Date.now() };
		const name = `x${await keyedTag(key, `share:${fake.id}`)}.bin`;
		const root = await (regB as any).remote.findRoot();
		const wrongAuth = randomKey();
		const rec = { t: 'share', d: fake, by: 'intruder', sig: await signHmac512(wrongAuth, { id: fake.id, d: fake }) };
		await (regB as any).remote.upload(name, root.id, new TextEncoder().encode(JSON.stringify(await sealWithKey(key, rec, name))).buffer);
		expect((await regB.readShares()).some((x: any) => x.id === fake.id)).toBe(false);
		await bm.beat(true);
		expect(B.plugin.shares.store.get(fake.id)).toBeNull();
	}, 30_000);

	it('a removal can be withdrawn before it runs, and a device of an unknown chain is not trusted', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		const X = await device(drive);
		const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		await am.beat(true);
		const bm = await pair(drive, am, B);
		await bm.beat(true);
		const regA = (await am.registry())!;
		await regA.send(deviceIdOf(B), 'wipe', { id: deviceIdOf(A), name: 'A' });
		await regA.cancel(deviceIdOf(B), { id: deviceIdOf(A), name: 'A' });
		await bm.beat(true);
		expect(B.plugin.sync.managers.length).toBe(1);
		expect((await regA.list(deviceIdOf(A))).find((e: any) => e.info.id === deviceIdOf(B))?.pending).toBeNull();
		// X steals the circle key (not a pairing): it shows up as not verified and cannot send commands
		const xm = await X.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'rx' });
		(X.app as any).secrets.set('ambraia-circle', (A.app as any).secrets.get('ambraia-circle'));
		(X.app as any).secrets.set('ambraia-circle-trust', JSON.stringify({ v: 1, members: {}, revoked: {}, restored: {} }));
		await xm.beat(true);
		const entry = (await regA.list(deviceIdOf(A))).find((e: any) => e.info.id === deviceIdOf(X));
		expect(entry?.trusted).toBe(false);
		const regX = (await xm.registry())!;
		await regX.send(deviceIdOf(A), 'wipe', { id: deviceIdOf(X), name: 'X' });
		await am.beat(true);
		expect(A.plugin.sync.managers.length).toBe(1);
	}, 30_000);

	it('a device removed earlier can be linked again with a new link', async () => {
		const drive = new FakeDrive('probe');
		const A = await device(drive);
		const B = await device(drive);
		const am = await A.plugin.sync.add({ provider: 'dropbox', folder: 'Vault', enabled: true }, { provider: 'dropbox', clientId: 'k', refreshToken: 'r' });
		await am.beat(true);
		let bm = await pair(drive, am, B);
		await bm.beat(true);
		const regA = (await am.registry())!;
		await regA.send(deviceIdOf(B), 'disconnect', { id: deviceIdOf(A), name: 'A' });
		await bm.beat(true);
		expect(B.plugin.sync.managers.length).toBe(0);
		bm = await pair(drive, am, B);
		await bm.beat(true);
		expect(B.plugin.sync.managers.length).toBe(1);
		const e = (await regA.list(deviceIdOf(A))).find((x: any) => x.info.id === deviceIdOf(B));
		expect(e?.trusted).toBe(true);
		expect(e?.pending).toBeNull();
	}, 30_000);
});

describe('control folder inside the vault folder (1.0.1)', () => {
	it('pairing and device list live in <folder>/.ambraia; the 1.0.0 list is moved there', async () => {
		const { pairFolder, devicesFolder, legacyDevicesFolder, moveLegacyRegistry, isControlPath } = await import('../src/sync/devices');
		expect(pairFolder('Vault')).toBe('Vault/.ambraia/pairing');
		expect(await devicesFolder('Lavoro/Note')).toBe('Lavoro/Note/.ambraia/devices');
		expect(isControlPath('Vault/.ambraia/pairing')).toBe(true);
		expect(isControlPath('Vault')).toBe(false);
		const drive = new FakeDrive('probe');
		const old: any = drive.api(await legacyDevicesFolder('Vault'));
		const root = await old.createRoot();
		await old.upload('x0123456789abcdef0123.bin', root.id, new TextEncoder().encode('rec').buffer);
		const dest: any = drive.api(await devicesFolder('Vault'));
		expect(await moveLegacyRegistry(old, dest)).toBe(true);
		const nr = await dest.findRoot();
		const files = (await dest.listAll(nr.id)).filter((f: any) => !f.isFolder);
		expect(files.map((f: any) => f.name)).toEqual(['x0123456789abcdef0123.bin']);
		expect(await old.findRoot()).toBeNull();
	});
});
