/**
 * Lightweight native JPEG XL (.jxl) capability probe + LRU Object URL cache.
 * Zero WASM overhead: leverages native browser/WebView decoding when available
 * (e.g. Safari/WebKit, modern Chromium) and cleanly revokes Object URLs on eviction
 * and plugin unload to avoid memory leaks on mobile.
 */
const MAX_JXL_CACHE = 60;

// Minimal valid 1x1 lossless JPEG XL codestream probe
const JXL_1X1_DATA_URL = 'data:image/jxl;base64,/woIELASCAgQAFwASxLFgkWA';

let nativeSupportPromise: Promise<boolean> | null = null;

export function supportsNativeJxl(): Promise<boolean> {
	if (nativeSupportPromise) return nativeSupportPromise;
	nativeSupportPromise = new Promise<boolean>((resolve) => {
		if (typeof Image === 'undefined') {
			resolve(false);
			return;
		}
		const img = new Image();
		const timer = window.setTimeout(() => resolve(false), 1500);
		img.onload = () => {
			window.clearTimeout(timer);
			resolve(img.width > 0 && img.height > 0);
		};
		img.onerror = () => {
			window.clearTimeout(timer);
			resolve(false);
		};
		img.src = JXL_1X1_DATA_URL;
	});
	return nativeSupportPromise;
}

export class JxlUrlCache {
	private map = new Map<string, string>();
	constructor(private max = MAX_JXL_CACHE) {}

	get size(): number {
		return this.map.size;
	}

	get(key: string): string | undefined {
		const val = this.map.get(key);
		if (val === undefined) return undefined;
		// Refresh LRU recency
		this.map.delete(key);
		this.map.set(key, val);
		return val;
	}

	set(key: string, url: string): void {
		const prev = this.map.get(key);
		if (prev && prev !== url) {
			this.revoke(prev);
			this.map.delete(key);
		}
		this.map.set(key, url);
		while (this.map.size > this.max) {
			const oldest = this.map.keys().next().value;
			if (oldest === undefined) break;
			const oldUrl = this.map.get(oldest);
			this.map.delete(oldest);
			if (oldUrl) this.revoke(oldUrl);
		}
	}

	delete(key: string): void {
		const val = this.map.get(key);
		if (val) {
			this.revoke(val);
			this.map.delete(key);
		}
	}

	clear(): void {
		for (const url of this.map.values()) this.revoke(url);
		this.map.clear();
	}

	private revoke(url: string): void {
		try {
			if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
				URL.revokeObjectURL(url);
			}
		} catch {
			/* ignore */
		}
	}
}

export const jxlCache = new JxlUrlCache();
