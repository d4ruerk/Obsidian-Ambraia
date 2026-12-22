import { argon2idAsync } from '@noble/hashes/argon2.js';

declare const __AMBRAIA_KDF_WORKER__: string | undefined;

export interface Argon2Params {
	m: number;
	t: number;
	p: number;
	dkLen?: number;
}

let seq = 0;

/**
 * Runs Argon2id in an inline Blob Web Worker when available (keeps Obsidian's UI
 * responsive on both desktop and mobile), falling back to chunked `argon2idAsync`
 * in test environments (Vitest/JSDOM) or restricted WebViews.
 */
export async function deriveArgon2id(passwordBytes: Uint8Array, salt: Uint8Array, params: Argon2Params): Promise<Uint8Array> {
	const dkLen = params.dkLen ?? 32;
	const code = typeof __AMBRAIA_KDF_WORKER__ === 'string' ? __AMBRAIA_KDF_WORKER__ : '';
	if (code && typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
		let url = '';
		let worker: Worker | null = null;
		let workerStarted = false;
		try {
			const blob = new Blob([code], { type: 'application/javascript' });
			url = URL.createObjectURL(blob);
			worker = new Worker(url);
			const id = ++seq;
			const pwCopy = new Uint8Array(passwordBytes);
			const saltCopy = new Uint8Array(salt);
			const result = await new Promise<Uint8Array>((resolve, reject) => {
				const timer = window.setTimeout(() => reject(new Error('KDF worker timeout')), 45_000);
				const done = (fn: () => void) => {
					window.clearTimeout(timer);
					fn();
				};
				worker!.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; key?: Uint8Array; error?: string }>) => {
					if (!ev.data || ev.data.id !== id) return;
					done(() => {
						if (ev.data.ok && ev.data.key) resolve(new Uint8Array(ev.data.key));
						else reject(new Error(ev.data.error ?? 'KDF worker failed'));
					});
				};
				worker!.onerror = (err) => done(() => reject(new Error(err.message || 'KDF worker error')));
				worker!.onmessageerror = () => done(() => reject(new Error('KDF worker message error')));
				worker!.postMessage(
					{ id, password: pwCopy, salt: saltCopy, m: params.m, t: params.t, p: params.p, dkLen },
					[pwCopy.buffer, saltCopy.buffer],
				);
				workerStarted = true;
			});
			return result;
		} catch (e) {
			// Fall back to main-thread chunked execution only when Blob Worker cannot be created (e.g. CSP/test env) (#55).
			if (workerStarted && e instanceof Error && e.message === 'KDF worker timeout') throw e;
		} finally {
			try {
				worker?.terminate();
			} catch {
				/* ignore */
			}
			if (url) {
				try {
					URL.revokeObjectURL(url);
				} catch {
					/* ignore */
				}
			}
		}
	}
	return argon2idAsync(passwordBytes, salt, { m: params.m, t: params.t, p: params.p, dkLen, asyncTick: 10 });
}
