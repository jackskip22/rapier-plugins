import {readBox, tag4, u32be, type Box} from '../../images/jxl/v7/heic-items.mjs';
import {isParts, packParts, unpackParts, type CarriedPart} from '../../images/jxl/v7/carried-box.mjs';
import {sourceParts} from '../../images/jxl/v7/source-parts.mjs';

function* turns(tiff: Uint8Array): Generator<[number, boolean]> {
  const le = tiff[0] === 0x49;
  const r16 = (o: number) => (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
  const r32 = (o: number) => (le ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0 : u32be(tiff, o));
  const ifd0 = r32(4);
  if (ifd0 + 2 > tiff.length) return;
  const entries = r16(ifd0);
  for (let i = 0; i < entries; i++) {
    const at = ifd0 + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (r16(at) === 0x0112 && r16(at + 2) === 3) yield [at + 8, le];
  }
}
function uprightExif(tiff: Uint8Array): Uint8Array {
  const copy = tiff.slice();
  for (const [at, le] of turns(tiff)) { copy[at] = le ? 1 : 0; copy[at + 1] = le ? 0 : 1; }
  return copy;
}
export function exifTurn(source: Uint8Array): number {
  const {exif} = sourceParts(source);
  for (const [at, le] of exif ? turns(exif) : []) { const turn = le ? exif![at] | exif![at + 1] << 8 : exif![at] << 8 | exif![at + 1]; if (turn >= 1 && turn <= 8) return turn; }
  return 1;
}

function uprightXmp(raw: Uint8Array): Uint8Array {
  let source = '';
  for (let at = 0; at < raw.length; at += 32768) {
    source += String.fromCharCode(...raw.subarray(at, at + 32768));
  }
  const copy = raw.slice();
  const pat = /(tiff:Orientation\s*=\s*["'][ \t]*)([2-8])([ \t]*["'])|(<tiff:Orientation\b[^>]*>[ \t\r\n]*)([2-8])([ \t\r\n]*<\/tiff:Orientation\s*>)/g;
  for (const match of source.matchAll(pat)) {
    const pre = match[1] ?? match[4];
    if (pre !== undefined && match.index !== undefined) copy[match.index + pre.length] = 0x31;
  }
  return copy;
}

export function partsOf(source: Uint8Array): Parts {
  const {exif, xmp, other} = sourceParts(source);
  if (tag4(source, 8) === 'WEBP') return {...(exif && {exif}), ...(xmp && {xmp}), other};
  return {...(exif && {exif: uprightExif(exif)}), ...(xmp && {xmp: uprightXmp(xmp)}), other};
}
export interface Parts {exif?: Uint8Array; xmp?: Uint8Array; other: CarriedPart[]}

function* boxes(jxl: Uint8Array): Generator<Box> {
  for (let at = 0, box; (box = readBox(jxl, at, jxl.length)); at = box.end) yield box;
}
function makeBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(8 + parts.reduce((sum, p) => sum + p.length, 0));
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function carry(jxl: Uint8Array, {exif, xmp, other}: Parts): Uint8Array {
  const head: Uint8Array[] = [], tail: Uint8Array[] = [];
  for (const {type, start, body, end} of boxes(jxl)) {
    if (type === 'Exif' || type === 'xml ' || (type === 'uuid' && isParts(jxl.subarray(body, end)))) continue;
    const whole = u32be(jxl, start) ? jxl.subarray(start, end) : makeBox(type, jxl.subarray(body, end));
    (['JXL ', 'ftyp', 'jxll'].includes(type) ? head : tail).push(whole);
  }
  if (exif) head.push(makeBox('Exif', new Uint8Array(4), exif));
  if (xmp) head.push(makeBox('xml ', xmp));
  if (other.length) tail.push(makeBox('uuid', packParts(other)));
  const out = new Uint8Array([...head, ...tail].reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of [...head, ...tail]) { out.set(p, at); at += p.length; }
  return out;
}

export async function carried(jxl: Uint8Array): Promise<Parts> {
  const out: Parts = {other: []};
  for (const {type, body, end} of boxes(jxl)) {
    const data = jxl.subarray(body, end);
    if (type === 'Exif') out.exif = data.subarray(4 + u32be(data, 0));
    else if (type === 'xml ') out.xmp = data;
    else if (type === 'uuid' && isParts(data)) out.other = await unpackParts(data);
  }
  return out;
}
