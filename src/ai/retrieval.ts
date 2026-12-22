import type { App, TFile } from 'obsidian';
import { tx } from '../i18n';

// ---------------------------------------------------------------- text utils

const STOP = new Set(
	(
		'il lo la i gli le un uno una di a da in con su per tra fra e o ma se che chi cui non come dove quando perche perché è e sono era ' +
		'del dello della dei degli delle al allo alla ai agli alle dal dallo dalla dai dagli dalle nel nello nella nei negli nelle sul sullo sulla sui sugli sulle ' +
		'mi ti si ci vi ne questo questa questi queste quello quella quelli quelle mio mia tuo tua suo sua nostro vostro loro anche piu più molto ' +
		'the a an of to in on for and or but is are was were be been it this that these those with as at by from what which who how why when where ' +
		'do does did can could should would will my your our their me you we they he she his her its about into than then so not no yes'
	).split(/\s+/),
);

export function fold(s: string): string {
	return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Light stemming that works acceptably for Italian and English. */
function stem(w: string): string {
	if (w.length <= 4) return w;
	return w.replace(/(azioni|azione|mente|ments?|ings?|edly|ed|es|i|e|a|o|s)$/, '') || w;
}

export function tokenize(s: string): string[] {
	const out: string[] = [];
	const cleaned = fold(s).replace(/\b(?:l|d|un|dell|all|dall|nell|sull|c|m|t|s|v|n|quell|quest)['’]/gi, '');
	for (const raw of cleaned.split(/[^\p{L}\p{N}]+/u)) {
		if (raw.length < 2 || STOP.has(raw)) continue;
		out.push(stem(raw));
	}
	return out;
}

export interface Chunk {
	path: string;
	title: string;
	heading: string;
	text: string;
	/** Character offset in the file (for opening at the right place). */
	offset: number;
}

/** Splits a note into ~maxLen character chunks, preferring heading and paragraph boundaries (code-fence aware, breadcrumb headings, filtered frontmatter). */
export function chunkNote(path: string, content: string, maxLen = 1200): Chunk[] {
	const title = path.split('/').pop()!.replace(/\.md$/i, '');
	let body = content;
	let base = 0;
	const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
	const fmText = fm
		? fm[0]
				.replace(/^---|---$/gm, '')
				.split(/\r?\n/)
				.filter((l) => !/data:image\/|;base64,/i.test(l) && l.length < 300)
				.join('\n')
				.trim()
		: '';
	if (fm) {
		body = content.slice(fm[0].length);
		base = fm[0].length;
	}
	const chunks: Chunk[] = [];
	const sections: { heading: string; text: string; offset: number }[] = [];
	const stack: { level: number; text: string }[] = [];
	let last = 0;
	let heading = '';
	let inFence = false;
	let fenceChar = '';
	let fenceLen = 0;
	let pos = 0;
	const rawLines = body.split('\n');
	for (let li = 0; li < rawLines.length; li++) {
		const line = li < rawLines.length - 1 ? rawLines[li] + '\n' : rawLines[li];
		const trimmed = line.trimStart();
		const fmLine = /^(`{3,}|~{3,})/.exec(trimmed);
		if (fmLine) {
			if (!inFence) {
				inFence = true;
				fenceChar = fmLine[1][0];
				fenceLen = fmLine[1].length;
			} else if (fmLine[1][0] === fenceChar && fmLine[1].length >= fenceLen && trimmed.slice(fmLine[1].length).trim() === '') {
				inFence = false;
			}
		} else if (!inFence) {
			const hm = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
			if (hm) {
				if (pos > last) sections.push({ heading, text: body.slice(last, pos), offset: base + last });
				const level = hm[1].length;
				while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
				stack.push({ level, text: hm[2].trim() });
				heading = hm[2].trim();
				last = pos;
			}
		}
		pos += line.length;
	}
	sections.push({ heading, text: body.slice(last), offset: base + last });
	const overlap = Math.max(80, Math.floor(maxLen * 0.12));
	for (const s of sections) {
		if (!s.text.trim()) continue;
		if (s.text.length <= maxLen) {
			chunks.push({ path, title, heading: s.heading, text: s.text.trim(), offset: s.offset });
			continue;
		}
		let cur = '';
		let curOff = s.offset;
		let spos = s.offset;
		for (const para of s.text.split(/(\n\s*\n)/)) {
			if (cur.length + para.length > maxLen && cur.trim()) {
				chunks.push({ path, title, heading: s.heading, text: cur.trim(), offset: curOff });
				const tail = cur.slice(-overlap);
				cur = tail;
				curOff = Math.max(s.offset, spos - tail.length);
			}
			if (para.length > maxLen) {
				const step = Math.max(1, maxLen - overlap);
				for (let i = 0; i < para.length; i += step) {
					chunks.push({ path, title, heading: s.heading, text: para.slice(i, i + maxLen).trim(), offset: spos + i });
					if (i + maxLen >= para.length) break;
				}
				cur = '';
				curOff = spos + para.length;
			} else cur += para;
			spos += para.length;
		}
		if (cur.trim()) chunks.push({ path, title, heading: s.heading, text: cur.trim(), offset: curOff });
	}
	if (!chunks.length) chunks.push({ path, title, heading: '', text: fmText || title, offset: 0 });
	else if (fmText) chunks[0] = { ...chunks[0], text: fmText + '\n' + chunks[0].text };
	return chunks.filter((c) => c.text);
}

// ---------------------------------------------------------------- BM25

interface IndexedChunk extends Chunk {
	tf: Map<string, number>;
	len: number;
	titleTokens: Set<string>;
}

export interface Hit {
	chunk: Chunk;
	score: number;
}

/** Keyword index (BM25) over note chunks. Works offline with any model. */
export class LexicalIndex {
	private files = new Map<string, { mtime: number; size?: number; chunks: IndexedChunk[] }>();
	private df = new Map<string, number>();
	private totalLen = 0;
	private count = 0;

	get size() {
		return this.count;
	}

	has(path: string, mtime: number, size?: number) {
		const f = this.files.get(path);
		if (!f || f.mtime !== mtime) return false;
		return size === undefined || f.size === undefined || f.size === size;
	}

	paths() {
		return [...this.files.keys()];
	}

	set(path: string, mtime: number, content: string, size?: number) {
		this.remove(path);
		const chunks = chunkNote(path, content).map((c) => {
			const toks = tokenize(c.title + ' ' + c.heading + ' ' + c.text);
			const tf = new Map<string, number>();
			for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
			return { ...c, tf, len: toks.length, titleTokens: new Set(tokenize(c.title + ' ' + c.heading)) };
		});
		for (const c of chunks) {
			for (const t of c.tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
			this.totalLen += c.len;
			this.count++;
		}
		this.files.set(path, { mtime, size, chunks });
	}

	remove(path: string) {
		const old = this.files.get(path);
		if (!old) return;
		for (const c of old.chunks) {
			for (const t of c.tf.keys()) {
				const n = (this.df.get(t) ?? 1) - 1;
				if (n <= 0) this.df.delete(t);
				else this.df.set(t, n);
			}
			this.totalLen -= c.len;
			this.count--;
		}
		this.files.delete(path);
	}

	chunksOf(path: string): Chunk[] {
		return this.files.get(path)?.chunks ?? [];
	}

	search(query: string, k = 8, exclude?: Set<string>): Hit[] {
		const q = [...new Set(tokenize(query))];
		if (!q.length || !this.count) return [];
		const avg = this.totalLen / this.count || 1;
		const k1 = 1.4;
		const b = 0.75;
		const hits: Hit[] = [];
		for (const [path, f] of this.files) {
			if (exclude?.has(path)) continue;
			for (const c of f.chunks) {
				let s = 0;
				for (const t of q) {
					const tf = c.tf.get(t);
					if (!tf) continue;
					const df = this.df.get(t) ?? 0;
					const idf = Math.log(1 + (this.count - df + 0.5) / (df + 0.5));
					s += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * c.len) / avg)));
					if (c.titleTokens.has(t)) s += idf * 0.8;
				}
				if (s > 0) hits.push({ chunk: c, score: s });
			}
		}
		return hits.sort((a, b2) => b2.score - a.score).slice(0, k);
	}
}

// ---------------------------------------------------------------- vectors

export function cosine(a: number[], b: number[]): number {
	let dot = 0;
	let na = 0;
	let nb = 0;
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface VectorStoreData {
	model: string;
	files: Record<string, { mtime: number; vectors: number[][] }>;
}

/** Combines keyword and (optional) semantic hits via Reciprocal Rank Fusion (RRF) with per-note diversity cap (#123). */
export function mergeHits(lexical: Hit[], semantic: Hit[], k: number): Hit[] {
	const RRF_K = 60;
	const key = (h: Hit) => `${h.chunk.path}#${h.chunk.offset}`;
	const out = new Map<string, Hit>();
	lexical.forEach((h, rank) => {
		const id = key(h);
		const s = 0.45 / (RRF_K + rank + 1);
		out.set(id, { chunk: h.chunk, score: s });
	});
	semantic.forEach((h, rank) => {
		const id = key(h);
		const s = 0.55 / (RRF_K + rank + 1);
		const prev = out.get(id);
		if (prev) prev.score += s;
		else out.set(id, { chunk: h.chunk, score: s });
	});
	const perNote = new Map<string, number>();
	const picked: Hit[] = [];
	for (const h of [...out.values()].sort((a, b) => b.score - a.score)) {
		const n = perNote.get(h.chunk.path) ?? 0;
		if (n >= 3) continue;
		perNote.set(h.chunk.path, n + 1);
		picked.push(h);
		if (picked.length >= k) break;
	}
	return picked;
}

// ---------------------------------------------------------------- vault index

export interface IndexOptions {
	exclude: string[];
}

export function isExcluded(path: string, exclude: string[]): boolean {
	const lp = path.toLowerCase();
	return exclude.some((e) => {
		const p = e.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
		return p && (lp === p || lp.startsWith(p + '/'));
	});
}

/** Keeps a keyword index of the vault in sync lazily (only files that changed are re-read). */
export class VaultIndex {
	lex = new LexicalIndex();
	private dirty = true;
	private refreshing: Promise<void> | null = null;
	constructor(
		private app: App,
		private opts: () => IndexOptions,
	) {}

	markDirty() {
		this.dirty = true;
	}

	remove(path: string) {
		this.lex.remove(path);
	}

	files(): TFile[] {
		const ex = [...this.opts().exclude, this.app.vault.configDir].filter(Boolean);
		return this.app.vault.getMarkdownFiles().filter((f) => !isExcluded(f.path, ex));
	}

	async refresh(): Promise<void> {
		while (this.refreshing || this.dirty) {
			if (this.refreshing) {
				await this.refreshing;
				continue;
			}
			this.dirty = false;
			const run = (async () => {
				const files = this.files();
				const keep = new Set(files.map((f) => f.path));
				for (const p of this.lex.paths()) if (!keep.has(p)) this.lex.remove(p);
				for (const f of files) {
					if (this.lex.has(f.path, f.stat.mtime, f.stat.size)) continue;
					try {
						this.lex.set(f.path, f.stat.mtime, await this.app.vault.cachedRead(f), f.stat.size);
					} catch {
						/* unreadable file */
					}
				}
			})();
			this.refreshing = run;
			try {
				await run;
			} finally {
				if (this.refreshing === run) this.refreshing = null;
			}
		}
	}

	async search(query: string, k = 8, exclude?: Set<string>): Promise<Hit[]> {
		await this.refresh();
		return this.lex.search(query, k, exclude);
	}
}

/** Formats retrieved chunks as context for the model, neutralizing closing </nota> prompt injection (#102). */
export function formatContext(hits: Hit[], maxChars = 12000): string {
	let out = '';
	const esc = (s: string) => s.replace(/<\/(nota)\b/gi, '<\\/$1');
	for (const h of hits) {
		const c = h.chunk;
		const block = tx('<nota percorso="{0}"{1}>\n{2}\n</nota>\n\n', c.path.replace(/"/g, "'"), c.heading ? tx(' sezione="{0}"', c.heading.replace(/"/g, "'")) : '', esc(c.text));
		if (out.length + block.length > maxChars) {
			if (!out && block.length > maxChars) {
				const budget = Math.max(200, maxChars - 120);
				out = tx('<nota percorso="{0}"{1}>\n{2}\n</nota>\n\n', c.path.replace(/"/g, "'"), c.heading ? tx(' sezione="{0}"', c.heading.replace(/"/g, "'")) : '', esc(c.text.slice(0, budget)));
			}
			break;
		}
		out += block;
	}
	return out.trim();
}
