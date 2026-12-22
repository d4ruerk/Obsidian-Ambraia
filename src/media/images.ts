/**
 * Centralized image extension definitions & helpers used across Ambraia
 * (editor embeds, database galleries, covers, icons, and optimization).
 */
export const IMAGE_EXT = [
	'png',
	'jpg',
	'jpeg',
	'gif',
	'webp',
	'avif',
	'jxl',
	'svg',
	'bmp',
	'heic',
	'heif',
	'tif',
	'tiff',
] as const;

export const IMAGE_EXT_SET: ReadonlySet<string> = new Set(IMAGE_EXT);
export const IMAGE_EXT_RE_SOURCE = IMAGE_EXT.join('|');
export const IMAGE_FILE_RE = new RegExp(`\\.(${IMAGE_EXT_RE_SOURCE})$`, 'i');

export function isImageExt(ext: string): boolean {
	return IMAGE_EXT_SET.has(ext.toLowerCase().replace(/^\./, ''));
}

export function isImagePath(path: string): boolean {
	const clean = path.split(/[?#]/)[0];
	return IMAGE_FILE_RE.test(clean);
}

export function mimeForImageExt(ext: string): string {
	switch (ext.toLowerCase().replace(/^\./, '')) {
		case 'png':
			return 'image/png';
		case 'jpg':
		case 'jpeg':
			return 'image/jpeg';
		case 'gif':
			return 'image/gif';
		case 'webp':
			return 'image/webp';
		case 'avif':
			return 'image/avif';
		case 'jxl':
			return 'image/jxl';
		case 'svg':
			return 'image/svg+xml';
		case 'bmp':
			return 'image/bmp';
		case 'heic':
			return 'image/heic';
		case 'heif':
			return 'image/heif';
		case 'tif':
		case 'tiff':
			return 'image/tiff';
		default:
			return 'application/octet-stream';
	}
}

export function extFromContentType(ct: string): string {
	const t = ct.split(';')[0].trim().toLowerCase();
	if (t.includes('jxl')) return 'jxl';
	if (t.includes('avif')) return 'avif';
	if (t.includes('webp')) return 'webp';
	if (t.includes('png')) return 'png';
	if (t.includes('gif')) return 'gif';
	if (t.includes('svg')) return 'svg';
	if (t.includes('bmp')) return 'bmp';
	if (t.includes('heic')) return 'heic';
	if (t.includes('heif')) return 'heif';
	if (t.includes('tiff')) return 'tiff';
	return 'jpg';
}
