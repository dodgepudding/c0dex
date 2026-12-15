export type PreviewImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

/** Inspect file signatures, not extensions supplied by callers. */
export function previewImageMime(bytes: Uint8Array): PreviewImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export function safeInlineImageData(value: unknown, mimeType: unknown): string | null {
  if (typeof value !== 'string' || typeof mimeType !== 'string' || !['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) return null;
  if (value.length > 21_000_000 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) return null;
  return `data:${mimeType};base64,${value}`;
}

export function safeImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length <= 21_000_000 && /^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/i.test(value)) return value;
  if (value.length > 8192) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Repair common model output that wraps a base64 Markdown image URL onto new lines. */
export function normalizeInlineBase64ImageMarkdown(value: string): string {
  return value.replace(/(!\[[^\]\r\n]*\])\s*\(\s*(data:image\/(?:jpeg|png|webp);base64,)([a-zA-Z0-9+/=\s]+?)\s*\)/gi,
    (_match, label: string, prefix: string, payload: string) => `${label}(${prefix}${payload.replace(/\s+/g, '')})`);
}
