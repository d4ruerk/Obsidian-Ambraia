import { argon2id } from '@noble/hashes/argon2.js';

interface KdfRequest {
	id: number;
	password: Uint8Array;
	salt: Uint8Array;
	m: number;
	t: number;
	p: number;
	dkLen: number;
}

const ctx = self as unknown as {
	onmessage: ((ev: MessageEvent<KdfRequest>) => void) | null;
	postMessage: (msg: unknown, transfer?: Transferable[]) => void;
};

ctx.onmessage = (ev: MessageEvent<KdfRequest>) => {
	const { id, password, salt, m, t, p, dkLen } = ev.data;
	try {
		if (
			!(password instanceof Uint8Array) ||
			!(salt instanceof Uint8Array) ||
			!Number.isInteger(m) || m < 8192 || m > 1048576 ||
			!Number.isInteger(t) || t < 1 || t > 10 ||
			!Number.isInteger(p) || p < 1 || p > 4 ||
			!Number.isInteger(dkLen) || dkLen < 16 || dkLen > 64
		) {
			throw new Error('Invalid Argon2id parameters');
		}
		const out = argon2id(password, salt, { m, t, p, dkLen });
		password.fill(0);
		const copy = new Uint8Array(out);
		out.fill(0);
		ctx.postMessage({ id, ok: true, key: copy }, [copy.buffer]);
	} catch (e) {
		if (password instanceof Uint8Array) password.fill(0);
		ctx.postMessage({ id, ok: false, error: (e as Error)?.message ?? String(e) });
	}
};
