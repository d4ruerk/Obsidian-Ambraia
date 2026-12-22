import { FuzzySuggestModal, Modal, Notice, Setting, TFile, setIcon } from 'obsidian';
import type AmbraiaPlugin from '../main';
import { tx } from '../i18n';
import type { CalendarItem, RecurrenceType } from './store';
import { getIconFor, renderIcon } from '../ui/util';

class NoteSuggestModal extends FuzzySuggestModal<TFile> {
	constructor(
		private plugin: AmbraiaPlugin,
		private onChoose: (file: TFile) => void,
	) {
		super(plugin.app);
		this.setPlaceholder(tx('Cerca una nota da collegare…'));
	}

	getItems(): TFile[] {
		return this.plugin.app.vault.getMarkdownFiles().sort((a, b) => a.basename.localeCompare(b.basename));
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	renderSuggestion(file: { item: TFile }, el: HTMLElement): void {
		el.empty();
		el.addClass('ambraia-note-suggest-item');
		const iconSpan = el.createSpan({ cls: 'ambraia-note-suggest-icon' });
		const icon = getIconFor(this.plugin, file.item);
		if (icon) renderIcon(this.plugin.app, iconSpan, icon, file.item.path);
		else setIcon(iconSpan, 'file-text');
		const textWrap = el.createDiv({ cls: 'ambraia-note-suggest-text' });
		textWrap.createDiv({ cls: 'ambraia-note-suggest-title', text: file.item.basename });
		if (file.item.parent && !file.item.parent.isRoot()) {
			textWrap.createDiv({ cls: 'ambraia-note-suggest-path', text: file.item.parent.path });
		}
	}

	onChooseItem(file: TFile): void {
		this.onChoose(file);
	}
}

export class CalendarItemModal extends Modal {
	private item: Partial<CalendarItem>;
	private isEdit: boolean;
	private selectedNotes: string[] = [];

	constructor(
		private plugin: AmbraiaPlugin,
		private initialDate: string,
		existingItem?: CalendarItem,
		private onSave?: () => void,
	) {
		super(plugin.app);
		this.isEdit = !!existingItem;
		this.item = existingItem
			? { ...existingItem }
			: {
					title: '',
					kind: 'event',
					date: initialDate,
					endDate: initialDate,
					allDay: true,
					startTime: '09:00',
					endTime: '10:00',
					recurrence: 'none',
					notes: [],
					description: '',
				};
		this.selectedNotes = [...(this.item.notes || [])];
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('ambraia-cal-item-modal');

		contentEl.createEl('h2', {
			cls: 'ambraia-modal-title',
			text: this.isEdit ? tx('Modifica impegno') : tx('Nuovo impegno'),
		});

		// 1. Titolo (obbligatorio)
		let titleInputEl: HTMLInputElement | null = null;
		new Setting(contentEl)
			.setName(tx('Titolo *'))
			.setDesc(tx('Nome dell’impegno (obbligatorio).'))
			.addText((t) => {
				titleInputEl = t.inputEl;
				t.setPlaceholder(tx('Es. Riunione di progetto, Comprare latte…'))
					.setValue(this.item.title || '')
					.onChange((v) => {
						this.item.title = v;
						if (v.trim()) titleInputEl?.removeClass('is-invalid');
					});
				window.setTimeout(() => t.inputEl.focus(), 50);
			});

		// 2. Tutto il giorno & Date/Orari
		const dateTimeContainer = contentEl.createDiv({ cls: 'ambraia-cal-datetime-container' });
		const renderDateTimeFields = () => {
			dateTimeContainer.empty();
			if (this.item.allDay) return; // Se "Tutto il giorno" è attivo, le date di inizio/fine spariscono

			let endDateInput: HTMLInputElement;
			new Setting(dateTimeContainer)
				.setName(tx('Data di inizio'))
				.addText((t) => {
					t.inputEl.type = 'date';
					t.setValue(this.item.date || '').onChange((v) => {
						this.item.date = v;
						if (!this.item.endDate || this.item.endDate < v) {
							this.item.endDate = v;
							if (endDateInput) endDateInput.value = v;
						}
					});
				});

			new Setting(dateTimeContainer)
				.setName(tx('Data di fine'))
				.addText((t) => {
					t.inputEl.type = 'date';
					endDateInput = t.inputEl;
					t.setValue(this.item.endDate || this.item.date || '').onChange((v) => {
						this.item.endDate = v;
					});
				});

			new Setting(dateTimeContainer)
				.setName(tx('Orario di inizio e fine'))
				.addText((t) => {
					t.inputEl.type = 'time';
					t.setValue(this.item.startTime || '09:00').onChange((v) => {
						this.item.startTime = v;
					});
				})
				.addText((t) => {
					t.inputEl.type = 'time';
					t.setValue(this.item.endTime || '10:00').onChange((v) => {
						this.item.endTime = v;
					});
				});
		};

		new Setting(contentEl)
			.setName(tx('Tutto il giorno'))
			.setDesc(tx('Senza orario specifico di inizio e fine.'))
			.addToggle((tg) => {
				tg.setValue(!!this.item.allDay).onChange((v) => {
					this.item.allDay = v;
					renderDateTimeFields();
				});
			});

		renderDateTimeFields();

		// 3. Ripetizione
		const untilWrap = contentEl.createDiv({ cls: 'ambraia-cal-until-wrap' });
		const renderUntil = () => {
			untilWrap.empty();
			if (!this.item.recurrence || this.item.recurrence === 'none') return;
			new Setting(untilWrap)
				.setName(tx('Ripeti fino al'))
				.setDesc(tx('Data facoltativa di fine della ricorrenza.'))
				.addText((t) => {
					t.inputEl.type = 'date';
					t.setValue(this.item.until || '').onChange((v) => {
						this.item.until = v || undefined;
					});
				});
		};
		new Setting(contentEl)
			.setName(tx('Ripetizione'))
			.setDesc(tx('Ricorrenza automatica nel calendario.'))
			.addDropdown((d) => {
				d.addOption('none', tx('Nessuna'));
				d.addOption('daily', tx('Ogni giorno'));
				d.addOption('weekly', tx('Ogni settimana'));
				d.addOption('monthly', tx('Ogni mese'));
				d.addOption('yearly', tx('Ogni anno'));
				d.setValue(this.item.recurrence || 'none').onChange((v) => {
					this.item.recurrence = v as RecurrenceType;
					renderUntil();
				});
			});
		renderUntil();

		// 4. Note collegate
		new Setting(contentEl)
			.setName(tx('Note collegate'))
			.setDesc(tx('Associa una o più note per ricordarsi a cosa fa riferimento.'))
			.addButton((btn) => {
				btn.setButtonText(tx('+ Collega nota'))
					.setIcon('plus')
					.onClick(() => {
						new NoteSuggestModal(this.plugin, (file) => {
							if (!this.selectedNotes.includes(file.path)) {
								this.selectedNotes.push(file.path);
								renderNotesList();
							}
						}).open();
					});
			});

		const notesListEl = contentEl.createDiv({ cls: 'ambraia-cal-linked-notes' });
		const renderNotesList = () => {
			notesListEl.empty();
			if (!this.selectedNotes.length) {
				notesListEl.createDiv({ cls: 'ambraia-cal-notes-empty', text: tx('Nessuna nota collegata.') });
				return;
			}
			for (const p of this.selectedNotes) {
				const chip = notesListEl.createDiv({ cls: 'ambraia-cal-note-chip' });
				const file = this.plugin.app.vault.getAbstractFileByPath(p);
				const iconSpan = chip.createSpan({ cls: 'ambraia-cal-note-chip-icon' });
				if (file instanceof TFile) {
					const icon = getIconFor(this.plugin, file);
					if (icon) renderIcon(this.plugin.app, iconSpan, icon, file.path);
					else setIcon(iconSpan, 'file-text');
					chip.createSpan({ cls: 'ambraia-cal-note-chip-label', text: file.basename });
				} else {
					setIcon(iconSpan, 'file-text');
					chip.createSpan({ cls: 'ambraia-cal-note-chip-label', text: p.split('/').pop()?.replace(/\.md$/, '') || p });
				}
				const removeBtn = chip.createEl('button', { cls: 'clickable-icon ambraia-cal-note-chip-remove', attr: { 'aria-label': tx('Rimuovi') } });
				setIcon(removeBtn, 'x');
				removeBtn.onclick = (e) => {
					e.stopPropagation();
					this.selectedNotes = this.selectedNotes.filter((x) => x !== p);
					renderNotesList();
				};
			}
		};
		renderNotesList();

		// Barra dei pulsanti
		const footer = contentEl.createDiv({ cls: 'ambraia-modal-footer ambraia-cal-modal-footer' });
		let busy = false;
		if (this.isEdit && this.item.id) {
			const delBtn = footer.createEl('button', {
				cls: 'mod-warning ambraia-cal-del-btn',
				text: tx('Elimina'),
			});
			delBtn.onclick = async () => {
				if (busy || !this.item.id) return;
				busy = true;
				delBtn.disabled = true;
				try {
					await this.plugin.calendarStore.deleteItem(this.item.id);
					this.onSave?.();
					this.close();
				} finally {
					busy = false;
					delBtn.disabled = false;
				}
			};
		}

		const rightBtns = footer.createDiv({ cls: 'ambraia-modal-footer-right' });
		const cancelBtn = rightBtns.createEl('button', { text: tx('Annulla') });
		cancelBtn.onclick = () => this.close();

		const saveBtn = rightBtns.createEl('button', { cls: 'mod-cta', text: tx('Salva') });
		saveBtn.onclick = async () => {
			if (busy) return;
			const title = (this.item.title || '').trim();
			if (!title) {
				new Notice(tx('Il titolo è obbligatorio.'));
				titleInputEl?.focus();
				titleInputEl?.addClass('is-invalid');
				return;
			}
			const date = this.item.date || this.initialDate;
			const endDate = this.item.allDay ? date : (this.item.endDate && this.item.endDate >= date ? this.item.endDate : date);
			const startTime = this.item.allDay ? undefined : this.item.startTime || '09:00';
			const endTime = this.item.allDay ? undefined : this.item.endTime || '10:00';
			if (!this.item.allDay && endDate === date && startTime && endTime && endTime < startTime) {
				new Notice(tx('L’orario di fine non può precedere l’orario di inizio.'));
				return;
			}
			if (this.item.recurrence && this.item.recurrence !== 'none' && this.item.until && this.item.until < date) {
				new Notice(tx('La data di fine ripetizione non può precedere la data iniziale.'));
				return;
			}
			const until = this.item.recurrence && this.item.recurrence !== 'none' && this.item.until ? this.item.until : undefined;

			const payload = {
				title,
				kind: this.item.kind || 'event',
				date,
				endDate,
				allDay: !!this.item.allDay,
				startTime,
				endTime,
				recurrence: this.item.recurrence || 'none',
				until,
				notes: this.selectedNotes,
				completed: this.item.completed ?? false,
			};

			busy = true;
			saveBtn.disabled = true;
			try {
				if (this.isEdit && this.item.id) {
					await this.plugin.calendarStore.updateItem(this.item.id, payload);
				} else {
					await this.plugin.calendarStore.addItem(payload);
				}
				this.onSave?.();
				this.close();
			} finally {
				busy = false;
				saveBtn.disabled = false;
			}
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
