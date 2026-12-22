import { App, getIconIds, Modal, normalizePath, Notice, setIcon, TFile } from 'obsidian';
import { EMOJIS, randomEmoji, searchEmoji } from './emoji';
import { GRADIENTS } from './util';
import { tx } from '../i18n';

/** Common Italian search terms mapped to Lucide English icon keywords. */
const ICON_IT_SYNONYMS: Record<string, string[]> = {
	aereo: ['plane'],
	acqua: ['droplet', 'waves'],
	albero: ['tree'],
	allarme: ['alarm', 'bell', 'alert', 'siren'],
	animale: ['dog', 'cat', 'bird', 'fish', 'bug'],
	appunto: ['file-text', 'sticky-note', 'notebook'],
	apri: ['folder-open', 'external-link'],
	archivio: ['archive', 'box'],
	auto: ['car'],
	avviso: ['alert', 'bell'],
	bandiera: ['flag'],
	batteria: ['battery'],
	bici: ['bike'],
	bocca: ['smile'],
	borsa: ['briefcase', 'shopping-bag'],
	buio: ['moon'],
	caffè: ['coffee'],
	calendario: ['calendar'],
	campana: ['bell'],
	carica: ['upload'],
	carrello: ['shopping-cart'],
	cartella: ['folder'],
	casa: ['home'],
	cerca: ['search'],
	cestino: ['trash'],
	chiave: ['key'],
	cibo: ['utensils', 'apple', 'pizza', 'cake'],
	codice: ['code', 'terminal', 'braces'],
	collegamento: ['link'],
	condividi: ['share'],
	copia: ['copy'],
	croce: ['x', 'cross'],
	cuffie: ['headphones'],
	cuore: ['heart'],
	database: ['database'],
	diario: ['book-open', 'notebook', 'calendar'],
	documento: ['file-text', 'file'],
	etichetta: ['tag'],
	faccina: ['smile', 'frown', 'laugh'],
	forbici: ['scissors'],
	foto: ['image', 'camera'],
	freccia: ['arrow', 'chevron'],
	frecce: ['arrow', 'arrows', 'chevrons'],
	fuoco: ['flame'],
	grafico: ['chart', 'trending'],
	gruppo: ['users'],
	idea: ['lightbulb', 'sparkles'],
	immagine: ['image'],
	impostazioni: ['settings', 'sliders', 'cog'],
	incolla: ['clipboard'],
	lampadina: ['lightbulb'],
	lavoro: ['briefcase'],
	libro: ['book'],
	lista: ['list'],
	lucchetto: ['lock', 'unlock'],
	luce: ['sun', 'lightbulb'],
	luna: ['moon'],
	mano: ['hand'],
	mappa: ['map', 'pin'],
	matita: ['pencil', 'pen'],
	messaggio: ['message', 'mail'],
	microfono: ['mic'],
	mondo: ['globe', 'earth'],
	musica: ['music'],
	muto: ['volume-x', 'mic-off'],
	negozio: ['store', 'shopping-bag'],
	neve: ['snowflake'],
	nota: ['file-text', 'sticky-note', 'notebook'],
	nuvola: ['cloud'],
	occhio: ['eye'],
	orologio: ['clock', 'watch'],
	pagina: ['file', 'file-text'],
	penna: ['pen', 'pencil'],
	persona: ['user'],
	pianeta: ['globe', 'orbit'],
	pianta: ['sprout', 'leaf', 'flower'],
	pioggia: ['cloud-rain', 'umbrella'],
	posta: ['mail', 'inbox'],
	razzo: ['rocket'],
	regalo: ['gift'],
	rete: ['network', 'globe', 'wifi'],
	ripeti: ['repeat', 'refresh'],
	salute: ['heart-pulse', 'activity'],
	salva: ['save'],
	scarica: ['download'],
	scienza: ['flask', 'microscope', 'atom'],
	scudo: ['shield'],
	segnalibro: ['bookmark'],
	sincronizza: ['refresh'],
	soldi: ['coins', 'dollar', 'euro', 'wallet'],
	sole: ['sun'],
	spunta: ['check'],
	stampa: ['printer'],
	stella: ['star'],
	suono: ['volume'],
	tabella: ['table', 'grid'],
	taglia: ['scissors'],
	tempo: ['clock', 'timer', 'hourglass'],
	terminale: ['terminal'],
	treno: ['train'],
	trofeo: ['trophy', 'award'],
	video: ['video', 'film'],
};

function matchesLucideIcon(id: string, rawQuery: string): boolean {
	const clean = rawQuery.trim().toLowerCase();
	if (!clean) return true;
	const slug = clean.replace(/\s+/g, '-');
	if (id.includes(slug)) return true;
	const terms = clean.split(/\s+/).filter(Boolean);
	return terms.every((term) => {
		if (id.includes(term)) return true;
		const syns = ICON_IT_SYNONYMS[term];
		return !!syns && syns.some((s) => id.includes(s));
	});
}

const CHUNK_SIZE = 240;

/** Icon picker: full Unicode emoji tab + full Lucide icon tab + remove. */
export class IconPicker extends Modal {
	private tab: 'emoji' | 'icons' = 'emoji';
	private query = '';
	private grid!: HTMLElement;
	private renderSeq = 0;
	private rafId: number | null = null;
	constructor(app: App, private onPick: (icon: string | null) => void, private hasIcon = true, private lucideOnly = false) {
		super(app);
		if (lucideOnly) this.tab = 'icons';
	}
	onOpen() {
		this.modalEl.addClass('ambraia-picker');
		const top = this.contentEl.createDiv('ambraia-picker-tabs');
		const tabs: [typeof this.tab, string][] = this.lucideOnly
			? [['icons', tx('Icone')]]
			: [
					['emoji', tx('Emoji')],
					['icons', tx('Icone')],
				];
		const tabEls: HTMLElement[] = [];
		for (const [id, label] of tabs) {
			const t = top.createDiv({ cls: 'ambraia-tab', text: label });
			if (id === this.tab) t.addClass('is-active');
			t.onclick = () => {
				this.tab = id;
				tabEls.forEach((e) => e.removeClass('is-active'));
				t.addClass('is-active');
				this.renderGrid();
			};
			tabEls.push(t);
		}
		top.createDiv('ambraia-spacer');
		if (!this.lucideOnly) {
			const rnd = top.createDiv({ cls: 'ambraia-tab', text: tx('Casuale') });
			rnd.onclick = () => this.pick(randomEmoji());
		}
		if (this.hasIcon) {
			const rm = top.createDiv({ cls: 'ambraia-tab', text: tx('Rimuovi') });
			rm.onclick = () => this.pick(null);
		}
		const input = this.contentEl.createEl('input', { type: 'search', cls: 'ambraia-picker-search', attr: { placeholder: tx('Cerca… (anche in italiano)') } });
		input.addEventListener('input', () => {
			this.query = input.value;
			this.renderGrid();
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				const first = this.grid.querySelector<HTMLElement>('.ambraia-picker-item');
				first?.click();
			}
		});
		this.grid = this.contentEl.createDiv('ambraia-picker-grid');
		this.renderGrid();
		window.setTimeout(() => input.focus(), 10);
	}
	private pick(v: string | null) {
		this.onPick(v);
		this.close();
	}
	private cancelBatch() {
		this.renderSeq++;
		if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
	}
	private renderInChunks<T>(items: T[], draw: (item: T) => void) {
		const seq = this.renderSeq;
		let idx = 0;
		const pump = () => {
			if (seq !== this.renderSeq) return;
			const end = Math.min(idx + CHUNK_SIZE, items.length);
			for (; idx < end; idx++) draw(items[idx]);
			if (idx < items.length) {
				if (typeof window.requestAnimationFrame === 'function') this.rafId = window.requestAnimationFrame(pump);
				else pump();
			} else {
				this.rafId = null;
			}
		};
		pump();
	}
	private renderGrid() {
		this.cancelBatch();
		this.grid.empty();
		this.grid.toggleClass('is-icons', this.tab === 'icons');
		if (this.tab === 'emoji') {
			const items = searchEmoji(this.query);
			if (!items.length && this.query.trim()) {
				// allow typing/pasting an arbitrary emoji or character
				const q = this.query.trim();
				const b = this.grid.createDiv({ cls: 'ambraia-picker-item', text: q });
				b.onclick = () => this.pick(q);
				return;
			}
			this.renderInChunks(items, (e) => {
				const b = this.grid.createDiv({ cls: 'ambraia-picker-item', text: e.char, attr: { 'aria-label': e.keywords.split(' ')[0] ?? '' } });
				b.onclick = () => this.pick(e.char);
			});
		} else {
			const ids = getIconIds().filter((id) => id.startsWith('lucide-') && matchesLucideIcon(id, this.query));
			if (!ids.length) {
				this.grid.createDiv({ cls: 'ambraia-empty', text: tx('Nessuna icona trovata') });
				return;
			}
			this.renderInChunks(ids, (id) => {
				const b = this.grid.createDiv({ cls: 'ambraia-picker-item', attr: { 'aria-label': id.slice(7) } });
				setIcon(b, id);
				b.onclick = () => this.pick(id);
			});
		}
	}
	onClose() {
		this.cancelBatch();
		this.contentEl.empty();
	}
}

export function pickIcon(app: App, hasIcon = true, lucideOnly = false): Promise<string | null | undefined> {
	return new Promise((res) => {
		let picked = false;
		const m = new IconPicker(
			app,
			(v) => {
				picked = true;
				res(v);
			},
			hasIcon,
			lucideOnly,
		);
		const close = m.onClose.bind(m);
		m.onClose = () => {
			close();
			if (!picked) res(undefined);
		};
		m.open();
	});
}

/** Cover picker: CSS color gradients, device upload, external link. */
export class BannerPicker extends Modal {
	private tab: 'colors' | 'link' | 'upload' = 'colors';
	private body!: HTMLElement;
	constructor(app: App, private sourcePath: string, private onPick: (v: string | null) => void, private hasBanner = true, private optimize = true) {
		super(app);
	}
	onOpen() {
		this.modalEl.addClass('ambraia-picker', 'ambraia-banner-picker');
		const top = this.contentEl.createDiv('ambraia-picker-tabs');
		const tabs: [typeof this.tab, string][] = [
			['colors', tx('Colori')],
			['upload', tx('Carica')],
			['link', tx('Link')],
		];
		const els: HTMLElement[] = [];
		for (const [id, label] of tabs) {
			const t = top.createDiv({ cls: 'ambraia-tab', text: label });
			if (id === this.tab) t.addClass('is-active');
			t.onclick = () => {
				this.tab = id;
				els.forEach((e) => e.removeClass('is-active'));
				t.addClass('is-active');
				this.render();
			};
			els.push(t);
		}
		top.createDiv('ambraia-spacer');
		if (this.hasBanner) {
			const rm = top.createDiv({ cls: 'ambraia-tab', text: tx('Rimuovi') });
			rm.onclick = () => this.pick(null);
		}
		this.body = this.contentEl.createDiv('ambraia-picker-body');
		this.render();
	}
	private pick(v: string | null) {
		this.onPick(v);
		this.close();
	}
	private render() {
		const b = this.body;
		b.empty();
		if (this.tab === 'colors') {
			b.createDiv({ cls: 'ambraia-picker-label', text: tx('Colori') });
			const g = b.createDiv('ambraia-cover-grid');
			GRADIENTS.forEach((css, i) => {
				const c = g.createDiv({ cls: 'ambraia-cover-swatch', attr: { role: 'button', tabindex: '0', 'aria-label': tx('Gradiente {0}', i + 1) } });
				c.setCssStyles({ background: css });
				c.onclick = () => this.pick(`gradient:${i}`);
				c.addEventListener('keydown', (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						this.pick(`gradient:${i}`);
					}
				});
			});
		} else if (this.tab === 'link') {
			const input = b.createEl('input', { type: 'url', cls: 'ambraia-picker-search', attr: { placeholder: tx('Incolla il link di un’immagine (https://…)') } });
			const btn = b.createEl('button', { text: tx('Usa questo link'), cls: 'mod-cta' });
			const go = () => {
				const v = input.value.trim();
				if (!/^https?:\/\//i.test(v)) return new Notice(tx('Inserisci un link che inizia con https://'));
				this.pick(v);
			};
			btn.onclick = go;
			input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
			window.setTimeout(() => input.focus(), 10);
		} else {
			const drop = b.createDiv({ cls: 'ambraia-dropzone', text: tx('Trascina qui un’immagine oppure clicca per sceglierla') });
			const file = b.createEl('input', { type: 'file', attr: { accept: 'image/*', style: 'display:none' } });
			drop.onclick = () => file.click();
			const upload = async (f: File | undefined | null) => {
				if (!f) return;
				if (!f.type.startsWith('image/') && !/\.(png|jpe?g|gif|webp|avif|jxl|bmp|svg|heic|heif|tiff?)$/i.test(f.name)) {
					new Notice(tx('Seleziona un file immagine valido.'));
					return;
				}
				if (f.size > 25 * 1024 * 1024) {
					new Notice(tx('Immagine troppo grande (max 25 MB).'));
					return;
				}
				try {
					// Save uploaded cover as a vault attachment instead of bloating YAML frontmatter with base64 (#160)
					const saved = await saveAttachment(this.app, f, this.sourcePath, this.optimize);
					this.pick(this.linkTo(saved));
				} catch (e) {
					new Notice(tx('Caricamento non riuscito: ') + (e instanceof Error ? e.message : String(e)));
				}
			};
			file.onchange = () => upload(file.files?.[0]);
			drop.addEventListener('dragover', (e) => {
				e.preventDefault();
				drop.addClass('is-over');
			});
			drop.addEventListener('dragleave', () => drop.removeClass('is-over'));
			drop.addEventListener('drop', (e) => {
				e.preventDefault();
				drop.removeClass('is-over');
				void upload(e.dataTransfer?.files?.[0]);
			});
		}
	}

	private linkTo(f: TFile): string {
		return `[[${this.app.metadataCache.fileToLinktext(f, this.sourcePath, false)}]]`;
	}
	onClose() {
		this.contentEl.empty();
	}
}

export function toBase64(buf: ArrayBuffer): string {
	const bytes = new Uint8Array(buf);
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
	}
	return btoa(binary);
}

export async function fileToDataUrl(f: Blob, name: string, optimize = true): Promise<string> {
	const { data, ext } = optimize ? await optimizeImage(f, name) : { data: await f.arrayBuffer(), ext: (name.split('.').pop() || 'png').toLowerCase() };
	const mime = ext === 'webp' ? 'image/webp' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp';
	return `data:${mime};base64,${toBase64(data)}`;
}

/**
 * Makes a picked/pasted image lighter when it is worth it: large photos are scaled down to 2400 px
 * and re-encoded as WebP, entirely on the device. Keeps the original when it would not shrink.
 */
export async function optimizeImage(f: Blob, name: string): Promise<{ data: ArrayBuffer; ext: string }> {
	const raw = await f.arrayBuffer();
	const ext = (name.split('.').pop() || 'png').toLowerCase();
	if (!/^(png|jpe?g|webp|bmp)$/.test(ext) || raw.byteLength < 200_000 || typeof createImageBitmap !== 'function') return { data: raw, ext };
	try {
		const bmp = await createImageBitmap(f);
		const scale = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
		const c = createEl('canvas');
		c.width = Math.max(1, Math.round(bmp.width * scale));
		c.height = Math.max(1, Math.round(bmp.height * scale));
		c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
		bmp.close?.();
		const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', ext === 'png' ? 0.92 : 0.85));
		if (!blob || blob.type !== 'image/webp' || blob.size > raw.byteLength * 0.85) {
			// iOS WKWebView fallback when WebP canvas encoding is unsupported (#325); never drop PNG alpha
			if (ext !== 'png') {
				const jpg = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
				if (jpg && jpg.type === 'image/jpeg' && jpg.size < raw.byteLength * 0.8) {
					return { data: await jpg.arrayBuffer(), ext: 'jpg' };
				}
			}
			return { data: raw, ext };
		}
		return { data: await blob.arrayBuffer(), ext: 'webp' };
	} catch {
		return { data: raw, ext };
	}
}

export async function saveAttachment(app: App, f: File, sourcePath: string, optimize = false): Promise<TFile> {
	const base = f.name.replace(/\.[^.]+$/, '') || tx('immagine');
	const { data, ext } = optimize ? await optimizeImage(f, f.name || 'image.png') : { data: await f.arrayBuffer(), ext: (f.name.split('.').pop() || 'png').toLowerCase() };
	const fm = app.fileManager as unknown as { getAvailablePathForAttachment(name: string, src: string): Promise<string> };
	const path = normalizePath(await fm.getAvailablePathForAttachment(`${base}.${ext}`, sourcePath));
	return app.vault.createBinary(path, data);
}

export function pickBanner(app: App, sourcePath: string, hasBanner: boolean, optimize = true): Promise<string | null | undefined> {
	return new Promise((res) => {
		let picked = false;
		const m = new BannerPicker(
			app,
			sourcePath,
			(v) => {
				picked = true;
				res(v);
			},
			hasBanner,
			optimize,
		);
		const close = m.onClose.bind(m);
		m.onClose = () => {
			close();
			if (!picked) res(undefined);
		};
		m.open();
	});
}

export { EMOJIS };
