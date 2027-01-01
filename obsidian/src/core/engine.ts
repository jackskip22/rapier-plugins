import {pictureBroken, scanBroken} from '../../images/whole-picture.mjs';
import {encode as encodeAnimation} from 'jpegxl/animation';
import {configureDecoder as readJpegsWith, encode as encodeStill, variants, type Effort as MaxEffort} from 'jpegxl/max';
import {capture, type Effort} from 'jpegxl/capture-complete';
import {recompress, restore} from 'jpegxl/jpeg';
import {decode} from 'jpegxl/decode';
import {edit, header, inspect} from 'jpegxl/metadata';
import {clearlySmaller, EFFORT, STILL_EFFORT, effortOf} from '../../jxl/choices.mjs';
import {configureDecoder, verify} from 'jpegxl/verify';
import {carried, carry, holdsAll, partsOf, same} from './carry.js';
import {classify, type Look} from '../../jxl/classify.mjs';
import {formatOfExt, mimeOf, ANIMATION_KEEP_BYTES, ANIMATION_KEEP_BYTES_MOBILE, MAX_PIXELS, maxPixelsFor, isRawExt} from './format.js';
import {convertRaw as rawOf, verifyRaw} from './raw.js';
import {decodeHeic, heicRaster} from './heic.js';
import {isHeic} from '../../images/heic-head.mjs';
import {readBox, tag4} from '../../images/jxl/v7/heic-items.mjs';
import {pngChunk} from '../../images/png-write.mjs';
import {ApngBuilder, decodeApng, type AnimatedFrame, decodePng, encodePng, pngIcc, hasActl, isApng, isPng, type Animated, type Raster} from './png.js';

export {ANIMATION_KEEP_BYTES, ANIMATION_KEEP_BYTES_MOBILE, MAX_PIXELS, maxPixelsFor};

configureDecoder(decode, restore);
readJpegsWith(decode, null, recompress);

export type Mode = 'auto' | 'screenshot' | 'photo';
declare const __OBSIDIAN_DEFAULTS__: {effort: number; fidelity: {quality: number}; animation: {effort: number}};
const DEFAULTS = __OBSIDIAN_DEFAULTS__;
export interface ConvertOptions {mode: Mode; quality?: number; effort?: number; maxPixels?: number;   keepJpeg?: boolean; exactScreenshots?: boolean; keepRaw?: boolean; largestSide?: number}
export type Kept = 'jpeg-bytes' | 'pixels' | 'lossy' | 'resized';
export type Receipt = Record<string, unknown>;
export interface Converted {
  bytes: Uint8Array | null;
  kept?: Kept;
  look?: Look;
  animated?: boolean;
  receipt?: Receipt;
  reason?: string;
}
export type BrowserRaster = (bytes: Uint8Array, ext: string) => Promise<Raster>;

const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;
const isGif = (b: Uint8Array) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46;
const fourcc = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const isWebp = (b: Uint8Array) => b.length >= 16 && fourcc(b, 0) === 'RIFF' && fourcc(b, 8) === 'WEBP';
export const isAnimatedWebp = (b: Uint8Array): boolean => isWebp(b) && fourcc(b, 12) === 'VP8X' && b.length > 20 && (b[20] & 2) !== 0;
export const isLossyWebp = (b: Uint8Array): boolean => {
  if (!isWebp(b)) return false;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let lossless = false;
  const walk = (from: number, to: number): boolean => {
    for (let pos = from; pos + 8 <= to;) {
      const name = fourcc(b, pos), len = view.getUint32(pos + 4, true);
      if (name === 'VP8 ') return true;
      if (name === 'VP8L') lossless = true;
      if (name === 'ANMF' && walk(pos + 8 + 16, Math.min(to, pos + 8 + len))) return true;
      pos += 8 + len + (len & 1);
    }
    return false;
  };
  return walk(12, b.length) || !lossless;
};

export type AnimatedFrames = (bytes: Uint8Array, ext: string) => Promise<Animated | null>;

export function webpIcc(b: Uint8Array): Uint8Array | undefined {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let pos = 12; pos + 8 <= b.length;) {
    const len = view.getUint32(pos + 4, true);
    if (fourcc(b, pos) === 'ICCP') return b.slice(pos + 8, pos + 8 + len);
    pos += 8 + len + (len & 1);
  }
  return undefined;
}

const profileOf = (b: Uint8Array): Promise<Uint8Array | undefined> | Uint8Array | undefined => (isPng(b) ? pngIcc(b) : isWebp(b) ? webpIcc(b) : undefined);

async function readFrames(frames: AnimatedFrames, bytes: Uint8Array, ext: string): Promise<Animated | null> {
  const a = await frames(bytes, ext);
  if (a && !a.icc && isAnimatedWebp(bytes)) { const icc = webpIcc(bytes); if (icc) return {...a, icc}; }
  return a;
}

export const playsOf = (repeats: number): number => Number.isFinite(repeats) ? Math.max(0, repeats) + 1 : 0;

export const browserFrames: AnimatedFrames = async (bytes) => {
  if (isApng(bytes)) {
    return decodeApng(bytes, true);
  }
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported('image/webp'))) return null;
  const decoder = new ImageDecoder({data: bytes, type: 'image/webp', colorSpaceConversion: 'none', premultiplyAlpha: 'none'} as never);
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack!;
    const n = track.frameCount;
    const w = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1, h = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
    if (n < 2) { decoder.close(); return null; }
    async function* each(): AsyncGenerator<AnimatedFrame> {
      try {
        for (let i = 0; i < n; i++) {
          const {image} = await decoder.decode({frameIndex: i, completeFramesOnly: true});
          try {
            const data = new Uint8Array(w * h * 4);
            await image.copyTo(data, {format: 'RGBA'} as never);
            yield {data, duration: (image.duration ?? 0) / 1000};
          } finally { image.close(); }
        }
      } finally { decoder.close(); }
    }
    return {width: w, height: h, loops: playsOf(track.repetitionCount), frames: each()};
  } catch (error) { decoder.close(); throw error; }
};

export const browserRaster: BrowserRaster = async (bytes, ext) => {
  const blob = new Blob([bytes as BlobPart], {type: mimeOf(ext)});
  const bitmap = await createImageBitmap(blob, {colorSpaceConversion: 'none', premultiplyAlpha: 'none'});
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {data: new Uint8Array(img.data.buffer), width: img.width, height: img.height};
};

async function raster(bytes: Uint8Array, ext: string, fallback: BrowserRaster): Promise<Raster> {
  if (isPng(bytes)) {
    const r = await decodePng(bytes);
    if (r) return r;
  }
  return fallback(bytes, ext);
}

type Pixels = {data: Uint8Array | Uint16Array; width: number; height: number; bitDepth?: number; icc?: Uint8Array; colorSpace?: string; transferFunction?: string};
interface Still {source: Pixels | Blob; pixels: Pixels; exact: boolean}
async function stillOf(bytes: Uint8Array, ext: string, fallback: BrowserRaster, maxPixels?: number): Promise<Still> {
  const {data, width, height, icc = await profileOf(bytes), ...more} = isHeic(bytes) ? await heicOf(bytes, maxPixels) : await raster(bytes, ext, fallback);
  const pixels = {data, width, height, ...(icc ? {icc} : {}), ...more}, exact = profileOfTables(icc);
  const read = (isPng(bytes) && (bytes[24] !== 8 || bytes[28] !== 0) || isWebp(bytes)) && seeThrough(pixels.data);
  if (!isPng(bytes)) {
    const own = read && !exact && await readsWebp();
    return {source: own ? new Blob([webpPicture(bytes) as BlobPart], {type: 'image/webp'}) : pixels, pixels, exact};
  }
  const {colorEncoding: {primaries, transferFunction: curve, gamma = 0}, orientation} = await inspect(bytes) as unknown as {colorEncoding: {primaries?: string; transferFunction: string; gamma?: number}; orientation: number};
  const own = !icc && !((primaries ?? 'srgb') === 'srgb' && (curve === 'srgb' || Math.abs(gamma - 0.455) < 0.005));
  const plain = !(own || bytes[24] > 8 || orientation !== 1);
  return {source: plain && !read ? pixels : new Blob([bytes as BlobPart], {type: 'image/png'}), pixels, exact: exact || own};
}
const seeThrough = (data: Uint8Array | Uint16Array): boolean => {
  if (data instanceof Uint8Array) for (let i = 3; i < data.length; i += 4) if (data[i] && data[i] < 255) return true;
  return false;
};
export function webpPicture(b: Uint8Array): Uint8Array {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), kept: Uint8Array[] = [b.slice(0, 12)];
  for (let pos = 12; pos + 8 <= b.length;) {
    const end = Math.min(b.length, pos + 8 + view.getUint32(pos + 4, true) + (view.getUint32(pos + 4, true) & 1)), name = fourcc(b, pos), chunk = b.slice(pos, end);
    if (name === 'VP8X') chunk[8] &= ~12;
    if (name !== 'EXIF' && name !== 'XMP ') kept.push(chunk);
    pos = end;
  }
  const out = join(...kept);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}
let webpRead: Promise<boolean> | undefined;
const readsWebp = () => webpRead ??= (async () => {
  const {bytes} = await encodeStill(new Blob([Uint8Array.from(atob(ONE_PIXEL), c => c.charCodeAt(0))], {type: 'image/webp'}), {fidelity: 'exact', effort: 1});
  return bytesOf(await decode(bytes, {format: 'uint8'})).join() === '200,100,50,40';
})().catch(() => false);
const ONE_PIXEL = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAEAdQsiJXpiiBiOh/AAA=';
async function heicOf(bytes: Uint8Array, maxPixels?: number): Promise<Pixels> {
  const {data, width, height, bitDepth, icc, colorSpace, transferFunction} = await decodeHeic(bytes, maxPixels);
  return {data, width, height, ...(bitDepth > 8 ? {bitDepth} : {}), ...(icc ? {icc} : colorSpace && transferFunction ? {colorSpace, transferFunction} : {})};
}

const cap = (o: ConvertOptions) => Math.min(o.maxPixels ?? MAX_PIXELS, MAX_PIXELS);

export function fitSide(width: number, height: number, side?: number): {width: number} | {height: number} | undefined {
  if (!(side && side > 0) || Math.max(width, height) <= side) return undefined;
  return width >= height ? {width: side} : {height: side};
}
async function shownSize(bytes: Uint8Array): Promise<{width: number; height: number}> {
  const i = await inspect(bytes);
  return i.orientation >= 5 ? {width: i.height, height: i.width} : {width: i.width, height: i.height};
}
const receiptOf = ({bytes: _bytes, ...receipt}: object & {bytes?: unknown}): Receipt => receipt;
async function shrink(input: unknown, size: {width: number} | {height: number}, exact: boolean, quality: number, effort: number, maxPixels: number, before: number): Promise<Converted> {
  const [r] = await variants(input as never, {effort: Math.min(effort, 9) as MaxEffort, fidelity: exact ? 'exact' : {quality}, maxPixels, outputs: [size]} as never);
  if (!r?.bytes) return {bytes: null, reason: r?.reason?.message ?? 'Not converted.'};
  if (r.bytes.length >= before) return {bytes: null, reason: 'No smaller.'};
  return {bytes: r.bytes, kept: 'resized', receipt: receiptOf(r)};
}
async function jpegState(b: Uint8Array): Promise<'whole' | 'broken' | 'unknown'> {
  try {
    return (await recompress(b, {effort: 1})).bytes ? 'whole' : 'unknown';
  } catch (e) {
    return scanBroken(e) ? 'broken' : 'unknown';
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const KEPT_LABEL = 'rapier.kept';
const KEPT_VALUES: readonly Kept[] = ['pixels', 'lossy', 'resized'];
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const join = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const jbox = (type: string, body: Uint8Array) => join(u32(8 + body.length), new TextEncoder().encode(type), body);

export async function markKept(bytes: Uint8Array, kept: Kept): Promise<Uint8Array> {
  const label = jbox('jumd', join(new Uint8Array(16), new Uint8Array([3]), new TextEncoder().encode(KEPT_LABEL + '\0')));
  return edit(bytes, {jumb: [jbox('jumb', join(label, jbox('json', new TextEncoder().encode(kept))))]});
}

export async function convert(input: Uint8Array, ext: string, o: ConvertOptions, fallback: BrowserRaster = browserRaster, frames: AnimatedFrames = browserFrames): Promise<Converted> {
  if (isRawExt(ext)) return rawOf(input, ext, {quality: o.quality ?? DEFAULTS.fidelity.quality, effort: o.effort ?? DEFAULTS.effort, keepRaw: o.keepRaw !== false, maxPixels: cap(o)});
  const r = await convertPicture(input, ext, o, fallback, frames);
  if (!r.bytes || !r.kept || !KEPT_VALUES.includes(r.kept)) return r;
  const bytes = carry(await markKept(r.bytes, r.kept), partsOf(input));
  return bytes.length < input.length ? {...r, bytes} : {bytes: null, reason: 'No smaller.'};
}

export async function keptOf(jxl: Uint8Array): Promise<Kept | undefined> {
  if (canRestoreJpeg(jxl)) return 'jpeg-bytes';
  const text = new TextDecoder();
  const info = await inspect(jxl, {details: ['metadata']});
  for (const box of info.metadata?.jumb ?? []) {
    if (!text.decode(box).includes(KEPT_LABEL)) continue;
    const value = KEPT_VALUES.find(v => text.decode(box.subarray(box.length - v.length)) === v);
    if (value) return value;
  }
  return undefined;
}

const encodePage = (source: Pixels | Blob, look: Look, quality: number, effort: number) => look === 'photo' && effort > 9
  ? encodeStill(source as never, {fidelity: {quality}, effort: effort as MaxEffort})
  : capture(source as never, {fidelity: {quality: look === 'screenshot' ? Math.max(90, quality) : quality}, effort: Math.min(9, effort) as Effort});

async function convertPicture(input: Uint8Array, ext: string, o: ConvertOptions, fallback: BrowserRaster, frames: AnimatedFrames): Promise<Converted> {
  ext = ext.toLowerCase();
  try {
    if (pictureBroken(input)) return {bytes: null, reason: 'Not converted.'};
    if (isJpeg(input)) {
      const effort = o.effort !== undefined ? effortOf(o.effort, STILL_EFFORT) : DEFAULTS.effort;
      const shown = o.largestSide ? await shownSize(input) : null;
      const size = shown && fitSide(shown.width, shown.height, o.largestSide);
      if (size) {
        if (await jpegState(input) === 'broken') return {bytes: null, reason: 'Not converted.'};
        const quality = o.quality ?? DEFAULTS.fidelity.quality;
        const r = await shrink(new Blob([input as BlobPart], {type: 'image/jpeg'}), size, quality >= 100, quality, effort, cap(o), input.length);
        return r.bytes ? {...r, look: 'photo'} : r;
      }
      const r = await encodeStill(new Blob([input as BlobPart], {type: 'image/jpeg'}), {fidelity: 'exact', effort: effort as MaxEffort, maxPixels: cap(o)});
      if (!r.bytes || r.kept !== 'jpeg-bytes') return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
      const quality = o.quality ?? DEFAULTS.fidelity.quality;
      if (o.keepJpeg === false && quality < 100) {
        const anew = await encodeStill(new Blob([input as BlobPart], {type: 'image/jpeg'}), {fidelity: {quality}, effort: effort as MaxEffort, maxPixels: cap(o)});
        if (anew.bytes && anew.kept === 'lossy' && clearlySmaller(anew.bytes.length, r.bytes.length)) return {bytes: anew.bytes, kept: 'lossy', look: 'photo', receipt: receiptOf(anew)};
      }
      if (r.bytes.length >= input.length) return {bytes: null, reason: 'No smaller.'};
      return {bytes: r.bytes, kept: 'jpeg-bytes', look: 'photo'};
    }
    if (isGif(input)) {
      const effort = o.effort !== undefined ? effortOf(o.effort, EFFORT) : DEFAULTS.animation.effort;
      const r = await encodeAnimation(new Blob([input as BlobPart], {type: 'image/gif'}), {fidelity: 'exact', effort} as never);
      if (!r.bytes) return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
      if (r.bytes.length >= input.length) return {bytes: null, reason: 'No smaller.'};
      return {bytes: r.bytes, kept: 'pixels', look: 'screenshot', animated: true, receipt: receiptOf(r)};
    }
    if (hasActl(input) && !isApng(input)) return {bytes: null, reason: 'An animation with a separate first picture. Left as it is.'};
    if (isLossyWebp(input)) return {bytes: null, reason: 'Already saved with loss. Left as it is.'};
    if (isApng(input) || isAnimatedWebp(input)) {
      const a = await readFrames(frames, input, ext);
      if (!a) return {bytes: null, reason: 'An animation this device cannot read here. Left as it is.'};
      if (a.hiddenDefault) return {bytes: null, reason: 'An animation with a separate first picture. Left as it is.'};
      const effort = o.effort !== undefined ? effortOf(o.effort, EFFORT) : DEFAULTS.animation.effort;
      const r = await encodeAnimation({width: a.width, height: a.height, loops: a.loops, ...(a.icc ? {icc: a.icc} : {}), frames: a.frames} as never, {fidelity: 'exact', effort} as never);
      if (!r.bytes) return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
      if (r.bytes.length >= input.length) return {bytes: null, reason: 'No smaller.'};
      return {bytes: r.bytes, kept: 'pixels', look: 'screenshot', animated: true};
    }
    if (isHeic(input)) {
      for (let at = 0, box; (box = readBox(input, at, input.length)); at = box.end) if (box.type === 'moov') return {bytes: null, reason: 'Holds a moving picture. Left as it is.'};
      const {pixels: px, exact: held} = await stillOf(input, ext, fallback, cap(o));
      const look = o.mode !== 'auto' ? o.mode : px.data instanceof Uint8Array ? classify(px.data, px.width, px.height).look : 'photo';
      const quality = o.quality ?? DEFAULTS.fidelity.quality;
      const effort = o.effort !== undefined ? effortOf(o.effort, STILL_EFFORT) : DEFAULTS.effort;
      const exact = held || quality >= 100 || (look === 'screenshot' && (Boolean(o.exactScreenshots) || Boolean(px.icc)));
      const size = held || (look === 'screenshot' && o.exactScreenshots) ? undefined : fitSide(px.width, px.height, o.largestSide);
      if (size) {
        const r = await shrink(px, size, exact, quality, effort, cap(o), input.length);
        return r.bytes ? {...r, look} : r;
      }
      const r = exact || px.icc || !(px.data instanceof Uint8Array) ? await encodeStill(px as never, {fidelity: exact ? 'exact' : {quality}, effort: effort as MaxEffort}) : await encodePage(px, look, quality, effort);
      if (!r.bytes) return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
      return {bytes: r.bytes, kept: r.kept, look, receipt: receiptOf(r)};
    }
    const {source, pixels: px, exact: held} = await stillOf(input, ext, fallback);
    const pixels = px.width * px.height;
    if (pixels > cap(o)) return {bytes: null, reason: `Too large to convert on this device (${Math.round(pixels / 1e6)} MP).`};
    const look = o.mode === 'auto' ? classify(px.data as Uint8Array, px.width, px.height).look : o.mode;
    const quality = o.quality ?? DEFAULTS.fidelity.quality;
    const effort = o.effort !== undefined ? effortOf(o.effort, STILL_EFFORT) : DEFAULTS.effort;
    const own = Boolean(px.icc) || isPng(input) && input[24] > 8;
    const exact = held || quality >= 100 || (look === 'screenshot' && (Boolean(o.exactScreenshots) || own));
    const shown = isPng(input) ? await shownSize(input) : px, size = held || (look === 'screenshot' && o.exactScreenshots) ? undefined : fitSide(shown.width, shown.height, o.largestSide);
    if (size) {
      const r = await shrink(source, size, exact, quality, effort, cap(o), input.length);
      return r.bytes ? {...r, look} : r;
    }
    const r = exact || own ? await encodeStill(source as never, {fidelity: exact ? 'exact' : {quality}, effort: effort as MaxEffort}) : await encodePage(source, look, quality, effort);
    if (!r.bytes) return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
    if (r.bytes.length >= input.length) return {bytes: null, reason: 'No smaller.'};
    return {bytes: r.bytes, kept: r.kept, look, receipt: receiptOf(r)};
  } catch (e) {
    return {bytes: null, reason: message(e)};
  }
}

export async function pixelsOf(jxl: Uint8Array, maxPixels?: number): Promise<Raster & {frames: number}> {
  const d = await decode(jxl, {format: 'uint8', ...(maxPixels ? {maxPixels} : {})});
  const icc = d.rgbaICC ?? undefined;
  return {data: new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength), width: d.width, height: d.height, icc, frames: d.frames?.length ?? 1};
}

export async function toPng(jxl: Uint8Array): Promise<{bytes: Uint8Array}> {
  if (isAnimated(jxl)) { const a = await animationPng(jxl); if (a) return {bytes: a.png}; }
  return {bytes: await encodePng(await pixelsOf(jxl))};
}

export function canRestoreJpeg(jxl: Uint8Array): boolean {
  return !!(header(jxl) as {reconstruction?: boolean}).reconstruction;
}

export async function toJpeg(jxl: Uint8Array): Promise<Uint8Array> {
  const r = await restore(jxl);
  if (!r.bytes) throw new Error(r.reason?.message ?? 'This file holds no JPEG.');
  return r.bytes;
}

export async function remake(ext: string, jxl: Uint8Array, kept?: string): Promise<Uint8Array | null> {
  const format = formatOfExt(ext);
  if (format === 'jpeg') return canRestoreJpeg(jxl) ? toJpeg(jxl) : null;
  return format === 'png' && kept === 'pixels' ? remakePng(jxl) : null;
}
async function remakePng(jxl: Uint8Array): Promise<Uint8Array | null> {
  const {bitDepth: {bits}, colorEncoding} = header(jxl) as unknown as {bitDepth: {bits: number}; colorEncoding: {transferFunction?: string} | null};
  if (bits > 8 || !['srgb', 'icc'].includes(colorEncoding?.transferFunction ?? 'icc')) return null;
  const {bytes} = await toPng(jxl), {exif, xmp, other} = await carried(jxl), IHDR_END = 33;
  const beside = other.filter(p => p.name !== 'end').map(p => p.data), after = other.filter(p => p.name === 'end').map(p => p.data);
  if (exif) beside.push(pngChunk('eXIf', exif));
  if (xmp) beside.push(pngChunk('iTXt', join(new TextEncoder().encode('XML:com.adobe.xmp\0\0\0\0\0'), xmp)));
  return join(bytes.subarray(0, IHDR_END), ...beside, bytes.subarray(IHDR_END), ...after);
}

export function size(jxl: Uint8Array): {width: number; height: number} {
  const h = header(jxl) as {width: number; height: number};
  return {width: h.width, height: h.height};
}

export async function analyze(input: Uint8Array, ext: string, fallback: BrowserRaster = browserRaster): Promise<{look: Look; width: number; height: number; kind: 'jpeg' | 'gif' | 'animation' | 'still' | 'lossy-webp' | 'separate-apng' | 'heic' | 'raw'}> {
  if (isRawExt(ext)) return {look: 'photo', width: 0, height: 0, kind: 'raw'};
  if (hasActl(input) && !isApng(input)) return {look: 'screenshot', width: 0, height: 0, kind: 'separate-apng'};
  if (isLossyWebp(input)) return {look: 'photo', width: 0, height: 0, kind: 'lossy-webp'};
  if (isApng(input) || isAnimatedWebp(input)) return {look: 'screenshot', width: 0, height: 0, kind: 'animation'};
  if (isJpeg(input)) return {look: 'photo', ...await shownSize(input).catch(() => ({width: 0, height: 0})), kind: 'jpeg'};
  if (isGif(input)) return {look: 'screenshot', width: 0, height: 0, kind: 'gif'};
  if (isHeic(input)) return {look: 'photo', width: 0, height: 0, kind: 'heic'};
  const px = await raster(input, ext, fallback);
  return {look: classify(px.data, px.width, px.height).look, width: px.width, height: px.height, kind: 'still'};
}

export function isAnimated(jxl: Uint8Array): boolean {
  try { return !!(header(jxl) as {animation?: unknown}).animation; } catch { return false; }
}

const bytesOf = (f: {data: ArrayBufferView}) => new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength);

export interface Part {index: number; delayMs: number; png: Uint8Array; width: number; height: number; loops: number}

export async function animationPng(jxl: Uint8Array, emit?: (part: Part) => unknown, keepBytes: number = Infinity): Promise<{png: Uint8Array; width: number; height: number; frames: number; streamed?: true} | null> {
  const h0 = header(jxl) as {extraChannels?: {type: number}[]; animation?: {loops: number}};
  const alpha = !!h0.extraChannels?.some(c => c.type === 0);
  let builder: ApngBuilder | null = null, width = 0, height = 0, streamed = false, count = 0;
  const onFrame = async (frame: {data: ArrayBufferView; width: number; height: number; durationSeconds: number; rgbaICC?: Uint8Array | null}, index: number) => {
    if (index === 0) { width = frame.width; height = frame.height; builder = new ApngBuilder(width, height, h0.animation?.loops ?? 0, alpha, frame.rgbaICC ?? undefined); }
    const delayMs = frame.durationSeconds * 1000;
    count++;
    if (!streamed && builder!.size > keepBytes) { streamed = true; builder = null; }
    const png = await (builder ?? new ApngBuilder(width, height, 0, alpha, frame.rgbaICC ?? undefined)).frame(bytesOf(frame), delayMs);
    await emit?.({index, delayMs, png, width, height, loops: h0.animation?.loops ?? 0});
    if (!streamed && builder!.size > keepBytes) { streamed = true; builder = null; }
  };
  await decode(jxl, {format: 'uint8', onFrame});
  if (streamed) return count < 2 ? null : {png: new Uint8Array(0), width, height, frames: count, streamed: true};
  const done = builder as ApngBuilder | null;
  if (!done || done.count < 2) return null;
  return {png: await done.finish(), width, height, frames: done.count};
}

export async function display(file: Uint8Array, maxPixels?: number, emit?: (part: Part) => unknown, keepBytes?: number): Promise<{png: Uint8Array; width: number; height: number; frames: number; animated: boolean; streamed?: true}> {
  if (tag4(file, 4) === 'ftyp') {
    const px = heicRaster(await decodeHeic(file, maxPixels));
    return {png: await encodePng(px), width: px.width, height: px.height, frames: 1, animated: false};
  }
  if (isAnimated(file)) {
    const a = await animationPng(file, emit, keepBytes);
    if (a) return {...a, animated: true};
  }
  const d = await decode(file, {format: 'uint8', ...(maxPixels ? {maxPixels} : {})});
  const px: Raster = {data: bytesOf(d), width: d.width, height: d.height, icc: d.rgbaICC ?? undefined};
  return {png: await encodePng(px), width: d.width, height: d.height, frames: d.frames?.length ?? 1, animated: false};
}

export type Check = {ok: true; whole?: boolean; others?: boolean} | {ok: false; reason: string};

export async function verifyJxl(source: Uint8Array, ext: string, jxl: Uint8Array, kept: Kept, receipt?: Receipt, fallback: BrowserRaster = browserRaster, frames: AnimatedFrames = browserFrames): Promise<Check> {
  if (isRawExt(ext)) return verifyRaw(source, jxl, receipt);
  try {
    if (kept === 'jpeg-bytes') {
      return same(await toJpeg(jxl), source) ? {ok: true, whole: true} : {ok: false, reason: 'The JPEG did not come back the same.'};
    }
    if (hasActl(source) && !isApng(source)) return {ok: false, reason: 'The animation has a separate first picture.'};
    if (!await holdsAll(jxl, source)) return CHANGED;
    if (isApng(source) || isAnimatedWebp(source)) return await verifyAnimation(source, ext, jxl, frames);
    if (!receipt) return {ok: false, reason: 'The new file could not be checked.'};
    const bytes = await edit(carry(jxl, {other: []}), {jumb: null});
    const {source: original, pixels} = isJpeg(source) || isGif(source) ? {source, pixels: undefined} : await stillOf(source, ext, fallback);
    if (pixels && kept === 'pixels' && profileOfTables(pixels.icc)) return same(bytesOf(await decode(jxl, {format: 'uint8', colorSpace: 'original'})), bytesOf(pixels)) ? {ok: true} : CHANGED;
    await verify((original instanceof Blob ? new Uint8Array(await original.arrayBuffer()) : original) as never, {...receipt, bytes} as never, {maxPixels: MAX_PIXELS});
    return isJpeg(source) && (kept === 'resized' || kept === 'lossy') ? {ok: true, whole: await jpegState(source) === 'whole'} : {ok: true};
  } catch (e) {
    return (e as {code?: string}).code === 'JXL_TARGET' ? CHANGED : {ok: false, reason: message(e)};
  }
}
const CHANGED: Check = {ok: false, reason: 'The new file did not read back the same.'};
const profileOfTables = (icc?: Uint8Array) => {
  const tags = icc ? Array.from({length: icc[131]}, (_, i) => fourcc(icc, 132 + i * 12)) : [];
  return tags.includes('A2B0') && !tags.includes('rXYZ');
};
async function verifyAnimation(source: Uint8Array, ext: string, jxl: Uint8Array, frames: AnimatedFrames): Promise<Check> {
  const a = await readFrames(frames, source, ext);
  const fail = (reason = 'The animation did not read back.'): Check => ({ok: false, reason});
  if (!a) return fail();
  const list = a.frames as Iterable<AnimatedFrame> & AsyncIterable<AnimatedFrame>;
  const iter = ((list as AsyncIterable<AnimatedFrame>)[Symbol.asyncIterator]?.() ?? (list as Iterable<AnimatedFrame>)[Symbol.iterator]()) as AsyncIterator<AnimatedFrame> | Iterator<AnimatedFrame>;
  let bad: string | null = null, backIcc: Uint8Array | null | undefined;
  const compare = async (frame: {data: ArrayBufferView; width: number; height: number; durationSeconds: number}) => {
    if (bad) return;
    const next = await iter.next();
    if (next.done) { bad = 'The animation did not read back.'; return; }
    if (frame.width !== a.width || frame.height !== a.height) bad = 'The animation did not read back.';
    else if (!same(bytesOf(frame), next.value.data) || Math.abs(frame.durationSeconds * 1000 - next.value.duration) > 1) bad = 'The animation did not read back the same.';
  };
  try {
    let first = true;
    await decode(jxl, {format: 'uint8', onFrame: frame => {
      if (first) { first = false; backIcc = frame.rgbaICC; }
      return compare(frame);
    }});
    if (!bad && !(await iter.next()).done) bad = 'The animation did not read back.';
  } catch (e) { return fail(message(e)); }
  finally { await iter.return?.(); }
  if (bad) return fail(bad);
  const loops = (header(jxl) as {animation?: {loops: number}}).animation?.loops ?? 0;
  if (loops !== a.loops) return {ok: false, reason: 'The animation did not read back with the same repeats.'};
  if (a.hiddenDefault) return {ok: false, reason: 'The animation has a separate first picture.'};
  if (a.icc && !(backIcc && same(backIcc, a.icc))) return {ok: false, reason: 'The animation did not read back with its colors.'};
  return {ok: true};
}

export async function verifyPng(jxl: Uint8Array, png: Uint8Array): Promise<Check> {
  try {
    const back = await decodePng(png);
    const px = await pixelsOf(jxl);
    return back && back.width === px.width && back.height === px.height && same(back.data, px.data) ? {ok: true} : {ok: false, reason: 'The PNG did not read back the same.'};
  } catch (e) { return {ok: false, reason: message(e)}; }
}

export function verifyJpeg(jpeg: Uint8Array): Check {
  return isJpeg(jpeg) && jpeg[jpeg.length - 2] === 0xff && jpeg[jpeg.length - 1] === 0xd9 ? {ok: true} : {ok: false, reason: 'The JPEG is not whole.'};
}

export interface VideoFrameInput {data: Uint8Array; duration: number}
export interface VideoAnimationInput {width: number; height: number; loops?: number; frames: VideoFrameInput[]}

export async function encodeVideo(anim: VideoAnimationInput, o: {quality?: number; effort?: number; maxPixels?: number} = {}): Promise<Converted> {
  try {
    const pixels = anim.width * anim.height;
    if (pixels <= 0 || !anim.frames.length) return {bytes: null, reason: 'This video has no frames.'};
    if (pixels > cap({mode: 'photo', maxPixels: o.maxPixels})) {
      return {bytes: null, reason: `Too large to convert on this device (${Math.round(pixels / 1e6)} MP).`};
    }
    const effort = o.effort !== undefined ? effortOf(o.effort, EFFORT) : DEFAULTS.animation.effort;
    const video = {width: anim.width, height: anim.height, loops: anim.loops ?? 0, frames: anim.frames};
    const r = await encodeAnimation(video, {fidelity: {quality: o.quality ?? DEFAULTS.fidelity.quality}, effort} as never);
    if (!r.bytes) return {bytes: null, reason: r.reason?.message ?? 'Not converted.'};
    await verify(video, r, {maxPixels: MAX_PIXELS});
    return {bytes: r.bytes, kept: 'lossy', look: 'photo', animated: true};
  } catch (e) {
    return {bytes: null, reason: message(e)};
  }
}

export async function verifyVideoJxl(jxl: Uint8Array, expected: {width: number; height: number; frames: number; seconds: number}): Promise<Check> {
  try {
    if (expected.frames > 1 && !isAnimated(jxl)) return {ok: false, reason: 'The animation did not read back.'};
    let seconds = 0, bad: string | null = null;
    await decode(jxl, {
      onFrame: frame => {
        seconds += frame.durationSeconds;
        if (frame.width !== expected.width || frame.height !== expected.height) bad = 'The size did not read back.';
        if (!(frame.durationSeconds >= 0)) bad = 'The animation did not read back.';
      },
    });
    if (bad) return {ok: false, reason: bad};
    if (expected.frames > 1 && !(Math.abs(seconds - expected.seconds) <= expected.frames / 1000)) return {ok: false, reason: 'The animation did not read back.'};
    return {ok: true};
  } catch (e) {
    return {ok: false, reason: message(e)};
  }
}
