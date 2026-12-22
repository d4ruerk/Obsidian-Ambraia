import { App, Menu, Notice, PluginSettingTab, setIcon, Setting, type SettingDefinitionItem } from 'obsidian';
import { formatBytes } from './sync/health';
import type AmbraiaPlugin from './main';
import { LogModal, SyncManager } from './sync/manager';
import { CloudFolderPickerModal, NoteSyncPickerModal, PendingPathsModal } from './sync/modals';
import { ImageOptimizeModal } from './media/imageOptimizer';
import { EncryptionModal, KEYMODE_HELP, newKeyFields, PairModal, SetupMode, SetupModal } from './sync/setupModal';
import { MIN_STRENGTH, strength, WrongKeyError } from './sync/crypto';
import { DeviceEntry, deviceId, deviceName, NotAllowedError, setDeviceName } from './sync/devices';
import { helpButton } from './sync/help';
import { cleanPath } from './sync/http';
import { isDesktopFs } from './sync/providers/localFolder';
import { LANGS, setLanguage } from './i18n';
import { confirm, destructive, prompt } from './ui/util';
import { MODE_LABELS } from './ai/manager';
import { modelLabel, PRESETS, preset } from './ai/providers';
import { ShortcutsModal } from './editor/shortcuts';
import { tx } from './i18n';
import { CommandPicker, commandsOf, NATIVE_NAV, navLabel } from './ui/navButtons';
import { pickIcon } from './ui/pickers';
import { brandBadge } from './ui/brands';
import { PROVIDERS } from './sync/providers';
import { KEY_WARNING, riskConfirm } from './safety';

type BoolKey = { [K in keyof AmbraiaPlugin['settings']]-?: AmbraiaPlugin['settings'][K] extends boolean ? K : never }[keyof AmbraiaPlugin['settings']];

export const REPO_URL = 'https://github.com/d4ruerk/Obsidian-Ambraia';
export const DONATE_URL = 'https://ko-fi.com/d4ruerk';

/** A Setting with a segmented control (a few options, all visible) instead of a dropdown. */
export function segmented<T extends string>(parent: HTMLElement, name: string, desc: string, options: [T, string][], value: T, onChange: (v: T) => void | Promise<void>): Setting {
	const st = new Setting(parent).setName(name);
	if (desc) st.setDesc(desc);
	const seg = st.controlEl.createDiv({ cls: 'ambraia-seg', attr: { role: 'radiogroup', 'aria-label': name } });
	for (const [v, label] of options) {
		const b = seg.createEl('button', { text: label, attr: { role: 'radio', 'aria-checked': String(v === value), 'data-value': v } });
		if (v === value) b.addClass('is-active');
		b.onclick = async () => {
			seg.querySelectorAll('button').forEach((x) => {
				x.toggleClass('is-active', x === b);
				x.setAttr('aria-checked', String(x === b));
			});
			await onChange(v);
		};
	}
	return st;
}

/** Collapsible "Avanzate" box at the end of a section. */
function advanced(parent: HTMLElement, label = tx('Avanzate')): HTMLElement {
	const d = parent.createEl('details', { cls: 'ambraia-settings-adv' });
	d.createEl('summary', { text: label });
	return d.createDiv('ambraia-settings-adv-body');
}

function group(parent: HTMLElement, title?: string, desc?: string): HTMLElement {
	const g = parent.createDiv('ambraia-set-group');
	if (title) g.createDiv({ cls: 'ambraia-set-group-title', text: title });
	if (desc) g.createDiv({ cls: 'ambraia-set-group-desc', text: desc });
	return g;
}

/** (?) next to a group title. */
function groupHelp(g: HTMLElement, title: string, lines: string[]) {
	const t = g.querySelector<HTMLElement>('.ambraia-set-group-title');
	if (t) helpButton(t, title, lines);
}

/** The sections of the settings, shown as tabs in a floating bar at the top. */
export type SectionId = 'general' | 'editor' | 'sync' | 'ai' | 'calendar';
export const SECTION_IDS: SectionId[] = ['general', 'editor', 'sync', 'ai'];

export class AmbraiaSettingTab extends PluginSettingTab {
	private statusLine: HTMLElement | null = null;
	private subscribed = false;
	private navOpen = false;
	/** Section shown in the page: the first one every time the settings are opened. */
	private section: SectionId = 'general';
	private bodyEl: HTMLElement | null = null;
	private tabsEl: HTMLElement | null = null;
	private dragRaf = 0;
	private hoverBound = false;
	/** Re-draws the section currently open (the tab bar stays where it is). */
	private redraw: () => void = () => this.renderSection();

	constructor(
		app: App,
		private plugin: AmbraiaPlugin,
	) {
		super(app, plugin);
	}

	private get s() {
		return this.plugin.settings;
	}

	private async save(refresh = false) {
		await this.plugin.saveSettings();
		if (refresh) this.plugin.refreshDecorations();
	}

	private toggle(parent: HTMLElement, name: string, desc: string, key: BoolKey, after?: (v: boolean) => void | Promise<void>): Setting {
		return new Setting(parent)
			.setName(name)
			.setDesc(desc)
			.addToggle((t) =>
				t.setValue(this.s[key]).onChange(async (v) => {
					(this.s[key]) = v;
					await this.save(true);
					await after?.(v);
				}),
			);
	}

	/** Obsidian 1.13+ declarative settings API: exposes Ambraia settings to Settings Search. */
	getControlValue(key: string): unknown {
		return (this.s as unknown as Record<string, unknown>)[key];
	}

	setControlValue(key: string, value: unknown): void {
		const bag = this.s as unknown as Record<string, unknown>;
		bag[key] = value;
		if (key === 'ambraiaTheme' || key === 'minimalUI') {
			this.s.ambraiaTheme = Boolean(value);
			this.s.minimalUI = Boolean(value);
		}
		if (key === 'language') {
			setLanguage(String(value || 'auto'));
			this.plugin.explorer?.refreshNav?.();
		}
		void this.save(true);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const langOptions: Record<string, string> = { auto: tx('Automatica'), ...LANGS };
		return [
			{
				type: 'group',
				heading: tx('Generale'),
				items: [
					{
						name: tx('Lingua'),
						desc: tx('“Automatica” usa la lingua di Obsidian.'),
						control: { type: 'dropdown', key: 'language', defaultValue: 'auto', options: langOptions },
					},
					{
						name: tx('Nuova Interfaccia e Tema Ambraia'),
						desc: tx('Rinnova l’aspetto di Obsidian con il Tema Ambraia: barre laterali morbide, schede e menu arrotondati, tipografia, colori, tabelle e callout curati in chiaro e in scuro.'),
						control: { type: 'toggle', key: 'ambraiaTheme', defaultValue: true },
					},
					{
						name: tx('Nascondi le proprietà'),
						control: { type: 'toggle', key: 'hideProperties', defaultValue: true },
					},
					{
						name: tx('Mostra copertina e icona'),
						control: { type: 'toggle', key: 'showHeader', defaultValue: true },
					},
					{
						name: tx('Icone nell’esplora file'),
						control: { type: 'toggle', key: 'explorerIcons', defaultValue: true },
					},
					{
						name: tx('Note cartella'),
						control: { type: 'toggle', key: 'folderNotes', defaultValue: true },
					},
					{
						name: tx('Menu nota compatto'),
						control: { type: 'toggle', key: 'compactNoteMenu', defaultValue: true },
					},
					{
						name: tx('Aggiorna i link automaticamente'),
						control: { type: 'toggle', key: 'autoUpdateLinks', defaultValue: true },
					},
				],
			},
			{
				type: 'group',
				heading: tx('Editor'),
				items: [
					{
						name: tx('Menu slash'),
						control: { type: 'toggle', key: 'slashMenu', defaultValue: true },
					},
					{
						name: tx('Barra di selezione'),
						control: { type: 'toggle', key: 'selectionToolbar', defaultValue: true },
					},
					{
						name: tx('Barra immagini'),
						control: { type: 'toggle', key: 'imageToolbar', defaultValue: true },
					},
					{
						name: tx('Menzioni con @'),
						control: { type: 'toggle', key: 'mentions', defaultValue: true },
					},
					{
						name: tx('Icone nei link interni'),
						control: { type: 'toggle', key: 'linkIcons', defaultValue: true },
					},
					{
						name: tx('Scorciatoie da tastiera'),
						control: { type: 'toggle', key: 'shortcuts', defaultValue: true },
					},
					{
						name: tx('Lista attività numerata'),
						desc: tx('Rende interattive e numerabili le liste attività come [1], [ ] 1 o 1 [ ].'),
						control: { type: 'toggle', key: 'numberedTasks', defaultValue: true },
					},
					{
						name: tx('Ottimizza le immagini'),
						desc: tx('Le immagini grandi aggiunte con Ambraia vengono ridotte e salvate in WebP: occupano molto meno spazio.'),
						control: { type: 'toggle', key: 'optimizeImages', defaultValue: true },
					},
					{
						name: tx('Formato immagini'),
						desc: tx('Formato di destinazione per l’ottimizzazione delle immagini del vault.'),
						control: {
							type: 'dropdown',
							key: 'imageFormat',
							defaultValue: 'webp',
							options: { webp: 'WebP', avif: 'AVIF', jpeg: 'JPEG', original: tx('Originale') },
						},
					},
					{
						name: tx('Ottimizza automaticamente le nuove immagini'),
						desc: tx('Converte le nuove immagini appena create nel vault (ignora quelle scaricate dalla sincronizzazione).'),
						control: { type: 'toggle', key: 'autoOptimizeImages', defaultValue: false },
					},
				],
			},
			{
				type: 'group',
				heading: tx('Calendario'),
				items: [
					{
						name: tx('Mostra attività con scadenza'),
						control: { type: 'toggle', key: 'calendarShowTasks', defaultValue: true },
					},
					{
						name: tx('Apri calendario all’avvio'),
						control: { type: 'toggle', key: 'calendarOnStart', defaultValue: true },
					},
					{
						name: tx('Note settimanali'),
						control: { type: 'toggle', key: 'weeklyNotes', defaultValue: false },
					},
				],
			},
			{
				type: 'group',
				heading: tx('Sincronizzazione'),
				items: [
					{
						name: tx('Sincronizza le note'),
						control: { type: 'toggle', key: 'syncNotes', defaultValue: true },
					},
					{
						name: tx('Sincronizza impostazioni'),
						control: { type: 'toggle', key: 'syncConfigSettings', defaultValue: true },
					},
					{
						name: tx('Sincronizza aspetto'),
						control: { type: 'toggle', key: 'syncConfigAppearance', defaultValue: true },
					},
					{
						name: tx('Sincronizza plugin'),
						control: { type: 'toggle', key: 'syncConfigPlugins', defaultValue: true },
					},
					{
						name: tx('Indicatore nella barra di stato'),
						control: { type: 'toggle', key: 'syncStatusBar', defaultValue: true },
					},
					{
						name: tx('Notifica conflitti'),
						control: { type: 'toggle', key: 'notifyConflicts', defaultValue: true },
					},
					{
						name: tx('Notifiche di sistema'),
						control: { type: 'toggle', key: 'notifySystem', defaultValue: true },
					},
				],
			},
			{
				type: 'group',
				heading: tx('AI'),
				items: [
					{
						name: tx('Abilita AI'),
						control: { type: 'toggle', key: 'aiEnabled', defaultValue: false },
					},
					{
						name: tx('Memoria a lungo termine'),
						control: { type: 'toggle', key: 'aiMemory', defaultValue: false },
					},
					{
						name: tx('Modalità predefinita AI'),
						control: {
							type: 'dropdown',
							key: 'aiDefaultMode',
							defaultValue: 'chat',
							options: { chat: tx('Chat'), vault: tx('Vault'), agent: tx('Agente') },
						},
					},
					{
						name: tx('Ricerca web AI'),
						control: {
							type: 'dropdown',
							key: 'aiWebSearch',
							defaultValue: 'auto',
							options: { off: tx('Disattivata'), auto: tx('Automatica'), searxng: 'SearXNG' },
						},
					},
				],
			},
			{
				name: '',
				searchable: false,
				render: () => {
					this.render();
				},
			},
		];
	}

	private sections(): { id: SectionId; icon: string; name: string; desc: string; draw: (el: HTMLElement) => void }[] {
		return [
			{ id: 'general', icon: 'sliders-horizontal', name: tx('Generale'), desc: tx('Lingua, nuova interfaccia, calendario ed esplora file.'), draw: (el) => this.general(el) },
			{ id: 'editor', icon: 'pencil', name: tx('Scrittura'), desc: tx('Pagine, menu “/” e “@”, formattazione, proprietà e immagini.'), draw: (el) => this.editor(el) },
			{ id: 'sync', icon: 'refresh-cw', name: tx('Sincronizzazione'), desc: tx('Servizi cloud, cifratura end-to-end e dispositivi.'), draw: (el) => this.syncTab(el) },
			{ id: 'ai', icon: 'sparkles', name: tx('AI'), desc: tx('Assistente AI facoltativo, modelli e privacy.'), draw: (el) => renderAiSettings(el, this.plugin, this.redraw) },
		];
	}

	private render(): void {
		if (!this.subscribed) {
			this.subscribed = true;
			this.plugin.sync.onChange(() => this.updateStatus());
		}
		const el = this.containerEl;
		if (!this.hoverBound) {
			this.hoverBound = true;
			el.addEventListener('mouseenter', () => document.body.addClass('ambraia-settings-hover'));
			el.addEventListener('mouseleave', () => document.body.removeClass('ambraia-settings-hover'));
		}
		el.empty();
		el.addClass('ambraia-settings', 'ambraia-settings-tabbed');
		const bar = el.createDiv({ cls: 'ambraia-set-tabs-wrap' });
		const tabs = (this.tabsEl = bar.createDiv({ cls: 'ambraia-set-tabs', attr: { role: 'tablist', 'aria-label': 'Ambraia' } }));
		const list = this.sections();
		for (const sec of list) {
			const b = tabs.createEl('button', {
				cls: 'ambraia-set-tab',
				attr: { role: 'tab', id: `ambraia-tab-${sec.id}`, 'data-section': sec.id, 'aria-controls': 'ambraia-set-panel', 'aria-description': sec.desc },
			});
			setIcon(b.createSpan({ cls: 'ambraia-set-tab-icon' }), sec.icon);
			b.createSpan({ cls: 'ambraia-set-tab-label', text: sec.name });
			if (sec.id === 'sync') b.createSpan({ cls: 'ambraia-set-tab-dot' });
			b.onclick = () => this.openSection(sec.id);
			b.addEventListener('keydown', (ev: KeyboardEvent) => {
				const i = SECTION_IDS.indexOf(sec.id);
				const rtl = el.closest('.ambraia-rtl') !== null;
				let next = -1;
				if (ev.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) next = (i + 1) % list.length;
				else if (ev.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) next = (i - 1 + list.length) % list.length;
				else if (ev.key === 'Home') next = 0;
				else if (ev.key === 'End') next = list.length - 1;
				if (next < 0) return;
				ev.preventDefault();
				this.openSection(SECTION_IDS[next]);
				tabs.querySelector<HTMLElement>(`[data-section="${SECTION_IDS[next]}"]`)?.focus();
			});
		}
		this.glider = tabs.createDiv({ cls: 'ambraia-set-tabs-glider', attr: { 'aria-hidden': 'true' } });
		// follows the bar when the window, the font or the language change its size
		this.gliderObserver?.disconnect();
		if (typeof ResizeObserver !== 'undefined') {
			this.gliderObserver = new ResizeObserver(() => this.placeGlider(true));
			this.gliderObserver.observe(tabs);
		}
		this.dragTabs(tabs);
		this.bodyEl = el.createDiv({ cls: 'ambraia-set-panel', attr: { id: 'ambraia-set-panel', role: 'tabpanel' } });
		this.footer(el);
		this.renderSection();
	}

	private glider: HTMLElement | null = null;

	/** Moves the glass indicator under the active tab (animated by CSS). */
	private gliderObserver: ResizeObserver | null = null;

	private placeGlider(instant = false) {
		const g = this.glider;
		const tabs = this.tabsEl;
		const tab = tabs?.querySelector<HTMLElement>('.ambraia-set-tab.is-active');
		if (!g || !tab || !tabs) return;
		g.dataset.section = tab.dataset.section ?? this.section;
		// not laid out yet (settings still opening): hidden until a real size is known
		g.toggleClass('is-hidden', !tab.offsetWidth);
		if (!tab.offsetWidth) return;
		g.toggleClass('is-instant', instant || !g.style.width || g.style.width === '0px');
		g.setCssStyles({ width: `${tab.offsetWidth}px`, transform: `translate3d(${tab.offsetLeft}px, 0, 0)` });
		// the bar may scroll sideways (narrow windows, phones): bring the active tab fully in view
		const left = tab.offsetLeft - 24;
		const right = tab.offsetLeft + tab.offsetWidth + 24 - tabs.clientWidth;
		if (left < tabs.scrollLeft) tabs.scrollTo?.({ left: Math.max(0, left), behavior: instant ? 'auto' : 'smooth' });
		else if (right > tabs.scrollLeft) tabs.scrollTo?.({ left: right, behavior: instant ? 'auto' : 'smooth' });
		this.updateEdges();
	}

	/** Soft fades on the sides of the bar when more tabs are hidden in that direction. */
	private updateEdges() {
		const tabs = this.tabsEl;
		const wrap = tabs?.parentElement;
		if (!tabs || !wrap) return;
		const max = tabs.scrollWidth - tabs.clientWidth;
		wrap.toggleClass('can-scroll-start', tabs.scrollLeft > 2);
		wrap.toggleClass('can-scroll-end', max > 2 && tabs.scrollLeft < max - 2);
	}

	/**
	 * Smooth Liquid Glass pointer drag across tabs: uses a single rAF physics loop with subpixel
	 * interpolation and zero competing CSS transitions so the lens never stutters or trembles.
	 */
	private dragTabs(tabs: HTMLElement) {
		let start = -1;
		let moved = false;
		let pid = -1;
		let lastX = 0;
		let raf = 0;
		let curX = 0;
		let curW = 0;
		let targetX = 0;
		let targetW = 0;

		const tabAt = (x: number) => {
			let best: HTMLElement | null = null;
			let dist = Infinity;
			tabs.querySelectorAll<HTMLElement>('.ambraia-set-tab').forEach((b) => {
				const r = b.getBoundingClientRect();
				const d = x >= r.left && x <= r.right ? 0 : Math.min(Math.abs(r.left - x), Math.abs(r.right - x));
				if (d < dist) {
					dist = d;
					best = b;
				}
			});
			return best as HTMLElement | null;
		};

		const computeTarget = () => {
			const box = tabs.getBoundingClientRect();
			const px = lastX - box.left + tabs.scrollLeft;
			const tabList = Array.from(tabs.querySelectorAll<HTMLElement>('.ambraia-set-tab'));
			if (!tabList.length) return;

			const over = tabAt(lastX);
			tabList.forEach((b) => b.toggleClass('is-hover', b === over));
			if (this.glider && over?.dataset.section) this.glider.dataset.section = over.dataset.section;

			let w = over?.offsetWidth ?? targetW;
			let x = over ? over.offsetLeft : Math.max(4, Math.min(tabs.scrollWidth - w - 4, px - w / 2));

			for (let i = 0; i < tabList.length - 1; i++) {
				const cur = tabList[i];
				const next = tabList[i + 1];
				const curCenter = cur.offsetLeft + cur.offsetWidth / 2;
				const nextCenter = next.offsetLeft + next.offsetWidth / 2;
				if (px >= curCenter && px <= nextCenter) {
					const span = nextCenter - curCenter;
					const progress = span > 0 ? Math.max(0, Math.min(1, (px - curCenter) / span)) : 0;
					w = cur.offsetWidth + (next.offsetWidth - cur.offsetWidth) * progress;
					x = cur.offsetLeft + (next.offsetLeft - cur.offsetLeft) * progress;
					break;
				} else if (i === 0 && px < curCenter) {
					w = cur.offsetWidth;
					x = cur.offsetLeft;
					break;
				} else if (i === tabList.length - 2 && px > nextCenter) {
					w = next.offsetWidth;
					x = next.offsetLeft;
					break;
				}
			}
			targetX = x;
			targetW = w;
		};

		const frame = () => {
			raf = 0;
			const g = this.glider;
			if (start < 0 || !moved || !g) return;
			const box = tabs.getBoundingClientRect();
			const zone = Math.min(56, box.width / 4);
			let v = 0;
			if (lastX < box.left + zone) v = -Math.ceil(((box.left + zone - lastX) / zone) * 10);
			else if (lastX > box.right - zone) v = Math.ceil(((lastX - (box.right - zone)) / zone) * 10);
			if (v) tabs.scrollLeft += v;

			computeTarget();
			curX += (targetX - curX) * 0.34;
			curW += (targetW - curW) * 0.34;
			g.setCssStyles({ width: `${curW.toFixed(2)}px`, transform: `translate3d(${curX.toFixed(2)}px, 0, 0)` });

			if (v || Math.abs(targetX - curX) > 0.25 || Math.abs(targetW - curW) > 0.25) {
				raf = window.requestAnimationFrame(frame);
				this.dragRaf = raf;
			} else {
				this.dragRaf = 0;
			}
		};

		tabs.addEventListener('scroll', () => this.updateEdges(), { passive: true });
		tabs.addEventListener(
			'wheel',
			(e: WheelEvent) => {
				if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
				e.preventDefault();
				tabs.scrollLeft += e.deltaY;
			},
			{ passive: false },
		);
		tabs.addEventListener('pointerdown', (e: PointerEvent) => {
			if (e.pointerType === 'touch') return;
			if (e.button !== 0 || !(e.target as HTMLElement).closest('.ambraia-set-tab')) return;
			start = e.clientX;
			lastX = e.clientX;
			moved = false;
			pid = e.pointerId;
			const active = tabs.querySelector<HTMLElement>('.ambraia-set-tab.is-active');
			curX = active?.offsetLeft ?? 0;
			curW = active?.offsetWidth ?? (this.glider?.offsetWidth || 80);
			targetX = curX;
			targetW = curW;
		});
		tabs.addEventListener('pointermove', (e: PointerEvent) => {
			const g = this.glider;
			if (start < 0 || e.pointerId !== pid || !g) return;
			lastX = e.clientX;
			if (!moved && Math.abs(e.clientX - start) < 6) return;
			if (!moved) {
				moved = true;
				tabs.setPointerCapture?.(pid);
				tabs.addClass('is-dragging');
				g.addClass('is-instant');
			}
			computeTarget();
			if (!raf) raf = window.requestAnimationFrame(frame);
		});
		const end = (e: PointerEvent) => {
			if (start < 0 || e.pointerId !== pid) return;
			start = -1;
			if (raf) window.cancelAnimationFrame(raf);
			raf = 0;
			if (!moved) return;
			tabs.removeClass('is-dragging');
			this.glider?.removeClass('is-instant');
			tabs.querySelectorAll('.is-hover').forEach((b) => b.removeClass('is-hover'));
			const id = tabAt(e.clientX)?.dataset.section as SectionId | undefined;
			// the click that follows a slide must not open the tab where the slide started
			const stop = (ev: Event) => {
				ev.stopPropagation();
				ev.preventDefault();
			};
			tabs.addEventListener('click', stop, { capture: true, once: true });
			window.setTimeout(() => tabs.removeEventListener('click', stop, { capture: true }), 50);
			if (id && id !== this.section) this.openSection(id);
			else this.placeGlider();
		};
		tabs.addEventListener('pointerup', end);
		tabs.addEventListener('pointercancel', end);
	}

	/** Opens one section (tab) of the settings. */
	openSection(id: SectionId) {
		if (!SECTION_IDS.includes(id)) id = 'general';
		const changed = id !== this.section;
		this.section = id;
		if (!this.bodyEl) return this.render();
		this.renderSection();
		if (changed) this.containerEl.scrollTop = 0;
		// Scroll positioning is handled cleanly by placeGlider() without competing scrollIntoView (#21)
	}

	get currentSection(): SectionId {
		return this.section;
	}

	private renderSection() {
		const body = this.bodyEl;
		if (!body) return;
		const sec = this.sections().find((x) => x.id === this.section) ?? this.sections()[0];
		this.targetDots.clear();
		this.statusLine = null;
		body.empty();
		body.setAttr('aria-labelledby', `ambraia-tab-${sec.id}`);
		body.dataset.section = sec.id;
		this.tabsEl?.querySelectorAll<HTMLElement>('.ambraia-set-tab').forEach((b) => {
			const on = b.dataset.section === sec.id;
			b.toggleClass('is-active', on);
			b.setAttr('aria-selected', String(on));
			b.setAttr('tabindex', on ? '0' : '-1');
		});
		sec.draw(body);
		this.updateStatus();
		// measured after layout (the tab labels may change width with the language)
		window.requestAnimationFrame(() => this.placeGlider());
	}

	/** Credits: name and version on the left; donation, GitHub, legal notes and privacy on one row. */
	private footer(parent: HTMLElement) {
		const f = parent.createDiv('ambraia-set-footer');
		const who = f.createDiv('ambraia-set-footer-who');
		who.createDiv({ cls: 'ambraia-set-footer-name', text: `Ambraia ${this.plugin.manifest.version}` });
		who.createDiv({ cls: 'ambraia-set-footer-by', text: tx('di {0}', this.plugin.manifest.author || 'd4ruerk') });
		const links = f.createDiv('ambraia-set-footer-links');
		const link = (icon: string, text: string, href: string, cls = '') => {
			const a = links.createEl('a', { cls: `ambraia-set-footer-link ${cls}`.trim(), href, attr: { target: '_blank', rel: 'noopener noreferrer' } });
			setIcon(a.createSpan('ambraia-set-footer-link-icon'), icon);
			a.createSpan({ text });
			return a;
		};
		// optional: Ambraia stays free and complete, nothing is unlocked by donating
		link('heart', tx('Donazione'), DONATE_URL, 'ambraia-donate').setAttr('aria-description', tx('Facoltativo: Ambraia resta gratuito e completo.'));
		link('github', 'GitHub', REPO_URL);
		link('scale', tx('Note legali'), REPO_URL + '/blob/main/LEGAL.md');
		link('shield-check', tx('Privacy'), REPO_URL + '/blob/main/PRIVACY.md');
	}

	// ------------------------------------------------------------------ Generale

	private general(el: HTMLElement) {
		const look = group(el);
		new Setting(look)
			.setName(tx('Lingua'))
			.setDesc(tx('“Automatica” usa la lingua di Obsidian.'))
			.addDropdown((d) => {
				d.addOption('auto', tx('Automatica'));
				for (const [k, v] of Object.entries(LANGS)) d.addOption(k, v);
				d.setValue(this.s.language || 'auto').onChange(async (v) => {
					this.s.language = v;
					setLanguage(v);
					await this.save(true);
					this.plugin.explorer?.refreshNav?.();
					this.render();
				});
			});

		const ui = group(el, tx('Nuova Interfaccia'));
		new Setting(ui)
			.setName(tx('Nuova Interfaccia e Tema Ambraia'))
			.setDesc(tx('Rinnova l’aspetto di Obsidian con il Tema Ambraia: barre laterali morbide, schede e menu arrotondati, tipografia, colori, tabelle e callout curati in chiaro e in scuro.'))
			.addToggle((t) =>
				t.setValue(this.s.minimalUI || this.s.ambraiaTheme).onChange(async (v) => {
					this.s.minimalUI = v;
					this.s.ambraiaTheme = v;
					await this.save();
					this.redraw();
				}),
			);

		renderCalendarSettings(el, this.plugin, this.redraw);

		this.explorerGroup(el);

		this.ribbonGroup(el);

		renderShareSettings(el, this.plugin, this.redraw);

		const resetCard = group(el);
		resetCard.addClass('ambraia-set-reset');
		new Setting(resetCard)
			.setName(tx('Ripristina le impostazioni predefinite'))
			.setDesc(tx('Riporta ogni opzione al valore iniziale. Servizi cloud, preferiti, icone e viste salvate restano come sono.'))
			.addButton((b) =>
				b.setButtonText(tx('Ripristina…')).onClick(async () => {
					if (!(await confirm(this.app, tx('Ripristinare le impostazioni predefinite?'), tx('Servizi cloud, preferiti, spazi, icone e viste salvate restano come sono.'), tx('Ripristina')))) return;
					await this.plugin.resetSettings();
					setLanguage(this.s.language || 'auto');
					this.render();
				}),
			);
	}

	/** Shortcut buttons of the left ribbon (also added with a right-click on the ribbon). */
	private ribbonGroup(el: HTMLElement) {
		const g = group(el, tx('Barra multifunzione'), tx('Aggiungi pulsanti per i comandi che usi spesso. Puoi farlo anche con il tasto destro sulla barra a sinistra.'));
		const list = this.s.ribbonCustom ?? [];
		for (const c of list) {
			const exists = !!commandsOf(this.app).commands[c.command];
			const st = new Setting(g).setName(c.label).setDesc(exists ? '' : tx('Comando non disponibile (plugin disattivato?)'));
			st.settingEl.addClass('ambraia-nav-row');
			const ic = createSpan('ambraia-nav-row-icon');
			setIcon(ic, c.icon);
			st.nameEl.prepend(ic);
			st.addExtraButton((b) =>
				b.setIcon('image').setTooltip(tx('Cambia icona')).onClick(async () => {
					const icon = await pickIcon(this.app, false, true);
					if (!icon) return;
					c.icon = icon.replace(/^lucide-/, '');
					await this.save();
					this.plugin.ribbon.refresh();
					this.redraw();
				}),
			).addExtraButton((b) =>
				b.setIcon('trash-2').setTooltip(tx('Rimuovi')).onClick(async () => {
					await this.plugin.ribbon.removeShortcut(c.id);
					this.redraw();
				}),
			);
		}
		new Setting(g)
			.setName(list.length ? '' : tx('Nessuna scorciatoia'))
			.addButton((b) =>
				b.setButtonText(tx('Aggiungi scorciatoia…')).onClick(() => this.plugin.ribbon.addShortcut(() => this.redraw())),
			);
	}

	/** Toolbar of Obsidian's file explorer: native buttons on/off, buttons that run commands. */
	private explorerGroup(el: HTMLElement) {
		const g = group(el, tx('Esplora file'), tx('Personalizza i pulsanti in cima all’esplora file. I pulsanti di Obsidian vengono solo nascosti, mai eliminati.'));
		const refresh = async () => {
			await this.save();
			this.plugin.explorer.refreshNav();
		};
		this.toggle(g, tx('Menu “Nuova nota”'), tx('Il pulsante Nuova nota offre: nota, lavagna, nota giornaliera o una pagina dalla galleria modelli.'), 'newNoteMenu');
		const details = g.createEl('details', { cls: 'ambraia-settings-adv ambraia-nav-details' });
		details.open = this.navOpen;
		details.addEventListener('toggle', () => (this.navOpen = details.open));
		details.createEl('summary', { text: tx('Pulsanti dell’esplora file') });
		const list = details.createDiv('ambraia-nav-list');
		const row = (icon: string, name: string, desc: string) => {
			const st = new Setting(list).setName(name).setDesc(desc);
			st.settingEl.addClass('ambraia-nav-row');
			const ic = createSpan('ambraia-nav-row-icon');
			setIcon(ic, icon.replace(/^lucide-/, ''));
			st.nameEl.prepend(ic);
			return st;
		};
		for (const n of NATIVE_NAV) {
			const replacement = this.s.navCustom.find((c) => c.replaces === n.id);
			row(n.icon, n.label(), replacement ? tx('Sostituito da “{0}”', navLabel(replacement)) : tx('Pulsante di Obsidian'))
				.addExtraButton((b) =>
					b.setIcon('replace').setTooltip(tx('Sostituisci con un comando')).onClick(() => this.addNavButton(n.id)),
				)
				.addToggle((t) =>
					t.setValue(!this.s.navHidden.includes(n.id) && !replacement).onChange(async (v) => {
						this.s.navHidden = this.s.navHidden.filter((x) => x !== n.id);
						if (!v) this.s.navHidden.push(n.id);
						else this.s.navCustom = this.s.navCustom.filter((c) => c.replaces !== n.id);
						await refresh();
						this.redraw();
					}),
				);
		}
		for (const c of this.s.navCustom) {
			const exists = c.command === 'ambraia:daily-today' || !!commandsOf(this.app).commands[c.command];
			row(c.icon, navLabel(c), exists ? tx('Comando: {0}', commandsOf(this.app).commands[c.command]?.name ?? navLabel(c)) : tx('Comando non disponibile (plugin disattivato?)'))
				.addExtraButton((b) =>
					b.setIcon('image').setTooltip(tx('Cambia icona')).onClick(async () => {
						const icon = await pickIcon(this.app, false, true);
						if (!icon) return;
						c.icon = icon.replace(/^lucide-/, '');
						await refresh();
						this.redraw();
					}),
				)
				.addExtraButton((b) =>
					b.setIcon('trash-2').setTooltip(tx('Rimuovi')).onClick(async () => {
						this.s.navCustom = this.s.navCustom.filter((x) => x !== c);
						await refresh();
						this.redraw();
					}),
				);
		}
		new Setting(list)
			.addButton((b) => b.setButtonText(tx('Aggiungi pulsante…')).onClick(() => this.addNavButton()))
			.addButton((b) =>
				b.setButtonText(tx('Ripristina')).onClick(async () => {
					this.s.navHidden = [];
					this.s.navCustom = [];
					await refresh();
					this.redraw();
				}),
			);
	}

	/** Command → icon → new toolbar button (optionally in place of a native one). */
	private addNavButton(replaces?: string) {
		new CommandPicker(this.app, async (cmd) => {
			const icon = (await pickIcon(this.app, false, true)) || cmd.icon || 'circle';
			this.s.navCustom = this.s.navCustom.filter((c) => !replaces || c.replaces !== replaces);
			this.s.navCustom.push({ id: Date.now().toString(36), icon: icon.replace(/^lucide-/, ''), command: cmd.id, label: cmd.name, replaces });
			if (replaces) this.s.navHidden = this.s.navHidden.filter((x) => x !== replaces);
			await this.save();
			this.plugin.explorer.refreshNav();
			this.redraw();
		}).open();
	}

	// ------------------------------------------------------------------ Scrittura

	private editor(el: HTMLElement) {
		const pages = group(el, tx('Pagine'));
		this.toggle(pages, tx('Icona e copertina'), tx('Ogni pagina può avere un’icona e una copertina. L’icona è la stessa nell’esplora file, nei link e nel calendario.'), 'showHeader');
		this.toggle(pages, tx('Un’icona per ogni nota'), tx('Le note senza icona ne ricevono una scelta in base al nome. Puoi sempre cambiarla.'), 'autoIcons');
		this.toggle(pages, tx('Note delle cartelle'), tx('Una cartella diventa una pagina: “Progetti/Progetti.md” si apre cliccando la cartella.'), 'folderNotes');
		this.toggle(pages, tx('Nascondi le proprietà nelle note'), tx('Le proprietà restano nel file e si modificano dal pannello “Proprietà del file”. Le impostazioni di Obsidian non vengono cambiate.'), 'hideProperties');
		this.toggle(pages, tx('Aggiorna i link in automatico'), tx('Quando rinomini o sposti una nota, i link che la richiamano vengono aggiornati subito, senza chiedere conferma.'), 'autoUpdateLinks', () => this.plugin.applyLinkUpdates());
		this.toggle(pages, tx('Menu della nota essenziale'), tx('Il menu ⋯ in alto a destra mostra solo le azioni più usate (apri, rinomina, sposta, segnalibro, cerca, esporta in PDF, cronologia, elimina).'), 'compactNoteMenu');

		const g = group(el, tx('Scrittura'));
		this.toggle(g, tx('Menu “/”'), tx('Digita / per inserire titoli, liste, callout, tabelle, database, immagini…'), 'slashMenu');
		this.toggle(g, tx('Menzioni “@”'), tx('Digita @ per collegare una pagina o una data, o per crearne una nuova.'), 'mentions');
		this.toggle(g, tx('Barra di formattazione'), tx('Compare quando selezioni del testo o un’immagine.'), 'selectionToolbar');
		this.toggle(g, tx('Icone nei link'), tx('I link alle pagine mostrano la loro icona. Clic sull’icona per toglierla da un singolo link.'), 'linkIcons');
		const sc = this.toggle(g, tx('Scorciatoie da tastiera'), tx('Ctrl/Cmd + U sottolinea, Ctrl/Cmd + Shift + K collega una pagina, Ctrl/Cmd + Shift + numero cambia il tipo di blocco.'), 'shortcuts');
		sc.addExtraButton((b) => b.setIcon('keyboard').setTooltip(tx('Mostra le scorciatoie')).onClick(() => new ShortcutsModal(this.plugin).open()));
		this.toggle(g, tx('Lista attività numerata'), tx('Rende interattive e numerabili le liste attività come [1], [ ] 1 o 1 [ ].'), 'numberedTasks');
		this.toggle(g, tx('Ottimizza le immagini'), tx('Le immagini grandi aggiunte con Ambraia vengono ridotte e salvate in WebP: occupano molto meno spazio.'), 'optimizeImages');
		const imgDet = g.createEl('details', { cls: 'ambraia-details' });
		imgDet.createEl('summary', { text: tx('Immagini') });
		new Setting(imgDet)
			.setName(tx('Formato immagini'))
			.setDesc(tx('Formato di destinazione per l’ottimizzazione delle immagini del vault.'))
			.addDropdown((d) => {
				d.addOption('webp', 'WebP');
				d.addOption('avif', 'AVIF');
				d.addOption('jpeg', 'JPEG');
				d.addOption('original', tx('Originale'));
				d.setValue(this.plugin.settings.imageFormat || 'webp').onChange(async (v) => {
					this.plugin.settings.imageFormat = v as typeof this.plugin.settings.imageFormat;
					await this.plugin.saveSettings();
				});
			});
		const optRow = this.toggle(imgDet, tx('Ottimizza automaticamente le nuove immagini'), tx('Converte le nuove immagini appena create nel vault (ignora quelle scaricate dalla sincronizzazione).'), 'autoOptimizeImages');
		optRow.addExtraButton((b) =>
			b.setIcon('wand-2').setTooltip(tx('Ottimizza immagini esistenti…')).onClick(() => new ImageOptimizeModal(this.plugin).open()),
		);
	}

	// ------------------------------------------------------------------ Sync

	private syncTab(el: HTMLElement) {
		const sync = this.plugin.sync;
		const openSetup = (m?: SyncManager, mode: SetupMode = 'new') => {
			const modal = new SetupModal(this.app, this.plugin, m, mode);
			const close = modal.onClose.bind(modal);
			modal.onClose = () => {
				close();
				this.redraw();
			};
			modal.open();
		};

		// status of the whole sync, with the main action at hand (same card as the other tabs)
		const top = group(el);
		top.addClass('ambraia-set-status-card');
		const st = new Setting(top);
		this.statusLine = st.nameEl.createDiv('ambraia-settings-status');
		st.settingEl.addClass('ambraia-set-status-row');
		helpButton(st.nameEl, tx('Come funziona la sincronizzazione'), [
			tx('Le note vanno direttamente dal dispositivo al tuo cloud: nessun server di Ambraia in mezzo.'),
			tx('Le modifiche partono dopo circa un secondo e arrivano dagli altri dispositivi entro pochi secondi.'),
			tx('Con la protezione completa il servizio cloud vede solo file e cartelle con nomi casuali e contenuti cifrati.'),
			tx('Gli altri dispositivi si collegano con un link monouso valido 5 minuti e la tua chiave principale.'),
			tx('Il pallino indica lo stato: verde sincronizzato, arancione in pausa o bloccato, rosso da sistemare.'),
			tx('La chiave principale non viene mai inviata e non si può recuperare: conservala in un gestore di password.'),
		]);
		if (sync.connected) st.addButton((b) => b.setButtonText(tx('Sincronizza ora')).onClick(() => void sync.syncNow()));
		st.addButton((b) => b.setButtonText(tx('Registro attività')).onClick(() => new LogModal(this.app, sync).open()));
		this.toggle(top, tx('Icona nella barra di stato'), tx('Mostra lo stato della sincronizzazione nella barra inferiore.'), 'syncStatusBar', () => sync.settingsChanged());
		this.toggle(top, tx('Notifiche di sistema'), tx('Avvisi in basso a destra su desktop e in alto a sinistra su mobile per stato, errori o spazio esaurito.'), 'notifySystem', () => sync.settingsChanged());
		this.updateStatus();
		if (!sync.managers.length) {
			const start = new Setting(top)
				.setName(tx('Collega un servizio cloud'))
				.setDesc(tx('Con protezione completa e nomi casuali sul cloud. Se hai già Ambraia su un altro dispositivo basta un link monouso.'))
				.addButton((b) => b.setButtonText(tx('Configura')).setCta().onClick(() => openSetup()));
			const strip = start.descEl.createDiv('ambraia-brand-strip');
			for (const p of PROVIDERS) brandBadge(strip, p.id, p.name, p.color);
		}

		if (sync.managers.length) {
			const list = group(el, tx('Servizi cloud'));
			list.addClass('ambraia-target-list');
			// Add-service CTA stays right at the top above configured services
			const add = new Setting(list)
				.setName(tx('Aggiungi un servizio'))
				.setDesc(tx('Collega un altro cloud da sincronizzare in parallelo con lo stesso vault.'))
				.addButton((b) => b.setButtonText(tx('Aggiungi')).setCta().onClick(() => openSetup()));
			add.settingEl.addClass('ambraia-target-add');
			for (const m of sync.managers) this.renderTarget(list, m, (mode) => openSetup(m, mode));
		}

		const g = group(el, tx('Cosa sincronizzare'));
		const exclCount = this.s.syncExcludedNotes.length;
		const notesRow = new Setting(g)
			.setName(tx('Note del vault'))
			.setDesc(
				!this.s.syncNotes
					? tx('Note disattivate: vengono sincronizzate solo le impostazioni selezionate.')
					: exclCount > 0
						? tx('{0} note escluse manualmente dalla sincronizzazione.', exclCount)
						: tx('Tutte le note e gli allegati del vault sono attivi di default.'),
			);
		notesRow.addButton((b) =>
			b.setButtonText(tx('Configura')).onClick(() => {
				new NoteSyncPickerModal(this.app, this.plugin, () => this.redraw()).open();
			}),
		);
		notesRow.addToggle((t) =>
			t.setValue(this.s.syncNotes).onChange(async (v) => {
				this.s.syncNotes = v;
				await this.save();
				sync.settingsChanged();
				this.redraw();
			}),
		);
		this.toggle(g, tx('Impostazioni di Obsidian e Ambraia'), tx('Preferenze di Obsidian, scorciatoie e configurazione interna di Ambraia (senza layout finestre o segreti).'), 'syncConfigSettings', () => sync.settingsChanged());
		this.toggle(g, tx('Modelli (Template)'), tx('Cartella dei modelli configurata in Obsidian e relative preferenze.'), 'syncTemplates', () => sync.settingsChanged());
		this.toggle(g, tx('Temi e snippet CSS'), tx('Tema attivo, aspetto dell’interfaccia e snippet CSS personali.'), 'syncConfigAppearance', () => sync.settingsChanged());
		this.toggle(g, tx('Plugin della community'), tx('Plugin installati e rispettive configurazioni locali.'), 'syncConfigPlugins', () => sync.settingsChanged());
	}

	private updateStatus() {
		const sync = this.plugin.sync;
		const tabDot = this.tabsEl?.querySelector<HTMLElement>('[data-section="sync"] .ambraia-set-tab-dot');
		if (tabDot) {
			tabDot.dataset.status = sync.connected ? sync.status : 'off';
			const warn = sync.status === 'error' || sync.status === 'auth';
			tabDot.toggleClass('is-warning', warn);
			tabDot.setAttr('aria-label', sync.connected ? sync.statusText().tip : tx('Non collegato'));
		}
		const el = this.statusLine;
		if (!el) return;
		const { tip } = sync.statusText();
		el.empty();
		el.dataset.status = sync.status;
		el.createSpan({ cls: 'ambraia-settings-dot' });
		const pending = sync.connected ? sync.managers.reduce((n, m) => n + m.pendingCount, 0) : 0;
		const statusLabel = el.createSpan({
			cls: pending > 0 ? 'ambraia-settings-status-link' : '',
			text: sync.connected ? (sync.managers.length > 1 ? tx('{0} servizi collegati', sync.managers.filter((m) => m.connected).length) : tip) : tx('Non collegato'),
		});
		if (pending > 0) {
			statusLabel.setAttr('role', 'button');
			statusLabel.setAttr('tabindex', '0');
			const openPending = () => {
				const allPaths = [...new Set(sync.managers.flatMap((m) => m.getPendingPaths()))].sort();
				const names = sync.managers.filter((m) => m.connected).map((m) => m.label).join(', ');
				new PendingPathsModal(this.app, names, allPaths, () => void sync.syncNow()).open();
			};
			statusLabel.onclick = openPending;
			statusLabel.onkeydown = (ev) => {
				if (ev.key === 'Enter' || ev.key === ' ') {
					ev.preventDefault();
					openPending();
				}
			};
		}
		for (const [m, dot] of this.targetDots) {
			dot.dataset.status = m.status;
			dot.setAttr('aria-label', m.statusText().tip);
		}
	}

	private targetDots = new Map<SyncManager, HTMLElement>();

	/** One cloud service: status and switch, then devices, encryption and (folded) advanced tools. */
	private renderTarget(el: HTMLElement, m: SyncManager, openSetup: (mode: SetupMode) => void) {
		const t = m.t;
		const sync = this.plugin.sync;
		const card = el.createDiv({ cls: 'ambraia-target' });
		const meta = PROVIDERS.find((p) => p.id === m.provider);
		card.setCssProps({ '--ambraia-provider': meta?.color ?? 'var(--interactive-accent)' });
		const head = new Setting(card).setName(m.label);
		head.settingEl.addClass('ambraia-target-head');
		head.settingEl.prepend(brandBadge(createDiv(), m.provider, meta?.name ?? m.label, meta?.color ?? '', 'ambraia-target-mark'));
		const lockIcon = head.nameEl.createSpan({
			cls: `ambraia-target-lock ${t.protected ? 'is-locked' : 'is-unlocked'}`,
			attr: { 'aria-label': t.protected ? tx('Cifratura attiva') : tx('Senza cifratura') },
		});
		setIcon(lockIcon, t.protected ? 'lock' : 'lock-open');
		if (!m.connected) head.setDesc(m.isFolderProvider ? tx('Configura la cartella locale per avviare la sincronizzazione') : tx('Da collegare su questo dispositivo'));
		const dot = head.nameEl.createSpan({ cls: 'ambraia-settings-dot ambraia-target-dot' });
		head.nameEl.prepend(dot);
		this.targetDots.set(m, dot);
		dot.dataset.status = m.status;
		dot.setAttr('aria-label', m.statusText().tip);
		const removeService = async () => {
			if (t.protected) {
				const r = await riskConfirm(this.app, {
					title: tx('Scollegare {0}?', m.label),
					intro: tx('La sincronizzazione con questo servizio si ferma su questo dispositivo e le sue credenziali vengono rimosse. I file non vengono cancellati né qui né nel cloud.'),
					risks: [KEY_WARNING(), tx('Per ricollegare questa cartella protetta, qui o su un altro dispositivo, servirà la chiave principale.')],
					checks: [tx('Ho salvato la chiave principale e capisco i rischi.')],
					cta: tx('Scollega servizio'),
				});
				if (!r.ok) return;
			} else if (!(await confirm(this.app, tx('Scollegare {0}?', m.label), tx('La sincronizzazione con questo servizio si ferma su questo dispositivo e le sue credenziali vengono rimosse. I file non vengono cancellati né qui né nel cloud.'), tx('Scollega servizio'), true))) return;
			await sync.remove(m);
			this.redraw();
		};
		if (!m.connected) {
			if (m.isFolderProvider && !isDesktopFs()) head.setDesc(tx('Solo su computer'));
			else {
				head.addButton((b) =>
					b
						.setButtonText(m.isFolderProvider ? tx('Scegli cartella') : tx('Collega'))
						.setCta()
						.onClick(() => openSetup(m.isFolderProvider ? 'reauth' : 'pair')),
				);
			}
			head.addExtraButton((b) => b.setIcon('trash-2').setTooltip(tx('Rimuovi servizio')).onClick(() => void removeService()));
			return;
		}
		head.addToggle((tg) =>
			tg.setTooltip(tx('Sincronizzazione attiva')).setValue(t.enabled).onChange(async (v) => {
				t.enabled = v;
				await this.save();
				m.settingsChanged();
			}),
		);

		// ----- what needs attention, with the action that solves it
		const alert = (icon: string, text: string, action: string, run: () => void) => {
			const row = card.createDiv({ cls: 'ambraia-target-alert' });
			setIcon(row.createSpan({ cls: 'ambraia-target-alert-icon' }), icon);
			row.createSpan({ cls: 'ambraia-target-alert-text', text });
			const b = row.createEl('button', { cls: 'mod-cta', text: action });
			b.onclick = run;
		};
		if (m.upgradeProgress) {
			const prog = card.createDiv({ cls: 'ambraia-target-progress' });
			setIcon(prog.createSpan({ cls: 'ambraia-target-progress-icon ambraia-spin' }), 'loader-2');
			prog.createSpan({ text: m.upgradeProgress });
		}
		if (m.status === 'auth') {
			alert(
				'key-round',
				m.statusDetail || tx('L’accesso a {0} è scaduto o è stato revocato.', m.providerName),
				m.provider === 'onedrive' ? tx('Conferma accesso OneDrive') : tx('Accedi di nuovo'),
				() => openSetup('reauth'),
			);
		} else if (m.status === 'locked') {
			alert('lock', tx('Dati protetti: inserisci la chiave principale per sbloccarli su questo dispositivo.'), tx('Sblocca'), () => m.openUnlock());
		} else if (m.problem?.kind === 'root' || m.statusCode === 'folder_missing') {
			alert('folder-sync', tx('La cartella nel cloud è stata rimossa o spostata: puoi ricrearla ora.'), tx('Ricrea e sincronizza'), () => {
				void (async () => {
					if (t.protected) {
						t.protectedLocked = false;
						await m.recoverMissingRoot();
						new EncryptionModal(this.app, this.plugin, m, 'enable', () => this.redraw()).open();
					} else {
						await m.recoverMissingRoot();
						this.redraw();
					}
				})();
			});
		}
		const health = card.createDiv({ cls: 'ambraia-target-health' });
		const paint = () => {
			health.empty();
			if (m.problem) health.createDiv({ cls: 'ambraia-target-problem', text: m.problem.msg });
			else if (m.status === 'error' && m.statusDetail) health.createDiv({ cls: 'ambraia-target-problem', text: m.statusDetail });
			const sp = m.space;
			if (sp && sp.total > 0) {
				const free = Math.max(0, sp.total - sp.used);
				const pct = Math.min(100, Math.max(0, Math.round((sp.used / sp.total) * 100)));
				const low = free < sp.total * 0.05;
				const row = health.createDiv({ cls: 'ambraia-target-space-row' });
				row.createSpan({ cls: low ? 'ambraia-target-space mod-low' : 'ambraia-target-space', text: tx('Spazio nel cloud: {0} liberi su {1}', formatBytes(free), formatBytes(sp.total)) });
				const meter = row.createDiv({ cls: 'ambraia-space-meter' });
				const fill = meter.createDiv({ cls: low ? 'ambraia-space-meter-fill mod-low' : 'ambraia-space-meter-fill' });
				fill.setCssStyles({ width: `${pct}%` });
			}
		};
		paint();
		if (m.started) void m.getSpace().then(() => health.isConnected !== false && paint());

		// ----- cloud folder selector (opens browseable CloudFolderPickerModal)
		new Setting(card)
			.setName(tx('Cartella nel cloud'))
			.setDesc(tx('Percorso attuale: {0}. Uguale su tutti i dispositivi.', m.folder))
			.addButton((b) =>
				b.setButtonText(tx('Scegli cartella…')).onClick(() => {
					new CloudFolderPickerModal(this.app, m, m.folder, async (picked) => {
						const f = cleanPath(picked);
						if (!f || f === m.folder) return;
						if (!(await confirm(this.app, tx('Usare la cartella "{0}"?', f), tx('Ambraia confronta i file locali con quelli della nuova cartella. Nessun file viene cancellato.')))) return;
						try {
							await m.changeFolder(f);
						} catch (e) {
							new Notice(tx('Errore: {0}', (e as Error).message), 8000);
						}
						this.redraw();
					}).open();
				}),
			);

		// ----- binary protection with inline background activation panel (no modal needed)
		const enc = new Setting(card).setName(tx('Protezione del servizio'));
		enc.settingEl.addClass('ambraia-target-row');
		const modal = (mode: 'enable' | 'change' | 'join') => new EncryptionModal(this.app, this.plugin, m, mode, () => this.redraw()).open();
		let inlineBox: HTMLElement | null = null;
		if (!t.protected) {
			enc.setDesc(tx('Senza cifratura: i file sul cloud sono leggibili in chiaro.'));
			const toggleBtnEl: { btn?: HTMLButtonElement } = {};
			enc.addButton((b) => {
				toggleBtnEl.btn = b.buttonEl;
				b.setButtonText(m.upgradeProgress ? tx('Attivazione in corso…') : tx('Attiva Protezione Completa')).setCta();
				b.setDisabled(!!m.upgradeProgress);
				b.onClick(() => {
					if (!inlineBox) return;
					const open = inlineBox.hasClass('ambraia-hidden');
					inlineBox.toggleClass('ambraia-hidden', !open);
					toggleBtnEl.btn?.setText(open ? tx('Chiudi pannello') : tx('Attiva Protezione Completa'));
				});
			});
			inlineBox = card.createDiv({ cls: 'ambraia-inline-encrypt ambraia-hidden' });
			inlineBox.createEl('p', {
				cls: 'setting-item-description',
				text: tx('Scegli una chiave principale robusta: verrà attivata in background così puoi continuare a usare Obsidian. Una volta attivata è permanente.'),
			});
			const peers = sync.sharedPeers(m);
			let pw = '';
			let shared = t.sharedKey && peers.length > 0;
			const keys = newKeyFields(inlineBox, (a) => (pw = a));
			if (peers.length) {
				const stShared = new Setting(inlineBox)
					.setName(tx('Stessa chiave principale degli altri servizi'))
					.addToggle((x) =>
						x.setValue(shared).onChange((v) => {
							shared = v;
							keys.setShared(v);
						}),
					);
				helpButton(stShared.nameEl, tx('Chiave condivisa o dedicata'), KEYMODE_HELP());
			}
			keys.setShared(shared);
			const statusInline = inlineBox.createDiv({ cls: 'ambraia-setup-status' });
			const actRow = inlineBox.createDiv({ cls: 'ambraia-inline-actions' });
			actRow.createEl('button', { text: tx('Annulla'), attr: { type: 'button' } }).onclick = () => {
				inlineBox?.addClass('ambraia-hidden');
				toggleBtnEl.btn?.setText(tx('Attiva Protezione Completa'));
			};
			const startBtn = actRow.createEl('button', { text: tx('Avvia attivazione in background'), cls: 'mod-cta', attr: { type: 'button' } });
			let busy = false;
			startBtn.onclick = async () => {
				if (busy) return;
				busy = true;
				startBtn.disabled = true;
				try {
					if (shared && peers.length) {
						if (!pw) {
							statusInline.setText(tx('Inserisci la chiave principale condivisa.'));
							return;
						}
						statusInline.setText(tx('Verifico la chiave condivisa…'));
						try {
							const ok = await sync.verifyShared(pw, m);
							if (!ok) {
								statusInline.setText(tx('La chiave non coincide con quella condivisa dagli altri servizi.'));
								return;
							}
						} catch (e) {
							statusInline.setText(e instanceof WrongKeyError ? tx('La chiave non coincide con quella condivisa dagli altri servizi.') : tx('Errore: {0}', (e as Error).message));
							return;
						}
					} else if (strength(pw) < MIN_STRENGTH) {
						statusInline.setText(tx('Chiave troppo debole: usa almeno 12 caratteri misti o premi il dado per generarne una.'));
						return;
					}
					t.remember = true;
					t.sharedKey = shared || !peers.length;
					await this.save();
					void m.startProtectedUpgradeInBackground(pw).catch(() => undefined);
					pw = '';
					this.redraw();
				} finally {
					busy = false;
					if (startBtn.isConnected) startBtn.disabled = false;
				}
			};
		} else {
			const shut = m.status === 'locked';
			enc.setDesc(shut ? tx('Bloccata su questo dispositivo: sblocca con la chiave principale.') : tx('Cifratura XChaCha20-Poly1305 e nomi casuali sul cloud (permanente).'));
			if (!shut) enc.addButton((b) => b.setButtonText(tx('Cambia chiave principale')).onClick(() => modal('change')));
		}

		// ----- key settings for protected service (never any disable/downgrade button)
		if (t.protected) {
			const others = sync.managers.filter((x) => x !== m && x.t.protected);
			if (others.length) {
				const peers = sync.sharedPeers(m);
				new Setting(card)
					.setName(tx('Chiave principale'))
					.setDesc(t.sharedKey ? tx('Condivisa con {0}', peers.map((p) => p.label).join(', ') || '—') : tx('Dedicata a questo servizio'))
					.addDropdown((d) =>
						d
							.addOption('shared', tx('Uguale per tutti i servizi'))
							.addOption('own', tx('Dedicata'))
							.setValue(t.sharedKey ? 'shared' : 'own')
							.onChange(async (v) => {
								if (v === 'own') {
									t.sharedKey = false;
									await this.save();
									new Notice(tx('Chiave dedicata: ora puoi cambiarla con "Cambia chiave principale" senza toccare gli altri servizi.'), 8000);
									this.redraw();
								} else if (!peers.length) {
									t.sharedKey = true;
									await this.save();
									this.redraw();
								} else {
									d.setValue('own');
									modal('join');
								}
							}),
					);
			}
		}

		// ----- devices
		this.renderDevices(card, m);

		if (m.isFolderProvider)
			new Setting(card)
				.setName(tx('Cartella dell’app {0}', m.providerName))
				.setDesc(m.localBase || tx('Non impostata su questo dispositivo'))
				.addButton((b) => b.setButtonText(tx('Cambia')).onClick(() => openSetup('reauth')));

		new Setting(card)
			.setName(tx('Scollega servizio'))
			.setDesc(tx('Smette di sincronizzare con {0} su questo dispositivo. Nessun file viene cancellato né decifrato nel cloud.', m.providerName))
			.addButton((b) => destructive(b.setButtonText(tx('Scollega servizio'))).onClick(() => void removeService()));
	}

	/** Devices linked to the same cloud folder: invitations, remote disconnect / erase. All devices are equal. */
	private renderDevices(card: HTMLElement, m: SyncManager) {
		const box = card.createDiv({ cls: 'ambraia-devices' });
		const headRow = new Setting(box).setName(tx('Dispositivi')).setDesc(tx('Tutti i dispositivi sono uguali: da ognuno puoi collegarne o toglierne altri.'));
		headRow.settingEl.addClass('ambraia-target-row');
		headRow.addButton((b) => b.setButtonText(tx('Collega un dispositivo')).setCta().onClick(() => new PairModal(this.app, m).open()));
		const inviteBtn = headRow.controlEl.querySelector('button');
		const list = box.createDiv({ cls: 'ambraia-device-list' });
		list.createDiv({ cls: 'ambraia-device-empty', text: tx('Carico l’elenco…') });
		const me = deviceId(this.app);
		const ago = (ts: number) => {
			const d = Date.now() - ts;
			if (d < 2 * 60_000) return tx('attivo ora');
			if (d < 3600_000) return tx('{0} min fa', Math.round(d / 60_000));
			if (d < 86400_000) return tx('{0} h fa', Math.round(d / 3600_000));
			return new Date(ts).toLocaleDateString();
		};
		const load = async () => {
			let entries: DeviceEntry[] | null = null;
			let reg = null;
			try {
				reg = await m.registry();
				if (reg) {
					await m.beat(true);
					entries = await reg.list(me);
				}
			} catch {
				entries = null;
			}
			if (!list.isConnected) return;
			list.empty();
			inviteBtn?.show();
			if (!reg) {
				list.createDiv({ cls: 'ambraia-device-empty', text: m.t.protected ? tx('Sblocca la protezione per vedere i dispositivi.') : tx('Elenco non disponibile: controlla la connessione.') });
				return;
			}
			if (reg.outsider) {
				inviteBtn?.hide();
				list.createDiv({ cls: 'ambraia-device-empty', text: tx('Questo dispositivo non è nell’elenco: la cartella è già usata da altri dispositivi. Per entrarci rimuovi il servizio qui, poi su un dispositivo già collegato premi “Collega un dispositivo” e qui scegli Configura → “Ho già Ambraia su un altro dispositivo”.') });
				return;
			}
			if (!entries) {
				list.createDiv({ cls: 'ambraia-device-empty', text: tx('Elenco non disponibile: controlla la connessione.') });
				return;
			}
			if (!entries.some((e) => e.info.id === me)) entries.unshift({ info: { id: me, name: deviceName(this.app), platform: '', version: this.plugin.manifest.version, firstSeen: Date.now(), lastSeen: Date.now() }, pending: null, trusted: true });
			const registry = reg;
			const from = () => ({ id: me, name: deviceName(this.app) });
			const act = async (fn: () => Promise<unknown>) => {
				try {
					await fn();
				} catch (err) {
					new Notice(err instanceof NotAllowedError ? tx('Questo dispositivo non può farlo: è stato rimosso dall’elenco o non è ancora stato approvato.') : tx('Errore: {0}', (err as Error).message));
				}
				void load();
			};
			for (const e of entries) {
				const self = e.info.id === me;
				const row = list.createDiv({ cls: 'ambraia-device' + (self ? ' is-self' : '') });
				const icon = row.createDiv({ cls: 'ambraia-device-icon' });
				setIcon(icon, /iphone|android(?! tablet)/i.test(e.info.platform) ? 'smartphone' : /ipad|tablet/i.test(e.info.platform) ? 'tablet' : 'monitor');
				const txt = row.createDiv({ cls: 'ambraia-device-text' });
				const nm = txt.createDiv({ cls: 'ambraia-device-name', text: e.info.name + (self ? ` (${tx('questo dispositivo')})` : '') });
				if (!e.trusted && !self) nm.createSpan({ cls: 'ambraia-role-chip is-unverified', text: tx('Non verificato'), attr: { 'aria-description': tx('Nessun dispositivo dell’elenco lo ha approvato (o usa una versione precedente). Se non lo riconosci, rimuovilo.') } });
				const meta = [e.info.platform, self ? tx('attivo ora') : ago(e.info.lastSeen)].filter(Boolean).join(' · ');
				const pend = e.pending === 'wipe' ? tx('in attesa: scollega ed elimina i dati') : e.pending === 'disconnect' ? tx('in attesa: scollega') : '';
				txt.createDiv({ cls: 'ambraia-device-meta' + (pend ? ' mod-warning' : ''), text: pend || meta });
				if (!self) {
					// one-click removal: the most common action, visible without opening the menu
					const rm = row.createEl('button', { cls: 'clickable-icon ambraia-device-remove', attr: { 'aria-label': e.pending ? tx('Annulla la richiesta') : tx('Togli dalla sincronizzazione') } });
					setIcon(rm, e.pending ? 'undo-2' : 'user-minus');
					rm.onclick = async () => {
						if (e.pending) return act(() => registry.cancel(e.info.id, from()));
						if (!(await confirm(this.app, tx('Togliere “{0}” dalla sincronizzazione?', e.info.name), tx('Alla prossima connessione quel dispositivo smette di sincronizzare con {0} e cancella il proprio accesso. Le sue note locali restano.', m.providerName), tx('Scollega'), true))) return;
						await act(() => registry.send(e.info.id, 'disconnect', from()));
					};
				}
				const more = row.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': tx('Azioni') } });
				setIcon(more, 'more-horizontal');
				more.onclick = (ev) => {
					const menu = new Menu();
					if (self) {
						menu.addItem((i) =>
							i
								.setTitle(tx('Rinomina questo dispositivo'))
								.setIcon('pencil')
								.onClick(async () => {
									const n = await prompt(this.app, tx('Nome di questo dispositivo'), deviceName(this.app), '', tx('Salva'));
									if (n === null) return;
									setDeviceName(this.app, n);
									void m.beat(true).then(load);
								}),
						);
						if (entries && entries.length > 1) {
							menu.addItem((i) =>
								i
									.setTitle(tx('Scollega questo dispositivo'))
									.setIcon('unlink')
									.onClick(async () => {
										if (!(await confirm(this.app, tx('Scollegare questo dispositivo?'), tx('Smette di sincronizzare con {0} su questo dispositivo. Nessun file viene cancellato.', m.providerName), tx('Scollega'), true))) return;
										await this.plugin.sync.remove(m);
										this.render();
									}),
							);
						}
						menu.showAtMouseEvent(ev);
						return;
					}
					if (e.pending) {
						menu.addItem((i) => i.setTitle(tx('Annulla la richiesta')).setIcon('undo-2').onClick(() => act(() => registry.cancel(e.info.id, from()))));
						menu.addItem((i) => i.setTitle(tx('Togli dall’elenco')).setIcon('x').onClick(() => act(() => registry.forget(e.info.id))));
					} else {
						menu.addItem((i) =>
							i
								.setTitle(tx('Scollega'))
								.setIcon('unlink')
								.onClick(async () => {
									if (!(await confirm(this.app, tx('Scollegare “{0}”?', e.info.name), tx('Alla prossima connessione quel dispositivo smette di sincronizzare con {0} e cancella il proprio accesso. Le sue note locali restano.', m.providerName), tx('Scollega'), true))) return;
									await act(() => registry.send(e.info.id, 'disconnect', from()));
								}),
						);
						menu.addItem((i) => {
							i.setTitle(tx('Scollega ed elimina i dati'))
								.setIcon('trash-2')
								.onClick(async () => {
									const r = await riskConfirm(this.app, {
										title: tx('Scollegare ed eliminare i dati di “{0}”?', e.info.name),
										intro: tx('Alla prossima connessione quel dispositivo interrompe ogni sincronizzazione, cancella i propri accessi e chiavi ed elimina tutte le note di questo vault salvate su di esso. Le note nel cloud e sugli altri dispositivi restano.'),
										risks: [
											tx('Le modifiche fatte su quel dispositivo e non ancora sincronizzate andranno perse.'),
											tx('Funziona solo se il dispositivo si collega di nuovo a internet con Ambraia attivo. Per un dispositivo perso o rubato revoca anche l’accesso dell’app dal tuo account {0} e cambia la chiave principale.', m.providerName),
											tx('Se su quel dispositivo il vault è sincronizzato anche con altri sistemi (es. iCloud, Obsidian Sync), l’eliminazione potrebbe propagarsi tramite quei sistemi.'),
										],
										checks: [tx('Ho capito: le note di quel dispositivo verranno eliminate.')],
										cta: tx('Scollega ed elimina'),
									});
									if (!r.ok) return;
									await act(() => registry.send(e.info.id, 'wipe', from()));
								});
							(i as unknown as { setWarning?(v: boolean): void }).setWarning?.(true);
						});
						if (Date.now() - e.info.lastSeen > 30 * 86400_000) menu.addItem((i) => i.setTitle(tx('Togli dall’elenco')).setIcon('x').onClick(() => act(() => registry.forget(e.info.id))));
					}
					menu.showAtMouseEvent(ev);
				};
			}
			if (entries.length > 1) {
				const foot = list.createDiv({ cls: 'ambraia-device-note' });
				foot.setText(tx('Scollegare un dispositivo ha effetto quando si connette. Per revocare subito l’accesso usa anche la pagina di sicurezza del tuo account {0}.', m.providerName));
			}
		};
		if (m.connected) void load();
		else {
			list.empty();
			list.createDiv({ cls: 'ambraia-device-empty', text: tx('Collega il servizio per vedere i dispositivi.') });
		}
	}

	hide() {
		document.body.removeClass('ambraia-settings-hover');
		if (this.dragRaf) {
			window.cancelAnimationFrame(this.dragRaf);
			this.dragRaf = 0;
		}
		this.gliderObserver?.disconnect();
		this.gliderObserver = null;
		this.glider = null;
		this.statusLine = null;
		this.targetDots.clear();
		this.bodyEl = null;
		this.tabsEl = null;
		// next time the settings open, the first section is shown again
		this.section = 'general';
	}
}

/** “AI” tab. `redraw` re-renders the whole settings tab. */
export function renderAiSettings(el: HTMLElement, plugin: AmbraiaPlugin, redraw: () => void) {
	const s = plugin.settings;
	const ai = plugin.ai;
	const save = async () => {
		await plugin.saveSettings();
		plugin.refreshAiViews();
	};
	const toggle = (parent: HTMLElement, name: string, desc: string, key: 'aiWebAccess' | 'aiMemory' | 'aiAutosave' | 'aiEnabled' | 'aiMarkOutput', again = false) =>
		new Setting(parent)
			.setName(name)
			.setDesc(desc)
			.addToggle((t) =>
				t.setValue(s[key]).onChange(async (v) => {
					s[key] = v;
					await save();
					if (again) redraw();
				}),
			);
	const folder = (parent: HTMLElement, name: string, key: 'aiPromptsFolder' | 'aiChatsFolder' | 'aiProjectsFolder' | 'aiMemoryFile', fallback: string) =>
		new Setting(parent).setName(name).addText((t) =>
			t
				.setPlaceholder(fallback)
				.setValue(s[key])
				.onChange(async (v) => {
					s[key] = v.trim() || fallback;
					await save();
				}),
		);

	const cur = ai.model();
	const main = group(el);
	const toggleRow = new Setting(main)
		.setName(tx('Attiva l’AI'))
		.setDesc(tx('Chat, domande sul vault, agente e azioni sul testo selezionato. Funziona anche con modelli locali (LM Studio, Ollama, Unsloth).'))
		.addToggle((t) =>
			t.setValue(s.aiEnabled).onChange(async (v) => {
				s.aiEnabled = v;
				await save();
				redraw();
			}),
		);
	helpButton(toggleRow.nameEl, tx('Come funziona l’AI'), [
		tx('Ambraia non ha server: le richieste partono dal tuo dispositivo verso il modello scelto e, solo se lo attivi, verso i siti indicati.'),
		tx('Puoi usare modelli locali offline (LM Studio, Ollama, Unsloth) oppure API cloud con la tua chiave personale salvata nel portachiavi del dispositivo.'),
	]);
	if (s.aiEnabled && ai.ready) {
		toggleRow.addButton((b) =>
			b.setButtonText(tx('Apri chat')).onClick(() => {
				void (plugin as unknown as { activateAiChat?: () => Promise<unknown> }).activateAiChat?.();
			}),
		);
	}
	if (!s.aiEnabled) return;

	const openAiSetup = async () => {
		const { AiSetupModal } = await import('./ai/setupModal');
		const m = new AiSetupModal(plugin);
		const close = m.onClose.bind(m);
		m.onClose = () => {
			close();
			redraw();
		};
		m.open();
	};

	const box = group(el, tx('Modelli'), tx('I modelli locali elaborano tutto sul dispositivo; con quelli cloud il testo inviato passa dal fornitore scelto.'));
	box.addClass('ambraia-ai-settings-models');
	const addRow = new Setting(box)
		.setName(s.aiModels.length ? tx('Aggiungi un modello') : tx('Configura l’AI'))
		.setDesc(tx('Procedura guidata: LM Studio, Ollama e Unsloth (locali) oppure OpenAI, Claude, Gemini, OpenRouter, Groq, Mistral, DeepSeek, xAI o qualsiasi server compatibile OpenAI.'))
		.addButton((b) =>
			b
				.setButtonText(s.aiModels.length ? tx('Aggiungi') : tx('Configura'))
				.setCta()
				.onClick(() => void openAiSetup()),
		);
	addRow.settingEl.addClass('ambraia-target-add');

	for (const m of s.aiModels) {
		const isDef = (cur?.id ?? '') === m.id;
		const local = preset(m.provider).local;
		const row = new Setting(box).setName(modelLabel(m));
		row.settingEl.addClass('ambraia-ai-model-row');
		brandBadge(row.nameEl, m.provider, preset(m.provider).name, 'var(--interactive-accent)', 'is-inline');
		row.nameEl.prepend(row.nameEl.lastElementChild!);
		row.setDesc([local ? tx('Locale') : tx('Cloud'), ai.baseUrlFor(m.provider, m.baseUrl), m.noTools ? tx('senza strumenti (agente → ricerca nel vault)') : ''].filter(Boolean).join(' · '));
		if (isDef) row.nameEl.createSpan({ cls: 'ambraia-badge', text: tx('Predefinito') });
		else
			row.addButton((b) =>
				b.setButtonText(tx('Rendi predefinito')).onClick(async () => {
					s.aiChatModel = m.id;
					await save();
					redraw();
				}),
			);
		row.addExtraButton((b) =>
			b
				.setIcon('activity')
				.setTooltip(tx('Prova la connessione'))
				.onClick(async () => {
					const n = new Notice(tx('Provo {0}…', m.model), 0);
					try {
						const r = await ai.test(m);
						new Notice(tx('{0} risponde: “{1}”', m.model, r.slice(0, 80)));
					} catch (e) {
						new Notice(tx('Connessione non riuscita: {0}', e instanceof Error ? e.message : String(e)), 10000);
					} finally {
						n.hide();
					}
				}),
		);
		row.addExtraButton((b) =>
			b
				.setIcon('trash-2')
				.setTooltip(tx('Rimuovi'))
				.onClick(async () => {
					if (!(await confirm(plugin.app, tx('Rimuovere il modello?'), modelLabel(m), tx('Rimuovi'), true))) return;
					await ai.removeModel(m.id);
					plugin.refreshAiViews();
					redraw();
				}),
		);
	}

	const use = group(el, tx('Comportamento'));
	segmented(use, tx('Modalità predefinita della chat'), tx('Chat libera, domande sulle tue note o agente che può cercare e modificare note.'), Object.entries(MODE_LABELS) as [typeof s.aiDefaultMode, string][], s.aiDefaultMode, async (v) => {
		s.aiDefaultMode = v;
		await save();
	});
	segmented(
		use,
		tx('Modifiche dell’agente alle note'),
		tx('“Chiedi” mostra ogni modifica prima di applicarla.'),
		[
			['ask', tx('Chiedi')],
			['auto', tx('Sempre')],
			['never', tx('Mai')],
		],
		s.aiWrites,
		async (v) => {
			s.aiWrites = v;
			await save();
		},
	);
	toggle(use, tx('Salva le chat'), tx('Le conversazioni diventano note Markdown, riapribili dalla cronologia della chat.'), 'aiAutosave');
	toggle(use, tx('Memoria'), tx('L’AI ricorda preferenze e fatti importanti tra una chat e l’altra, in una nota che puoi leggere e modificare.'), 'aiMemory');

	const priv = group(el, tx('Privacy e accesso a internet'), tx('Ambraia non ha server: le richieste partono dal tuo dispositivo verso il modello scelto e, solo se lo attivi, verso i siti indicati.'));
	new Setting(priv)
		.setName(tx('Note escluse dall’AI'))
		.setDesc(tx('Una cartella o nota per riga: non vengono mai lette, inviate né indicizzate.'))
		.addTextArea((t) => {
			t.setPlaceholder('Archivio/\nprivato/');
			t.setValue(s.aiExclude).onChange(async (v) => {
				s.aiExclude = v;
				ai.index.markDirty();
				await save();
			});
			t.inputEl.rows = 3;
		});
	toggle(priv, tx('Leggi i link incollati'), tx('Pagine, PDF e post di X (tramite oEmbed) vengono scaricati dal dispositivo e allegati. I video YouTube si leggono solo tramite le API ufficiali (vedi «Video YouTube»).'), 'aiWebAccess');
	toggle(priv, tx('Segna i testi generati dall’AI'), tx('Aggiunge la proprietà “ai-generated” alle note create dall’AI e “ai-assisted” a quelle in cui inserisce o modifica testo, come richiesto dal Regolamento UE sull’IA (art. 50).'), 'aiMarkOutput');
	const keyField = (parent: HTMLElement, name: string, desc: string, provider: string, url: string) => {
		const st = new Setting(parent).setName(name).setDesc(desc);
		st.addText((t) => {
			t.inputEl.type = 'password';
			t.inputEl.autocomplete = 'off';
			t.setPlaceholder(ai.getKey(provider) ? tx('Chiave salvata nel portachiavi') : tx('Incolla la chiave'));
			t.inputEl.addEventListener('change', () => {
				const v = t.getValue().trim();
				if (!v) return;
				void ai.setKey(provider, v).then(() => {
					t.setValue('');
					t.setPlaceholder(tx('Chiave salvata nel portachiavi'));
					new Notice(tx('Chiave salvata.'));
				});
			});
		});
		st.addExtraButton((b) => b.setIcon('external-link').setTooltip(tx('Ottieni una chiave')).onClick(() => window.open(url)));
		if (ai.getKey(provider))
			st.addExtraButton((b) =>
				b
					.setIcon('trash-2')
					.setTooltip(tx('Rimuovi la chiave'))
					.onClick(async () => {
						await ai.setKey(provider, '');
						redraw();
					}),
			);
		st.settingEl.addClass('ambraia-sub-setting');
		return st;
	};
	const hasGemini = !!ai.getKey('gemini');
	segmented(
		priv,
		tx('Ricerca web per l’agente'),
		hasGemini
			? tx('Automatica: Ricerca Google tramite la tua chiave Gemini (API ufficiale). Per utenti UE, Svizzera e Regno Unito usa solo Paid Services; Gemini richiede almeno 18 anni. Se la quota finisce, usa le fonti gratuite.')
			: tx('Automatica: fonti gratuite senza chiave (DuckDuckGo Instant Answers e Wikipedia, API ufficiali). Gemini richiede almeno 18 anni e, per utenti UE, Svizzera e Regno Unito, solo Paid Services.'),
		[
			['auto', tx('Automatica')],
			['searxng', 'SearXNG'],
			['off', tx('No')],
		],
		s.aiWebSearch,
		async (v) => {
			s.aiWebSearch = v;
			await save();
			redraw();
		},
	);
	if (s.aiWebSearch === 'searxng')
		new Setting(priv)
			.setName(tx('Indirizzo SearXNG'))
			.setDesc(tx('Es. http://localhost:8888. In settings.yml aggiungi “json” a search → formats.'))
			.addText((t) =>
				t
					.setValue(s.aiSearxngUrl)
					.onChange(async (v) => {
						s.aiSearxngUrl = v.trim();
						await save();
					}),
			)
			.settingEl.addClass('ambraia-sub-setting');
	segmented(
		priv,
		tx('Video YouTube'),
		tx('Automatico: con una chiave Gemini il video viene “guardato” da Google Gemini (trascrizione o riassunto); con una chiave YouTube Data API si leggono titolo, durata e descrizione; altrimenti solo il titolo. Puoi anche allegare sottotitoli .srt/.vtt.'),
		[
			['auto', tx('Automatico')],
			['title', tx('Solo titolo')],
		],
		s.aiYoutube,
		async (v) => {
			s.aiYoutube = v;
			await save();
		},
	);
	const webKeys = priv.createEl('details', { cls: 'ambraia-settings-details' });
	webKeys.createEl('summary', { text: tx('Chiavi per ricerca web e YouTube') });
	keyField(webKeys, tx('Chiave Google Gemini'), tx('Serve per la Ricerca Google e i video YouTube (è la stessa chiave del fornitore Gemini). Gemini richiede almeno 18 anni; per utenti UE, Svizzera e Regno Unito sono consentiti solo Paid Services. Per tali utenti i dati non vengono usati per migliorare i servizi Google secondo i termini Gemini API applicabili.'), 'gemini', 'https://aistudio.google.com/apikey');
	if (s.aiYoutube === 'auto') keyField(webKeys, tx('Chiave YouTube Data API (facoltativa)'), tx('Gratuita da Google Cloud Console (YouTube Data API v3): titolo, durata e descrizione dei video quando non c’è una chiave Gemini.'), 'youtube', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com');

	// semantic search
	const sem = group(el, tx('Ricerca semantica'));
	const embModels = s.aiEmbedding ? `${s.aiEmbedding.model} · ${preset(s.aiEmbedding.provider).name}` : tx('non attiva (ricerca per parole chiave)');
	new Setting(sem)
		.setName(tx('Indice delle note'))
		.setDesc(tx('Modello di embedding: {0}. Si sceglie dalla configurazione guidata (es. nomic-embed-text in LM Studio/Ollama, text-embedding-3-small su OpenAI).', embModels))
		.addButton((b) =>
			b.setButtonText(tx('Ricostruisci indice')).onClick(async () => {
				b.setDisabled(true);
				b.setButtonText(tx('Indicizzo…'));
				try {
					new Notice(await ai.rebuildIndex((d, t) => {
						b.setButtonText(`${d}/${t}…`);
					}));
				} catch (e) {
					new Notice(tx('Indicizzazione non riuscita: ') + (e instanceof Error ? e.message : String(e)));
				}
				b.setDisabled(false);
				b.setButtonText(tx('Ricostruisci indice'));
			}),
		)
		.addExtraButton((b) =>
			b
				.setIcon('x')
				.setTooltip(tx('Disattiva la ricerca semantica'))
				.onClick(async () => {
					s.aiEmbedding = null;
					await ai.semantic.clear();
					await save();
					redraw();
				}),
		);

	const more = advanced(el);
	// keys & URLs for each provider in use (or all, in the details box)
	const adv = more.createDiv('ambraia-settings-keys');
	adv.createDiv({ cls: 'ambraia-set-group-title', text: tx('Chiavi API e indirizzi dei server') });
	adv.createDiv({ cls: 'ambraia-set-group-desc', text: tx('Le chiavi restano nel portachiavi di Obsidian su questo dispositivo e non vengono sincronizzate.') });
	const used = new Set(s.aiModels.map((m) => m.provider));
	const keyRow = (parent: HTMLElement, p: (typeof PRESETS)[number]) => {
		const row = new Setting(parent).setName(p.name).setDesc(p.local ? tx('Server locale') : p.needsKey ? tx('Chiave API e indirizzo (facoltativo)') : tx('Indirizzo del server'));
		if (p.needsKey || p.id === 'custom')
			row.addText((t) => {
				const has = !!ai.getKey(p.id);
				t.inputEl.type = 'password';
				t.inputEl.autocomplete = 'off';
				// Never render existing secret keys in plaintext DOM value; save on commit (#165)
				t.setPlaceholder(has ? '•••••••• (' + tx('Chiave API') + ')' : (p.needsKey ? tx('Chiave API') : tx('Chiave (facoltativa)')));
				t.inputEl.addEventListener('change', () => {
					const val = t.inputEl.value.trim();
					if (!val) return;
					void ai.setKey(p.id, val).then(() => {
						t.inputEl.value = '';
						t.setPlaceholder('•••••••• (' + tx('Chiave API') + ')');
					});
				});
			});
		row.addText((t) =>
			t
				.setPlaceholder(p.baseUrl || 'http://localhost:8080/v1')
				.setValue(s.aiProviderUrls[p.id] ?? '')
				.onChange(async (v) => {
					const raw = v.trim();
					if (!raw) {
						delete s.aiProviderUrls[p.id];
						await save();
						return;
					}
					try {
						const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
						if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
						s.aiProviderUrls[p.id] = u.href.replace(/\/+$/, '');
						await save();
					} catch {
						/* ignore incomplete URL while typing */
					}
				}),
		);
	};
	for (const p of PRESETS) if (used.has(p.id)) keyRow(adv, p);
	const rest = PRESETS.filter((p) => !used.has(p.id));
	if (rest.length) {
		const d = adv.createEl('details', { cls: 'ambraia-settings-details' });
		d.createEl('summary', { text: used.size ? tx('Altri servizi') : tx('Tutti i servizi') });
		for (const p of rest) keyRow(d, p);
	}

	new Setting(more)
		.setName(tx('Istruzioni di sistema'))
		.setDesc(tx('Aggiunte a ogni conversazione (es. “Rispondi in modo sintetico”).'))
		.addTextArea((t) =>
			t.setValue(s.aiSystemPrompt).onChange(async (v) => {
				s.aiSystemPrompt = v;
				await save();
			}),
		);
	new Setting(more).setName(tx('Creatività (temperatura)')).addSlider((sl) =>
		sl
			.setLimits(0, 2, 0.1)
			.setValue(s.aiTemperature)
			.onChange(async (v) => {
				s.aiTemperature = v;
				await save();
			}),
	);
	new Setting(more)
		.setName(tx('Limite del contesto (caratteri)'))
		.setDesc(tx('Testo massimo allegato dalle note. Riducilo per modelli locali piccoli.'))
		.addText((t) => {
			t.inputEl.type = 'number';
			t.setValue(String(s.aiContextChars)).onChange(async (v) => {
				const n = Math.floor(Number(v));
				if (!Number.isFinite(n)) return;
				const clamped = Math.max(1000, Math.min(500_000, n));
				s.aiContextChars = clamped;
				await save();
			});
		});
	folder(more, tx('Cartella dei prompt'), 'aiPromptsFolder', 'Ambraia/Prompt').addButton((b) => b.setButtonText(tx('Nuovo prompt')).onClick(() => void plugin.createSamplePrompt()));
	folder(more, tx('Cartella delle chat'), 'aiChatsFolder', 'Ambraia/Chat');
	folder(more, tx('Cartella dei progetti'), 'aiProjectsFolder', 'Ambraia/Progetti').addButton((b) => b.setButtonText(tx('Nuovo progetto')).onClick(() => void plugin.createProject()));
	folder(more, tx('Nota della memoria'), 'aiMemoryFile', 'Ambraia/Memoria.md');
}

/** “Condivisione” tab. */
export function renderShareSettings(el: HTMLElement, plugin: AmbraiaPlugin, redraw: () => void) {
	const links = group(el, tx('Link condivisi'), tx('Chi riceve il link legge la nota in una pagina web, senza Obsidian e senza account. Il contenuto è cifrato: la chiave sta nella parte del link dopo “#”, che il browser non invia a nessun server.'));
	groupHelp(links, tx('Link condivisi'), [
		tx('Il link contiene solo una chiave. Quando qualcuno lo apre, uno dei tuoi dispositivi con Obsidian aperto risponde con la versione attuale della nota, dopo aver controllato profilo, password, scadenza e numero di aperture. Puoi modificarlo o revocarlo in ogni momento.'),
		tx('Profili: con lo stesso link puoi dare accessi diversi, ognuno con la sua password. Per esempio “Modifica” con password, una sola apertura e possibilità di modificare, e “Lettura” senza password, aperture illimitate per un giorno.'),
		tx('Le modifiche fatte dal browser vengono unite riga per riga a quelle fatte nel frattempo, anche sui tuoi dispositivi offline: quando si risincronizzano tutto torna coerente.'),
		tx('I link e il loro stato viaggiano cifrati nell’elenco dispositivi: ogni dispositivo sincronizzato può rispondere e gestirli.'),
		tx('Chi legge non vede proprietà, commenti %%…%%, incorporamenti e immagini locali; chi può modificare vede il testo completo, tranne le proprietà. Condividi solo contenuti che hai il diritto di diffondere.'),
	]);
	const n = plugin.shares?.store.all().length ?? 0;
	new Setting(links)
		.setName(tx('Link condivisi'))
		.setDesc(n ? tx('{0} link creati da questo vault.', n) : tx('Nessun link creato. Usa “Condividi con un link” dal menu di una nota.'))
		.addButton((b) =>
			b.setButtonText(tx('Apri elenco')).onClick(async () => {
				const { SharesModal } = await import('./share/ui');
				new SharesModal(plugin.shares).open();
			}),
		)
		.addButton((b) =>
			b.setButtonText(tx('Gestisci Link')).onClick(async () => {
				const { ShareAdvancedModal } = await import('./share/ui');
				new ShareAdvancedModal(plugin, redraw).open();
			}),
		);
}

export function renderCalendarSettings(el: HTMLElement, plugin: AmbraiaPlugin, redraw: () => void) {
	const s = plugin.settings;
	const save = async () => {
		await plugin.saveSettings();
		plugin.refreshCalendars();
	};
	const text = (parent: HTMLElement, name: string, desc: string, key: 'dailyFolder' | 'dailyFormat' | 'dailyTemplate' | 'weeklyFolder' | 'weeklyFormat' | 'weeklyTemplate', ph: string) => {
		const st = new Setting(parent).setName(name).addText((t) =>
			t
				.setPlaceholder(ph)
				.setValue(s[key])
				.onChange(async (v) => {
					s[key] = v.trim();
					await save();
				}),
		);
		if (desc) st.setDesc(desc);
		st.settingEl.addClass('ambraia-sub-setting');
		return st;
	};
	const toggle = (parent: HTMLElement, name: string, desc: string, key: 'calendarUseCoreDaily' | 'calendarShowTasks' | 'calendarClickCreates' | 'calendarOnStart' | 'weeklyNotes', again = false) =>
		new Setting(parent)
			.setName(name)
			.setDesc(desc)
			.addToggle((t) =>
				t.setValue(s[key]).onChange(async (v) => {
					s[key] = v;
					await save();
					if (again) redraw();
				}),
			);
	const view = group(el, tx('Calendario'));
	segmented(
		view,
		tx('Primo giorno della settimana'),
		'',
		[
			['locale', tx('Automatico')],
			['monday', tx('Lunedì')],
			['sunday', tx('Domenica')],
		],
		s.calendarWeekStart,
		async (v) => {
			s.calendarWeekStart = v;
			await save();
		},
	);
	toggle(view, tx('Note della settimana'), tx('Mostra i numeri delle settimane: un clic apre o crea la nota settimanale.'), 'weeklyNotes', true);
	if (s.weeklyNotes) {
		text(view, tx('Cartella'), '', 'weeklyFolder', tx('Settimane'));
		text(view, tx('Formato del nome'), '', 'weeklyFormat', 'gggg-[W]ww');
		text(view, tx('Modello'), '', 'weeklyTemplate', 'Modelli/Settimana');
	}
	toggle(view, tx('Apri il calendario all’avvio'), '', 'calendarOnStart');
}
