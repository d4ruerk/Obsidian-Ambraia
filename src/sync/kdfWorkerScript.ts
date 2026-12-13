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
		const out = argon2id(password, salt, { m, t, p, dkLen });
		password.fill(0);
		const copy = new Uint8Array(out);
		out.fill(0);
		ctx.postMessage({ id, ok: true, key: copy }, [copy.buffer]);
	} catch (e) {
		password.fill(0);
		ctx.postMessage({ id, ok: false, error: (e as Error)?.message ?? String(e) });
	}
};
