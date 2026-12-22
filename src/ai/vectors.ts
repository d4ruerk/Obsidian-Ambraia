import type { VectorStoreData } from './retrieval';

/**
 * Compact on-disk form of the embedding index: each vector is quantised to 8 bits
 * (with its own scale) and stored as base64, about 15× smaller than JSON numbers.
 * Cosine similarity is practically unchanged by this quantisation.
 */
export interface PackedStore {
	v: 2;
	model: string;
	files: Record<string, { mtime: number; q: string[]; s: number[] }>;
}

function b64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

function unb64(s: string): Uint8Array {
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export function packVectors(d: VectorStoreData): PackedStore {
	const files: PackedStore['files'] = {};
	for (const [path, f] of Object.entries(d.files)) {
		const q: string[] = [];
		const sc: number[] = [];
		let valid = true;
		for (const v of f.vectors) {
			if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) {
				valid = false;
				break;
			}
			let max = 0;
			for (const x of v) max = Math.max(max, Math.abs(x));
			if (max === 0) {
				valid = false;
				break;
			}
			const scale = max / 127;
			const bytes = new Int8Array(v.length);
			for (let i = 0; i < v.length; i++) bytes[i] = Math.max(-127, Math.min(127, Math.round(v[i] / scale)));
			q.push(b64(new Uint8Array(bytes.buffer)));
			sc.push(Number(scale.toPrecision(6)));
		}
		if (valid && q.length) files[path] = { mtime: f.mtime, q, s: sc };
	}
	return { v: 2, model: d.model, files };
}

/** Accepts both the packed form and the plain JSON of older versions with schema validation (#104). */
export function unpackVectors(raw: unknown): VectorStoreData | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Partial<PackedStore> & Partial<VectorStoreData>;
	if (typeof r.model !== 'string' || !r.files || typeof r.files !== 'object') return null;
	if (r.v !== 2) {
		const files: VectorStoreData['files'] = {};
		for (const [path, f] of Object.entries(r.files)) {
			if (!f || typeof f !== 'object' || typeof f.mtime !== 'number' || !Array.isArray(f.vectors)) continue;
			const vectors = f.vectors.filter((v): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)));
			if (vectors.length) files[path] = { mtime: f.mtime, vectors };
		}
		return { model: r.model, files };
	}
	const files: VectorStoreData['files'] = {};
	for (const [path, f] of Object.entries(r.files)) {
		if (!f || typeof f !== 'object' || typeof f.mtime !== 'number' || !Array.isArray(f.q) || !Array.isArray(f.s) || f.q.length !== f.s.length) continue;
		const vectors: number[][] = [];
		let valid = true;
		for (let i = 0; i < f.q.length; i++) {
			const b = f.q[i];
			const scale = f.s[i];
			if (typeof b !== 'string' || typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
				valid = false;
				break;
			}
			try {
				const bytes = new Int8Array(unb64(b).buffer);
				vectors.push(Array.from(bytes, (x) => x * scale));
			} catch {
				valid = false;
				break;
			}
		}
		if (valid && vectors.length) files[path] = { mtime: f.mtime, vectors };
	}
	return { model: r.model, files };
}
