const app = document.getElementById('app');

const it = typeof navigator !== 'undefined' && /^it\b/i.test(navigator.language || '');
const t = (itText: string, enText: string) => (it ? itText : enText);

interface ParsedFragment {
	raw: string;
	expSec: number;
}

function parseHash(hash: string): ParsedFragment | null {
	const raw = hash.replace(/^#/, '').trim();
	if (!raw) return null;
	const parts = raw.split('.');
	if (parts.length !== 5 || parts[0] !== 'v2') return null;
	const [, ticketId, linkKey, expStr] = parts;
	if (!/^[A-Za-z0-9\-_]{20,24}$/.test(ticketId) || !/^[A-Za-z0-9\-_]{40,46}$/.test(linkKey)) return null;
	const expSec = Number(expStr);
	if (!Number.isFinite(expSec) || expSec <= 0) return null;
	return { raw, expSec };
}

function fmtCountdown(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000));
	const m = Math.floor(total / 60);
	const s = total % 60;
	return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderError(title: string, msg: string) {
	if (!app) return;
	app.textContent = '';
	const card = document.createElement('section');
	card.className = 'card';
	const badge = document.createElement('span');
	badge.className = 'badge is-expired';
	badge.textContent = t('Non valido', 'Unavailable');
	const h1 = document.createElement('h1');
	h1.textContent = title;
	const p = document.createElement('p');
	p.className = 'muted';
	p.textContent = msg;
	card.append(badge, h1, p);
	app.appendChild(card);
}

function main() {
	if (!app) return;
	document.documentElement.lang = it ? 'it' : 'en';
	const parsed = parseHash(window.location.hash);
	if (!parsed) {
		renderError(
			t('Link di collegamento non valido', 'Invalid pairing link'),
			t(
				'Genera un nuovo link monouso da Obsidian → Impostazioni Ambraia → Sincronizzazione.',
				'Generate a new one-time link from Obsidian → Ambraia Settings → Sync.',
			),
		);
		return;
	}

	// Scrub sensitive fragment from browser URL/history once parsed in RAM
	try {
		window.history.replaceState(null, '', window.location.pathname + window.location.search);
	} catch {
		/* ignore */
	}

	const expMs = parsed.expSec * 1000;
	if (Date.now() >= expMs) {
		renderError(
			t('Link scaduto', 'Link expired'),
			t(
				'Questo link monouso era valido per 5 minuti ed è scaduto. Generane uno nuovo dal dispositivo già configurato.',
				'This one-time link was valid for 5 minutes and has expired. Generate a new one from your existing device.',
			),
		);
		return;
	}

	const obsidianUri = `obsidian://ambraia-pair?payload=${encodeURIComponent(parsed.raw)}`;

	const card = document.createElement('section');
	card.className = 'card';

	const top = document.createElement('div');
	top.className = 'top';
	const badge = document.createElement('span');
	badge.className = 'badge';
	badge.textContent = t('Link monouso · Zero server', 'One-time link · Zero server');
	const timerEl = document.createElement('span');
	timerEl.className = 'timer';
	timerEl.textContent = fmtCountdown(expMs - Date.now());
	top.append(badge, timerEl);

	const h1 = document.createElement('h1');
	h1.textContent = t('Collega questo dispositivo', 'Connect this device');

	const desc = document.createElement('p');
	desc.className = 'muted';
	desc.textContent = t(
		'Apri il link in Obsidian e inserisci la tua chiave principale per sincronizzare automaticamente il vault. Questa pagina non riceve né trasmette alcuna chiave.',
		'Open this link in Obsidian and enter your master key to restore sync automatically. This page never receives or transmits any key.',
	);

	const actions = document.createElement('div');
	actions.className = 'actions';

	const openBtn = document.createElement('a');
	openBtn.className = 'btn primary';
	openBtn.href = obsidianUri;
	openBtn.textContent = t('Apri in Obsidian', 'Open in Obsidian');

	const copyBtn = document.createElement('button');
	copyBtn.type = 'button';
	copyBtn.className = 'btn secondary';
	copyBtn.textContent = t('Copia codice di emergenza', 'Copy emergency code');
	copyBtn.onclick = async () => {
		try {
			await navigator.clipboard.writeText(parsed.raw);
			copyBtn.textContent = t('Codice copiato ✓', 'Code copied ✓');
		} catch {
			window.prompt(t('Copia il codice:', 'Copy code:'), parsed.raw);
		}
	};

	actions.append(openBtn, copyBtn);

	const note = document.createElement('p');
	note.className = 'hint';
	note.textContent = t(
		'Se Obsidian non si apre automaticamente, tocca "Apri in Obsidian" oppure incolla il codice di emergenza dentro Ambraia → Collega dispositivo.',
		'If Obsidian does not launch automatically, tap "Open in Obsidian" or paste the emergency code inside Ambraia → Link device.',
	);

	card.append(top, h1, desc, actions, note);
	app.textContent = '';
	app.appendChild(card);

	const iv = window.setInterval(() => {
		const left = expMs - Date.now();
		if (left <= 0) {
			window.clearInterval(iv);
			renderError(
				t('Link scaduto', 'Link expired'),
				t('I 5 minuti di validità sono terminati. Genera un nuovo link.', 'The 5-minute window has ended. Generate a new link.'),
			);
			return;
		}
		timerEl.textContent = fmtCountdown(left);
	}, 1000);

	// Attempt seamless handoff to Obsidian app (mobile browsers retain the manual button)
	window.setTimeout(() => {
		try {
			window.location.href = obsidianUri;
		} catch {
			/* manual button remains visible */
		}
	}, 120);
}

main();
