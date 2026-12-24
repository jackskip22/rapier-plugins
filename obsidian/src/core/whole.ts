import {heicItems} from '../../images/jxl/v7/heic-items.mjs';
import {isPng, pngWhole} from './png.js';
import {vp8lLeft} from './vp8l.js';

const u32le = (b: Uint8Array, at: number) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24) >>> 0;
const u32be = (b: Uint8Array, at: number) => (b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]) >>> 0;
const name = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

function heic(b: Uint8Array): Uint8Array[] | null {
  const items = name(b, 4) === 'ftyp' ? heicItems(b) : null, parts: Uint8Array[] = [];
  for (const [id, kind] of items?.kinds ?? []) {
    if (kind !== 'picture') continue;
    const own = items!.partsOf(id);
    if (!own) return null;
    parts.push(...own);
  }
  return parts;
}

function coded(b: Uint8Array): Uint8Array[] | null {
  if (b.length < 16) return null;
  if (name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP') return webp(b);
  if (u32be(b, 0) === 0x1a45dfa3) return matroska(b);
  const media = boxes(b), pictures = heic(b);
  return media && pictures && (pictures.length ? pictures : media);
}

function webp(b: Uint8Array): Uint8Array[] | null {
  const end = 8 + u32le(b, 4), parts: Uint8Array[] = [];
  if (end > b.length) return null;
  let at = 12;
  while (at + 8 <= end) {
    const body = at + 8, next = body + u32le(b, at + 4);
    if (next > end) return null;
    if (['VP8 ', 'VP8L', 'ALPH', 'ANMF'].includes(name(b, at))) parts.push(b.subarray(body, next));
    at = next + (next & 1);
  }
  return parts;
}

const PADDING = 8;

function lossless(b: Uint8Array, from = 12, end = 8 + u32le(b, 4)): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let at = from; at + 8 <= end;) {
    const body = at + 8, next = body + u32le(b, at + 4), kind = name(b, at);
    if (kind === 'VP8L') parts.push(b.subarray(body, next));
    if (kind === 'ANMF') parts.push(...lossless(b, body + 16, next));
    at = next + (next & 1);
  }
  return parts;
}

function boxes(b: Uint8Array): Uint8Array[] | null {
  const parts: Uint8Array[] = [];
  let at = 0, told = false;
  while (at + 8 <= b.length) {
    const type = name(b, at + 4), large = u32be(b, at) === 1;
    const size = large && at + 16 <= b.length ? u32be(b, at + 8) * 2 ** 32 + u32be(b, at + 12) : u32be(b, at);
    if (size < 8 || at + size > b.length) return null;
    if (type === 'mdat') parts.push(b.subarray(at + (large ? 16 : 8), at + size));
    told ||= type === 'moov' || type === 'meta';
    at += size;
  }
  return at === b.length && told ? parts : null;
}

function matroska(b: Uint8Array): Uint8Array[] | null {
  const lengthAt = (at: number): {length: number; next: number} => {
    const bytes = Math.clz32(b[at]) - 23;
    if (bytes > 8 || at + bytes > b.length) return {length: NaN, next: at};
    let length = b[at] & (0xff >> bytes), unknown = length === 0xff >> bytes;
    for (let i = 1; i < bytes; i++) { length = length * 256 + b[at + i]; unknown &&= b[at + i] === 0xff; }
    return {length: unknown ? NaN : length, next: at + bytes};
  };
  const head = lengthAt(4), segment = head.next + head.length;
  if (!(segment + 12 <= b.length) || u32be(b, segment) !== 0x18538067) return null;
  const {length: stated, next} = lengthAt(segment + 4), end = Number.isNaN(stated) ? b.length : next + stated, parts: Uint8Array[] = [];
  if (end > b.length) return null;
  let at = next;
  while (at < end) {
    const idBytes = Math.clz32(b[at]) - 23;
    if (idBytes > 4) return null;
    let id = 0;
    for (let i = 0; i < idBytes; i++) id = id * 256 + b[at + i];
    const {length, next: body} = lengthAt(at + idBytes);
    if (body === at + idBytes || (Number.isNaN(length) ? id !== 0x1f43b675 : body + length > end)) return null;
    if (id === 0xa3 || id === 0xa1) parts.push(b.subarray(body, body + length));
    at = id === 0x1f43b675 || id === 0xa0 ? body : body + length;
  }
  return parts;
}

const SECTOR = 512;
function hasHole(b: Uint8Array): boolean {
  for (let at = SECTOR - 1; at < b.length; at += SECTOR) {
    if (b[at] !== 0) continue;
    let from = at, to = at + 1;
    while (from > 0 && b[from - 1] === 0) from--;
    while (to < b.length && b[to] === 0) to++;
    if (to - from >= SECTOR) return true;
  }
  return false;
}

export function sourceWhole(b: Uint8Array): boolean {
  if (pngWhole(b) || (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46)) return true;
  const parts = coded(b);
  return !!parts?.length && !parts.some(hasHole);
}

export function sourceBroken(b: Uint8Array): boolean {
  if (isPng(b)) return !pngWhole(b, true);
  if (b.length < 16) return false;
  if (name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP') return !webp(b) || lossless(b).some(part => (vp8lLeft(part) ?? PADDING) >= PADDING);
  if (name(b, 4) !== 'ftyp') return false;
  const pictures = heic(b);
  if (!pictures || pictures.some(hasHole)) return true;
  const seen = new Set<string>();
  for (let at = 0; !pictures.length && at + 8 <= b.length;) {
    const size = u32be(b, at) === 1 ? u32be(b, at + 8) * 2 ** 32 + u32be(b, at + 12) : u32be(b, at);
    if (size < 8) return false;
    if (at + size > b.length) return !(seen.has('meta') && seen.has('mdat'));
    seen.add(name(b, at + 4));
    at += size;
  }
  return false;
}
