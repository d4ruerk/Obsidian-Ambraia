import { ItemView, Keymap, Menu, normalizePath, Notice, setIcon, TFile, WorkspaceLeaf } from 'obsidian';
import { moment } from '../ui/util';
import type AmbraiaPlugin from '../main';
import { availablePath, displayName, getIconFor, prompt, renderIcon, sanitizeFileName } from '../ui/util';
import {
	CalendarIndex,
	createPeriodic,
	dailyConfig,
	DatedTask,
	DayInfo,
	findPeriodic,
	isoDay,
	monthGrid,
	parseTasks,
	rescheduleTaskLine,
	resolveWeekStart,
	toDay,
	toggleTaskLine,
	weeklyConfig,
} from './dates';
import { tx } from '../i18n';
import { CalendarItemModal } from './itemModal';

export const CALENDAR_VIEW = 'ambraia-calendar';
type Moment = import('../ui/util').Moment;

/** What is being dragged onto a day. */
type Drag = { kind: 'task'; task: DatedTask } | { kind: 'page'; file: TFile; from: string };

const TIPS_KEY = 'ambraia-calendar-tips';

/** Folder of the notes with the tasks added from the calendar ("Calendario", "Calendar"… by language). */
export function calendarFolder(): string {
	return sanitizeFileName(tx('Calendario')) || 'Calendar';
}
const OVERDUE_DAYS = 60;

/** Calendar: one month, with daily notes, dated pages and tasks; agenda of the selected day. */
export class CalendarView extends ItemView {
	private cursor: Moment = moment().startOf('day');
	private selected: string = isoDay(new Date());
	private timer: number | null = null;
	private days = new Map<string, DayInfo>();
	private overdue: DatedTask[] = [];
	private gridEl!: HTMLElement;
	private agendaEl!: HTMLElement;
	private titleBox!: HTMLElement;
	private headEl!: HTMLElement;
	/** A change arrived while the panel was hidden: redraw when it is shown again. */
	private pending = false;
	private renderSeq = 0;
	private drag: Drag | null = null;
	private closePop: (() => void) | null = null;
	index: CalendarIndex;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: AmbraiaPlugin,
	) {
		super(leaf);
		// shared with the plugin (agenda, AI tools): one task cache for the whole vault
		this.index = plugin.calendarIndex ?? new CalendarIndex(this.app, () => this.plugin.settings);
	}

	getViewType() {
		return CALENDAR_VIEW;
	}
	getDisplayText() {
		return tx('Calendario');
	}
	getIcon() {
		return 'calendar-days';
	}

	async onOpen() {
		const c = this.contentEl;
		c.empty();
		c.addClass('ambraia-calendar');
		const card = c.createDiv('ambraia-calv-card');
		card.createDiv({ cls: 'ambraia-calv-heading', text: tx('Calendario') });
		// the header uses the same columns as the days: ‹ over the first day, date pill in the
		// middle, › over the last day (and an empty cell over the week numbers, when shown)
		const head = (this.headEl = card.createDiv('ambraia-calv-head'));
		head.createDiv('ambraia-calv-head-wk');
		const btn = (icon: string, label: string, fn: () => void, cls: string) => {
			const b = head.createEl('button', { cls: `ambraia-calv-btn clickable-icon ${cls}`, attr: { 'aria-label': label } });
			setIcon(b, icon);
			b.onclick = fn;
			return b;
		};
		btn('chevron-left', tx('Mese precedente'), () => this.shift(-1), 'ambraia-calv-prev');
		this.titleBox = head.createDiv('ambraia-calv-title');
		btn('chevron-right', tx('Mese successivo'), () => this.shift(1), 'ambraia-calv-next');

		this.tipsEl = card.createDiv('ambraia-calv-tips');
		this.toggleTips(false);

		this.gridEl = card.createDiv({ cls: 'ambraia-calv-grid', attr: { tabindex: '0', role: 'grid', 'aria-label': tx('Calendario') } });
		this.gridEl.addEventListener('keydown', (e) => this.onKey(e));
		this.agendaEl = c.createDiv('ambraia-calv-agenda ambraia-calv-agenda-card');

		const q = (f?: unknown) => {
			if (f instanceof TFile) this.index.invalidate(f.path);
			this.schedule();
		};
		this.registerEvent(this.app.vault.on('create', q));
		this.registerEvent(this.app.vault.on('delete', q));
		this.registerEvent(
			this.app.vault.on('rename', (f, oldPath) => {
				if (oldPath) this.index.invalidate(oldPath);
				q(f);
			}),
		);
		this.registerEvent(this.app.metadataCache.on('changed', q));
		this.registerEvent(this.app.workspace.on('file-open', () => this.markActive()));
		// changes made while the panel was hidden are drawn as soon as it is visible again
		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				if (this.pending && this.visible()) this.schedule(0);
			}),
		);
		// roll over at midnight
		this.registerInterval(
			window.setInterval(() => {
				const today = this.contentEl.querySelector<HTMLElement>('.ambraia-calv-day.is-today');
				if (today && today.dataset.date !== isoDay(new Date())) this.schedule();
			}, 60_000),
		);
		if (this.plugin.calendarStore) {
			const unsub = this.plugin.calendarStore.subscribe(() => this.schedule(10));
			this.register(() => unsub());
		}
		await this.render();
	}

	async onClose() {
		if (this.timer) window.clearTimeout(this.timer);
		this.closePop?.();
	}

	private visible(): boolean {
		const el = this.contentEl as HTMLElement & { isShown?: () => boolean };
		return typeof el.isShown === 'function' ? el.isShown() : true;
	}

	schedule(ms = 150) {
		if (this.timer) window.clearTimeout(this.timer);
		// a hidden panel does no work: typing in a note never rebuilds an invisible calendar
		if (!this.visible()) {
			this.pending = true;
			return;
		}
		this.pending = false;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			void this.render();
		}, ms);
	}

	shift(n: number) {
		this.cursor = this.cursor.clone().add(n, 'month');
		void this.render();
	}

	goToday() {
		this.cursor = moment().startOf('day');
		this.selected = isoDay(new Date());
		void this.render();
	}

	select(day: string, rerender = false) {
		this.selected = day;
		const m = moment(day, 'YYYY-MM-DD');
		const outside = !m.isSame(this.cursor, 'month');
		if (outside || rerender) {
			this.cursor = m.clone();
			void this.render();
			return;
		}
		this.gridEl.querySelectorAll('.is-selected').forEach((el) => el.removeClass('is-selected'));
		this.gridEl.querySelector(`[data-date="${day}"]`)?.addClass('is-selected');
		this.renderTitle();
		this.renderAgenda();
	}

	private tipsEl!: HTMLElement;

	/** Short guide shown on first use (and with the ? button): what clicks, drags and colours do. */
	private toggleTips(manual: boolean) {
		const ls = this.app as unknown as { loadLocalStorage?(k: string): unknown; saveLocalStorage?(k: string, v: unknown): void };
		const el = this.tipsEl;
		if (manual) {
			const open = !el.hasClass('is-open');
			el.toggleClass('is-open', open);
			if (!open) ls.saveLocalStorage?.(TIPS_KEY, 'seen');
		} else el.toggleClass('is-open', ls.loadLocalStorage?.(TIPS_KEY) !== 'seen');
		el.empty();
		if (!el.hasClass('is-open')) return;
		const head = el.createDiv('ambraia-calv-tips-head');
		setIcon(head.createSpan('ambraia-calv-tips-icon'), 'lightbulb');
		head.createSpan({ text: tx('Come si usa') });
		const close = head.createEl('button', { cls: 'clickable-icon ambraia-calv-tips-close', attr: { 'aria-label': tx('Chiudi') } });
		setIcon(close, 'x');
		close.onclick = () => {
			el.removeClass('is-open');
			el.empty();
			ls.saveLocalStorage?.(TIPS_KEY, 'seen');
		};
		// what the coloured dots on the days mean
		const legend = el.createDiv('ambraia-calv-legend');
		const item = (cls: string, text: string) => {
			const i = legend.createDiv('ambraia-calv-legend-item');
			i.createSpan(`ambraia-calv-dot ${cls}`);
			i.createSpan({ text });
		};
		item('is-busy', tx('Un punto per ogni attività o pagina (fino a 3)'));
		item('is-full', tx('Tre punti rossi: più di 3'));
		const ul = el.createEl('ul');
		for (const t of [
			tx('Clic su un giorno per l’agenda, doppio clic per la nota del giorno.'),
			tx('Trascina attività e pagine su un altro giorno per spostarle.'),
			tx('Tasto destro per altre azioni · frecce per muoverti · T per oggi.'),
		])
			ul.createEl('li', { text: t });
	}

	async render() {
		const seq = ++this.renderSeq;
		const s = this.plugin.settings;
		const weekStart = resolveWeekStart(s);
		const weeks = monthGrid(this.cursor.clone().startOf('month'), weekStart);
		const from = weeks[0][0];
		const to = weeks[weeks.length - 1][6];
		const today = moment().startOf('day');
		const [days, past] = await Promise.all([
			this.index.build(from, to),
			s.calendarShowTasks ? this.index.build(today.clone().subtract(OVERDUE_DAYS, 'day'), today.clone().subtract(1, 'day'), { tasks: true }) : Promise.resolve(new Map<string, DayInfo>()),
		]);
		if (seq !== this.renderSeq) return; // a newer render started meanwhile
		this.days = days;
		this.overdue = Array.from(past.values())
			.flatMap((d) => d.tasks)
			.filter((t) => !t.done)
			.sort((a, b) => a.date.localeCompare(b.date));

		this.renderTitle();
		const g = this.gridEl;
		g.empty();
		g.toggleClass('has-weeks', s.weeklyNotes);
		this.headEl?.toggleClass('has-weeks', s.weeklyNotes);
		this.renderMonth(weeks, weekStart);
		this.renderAgenda();
	}

	/** Selected date pill ("22 Dicembre 2026") or month/year when browsing another month. */
	private renderTitle() {
		const t = this.titleBox;
		t.empty();
		const b = t.createEl('button', { cls: 'ambraia-calv-month', attr: { 'aria-label': tx('Scegli mese e anno') } });
		const selM = moment(this.selected, 'YYYY-MM-DD');
		if (selM.isValid() && selM.isSame(this.cursor, 'month')) {
			b.createSpan({ cls: 'ambraia-calv-day-num', text: selM.format('D') });
			b.createSpan({ cls: 'ambraia-calv-month-name', text: selM.format('MMMM') });
			b.createSpan({ cls: 'ambraia-calv-year', text: selM.format('YYYY') });
		} else {
			b.createSpan({ cls: 'ambraia-calv-month-name', text: this.cursor.format('MMMM') });
			b.createSpan({ cls: 'ambraia-calv-year', text: this.cursor.format('YYYY') });
		}
		b.onclick = () => this.pickMonth(b);
	}

	private renderMonth(weeks: Moment[][], weekStart: number) {
		const s = this.plugin.settings;
		const g = this.gridEl;
		// weekly notes need the week numbers: they are where the note opens
		const showWeeks = s.weeklyNotes;
		if (showWeeks) g.createDiv({ cls: 'ambraia-calv-dow ambraia-calv-wk-head', text: '#' });
		for (let i = 0; i < 7; i++) g.createDiv({ cls: 'ambraia-calv-dow', text: moment().day((weekStart + i) % 7).format('dd') });
		for (const week of weeks) {
			if (showWeeks) this.weekNumber(g, week, weekStart);
			for (const d of week) this.dayCell(g, d, !d.isSame(this.cursor, 'month'));
		}
	}

	private weekNumber(g: HTMLElement, week: Moment[], weekStart: number) {
		const s = this.plugin.settings;
		const ref = week[weekStart === 1 ? 0 : 1];
		const wk = g.createDiv({ cls: 'ambraia-calv-wk', text: String(ref.week()) });
		if (!s.weeklyNotes) return;
		const wf = findPeriodic(this.app, weeklyConfig(s), ref);
		if (wf) wk.addClass('has-note');
		wk.addClass('is-clickable');
		wk.setAttr('aria-label', wf ? tx('Apri la nota della settimana') : tx('Crea la nota della settimana'));
		wk.onclick = (e) => this.plugin.openPeriodic('week', ref, Keymap.isModEvent(e) ? 'tab' : false);
	}

	private dayCell(g: HTMLElement, d: Moment, other: boolean) {
		const key = isoDay(d);
		const today = isoDay(new Date());
		const info = this.days.get(key);
		const active = this.app.workspace.getActiveFile()?.path;
		const cell = g.createDiv({ cls: 'ambraia-calv-day', attr: { 'data-date': key, role: 'gridcell' } });
		cell.toggleClass('is-other', other);
		cell.toggleClass('is-today', key === today);
		cell.toggleClass('is-past', key < today);
		cell.toggleClass('is-selected', key === this.selected);
		cell.toggleClass('is-weekend', d.day() === 0 || d.day() === 6);
		cell.toggleClass('is-active', !!info?.daily && info.daily.path === active);
		cell.toggleClass('has-daily', !!info?.daily);
		const num = cell.createDiv('ambraia-calv-num');
		num.setText(d.format('D'));
		const open = info?.tasks.filter((x) => !x.done) ?? [];
		const calItems = this.plugin.calendarStore?.getItemsForDate(key) ?? { events: [], reminders: [] };
		const activeReminders = calItems.reminders.filter((r) => !r.completed);

		// dots (narrow) and chips (wide sidebar): CSS shows one or the other
		// one dot per open task or dated page or event, up to three; more than three: three red dots
		const dots = cell.createDiv('ambraia-calv-dots');
		const count = open.length + (info?.pages.length ?? 0) + calItems.events.length + activeReminders.length;
		for (let i = 0; i < Math.min(count, 3); i++) dots.createSpan(`ambraia-calv-dot ${count > 3 ? 'is-full' : 'is-busy'}`);
		const chips = cell.createDiv('ambraia-calv-chips');
		const items: [string, string, () => void, Drag | null][] = [
			...calItems.events.map((it) => [
				'calendar',
				it.allDay ? it.title : `${it.startTime || ''} ${it.title}`.trim(),
				() => new CalendarItemModal(this.plugin, key, it, () => this.schedule(10)).open(),
				null,
			] as [string, string, () => void, Drag | null]),
			...activeReminders.map((it) => [
				'clock',
				it.allDay ? it.title : `${it.startTime || ''} ${it.title}`.trim(),
				() => new CalendarItemModal(this.plugin, key, it, () => this.schedule(10)).open(),
				null,
			] as [string, string, () => void, Drag | null]),
			...(info?.pages ?? []).map((f) => [getIconFor(this.plugin, f) || 'lucide-file-text', displayName(this.plugin, f), () => void this.plugin.openFile(f), { kind: 'page', file: f, from: key }] as [string, string, () => void, Drag]),
			...open.map((t) => ['lucide-circle', t.text || tx('(senza testo)'), () => void this.plugin.openFile(t.file, false, t.line), { kind: 'task', task: t }] as [string, string, () => void, Drag]),
		];
		const max = 2;
		for (const [icon, text, go, drag] of items.slice(0, max)) {
			const chip = chips.createDiv({ cls: 'ambraia-calv-chip', attr: { draggable: drag ? 'true' : 'false', 'aria-label': text } });
			if (drag?.kind === 'task') chip.addClass('is-task');
			renderIcon(this.app, chip.createSpan('ambraia-calv-chip-icon'), icon);
			chip.createSpan({ cls: 'ambraia-calv-chip-text', text });
			chip.onclick = (e) => {
				e.stopPropagation();
				go();
			};
			if (drag) this.draggable(chip, drag);
		}
		if (items.length > max) chips.createDiv({ cls: 'ambraia-calv-more', text: tx('+{0} altri', items.length - max) });
		const parts: string[] = [];
		if (calItems.events.length) parts.push(tx('{0} eventi', calItems.events.length));
		if (calItems.reminders.length) parts.push(tx('{0} promemoria', calItems.reminders.length));
		if (info?.daily) parts.push(tx('nota del giorno'));
		if (info?.pages.length) parts.push(tx('{0} pagine', info.pages.length));
		if (open.length) parts.push(tx('{0} attività', open.length));
		cell.setAttr('aria-label', d.format(tx('dddd D MMMM')) + (parts.length ? ' · ' + parts.join(', ') : ''));
		cell.onclick = (e) => this.onDayClick(key, e);
		cell.ondblclick = () => new CalendarItemModal(this.plugin, key, undefined, () => this.schedule(10)).open();
		cell.oncontextmenu = (e) => this.dayMenu(key, e);
		this.dropTarget(cell, key);
	}

	// ------------------------------------------------------------ drag & drop (reschedule)

	private draggable(el: HTMLElement, d: Drag) {
		el.addEventListener('dragstart', (e) => {
			this.drag = d;
			e.dataTransfer?.setData('text/plain', d.kind === 'task' ? d.task.text : d.file.basename);
			if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
			this.contentEl.addClass('is-dragging');
		});
		el.addEventListener('dragend', () => {
			this.drag = null;
			this.contentEl.removeClass('is-dragging');
			this.gridEl.querySelectorAll('.is-drop').forEach((x) => x.removeClass('is-drop'));
		});
	}

	private dropTarget(cell: HTMLElement, key: string) {
		cell.addEventListener('dragover', (e) => {
			if (!this.drag) return;
			e.preventDefault();
			cell.addClass('is-drop');
		});
		cell.addEventListener('dragleave', () => cell.removeClass('is-drop'));
		cell.addEventListener('drop', (e) => {
			cell.removeClass('is-drop');
			const d = this.drag;
			if (!d) return;
			e.preventDefault();
			this.drag = null;
			void this.moveTo(d, key);
		});
	}

	async moveTo(d: Drag, key: string) {
		if (d.kind === 'task') {
			if (d.task.date === key) return;
			let ok = false;
			await this.app.vault.process(d.task.file, (data) => {
				const nl = data.includes('\r\n') ? '\r\n' : '\n';
				const lines = data.split(/\r?\n/);
				const cur = lines[d.task.line];
				const parsed = cur !== undefined ? parseTasks(cur)[0] : undefined;
				const match = cur !== undefined && (parsed ? parsed.text === d.task.text : cur.includes(d.task.text.slice(0, 20)));
				const next = match ? rescheduleTaskLine(cur, key) : null;
				if (next === null) return data;
				ok = true;
				lines[d.task.line] = next;
				return lines.join(nl);
			});
			this.index.invalidate(d.task.file.path);
			if (!ok) {
				new Notice(tx('L’attività è cambiata nel frattempo: aprila per modificarla.'));
				return;
			}
		} else {
			if (d.from === key) return;
			let updated = false;
			const fields = this.index.dateFields().map((f) => f.toLowerCase());
			await this.app.fileManager.processFrontMatter(d.file, (fm: Record<string, unknown>) => {
				for (const k of Object.keys(fm)) {
					if (!fields.includes(k.toLowerCase())) continue;
					const val = fm[k];
					if (typeof val === 'string' && toDay(val) === d.from) {
						fm[k] = val.startsWith(d.from) ? key + val.slice(10) : key;
						updated = true;
					} else if (Array.isArray(val) && typeof val[0] === 'string' && toDay(val[0]) === d.from) {
						val[0] = val[0].startsWith(d.from) ? key + val[0].slice(10) : key;
						updated = true;
					}
				}
			});
			if (!updated) return;
		}
		new Notice(tx('Spostato a {0}', moment(key, 'YYYY-MM-DD').format(tx('dddd D MMMM'))));
		this.selected = key;
		this.schedule(50);
	}

	// ------------------------------------------------------------ keyboard

	private onKey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
		const m = moment(this.selected, 'YYYY-MM-DD');
		const step: Record<string, [number, 'day' | 'week' | 'month']> = {
			ArrowLeft: [-1, 'day'],
			ArrowRight: [1, 'day'],
			ArrowUp: [-1, 'week'],
			ArrowDown: [1, 'week'],
			PageUp: [-1, 'month'],
			PageDown: [1, 'month'],
		};
		const s = step[e.key];
		if (s) {
			e.preventDefault();
			this.select(isoDay(m.add(s[0], s[1])));
			this.gridEl.focus();
			return;
		}
		if (e.key === 'Enter') {
			e.preventDefault();
			void this.plugin.openPeriodic('day', m, Keymap.isModEvent(e) ? 'tab' : false, true);
		} else if (e.key === 't' || e.key === 'T') {
			e.preventDefault();
			this.goToday();
		}
	}

	private onDayClick(key: string, e: MouseEvent) {
		const info = this.days.get(key);
		this.select(key);
		const mod = Keymap.isModEvent(e);
		if (info?.daily) void this.plugin.openFile(info.daily, mod ? 'tab' : false);
	}

	private dayMenu(key: string, e: MouseEvent) {
		const m = moment(key, 'YYYY-MM-DD');
		const info = this.days.get(key);
		const menu = new Menu();
		menu.addItem((i) =>
			i
				.setTitle(tx('Nuovo impegno / promemoria'))
				.setIcon('calendar-plus')
				.onClick(() => new CalendarItemModal(this.plugin, key, undefined, () => this.schedule(10)).open()),
		);
		menu.addItem((i) =>
			i
				.setTitle(info?.daily ? tx('Apri la nota del giorno') : tx('Crea la nota del giorno'))
				.setIcon('calendar')
				.onClick(() => this.plugin.openPeriodic('day', m, false, true)),
		);
		if (info?.daily) menu.addItem((i) => i.setTitle(tx('Apri in una nuova scheda')).setIcon('file-plus-2').onClick(() => this.plugin.openFile(info.daily!, 'tab')));
		menu.addItem((i) => i.setTitle(tx('Nuova pagina in questa data')).setIcon('file-plus').onClick(() => this.newDatedPage(key)));
		if (this.plugin.settings.aiEnabled && this.plugin.ai.ready)
			menu.addItem((i) => i.setTitle(tx('Chiedi all’AI di questo giorno')).setIcon('sparkles').onClick(() => this.plugin.askAiAboutDay(key)));
		if (info?.daily) {
			menu.addSeparator();
			menu.addItem((i) =>
				i
					.setTitle(tx('Elimina la nota del giorno'))
					.setIcon('trash')
					.onClick(() => this.app.fileManager.trashFile(info.daily!)),
			);
		}
		menu.showAtMouseEvent(e);
	}

	/** Month / year picker: a grid of months; the year in its header opens a grid of years. */
	private pickMonth(anchor: HTMLElement) {
		if (this.closePop) {
			this.closePop();
			return;
		}
		const pop = (this.titleBox ?? this.contentEl).createDiv('ambraia-calv-pop');
		let year = this.cursor.year();
		let years = false;
		const close = () => {
			pop.remove();
			activeDocument.removeEventListener('mousedown', outside, true);
			activeDocument.removeEventListener('pointerdown', outside, true);
			activeDocument.removeEventListener('keydown', esc, true);
			if (this.closePop === close) this.closePop = null;
		};
		this.closePop = close;
		const outside = (e: MouseEvent | PointerEvent) => {
			if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			e.stopPropagation();
			if (years) {
				years = false;
				draw();
			} else close();
		};
		const draw = () => {
			pop.empty();
			pop.toggleClass('is-years', years);
			const first = years ? year - (((year % 12) + 12) % 12) : year; // 12 years per page
			const h = pop.createDiv('ambraia-calv-pop-head');
			const arrow = (icon: string, label: string, step: number) => {
				const b = h.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
				setIcon(b, icon);
				b.onclick = () => {
					year += years ? step * 12 : step;
					draw();
				};
			};
			arrow('chevron-left', years ? tx('Anni precedenti') : tx('Anno precedente'), -1);
			const label = h.createEl('button', {
				cls: 'ambraia-calv-pop-year',
				text: years ? `${first} – ${first + 11}` : String(year),
				attr: { 'aria-label': years ? tx('Torna ai mesi') : tx('Scegli l’anno') },
			});
			label.onclick = () => {
				years = !years;
				draw();
			};
			arrow('chevron-right', years ? tx('Anni successivi') : tx('Anno successivo'), 1);
			const grid = pop.createDiv('ambraia-calv-pop-grid');
			// compact footer: back to today, and the short guide
			const foot = pop.createDiv('ambraia-calv-pop-foot');
			foot.createDiv({ cls: 'ambraia-calv-pop-foot-spacer', attr: { 'aria-hidden': 'true' } });
			const today = foot.createEl('button', { cls: 'ambraia-calv-pop-today', text: tx('Oggi'), attr: { 'aria-label': tx('Vai a oggi (T)') } });
			today.onclick = () => {
				close();
				this.goToday();
			};
			const help = foot.createEl('button', { cls: 'clickable-icon ambraia-calv-pop-help', attr: { 'aria-label': tx('Come si usa il calendario') } });
			setIcon(help, 'help-circle');
			help.onclick = () => {
				close();
				this.toggleTips(true);
			};
			if (years) {
				for (let y = first; y < first + 12; y++) {
					const b = grid.createEl('button', { text: String(y) });
					if (y === this.cursor.year()) b.addClass('is-active');
					if (y === moment().year()) b.addClass('is-now');
					b.onclick = () => {
						year = y;
						years = false;
						draw();
					};
				}
				return;
			}
			for (let i = 0; i < 12; i++) {
				const m = moment().year(year).month(i).startOf('month');
				const b = grid.createEl('button', { text: m.format('MMM') });
				if (year === this.cursor.year() && i === this.cursor.month()) b.addClass('is-active');
				if (m.isSame(moment(), 'month')) b.addClass('is-now');
				b.onclick = () => {
					this.cursor = m.clone();
					close();
					void this.render();
				};
			}
		};
		draw();
		activeDocument.addEventListener('mousedown', outside, true);
		activeDocument.addEventListener('pointerdown', outside, true);
		activeDocument.addEventListener('keydown', esc, true);
	}

	private markActive() {
		const active = this.app.workspace.getActiveFile()?.path;
		this.gridEl?.querySelectorAll('.ambraia-calv-day').forEach((el) => {
			const info = this.days.get((el as HTMLElement).dataset.date ?? '');
			el.toggleClass('is-active', !!info?.daily && info.daily.path === active);
		});
	}

	async newDatedPage(key: string) {
		const name = await prompt(this.app, tx('Nuova pagina'), '', tx('Titolo della pagina'), tx('Crea'));
		if (!name) return;
		const folder = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '').path;
		const field = this.index.dateFields()[0] || 'data';
		const f = await this.app.vault.create(availablePath(this.app, folder === '/' ? '' : folder, sanitizeFileName(name), 'md'), `---\n${field}: ${key}\n---\n`);
		await this.plugin.openFile(f, false);
	}

	/**
	 * Adds a commitment/reminder due on the day. Saved directly into calendar.json (hidden and synced),
	 * without creating a .md file.
	 */
	async addTask(key: string, text: string) {
		if (!text.trim() || !this.plugin.calendarStore) return;
		await this.plugin.calendarStore.addItem({
			title: text.trim(),
			kind: 'reminder',
			date: key,
			endDate: key,
			allDay: true,
			recurrence: 'none',
			completed: false,
			notes: [],
		});
		this.schedule(30);
	}

	/** "Calendar/2026-11-05.md": legacy helper retained for backward compatibility. */
	private async taskNote(key: string): Promise<TFile> {
		const folder = calendarFolder();
		const path = normalizePath(`${folder}/${key}.md`);
		const found = this.app.vault.getAbstractFileByPath(path);
		if (found instanceof TFile) return found;
		if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder).catch(() => undefined);
		return this.app.vault.create(path, '');
	}

	private taskRow(parent: HTMLElement, t: DatedTask, showDate = false) {
		const row = parent.createDiv({ cls: 'ambraia-calv-row ambraia-calv-task', attr: { draggable: 'true' } });
		row.toggleClass('is-done', t.done);
		const cb = row.createEl('input', { type: 'checkbox', cls: 'task-list-item-checkbox' });
		cb.checked = t.done;
		cb.onclick = async (e) => {
			e.stopPropagation();
			await this.toggleTask(t.file, t.line, t.text);
		};
		row.createDiv({ cls: 'ambraia-calv-row-label', text: t.text || tx('(senza testo)') });
		row.createDiv({ cls: 'ambraia-calv-row-src', text: showDate ? moment(t.date, 'YYYY-MM-DD').format('D MMM') : t.file.basename });
		row.onclick = () => this.plugin.openFile(t.file, false, t.line);
		row.oncontextmenu = (e) => {
			const menu = new Menu();
			const move = (label: string, d: Moment) => menu.addItem((i) => i.setTitle(label).setIcon('calendar-arrow-up').onClick(() => this.moveTo({ kind: 'task', task: t }, isoDay(d))));
			move(tx('Sposta a oggi'), moment());
			move(tx('Sposta a domani'), moment().add(1, 'day'));
			move(tx('Sposta alla prossima settimana'), moment().add(1, 'week').startOf('isoWeek'));
			menu.showAtMouseEvent(e);
		};
		this.draggable(row, { kind: 'task', task: t });
	}

	renderAgenda() {
		const a = this.agendaEl;
		a.empty();
		const key = this.selected;
		const m = moment(key, 'YYYY-MM-DD');
		const info = this.days.get(key) ?? { daily: null, pages: [], tasks: [] };
		const today = isoDay(new Date());
		const s = this.plugin.settings;
		const calData = this.plugin.calendarStore?.getItemsForDate(key) ?? { events: [], reminders: [] };

		const start = m.clone().startOf('day').valueOf();
		const end = m.clone().endOf('day').valueOf();
		const touched = this.app.vault
			.getMarkdownFiles()
			.filter((f) => (f.stat.mtime >= start && f.stat.mtime <= end) || (f.stat.ctime >= start && f.stat.ctime <= end))
			.filter((f) => f !== info.daily)
			.sort((x, y) => y.stat.mtime - x.stat.mtime);

		const isCompactEmpty =
			!calData.events.length &&
			!calData.reminders.length &&
			!info.tasks.length &&
			!info.pages.length &&
			!(key === today && this.overdue.length) &&
			!info.daily &&
			!touched.length;

		a.toggleClass('is-empty', isCompactEmpty);
		if (isCompactEmpty) {
			const row = a.createDiv({ cls: 'ambraia-calv-empty-row' });
			const left = row.createDiv({ cls: 'ambraia-calv-empty-row-left' });
			setIcon(left.createSpan('ambraia-calv-empty-icon'), 'calendar');
			left.createSpan({ cls: 'ambraia-calv-empty-text', text: tx('Nessun Impegno') });
			const addBtn = row.createEl('button', {
				cls: 'clickable-icon ambraia-calv-add-btn',
				attr: { 'aria-label': tx('Nuovo impegno') },
			});
			setIcon(addBtn, 'plus');
			const openNew = () => new CalendarItemModal(this.plugin, key, undefined, () => this.schedule(10)).open();
			addBtn.onclick = (e) => {
				e.stopPropagation();
				openNew();
			};
			row.onclick = openNew;
			return;
		}

		const head = a.createDiv('ambraia-calv-agenda-head');
		head.createDiv({ cls: 'ambraia-calv-agenda-title', text: m.format(tx('dddd D MMMM')) });
		const rel = m.clone().startOf('day').diff(moment().startOf('day'), 'days');
		const relText = rel === 0 ? tx('Oggi') : rel === 1 ? tx('Domani') : rel === -1 ? tx('Ieri') : m.from(moment().startOf('day'));
		const headRight = head.createDiv('ambraia-calv-agenda-head-right');
		if (relText) headRight.createDiv({ cls: `ambraia-calv-agenda-rel${rel === 0 ? ' is-today' : ''}`, text: relText });
		const addBtn = headRight.createEl('button', {
			cls: 'clickable-icon ambraia-calv-add-btn',
			attr: { 'aria-label': tx('Nuovo impegno') },
		});
		setIcon(addBtn, 'plus');
		addBtn.onclick = () => new CalendarItemModal(this.plugin, key, undefined, () => this.schedule(10)).open();

		// secondary actions of the day
		if (info.daily || (s.aiEnabled && this.plugin.ai.ready)) {
			const actions = a.createDiv('ambraia-calv-actions');
			if (info.daily) {
				const b = actions.createEl('button', { cls: 'ambraia-calv-action ambraia-calv-daily', attr: { 'aria-label': tx('Apri la nota del giorno') } });
				setIcon(b.createSpan('ambraia-calv-action-icon'), 'calendar-check');
				b.createSpan({ cls: 'ambraia-calv-action-text', text: tx('Apri la nota del giorno') });
				b.onclick = (e) => void this.plugin.openPeriodic('day', m, Keymap.isModEvent(e) ? 'tab' : false, true);
			}
			if (s.aiEnabled && this.plugin.ai.ready) {
				const b = actions.createEl('button', { cls: 'ambraia-calv-action', attr: { 'aria-label': tx('Chiedi all’AI') } });
				setIcon(b.createSpan('ambraia-calv-action-icon'), 'sparkles');
				b.createSpan({ cls: 'ambraia-calv-action-text', text: tx('Chiedi all’AI') });
				b.onclick = () => void this.plugin.askAiAboutDay(key);
			}
		}

		const section = (icon: string, title: string, count: number) => {
			const sec = a.createDiv('ambraia-calv-section');
			const h = sec.createDiv('ambraia-calv-sec');
			setIcon(h.createSpan('ambraia-calv-sec-icon'), icon);
			h.createSpan({ text: title });
			if (count) h.createSpan({ cls: 'ambraia-calv-count', text: String(count) });
			return sec;
		};

		if (key === today && this.overdue.length) {
			const det = a.createEl('details', { cls: 'ambraia-calv-overdue', attr: { open: '' } });
			det.createEl('summary', { text: tx('In ritardo ({0})', this.overdue.length) });
			for (const t of this.overdue.slice(0, 30)) this.taskRow(det, t, true);
		}

		// 1. Calendar Events (Eventi da calendario)
		if (calData.events.length) {
			const evSec = section('calendar', tx('Eventi'), calData.events.length);
			for (const ev of calData.events) {
				const row = evSec.createDiv({ cls: 'ambraia-calv-row ambraia-calv-event' });
				const ic = row.createDiv('ambraia-calv-row-icon');
				setIcon(ic, 'calendar');
				row.createDiv({ cls: 'ambraia-calv-row-label', text: ev.title });
				const timeText = ev.allDay ? tx('Tutto il giorno') : `${ev.startTime || ''}${ev.endTime ? ' - ' + ev.endTime : ''}`.trim();
				if (timeText) row.createDiv({ cls: 'ambraia-calv-row-src ambraia-calv-time', text: timeText });
				if (ev.recurrence && ev.recurrence !== 'none') {
					const rep = row.createDiv({ cls: 'ambraia-calv-repeat', attr: { 'aria-label': tx('Ripetizione') } });
					setIcon(rep, 'repeat');
				}
				if (ev.notes?.length) {
					const notesWrap = row.createDiv('ambraia-calv-row-notes');
					for (const p of ev.notes) {
						const f = this.app.vault.getAbstractFileByPath(p);
						const pill = notesWrap.createSpan({ cls: 'ambraia-calv-note-pill', attr: { 'aria-label': p } });
						const pIc = pill.createSpan('ambraia-calv-note-pill-icon');
						if (f instanceof TFile) {
							const icon = getIconFor(this.plugin, f);
							if (icon) renderIcon(this.app, pIc, icon, f.path);
							else setIcon(pIc, 'file-text');
							pill.createSpan({ text: f.basename });
							pill.onclick = (e) => {
								e.stopPropagation();
								void this.plugin.openFile(f, Keymap.isModEvent(e) ? 'tab' : false);
							};
						} else {
							setIcon(pIc, 'file-text');
							pill.createSpan({ text: p.split('/').pop()?.replace(/\.md$/, '') || p });
						}
					}
				}
				row.onclick = () => new CalendarItemModal(this.plugin, key, ev, () => this.schedule(10)).open();
			}
		}

		// 2. Reminders & Tasks (Promemoria e attività con scadenza)
		const totalReminders = calData.reminders.length + info.tasks.length;
		const openReminders = calData.reminders.filter((r) => !r.completed).length + info.tasks.filter((t) => !t.done).length;
		const empty = !calData.events.length && !totalReminders && !info.pages.length;
		if (empty) {
			const emptyBox = a.createDiv({ cls: 'ambraia-calv-empty-card' });
			const emptyIcon = emptyBox.createDiv('ambraia-calv-empty-icon');
			setIcon(emptyIcon, 'calendar-days');
			emptyBox.createDiv({ cls: 'ambraia-calv-empty-text', text: tx('Nessun impegno in programma') });
			const emptyBtn = emptyBox.createEl('button', { cls: 'ambraia-calv-empty-btn', text: tx('+ Nuovo impegno') });
			emptyBtn.onclick = () => new CalendarItemModal(this.plugin, key, undefined, () => this.schedule(10)).open();
		}

		if (totalReminders) {
			const sec = section('check-square', tx('Promemoria e attività'), openReminders);
			for (const r of calData.reminders) {
				const row = sec.createDiv({ cls: 'ambraia-calv-row ambraia-calv-task' });
				row.toggleClass('is-done', !!r.completed);
				const cb = row.createEl('input', { type: 'checkbox', cls: 'task-list-item-checkbox' });
				cb.checked = !!r.completed;
				cb.onclick = async (e) => {
					e.stopPropagation();
					await this.plugin.calendarStore.toggleCompleted(r.id, key);
					this.schedule(10);
				};
				row.createDiv({ cls: 'ambraia-calv-row-label', text: r.title || tx('(senza testo)') });
				if (!r.allDay && r.startTime) {
					row.createDiv({ cls: 'ambraia-calv-row-src ambraia-calv-time', text: r.startTime });
				}
				if (r.recurrence && r.recurrence !== 'none') {
					const rep = row.createDiv({ cls: 'ambraia-calv-repeat', attr: { 'aria-label': tx('Ripetizione') } });
					setIcon(rep, 'repeat');
				}
				if (r.notes?.length) {
					const notesWrap = row.createDiv('ambraia-calv-row-notes');
					for (const p of r.notes) {
						const f = this.app.vault.getAbstractFileByPath(p);
						const pill = notesWrap.createSpan({ cls: 'ambraia-calv-note-pill', attr: { 'aria-label': p } });
						const pIc = pill.createSpan('ambraia-calv-note-pill-icon');
						if (f instanceof TFile) {
							const icon = getIconFor(this.plugin, f);
							if (icon) renderIcon(this.app, pIc, icon, f.path);
							else setIcon(pIc, 'file-text');
							pill.createSpan({ text: f.basename });
							pill.onclick = (e) => {
								e.stopPropagation();
								void this.plugin.openFile(f, Keymap.isModEvent(e) ? 'tab' : false);
							};
						} else {
							setIcon(pIc, 'file-text');
							pill.createSpan({ text: p.split('/').pop()?.replace(/\.md$/, '') || p });
						}
					}
				}
				row.onclick = () => new CalendarItemModal(this.plugin, key, r, () => this.schedule(10)).open();
			}
			for (const t of info.tasks.sort((x, y) => Number(x.done) - Number(y.done))) this.taskRow(sec, t);
		}
		const pages = info.pages.length ? section('file-text', tx('Pagine'), info.pages.length) : null;
		for (const f of info.pages) {
			if (!pages) break;
			const row = pages.createDiv({ cls: 'ambraia-calv-row', attr: { draggable: 'true', 'aria-label': tx('Clic per aprire · trascina su un altro giorno per spostare') } });
			const ic = row.createDiv('ambraia-calv-row-icon');
			const icon = getIconFor(this.plugin, f);
			if (icon) renderIcon(this.app, ic, icon, f.path);
			else setIcon(ic, 'file-text');
			row.createDiv({ cls: 'ambraia-calv-row-label', text: displayName(this.plugin, f) });
			row.onclick = (e) => this.plugin.openFile(f, Keymap.isModEvent(e) ? 'tab' : false);
			this.draggable(row, { kind: 'page', file: f, from: key });
		}

		// edited that day (collapsed by default)
		if (touched.length) {
			const det = a.createEl('details', { cls: 'ambraia-calv-touched' });
			det.createEl('summary', { text: tx('Create o modificate quel giorno ({0})', touched.length) });
			for (const f of touched.slice(0, 50)) {
				const row = det.createDiv('ambraia-calv-row');
				setIcon(row.createDiv('ambraia-calv-row-icon'), f.stat.ctime >= start && f.stat.ctime <= end ? 'file-plus' : 'file-pen');
				row.createDiv({ cls: 'ambraia-calv-row-label', text: displayName(this.plugin, f) });
				row.onclick = (e) => this.plugin.openFile(f, Keymap.isModEvent(e) ? 'tab' : false);
			}
		}
	}

	private async toggleTask(file: TFile, line: number, text: string) {
		let ok = false;
		await this.app.vault.process(file, (data) => {
			const nl = data.includes('\r\n') ? '\r\n' : '\n';
			const lines = data.split(/\r?\n/);
			const cur = lines[line];
			const parsed = cur !== undefined ? parseTasks(cur)[0] : undefined;
			const match = cur !== undefined && (parsed ? parsed.text === text : cur.includes(text.slice(0, 20)));
			if (!match) return data;
			const next = toggleTaskLine(cur);
			if (next === null) return data;
			ok = true;
			lines[line] = next;
			return lines.join(nl);
		});
		if (!ok) new Notice(tx('L’attività è cambiata nel frattempo: aprila per modificarla.'));
		this.index.invalidate(file.path);
		this.schedule(50);
	}
}

export { createPeriodic, dailyConfig };
