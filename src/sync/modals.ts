import { App, Modal, Notice, Setting, setIcon } from 'obsidian';
import type AmbraiaPlugin from '../main';
import type { MassDeleteError } from './engine';
import type { LogEntry, SyncManager } from './manager';
import type { SyncHub } from './hub';
import { cleanPath } from './http';
import { WrongKeyError } from './crypto';
import { parsePairPayload, PairRedeemSession } from './pairLink';
import { tx } from '../i18n';
import { helpToggle } from './help';
import { copyToClipboard as copyTextSafe } from '../ui/util';

export class MassDeleteModal extends Modal {
	private chosen = false;
	constructor(
		app: App,
		private err: MassDeleteError,
		private where: string,
		private cb: (c: 'allow' | 'restore') => void | Promise<void>,
		private onDismiss?: () => void,
	) {
		super(app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText(tx('Ambraia – conferma eliminazione'));
		contentEl.createEl('p', { text: tx('La sincronizzazione sta per eliminare {0} elementi (in locale o su {1}). Per sicurezza ho messo in pausa: è un’azione voluta?', this.err.count, this.where) });
		const ul = contentEl.createEl('ul', { cls: 'ambraia-list-scroll' });
		for (const p of this.err.paths.slice(0, 50)) ul.createEl('li', { text: p });
		if (this.err.paths.length > 50) ul.createEl('li', { text: tx('… e altri {0}', this.err.paths.length - 50) });
		const row = contentEl.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('No, ripristina i file') }).onclick = () => this.pick('restore');
		row.createEl('button', { text: tx('Sì, elimina'), cls: 'mod-warning' }).onclick = () => this.pick('allow');
	}
	private pick(c: 'allow' | 'restore') {
		this.chosen = true;
		this.close();
		void this.cb(c);
	}
	onClose() {
		this.contentEl.empty();
		// Neutral dismissal (Esc/backdrop) leaves sync paused instead of forcing 'restore' (#224)
		if (!this.chosen) this.onDismiss?.();
	}
}

type LogFilter = 'all' | 'changes' | 'errors';

interface ParsedSyncLog {
	counts: { prefix: string; count: string }[];
	files: { prefix: string; path: string }[];
}

function parseSyncLogMessage(msg: string): ParsedSyncLog | null {
	// Strip optional "[Provider] " prefix added by SyncHub when multiple providers are configured (#18)
	const clean = msg.replace(/^\[[^\]]+\]\s*/, '');
	const sep = clean.indexOf('  ');
	if (sep < 0) return null;
	const head = clean.slice(0, sep).trim();
	if (!/^[↑↓✕⇄]\d+/.test(head)) return null;
	const counts = head.split(/\s+/).map((tok) => {
		const m = /^([↑↓✕⇄])(\d+)$/.exec(tok);
		return m ? { prefix: m[1], count: m[2] } : { prefix: '', count: tok };
	});
	const rawFiles = clean
		.slice(sep + 2)
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	const files = rawFiles.map((item) => {
		const m = /^(↑|↓|✕☁|✕|⇄)\s+(.+)$/.exec(item);
		return m ? { prefix: m[1], path: m[2] } : { prefix: '•', path: item };
	});
	return { counts, files };
}

export class PendingPathsModal extends Modal {
	constructor(
		app: App,
		private label: string,
		private paths: string[],
		private onSyncNow: () => void,
	) {
		super(app);
	}
	onOpen() {
		this.modalEl.addClass('ambraia-log-modal');
		this.titleEl.setText(this.paths.length === 1 ? tx('1 modifica in coda') : tx('{0} modifiche in coda', this.paths.length));
		const el = this.contentEl;
		el.createEl('p', { cls: 'setting-item-description', text: this.label });
		if (!this.paths.length) {
			el.createDiv({ cls: 'ambraia-log-empty', text: tx('Nessun file in attesa.') });
		} else {
			const ul = el.createEl('ul', { cls: 'ambraia-list-scroll' });
			for (const p of this.paths.slice(0, 200)) ul.createEl('li', { text: p });
			if (this.paths.length > 200) ul.createEl('li', { text: tx('… e altri {0}', this.paths.length - 200) });
		}
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Chiudi') }).onclick = () => this.close();
		row.createEl('button', { text: tx('Sincronizza ora'), cls: 'mod-cta' }).onclick = () => {
			this.close();
			this.onSyncNow();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

export class LogModal extends Modal {
	private filter: LogFilter = 'all';

	constructor(
		app: App,
		private mgr: { log: LogEntry[] },
	) {
		super(app);
	}

	onOpen() {
		this.modalEl.addClass('ambraia-log-modal');
		this.titleEl.setText(tx('Registro sincronizzazione'));
		this.render();
	}

	private render() {
		const el = this.contentEl;
		el.empty();

		const allEntries = [...this.mgr.log].reverse();
		const filtersEl = el.createDiv({ cls: 'ambraia-log-filters' });
		const filters: [LogFilter, string][] = [
			['all', tx('Tutti')],
			['changes', tx('Modifiche')],
			['errors', tx('Errori')],
		];
		for (const [id, label] of filters) {
			const b = filtersEl.createEl('button', {
				cls: `ambraia-log-filter ${this.filter === id ? 'is-active' : ''}`.trim(),
				text: label,
				attr: { type: 'button' },
			});
			b.onclick = () => {
				this.filter = id;
				this.render();
			};
		}

		const visible = allEntries.filter((l) => {
			if (this.filter === 'errors') return l.level === 'error' || l.level === 'warn';
			if (this.filter === 'changes') return parseSyncLogMessage(l.msg) !== null;
			return true;
		});

		const box = el.createDiv({ cls: 'ambraia-log' });
		if (!visible.length) {
			box.createDiv({
				cls: 'ambraia-log-empty',
				text: allEntries.length ? tx('Nessuna voce per questo filtro.') : tx('Nessuna attività registrata.'),
			});
		}

		for (const l of visible) {
			const parsed = parseSyncLogMessage(l.msg);
			const card = box.createDiv({ cls: `ambraia-log-entry is-${l.level}` });
			const top = card.createDiv({ cls: 'ambraia-log-top' });
			const ic = top.createSpan({ cls: 'ambraia-log-icon' });
			setIcon(ic, l.level === 'error' ? 'alert-circle' : l.level === 'warn' ? 'alert-triangle' : parsed ? 'arrow-up-down' : 'info');
			top.createSpan({ text: new Date(l.time).toLocaleTimeString(), cls: 'ambraia-log-time' });

			if (parsed) {
				const badges = top.createDiv({ cls: 'ambraia-log-badges' });
				for (const c of parsed.counts) {
					const verb =
						c.prefix === '↑'
							? tx('{0} caricati', c.count)
							: c.prefix === '↓'
								? tx('{0} scaricati', c.count)
								: c.prefix === '✕'
									? tx('{0} eliminati', c.count)
									: c.prefix === '⇄'
										? tx('{0} rinominati', c.count)
										: c.count;
					badges.createSpan({ cls: 'ambraia-log-badge', text: verb });
				}
				if (parsed.files.length) {
					const det = card.createEl('details', { cls: 'ambraia-log-files' });
					det.createEl('summary', { text: tx('Mostra file ({0})', parsed.files.length) });
					const list = det.createDiv({ cls: 'ambraia-log-file-list' });
					for (const f of parsed.files) {
						const item = list.createDiv({ cls: 'ambraia-log-file-item' });
						item.createSpan({ cls: 'ambraia-log-file-dir', text: f.prefix });
						item.createSpan({ cls: 'ambraia-log-file-path', text: f.path });
					}
				}
			} else {
				card.createDiv({ cls: 'ambraia-log-msg', text: l.msg });
			}
		}

		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Copia registro') }).onclick = async () => {
			const text = this.mgr.log.map((l) => `${new Date(l.time).toISOString()} [${l.level}] ${l.msg}`).join('\n');
			const ok = await copyTextSafe(text);
			new Notice(ok ? tx('Registro copiato') : tx('Copia non riuscita'));
		};
		row.createEl('button', { text: tx('Chiudi'), cls: 'mod-cta' }).onclick = () => this.close();
	}

	onClose() {
		this.contentEl.empty();
	}
}

/** Asks for the master key of a protected cloud folder (once for every service sharing it). */
export class UnlockModal extends Modal {
	constructor(
		app: App,
		private hub: SyncHub,
		private mgr: SyncManager,
		private others: SyncManager[],
		private closed?: () => void,
	) {
		super(app);
	}
	onOpen() {
		const el = this.contentEl;
		this.modalEl.addClass('ambraia-setup');
		this.titleEl.setText(tx('Sblocca la sincronizzazione protetta'));
		el.createEl('p', { text: tx('I file nella cartella "{0}" su {1} sono protetti. Inserisci la chiave principale scelta quando hai attivato la protezione.', this.mgr.folder, this.mgr.label) });
		if (this.others.length) el.createEl('p', { cls: 'setting-item-description', text: tx('Chiave condivisa: sblocca anche {0}.', this.others.map((o) => o.label).join(', ')) });
		let pw = '';
		const pwSetting = new Setting(el).setName(tx('Chiave principale')).addText((t) => {
			t.inputEl.type = 'password';
			t.inputEl.autocomplete = 'current-password';
			t.onChange((v) => (pw = v));
			t.inputEl.addEventListener('keydown', (e) => {
				if (e.key === 'Enter') void go();
			});
			window.setTimeout(() => t.inputEl.focus(), 50);
		});
		pwSetting.settingEl.addClass('ambraia-wide');
		helpToggle(el, tx('Ho dimenticato la chiave'), [
			tx('Nessuno può recuperarla: è il motivo per cui i dati sono al sicuro.'),
			tx('I file su questo dispositivo non sono toccati e restano leggibili.'),
			tx('Se un altro dispositivo è ancora sbloccato, da lì puoi impostare una nuova chiave (Impostazioni → Sincronizzazione → Cambia chiave principale).'),
		]);
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		const row = el.createDiv({ cls: 'modal-button-container' });
		const btn = row.createEl('button', { text: tx('Sblocca'), cls: 'mod-cta' });
		const go = async () => {
			if (!pw || btn.disabled) return;
			btn.disabled = true;
			status.setText(tx('Verifico la chiave…'));
			try {
				const done = await this.hub.unlock(this.mgr, pw, true);
				pw = '';
				new Notice(done.length > 1 ? tx('Sincronizzazione sbloccata: {0}', done.map((d) => d.label).join(', ')) : tx('Sincronizzazione sbloccata'));
				this.close();
			} catch (e) {
				status.setText(e instanceof WrongKeyError ? tx('Chiave non corretta.') : tx('Errore: {0}', (e as Error).message));
				btn.disabled = false;
			}
		};
		btn.onclick = () => void go();
	}
	onClose() {
		this.contentEl.empty();
		this.closed?.();
	}
}

/**
 * Redeems a 5-minute single-use pairing link (`obsidian://ambraia-pair?payload=...` or pasted code).
 * Asks ONLY for the user's Master Key (or 8-digit PIN when no service is protected).
 */
export class PairRedeemModal extends Modal {
	private closed = false;
	private session: PairRedeemSession | null = null;

	constructor(
		app: App,
		private hub: SyncHub,
		private initialPayload = '',
		private onDone?: () => void,
	) {
		super(app);
	}

	onOpen() {
		this.modalEl.addClass('ambraia-setup', 'ambraia-pair-redeem');
		this.titleEl.setText(tx('Collega dispositivo ad Ambraia'));
		if (this.initialPayload) void this.startRedeem(this.initialPayload);
		else this.renderPaste();
	}

	private renderPaste() {
		const el = this.contentEl;
		el.empty();
		el.createEl('p', {
			text: tx('Incolla il link di collegamento (o il codice di emergenza) generato sull’altro dispositivo.'),
		});
		let raw = '';
		const s = new Setting(el)
			.setName(tx('Link o codice'))
			.addText((t) => {
				t.setPlaceholder('obsidian://ambraia-pair?payload=v2...');
				t.onChange((v) => (raw = v));
				t.inputEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter' && raw.trim()) void this.startRedeem(raw);
				});
				window.setTimeout(() => t.inputEl.focus(), 50);
			});
		s.settingEl.addClass('ambraia-wide');
		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
		row.createEl('button', { text: tx('Continua'), cls: 'mod-cta' }).onclick = () => {
			if (!raw.trim()) {
				status.setText(tx('Incolla prima il link o il codice.'));
				return;
			}
			void this.startRedeem(raw);
		};
	}

	private async startRedeem(payload: string) {
		const el = this.contentEl;
		el.empty();
		const parsed = parsePairPayload(payload);
		if (!parsed) {
			el.createEl('p', { text: tx('Link di collegamento non valido.') });
			const row = el.createDiv({ cls: 'modal-button-container' });
			row.createEl('button', { text: tx('Riprova') }).onclick = () => this.renderPaste();
			row.createEl('button', { text: tx('Chiudi'), cls: 'mod-cta' }).onclick = () => this.close();
			return;
		}
		this.session = new PairRedeemSession(this.hub, parsed);
		if (this.session.isExpired) {
			el.createEl('p', { text: tx('Questo link monouso è scaduto. Generane uno nuovo dal dispositivo già configurato.') });
			const row = el.createDiv({ cls: 'modal-button-container' });
			row.createEl('button', { text: tx('Chiudi'), cls: 'mod-cta' }).onclick = () => this.close();
			return;
		}

		const status = el.createDiv({ cls: 'ambraia-setup-status', text: tx('Recupero la configurazione cifrata dal dispositivo principale…') });
		try {
			const { requiresPin } = await this.session.fetchGrant();
			if (this.closed) return;
			this.renderSecretPrompt(requiresPin);
		} catch (e) {
			if (this.closed) return;
			const msg = (e as Error)?.message ?? String(e);
			status.setText(
				msg === 'grant-timeout'
					? tx('Nessuna risposta dall’altro dispositivo. Assicurati che la finestra del link sia aperta sull’altro dispositivo e riprova.')
					: tx('Errore: {0}', msg),
			);
			const row = el.createDiv({ cls: 'modal-button-container' });
			row.createEl('button', { text: tx('Riprova') }).onclick = () => void this.startRedeem(payload);
			row.createEl('button', { text: tx('Chiudi') }).onclick = () => this.close();
		}
	}

	private renderSecretPrompt(requiresPin: boolean) {
		const el = this.contentEl;
		el.empty();
		const box = el.createDiv({ cls: 'ambraia-redeem-box' });
		const icon = box.createDiv({ cls: 'ambraia-redeem-icon' });
		setIcon(icon, requiresPin ? 'key-round' : 'shield-check');
		box.createEl('h3', {
			text: requiresPin ? tx('Inserisci il PIN monouso') : tx('Inserisci la tua chiave principale'),
		});
		box.createEl('p', {
			cls: 'setting-item-description',
			text: requiresPin
				? tx('Inserisci il PIN a 8 cifre mostrato sullo schermo dell’altro dispositivo.')
				: tx('Inserisci la chiave principale del vault per sbloccare e avviare la sincronizzazione.'),
		});

		let secret = '';
		const setting = new Setting(el)
			.setName(requiresPin ? tx('PIN temporaneo') : tx('Chiave principale'))
			.addText((t) => {
				t.inputEl.type = requiresPin ? 'text' : 'password';
				t.inputEl.autocomplete = requiresPin ? 'one-time-code' : 'current-password';
				if (requiresPin) t.setPlaceholder('12345678');
				t.onChange((v) => (secret = v));
				t.inputEl.addEventListener('keydown', (e) => {
					if (e.key === 'Enter') void submit();
				});
				window.setTimeout(() => t.inputEl.focus(), 50);
			});
		setting.settingEl.addClass('ambraia-wide');

		const status = el.createDiv({ cls: 'ambraia-setup-status' });
		const row = el.createDiv({ cls: 'modal-button-container' });
		row.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
		const btn = row.createEl('button', { text: tx('Ripristina sincronizzazione'), cls: 'mod-cta' });

		const submit = async () => {
			if (!secret || btn.disabled || !this.session) return;
			btn.disabled = true;
			status.setText(tx('Sblocco e configuro i servizi…'));
			try {
				const res = await this.session.unlockAndApply(secret);
				secret = '';
				new Notice(
					tx('Collegamento completato da “{0}” ({1} servizi sincronizzati).', res.fromDeviceName, res.targetsCount),
					6000,
				);
				this.onDone?.();
				this.close();
			} catch (e) {
				if (e instanceof WrongKeyError) {
					const left = this.session.attemptsLeft;
					if (left <= 0) {
						status.setText(tx('Troppi tentativi errati: link annullato. Genera un nuovo link.'));
						btn.disabled = true;
						return;
					}
					status.setText(tx('Chiave non corretta. Tentativi rimasti: {0}.', left));
				} else {
					status.setText(tx('Errore: {0}', (e as Error).message));
				}
				btn.disabled = false;
			}
		};
		btn.onclick = () => void submit();
	}

	onClose() {
		this.closed = true;
		this.session?.wipe();
		this.session = null;
		this.contentEl.empty();
	}
}

/**
 * Interactive cloud directory picker: lets the user browse existing cloud folders,
 * navigate breadcrumbs, or create a new folder path without typing raw paths manually.
 */
export class CloudFolderPickerModal extends Modal {
	private cwd = '';
	private seq = 0;

	constructor(
		app: App,
		private mgr: SyncManager,
		private initialFolder: string,
		private onPick: (folder: string) => void | Promise<void>,
		private listFn?: (parentPath: string) => Promise<string[]>,
	) {
		super(app);
	}

	onOpen() {
		this.modalEl.addClass('ambraia-picker-modal');
		this.titleEl.setText(tx('Scegli cartella su {0}', this.mgr.providerName));
		this.cwd = '';
		void this.render();
	}

	private async loadFolders(path: string): Promise<string[]> {
		if (this.listFn) return this.listFn(path);
		return this.mgr.listCloudFolders(path);
	}

	private async selectFolder(folder: string) {
		const clean = cleanPath(folder);
		if (!clean) return;
		try {
			await this.onPick(clean);
			this.close();
		} catch (e) {
			new Notice(tx('Errore: {0}', (e as Error)?.message ?? String(e)));
		}
	}

	private async render() {
		const run = ++this.seq;
		const el = this.contentEl;
		el.empty();

		el.createDiv({
			cls: 'ambraia-picker-current',
			text: tx('Cartella attuale: {0}', this.initialFolder || 'Ambraia'),
		});

		const crumbs = el.createDiv({ cls: 'ambraia-picker-crumbs' });
		const rootBtn = crumbs.createEl('button', { cls: 'ambraia-picker-crumb', text: tx('Cloud') });
		rootBtn.toggleClass('is-current', !this.cwd);
		rootBtn.onclick = () => {
			this.cwd = '';
			void this.render();
		};
		const segs = this.cwd ? this.cwd.split('/').filter(Boolean) : [];
		segs.forEach((seg, i) => {
			crumbs.createSpan({ cls: 'ambraia-picker-sep', text: '/' });
			const target = segs.slice(0, i + 1).join('/');
			const b = crumbs.createEl('button', { cls: 'ambraia-picker-crumb', text: seg });
			b.toggleClass('is-current', i === segs.length - 1);
			b.onclick = () => {
				this.cwd = target;
				void this.render();
			};
		});

		const listEl = el.createDiv({ cls: 'ambraia-picker-list' });
		listEl.createDiv({ cls: 'ambraia-picker-status', text: tx('Carico le cartelle dal cloud…') });

		let folders: string[] = [];
		let errMsg = '';
		try {
			folders = await this.loadFolders(this.cwd);
		} catch (e) {
			errMsg = (e as Error)?.message ?? String(e);
		}
		if (run !== this.seq) return;
		listEl.empty();

		if (errMsg) {
			listEl.createDiv({ cls: 'ambraia-picker-empty', text: tx('Impossibile leggere le cartelle: {0}', errMsg) });
		} else if (folders.length === 0) {
			listEl.createDiv({ cls: 'ambraia-picker-empty', text: tx('Nessuna sottocartella trovata qui.') });
		} else {
			for (const full of folders) {
				const name = full.split('/').pop() ?? full;
				const row = listEl.createDiv({ cls: 'ambraia-picker-row' });
				if (cleanPath(full) === cleanPath(this.initialFolder)) row.addClass('is-active');
				const left = row.createEl('button', { cls: 'ambraia-picker-nav', attr: { type: 'button' } });
				setIcon(left.createSpan({ cls: 'ambraia-picker-icon' }), 'folder');
				left.createSpan({ cls: 'ambraia-picker-name', text: name });
				left.onclick = () => {
					this.cwd = full;
					void this.render();
				};
				const pickBtn = row.createEl('button', { cls: 'ambraia-picker-select', text: tx('Seleziona'), attr: { type: 'button' } });
				if (cleanPath(full) === cleanPath(this.initialFolder)) pickBtn.addClass('mod-cta');
				pickBtn.onclick = () => void this.selectFolder(full);
			}
		}

		// Create a new subfolder right inside the current directory (or enter a custom path)
		const createRow = el.createDiv({ cls: 'ambraia-picker-create' });
		const newInput = createRow.createEl('input', {
			type: 'text',
			cls: 'ambraia-picker-input',
			attr: { placeholder: this.cwd ? tx('Nuova sottocartella in {0}…', this.cwd) : tx('Oppure crea nuova cartella (es. Ambraia)…') },
		});
		const createBtn = createRow.createEl('button', { cls: 'mod-cta', text: tx('Usa cartella'), attr: { type: 'button' } });
		const submitNew = () => {
			const val = cleanPath(newInput.value);
			if (!val) return;
			const target = this.cwd && !val.includes('/') ? `${this.cwd}/${val}` : val;
			void this.selectFolder(target);
		};
		createBtn.onclick = submitNew;
		newInput.addEventListener('keydown', (ev) => {
			if (ev.key === 'Enter') submitNew();
		});

		const footer = el.createDiv({ cls: 'modal-button-container' });
		if (this.cwd) {
			const useHere = footer.createEl('button', { text: tx('Seleziona “{0}”', this.cwd), cls: 'mod-cta' });
			useHere.onclick = () => void this.selectFolder(this.cwd);
		}
		footer.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Allows the user to select or deselect individual vault notes/folders to synchronize.
 * By default (`syncExcludedNotes: []`), all notes are active.
 */
export class NoteSyncPickerModal extends Modal {
	private excluded: Set<string>;
	private query = '';

	constructor(
		app: App,
		private plugin: AmbraiaPlugin,
		private onSave?: () => void,
	) {
		super(app);
		this.excluded = new Set(plugin.settings.syncExcludedNotes ?? []);
	}

	private eligibleFiles() {
		const cfgDir = this.app.vault.configDir;
		const tplPlugin = (this.app as unknown as { internalPlugins?: { plugins?: { templates?: { instance?: { options?: { folder?: string } } } } } }).internalPlugins?.plugins?.templates;
		const tplFolder = String(tplPlugin?.instance?.options?.folder ?? '').trim().replace(/^\/+|\/+$/g, '');
		const filesFn = (this.app.vault as { getFiles?: () => { path: string; name: string }[]; getMarkdownFiles?: () => { path: string; name: string }[] }).getFiles;
		const all = typeof filesFn === 'function' ? filesFn.call(this.app.vault) : this.app.vault.getMarkdownFiles();
		return all
			.filter((f) => {
				if (!f.path || f.path === cfgDir || f.path.startsWith(cfgDir + '/')) return false;
				if (f.path === '.trash' || f.path.startsWith('.trash/') || f.path.startsWith('.ambraia')) return false;
				if (f.path.split('/').some((seg) => seg.startsWith('.'))) return false;
				if (tplFolder && (f.path === tplFolder || f.path.startsWith(tplFolder + '/'))) return false;
				return true;
			})
			.sort((a, b) => a.path.localeCompare(b.path));
	}

	onOpen() {
		this.modalEl.addClass('ambraia-picker-modal', 'ambraia-note-picker');
		this.titleEl.setText(tx('Note da sincronizzare'));
		this.render();
	}

	private render() {
		const el = this.contentEl;
		el.empty();

		const allFiles = this.eligibleFiles();
		const selectedCount = allFiles.filter((f) => !this.excluded.has(f.path)).length;

		const summary = el.createDiv({ cls: 'ambraia-note-picker-top' });
		summary.createSpan({
			cls: 'ambraia-note-picker-count',
			text: this.excluded.size === 0 ? tx('Tutte le note selezionate ({0})', allFiles.length) : tx('{0} di {1} note selezionate', selectedCount, allFiles.length),
		});
		const bulk = summary.createDiv({ cls: 'ambraia-note-picker-bulk' });
		bulk.createEl('button', { text: tx('Seleziona tutto'), attr: { type: 'button' } }).onclick = () => {
			this.excluded.clear();
			this.render();
		};
		bulk.createEl('button', { text: tx('Deseleziona tutto'), attr: { type: 'button' } }).onclick = () => {
			for (const f of allFiles) this.excluded.add(f.path);
			this.render();
		};

		const search = el.createEl('input', {
			type: 'search',
			cls: 'ambraia-picker-input ambraia-note-search',
			attr: { placeholder: tx('Cerca note o cartelle…'), value: this.query },
		});
		search.value = this.query;
		search.oninput = () => {
			this.query = search.value;
			this.renderList(listEl, allFiles, summary.querySelector('.ambraia-note-picker-count')!);
		};

		const listEl = el.createDiv({ cls: 'ambraia-picker-list' });
		this.renderList(listEl, allFiles, summary.querySelector('.ambraia-note-picker-count')!);

		const footer = el.createDiv({ cls: 'modal-button-container' });
		footer.createEl('button', { text: tx('Annulla') }).onclick = () => this.close();
		const saveBtn = footer.createEl('button', { text: tx('Salva'), cls: 'mod-cta' });
		saveBtn.onclick = async () => {
			const validSet = new Set(allFiles.map((f) => f.path));
			this.plugin.settings.syncExcludedNotes = [...this.excluded].filter((p) => validSet.has(p)).sort();
			this.plugin.settings.syncNotes = true;
			await this.plugin.saveSettings();
			this.plugin.sync.settingsChanged();
			this.onSave?.();
			this.close();
		};
	}

	private renderList(listEl: HTMLElement, allFiles: { path: string; name: string }[], countEl: HTMLElement) {
		listEl.empty();
		const q = this.query.trim().toLowerCase();
		const visible = q ? allFiles.filter((f) => f.path.toLowerCase().includes(q)) : allFiles;
		const selectedCount = allFiles.filter((f) => !this.excluded.has(f.path)).length;
		countEl.setText(this.excluded.size === 0 ? tx('Tutte le note selezionate ({0})', allFiles.length) : tx('{0} di {1} note selezionate', selectedCount, allFiles.length));

		if (visible.length === 0) {
			listEl.createDiv({ cls: 'ambraia-picker-empty', text: tx('Nessuna nota trovata.') });
			return;
		}

		// Collect folders containing visible files so users can toggle entire folders in one click
		const folderFiles = new Map<string, string[]>();
		for (const f of visible) {
			const idx = f.path.lastIndexOf('/');
			const dir = idx > 0 ? f.path.slice(0, idx) : '';
			const arr = folderFiles.get(dir) ?? [];
			arr.push(f.path);
			folderFiles.set(dir, arr);
		}

		for (const [dir, paths] of [...folderFiles.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
			if (dir) {
				const fRow = listEl.createEl('label', { cls: 'ambraia-note-picker-folder' });
				const fCb = fRow.createEl('input', { type: 'checkbox' });
				const allChecked = paths.every((p) => !this.excluded.has(p));
				const someChecked = paths.some((p) => !this.excluded.has(p));
				fCb.checked = allChecked;
				fCb.indeterminate = !allChecked && someChecked;
				setIcon(fRow.createSpan({ cls: 'ambraia-picker-icon' }), 'folder');
				fRow.createSpan({ cls: 'ambraia-note-picker-folder-name', text: dir });
				fCb.onchange = () => {
					if (fCb.checked) {
						for (const p of paths) this.excluded.delete(p);
					} else {
						for (const p of paths) this.excluded.add(p);
					}
					this.renderList(listEl, allFiles, countEl);
				};
			}
			for (const path of paths) {
				const row = listEl.createEl('label', { cls: dir ? 'ambraia-note-picker-row is-nested' : 'ambraia-note-picker-row' });
				const cb = row.createEl('input', { type: 'checkbox' });
				cb.checked = !this.excluded.has(path);
				setIcon(row.createSpan({ cls: 'ambraia-picker-icon' }), 'file-text');
				row.createSpan({ cls: 'ambraia-note-picker-path', text: dir ? path.slice(dir.length + 1) : path });
				cb.onchange = () => {
					if (cb.checked) this.excluded.delete(path);
					else this.excluded.add(path);
					this.renderList(listEl, allFiles, countEl);
				};
			}
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
