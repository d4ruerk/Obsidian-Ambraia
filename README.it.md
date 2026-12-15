# Ambraia

[![Versione](https://img.shields.io/badge/versione-1.1.3-amber)](manifest.json)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13%2B-7C3AED)](https://obsidian.md)
[![Piattaforma](https://img.shields.io/badge/piattaforma-desktop%20%26%20mobile-blue)](#installazione)
[![Licenza: GPL-3.0](https://img.shields.io/badge/licenza-GPL--3.0-green)](LICENSE)

*[English](README.md) · Italiano · [Note legali](LEGAL.md#italiano) · [Privacy](PRIVACY.md#italiano) · [Sicurezza](SECURITY.md#italiano) · [Donazione](https://ko-fi.com/d4ruerk) (facoltativa)*

**Un ambiente di lavoro modulare per Obsidian** — icone e copertine per le pagine, database, calendario mensile, 50 modelli pronti, menu `/` e `@`, barra di formattazione, tema opzionale, sincronizzazione multi-cloud cifrata end-to-end, link condivisi cifrati e assistente AI facoltativo (spento di default). Le note restano sempre normali file Markdown.

> *Nome*: da *ambra* (che conserva nel tempo, come le tue note) con dentro **AI** — Ambr**ai**a.  
> *Lingue*: Italiano, English, Español, Deutsch, Français, العربية, Русский, 中文, 日本語 (segue la lingua di Obsidian).

---

## Funzionalità

| Modulo | Cosa include |
|---|---|
| **Pagine e UI** | Icone su note e cartelle (emoji, Lucide, immagini; icone automatiche opzionali), copertine CSS o immagini, note delle cartelle, preferiti e spazi, 50 modelli pronti, barra esplora file e ribbon personalizzabili, interfaccia opzionale |
| **Editor e Lavagna** | Menu a blocchi `/`, menzioni `@` per pagine e date, icone nei link, barra mobile per testo e immagini (ottimizzazione WebP), scorciatoie aggiuntive, allineamento/griglia su Canvas |
| **Database** | Blocchi ` ```ambraia ` e viste a pagina intera per cartella (`tabella`, `bacheca`, `galleria`, `elenco`, `calendario`) con filtri, ordinamento e formule |
| **Calendario** | Griglia mensile + agenda del giorno, note giornaliere/settimanali, attività datate (`📅`, `⏳`, `[due:: …]`), eventi e promemoria (`calendar.json`), trascinamento sui giorni |
| **Sync Multi-Cloud** | Sincronizzazione diretta con Google Drive, Dropbox, OneDrive, pCloud, oltre a MEGA e Proton Drive (cartella desktop); più cloud in parallelo, cifratura E2E XChaCha20-Poly1305 + Argon2id, collegamento rapido in 5 minuti / QR |
| **Link Condivisi** | Link cifrati end-to-end apribili o modificabili nel browser tramite viewer statico (`docs/share/`) finché almeno un dispositivo del vault è online; profili con password e scadenze |
| **Assistente AI** | **Spento di default** — chat, domande sul vault, agente con conferma esplicita, azioni rapide e prompt personalizzati; compatibile con modelli locali (LM Studio, Ollama) e cloud |

---

## Installazione

Richiede **Obsidian 1.13.0 o successivo** (desktop e mobile).

- **Plugin della community**: inviato alla directory ufficiale di Obsidian (attualmente in revisione; apparirà in *Sfoglia* dopo l'approvazione).
- **Manuale**: scarica `main.js`, `manifest.json` e `styles.css` dall'ultima [Release su GitHub](https://github.com/d4ruerk/Obsidian-Ambraia/releases) dentro `<vault>/.obsidian/plugins/ambraia/`, poi attiva **Ambraia** in *Impostazioni → Plugin della community*.
- **BRAT**: aggiungi `d4ruerk/Obsidian-Ambraia` tramite il plugin [BRAT](https://github.com/TfTHacker/obsidian42-brat).

Tutti i dati del plugin sul dispositivo si trovano nella sua cartella `<config>/plugins/ambraia/` (`data.json` per le impostazioni modificate, `calendar.json` e `state/` per cache locali di sync e AI).

---

## Sviluppo

```bash
npm ci
npm run build      # verifica TypeScript (plugin + pagine web) e genera i bundle
npm test           # esegue la suite di test Vitest
npm run release    # compila e crea dist/ambraia + dist/Ambraia-<versione>.zip
```

> [!NOTE]
> Consulta [`apps.example.json`](apps.example.json) se desideri includere i tuoi ID OAuth in `apps.json` prima di eseguire `npm run build` (accesso integrato).

---

## Avvertenze importanti

> [!WARNING]
> **Chiave principale e disinstallazione**
> - **Chiave principale**: la cifratura end-to-end usa una chiave scelta da te. Nessuno può recuperarla: salvala in un gestore di password. La sincronizzazione non sostituisce un backup.
> - **Disinstallazione**: disinstallando Ambraia da Obsidian le note restano intatte e vengono rimossi automaticamente i dati di stato locali, le voci `ambraia-*` dal portachiavi, le chiavi `localStorage` e la registrazione del dispositivo.

---

## Informative <a id="informative"></a> <a id="privacy"></a>

In conformità alle [Regole per gli sviluppatori di Obsidian](https://docs.obsidian.md/Developer+policies), al GDPR (Reg. UE 2016/679) e all'AI Act (Reg. UE 2024/1689):

- **Uso della rete**: tutte le funzioni di rete sono facoltative e avviate dall'utente. Il sync comunica direttamente con il cloud scelto; l'AI (se attivata) contatta il provider configurato (e facoltativamente Gemini Grounding / Wikipedia / DuckDuckGo Instant Answers / YouTube Data API); i link condivisi e il pairing da 5 minuti usano un relay `ntfy` (`ntfy.sh` di default) con payload cifrati end-to-end e pagine statiche su GitHub Pages (`docs/share/`, `docs/pair/`) che rimuovono subito i frammenti dopo `#`. Nessuna telemetria, pubblicità o tracciamento.
- **Gestore protocollo**: registra `obsidian://ambraia-pair` tramite `registerObsidianProtocolHandler` solo per completare il collegamento tra dispositivi avviato dall'utente.
- **Account e requisiti esterni**: il sync cloud richiede un account sul servizio scelto; l'AI cloud richiede una chiave API del relativo provider. L'uso di Gemini è consentito ai **maggiori di 18 anni** e, in **SEE, Svizzera e Regno Unito**, richiede un piano a pagamento secondo i [Termini dell'API Gemini](https://ai.google.dev/gemini-api/terms).
- **Pagamenti**: gratuito e completo al 100%. L'unico elemento legato a contributi è il link facoltativo Ko-fi in fondo alle impostazioni e nel campo `fundingUrl` del manifest.
- **File fuori dal vault**: solo la modalità cartella locale su desktop (MEGA / Proton Drive) scrive nella cartella selezionata dall'utente.
- **Impostazioni di Obsidian toccate**: `alwaysUpdateLinks` viene attivata finché l'opzione *"Aggiorna i link in automatico"* è attiva (disattivandola torna al valore precedente); `showRibbon` cambia solo se premi *"Mostra la barra multifunzione"*. Proprietà nascoste e tema usano solo CSS.
- **Manutenzione automatica**: gira al massimo una volta a settimana a Obsidian inattivo e rimuove solo proprietà vuote o predefinite scritte da Ambraia (`icon`, `banner`, `banner_y: 50`, blocchi frontmatter vuoti) e vecchi riferimenti a file eliminati.
- **Codice aperto e trasparenza AI**: sorgente completo non offuscato in questo repository. L'AI è disattivata di default, chiede conferma prima di modificare le note e contrassegna gli output generati/assistiti (`ai-generated` / `ai-assisted`, art. 50 AI Act).

<details>
<summary>Limiti noti</summary>

- **Copertura test**: verificato con suite automatizzata Vitest (incluse emulazioni di Google Drive, Dropbox, OneDrive e pCloud); segnala eventuali anomalie reali tramite GitHub Issues.
- **Link condivisi**: almeno un dispositivo del vault deve avere Obsidian aperto (su telefono, in primo piano) per rispondere alle aperture/modifiche. Il relay gratuito `ntfy.sh` consente circa 250 messaggi/giorno per dispositivo (~120 aperture/giorno totali), note fino a ~1,4 MB e sessioni di modifica fino a 12 ore.
- **Ricerca web e cartelle locali**: le fonti gratuite senza chiave (DuckDuckGo Instant Answers + Wikipedia) coprono fatti e definizioni, non una ricerca web completa; MEGA e Proton Drive funzionano solo su desktop.
- **Traduzioni**: le lingue diverse dall'italiano sono state tradotte automaticamente e riviste solo in parte.

</details>

---

## Licenza

[GPL-3.0](LICENSE) — vedi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [LEGAL.md](LEGAL.md#italiano), [PRIVACY.md](PRIVACY.md#italiano) e [SECURITY.md](SECURITY.md#italiano). Progetto indipendente, non affiliato né approvato da Obsidian o dai servizi menzionati.
