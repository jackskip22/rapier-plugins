import {exifTurn} from './carry.js';
import {type Box, readBox, tag4, u16be, u32be} from '../../images/jxl/v7/heic-items.mjs';

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const AVIF_BRANDS = new Set(['avif', 'avis', 'av01']);
const GENERIC_HEIF_BRANDS = new Set(['mif1', 'msf1']);

export interface HeicNclx {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export interface HeicCicp {
  colorSpace: 'srgb' | 'display-p3' | 'rec2020';
  transferFunction: 'srgb' | 'pq' | 'hlg' | 'linear';
}

export interface HeicMeta {
  primaryId: number | null;
  bitDepth: number;
  icc: Uint8Array | null;
  nclx: HeicNclx | null;
  turned: boolean;
  size: {width: number; height: number} | null;
}

function scanCodecFourcc(bytes: Uint8Array): {sawHevc: boolean; sawAv1: boolean} {
  const lim = Math.min(bytes.length - 4, 262144);
  let sawHevc = false;
  let sawAv1 = false;
  for (let i = 12; i <= lim; i++) {
    const c0 = bytes[i];
    if (c0 === 0x68 && bytes[i + 1] === 0x76) {
      const t = tag4(bytes, i);
      if (t === 'hvc1' || t === 'hev1' || t === 'hvcC') { sawHevc = true; break; }
    } else if (c0 === 0x68 && bytes[i + 1] === 0x65 && bytes[i + 2] === 0x76 && bytes[i + 3] === 0x31) {
      sawHevc = true;
      break;
    } else if (c0 === 0x61 && bytes[i + 1] === 0x76) {
      const t = tag4(bytes, i);
      if (t === 'av01' || t === 'av1C') sawAv1 = true;
    }
  }
  return {sawHevc, sawAv1};
}

export function isHeic(bytes: Uint8Array, type = '', name = ''): boolean {
  const mimeMatch = /^image\/hei[cf](?:-sequence)?$/i.test(type);
  const nameMatch = /\.(?:heic|heif)$/i.test(name);
  if (bytes.length < 12 || tag4(bytes, 4) !== 'ftyp') return false;
  let ftypEnd = u32be(bytes, 0);
  if (ftypEnd < 16 || ftypEnd > bytes.length) ftypEnd = Math.min(bytes.length, 128);
  else ftypEnd = Math.min(ftypEnd, bytes.length, 256);
  const major = tag4(bytes, 8);
  if (HEIC_BRANDS.has(major)) return true;
  let sawGeneric = GENERIC_HEIF_BRANDS.has(major);
  let sawAvif = AVIF_BRANDS.has(major);
  for (let at = 16; at + 4 <= ftypEnd; at += 4) {
    const brand = tag4(bytes, at);
    if (HEIC_BRANDS.has(brand)) return true;
    if (AVIF_BRANDS.has(brand)) sawAvif = true;
    if (GENERIC_HEIF_BRANDS.has(brand)) sawGeneric = true;
  }
  if (sawAvif || !sawGeneric) return false;
  const {sawHevc, sawAv1} = scanCodecFourcc(bytes);
  if (sawHevc) return true;
  if (sawAv1) return false;
  return mimeMatch || nameMatch || bytes.length <= 64;
}

function validIcc(icc: Uint8Array): Uint8Array | null {
  if (icc.length < 132 || u32be(icc, 0) !== icc.length) return null;
  const space = tag4(icc, 16);
  return space === 'RGB ' || space === 'GRAY' ? icc : null;
}

export function parseHeicMeta(bytes: Uint8Array): HeicMeta {
  const out: HeicMeta = {primaryId: null, bitDepth: 8, icc: null, nclx: null, turned: false, size: null};
  if (bytes.length < 16) return out;
  for (let at = 0; at + 8 <= bytes.length;) {
    const box = readBox(bytes, at, bytes.length);
    if (!box) break;
    at = box.end;
    if (box.type !== 'meta' || box.body + 4 > box.end) continue;
    const props: Box[] = [];
    const assoc = new Map<number, number[]>();
    for (let m = box.body + 4; m + 8 <= box.end;) {
      const child = readBox(bytes, m, box.end);
      if (!child) break;
      m = child.end;
      if (child.type === 'pitm' && child.body + 6 <= child.end) {
        const ver = bytes[child.body];
        out.primaryId = ver === 0 ? u16be(bytes, child.body + 4) : child.body + 8 <= child.end ? u32be(bytes, child.body + 4) : null;
      } else if (child.type === 'iprp') {
        for (let p = child.body; p + 8 <= child.end;) {
          const sub = readBox(bytes, p, child.end);
          if (!sub) break;
          p = sub.end;
          if (sub.type === 'ipco') {
            for (let q = sub.body; q + 8 <= sub.end;) {
              const prop = readBox(bytes, q, sub.end);
              if (!prop) break;
              q = prop.end;
              props.push(prop);
            }
          } else if (sub.type === 'ipma' && sub.body + 8 <= sub.end) {
            const ver = bytes[sub.body];
            const wide = (bytes[sub.body + 3] & 1) !== 0;
            const count = u32be(bytes, sub.body + 4);
            let cur = sub.body + 8;
            for (let e = 0; e < count && cur < sub.end; e++) {
              const idLen = ver < 1 ? 2 : 4;
              if (cur + idLen + 1 > sub.end) break;
              const itemId = ver < 1 ? u16be(bytes, cur) : u32be(bytes, cur);
              cur += idLen;
              const nAssoc = bytes[cur++];
              const indices = assoc.get(itemId) ?? [];
              for (let a = 0; a < nAssoc && cur < sub.end; a++) {
                if (wide) {
                  if (cur + 2 > sub.end) break;
                  indices.push(u16be(bytes, cur) & 0x7fff);
                  cur += 2;
                } else {
                  indices.push(bytes[cur++] & 0x7f);
                }
              }
              assoc.set(itemId, indices);
            }
          }
        }
      }
    }
    const primaryIndices = out.primaryId !== null ? assoc.get(out.primaryId) : undefined;
    const selected = primaryIndices?.length ? primaryIndices.map(idx => props[idx - 1]).filter((x): x is Box => Boolean(x)) : props;
    const cut = selected.find(prop => prop.type === 'clap'), whole = selected.find(prop => prop.type === 'ispe'), turn = selected.find(prop => prop.type === 'irot');
    const word = (box: Box, i: number) => u32be(bytes, box.body + 4 * i);
    const [width, height] = !primaryIndices?.length ? [0, 0] : cut && cut.body + 16 <= cut.end ? [word(cut, 0) / word(cut, 1), word(cut, 2) / word(cut, 3)] : whole && whole.body + 12 <= whole.end ? [word(whole, 1), word(whole, 2)] : [0, 0];
    if (width >= 1 && height >= 1) out.size = turn && bytes[turn.body] & 1 ? {width: height, height: width} : {width, height};
    for (const prop of selected) {
      out.turned ||= prop.type === 'irot' || prop.type === 'imir';
      if (prop.type === 'hvcC' && prop.body + 19 <= prop.end) {
        const luma = (bytes[prop.body + 17] & 7) + 8;
        const chroma = (bytes[prop.body + 18] & 7) + 8;
        out.bitDepth = Math.max(out.bitDepth, luma, chroma);
      } else if (prop.type === 'pixi' && prop.body + 5 <= prop.end) {
        const nCh = bytes[prop.body + 4];
        for (let c = 0; c < nCh && prop.body + 5 + c < prop.end; c++) {
          out.bitDepth = Math.max(out.bitDepth, bytes[prop.body + 5 + c]);
        }
      } else if (prop.type === 'colr' && prop.body + 4 <= prop.end) {
        const kind = tag4(bytes, prop.body);
        if ((kind === 'prof' || kind === 'rICC') && prop.end > prop.body + 4 && !out.icc) {
          out.icc = validIcc(bytes.slice(prop.body + 4, prop.end));
        } else if (kind === 'nclx' && prop.body + 11 <= prop.end && !out.nclx) {
          out.nclx = {
            primaries: u16be(bytes, prop.body + 4),
            transfer: u16be(bytes, prop.body + 6),
            matrix: u16be(bytes, prop.body + 8),
            fullRange: (bytes[prop.body + 10] & 0x80) !== 0,
          };
        }
      }
    }
    break;
  }
  return out;
}

export function cicpFromNclx(nclx: HeicNclx | null): HeicCicp | null {
  if (!nclx) return null;
  const colorSpace: HeicCicp['colorSpace'] | null = nclx.primaries === 1 ? 'srgb'
    : (nclx.primaries === 12 || nclx.primaries === 11) ? 'display-p3'
    : nclx.primaries === 9 ? 'rec2020' : null;
  const transferFunction: HeicCicp['transferFunction'] | null = nclx.transfer === 16 ? 'pq'
    : nclx.transfer === 18 ? 'hlg'
    : nclx.transfer === 8 ? 'linear'
    : (nclx.transfer === 13 || nclx.transfer === 1 || nclx.transfer === 6 || nclx.transfer === 14 || nclx.transfer === 15) ? 'srgb' : null;
  return colorSpace && transferFunction ? {colorSpace, transferFunction} : null;
}

export function heicCicp(bytes: Uint8Array): HeicCicp | null {
  return cicpFromNclx(parseHeicMeta(bytes).nclx);
}

export function heicSize(bytes: Uint8Array): HeicMeta['size'] {
  const {size, turned} = parseHeicMeta(bytes);
  return size && !turned && exifTurn(bytes) > 4 ? {width: size.height, height: size.width} : size;
}
