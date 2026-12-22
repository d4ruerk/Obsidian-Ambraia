// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseNumberedTaskLine, renumberTasksInText, toggleNumberedTaskLine } from '../src/editor/numberedTasks';
import { extFromContentType, isImageExt, isImagePath } from '../src/media/images';
import { JxlUrlCache } from '../src/media/jxlRenderer';
import { fetchWeb, unzip, URL_RE } from '../src/ai/local';
import { unwrapLink, resolveBanner } from '../src/ui/util';
import { run, toDate } from '../src/db/formula';
import { toDay } from '../src/calendar/dates';
import { decodeLive, encodeLive } from '../src/share/format';
import { FakeApp } from './app-fake';

describe('numbered tasks (1.1.4)', () => {
	it('parses forms A, B and C and rejects reference/footnote syntax', () => {
		expect(parseNumberedTaskLine('- [ ] 1 Prima')?.form).toBe('A');
		expect(parseNumberedTaskLine('2 [x] Seconda')?.checked).toBe(true);
		expect(parseNumberedTaskLine('[3] Terza')?.form).toBe('C');
		expect(parseNumberedTaskLine('[1]: https://example.com')).toBeNull();
		expect(parseNumberedTaskLine('[1](https://example.com)')).toBeNull();
		expect(parseNumberedTaskLine('[1][ref]')).toBeNull();
		expect(parseNumberedTaskLine('[^1] footnote')).toBeNull();
	});

	it('toggles form C into [x] N and renumbers outside code/frontmatter', () => {
		expect(toggleNumberedTaskLine('[1] Fare')).toBe('[x] 1 Fare');
		expect(toggleNumberedTaskLine('- [ ] 2 Cosa')).toBe('- [x] 2 Cosa');
		expect(toggleNumberedTaskLine('3 [x] Fatto')).toBe('3 [ ] Fatto');
		const md = ['---', 'title: Test', '---', '[5] Primo', '[9] Secondo', '```', '[7] inside code', '```', '', '[4] Nuovo blocco'].join('\n');
		const out = renumberTasksInText(md);
		expect(out).toContain('[1] Primo\n[2] Secondo');
		expect(out).toContain('[7] inside code');
		expect(out).toContain('[1] Nuovo blocco');
	});
});

describe('media & JXL cache (1.1.4)', () => {
	it('recognizes modern image extensions including jxl, avif, heic, heif, tiff', () => {
		for (const ext of ['jxl', 'avif', 'webp', 'heic', 'heif', 'tiff', 'bmp']) {
			expect(isImageExt(ext)).toBe(true);
			expect(isImagePath(`foto/test.${ext}?v=1`)).toBe(true);
		}
		expect(extFromContentType('image/jxl; charset=utf-8')).toBe('jxl');
		expect(extFromContentType('image/avif')).toBe('avif');
	});

	it('enforces LRU capacity in JxlUrlCache', () => {
		const c = new JxlUrlCache(2);
		c.set('a', 'blob:1');
		c.set('b', 'blob:2');
		expect(c.get('a')).toBe('blob:1');
		c.set('c', 'blob:3');
		expect(c.size).toBe(2);
		expect(c.get('b')).toBeUndefined();
		expect(c.get('c')).toBe('blob:3');
		c.clear();
		expect(c.size).toBe(0);
	});
});

describe('security & bugfix regressions (1.1.4)', () => {
	it('blocks SSRF targets in fetchWeb and supports balanced parens in URL_RE', async () => {
		await expect(fetchWeb('http://localhost:8080/secret')).rejects.toThrow();
		await expect(fetchWeb('http://127.0.0.1/admin')).rejects.toThrow();
		await expect(fetchWeb('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
		await expect(fetchWeb('http://10.0.0.1/internal')).rejects.toThrow();
		await expect(fetchWeb('file:///etc/passwd')).rejects.toThrow();
		const m = 'See https://en.wikipedia.org/wiki/Rust_(programming_language).'.match(URL_RE);
		expect(m?.[0]).toBe('https://en.wikipedia.org/wiki/Rust_(programming_language)');
	});

	it('rejects truncated archives in unzip', async () => {
		await expect(unzip(new ArrayBuffer(10), () => true)).rejects.toThrow();
	});

	it('handles malformed URI in unwrapLink and rejects url() in CSS gradients', () => {
		expect(unwrapLink('[lbl](https://example.com/%E0%A4%A)')).toBe('https://example.com/%E0%A4%A');
		const app = new FakeApp();
		expect(resolveBanner(app as any, 'linear-gradient(red, url(https://evil.example/x))', '')).toBeNull();
		expect(resolveBanner(app as any, 'linear-gradient(90deg, #000, #fff)', '')?.kind).toBe('css');
	});

	it('validates calendar dates, formulas and share relay hosts', () => {
		expect(toDay('2026-02-31')).toBeNull();
		expect(toDay('2026-02-28')).toBe('2026-02-28');
		expect(toDate('2026-02-31')).toBeNull();
		expect(() => run('if(true)', () => null)).toThrow();
		expect(run('dateDiff("2026-03-30", "2026-03-28", "days")', () => null)).toBe(2);
		expect(run('formatDate("2026-05-04", "YYYY-MM-DD / YYYY")', () => null)).toBe('2026-05-04 / 2026');
		expect(run('replace("a😀b", "", "-")', () => null)).toBe('a-😀-b');
		const bad = encodeLive({ secret: new Uint8Array(32), relay: 'https://127.0.0.1:8443', log2m: 15, t: 3 });
		expect(() => decodeLive(bad)).toThrow();
		const good = encodeLive({ secret: new Uint8Array(32), relay: 'https://ntfy.sh', log2m: 15, t: 3 });
		expect(decodeLive(good).relay).toBe('https://ntfy.sh');
	});
});
