# Legal notes — Ambraia

*English · [Italiano](#italiano)* — last updated: version 1.1.2. See also [PRIVACY.md](PRIVACY.md), [SECURITY.md](SECURITY.md), [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Who publishes it
Ambraia is free and open-source software by **d4ruerk**, published on GitHub at [github.com/d4ruerk/Obsidian-Ambraia](https://github.com/d4ruerk/Obsidian-Ambraia). It is developed and distributed without any commercial activity: no paid features, no sales, no data monetisation. Donations (Ko-fi) are voluntary gifts, unlock nothing and are not a purchase of goods or services (EU Cyber Resilience Act, Regulation (EU) 2024/2847, recitals 15–19).

## Licence and warranty
- Licence: **GPL-3.0** ([LICENSE](LICENSE)). Third-party components and their licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); licence notices are also kept at the top of the released `main.js`.
- The software is provided **"as is"**, without warranty of any kind, to the extent permitted by applicable law. Nothing here limits liability that cannot be excluded by law (e.g. for wilful misconduct or gross negligence, art. 1229 of the Italian Civil Code) or the mandatory rights of consumers (e.g. Italian Consumer Code, D.Lgs. 206/2005).
- **Keep your own backups.** Sync is not a backup. The encryption master key cannot be recovered by anyone: if you lose it, encrypted cloud copies stay unreadable.

## Obsidian developer policies
Ambraia follows the [Obsidian developer policies](https://docs.obsidian.md/Developer+policies): no telemetry, no ads, no obfuscated or closed code, no self-updating, network use and accounts disclosed in the [README](README.md#disclosures). It uses only Obsidian's public APIs (including `registerObsidianProtocolHandler` for `obsidian://ambraia-pair` user-initiated device pairing), keeps secrets solely in `secretStorage` (never `localStorage` or `data.json`), and discloses any Obsidian settings it changes in the README. Ambraia is an independent project, not affiliated with or endorsed by Obsidian (Dynalist Inc.).

## GitHub policies and acceptable use
The source repository and the static companion pages (`docs/share/` for shared notes and `docs/pair/` for device-pairing handoff on GitHub Pages) are hosted by GitHub, Inc. under the [GitHub Terms of Service](https://docs.github.com/site-policy/github-terms/github-terms-of-service), [Acceptable Use Policies](https://docs.github.com/site-policy/acceptable-use-policies/github-acceptable-use-policies) and [Privacy Statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement). GitHub Pages is strictly used to deliver client-side static assets; notes, keys, credentials and pairing records are never stored on GitHub. Both pages enforce strict CSP (`default-src 'none'`), `no-referrer`, and scrub URI `#` fragments immediately. The codebase embeds no API secrets, avoids abusive automated requests and declares an honest User-Agent (`Ambraia/1.1.2`). See [SECURITY.md](SECURITY.md) for vulnerability reporting.

## Artificial intelligence (EU AI Act, Regulation (EU) 2024/1689; Italian Law 132/2025)
- The assistant is **off by default** and runs on the provider you choose (or locally). Ambraia is not a general-purpose AI model provider; it is a tool that connects to models you select.
- **Transparency (art. 50(1))**: the chat is a separate view clearly labelled as an AI assistant.
- **Marking (art. 50(2))**: notes created by the AI get the property `ai-generated: true`, notes edited or completed with AI text get `ai-assisted: true`; saved chats are marked too. You can turn marking off, but if you **publish** AI-generated text on matters of public interest you must disclose it yourself (art. 50(4)).
- Answers may be wrong: check them. The agent never edits a note without your confirmation (unless you choose otherwise in the settings).
- Do not send other people's personal data or special categories of data to cloud AI providers; prefer a local model. Under Italian Law 132/2025 (art. 4) people under 14 need parental consent to use AI tools.

## Your content, copyright and shared links (EU DSA, Copyright Directive)
- You are responsible for what you sync, send to an AI provider or share with a link: share only content you have the right to distribute and respect the terms of the services you use (cloud, AI, ntfy relay, websites read by the AI web tools).
- **EU Digital Services Act (Reg. (EU) 2022/2065)**: Shared link decryption is local to the reader's browser; neither the plugin author nor the static hosting acts as an editorial publisher of encrypted user payloads.
- **EU Copyright Directive (Directive (EU) 2019/790)**: The AI retrieval features read public web pages only upon direct user instruction, respecting `robots.txt` and anti-scraping boundaries.

## Third-party services used by the AI web tools
Only official APIs are used, never scraping: Google Gemini API (Google Search grounding and YouTube video understanding, only with your own key, under the [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms); Gemini requires users to be 18 or older, and users in the EEA, Switzerland or UK must use **Paid Services** — Google Search Suggestions are shown under answers as those terms require), YouTube Data API v3 (only with your own key, under the [YouTube API Services Terms](https://developers.google.com/youtube/terms/api-services-terms-of-service)), YouTube and X oEmbed, DuckDuckGo Instant Answer API and the Wikipedia (MediaWiki) API. You use them under your own account and their terms; Ambraia is not affiliated with them. Wikipedia texts are under CC BY-SA.

## Trademarks (Italian Industrial Property Code, D.Lgs. 30/2005 art. 21)
All product names, logos and brands (Obsidian, Google Drive, Dropbox, Microsoft OneDrive, pCloud, MEGA, Proton Drive, OpenAI, Anthropic, Google Gemini, Mistral AI, Ollama, LM Studio, OpenRouter, DeepSeek, GitHub, ntfy, Ko-fi…) belong to their owners and are used only to identify the corresponding service in accordance with fair descriptive use (art. 21 D.Lgs. 30/2005); no affiliation or endorsement is implied. Service marks in the settings come from [Simple Icons](https://simpleicons.org) (CC0) and are drawn in one colour; OneDrive and pCloud are shown with generic cloud glyphs drawn for Ambraia, not their official logos. "Ambraia" is not a registered trademark.

## Fonts and images
Ambraia bundles and downloads **no fonts** and **no stock cover photos**: the "Standard", "Serif" and "Mono" options only reference fonts already installed on your system, emojis are standard Unicode text characters rendered by your OS, and interface icons are drawn by Obsidian's bundled Lucide icon set (ISC licence). Covers only offer local CSS gradients, user-uploaded images, or user-specified links.

## Encryption
Encryption software may be subject to import/export rules in some countries. The full source code is public (EU Regulation 2021/821, General Software Note).

---

<a id="italiano"></a>
# Note legali — Ambraia (italiano)

Vedi anche [PRIVACY.md](PRIVACY.md#italiano), [SECURITY.md](SECURITY.md#italiano), [LICENSE](LICENSE) e [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Chi lo pubblica
Ambraia è software libero e open source di **d4ruerk**, pubblicato su [GitHub](https://github.com/d4ruerk/Obsidian-Ambraia), sviluppato e distribuito senza attività commerciale: nessuna funzione a pagamento, vendita o monetizzazione dei dati. Le donazioni (Ko-fi) sono liberalità volontarie, non sbloccano nulla e non sono acquisti di beni o servizi (Cyber Resilience Act, Reg. UE 2024/2847, considerando 15–19).

## Licenza e garanzia
- Licenza **GPL-3.0** ([LICENSE](LICENSE)); componenti di terze parti in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Il software è fornito **«così com'è»**, senza garanzie, nei limiti consentiti dalla legge: restano salve le responsabilità non escludibili (dolo o colpa grave, art. 1229 c.c.) e i diritti inderogabili dei consumatori (Codice del consumo, D.Lgs. 206/2005).
- **Tieni sempre un backup**: la sincronizzazione non è un backup. La chiave principale della cifratura non è recuperabile da nessuno.

## Regole per gli sviluppatori di Obsidian
Ambraia rispetta le [regole per gli sviluppatori di Obsidian](https://docs.obsidian.md/Developer+policies): niente telemetria, pubblicità, codice chiuso od offuscato o aggiornamenti automatici; usa solo API pubbliche di Obsidian (incluso `registerObsidianProtocolHandler` per `obsidian://ambraia-pair` su azione dell'utente), conserva i segreti esclusivamente in `secretStorage` (mai in `localStorage` o `data.json`) e dichiara nel [README](README.it.md) uso della rete, account e impostazioni modificate. Progetto indipendente, non affiliato né approvato da Obsidian (Dynalist Inc.).

## GitHub e regole di utilizzo
Il codice sorgente e le pagine statiche su GitHub Pages (`docs/share/` per le note condivise e `docs/pair/` per il collegamento dispositivi) sono ospitati da GitHub, Inc. secondo i suoi [Termini di servizio](https://docs.github.com/site-policy/github-terms/github-terms-of-service), le [Politiche di uso accettabile](https://docs.github.com/site-policy/acceptable-use-policies/github-acceptable-use-policies) e l'[Informativa sulla privacy](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement). GitHub Pages serve solo file statici client-side con CSP restrittiva (`default-src 'none'`), `no-referrer` e rimozione immediata dei frammenti dopo `#`: su GitHub non vengono mai memorizzati testi di note, chiavi né credenziali. Il software non contiene credenziali incorporate, non esegue scraping abusivo e si identifica tramite `User-Agent: Ambraia/1.1.2`. Vedi [SECURITY.md](SECURITY.md#italiano) per segnalazioni di sicurezza.

## Intelligenza artificiale (Reg. UE 2024/1689 «AI Act»; Legge 132/2025)
- L'assistente è **spento di default** e usa il fornitore che scegli tu (o un modello locale).
- **Trasparenza (art. 50, par. 1)**: la chat è una vista separata, chiaramente indicata come assistente AI.
- **Marcatura (art. 50, par. 2)**: le note create dall'AI ricevono `ai-generated: true`, quelle modificate o completate con testo AI `ai-assisted: true`; anche le chat salvate sono marcate. Puoi disattivarla, ma se **pubblichi** testi generati dall'AI su questioni di interesse pubblico devi dichiararlo tu (art. 50, par. 4).
- Le risposte possono essere sbagliate: verificale. L'agente non modifica note senza conferma (salvo tua diversa scelta nelle impostazioni).
- Non inviare ai fornitori cloud dati personali di altri o categorie particolari di dati; preferisci un modello locale. Legge 132/2025, art. 4: sotto i 14 anni serve il consenso di chi esercita la responsabilità genitoriale. Google Gemini richiede comunque almeno 18 anni.

## Contenuti, diritto d'autore e link condivisi (DSA UE e Direttiva Copyright)
- Sei responsabile di ciò che sincronizzi, invii a un fornitore AI o condividi con un link: condividi solo ciò che hai diritto di diffondere e rispetta i termini dei servizi usati.
- **Digital Services Act (Reg. UE 2022/2065)**: La decifratura dei link condivisi avviene esclusivamente nel browser del lettore; né l'autore del plugin né l'hosting statico assumono un ruolo editoriale sui contenuti cifrati dell'utente.
- **Direttiva Copyright UE (Dir. 2019/790) e L. 633/1941**: Gli strumenti di lettura web dell'AI accedono alle risorse pubbliche solo su esplicita richiesta dell'utente, nel rispetto dei termini di accesso del web.

## Servizi di terzi usati dagli strumenti web dell'AI
Solo API ufficiali, mai scraping: Google Gemini API (Grounding with Google Search e lettura dei video YouTube, solo con una tua chiave, secondo i [termini aggiuntivi di Gemini API](https://ai.google.dev/gemini-api/terms); Gemini richiede almeno 18 anni e, per utenti nello Spazio economico europeo, in Svizzera o nel Regno Unito, solo **Paid Services** — i suggerimenti di ricerca Google vengono mostrati sotto le risposte come richiesto), YouTube Data API v3 (solo con una tua chiave, secondo i [termini dei servizi API di YouTube](https://developers.google.com/youtube/terms/api-services-terms-of-service)), oEmbed di YouTube e X, Instant Answer API di DuckDuckGo e API di Wikipedia (MediaWiki). Li usi con il tuo account e secondo le loro condizioni; Ambraia non è affiliato a questi servizi. I testi di Wikipedia sono in licenza CC BY-SA.

## Marchi (Codice della Proprietà Industriale, D.Lgs. 30/2005, art. 21)
Nomi, loghi e marchi citati appartengono ai rispettivi titolari e sono usati solo per identificare il servizio secondo correttezza e uso leale descrittivo (art. 21 D.Lgs. 30/2005), senza alcuna affiliazione o approvazione commerciale. I loghi dei servizi provengono da [Simple Icons](https://simpleicons.org) (CC0) e sono disegnati in un solo colore; OneDrive e pCloud usano simboli generici di nuvola disegnati per Ambraia, non i loghi ufficiali. «Ambraia» non è un marchio registrato.

## Caratteri e immagini
Ambraia **non include e non scarica font né foto di copertina di terze parti**: «Standard», «Serif» e «Mono» richiamano solo caratteri già installati nel sistema, le emoji sono normali caratteri testo Unicode resi dal sistema operativo e le icone dell'interfaccia usano il set Lucide integrato in Obsidian (licenza ISC). Le copertine offrono solo sfumature CSS locali, file caricati dall'utente o link inseriti manualmente.

## Cifratura
Il software di cifratura può essere soggetto a norme di import/export in alcuni Paesi; il codice sorgente completo è pubblico (Reg. UE 2021/821, nota generale sul software).
