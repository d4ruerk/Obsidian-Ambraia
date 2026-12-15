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
					this.items = data.items;
				}
			}
		} catch {
			this.items = [];
		}
		this.loaded = true;
		this.notify();
	}

	async save(): Promise<void> {
		this.dirty = true;
		if (this.saving) return;
		this.saving = true;
		try {
			while (this.dirty) {
				this.dirty = false;
				const path = await this.getFilePath();
				const data: CalendarStoreData = {
					version: 1,
					items: this.items,
				};
				await this.app.vault.adapter.write(path, JSON.stringify(data, null, 2));
			}
		} catch (e) {
			console.error('Failed to save calendar.json:', e);
		} finally {
			this.saving = false;
			this.notify();
		}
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
			if (Number(a.completed) !== Number(b.completed)) {
				return Number(a.completed) - Number(b.completed);
			}
			return (a.startTime || '').localeCompare(b.startTime || '') || a.title.localeCompare(b.title);
		});

		return { events, reminders };
	}

	private matchesDate(it: CalendarItem, key: string): boolean {
		if (!it.date) return false;
		const start = it.date;
		const end = it.endDate && it.endDate >= start ? it.endDate : start;

		const rec = it.recurrence || 'none';
		if (rec === 'none') {
			return key >= start && key <= end;
		}

		// If key is before start, recurrence hasn't started yet
		if (key < start) return false;

		// If recurrence has an end boundary
		if (it.endDate && key > it.endDate) return false;

		const [sY, sM, sD] = start.split('-').map(Number);
		const [kY, kM, kD] = key.split('-').map(Number);

		switch (rec) {
			case 'daily':
				return true;
			case 'weekly': {
				const startDay = new Date(sY, sM - 1, sD).getDay();
				const curDay = new Date(kY, kM - 1, kD).getDay();
				return startDay === curDay;
			}
			case 'monthly':
				return sD === kD;
			case 'yearly':
				return sM === kM && sD === kD;
			default:
				return key >= start && key <= end;
		}
	}
}
