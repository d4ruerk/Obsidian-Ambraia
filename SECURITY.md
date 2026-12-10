# Security Policy — Ambraia

*English · [Italiano](#italiano)*

## Supported Versions

| Version | Supported |
|---|---|
| `1.1.x` | Yes |
| `< 1.1.0` | No |

## Security Architecture (v2)

- **Vault & Cloud Sync Encryption**: Authenticated `XChaCha20-Poly1305` inside `ABX2` binary envelopes with Padmé length padding, `HKDF-SHA-512` subkeys, `Argon2id` (64 MiB memory, executed in an isolated Web Worker), key-committing keyfiles (`.ambraia-vault.json`), and an irreversible binary protection ratchet (no downgrade to plaintext once enabled).
- **Opaque Cloud Layout (VFS)**: Notes and folders are stored under randomized bucket and blob identifiers (`d_*`, `m_*`, `*.abx`) with encrypted snapshots and Lamport-clocked append-only deltas.
- **1-Click Pairing Links (`#v2`)**: 5-minute TTL, single-use after verified AEAD `HELLO` decryption (preventing unauthenticated DoS ticket exhaustion), max 5 unlock attempts before in-memory key wipe, ephemeral `linkKey` kept exclusively in the URI `#` fragment and scrubbed immediately by the static `docs/pair/` launcher.
- **Device Registry**: `XChaCha20-Poly1305` + `HMAC-SHA-512` authenticated introductions and removals without elliptic curves.
- **Local Secret Hygiene**: Credentials, data encryption keys, and circle keys are stored exclusively in Obsidian's `secretStorage` (OS keychain), never in `data.json` or `localStorage`.

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately using GitHub **Private Vulnerability Reporting** on [github.com/d4ruerk/Obsidian-Ambraia/security/advisories](https://github.com/d4ruerk/Obsidian-Ambraia/security/advisories) (or if unavailable, open a minimal issue at [github.com/d4ruerk/Obsidian-Ambraia/issues](https://github.com/d4ruerk/Obsidian-Ambraia/issues) asking for a private contact without posting exploit details, OAuth tokens, keys, or personal data).

Ambraia is maintained on a voluntary open-source basis (EU Cyber Resilience Act, Reg. (EU) 2024/2847, recitals 15–19). Confirmed reports will be reviewed promptly and disclosed once a fix is available. See also [PRIVACY.md](PRIVACY.md) and [LEGAL.md](LEGAL.md).

---

<a id="italiano"></a>
# Politica di Sicurezza — Ambraia (italiano)

## Versioni supportate

| Versione | Supporto |
|---|---|
| `1.1.x` | Sì |
| `< 1.1.0` | No |

## Architettura di sicurezza (v2)

- **Cifratura vault e cloud**: `XChaCha20-Poly1305` autenticato nel formato binario `ABX2` con padding Padmé sulle dimensioni, sottochiavi `HKDF-SHA-512`, `Argon2id` (64 MiB eseguito in Web Worker dedicato), file della chiave con key commitment (`.ambraia-vault.json`) e blocco irreversibile della protezione (nessun downgrade ai file in chiaro).
- **Layout opaco sul cloud (VFS)**: note e cartelle usano bucket e blob dai nomi casuali (`d_*`, `m_*`, `*.abx`) con snapshot e delta cifrati dotati di orologi di Lamport.
- **Link di collegamento monouso (5 minuti)**: validità massima 300 secondi, utilizzo singolo solo dopo decifrazione `HELLO` autenticata (protezione anti-DoS), massimo 5 tentativi prima dell'azzeramento in RAM, `linkKey` confinata dopo `#` e rimossa subito dall'URL dalla pagina statica `docs/pair/`.
- **Registro dispositivi**: `XChaCha20-Poly1305` e `HMAC-SHA-512` senza curve ellittiche.
- **Igiene dei segreti**: credenziali e chiavi risiedono esclusivamente in `secretStorage` (portachiavi di sistema), mai in `data.json` né in `localStorage`.

## Segnalazione di vulnerabilità

Segnala eventuali vulnerabilità in modo riservato tramite **Private Vulnerability Reporting** su [github.com/d4ruerk/Obsidian-Ambraia/security/advisories](https://github.com/d4ruerk/Obsidian-Ambraia/security/advisories) (oppure apri una issue minima su [github.com/d4ruerk/Obsidian-Ambraia/issues](https://github.com/d4ruerk/Obsidian-Ambraia/issues) richiedendo un contatto privato, senza includere exploit, token OAuth, chiavi o dati personali).

Ambraia è software libero mantenuto su base volontaria senza fini commerciali (Cyber Resilience Act, Reg. UE 2024/2847, considerando 15–19). Vedi anche [PRIVACY.md](PRIVACY.md#italiano) e [LEGAL.md](LEGAL.md#italiano).
