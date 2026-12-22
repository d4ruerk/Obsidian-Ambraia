import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { editorLivePreviewField, MarkdownPostProcessorContext, TFile } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { tx } from '../i18n';

/**
 * Numbered Task Lists ("Lista Attività numerata", Report 1 §7).
 * Supports three inline notations:
 *  - Form A: `- [ ] 1 Testo` / `- [x] 1 Testo` (standard checkbox + number)
 *  - Form B: `1 [ ] Testo` / `1 [x] Testo` (number + checkbox)
 *  - Form C: `[1] Testo` / `[12] Testo` (bare bracketed number, excluding `[1]:`, `[1](`, `[1][`, `[^1]`)
 * Toggling a bare Form C item converts `[1] Testo` → `[x] 1 Testo` (or `[ ] 1 Testo` when unchecked).
 */

export type NumberedTaskForm = 'A' | 'B' | 'C';

export interface NumberedTaskMatch {
	form: NumberedTaskForm;
	/** Start/end offsets within the line (0-based). */
	from: number;
	to: number;
	indent: string;
	bullet: string;
	number: number;
	checked: boolean;
	body: string;
}

const FORM_A_RE = /^(\s*)((?:[-*+]\s+)?)(\[([ xX])\]\s+(\d{1,4})(?=\s|$))(.*)$/;
const FORM_B_RE = /^(\s*)(\d{1,4})(\s+\[([ xX])\](?=\s|$))(.*)$/;
const FORM_C_RE = /^(\s*)(\[(\d{1,4})\])(?!\s*[:([])(\s+)(.*)$/;

export function parseNumberedTaskLine(line: string): NumberedTaskMatch | null {
	let m = FORM_A_RE.exec(line);
	if (m) {
		return {
			form: 'A',
			from: m[1].length + m[2].length,
			to: m[1].length + m[2].length + m[3].length,
			indent: m[1],
			bullet: m[2],
			number: Number(m[5]),
			checked: m[4].trim().toLowerCase() === 'x',
			body: m[6],
		};
	}
	m = FORM_B_RE.exec(line);
	if (m) {
		return {
			form: 'B',
			from: m[1].length,
			to: m[1].length + m[2].length + m[3].length,
			indent: m[1],
			bullet: '',
			number: Number(m[2]),
			checked: m[4].trim().toLowerCase() === 'x',
			body: m[5],
		};
	}
	m = FORM_C_RE.exec(line);
	if (m) {
		// Reject footnote refs ([^1]) implicitly via \d+ and reference links/defs via negative lookahead
		return {
			form: 'C',
			from: m[1].length,
			to: m[1].length + m[2].length,
			indent: m[1],
			bullet: '',
			number: Number(m[3]),
			checked: false,
			body: m[4] + m[5],
		};
	}
	return null;
}

export function toggleNumberedTaskLine(line: string): string | null {
	const t = parseNumberedTaskLine(line);
	if (!t) return null;
	const next = !t.checked;
	const mark = next ? 'x' : ' ';
	if (t.form === 'A') return `${t.indent}${t.bullet}[${mark}] ${t.number}${t.body}`;
	if (t.form === 'B') return `${t.indent}${t.number} [${mark}]${t.body}`;
	// Form C: `[1] testo` -> `[x] 1 testo` (matches optional-bullet FORM_A_RE so toggling back works)
	return `${t.indent}[${mark}] ${t.number}${t.body}`;
}

export function isSkippableLines(lines: string[]): boolean[] {
	const skip = new Array<boolean>(lines.length).fill(false);
	let inFm = lines[0] === '---';
	let fenceChar = '';
	let fenceLen = 0;
	let inMath = false;
	let inComment = false;
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i];
		if (i === 0 && inFm) {
			skip[i] = true;
			continue;
		}
		if (inFm) {
			skip[i] = true;
			if (l === '---' || l === '...') inFm = false;
			continue;
		}
		const fm = /^\s*(`{3,}|~{3,})/.exec(l);
		if (fm) {
			skip[i] = true;
			if (!fenceChar) {
				fenceChar = fm[1][0];
				fenceLen = fm[1].length;
			} else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && l.trim().slice(fm[1].length).trim() === '') {
				fenceChar = '';
				fenceLen = 0;
			}
			continue;
		}
		if (fenceChar) {
			skip[i] = true;
			continue;
		}
		if (l.trim() === '$$') {
			skip[i] = true;
			inMath = !inMath;
			continue;
		}
		if (inMath) {
			skip[i] = true;
			continue;
		}
		if (inComment) {
			skip[i] = true;
			if (l.includes('%%')) inComment = false;
			continue;
		}
		const opens = (l.match(/%%/g) ?? []).length;
		if (opens % 2 === 1) {
			inComment = true;
			skip[i] = true;
		}
	}
	return skip;
}

/** Renumbers consecutive numbered task lines cleanly inside a document text, skipping code/frontmatter/math/comments. */
export function renumberTasksInText(text: string): string {
	const nl = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const skip = isSkippableLines(lines);
	let counter = 0;
	let lastIndent = '';
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		if (skip[i]) {
			counter = 0;
			continue;
		}
		const t = parseNumberedTaskLine(lines[i]);
		if (!t) {
			if (!lines[i].trim()) counter = 0;
			continue;
		}
		if (counter === 0 || t.indent !== lastIndent) {
			if (counter === 0) counter = 1;
			else if (t.indent.length < lastIndent.length) counter = 1;
			else counter++;
			lastIndent = t.indent;
		} else {
			counter++;
		}
		const mark = t.checked ? 'x' : ' ';
		const nextLine =
			t.form === 'A'
				? `${t.indent}${t.bullet}[${mark}] ${counter}${t.body}`
				: t.form === 'B'
					? `${t.indent}${counter} [${mark}]${t.body}`
					: `${t.indent}[${counter}]${t.body}`;
		if (nextLine !== lines[i]) {
			lines[i] = nextLine;
			changed = true;
		}
	}
	return changed ? lines.join(nl) : text;
}

class NumberedTaskWidget extends WidgetType {
	constructor(
		readonly number: number,
		readonly checked: boolean,
		readonly lineFrom: number,
		readonly lineTo: number,
		readonly form: NumberedTaskForm,
	) {
		super();
	}

	eq(other: NumberedTaskWidget): boolean {
		return other.number === this.number && other.checked === this.checked && other.lineFrom === this.lineFrom && other.form === this.form;
	}

	toDOM(view: EditorView): HTMLElement {
		const btn = createEl('button', {
			type: 'button',
			cls: `ambraia-numtask-badge${this.checked ? ' is-checked' : ''}`,
			text: this.checked ? `✓ ${this.number}` : String(this.number),
			attr: {
				role: 'checkbox',
				'aria-checked': String(this.checked),
				'aria-label': tx('Attività {0}: {1}', this.number, this.checked ? tx('completata') : tx('da fare')),
			},
		});
		const toggle = () => {
			const line = view.state.doc.lineAt(this.lineFrom);
			const next = toggleNumberedTaskLine(line.text);
			if (next === null) return;
			view.dispatch({
				changes: { from: line.from, to: line.to, insert: next },
				userEvent: 'input.ambraia.numtask',
			});
		};
		btn.addEventListener('mousedown', (e) => {
			e.preventDefault();
			e.stopPropagation();
			toggle();
		});
		btn.addEventListener('keydown', (e) => {
			if (e.key === ' ' || e.key === 'Enter') {
				e.preventDefault();
				e.stopPropagation();
				toggle();
			}
		});
		return btn;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

/** CodeMirror 6 Live Preview extension for numbered task lists. */
export function numberedTasksExtension(plugin: AmbraiaPlugin) {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}
			update(update: ViewUpdate) {
				if (update.docChanged || update.viewportChanged || update.selectionSet) {
					this.decorations = this.build(update.view);
				}
			}
			build(view: EditorView): DecorationSet {
				if (!plugin.settings.numberedTasks) return Decoration.none;
				let live = true;
				try {
					live = view.state.field<boolean>(editorLivePreviewField as never);
				} catch {
					/* not an Obsidian editor */
				}
				if (!live) return Decoration.none;
				const builder = new RangeSetBuilder<Decoration>();
				const doc = view.state.doc;
				const selLine = doc.lineAt(view.state.selection.main.head).number;
				const allLines: string[] = [];
				for (let i = 1; i <= doc.lines; i++) allLines.push(doc.line(i).text);
				const skip = isSkippableLines(allLines);
				let lastLine = 0;
				for (const { from, to } of view.visibleRanges) {
					let lineNo = doc.lineAt(from).number;
					const endNo = doc.lineAt(to).number;
					for (; lineNo <= endNo; lineNo++) {
						if (lineNo <= lastLine) continue;
						lastLine = lineNo;
						if (lineNo === selLine || skip[lineNo - 1]) continue;
						const line = doc.line(lineNo);
						const t = parseNumberedTaskLine(line.text);
						if (!t) continue;
						const deco = Decoration.replace({
							widget: new NumberedTaskWidget(t.number, t.checked, line.from, line.to, t.form),
						});
						builder.add(line.from + t.from, line.from + t.to, deco);
					}
				}
				return builder.finish();
			}
		},
		{ decorations: (v) => v.decorations },
	);
}

/** Reading View post-processor for numbered task lists (with accessible toggle updating the file). */
export function registerNumberedTasksPostProcessor(plugin: AmbraiaPlugin) {
	plugin.registerMarkdownPostProcessor((el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
		if (!plugin.settings.numberedTasks) return;
		const targets = el.querySelectorAll('li, p');
		targets.forEach((node) => {
			if (node.closest('pre, code')) return;
			const first = node.firstChild;
			if (!first || first.nodeType !== Node.TEXT_NODE) return;
			const raw = first.textContent ?? '';
			const m = /^(\s*)(\[(\d{1,4})\])(?!\s*[:([])(\s+)/.exec(raw);
			if (!m) return;
			const num = Number(m[3]);
			const btn = createEl('button', {
				type: 'button',
				cls: 'ambraia-numtask-badge',
				text: String(num),
				attr: {
					role: 'checkbox',
					'aria-checked': 'false',
					'aria-label': tx('Attività {0}: {1}', num, tx('da fare')),
				},
			});
			btn.onclick = async (e) => {
				e.preventDefault();
				e.stopPropagation();
				const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
				if (!(file instanceof TFile)) return;
				const info = ctx.getSectionInfo(node as HTMLElement);
				await plugin.app.vault.process(file, (content) => {
					const nl = content.includes('\r\n') ? '\r\n' : '\n';
					const lines = content.split(/\r?\n/);
					const start = info ? info.lineStart : 0;
					const end = info ? Math.min(lines.length - 1, info.lineEnd) : lines.length - 1;
					for (let i = start; i <= end; i++) {
						const t = parseNumberedTaskLine(lines[i]);
						if (t && t.number === num && t.form === 'C') {
							lines[i] = toggleNumberedTaskLine(lines[i])!;
							return lines.join(nl);
						}
					}
					return content;
				});
			};
			first.textContent = raw.slice(m[0].length);
			node.insertBefore(btn, first);
		});
	});
}
