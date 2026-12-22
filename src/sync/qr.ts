/**
 * Minimal, dependency-free QR Code (Byte mode, ECC Level L, Versions 1-14) SVG renderer.
 * Follows ISO/IEC 18004 (MSB-first format info, 4-module quiet zone) using CSS classes/attributes only.
 */

const EC_CODEWORDS_L = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30];
const NUM_BLOCKS_L = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4];
const TOTAL_CODEWORDS = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581];
const ALIGNMENT_POS: number[][] = [
	[],
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[6, 22, 38],
	[6, 24, 42],
	[6, 26, 46],
	[6, 28, 50],
	[6, 30, 54],
	[6, 32, 58],
	[6, 34, 62],
	[6, 26, 46, 66],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
	let x = 1;
	for (let i = 0; i < 255; i++) {
		GF_EXP[i] = x;
		GF_EXP[i + 255] = x;
		GF_LOG[x] = i;
		x <<= 1;
		if (x & 0x100) x ^= 0x11d;
	}
})();

function gfMul(a: number, b: number): number {
	return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree: number): Uint8Array {
	let poly = new Uint8Array([1]);
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(poly.length + 1);
		const factor = GF_EXP[i];
		for (let j = 0; j < poly.length; j++) {
			next[j] ^= poly[j];
			next[j + 1] ^= gfMul(poly[j], factor);
		}
		poly = next;
	}
	return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
	const gen = rsGenerator(ecLen);
	const res = new Uint8Array(ecLen);
	for (const b of data) {
		const factor = b ^ res[0];
		res.copyWithin(0, 1);
		res[ecLen - 1] = 0;
		for (let j = 0; j < ecLen; j++) res[j] ^= gfMul(gen[j + 1], factor);
	}
	return res;
}

function bchFormat(val: number): number {
	let d = val << 10;
	while (d >= 1 << 10) {
		const shift = Math.floor(Math.log2(d)) - 10;
		d ^= 0x537 << shift;
	}
	return ((val << 10) | d) ^ 0x5412;
}

function bchVersion(ver: number): number {
	let d = ver << 12;
	while (d >= 1 << 12) {
		const shift = Math.floor(Math.log2(d)) - 12;
		d ^= 0x1f25 << shift;
	}
	return (ver << 12) | d;
}

export function encodeQrMatrix(text: string): boolean[][] {
	const bytes = new TextEncoder().encode(text);
	let ver = 1;
	for (; ver <= 14; ver++) {
		const dataBytes = TOTAL_CODEWORDS[ver] - EC_CODEWORDS_L[ver] * NUM_BLOCKS_L[ver];
		const headerBytes = ver < 10 ? 2 : 3; // 4-bit mode + 8/16-bit len + 4-bit terminator
		if (bytes.length + headerBytes <= dataBytes) break;
	}
	if (ver > 14) throw new Error(`QR payload too large (${bytes.length} bytes, max version 14)`);

	const totalCw = TOTAL_CODEWORDS[ver];
	const ecPerBlock = EC_CODEWORDS_L[ver];
	const blocks = NUM_BLOCKS_L[ver];
	const dataCwCount = totalCw - ecPerBlock * blocks;

	// Build bit stream (Byte mode 0100)
	const bits: number[] = [];
	const pushBits = (val: number, len: number) => {
		for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
	};
	pushBits(0b0100, 4);
	pushBits(bytes.length, ver < 10 ? 8 : 16);
	for (const b of bytes) pushBits(b, 8);
	for (let i = 0; i < 4 && bits.length < dataCwCount * 8; i++) bits.push(0);
	while (bits.length % 8 !== 0) bits.push(0);

	const dataCw = new Uint8Array(dataCwCount);
	for (let i = 0; i < bits.length / 8; i++) {
		let v = 0;
		for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
		dataCw[i] = v;
	}
	for (let i = bits.length / 8, k = 0; i < dataCwCount; i++, k++) {
		dataCw[i] = k % 2 === 0 ? 0xec : 0x11;
	}

	// Split into blocks & compute ECC
	const shortBlockLen = Math.floor(dataCwCount / blocks);
	const longBlocks = dataCwCount % blocks;
	const dataBlocks: Uint8Array[] = [];
	const ecBlocks: Uint8Array[] = [];
	let off = 0;
	for (let b = 0; b < blocks; b++) {
		const len = shortBlockLen + (b >= blocks - longBlocks ? 1 : 0);
		const slice = dataCw.subarray(off, off + len);
		off += len;
		dataBlocks.push(slice);
		ecBlocks.push(rsRemainder(slice, ecPerBlock));
	}

	const interleaved: number[] = [];
	const maxDataLen = shortBlockLen + (longBlocks > 0 ? 1 : 0);
	for (let i = 0; i < maxDataLen; i++) {
		for (const blk of dataBlocks) if (i < blk.length) interleaved.push(blk[i]);
	}
	for (let i = 0; i < ecPerBlock; i++) {
		for (const blk of ecBlocks) interleaved.push(blk[i]);
	}

	const size = ver * 4 + 17;
	const mat: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(-1));
	const reserved: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

	const setFunc = (r: number, c: number, dark: boolean) => {
		mat[r][c] = dark ? 1 : 0;
		reserved[r][c] = true;
	};

	const drawFinder = (r0: number, c0: number) => {
		for (let dr = -1; dr <= 7; dr++) {
			for (let dc = -1; dc <= 7; dc++) {
				const r = r0 + dr;
				const c = c0 + dc;
				if (r < 0 || r >= size || c < 0 || c >= size) continue;
				const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
				const dark =
					inBox &&
					(dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
				setFunc(r, c, dark);
			}
		}
	};

	drawFinder(0, 0);
	drawFinder(0, size - 7);
	drawFinder(size - 7, 0);

	const align = ALIGNMENT_POS[ver];
	for (const ar of align) {
		for (const ac of align) {
			if (reserved[ar][ac]) continue;
			for (let dr = -2; dr <= 2; dr++) {
				for (let dc = -2; dc <= 2; dc++) {
					const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
					setFunc(ar + dr, ac + dc, dark);
				}
			}
		}
	}

	for (let i = 8; i < size - 8; i++) {
		setFunc(6, i, i % 2 === 0);
		setFunc(i, 6, i % 2 === 0);
	}
	setFunc(size - 8, 8, true);

	// Reserve format info
	for (let i = 0; i < 9; i++) {
		if (i !== 6) {
			reserved[8][i] = true;
			reserved[i][8] = true;
		}
	}
	for (let i = 0; i < 8; i++) {
		reserved[8][size - 1 - i] = true;
		reserved[size - 1 - i][8] = true;
	}

	if (ver >= 7) {
		const vBits = bchVersion(ver);
		for (let i = 0; i < 18; i++) {
			const dark = ((vBits >>> i) & 1) === 1;
			const r = Math.floor(i / 3);
			const c = size - 11 + (i % 3);
			setFunc(r, c, dark);
			setFunc(c, r, dark);
		}
	}

	// Place data bits (zig-zag upward/downward)
	let bitIdx = 0;
	const totalBits = interleaved.length * 8;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		const upward = ((size - 1 - right) & 2) === 0;
		for (let step = 0; step < size; step++) {
			const r = upward ? size - 1 - step : step;
			for (let k = 0; k < 2; k++) {
				const c = right - k;
				if (reserved[r][c]) continue;
				const bit = bitIdx < totalBits ? (interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
				bitIdx++;
				mat[r][c] = bit;
			}
		}
	}

	// Evaluate 8 masks (pick mask 0..7 minimizing penalty)
	let bestMask = 0;
	let bestScore = Infinity;
	for (let mask = 0; mask < 8; mask++) {
		const test = applyMask(mat, reserved, mask);
		writeFormat(test, 0b01, mask); // EC Level L = 01
		const s = penalty(test);
		if (s < bestScore) {
			bestScore = s;
			bestMask = mask;
		}
	}

	const finalMat = applyMask(mat, reserved, bestMask);
	writeFormat(finalMat, 0b01, bestMask);
	return finalMat.map((row) => row.map((v) => v === 1));
}

function maskBit(mask: number, r: number, c: number): boolean {
	switch (mask) {
		case 0: return (r + c) % 2 === 0;
		case 1: return r % 2 === 0;
		case 2: return c % 3 === 0;
		case 3: return (r + c) % 3 === 0;
		case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
		case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
		case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
		default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
	}
}

function applyMask(mat: number[][], reserved: boolean[][], mask: number): number[][] {
	return mat.map((row, r) =>
		row.map((v, c) => (reserved[r][c] ? v : maskBit(mask, r, c) ? v ^ 1 : v)),
	);
}

function writeFormat(mat: number[][], ecBits: number, mask: number) {
	const size = mat.length;
	const fmt = bchFormat((ecBits << 3) | mask);
	const bit = (k: number) => ((fmt >>> k) & 1) === 1 ? 1 : 0;

	// ISO/IEC 18004 Section 7.9.1: b14 (MSB) -> b0 (LSB)
	const tlRowCols = [0, 1, 2, 3, 4, 5, 7, 8];
	for (let i = 0; i < tlRowCols.length; i++) mat[8][tlRowCols[i]] = bit(14 - i);
	const tlColRows = [7, 5, 4, 3, 2, 1, 0];
	for (let i = 0; i < tlColRows.length; i++) mat[tlColRows[i]][8] = bit(6 - i);

	for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = bit(14 - i);
	for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = bit(7 - i);
}

function penalty(mat: number[][]): number {
	const n = mat.length;
	let score = 0;
	for (let r = 0; r < n; r++) {
		let run = 1;
		for (let c = 1; c < n; c++) {
			if (mat[r][c] === mat[r][c - 1]) {
				run++;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (let c = 0; c < n; c++) {
		let run = 1;
		for (let r = 1; r < n; r++) {
			if (mat[r][c] === mat[r - 1][c]) {
				run++;
				if (run === 5) score += 3;
				else if (run > 5) score += 1;
			} else run = 1;
		}
	}
	for (let r = 0; r < n - 1; r++) {
		for (let c = 0; c < n - 1; c++) {
			const v = mat[r][c];
			if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
		}
	}
	// ISO/IEC 18004 Rule 3: finder-like patterns (1:1:3:1:1 with 4 light modules on either side)
	const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
	const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
	const matchAt = (arr: number[], start: number, pat: number[]) => pat.every((v, k) => arr[start + k] === v);
	for (let r = 0; r < n; r++) {
		for (let c = 0; c <= n - 11; c++) {
			if (matchAt(mat[r], c, p1) || matchAt(mat[r], c, p2)) score += 40;
		}
	}
	for (let c = 0; c < n; c++) {
		const col = mat.map((row) => row[c]);
		for (let r = 0; r <= n - 11; r++) {
			if (matchAt(col, r, p1) || matchAt(col, r, p2)) score += 40;
		}
	}
	// ISO/IEC 18004 Rule 4: balance of dark vs light modules
	let dark = 0;
	for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (mat[r][c]) dark++;
	const pct = (dark * 100) / (n * n);
	const prev5 = Math.floor(pct / 5) * 5;
	const next5 = Math.ceil(pct / 5) * 5;
	score += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;
	return score;
}

/** Builds an inline SVG element representing the QR code (with quiet zone). */
export function renderQrSvg(text: string, sizePx = 200): SVGSVGElement {
	const mat = encodeQrMatrix(text);
	const n = mat.length;
	const pad = 4;
	const vb = n + pad * 2;
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', `0 0 ${vb} ${vb}`);
	svg.setAttribute('width', String(sizePx));
	svg.setAttribute('height', String(sizePx));
	svg.setAttribute('class', 'ambraia-qr-svg');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', 'QR Code');

	const bg = document.createElementNS(ns, 'rect');
	bg.setAttribute('x', '0');
	bg.setAttribute('y', '0');
	bg.setAttribute('width', String(vb));
	bg.setAttribute('height', String(vb));
	bg.setAttribute('fill', '#ffffff');
	svg.appendChild(bg);

	let d = '';
	for (let r = 0; r < n; r++) {
		for (let c = 0; c < n; c++) {
			if (mat[r][c]) d += `M${c + pad},${r + pad}h1v1h-1z`;
		}
	}
	const path = document.createElementNS(ns, 'path');
	path.setAttribute('d', d);
	path.setAttribute('fill', '#000000');
	svg.appendChild(path);
	return svg;
}
