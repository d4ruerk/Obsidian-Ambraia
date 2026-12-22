import { App, Modal, Notice, Setting, TFile } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { tx } from '../i18n';
import { isImageExt, mimeForImageExt } from './images';

export type TargetImageFormat = 'webp' | 'avif' | 'jpeg' | 'png' | 'original';

export interface OptimizeResult {
	data: ArrayBuffer;
	ext: string;
	mime: string;
	savedBytes: number;
}

const OPTIMIZABLE_EXT = new Set(['png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'webp', 'avif']);

function supportsCanvasMime(mime: string): boolean {
	if (typeof document === 'undefined') return false;
	try {
		const c = createEl('canvas');
		c.width = 2;
		c.height = 2;
		return c.toDataURL(mime).startsWith(`data:${mime}`);
	} catch {
		return false;
	}
}

/** Resolves the best natively encodable target format (falling back gracefully on WebViews like iOS WKWebView). */
export function resolveTargetFormat(preferred: TargetImageFormat): { ext: string; mime: string } | null {
	if (preferred === 'original') return null;
	if (preferred === 'avif' && supportsCanvasMime('image/avif')) return { ext: 'avif', mime: 'image/avif' };
	if ((preferred === 'avif' || preferred === 'webp') && supportsCanvasMime('image/webp')) return { ext: 'webp', mime: 'image/webp' };
	if (preferred === 'png') return { ext: 'png', mime: 'image/png' };
	return { ext: 'jpg', mime: 'image/jpeg' };
}

/** Encodes a raw image ArrayBuffer using the native Canvas API (zero extra deps/WASM). */
export async function optimizeImageBuffer(
	buf: ArrayBuffer,
	srcExt: string,
	preferred: TargetImageFormat,
	quality = 0.82,
	maxDim = 2560,
): Promise<OptimizeResult | null> {
	const ext = srcExt.toLowerCase().replace(/^\./, '');
	if (!OPTIMIZABLE_EXT.has(ext)) return null;
	const target = resolveTargetFormat(preferred);
	if (!target) return null;
	if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
		return null;
	}

	const blob = new Blob([buf], { type: mimeForImageExt(ext) });
	const url = URL.createObjectURL(blob);
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = new Image();
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error('Image decode failed'));
			el.src = url;
		});
		let w = img.naturalWidth || img.width;
		let h = img.naturalHeight || img.height;
		if (!w || !h) return null;
		if (maxDim > 0 && Math.max(w, h) > maxDim) {
			const scale = maxDim / Math.max(w, h);
			w = Math.max(1, Math.round(w * scale));
			h = Math.max(1, Math.round(h * scale));
		}
		const canvas = createEl('canvas');
		canvas.width = w;
		canvas.height = h;
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		ctx.drawImage(img, 0, 0, w, h);
		const outBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, target.mime, quality));
		if (!outBlob) return null;
		const outBuf = await outBlob.arrayBuffer();
		if (outBuf.byteLength >= buf.byteLength) return null;
		return { data: outBuf, ext: target.ext, mime: target.mime, savedBytes: buf.byteLength - outBuf.byteLength };
	} finally {
		URL.revokeObjectURL(url);
	}
}

export async function rewriteImageLinks(app: App, oldPath: string, newPath: string): Promise<number> {
	const oldName = oldPath.split('/').pop() ?? oldPath;
	const newName = newPath.split('/').pop() ?? newPath;
	const encOldPath = encodeURI(oldPath);
	const encNewPath = encodeURI(newPath);
	const encOldName = encodeURI(oldName);
	const encNewName = encodeURI(newName);
	let updated = 0;
	for (const md of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(md);
		const refs = [...(cache?.embeds ?? []), ...(cache?.links ?? [])];
		if (!refs.some((r) => r.link === oldPath || r.link === oldName || r.link.endsWith('/' + oldName) || r.link === encOldPath || r.link === encOldName)) continue;
		await app.vault.process(md, (text) => {
			let next = text;
			next = next.split(oldPath).join(newPath);
			if (encOldPath !== oldPath) next = next.split(encOldPath).join(encNewPath);
			if (oldName !== oldPath) {
				next = next.split(`[[${oldName}]]`).join(`[[${newName}]]`);
				next = next.split(`[[${oldName}|`).join(`[[${newName}|`);
				next = next.split(`(${oldName})`).join(`(${newName})`);
				if (encOldName !== oldName) next = next.split(`(${encOldName})`).join(`(${encNewName})`);
			}
			if (next !== text) updated++;
			return next;
		});
	}
	return updated;
}

/** Dry-run + batch vault image optimization modal. */
export class ImageOptimizeModal extends Modal {
	private format: TargetImageFormat;
	private dryRun = true;
	private running = false;
	private cancelled = false;

	constructor(private plugin: AmbraiaPlugin) {
		super(plugin.app);
		const raw = (plugin.settings.imageFormat as TargetImageFormat) || 'webp';
		this.format = raw === 'original' ? 'webp' : raw;
	}

	onOpen() {
		const c = this.contentEl;
		c.empty();
		c.createEl('h2', { text: tx('Ottimizzazione immagini del vault') });
		c.createEl('p', {
			cls: 'setting-item-description',
			text: tx('Converte le immagini più pesanti in un formato moderno (WebP o AVIF), aggiorna i link nelle note e sposta gli originali nel cestino.'),
		});

		new Setting(c).setName(tx('Formato di destinazione')).addDropdown((d) => {
			d.addOption('webp', 'WebP');
			d.addOption('avif', 'AVIF');
			d.addOption('jpeg', 'JPEG');
			d.setValue(this.format === 'original' ? 'webp' : this.format).onChange((v) => (this.format = v as TargetImageFormat));
		});

		new Setting(c)
			.setName(tx('Modalità prova (dry-run)'))
			.setDesc(tx('Calcola il risparmio stimato senza modificare alcun file.'))
			.addToggle((tg) => tg.setValue(this.dryRun).onChange((v) => (this.dryRun = v)));

		const log = c.createDiv({ cls: 'ambraia-img-opt-log' });
		const bar = c.createDiv({ cls: 'ambraia-modal-footer' });
		const runBtn = bar.createEl('button', { cls: 'mod-cta', text: tx('Avvia') });
		runBtn.onclick = async () => {
			if (this.running) return;
			this.running = true;
			runBtn.disabled = true;
			log.empty();
			try {
				const target = resolveTargetFormat(this.format);
				const targetExt = target?.ext ?? this.format;
				const files = this.app.vault.getFiles().filter((f) => {
					const ext = f.extension.toLowerCase();
					return isImageExt(ext) && ext !== targetExt && ext !== 'svg' && ext !== 'gif';
				});
				let converted = 0;
				let saved = 0;
				for (const f of files) {
					if (this.cancelled) break;
					const buf = await this.app.vault.readBinary(f);
					if (this.cancelled) break;
					const res = await optimizeImageBuffer(buf, f.extension, this.format);
					if (!res) continue;
					const dest = f.path.replace(/\.[^.]+$/, `.${res.ext}`);
					if (!this.dryRun) {
						if (this.app.vault.getAbstractFileByPath(dest)) continue;
						await this.app.vault.createBinary(dest, res.data);
						await rewriteImageLinks(this.app, f.path, dest);
						await this.app.fileManager.trashFile(f);
					}
					converted++;
					saved += res.savedBytes;
				}
				const mb = (saved / (1024 * 1024)).toFixed(2);
				if (!this.cancelled) {
					log.setText(
						this.dryRun
							? tx('Simulazione completata: {0} immagini ottimizzabili, risparmio stimato {1} MB.', converted, mb)
							: tx('Ottimizzazione completata: {0} immagini convertite, {1} MB risparmiati.', converted, mb),
					);
				}
			} catch (e) {
				if (!this.cancelled) new Notice(tx('Errore ottimizzazione immagini: {0}', e instanceof Error ? e.message : String(e)));
			} finally {
				this.running = false;
				runBtn.disabled = false;
			}
		};
	}

	onClose() {
		this.cancelled = true;
		this.contentEl.empty();
	}
}

export async function autoOptimizeFile(plugin: AmbraiaPlugin, file: TFile): Promise<void> {
	if (!plugin.settings.autoOptimizeImages) return;
	if (!isImageExt(file.extension) || file.extension.toLowerCase() === 'svg' || file.extension.toLowerCase() === 'gif') return;
	if (plugin.sync?.managers.some((m) => plugin.sync.writeGuard.inspect(file.path, m.id).isEcho)) return;
	const pref = (plugin.settings.imageFormat as TargetImageFormat) || 'webp';
	const target = resolveTargetFormat(pref);
	if (!target || pref === 'original' || file.extension.toLowerCase() === target.ext) return;
	const buf = await plugin.app.vault.readBinary(file);
	const res = await optimizeImageBuffer(buf, file.extension, pref);
	if (!res) return;
	const dest = file.path.replace(/\.[^.]+$/, `.${res.ext}`);
	if (plugin.app.vault.getAbstractFileByPath(dest)) return;
	await plugin.app.vault.createBinary(dest, res.data);
	const oldName = file.path.split('/').pop() ?? file.path;
	const newName = dest.split('/').pop() ?? dest;
	let activeUpdated = false;
	const activeView = plugin.app.workspace.activeEditor;
	const activeEd = activeView?.editor;
	if (activeEd) {
		const docText = activeEd.getValue();
		if (docText.includes(oldName) || docText.includes(file.path)) {
			const nextDoc = docText
				.split(file.path).join(dest)
				.split(`[[${oldName}]]`).join(`[[${newName}]]`)
				.split(`[[${oldName}|`).join(`[[${newName}|`)
				.split(`(${oldName})`).join(`(${newName})`);
			if (nextDoc !== docText) {
				activeEd.setValue(nextDoc);
				activeUpdated = true;
			}
		}
	}
	const cacheUpdated = await rewriteImageLinks(plugin.app, file.path, dest);
	// Avoid trashing if an active note still references the old file and wasn't updated
	const stillReferenced = activeEd?.getValue().includes(oldName) && !activeUpdated && cacheUpdated === 0;
	if (!stillReferenced) {
		await plugin.app.fileManager.trashFile(file);
	}
}
