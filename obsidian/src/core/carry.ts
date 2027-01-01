import {readBox, tag4, u32be, type Box} from '../../images/jxl/v7/heic-items.mjs';
import {isParts, packParts, unpackParts, type CarriedPart} from '../../images/jxl/v7/carried-box.mjs';
import {uprightExif, uprightXmp} from '../../images/turn.mjs';
import {sourceParts} from '../../images/jxl/v7/source-parts.mjs';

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

const boxed = (jxl: Uint8Array): Uint8Array => {
  if (jxl[0] !== 0xff || jxl[1] !== 0x0a) return jxl;
  const text = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0)), all = [makeBox('JXL ', text('\r\n\x87\n')), makeBox('ftyp', text('jxl \0\0\0\0jxl ')), makeBox('jxlc', jxl)];
  const out = new Uint8Array(all.reduce((sum, b) => sum + b.length, 0));
  let at = 0;
  for (const b of all) { out.set(b, at); at += b.length; }
  return out;
};
const pictureOf = (jxl: Uint8Array): Uint8Array[] => { const file = boxed(jxl); return [...boxes(file)].filter(({type}) => type === 'jxlc' || type === 'jxlp').map(({body, end}) => file.subarray(body, end)); };

export function carry(made: Uint8Array, {exif, xmp, other}: Parts): Uint8Array {
  const jxl = boxed(made);
  if (jxl !== made && !exif && !xmp && !other.length) return made;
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

export const same = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
const samePart = (a: unknown, b: unknown): boolean => a instanceof Uint8Array && b instanceof Uint8Array ? same(a, b)
  : a && b && typeof a === 'object' && typeof b === 'object' ? Object.keys({...a, ...b}).every(k => samePart((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) : a === b;
export const holdsAll = async (jxl: Uint8Array, source: Uint8Array, made: Uint8Array = jxl): Promise<boolean> => {
  const picture = pictureOf(jxl);
  return picture.length > 0 && samePart(picture, pictureOf(made)) && samePart(await carried(jxl), partsOf(source));
};
