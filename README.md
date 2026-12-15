# Ambraia

[![Version](https://img.shields.io/badge/version-1.1.3-amber)](manifest.json)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13%2B-7C3AED)](https://obsidian.md)
[![Platform](https://img.shields.io/badge/platform-desktop%20%26%20mobile-blue)](#installation)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-green)](LICENSE)

*English · [Italiano](README.it.md) · [Legal](LEGAL.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Donate](https://ko-fi.com/d4ruerk) (optional)*

**A modular workspace for Obsidian** — page icons and covers, databases, a monthly calendar, 50 templates, `/` and `@` menus, a floating formatting bar, optional multi-cloud end-to-end encrypted sync, encrypted live share links, and an optional AI assistant (off by default). Your notes always remain plain Markdown files.

> *Name*: from Italian *ambra* (amber, keeping things intact over time) with **AI** inside — Ambr**ai**a (*am-BRY-ah*).  
> *Languages*: English, Italiano, Español, Deutsch, Français, العربية, Русский, 中文, 日本語 (follows Obsidian's language).

---

## Features

| Module | What it includes |
|---|---|
| **Pages & UI** | Note/folder icons (emoji, Lucide, images; optional auto-icons), CSS/image covers, folder notes, favourites & spaces, 50-template gallery, custom explorer toolbar & ribbon shortcuts, optional clean theme |
| **Editor & Canvas** | `/` block menu, `@` page/date mentions, inline link icons, floating selection & image toolbar (WebP optimization), extra shortcuts, canvas alignment/grid tools |
| **Databases** | ` ```ambraia ` code blocks and full-page folder views (`table`, `board`, `gallery`, `list`, `calendar`) with filters, sorting, and formulas |
| **Calendar** | Month grid + day agenda, daily/weekly notes, dated pages & tasks (`📅`, `⏳`, `[due:: …]`), events & reminders (`calendar.json`), drag-and-drop |
| **Multi-Cloud Sync** | Direct sync with Google Drive, Dropbox, OneDrive, pCloud, plus MEGA & Proton Drive (desktop folder); multiple clouds in parallel, XChaCha20-Poly1305 + Argon2id E2E encryption, 5-minute 1-click/QR pairing |
| **Shared Links** | End-to-end encrypted read/edit links opened in the browser via static viewer (`docs/share/`) while at least one vault device is online; multi-profile passwords & expiry |
| **AI Assistant** | **Off by default** — chat, vault Q&A, tool-calling agent with confirmation, inline actions & custom prompts; works with local servers (LM Studio, Ollama) or cloud APIs |

---

## Installation

Requires **Obsidian 1.13.0 or later** (desktop and mobile).

- **Community plugins**: submitted to the Obsidian directory (under review; not yet listed in Browse until approved).
- **Manual**: download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/d4ruerk/Obsidian-Ambraia/releases) into `<vault>/.obsidian/plugins/ambraia/`, then enable **Ambraia** in *Settings → Community plugins*.
- **BRAT**: add `d4ruerk/Obsidian-Ambraia` in the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin.

All plugin data on a device lives inside `<config>/plugins/ambraia/` (`data.json` for sparse settings, `calendar.json`, and `state/` for local sync/AI caches).

---

## Development

```bash
npm ci
npm run build      # type-checks plugin + web bundles and builds production assets
npm test           # runs the Vitest suite
npm run release    # builds and packages dist/ambraia + dist/Ambraia-<version>.zip
```

> [!NOTE]
> See [`apps.example.json`](apps.example.json) if you want to bundle custom OAuth client IDs in `apps.json` before running `npm run build` (built-in sign-in).

---

## Important notes

> [!WARNING]
> **Master key & uninstalling**
> - **Master key**: end-to-end encrypted sync uses a master key you choose. Nobody can recover it—keep a copy in a password manager. Sync is not a backup.
> - **Uninstalling**: removing Ambraia via Obsidian's *Uninstall* leaves your notes untouched and automatically cleans up plugin state, `ambraia-*` keychain entries, `localStorage` keys, and device registry membership.

---

## Disclosures <a id="disclosures"></a>

In accordance with the [Obsidian Developer Policies](https://docs.obsidian.md/Developer+policies):

- **Network use**: all network features are opt-in/user-initiated. Sync talks directly to your chosen cloud provider; optional AI talks to the endpoint you configure (and optionally Gemini Grounding / Wikipedia / DuckDuckGo Instant Answers / YouTube Data API for search/titles); live sharing & 5-minute device pairing use an `ntfy`-compatible relay (`ntfy.sh` by default) with end-to-end encrypted payloads and static GitHub Pages helpers (`docs/share/`, `docs/pair/`) that scrub `#` URL fragments immediately. No analytics, telemetry, ads, or crash reporting.
- **Protocol handler**: registers `obsidian://ambraia-pair` via `registerObsidianProtocolHandler` solely for user-initiated device pairing.
- **Accounts & external terms**: cloud sync requires an account with your chosen cloud provider; cloud AI requires an API key/account with your chosen AI provider. Gemini requires users to be **18+** and, in the **EEA, Switzerland, and UK**, requires Paid Services under [Google's Gemini API Terms](https://ai.google.dev/gemini-api/terms).
- **Payments**: 100% free and complete. Optional Ko-fi link in the settings footer and `fundingUrl` only; no paywalls or reminders.
- **Files outside the vault**: only the desktop-only local folder sync mode (MEGA / Proton Drive) writes into the user-selected sync folder.
- **Obsidian settings modified**: `alwaysUpdateLinks` is enabled while Ambraia's *"Update links automatically"* toggle is on (turning it off restores the prior value); `showRibbon` is only touched if you click *"Show the ribbon"*. Hidden properties and the Ambraia theme are pure CSS.
- **Automatic vault maintenance**: runs at most once per week when idle and only prunes empty/default Ambraia frontmatter keys (`icon`, `banner`, centred `banner_y`, empty frontmatter blocks) and stale plugin settings. Note content is never modified unless you authorize an AI action or an editing share link.
- **Source & AI transparency**: full unobfuscated source in this repository. AI is off by default, requires confirmation before editing notes, and marks AI-created/assisted notes (`ai-generated` / `ai-assisted`, EU AI Act art. 50).

<details>
<summary>Known limits</summary>

- **Test coverage**: verified with an automated Vitest suite (including emulated Drive/Dropbox/OneDrive/pCloud APIs), though real-world setups vary—please open an issue for bugs.
- **Shared links**: at least one vault device must have Obsidian open (in the foreground on mobile) to serve openings/edits. The free `ntfy.sh` relay allows ~250 messages/day per device (~120 openings/day total), notes up to ~1.4 MB, and 12-hour edit sessions (or self-host `ntfy`).
- **Web search & local folders**: key-free search (DuckDuckGo Instant Answers + Wikipedia) targets facts/definitions rather than full web search; MEGA & Proton Drive sync is desktop-only.
- **Translations**: non-Italian translations are machine-generated and partially reviewed.

</details>

---

## License

[GPL-3.0](LICENSE) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [LEGAL.md](LEGAL.md), [PRIVACY.md](PRIVACY.md), and [SECURITY.md](SECURITY.md). Independent project, not affiliated with Obsidian or any third-party service mentioned.
