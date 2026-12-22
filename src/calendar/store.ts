import type { App } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { findPluginDir } from '../storage';

export type CalendarItemKind = 'event' | 'reminder';
export type RecurrenceType = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface CalendarItem {
	id: string;
	title: string;
	kind: CalendarItemKind; // 'event' (evento da calendario) | 'reminder' (evento a scadenza da promemoria)
	date: string; // YYYY-MM-DD
	endDate?: string; // YYYY-MM-DD
	allDay: boolean;
	startTime?: string; // HH:mm
	endTime?: string; // HH:mm
	recurrence?: RecurrenceType; // 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly'
	until?: string; // YYYY-MM-DD optional recurrence stop date (#148)
	completed?: boolean;
	completedDate?: string;
	notes?: string[]; // linked vault file paths
	description?: string;
	createdAt: number;
	updatedAt: number;
}

export interface CalendarStoreData {
	version: number;
	items: CalendarItem[];
}

const FILE_NAME = 'calendar.json';

/**
 * Manages calendar events and reminders in a single json file (calendar.json),
 * hidden from the Obsidian note list and synced across devices.
 */
export class CalendarStore {
	private items: CalendarItem[] = [];
	private listeners: Set<() => void> = new Set();
	private loaded = false;
	private saving = false;
	private dirty = false;

	constructor(
		private app: App,
		private plugin: AmbraiaPlugin,
	) {}

	async getFilePath(): Promise<string> {
		const dir = await findPluginDir(this.app, 'ambraia', this.plugin.manifest.dir);
		return `${dir}/${FILE_NAME}`;
	}

	async load(): Promise<void> {
		try {
			const path = await this.getFilePath();
			if (await this.app.vault.adapter.exists(path)) {
				const raw = await this.app.vault.adapter.read(path);
				const data = JSON.parse(raw) as Partial<CalendarStoreData>;
				if (Array.isArray(data?.items)) {
					this.items = data.items.filter(
						(x): x is CalendarItem =>
							!!x &&
							typeof x === 'object' &&
							typeof x.id === 'string' &&
							typeof x.title === 'string' &&
							typeof x.date === 'string' &&
							(x.kind === 'event' || x.kind === 'reminder'),
					);
				}
			}
		} catch (e) {
			console.error('Failed to load calendar.json (preserving in-memory items):', e);
		}
		this.loaded = true;
		this.notify();
	}

	private savePromise: Promise<void> | null = null;
	async save(): Promise<void> {
		this.dirty = true;
		if (this.savePromise) return this.savePromise;
		this.saving = true;
		this.savePromise = (async () => {
			try {
				while (this.dirty) {
					this.dirty = false;
					const path = await this.getFilePath();
					const data: CalendarStoreData = {
						version: 1,
						items: this.items,
					};
					const payload = JSON.stringify(data, null, 2);
					const adapter = this.app.vault.adapter as typeof this.app.vault.adapter & { rename?(a: string, b: string): Promise<void> };
					if (typeof adapter.rename === 'function') {
						const tmp = `${path}.tmp`;
						await adapter.write(tmp, payload);
						await adapter.rename(tmp, path);
					} else {
						await adapter.write(path, payload);
					}
				}
			} catch (e) {
				console.error('Failed to save calendar.json:', e);
			} finally {
				this.saving = false;
				this.savePromise = null;
				this.notify();
			}
		})();
		return this.savePromise;
	}

	subscribe(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	private notify() {
		for (const fn of this.listeners) {
			try {
				fn();
			} catch (e) {
				console.error(e);
			}
		}
	}

	getItems(): CalendarItem[] {
		return [...this.items];
	}

	getItem(id: string): CalendarItem | undefined {
		return this.items.find((x) => x.id === id);
	}

	async addItem(entry: Omit<CalendarItem, 'id' | 'createdAt' | 'updatedAt'>): Promise<CalendarItem> {
		if (!this.loaded) await this.load();
		const now = Date.now();
		const id = `cal_${now}_${Math.random().toString(36).slice(2, 8)}`;
		const item: CalendarItem = {
			...entry,
			id,
			createdAt: now,
			updatedAt: now,
		};
		this.items.push(item);
		await this.save();
		return item;
	}

	async updateItem(id: string, patch: Partial<Omit<CalendarItem, 'id' | 'createdAt'>>): Promise<CalendarItem | null> {
		if (!this.loaded) await this.load();
		const idx = this.items.findIndex((x) => x.id === id);
		if (idx === -1) return null;
		const cur = this.items[idx];
		const updated: CalendarItem = {
			...cur,
			...patch,
			updatedAt: Date.now(),
		};
		this.items[idx] = updated;
		await this.save();
		return updated;
	}

	async deleteItem(id: string): Promise<boolean> {
		if (!this.loaded) await this.load();
		const idx = this.items.findIndex((x) => x.id === id);
		if (idx === -1) return false;
		this.items.splice(idx, 1);
		await this.save();
		return true;
	}

	async toggleCompleted(id: string, dateKey?: string): Promise<CalendarItem | null> {
		const item = this.getItem(id);
		if (!item) return null;
		const completed = !item.completed;
		return this.updateItem(id, {
			completed,
			completedDate: completed ? dateKey || item.date : undefined,
		});
	}

	/**
	 * Returns all items matching a given day key (YYYY-MM-DD),
	 * handling date spans and recurring rules.
	 */
	getItemsForDate(dateKey: string): { events: CalendarItem[]; reminders: CalendarItem[] } {
		const events: CalendarItem[] = [];
		const reminders: CalendarItem[] = [];

		for (const it of this.items) {
			if (this.matchesDate(it, dateKey)) {
				if (it.kind === 'event') events.push(it);
				else reminders.push(it);
			}
		}

		// Sort events by start time (allDay first)
		events.sort((a, b) => {
			if (a.allDay && !b.allDay) return -1;
			if (!a.allDay && b.allDay) return 1;
			return (a.startTime || '').localeCompare(b.startTime || '');
		});

		// Sort reminders: active first, then done; then by title
		reminders.sort((a, b) => {
			const ac = Number(!!a.completed);
			const bc = Number(!!b.completed);
			if (ac !== bc) return ac - bc;
			return (a.startTime || '').localeCompare(b.startTime || '') || a.title.localeCompare(b.title);
		});

		return { events, reminders };
	}

	private matchesDate(it: CalendarItem, key: string): boolean {
		const dateRe = /^(\d{4})-(\d{2})-(\d{2})$/;
		if (!it.date || !dateRe.test(it.date) || !dateRe.test(key)) return false;
		const start = it.date;
		const end = it.endDate && dateRe.test(it.endDate) && it.endDate >= start ? it.endDate : start;

		const rec = it.recurrence || 'none';
		if (rec === 'none') {
			return key >= start && key <= end;
		}

		// If key is before start, recurrence hasn't started yet
		if (key < start) return false;

		// Separate recurrence stop date (`until`) from event span (`endDate`) (#148)
		const bound = it.until && dateRe.test(it.until) ? it.until : undefined;
		if (bound && key > bound) return false;

		const [sY, sM, sD] = start.split('-').map(Number);
		const [eY, eM, eD] = end.split('-').map(Number);
		const spanDays = Math.max(0, Math.round((Date.UTC(eY, eM - 1, eD) - Date.UTC(sY, sM - 1, sD)) / 86_400_000));
		const matchesSingleDay = (candKey: string): boolean => {
			if (candKey < start) return false;
			const [kY, kM, kD] = candKey.split('-').map(Number);
			switch (rec) {
				case 'daily':
					return true;
				case 'weekly': {
					const startDay = new Date(Date.UTC(sY, sM - 1, sD)).getUTCDay();
					const curDay = new Date(Date.UTC(kY, kM - 1, kD)).getUTCDay();
					return startDay === curDay;
				}
				case 'monthly': {
					const lastDay = new Date(Date.UTC(kY, kM, 0)).getUTCDate();
					return kD === Math.min(sD, lastDay);
				}
				case 'yearly': {
					if (sM !== kM) return false;
					const lastDay = new Date(Date.UTC(kY, kM, 0)).getUTCDate();
					return kD === Math.min(sD, lastDay);
				}
				default:
					return candKey >= start && candKey <= end;
			}
		};
		const [kY0, kM0, kD0] = key.split('-').map(Number);
		const baseUtc = Date.UTC(kY0, kM0 - 1, kD0);
		for (let offset = 0; offset <= Math.min(spanDays, 366); offset++) {
			const dt = new Date(baseUtc - offset * 86_400_000);
			const ck = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
			if (matchesSingleDay(ck)) return true;
		}
		return false;
	}
}
