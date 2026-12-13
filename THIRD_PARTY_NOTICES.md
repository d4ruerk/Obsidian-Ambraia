# Third-party notices

Ambraia's `main.js`, the reading page of shared links (`docs/share/viewer.js`), and the pairing launcher (`docs/pair/pair.js`) bundle parts of the following open-source libraries. Ambraia itself is licensed under the GNU General Public License v3.0 (GPL-3.0). No photos or fonts are bundled. Emojis are standard Unicode text characters rendered by your OS. The only bundled vector marks are the minimal service icons described below.

## @noble/ciphers and @noble/hashes

Used for end-to-end encryption v2 (`XChaCha20-Poly1305` with key commitment, `ABX2` binary format, Padmé padding), key derivation & authentication (`Argon2id` 64 MiB, `HKDF-SHA-512`, `HMAC-SHA-512` / `HMAC-SHA-256`), and read-only legacy v1 vault migration (`AES-GCM`, `AES-CTR + HMAC`, `PBKDF2`).

```
The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

Interface icons are drawn by Obsidian itself (Lucide icon set, ISC licence, shipped with Obsidian).

## Emojis

Emojis in the icon picker (`src/ui/emoji.ts`) are stored exclusively as standard Unicode text code points with Italian/English search keywords. No emoji artwork, SVGs or fonts are bundled: your operating system renders them natively.

## Simple Icons (service logos)

The SVG paths of a few service logos (Google Drive, Dropbox, MEGA, Proton, Anthropic, Google Gemini, Mistral AI, Ollama, LM Studio, OpenRouter, DeepSeek) come from [Simple Icons](https://github.com/simple-icons/simple-icons) v16, released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). CC0 covers the drawings only: the logos remain trademarks of their owners, are used only to identify the corresponding service and do not imply endorsement. All marks are drawn in a single colour inside Ambraia's own badge. Microsoft OneDrive and pCloud are shown with generic cloud glyphs drawn for Ambraia (a plain cloud and a cloud with a "p"): they are not the official logos of those services.
