// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { equals, run } from '../src/db/formula';
import { isBlockedHost } from '../src/ai/local';
import { shareableMarkdown, splitFrontmatter } from '../src/share/content';
import { parseNumberedTaskLine, toggleNumberedTaskLine } from '../src/editor/numberedTasks';
import { encryptIndexRecordV2, decryptIndexRecordV2 } from '../src/sync/crypto';
import { DEFAULT_SETTINGS } from '../src/settings';
import { getObsidianVersion } from '../src/ui/chrome';
import { AmbraiaSettingTab } from '../src/settingsTab';
import { FakeApp } from './app-fake';

describe('Ambraia 1.2.0 regressions', () => {
	it('DB formula: equals does not coerce non-numeric strings to 0, empty(false) is false', () => {
		expect(equals('hello', 0)).toBe(false);
		expect(equals('TBD', 0)).toBe(false);
		expect(equals('42', 42)).toBe(true);
		expect(run('empty(false)', () => null)).toBe(false);
		expect(run('empty("")', () => null)).toBe(true);
		expect(run('empty(null)', () => null)).toBe(true);
	});

	it('DB formula: min/max/avg ignore null and empty strings', () => {
		expect(run('min(5, null, "")', () => null)).toBe(5);
		expect(run('max(-5, null)', () => null)).toBe(-5);
		expect(run('avg(10, null, 20)', () => null)).toBe(15);
	});

	it('DB formula: dateAdd clamps end-of-month', () => {
		const res = run('formatDate(dateAdd("2026-01-31", 1, "months"), "YYYY-MM-DD")', () => null);
		expect(res).toBe('2026-02-28');
	});

	it('AI SSRF guard blocks hex IPv4-mapped IPv6 loopback', () => {
		expect(isBlockedHost('::ffff:7f00:1')).toBe(true);
		expect(isBlockedHost('::ffff:a9fe:a9fe')).toBe(true);
		expect(isBlockedHost('::ffff:c0a8:101')).toBe(true);
		expect(isBlockedHost('example.com')).toBe(false);
	});

	it('share: empty frontmatter does not swallow note body', () => {
		const md = '---\n---\n\nHello world\n---\nFooter';
		const { fm, body } = splitFrontmatter(md);
		expect(fm).toBe('---\n---\n');
		expect(body).toContain('Hello world');
		expect(shareableMarkdown(md)).toContain('Hello world');
	});

	it('numbered tasks: Form C toggles to [x] N and round-trips back to [ ] N', () => {
		const step1 = toggleNumberedTaskLine('[1] Fare');
		expect(step1).toBe('[x] 1 Fare');
		expect(parseNumberedTaskLine(step1!)?.checked).toBe(true);
		const step2 = toggleNumberedTaskLine(step1!);
		expect(step2).toBe('[ ] 1 Fare');
		expect(parseNumberedTaskLine(step2!)?.checked).toBe(false);
	});

	it('sync crypto: encryptIndexRecordV2 handles Padme boundary payload lengths without RangeError', async () => {
		const dek = new Uint8Array(32).fill(7);
		for (const padLen of [4088, 4090, 4092, 4094, 4096]) {
			const payload = { s: 'a'.repeat(padLen) };
			const buf = await encryptIndexRecordV2(dek, 'vault1', 'rec1', payload);
			const dec = await decryptIndexRecordV2<{ s: string }>(dek, 'vault1', 'rec1', buf);
			expect(dec.s.length).toBe(padLen);
		}
	});

	it('settings: vaultIcon defaults to empty string and getObsidianVersion reads dynamically', () => {
		expect(DEFAULT_SETTINGS.vaultIcon).toBe('');
		const v = getObsidianVersion();
		expect(typeof v).toBe('string');
		if (v) expect(v.startsWith('v')).toBe(true);
	});

	it('settingsTab: implements getSettingDefinitions() returning declarative groups', () => {
		const app = new FakeApp();
		const fakePlugin = {
			app,
			manifest: { id: 'ambraia', name: 'Ambraia', version: '1.1.6', dir: '.obsidian/plugins/ambraia' },
			settings: { ...DEFAULT_SETTINGS },
			saveSettings: async () => undefined,
			refreshDecorations: () => undefined,
		} as any;
		const tab = new AmbraiaSettingTab(app as any, fakePlugin);
		const defs = tab.getSettingDefinitions();
		expect(Array.isArray(defs)).toBe(true);
		expect(defs.length).toBeGreaterThanOrEqual(4);
		expect(tab.getControlValue('ambraiaTheme')).toBe(true);
		tab.setControlValue('vaultIcon', '🚀');
		expect(fakePlugin.settings.vaultIcon).toBe('🚀');
	});
});
