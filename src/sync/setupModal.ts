import { keyAcknowledgement } from '../safety';
import { App, Modal, Notice, Platform, Setting, setIcon } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { createPkce, parseRedirect, startLoopback, waitListening, Loopback } from './oauth';
import { authUrl, Credentials, DeviceAuth, devicePoll, deviceStart, exchangeCode, GOOGLE_MOBILE_REDIRECT, MS_MOBILE_REDIRECT, PROVIDERS, ProviderId, providerMeta, supportsDevice } from './providers';
import { builtinApp } from './apps';
import { AuthError } from './engine';
import { isDesktopFs, suggestFolders } from './providers/localFolder';
import { defaultFolder, obsidianHttp, SyncManager } from './manager';
import { generateMasterKey, KeyfileV2, MIN_STRENGTH, strength, WrongKeyError } from './crypto';
import { brandBadge } from '../ui/brands';
import { isControlPath } from './devices';
import { cleanPath } from './http';
import { helpButton, link } from './help';
import { createOneTimePairLink, PairLinkSession } from './pairLink';
import { CloudFolderPickerModal, PairRedeemModal } from './modals';
import { renderQrSvg } from './qr';
import { copyToClipboard } from '../ui/util';
import { tx } from '../i18n';

type Step = 'choose' | 'link' | 'connect' | 'folder' | 'encrypt' | 'done' | 'reauth-warn';
export type SetupMode = 'new' | 'pair' | 'reauth';
type HelpStep = string | ((li: HTMLElement) => void);

const withLink =
	(before: string, text: string, href: string, after: string): HelpStep =>
	(li) => {
		li.appendText(before);
		link(li, text, href);
		li.appendText(after);
	};

function tutorial(p: ProviderId): HelpStep[] {
	switch (p) {
		case 'gdrive':
			return [
				withLink(tx('Apri '), 'Google Auth Platform', 'https://console.cloud.google.com/auth/overview', tx(', crea un progetto (es. "Ambraia") e premi "Get started": nome app, tua email, pubblico "External".')),
				withLink(tx('Attiva '), 'Google Drive API', 'https://console.cloud.google.com/apis/library/drive.googleapis.com', tx(' (pulsante "Enable").')),
				withLink(tx('In '), 'Audience', 'https://console.cloud.google.com/auth/audience', tx(' premi "Publish app": in modalità "Testing" Google scollega l’accesso ogni 7 giorni.')),
				withLink(tx('In '), 'Clients → Create client', 'https://console.cloud.google.com/auth/clients/create', tx(' scegli "TVs and Limited Input devices" (funziona su computer e telefoni; "Desktop app" va bene solo su computer), premi "Create" e copia qui Client ID e Client secret.')),
				tx('Ambraia usa solo il permesso "drive.file": vede soltanto i file che crea, non il resto del tuo Drive.'),
			];
		case 'dropbox':
			return [
				withLink(tx('Apri '), 'Dropbox App Console', 'https://www.dropbox.com/developers/apps/create', tx(' e crea un’app: "Scoped access" → "App folder" → un nome qualsiasi.')),
				tx('Nella scheda "Permissions" spunta files.metadata.read, files.content.read e files.content.write, poi premi "Submit".'),
				tx('Nella scheda "Settings" copia la "App key" e incollala qui. Il secret non serve.'),
				tx('I file finiranno in Dropbox → Apps → <nome app> → cartella scelta.'),
			];
		case 'onedrive':
			return [
				withLink(tx('Apri '), 'Microsoft Entra → App registrations', 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade', tx(' e premi "New registration".')),
				tx('Nome a piacere; tipo di account: "Accounts in any organizational directory and personal Microsoft accounts".'),
				tx('In "Authentication" → "Add a platform" → "Mobile and desktop applications": spunta l’indirizzo che termina con "nativeclient" e aggiungi anche http://localhost.'),
				tx('Sempre in "Authentication" imposta "Allow public client flows" su "Yes" e salva.'),
				tx('Dalla pagina "Overview" copia "Application (client) ID" e incollalo qui.'),
			];
		case 'pcloud':
			return [
				withLink(tx('Apri '), 'pCloud My applications', 'https://docs.pcloud.com/my_apps/', tx(' (accedi con il tuo account) e crea una nuova app.')),
				tx('Concedi i permessi di lettura e modifica dei file.'),
				tx('Copia "Client ID" e "Client secret" e incollali qui. Non serve un indirizzo di reindirizzamento.'),
			];
		case 'mega':
			return [
				withLink(tx('Installa '), tx('l’app desktop di MEGA'), 'https://mega.io/desktop', tx(' e accedi.')),
				tx('Verifica che una cartella del computer sia sincronizzata con MEGA (di solito "MEGA" o "MEGAsync" nella tua cartella utente).'),
				tx('Scegli qui quella cartella: Ambraia scrive al suo interno e l’app di MEGA la carica nel cloud, con la sua cifratura.'),
			];
		default:
			return [
				withLink(tx('Installa '), tx('l’app desktop di Proton Drive'), 'https://proton.me/drive/download', tx(' (Windows o macOS) e accedi.')),
				tx('Trova la cartella "Proton Drive" (su Windows dentro "My files", su macOS in Finder → Posizioni).'),
				tx('Scegli qui quella cartella: Ambraia scrive al suo interno e l’app di Proton la carica nel cloud, con la sua cifratura.'),
			];
	}
}

function scopeNote(p: ProviderId): string {
	if (p === 'gdrive') return tx('Ambraia usa solo il permesso "drive.file": vede soltanto i file che crea, non il resto del tuo Drive.');
	if (p === 'dropbox') return tx('Ambraia lavora solo nella sua cartella Dropbox → Apps.');
	if (p === 'onedrive') return tx('Ambraia legge e scrive solo nella cartella che scegli al passo successivo.');
	return tx('Ambraia legge e scrive solo nella cartella che scegli al passo successivo.');
}

function authMessage(e: unknown): string {
	const m = (e as Error)?.message ?? String(e);
	if (m === 'access_denied') return tx('Accesso negato. Riprova e premi "Consenti".');
	if (m === 'expired') return tx('Il codice è scaduto: premi di nuovo "Accedi".');
	if (m === 'timeout') return tx('Tempo scaduto: premi di nuovo "Accedi".');
	return tx('Errore: {0}', m);
}

const STRENGTH = () => [tx('molto debole'), tx('debole'), tx('discreta'), tx('buona'), tx('ottima')];

export class SetupModal extends Modal {
	private step: Step = 'choose';
	private provider: ProviderId;
	private clientId = '';
	private clientSecret = '';
	private folder: string;
	private localBase: string;
	private creds: Credentials | null = null;
	private account = '';
	private loopback: Loopback | null = null;
	private useOwnApp = false;
	private loginEl: HTMLElement | null = null;
	private authRun = 0;
	private isOpen = false;
	private remote: { keyfile: KeyfileV2 | null; legacy: boolean; hasFiles: boolean } | null = null;
	private mgr: SyncManager;
	private isNew: boolean;

	constructor(
		app: App,
		private plugin: AmbraiaPlugin,
		existing?: SyncManager,
		private mode: SetupMode = 'new',
	) {
		super(app);
		this.isNew = !existing;
		const used = new Set(plugin.sync.managers.map((m) => m.provider));
		const mgr = (this.mgr = existing ?? plugin.sync.draft(PROVIDERS.find((p) => !used.has(p.id))?.id ?? 'gdrive'));
		this.provider = mgr.provider;
		const c = mgr.credentials;
		if (c) {
			this.clientId = c.clientId ?? '';
			this.clientSecret = c.clientSecret ?? '';
		}
		this.folder = mgr.t.folder || defaultFolder(app.vault.getName());
		this.localBase = mgr.localBase;
		if (mode === 'pair') this.step = existing ? 'connect' : 'link';
		else if (mode === 'reauth' && existing) this.step = 'connect';
	}

	onOpen() {
		this.isOpen = true;
		this.modalEl.addClass('ambraia-setup');
		this.render();
	}

	onClose() {
		this.isOpen = false;
		this.authRun++;
		this.loopback?.close();
		this.contentEl.empty();
	}

	private go(s: Step) {
		this.authRun++;
		this.step = s;
		this.render();
	}

	private render() {
		const el = this.contentEl;
		el.empty();
		this.titleEl.setText(
			this.mode === 'reauth'
				? tx('Accedi di nuovo a {0}', providerMeta(this.provider).name)
				: this.step === 'choose' || this.step === 'link'
					? this.isNew && this.plugin.sync.managers.length
						? tx('Aggiungi un servizio cloud')
						: tx('Sincronizzazione nel cloud')
					: providerMeta(this.provider).name,
		);
		const steps: Step[] = this.mode === 'reauth' ? [] : ['connect', 'folder', 'encrypt', 'done'];
		const i = steps.indexOf(this.step);
		if (i >= 0) {
			const bar = el.createDiv({ cls: 'ambraia-steps-bar' });
			for (let k = 0; k < steps.length; k++) bar.createDiv({ cls: 'ambraia-steps-dot' + (k <= i ? ' is-done' : '') });
		}
		if (this.step === 'choose') return this.renderChoose(el);
		if (this.step === 'link') return this.renderLink(el);
		if (this.step === 'connect') return this.renderConnect(el);
		if (this.step === 'reauth-warn') return this.renderReauthWarn(el);
		if (this.step === 'folder') return this.renderFolder(el);
		if (this.step === 'encrypt') return void this.renderEncrypt(el);
		return void this.renderDone(el);
	}

	private buttons(el: HTMLElement, back: Step | null, next: string, onNext: (btn: HTMLButtonElement) => void | Promise<void>) {
		const row = el.createDiv({ cls: 'modal-button-container' });
		if (back) row.createEl('button', { text: tx('Indietro') }).onclick = () => this.go(back);
		const btn = row.createEl('button', { text: next, cls: 'mod-cta' });
		btn.onclick = async () => {
			if (btn.disabled) return;
			btn.disabled = true;
			try {
				await onNext(btn);
			} finally {
				btn.disabled = false;
			}
		};
		return btn;
	}

	// ---------------------------------------------------------------- 1. choose

	private renderChoose(el: HTMLElement) {
		el.createEl('p', { text: tx('Scegli dove salvare le note. Funziona tra computer, iPhone e Android; i dati vanno direttamente dal dispositivo al cloud, senza server intermedi.') });
		const active = this.plugin.sync.managers.filter((m) => m !== this.mgr);
		if (this.isNew && active.length) {
			el.createEl('p', {
				cls: 'setting-item-description',
				text: tx('Già attivi: {0}. Il nuovo servizio si aggiunge a questi: il vault resta sincronizzato con tutti contemporaneamente.', active.map((m) => m.label).join(', ')),
			});
		}
		const linkCard = el.createDiv({ cls: 'ambraia-choice is-primary' });
		setIcon(linkCard.createDiv({ cls: 'ambraia-choice-icon' }), 'smartphone');
		const lt = linkCard.createDiv();
		lt.createDiv({ cls: 'ambraia-choice-title', text: tx('Ho già Ambraia su un altro dispositivo') });
		lt.createDiv({ cls: 'ambraia-choice-desc', text: tx('Apri il link monouso generato sull’altro dispositivo o incolla il codice di emergenza: tutto si configura in automatico.') });
		linkCard.onclick = () => this.go('link');
		el.createDiv({ cls: 'ambraia-choice-sep', text: tx('Oppure configura un nuovo servizio') });
		this.providerGrid(el, active);
	}

	private providerGrid(el: HTMLElement, active: SyncManager[]) {
		const grid = el.createDiv({ cls: 'ambraia-provider-grid' });
		const desktop = isDesktopFs();
		for (const p of PROVIDERS) {
			const off = p.flow === 'folder' && !desktop;
			const c = grid.createDiv({ cls: 'ambraia-provider' + (off ? ' is-disabled' : '') });
			c.setCssProps({ '--ambraia-provider': p.color });
			brandBadge(c, p.id, p.name, p.color, 'ambraia-provider-mark');
			c.createDiv({ cls: 'ambraia-provider-name', text: p.name });
			c.createDiv({ cls: 'ambraia-provider-desc', text: p.flow === 'folder' ? (off ? tx('Solo su computer') : tx('Tramite app desktop')) : tx('Accesso diretto') });
			if (active.some((m) => m.provider === p.id)) c.createDiv({ cls: 'ambraia-provider-desc mod-active', text: tx('già attivo') });
			if (!off) {
				c.onclick = () => {
					this.provider = p.id;
					if (this.isNew) this.mgr.t.provider = p.id;
					if (this.mgr.credentials?.provider !== p.id) this.clientId = this.clientSecret = '';
					this.go('connect');
				};
			}
		}
	}

	// ---------------------------------------------------------------- link via 5-min URL or code

	private renderLink(el: HTMLElement) {
		el.createEl('p', {
			text: tx('Sull’altro dispositivo genera il link monouso da Impostazioni → Ambraia → Sincronizzazione → “Collega un dispositivo”, poi aprilo qui oppure incolla il link/codice di emergenza qui sotto.'),
		});
		let raw = '';
		const s = new Setting(el).setName(tx('Link o codice')).addText((t) => {
			t.setPlaceholder('obsidian://ambraia-pair?payload=v2...');
			t.onChange((v) => (raw = v));
			t.inputEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && raw.trim()) openRedeem();
			});
			window.setTimeout(() => t.inputEl.focus(), 50);
		});
		s.settingEl.addClass('ambraia-wide');
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		const openRedeem = () => {
			if (!raw.trim()) {
				status.setText(tx('Incolla prima il link o il codice.'));
				return;
			}
			const payload = raw.trim();
			this.close();
			new PairRedeemModal(this.app, this.plugin.sync, payload).open();
		};
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Indietro') }).onclick = () => this.go('choose');
		row.createEl('button', { text: tx('Continua'), cls: 'mod-cta' }).onclick = openRedeem;
	}

	private renderReauthWarn(el: HTMLElement) {
		el.createEl('p', { text: tx('Con questo accesso la cartella “{0}” non è visibile. Succede se hai usato un’altra app o un altro progetto (per esempio un nuovo Client ID di Google): ogni app vede solo i file che ha creato.', this.mgr.folder) });
		el.createEl('p', { cls: 'setting-item-description', text: tx('Se continui, la sincronizzazione resta in pausa finché non usi “Riallinea da zero”, che ricarica le note di questo dispositivo in una nuova cartella. Nessun file viene eliminato.') });
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Indietro') }).onclick = () => this.go('connect');
		row.createEl('button', { cls: 'mod-cta', text: tx('Continua') }).onclick = async () => {
			if (this.creds) await this.mgr.reauthenticate(this.creds);
			new Notice(tx('Accesso rinnovato.'));
			this.close();
		};
	}

	private async afterSignIn(creds: Credentials) {
		this.creds = creds;
		if (this.mode === 'reauth') {
			if (creds.provider === 'mega' || creds.provider === 'proton') this.mgr.setLocalBase(this.localBase);
			const root = await this.mgr
				.controlRemote(this.mgr.folder, creds)
				.findRoot()
				.catch(() => null);
			if (!root && this.mgr.state.lastSync) return this.go('reauth-warn');
			await this.mgr.reauthenticate(creds);
			new Notice(tx('Accesso a {0} rinnovato: la sincronizzazione riprende con le stesse impostazioni.', this.mgr.providerName));
			this.close();
			return;
		}
		this.go('folder');
	}

	// ---------------------------------------------------------------- 2. connect

	private renderConnect(el: HTMLElement) {
		const meta = providerMeta(this.provider);
		const builtin = builtinApp(this.provider);
		const own = !builtin || this.useOwnApp;
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		if (meta.flow === 'folder') {
			const intro = el.createDiv({ cls: 'ambraia-help-row' });
			intro.createSpan({ text: tx('{0} cifra i dati sul tuo computer con la sua app desktop: Ambraia usa la cartella sincronizzata da quell’app.', meta.name) });
			helpButton(intro, tx('Come configurare {0}', meta.name), tutorial(this.provider));
			el.append(status);
			return this.renderLocalFolder(el, status);
		}
		if (this.mode === 'reauth') el.createEl('p', { text: tx('L’accesso a {0} è scaduto o è stato revocato. Accedi di nuovo: cartella, cifratura e impostazioni restano invariate.', meta.name) });
		if (!own) {
			if (this.mode === 'new') el.createEl('p', { text: tx('Accedi con il tuo account {0} e consenti l’accesso: non serve altro.', meta.name) });
			el.createEl('p', { cls: 'setting-item-description', text: scopeNote(this.provider) });
		} else if (this.provider === 'gdrive') {
			el.createEl('p', { text: tx('Una volta sola (circa 3 minuti) crei un accesso personale gratuito su Google Cloud:') });
			const ol = el.createEl('ol', { cls: 'ambraia-steps' });
			for (const step of tutorial('gdrive').slice(0, 4)) {
				const li = ol.createEl('li');
				if (typeof step === 'string') li.setText(step);
				else step(li);
			}
			el.createEl('p', { cls: 'setting-item-description', text: scopeNote('gdrive') + ' ' + tx('Puoi anche incollare il file JSON scaricato da Google: Client ID e secret vengono letti da soli.') });
		} else {
			const intro = el.createDiv({ cls: 'ambraia-help-row' });
			intro.createSpan({
				text:
					meta.fields.length > 1
						? tx('Serve una "app" personale gratuita su {0} (una volta sola, circa 3 minuti). Guida passo passo nel pulsante “?”.', meta.name)
						: tx('Serve un ID applicazione personale gratuito di {0} (una volta sola, circa 2 minuti). Guida passo passo nel pulsante “?”.', meta.name),
			});
			helpButton(intro, tx('Come configurare {0}', meta.name), tutorial(this.provider));
		}
		if (own) {
			if (meta.fields.includes('clientId')) {
				new Setting(el).setName(this.provider === 'dropbox' ? 'App key' : this.provider === 'onedrive' ? 'Application (client) ID' : 'Client ID').addText((t) =>
					t
						.setPlaceholder(this.provider === 'gdrive' ? '…apps.googleusercontent.com' : '')
						.setValue(this.clientId)
						.onChange((v) => {
							this.clientId = v.trim();
							if (this.clientId.startsWith('{')) {
								try {
									const j = JSON.parse(this.clientId) as Record<string, { client_id?: string; client_secret?: string }>;
									const c = j.installed ?? j.web ?? Object.values(j)[0];
									if (c?.client_id) {
										this.clientId = c.client_id;
										if (c.client_secret) this.clientSecret = c.client_secret;
										this.render();
									}
								} catch {
									/* still typing */
								}
							}
						}),
				).settingEl.addClass('ambraia-wide');
			}
			if (meta.fields.includes('clientSecret')) {
				new Setting(el).setName('Client secret').addText((t) => {
					t.inputEl.type = 'password';
					t.inputEl.autocomplete = 'off';
					t.setValue(this.clientSecret).onChange((v) => (this.clientSecret = v.trim()));
				}).settingEl.addClass('ambraia-wide');
			}
		}
		el.append(status);
		const login = el.createEl('button', { cls: 'mod-cta ambraia-login-btn', text: tx('Accedi con {0}', meta.name) });
		this.loginEl = login;
		const box = el.createDiv({ cls: 'ambraia-auth-box' });
		login.setCssProps({ '--ambraia-provider': meta.color });
		login.onclick = async () => {
			if (login.disabled) return;
			const keys = own ? { clientId: this.clientId, clientSecret: this.clientSecret || undefined } : builtin;
			const filled = meta.fields.every((f) => (f === 'clientId' ? keys.clientId : keys.clientSecret));
			if (!filled) {
				status.setText(this.provider === 'gdrive' && own ? tx('Inserisci Client ID e Client secret (vedi i passaggi qui sopra).') : tx('Compila i campi richiesti (la guida è nel pulsante “?”).'));
				return;
			}
			if (this.provider === 'gdrive' && !keys.clientId.endsWith('.apps.googleusercontent.com')) {
				status.setText(tx('Il Client ID di Google termina con “.apps.googleusercontent.com”: controlla di averlo copiato per intero.'));
				return;
			}
			login.disabled = true;
			try {
				await this.signIn({ provider: this.provider, clientId: keys.clientId, clientSecret: keys.clientSecret }, status, box);
			} catch (e) {
				status.setText(authMessage(e));
			} finally {
				login.disabled = false;
				login.removeClass('ambraia-hidden');
			}
		};
		if (own && this.provider === 'gdrive') this.renderGoogleAdvanced(el, status);
		if (builtin) {
			const sw = el.createEl('a', { cls: 'ambraia-own-app', text: own ? tx('Usa l’accesso semplice') : tx('Avanzato: usa la tua app'), attr: { href: '#' } });
			sw.onclick = (e) => {
				e.preventDefault();
				this.useOwnApp = !own;
				this.render();
			};
		}
		const row = el.createDiv({ cls: 'modal-button-container' });
		if (this.mode === 'reauth') row.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
		else row.createEl('button', { text: tx('Indietro') }).onclick = () => this.go('choose');
	}

	private async signIn(base: Credentials, status: HTMLElement, box: HTMLElement) {
		const run = ++this.authRun;
		const alive = () => run === this.authRun && this.isOpen;
		const p = base.provider;
		const desktop = Platform.isDesktopApp;
		this.loopback?.close();
		this.loopback = null;
		box.empty();
		const done = async (creds: Credentials) => {
			if (!alive()) return;
			status.setText(tx('Accesso ricevuto, verifico…'));
			this.account = await this.mgr.test(creds);
			await this.afterSignIn(creds);
		};
		if (supportsDevice(p) && (p === 'gdrive' || !desktop)) {
			try {
				status.setText(tx('Preparo l’accesso…'));
				const d = await deviceStart(obsidianHttp, base);
				this.renderDeviceCode(box, d, status);
				const creds = await devicePoll(obsidianHttp, base, d, () => !alive());
				if (creds) await done(creds);
				return;
			} catch (e) {
				if (!(e instanceof AuthError) || e.message !== 'device-unsupported') throw e;
				box.empty();
			}
		}
		const { verifier, challenge, state } = await createPkce();
		if (providerMeta(p).flow === 'loopback' && desktop) {
			try {
				this.loopback = startLoopback((good) => loopbackPage(good), state);
				const port = await waitListening(this.loopback);
				const redirect = p === 'onedrive' ? `http://localhost:${port}` : `http://127.0.0.1:${port}`;
				window.open(authUrl(p, base.clientId ?? '', challenge, state, redirect));
				status.setText(tx('Completa l’accesso nel browser: Ambraia continuerà da solo.'));
				const res = await this.loopback.wait;
				if (res.state !== state) throw new Error(tx('Risposta non valida (state)'));
				status.setText(tx('Accesso ricevuto, verifico…'));
				await done(await exchangeCode(obsidianHttp, base, res.code, verifier, redirect));
			} finally {
				this.loopback?.close();
				this.loopback = null;
			}
			return;
		}
		const redirect = p === 'gdrive' ? GOOGLE_MOBILE_REDIRECT : p === 'onedrive' ? MS_MOBILE_REDIRECT : undefined;
		window.open(authUrl(p, base.clientId ?? '', challenge, state, redirect));
		status.setText('');
		box.createEl('p', {
			text: redirect
				? tx('Dopo aver consentito l’accesso il browser mostrerà una pagina vuota o di errore: è normale. Copia l’indirizzo completo di quella pagina e incollalo qui:')
				: tx('Dopo aver consentito l’accesso, {0} mostra un codice: copialo e torna qui.', providerMeta(p).name),
		});
		const inp = box.createEl('textarea', { cls: 'ambraia-code-input', attr: { rows: '2', spellcheck: 'false', placeholder: redirect ? 'http://…' : tx('Codice') } });
		const row = box.createDiv({ cls: 'ambraia-auth-actions' });
		const submit = async () => {
			const v = inp.value.trim();
			const code = redirect ? parseRedirect(v, state) : (parseRedirect(v) ?? v);
			if (!code) {
				status.setText(tx('Codice o indirizzo non valido.'));
				return;
			}
			ok.disabled = true;
			try {
				status.setText(tx('Accesso ricevuto, verifico…'));
				await done(await exchangeCode(obsidianHttp, base, code, verifier, redirect));
			} catch (e) {
				status.setText(authMessage(e));
				ok.disabled = false;
			}
		};
		row.createEl('button', { text: tx('Incolla') }).onclick = async () => {
			try {
				inp.value = (await navigator.clipboard.readText()).trim();
				if (inp.value) await submit();
			} catch {
				inp.focus();
			}
		};
		const ok = row.createEl('button', { text: tx('Conferma'), cls: 'mod-cta' });
		ok.onclick = submit;
		inp.addEventListener('paste', () => window.setTimeout(() => void (inp.value.trim().length > 8 && !ok.disabled && submit()), 0));
	}

	private renderDeviceCode(box: HTMLElement, d: DeviceAuth, status: HTMLElement) {
		box.empty();
		this.loginEl?.addClass('ambraia-hidden');
		const host = d.verifyUrl.replace(/^https:\/\//, '').replace(/\/$/, '');
		box.createEl('p', { text: tx('Apri {0} e inserisci questo codice (puoi farlo anche da un altro dispositivo):', host) });
		box.createDiv({ cls: 'ambraia-device-code', text: d.userCode });
		const row = box.createDiv({ cls: 'ambraia-auth-actions' });
		const open = row.createEl('button', { cls: 'mod-cta', text: tx('Copia il codice e apri la pagina') });
		open.onclick = async () => {
			await copyToClipboard(d.userCode);
			if (/^https:\/\//i.test(d.verifyUrl)) window.open(d.verifyUrl);
		};
		status.setText(tx('In attesa dell’accesso…'));
	}

	private renderGoogleAdvanced(el: HTMLElement, status: HTMLElement) {
		const d = el.createEl('details', { cls: 'ambraia-settings-details' });
		d.createEl('summary', { text: tx('Avanzato: refresh token esistente') });
		let refresh = '';
		let endpoint = '';
		new Setting(d).setName('Refresh token').addText((t) => {
			t.inputEl.type = 'password';
			t.onChange((v) => (refresh = v.trim()));
		});
		new Setting(d)
			.setName(tx('Endpoint token personalizzato (opzionale)'))
			.setDesc(tx('Riceve {"refresh_token"} e risponde {"access_token","expires_in"}. Solo https.'))
			.addText((t) => t.onChange((v) => (endpoint = v.trim())));
		const b = d.createEl('button', { text: tx('Verifica e continua') });
		b.onclick = async () => {
			if (!refresh || (!endpoint && (!this.clientId || !this.clientSecret)) || (endpoint && !/^https:\/\//.test(endpoint))) {
				status.setText(tx('Servono refresh token e Client ID + secret, oppure un endpoint https.'));
				return;
			}
			const creds: Credentials = { provider: 'gdrive', clientId: this.clientId, clientSecret: this.clientSecret, refreshToken: refresh, tokenEndpoint: endpoint || undefined };
			b.disabled = true;
			status.setText(tx('Verifico…'));
			try {
				this.account = await this.mgr.test(creds);
				await this.afterSignIn(creds);
			} catch (e) {
				status.setText(tx('Errore: {0}', (e as Error).message));
				b.disabled = false;
			}
		};
	}

	private renderLocalFolder(el: HTMLElement, status: HTMLElement) {
		const name = providerMeta(this.provider).name;
		if (!isDesktopFs()) {
			status.setText(tx('{0} è disponibile solo su computer: sui telefoni usa un altro servizio.', name));
			this.buttons(el, 'choose', tx('Indietro'), () => this.go('choose'));
			return;
		}
		let input: HTMLInputElement | null = null;
		const s = new Setting(el)
			.setName(tx('Cartella dell’app {0}', name))
			.setDesc(tx('Incolla il percorso della cartella che l’app desktop mantiene sincronizzata, oppure tocca uno dei suggerimenti qui sotto.'))
			.addText((t) => {
				input = t.inputEl;
				t.setValue(this.localBase).onChange((v) => (this.localBase = v.trim()));
			});
		s.settingEl.addClass('ambraia-wide');
		const sugg = el.createDiv({ cls: 'ambraia-suggest-row' });
		void suggestFolders(this.provider === 'mega' ? 'mega' : 'proton').then((list) => {
			for (const p of list) {
				sugg.createEl('button', { text: p, cls: 'ambraia-chip' }).onclick = () => {
					if (input) input.value = this.localBase = p;
				};
			}
		});
		this.buttons(el, 'choose', tx('Continua'), async () => {
			if (!this.localBase) {
				status.setText(tx('Scegli la cartella.'));
				return;
			}
			try {
				const fs = (window as unknown as { require: (m: string) => typeof import('fs') }).require('fs');
				if (!fs.statSync(this.localBase).isDirectory()) throw new Error();
			} catch {
				status.setText(tx('La cartella non esiste.'));
				return;
			}
			this.account = this.localBase;
			await this.afterSignIn({ provider: this.provider });
		});
	}

	// ---------------------------------------------------------------- 3. folder

	private renderFolder(el: HTMLElement) {
		const name = providerMeta(this.provider).name;
		if (this.account) el.createEl('p', { text: tx('Collegato a {0}.', this.account) });
		const s = new Setting(el)
			.setName(tx('Cartella nel cloud'))
			.setDesc(
				this.provider === 'dropbox'
					? tx('Percorso dentro la cartella dell’app su Dropbox. Usa lo stesso su tutti i dispositivi.')
					: tx('Percorso della cartella su {0} (le sottocartelle si separano con /). Usa lo stesso su tutti i dispositivi.', name),
			)
			.addText((t) => t.setPlaceholder(defaultFolder(this.app.vault.getName())).setValue(this.folder).onChange((v) => (this.folder = v)))
			.addButton((b) =>
				b.setButtonText(tx('Sfoglia…')).onClick(() => {
					const picker = new CloudFolderPickerModal(
						this.app,
						this.mgr,
						this.folder,
						(picked) => {
							this.folder = picked;
							if (input) input.value = picked;
						},
						(p) => {
							if (this.creds && this.mgr.credentials !== this.creds) {
								return this.mgr.saveCredentials(this.creds).then(() => this.mgr.listCloudFolders(p));
							}
							return this.mgr.listCloudFolders(p);
						},
					);
					picker.open();
				}),
			);
		s.settingEl.addClass('ambraia-wide');
		let input: HTMLInputElement | null = s.controlEl.querySelector('input');
		const found = el.createDiv({ cls: 'ambraia-folder-found' });
		let existing: string[] = [];
		void this.folderSuggestions().then(({ list, chain }) => {
			existing = list;
			if (!list.length) return;
			found.createDiv({ cls: 'ambraia-set-group-desc', text: tx('Cartelle già presenti su {0}: scegline una per unire questo dispositivo, senza creare doppioni.', name) });
			const chips = found.createDiv({ cls: 'ambraia-folder-chips' });
			const mark = () => chips.querySelectorAll('.ambraia-folder-chip').forEach((c) => c.toggleClass('is-active', (c as HTMLElement).dataset.folder === cleanPath(this.folder)));
			for (const f of list) {
				const who = chain.get(f);
				const c = chips.createEl('button', { cls: 'ambraia-folder-chip', text: f, attr: { 'data-folder': f } });
				if (who?.length) c.createSpan({ cls: 'ambraia-folder-who', text: ' · ' + tx('usata da {0}', who.join(', ')) });
				c.onclick = () => {
					this.folder = f;
					if (input) input.value = f;
					mark();
				};
			}
			const vault = defaultFolder(this.app.vault.getName()).toLowerCase();
			const pick = [...chain.keys()].find((f) => list.includes(f)) ?? list.find((f) => f.toLowerCase() === vault);
			if (pick && (!this.mgr.t.folder || cleanPath(this.folder) === defaultFolder(this.app.vault.getName()))) {
				this.folder = pick;
				if (input) input.value = pick;
			}
			mark();
		});
		input = s.controlEl.querySelector('input');
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		this.buttons(el, null, tx('Continua'), async () => {
			let f = cleanPath(this.folder);
			const same = existing.find((x) => x.toLowerCase() === f.toLowerCase());
			if (same) f = same;
			if (!f) {
				status.setText(tx('Indica una cartella.'));
				return;
			}
			this.folder = f;
			status.setText(tx('Controllo la cartella…'));
			try {
				// Inspect target folder before adopting/resetting state (#68)
				const prevFolder = this.mgr.t.folder;
				const prevProvider = this.mgr.t.provider;
				this.mgr.t.folder = f;
				this.mgr.t.provider = this.provider;
				this.mgr.clearRemoteCache();
				try {
					if (this.creds?.provider === 'mega' || this.creds?.provider === 'proton') this.mgr.setLocalBase(this.localBase);
					if (this.creds && this.mgr.credentials !== this.creds) await this.mgr.saveCredentials(this.creds);
					this.remote = await this.mgr.inspectRemote();
				} catch (e) {
					this.mgr.t.folder = prevFolder;
					this.mgr.t.provider = prevProvider;
					this.mgr.clearRemoteCache();
					throw e;
				}
				await this.apply();
				this.go('encrypt');
			} catch (e) {
				status.setText(tx('Errore: {0}', (e as Error).message));
			}
		});
	}

	private async folderSuggestions(): Promise<{ list: string[]; chain: Map<string, string[]> }> {
		try {
			if (this.creds && this.mgr.credentials !== this.creds) await this.mgr.saveCredentials(this.creds);
			const [own, chain] = await Promise.all([this.mgr.vaultFolders(), this.mgr.chainFolders(this.provider)]);
			const list = [...new Set([...chain.keys(), ...own].map((f) => cleanPath(f)).filter((f) => !!f && !isControlPath(f)))].sort();
			return { list, chain };
		} catch {
			return { list: [], chain: new Map() };
		}
	}

	private async apply() {
		const mgr = this.mgr;
		const t = mgr.t;
		mgr.stop('off');
		if (this.creds?.provider === 'mega' || this.creds?.provider === 'proton') mgr.setLocalBase(this.localBase);
		t.folder = this.folder;
		t.provider = this.provider;
		t.enabled = false;
		t.protected = false;
		t.protectedLocked = false;
		await this.plugin.sync.adopt(mgr);
		await this.plugin.saveSettings();
		await mgr.saveCredentials(this.creds);
		await mgr.resetState();
	}

	// ---------------------------------------------------------------- 4. binary protection

	private renderEncrypt(el: HTMLElement) {
		const r = this.remote ?? { keyfile: null, legacy: false, hasFiles: false };
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		const t = this.mgr.t;
		const hub = this.plugin.sync;
		const peers = hub.sharedPeers(this.mgr);
		let shared = peers.length > 0;

		const sharedSwitch = (parent: HTMLElement, onToggle?: (v: boolean) => void) => {
			if (!peers.length) return;
			const st = new Setting(parent)
				.setName(tx('Stessa chiave principale degli altri servizi'))
				.setDesc(tx('Una sola chiave per {0}. Disattiva per usare una chiave dedicata solo a questo servizio.', peers.map((p) => p.label).join(', ')))
				.addToggle((tg) =>
					tg.setValue(shared).onChange((v) => {
						shared = v;
						onToggle?.(v);
					}),
				);
			helpButton(st.nameEl, tx('Chiave condivisa o dedicata'), KEYMODE_HELP());
		};

		const checkShared = async (pw: string) => {
			if (!shared) return true;
			try {
				await hub.verifyShared(pw, this.mgr);
				return true;
			} catch (e) {
				status.setText(e instanceof WrongKeyError ? tx('La chiave non coincide con quella condivisa dagli altri servizi. Disattiva "Stessa chiave principale" per usarne una dedicata.') : tx('Errore: {0}', (e as Error).message));
				return false;
			}
		};

		// Existing protected vault (v2 or legacy v1) detected on cloud
		if (r.keyfile || r.legacy) {
			const badgeRow = el.createDiv({ cls: 'ambraia-protect-banner' });
			setIcon(badgeRow.createSpan(), 'shield-check');
			badgeRow.createSpan({ text: tx('Protezione Completa rilevata su questa cartella (permanente)') });
			el.createEl('p', {
				text: r.legacy
					? tx('Questa cartella usa la cifratura precedente: inserisci la chiave principale per sbloccarla e aggiornarla alla Protezione Completa v2.')
					: tx('I file e i nomi su questa cartella sono protetti end-to-end. Inserisci la chiave principale per continuare.'),
			});
			let pw = '';
			new Setting(el).setName(tx('Chiave principale')).addText((x) => {
				x.inputEl.type = 'password';
				x.inputEl.autocomplete = 'current-password';
				x.onChange((v) => (pw = v));
			});
			sharedSwitch(el);
			this.buttons(el, 'folder', tx('Sblocca e sincronizza'), async () => {
				if (!pw) return;
				status.setText(tx('Verifico la chiave…'));
				try {
					if (!(await checkShared(pw))) return;
					const prev = { sharedKey: t.sharedKey, enabled: t.enabled, protected: t.protected, protectedLocked: t.protectedLocked, remember: t.remember };
					t.sharedKey = shared || !peers.length;
					t.enabled = true;
					t.remember = true;
					try {
						await this.mgr.unlock(pw, true);
					} catch (e) {
						Object.assign(t, prev);
						await this.plugin.saveSettings();
						throw e;
					}
					this.go('done');
				} catch (e) {
					status.setText(e instanceof WrongKeyError ? tx('Chiave non corretta.') : tx('Errore: {0}', (e as Error).message));
				}
			});
			return;
		}

		// Clean Binary Choice: Protezione Completa vs Senza Cifratura
		let protect = true;
		let pw = '';

		const grid = el.createDiv({ cls: 'ambraia-protection-grid' });
		const cardProtected = grid.createDiv({ cls: 'ambraia-protection-card is-selected' });
		const cpHead = cardProtected.createDiv({ cls: 'ambraia-protection-head' });
		setIcon(cpHead.createSpan({ cls: 'ambraia-protection-icon' }), 'shield-check');
		cpHead.createSpan({ cls: 'ambraia-protection-title', text: tx('Protezione Completa') });
		cpHead.createSpan({ cls: 'ambraia-protection-badge', text: tx('Consigliato') });
		cardProtected.createDiv({
			cls: 'ambraia-protection-desc',
			text: tx('Cifratura end-to-end, nomi di file e cartelle casuali sul cloud, verifica integrità. Una volta attivata è permanente.'),
		});

		const cardPlain = grid.createDiv({ cls: 'ambraia-protection-card' });
		const cplHead = cardPlain.createDiv({ cls: 'ambraia-protection-head' });
		setIcon(cplHead.createSpan({ cls: 'ambraia-protection-icon' }), 'lock-open');
		cplHead.createSpan({ cls: 'ambraia-protection-title', text: tx('Senza Cifratura') });
		cardPlain.createDiv({
			cls: 'ambraia-protection-desc',
			text: tx('File leggibili direttamente sul cloud. Potrai attivare la protezione completa anche in seguito, ma una volta attivata non sarà più reversibile per questo servizio.'),
		});

		const box = el.createDiv({ cls: 'ambraia-protection-box' });
		const plainWarn = el.createDiv({ cls: 'ambraia-note ambraia-hidden', text: tx('Potrai attivare la protezione completa anche in seguito dalle impostazioni di questo servizio, ma una volta attivata non sarà più reversibile.') });

		const updateChoice = (isProtected: boolean) => {
			protect = isProtected;
			cardProtected.toggleClass('is-selected', isProtected);
			cardPlain.toggleClass('is-selected', !isProtected);
			box.toggleClass('ambraia-hidden', !isProtected);
			plainWarn.toggleClass('ambraia-hidden', isProtected);
		};
		cardProtected.onclick = () => updateChoice(true);
		cardPlain.onclick = () => updateChoice(false);

		const keys = newKeyFields(box, (a) => {
			pw = a;
		});
		sharedSwitch(box, (v) => keys.setShared(v));
		keys.setShared(shared);

		if (r.hasFiles) {
			el.createEl('p', { cls: 'ambraia-note', text: tx('I file di questo dispositivo vengono protetti in locale e caricati con nomi casuali sul cloud.') });
		}

		this.buttons(el, 'folder', tx('Attiva sincronizzazione'), async () => {
			t.remember = true;
			if (!protect) {
				t.enabled = true;
				t.protected = false;
				t.protectedLocked = false;
				await this.plugin.saveSettings();
				this.plugin.sync.settingsChanged();
				this.go('done');
				return;
			}
			if (shared) {
				if (!pw) return;
				status.setText(tx('Verifico la chiave…'));
				if (!(await checkShared(pw))) return;
			} else {
				if (strength(pw) < MIN_STRENGTH) {
					status.setText(tx('Chiave troppo debole: usa almeno 12 caratteri misti o premi il dado per generarne una.'));
					return;
				}
				if (!keys.acknowledged()) {
					status.setText(tx('Conferma di aver salvato la chiave principale prima di continuare.'));
					return;
				}
			}
			status.setText(tx('Avvio la protezione completa in background…'));
			t.sharedKey = shared || !peers.length;
			t.enabled = true;
			void this.mgr.startProtectedUpgradeInBackground(pw).catch(() => undefined);
			pw = '';
			this.go('done');
		});
	}

	// ---------------------------------------------------------------- 5. done

	private async renderDone(el: HTMLElement) {
		const s = this.plugin.settings;
		setIcon(el.createDiv({ cls: 'ambraia-done-icon' }), 'check-circle-2');
		el.createEl('h3', { text: tx('Sincronizzazione attiva') });
		el.createEl('p', {
			text: this.mgr.upgradeProgress
				? tx('Cartella "{0}" su {1}: attivazione della protezione completa in corso in background. Puoi chiudere questa finestra e continuare a usare Obsidian; riceverai una notifica al termine.', this.mgr.folder, this.mgr.providerName)
				: tx('Cartella "{0}" su {1}{2}. Le modifiche vengono inviate dopo circa un secondo e ricevute entro {3} secondi.', this.mgr.folder, this.mgr.providerName, this.mgr.t.protected ? ' · ' + tx('protezione completa attiva') : '', s.pollSeconds),
		});
		const others = this.plugin.sync.managers.filter((m) => m !== this.mgr);
		if (others.length) {
			el.createEl('p', { cls: 'setting-item-description', text: tx('Servizi attivi insieme: {0}.', [this.mgr, ...others].map((m) => m.label).join(', ')) });
		}
		el.createEl('p', { cls: 'setting-item-description', text: tx('Per aggiungere un altro dispositivo (anche iPhone o Android) usa “Collega un dispositivo”: generi un link monouso valido 5 minuti.') });
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Collega un dispositivo') }).onclick = () => {
			this.close();
			new PairModal(this.app, this.mgr).open();
		};
		row.createEl('button', { text: tx('Fine'), cls: 'mod-cta' }).onclick = () => this.close();
	}
}

function loopbackPage(ok: boolean) {
	const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	return `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Ambraia</title><body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;margin:0;color:#37352f"><div style="text-align:center;max-width:28rem"><h2 style="font-weight:600">${esc(ok ? tx('Collegato ad Ambraia') : tx('Accesso annullato'))}</h2><p style="color:#787774">${esc(tx('Puoi chiudere questa scheda e tornare su Obsidian.'))}</p></div></body>`;
}

/**
 * 1-click 5-minute single-use GitHub Pages pairing modal.
 * Generates an ephemeral link + QR code immediately, counts down 05:00, and destroys
 * all secrets on first use or window close.
 */
export class PairModal extends Modal {
	private session: PairLinkSession | null = null;
	private countdownTimer: number | null = null;
	private open_ = false;
	private run = 0;

	constructor(
		app: App,
		private mgr: SyncManager,
	) {
		super(app);
	}

	onOpen() {
		this.open_ = true;
		this.modalEl.addClass('ambraia-setup', 'ambraia-pair');
		this.titleEl.setText(tx('Collega un altro dispositivo'));
		void this.start();
	}

	private clearTimer() {
		if (this.countdownTimer !== null) {
			window.clearInterval(this.countdownTimer);
			this.countdownTimer = null;
		}
	}

	private async start() {
		const run = ++this.run;
		this.clearTimer();
		this.session?.close();
		this.session = null;

		const el = this.contentEl;
		el.empty();
		el.createDiv({ cls: 'ambraia-setup-status', text: tx('Genero il link monouso…') });

		let session: PairLinkSession;
		try {
			session = await createOneTimePairLink(this.mgr.hub);
		} catch (e) {
			if (run !== this.run) return;
			el.empty();
			el.createEl('p', { text: tx('Impossibile generare il link: {0}', (e as Error)?.message ?? e) });
			this.footer(el, true);
			return;
		}
		if (!this.open_ || run !== this.run) {
			session.close();
			return;
		}
		this.session = session;
		el.empty();

		const top = el.createDiv({ cls: 'ambraia-pair-top' });
		const liveBadge = top.createDiv({ cls: 'ambraia-pair-live' });
		liveBadge.createSpan({ cls: 'ambraia-pair-pulse' });
		const liveText = liveBadge.createSpan({ text: tx('In attesa del nuovo dispositivo…') });
		const timerEl = top.createDiv({ cls: 'ambraia-pair-timer' });

		el.createEl('p', {
			cls: 'setting-item-description',
			text: session.requiresPin
				? tx('Apri questo link sul nuovo dispositivo (valido una sola volta per 5 minuti) e inserisci il PIN monouso qui sotto:')
				: tx('Apri questo link sul nuovo dispositivo (valido una sola volta per 5 minuti) e inserisci la tua chiave principale:'),
		});

		const linkBox = el.createDiv({ cls: 'ambraia-pair-link-box' });
		linkBox.createEl('code', { cls: 'ambraia-pair-url', text: session.url });
		const copyBtn = linkBox.createEl('button', { cls: 'mod-cta ambraia-pair-copy', text: tx('Copia link') });
		copyBtn.onclick = async () => {
			if (await copyToClipboard(session.url)) {
				copyBtn.setText(tx('Copiato ✓'));
				new Notice(tx('Link monouso copiato negli appunti.'));
			} else {
				new Notice(tx('Copia non riuscita: seleziona e copia il link.'));
			}
		};

		const qrWrap = el.createDiv({ cls: 'ambraia-pair-qr-wrap' });
		try {
			qrWrap.appendChild(renderQrSvg(session.url, 200));
			qrWrap.createDiv({ cls: 'ambraia-pair-qr-caption', text: tx('Oppure inquadra il QR code con iPhone o Android') });
		} catch {
			qrWrap.createDiv({ cls: 'ambraia-pair-qr-caption', text: tx('Copia e apri il link sopra sul nuovo dispositivo.') });
		}

		if (session.requiresPin && session.pin) {
			const pinBox = el.createDiv({ cls: 'ambraia-pair-pin-box' });
			pinBox.createSpan({ cls: 'ambraia-pair-pin-label', text: tx('PIN monouso') });
			pinBox.createSpan({ cls: 'ambraia-pair-pin-value', text: `${session.pin.slice(0, 4)} ${session.pin.slice(4)}` });
		}

		this.footer(el, false);

		const tick = () => {
			const left = Math.max(0, session.expiresAt - Date.now());
			const mm = String(Math.floor(left / 60_000)).padStart(2, '0');
			const ss = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0');
			timerEl.setText(`${mm}:${ss}`);
			if (left <= 0 && !session.consumed) {
				this.clearTimer();
				session.close();
				liveBadge.addClass('is-expired');
				liveText.setText(tx('Link scaduto'));
				copyBtn.disabled = true;
			}
		};
		tick();
		this.countdownTimer = window.setInterval(tick, 1000);

		session.startPolling(
			(devName) => {
				if (!this.open_ || run !== this.run) return;
				this.clearTimer();
				el.empty();
				setIcon(el.createDiv({ cls: 'ambraia-done-icon' }), 'check-circle-2');
				el.createEl('h3', { text: tx('Configurazione trasferita, link distrutto') });
				el.createEl('p', { text: tx('“{0}” ha ricevuto la configurazione in modo sicuro e sta avviando la sincronizzazione.', devName) });
				this.footer(el, true);
				this.mgr.hub.emit();
			},
			() => {
				if (!this.open_ || run !== this.run) return;
				this.clearTimer();
				liveBadge.addClass('is-expired');
				liveText.setText(tx('Link scaduto'));
				copyBtn.disabled = true;
			},
		);
	}

	private footer(el: HTMLElement, done: boolean) {
		const row = el.createDiv({ cls: 'modal-button-container' });
		if (!done) row.createEl('button', { text: tx('Nuovo link') }).onclick = () => void this.start();
		row.createEl('button', { text: done ? tx('Fine') : tx('Chiudi'), cls: done ? 'mod-cta' : '' }).onclick = () => this.close();
	}

	onClose() {
		this.open_ = false;
		this.run++;
		this.clearTimer();
		this.session?.close();
		this.session = null;
		this.contentEl.empty();
	}
}

export function newKeyFields(box: HTMLElement, changed: (pw: string) => void) {
	let pw = '';
	let i1!: HTMLInputElement;
	const update = () => {
		const n = strength(pw);
		meter.empty();
		meter.dataset.level = String(n);
		meter.createDiv({ cls: `ambraia-meter-bar is-lvl-${n}` });
		meter.createSpan({ text: pw ? tx('Robustezza: {0}', STRENGTH()[n]) : '' });
		changed(pw);
	};
	const k1 = new Setting(box).setName(tx('Chiave principale')).addText((t) => {
		i1 = t.inputEl;
		t.inputEl.type = 'password';
		t.inputEl.autocomplete = 'new-password';
		t.onChange((v) => {
			pw = v;
			update();
		});
	});
	let diceEl: HTMLElement | null = null;
	k1.addExtraButton((b) => {
		diceEl = b.extraSettingsEl;
		b
			.setIcon('dice')
			.setTooltip(tx('Genera una chiave casuale'))
			.onClick(() => {
				pw = generateMasterKey();
				i1.value = pw;
				i1.type = 'text';
				update();
				new Notice(tx('Chiave generata: salvala subito in un gestore di password.'), 8000);
			});
	});
	k1.addExtraButton((b) =>
		b.setIcon('eye').setTooltip(tx('Mostra / nascondi')).onClick(() => {
			i1.type = i1.type === 'password' ? 'text' : 'password';
		}),
	);
	const meter = box.createDiv({ cls: 'ambraia-meter' });
	k1.addExtraButton((b) =>
		b
			.setIcon('copy')
			.setTooltip(tx('Copia la chiave'))
			.onClick(async () => {
				if (!pw) return;
				if (await copyToClipboard(pw)) {
					new Notice(tx('Chiave copiata: incollala nel gestore di password, poi svuota gli appunti.'), 6000);
				} else {
					new Notice(tx('Copia non riuscita: selezionala e copiala a mano.'));
				}
			}),
	);
	const ack = keyAcknowledgement(box);
	return {
		acknowledged() {
			return ack.ok;
		},
		setShared(on: boolean) {
			ack.el.toggleClass('ambraia-hidden', on);
			k1.setName(on ? tx('Chiave principale condivisa') : tx('Chiave principale'));
			i1.autocomplete = on ? 'current-password' : 'new-password';
			meter.toggleClass('ambraia-hidden', on);
			diceEl?.toggleClass('ambraia-hidden', on);
		},
	};
}

export const KEYMODE_HELP = (): HelpStep[] => [
	tx('Chiave condivisa: la stessa chiave principale sblocca tutti i servizi con un solo inserimento, e cambiandola cambia ovunque.'),
	tx('Chiave dedicata: il servizio ha una chiave sua. Utile per separare un cloud di cui ti fidi meno o che condividi con altri.'),
	tx('In entrambi i casi ogni cartella nel cloud ha un proprio file della chiave: i dati di un servizio non permettono di leggere quelli degli altri senza la chiave.'),
];

/** Enable Complete Protection (irreversible) or change Master Key / switch to shared key. */
export class EncryptionModal extends Modal {
	constructor(
		app: App,
		private plugin: AmbraiaPlugin,
		private mgr: SyncManager,
		private mode: 'enable' | 'change' | 'join',
		private done: () => void,
	) {
		super(app);
	}
	onOpen() {
		const el = this.contentEl;
		const mgr = this.mgr;
		const t = mgr.t;
		const hub = this.plugin.sync;
		const peers = hub.sharedPeers(mgr);
		const mode = this.mode;
		this.modalEl.addClass('ambraia-setup');
		this.titleEl.setText(
			mode === 'change' ? tx('Cambia chiave principale') : mode === 'join' ? tx('Usa la chiave condivisa') : tx('Attiva Protezione Completa'),
		);
		const subHead = el.createDiv({ cls: 'ambraia-setup-subhead' });
		subHead.createSpan({ cls: 'ambraia-chip', text: mgr.label + ' · ' + mgr.folder });
		el.createEl('p', {
			cls: 'ambraia-setup-lead',
			text:
				mode === 'change'
					? tx('I file non vengono ricaricati: cambia solo la chiave che li protegge. Gli altri dispositivi continuano a funzionare.')
					: mode === 'join'
						? tx('Questo servizio passerà alla stessa chiave principale di {0}.', peers.map((p) => p.label).join(', '))
						: tx('Cifratura end-to-end v2, nomi file/cartelle casuali sul cloud e rimozione delle copie in chiaro. Attenzione: una volta attivata non può più essere disattivata su questo servizio.'),
		});
		if (mode === 'change' && t.sharedKey && peers.length) {
			el.createEl('p', { cls: 'ambraia-note', text: tx('Chiave condivisa: verrà cambiata anche su {0}.', peers.map((p) => p.label).join(', ')) });
		}
		let cur = '';
		let pw = '';
		let shared = mode === 'enable' && t.sharedKey && peers.length > 0;
		if (mode === 'change' || mode === 'join') {
			new Setting(el).setName(mode === 'join' ? tx('Chiave attuale di questo servizio') : tx('Chiave attuale')).addText((x) => {
				x.inputEl.type = 'password';
				x.inputEl.autocomplete = 'current-password';
				x.onChange((v) => (cur = v));
			});
		}
		const keys = newKeyFields(el, (a) => {
			pw = a;
		});
		if (mode === 'join') {
			shared = true;
			keys.setShared(true);
		} else if (mode === 'change') {
			keys.setShared(false);
		} else if (peers.length) {
			const st = new Setting(el)
				.setName(tx('Stessa chiave principale degli altri servizi'))
				.addToggle((x) =>
					x.setValue(shared).onChange((v) => {
						shared = v;
						keys.setShared(v);
					}),
				);
			helpButton(st.nameEl, tx('Chiave condivisa o dedicata'), KEYMODE_HELP());
			keys.setShared(shared);
		} else {
			keys.setShared(false);
		}
		const footer = el.createDiv({ cls: 'ambraia-modal-footer' });
		const status = footer.createDiv({ cls: 'ambraia-setup-status' });
		const btns = footer.createDiv({ cls: 'ambraia-modal-footer-right' });
		btns.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
		const btn = btns.createEl('button', { text: tx('Conferma'), cls: 'mod-cta' });
		btn.onclick = async () => {
			if (shared) {
				if (!pw) return;
			} else if (strength(pw) < MIN_STRENGTH) {
				return void status.setText(tx('Chiave troppo debole: usa almeno 12 caratteri misti o premi il dado per generarne una.'));
			} else if (!keys.acknowledged()) {
				return void status.setText(tx('Conferma di aver salvato la chiave principale prima di continuare.'));
			}
			btn.disabled = true;
			status.setText(tx('Attendi…'));
			try {
				if (shared && peers.length && !(await hub.verifyShared(pw, mgr).catch((e) => Promise.reject(e instanceof WrongKeyError ? new Error(tx('La chiave non coincide con quella condivisa dagli altri servizi.')) : e instanceof Error ? e : new Error(String(e)))))) {
					throw new Error(tx('Nessun altro servizio protetto raggiungibile.'));
				}
				if (mode === 'change') {
					await hub.changeKey(mgr, cur, pw);
				} else if (mode === 'join') {
					await mgr.changeMasterKey(cur, pw);
					t.sharedKey = true;
					await this.plugin.saveSettings();
				} else {
					t.sharedKey = shared || !peers.length;
					void mgr.startProtectedUpgradeInBackground(pw).catch(() => undefined);
					this.close();
					this.done();
					return;
				}
				this.close();
				this.done();
			} catch (e) {
				status.setText(e instanceof WrongKeyError ? tx('La chiave attuale non è corretta.') : tx('Errore: {0}', (e as Error).message));
				btn.disabled = false;
			}
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}
