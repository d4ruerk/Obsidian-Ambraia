// @vitest-environment jsdom
// Loads the built main.js the way Obsidian does (code evaluated with require/module/exports)
// and starts the plugin on the fake app. Skipped when main.js has not been built.
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import * as obsidian from 'obsidian';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';
import * as cmLang from '@codemirror/language';
import { FakeApp, installDomShim } from './app-fake';

installDomShim();
const code = fs.existsSync('main.js') ? fs.readFileSync('main.js', 'utf8') : '';
describe.skipIf(!code)('release build', () => {
	it('loads, exports the plugin class and starts with the sync hub', async () => {
		const module = { exports: {} as any };
		const req = (id: string) => {
			if (id === 'obsidian') return obsidian;
			if (id === '@codemirror/state') return cmState;
			if (id === '@codemirror/view') return cmView;
			if (id === '@codemirror/language') return cmLang;
			throw new Error('unexpected require ' + id);
		};
		const t = performance.now();
		new Function('require', 'module', 'exports', code)(req, module, module.exports);
		const ms = performance.now() - t;
		const Plugin = module.exports.default ?? module.exports;
		expect(typeof Plugin).toBe('function');
		const app = new FakeApp();
		const plugin = new Plugin(app, { id: 'ambraia', name: 'Ambraia', version: '1.1.2', dir: '.obsidian/plugins/ambraia' });
		await plugin.onload();
		await app.workspace.fireLayoutReady();
		expect(Array.isArray(plugin.settings.syncTargets)).toBe(true);
		expect(typeof plugin.sync.add).toBe('function');
		expect(ms).toBeLessThan(3000);
		await plugin.onunload();
	});
});

describe('store review (1.0.1)', () => {
	const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}/${e.name}`) : e.name.endsWith('.ts') ? [`${d}/${e.name}`] : []));
	const src = files('src')
		.filter((f) => !f.endsWith('packs.ts'))
		.map((f) => fs.readFileSync(f, 'utf8'))
		.join('\n');
	it('no private-API patching of Uninstall, no electron.remote, no YouTube/DuckDuckGo scraping', () => {
		expect(src).not.toMatch(/uninstallPlugin/);
		expect(src).not.toMatch(/electron[^;\n]*\.remote|remote\?\.dialog/);
		expect(src).not.toMatch(/captionTracks|timedtext|ytInitialPlayerResponse/);
		expect(src).not.toMatch(/html\.duckduckgo\.com/);
	});
	it('no direct inline style assignments (setCssStyles / setCssProps / CSS classes instead)', () => {
		expect(src.replace(/style="[^"]*"/g, '')).not.toMatch(/\.style\.[a-zA-Z]+\s*=(?!=)|\.style\.setProperty\(/);
	});
	it('metadata, licence (GPL-3.0), GitHub/Obsidian/EU compliance docs, CSP & zero excluded brand word', () => {
		const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
		const mf = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
		expect(pkg.license).toBe('GPL-3.0');
		expect(pkg.version).toBe('1.1.2');
		expect(mf.version).toBe('1.1.2');
		expect(mf.isDesktopOnly).toBe(false);
		for (const doc of ['LICENSE', 'PRIVACY.md', 'LEGAL.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md']) {
			expect(fs.existsSync(doc), doc).toBe(true);
		}
		expect(fs.readFileSync('LICENSE', 'utf8')).toContain('GNU GENERAL PUBLIC LICENSE');
		for (const html of ['docs/pair/index.html', 'docs/share/index.html']) {
			const h = fs.readFileSync(html, 'utf8');
			expect(h).toContain("default-src 'none'");
			expect(h).toContain('no-referrer');
			expect(h).toContain('noindex, nofollow');
		}
		const forbidden = new RegExp(['no', 'tion'].join(''), 'i');
		const checkFiles = [
			...files('src'),
			...files('web'),
			...files('tests'),
			...fs.readdirSync('i18n').map((f) => `i18n/${f}`),
			...['src/styles.css', 'docs/pair/index.html', 'docs/pair/pair.css', 'docs/pair/pair.js', 'docs/share/index.html', 'docs/share/viewer.css', 'docs/share/viewer.js'],
			'README.md',
			'README.it.md',
			'LEGAL.md',
			'PRIVACY.md',
			'SECURITY.md',
			'THIRD_PARTY_NOTICES.md',
			'manifest.json',
			'package.json',
			'esbuild.config.mjs',
		];
		for (const f of checkFiles) {
			expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(forbidden);
		}
	});
});
