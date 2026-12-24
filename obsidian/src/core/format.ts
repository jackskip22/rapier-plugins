export function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${Math.round(n / 1e3)} KB`;
  const mb = n / 1e6;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
export const pictures = (n: number) => `${n} picture${n === 1 ? '' : 's'}`;
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif'];
export const SHOWN_EXTENSIONS = ['jxl', 'heic', 'heif'];
export const isShown = (target: string): boolean => /\.(?:jxl|hei[cf])(?:[#?]|$)/i.test(target);
export const isHeicExt = (ext: string): boolean => /^hei[cf]$/i.test(ext);
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm', 'mkv'];
export const isVideoExt = (ext: string): boolean => VIDEO_EXTENSIONS.includes(ext.toLowerCase());
export type FormatKey = 'png' | 'jpeg' | 'webp' | 'gif' | 'heic' | 'mp4' | 'mov' | 'webm' | 'mkv';
export type FormatSelection = Record<FormatKey, boolean>;
export const FORMAT_GROUPS: ReadonlyArray<{label: string; items: ReadonlyArray<{key: FormatKey; label: string}>}> = [
  {label: 'Images', items: [
    {key: 'png', label: 'PNG'},
    {key: 'jpeg', label: 'JPEG'},
    {key: 'webp', label: 'WebP'},
    {key: 'gif', label: 'GIF'},
    {key: 'heic', label: 'HEIC'},
  ]},
  {label: 'Videos', items: [
    {key: 'mp4', label: 'MP4'},
    {key: 'mov', label: 'MOV'},
    {key: 'webm', label: 'WebM'},
    {key: 'mkv', label: 'MKV'},
  ]},
];
export const DEFAULT_FORMATS: FormatSelection = {
  png: true, jpeg: true, webp: true, gif: true, heic: true,
  mp4: false, mov: false, webm: false, mkv: false,
};
const EXT_TO_FORMAT: Readonly<Record<string, FormatKey>> = {
  png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', gif: 'gif', heic: 'heic', heif: 'heic',
  mp4: 'mp4', mov: 'mov', webm: 'webm', mkv: 'mkv',
};
export const formatOfExt = (ext: string): FormatKey | null => EXT_TO_FORMAT[ext.toLowerCase()] ?? null;
export function normalizeFormats(raw: unknown): FormatSelection {
  const out: FormatSelection = {...DEFAULT_FORMATS};
  if (!raw || typeof raw !== 'object') return out;
  const rec = raw as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_FORMATS) as FormatKey[]) {
    if (typeof rec[k] === 'boolean') out[k] = rec[k];
  }
  return out;
}
export const MAX_PIXELS = 64_000_000;
export const maxPixelsFor = (mobile: boolean): number => (mobile ? 24_000_000 : MAX_PIXELS);
export const ANIMATION_KEEP_BYTES = 64 * 1024 * 1024;
export const ANIMATION_KEEP_BYTES_MOBILE = 32 * 1024 * 1024;

export function jxlSize(b: Uint8Array): {width: number; height: number} | null {
  let cs: Uint8Array | null = null;
  if (b.length > 4 && b[0] === 0xff && b[1] === 0x0a) cs = b.subarray(2, Math.min(b.length, 66));
  else if (b.length > 12 && b[0] === 0 && b[1] === 0 && b[2] === 0 && b[3] === 12 && b[4] === 0x4a && b[5] === 0x58 && b[6] === 0x4c && b[7] === 0x20) {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (let pos = 12; pos + 8 <= b.length && got < 66;) {
      let sz = view.getUint32(pos, false), hdr = 8;
      const tag = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      if (sz === 1) {
        if (pos + 16 > b.length) break;
        sz = view.getUint32(pos + 8, false) * 4294967296 + view.getUint32(pos + 12, false);
        hdr = 16;
      } else if (sz === 0) sz = b.length - pos;
      if (sz < hdr || pos + sz > b.length) break;
      if (tag === 'jxlc' || (tag === 'jxlp' && sz > hdr + 4)) {
        const start = pos + hdr + (tag === 'jxlp' ? 4 : 0);
        const part = b.subarray(start, Math.min(pos + sz, start + 66 - got));
        chunks.push(part);
        got += part.length;
      }
      pos += sz;
    }
    if (got > 2) {
      const joined = chunks.length === 1 ? chunks[0] : (() => { const o = new Uint8Array(got); let p = 0; for (const c of chunks) { o.set(c, p); p += c.length; } return o; })();
      if (joined[0] === 0xff && joined[1] === 0x0a) cs = joined.subarray(2);
    }
  }
  if (!cs) return null;
  const stream = cs;
  let bit = 0;
  const read = (n: number): number => {
    if (bit + n > stream.length * 8) return -1;
    let v = 0;
    for (let i = 0; i < n; i++, bit++) v |= ((stream[bit >> 3] >> (bit & 7)) & 1) << i;
    return v >>> 0;
  };
  const dim = (div8: number): number => {
    if (div8) { const v = read(5); return v < 0 ? -1 : 8 * (1 + v); }
    const d = read(2);
    if (d < 0) return -1;
    const v = read([9, 13, 18, 30][d]);
    return v < 0 ? -1 : 1 + v;
  };
  const div8 = read(1);
  if (div8 < 0) return null;
  let height = dim(div8);
  const ratio = read(3);
  if (height <= 0 || ratio < 0) return null;
  const ratios = [[0, 0], [1, 1], [12, 10], [4, 3], [3, 2], [16, 9], [5, 4], [2, 1]];
  let width = ratio === 0 ? dim(div8) : Math.floor((height * ratios[ratio][0]) / ratios[ratio][1]);
  if (width <= 0) return null;
  if (read(1) === 0 && read(1) === 1 && read(3) >= 4) [width, height] = [height, width];
  return {width, height};
}
