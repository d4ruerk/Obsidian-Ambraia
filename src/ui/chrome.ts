import * as obsidian from 'obsidian';
import { Menu, setIcon } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { pickIcon } from './pickers';
import { renderIcon } from './util';
import { tx } from '../i18n';

/**
 * Returns the live Obsidian runtime version string (e.g. "v1.16.1"), read dynamically from the
 * Obsidian API without ever hardcoding a version number.
 */
export function getObsidianVersion(): string {
	const modVer = (obsidian as { apiVersion?: unknown }).apiVersion;
	if (typeof modVer === 'string' && modVer.trim()) {
		const v = modVer.trim();
		return v.startsWith('v') ? v : `v${v}`;
	}
	if (typeof window !== 'undefined') {
		const appVer = (window as unknown as { app?: { version?: unknown } }).app?.version;
		if (typeof appVer === 'string' && appVer.trim()) {
			const v = appVer.trim();
			return v.startsWith('v') ? v : `v${v}`;
		}
	}
	return '';
}

/**
 * Manages the floating-card chrome elements introduced in Ambraia 1.2.0:
 *  - Top-left Obsidian brand mark + dynamic runtime version badge
 *  - Bold "Note" card header inside the file explorer
 *  - Bottom-left vault switcher custom per-vault icon (clickable to pick/remove)
 * All nodes are cleanly removed on unload or when the theme is disabled.
 */
export class AmbraiaChrome {
	private timer: number | null = null;
	private loaded = false;

	constructor(private plugin: AmbraiaPlugin) {}

	load() {
		this.loaded = true;
		const p = this.plugin;
		p.registerEvent(p.app.workspace.on('layout-change', () => this.schedule()));
		p.registerEvent(p.app.workspace.on('active-leaf-change', () => this.schedule()));
		p.app.workspace.onLayoutReady(() => this.refresh());
	}

	schedule(ms = 60) {
		if (!this.loaded) return;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.refresh();
		}, ms);
	}

	refresh() {
		if (!this.loaded) return;
		const enabled = !!this.plugin.settings.ambraiaTheme;
		if (!enabled) {
			this.removeAll();
			return;
		}
		this.syncBrandBar();
		this.syncExplorerHeading();
		this.syncVaultIcon();
	}

	private syncBrandBar() {
		const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
		const host =
			doc.querySelector<HTMLElement>('.titlebar-left') ??
			doc.querySelector<HTMLElement>('.workspace-ribbon.mod-left') ??
			doc.querySelector<HTMLElement>('.workspace-split.mod-left-split .workspace-tab-header-container');
		if (!host) return;

		let bar = doc.querySelector<HTMLElement>('.ambraia-brand-bar');
		if (bar && bar.parentElement !== host) {
			bar.remove();
			bar = null;
		}
		if (!bar) {
			bar = createDiv({ cls: 'ambraia-brand-bar' });
			const ic = bar.createSpan({ cls: 'ambraia-brand-icon', attr: { 'aria-hidden': 'true' } });
			setIcon(ic, 'gem');
			bar.createSpan({ cls: 'ambraia-brand-name', text: 'Obsidian' });
			bar.createSpan({ cls: 'ambraia-brand-version' });
			host.prepend(bar);
		}
		const verEl = bar.querySelector<HTMLElement>('.ambraia-brand-version');
		if (verEl) {
			const v = getObsidianVersion();
			verEl.setText(v);
			verEl.toggleClass('ambraia-hidden', !v);
		}
	}

	private syncExplorerHeading() {
		const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
		const explorers = doc.querySelectorAll<HTMLElement>('.workspace-leaf-content[data-type="file-explorer"]');
		explorers.forEach((leaf) => {
			let heading = leaf.querySelector<HTMLElement>('.ambraia-explorer-heading');
			if (!heading) {
				heading = createDiv({ cls: 'ambraia-explorer-heading' });
				const files = leaf.querySelector<HTMLElement>('.nav-files-container');
				if (files) files.before(heading);
				else leaf.prepend(heading);
			}
			const label = tx('Note');
			if (heading.textContent !== label) heading.setText(label);
		});
	}

	private syncVaultIcon() {
		const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
		const profiles = doc.querySelectorAll<HTMLElement>('.workspace-sidedock-vault-profile');
		profiles.forEach((profile) => {
			const switcher = profile.querySelector<HTMLElement>('.workspace-drawer-vault-switcher') ?? profile;
			const nameEl = switcher.querySelector<HTMLElement>('.workspace-drawer-vault-name');
			let btn = switcher.querySelector<HTMLButtonElement>('.ambraia-vault-icon');
			if (!btn) {
				btn = createEl('button', {
					type: 'button',
					cls: 'ambraia-vault-icon clickable-icon',
					attr: { 'aria-label': tx('Icona del vault') },
				});
				btn.addEventListener('click', (e) => {
					e.preventDefault();
					e.stopPropagation();
					void this.chooseVaultIcon();
				});
				btn.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					const menu = new Menu();
					menu.addItem((i) =>
						i
							.setTitle(tx('Scegli icona del vault'))
							.setIcon('smile')
							.onClick(() => void this.chooseVaultIcon()),
					);
					if (this.plugin.settings.vaultIcon) {
						menu.addItem((i) =>
							i
								.setTitle(tx('Rimuovi icona del vault'))
								.setIcon('trash')
								.onClick(async () => {
									this.plugin.settings.vaultIcon = '';
									await this.plugin.saveSettings();
									this.syncVaultIcon();
								}),
						);
					}
					menu.showAtMouseEvent(e);
				});
				if (nameEl) nameEl.before(btn);
				else switcher.prepend(btn);
			}
			const icon = (this.plugin.settings.vaultIcon ?? '').trim();
			btn.toggleClass('has-custom-icon', !!icon);
			if (btn.dataset.iconSig !== icon) {
				btn.dataset.iconSig = icon;
				if (icon) renderIcon(this.plugin.app, btn, icon);
				else {
					btn.empty();
					setIcon(btn, 'user');
				}
			}
		});
	}

	private async chooseVaultIcon() {
		const cur = (this.plugin.settings.vaultIcon ?? '').trim();
		const picked = await pickIcon(this.plugin.app, !!cur);
		if (picked === undefined) return;
		this.plugin.settings.vaultIcon = picked ?? '';
		await this.plugin.saveSettings();
		this.syncVaultIcon();
	}

	private removeAll() {
		const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
		doc.querySelectorAll('.ambraia-brand-bar, .ambraia-explorer-heading, .ambraia-vault-icon').forEach((el) => el.remove());
	}

	unload() {
		this.loaded = false;
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		this.removeAll();
	}
}
