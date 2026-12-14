import libheifFactory, {type HeifDecodedImage, type HeifImageHandle, type LibHeifModule} from 'libheif-js/libheif-wasm/libheif.js';

declare const __LIBHEIF_WASM_Z__: string;

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const AVIF_BRANDS = new Set(['avif', 'avis', 'av01']);
const GENERIC_HEIF_BRANDS = new Set(['mif1', 'msf1']);
const JXL_SIGNATURE = Uint8Array.of(0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a);
const JXL_FTYP = Uint8Array.of(0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x6a, 0x78, 0x6c, 0x20, 0, 0, 0, 0, 0x6a, 0x78, 0x6c, 0x20);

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
}

export interface HeicRaster {
  data: Uint8Array | Uint16Array;
  width: number;
  height: number;
  bitDepth: number;
  icc?: Uint8Array;
  colorSpace?: HeicCicp['colorSpace'];
  transferFunction?: HeicCicp['transferFunction'];
}

interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

const tag4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

function readBox(bytes: Uint8Array, offset: number, end: number): Box | null {
  if (offset + 8 > end) return null;
  let size = u32be(bytes, offset);
  let head = 8;
  const type = tag4(bytes, offset + 4);
  if (size === 1) {
    if (offset + 16 > end) return null;
    size = u32be(bytes, offset + 8) * 4294967296 + u32be(bytes, offset + 12);
    head = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < head || offset + size > end) return null;
  return {type, start: offset, body: offset + head, end: offset + size};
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
  const out: HeicMeta = {primaryId: null, bitDepth: 8, icc: null, nclx: null};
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
    for (const prop of selected) {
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

function cicpFromNclx(nclx: HeicNclx | null): HeicCicp | null {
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

function isTiff(b: Uint8Array): boolean {
  if (b.length < 8) return false;
  const le = b[0] === 0x49 && b[1] === 0x49;
  const be = b[0] === 0x4d && b[1] === 0x4d;
  if (!le && !be) return false;
  return (le ? b[2] | (b[3] << 8) : (b[2] << 8) | b[3]) === 42;
}

function resetTiffOrientation(tiff: Uint8Array): Uint8Array {
  if (!isTiff(tiff)) return tiff;
  const le = tiff[0] === 0x49;
  const r16 = (o: number) => (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
  const r32 = (o: number) => (le ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0 : u32be(tiff, o));
  const ifd0 = r32(4);
  if (ifd0 + 2 > tiff.length) return tiff;
  const entries = r16(ifd0);
  const copy = tiff.slice();
  for (let i = 0; i < entries; i++) {
    const at = ifd0 + 2 + i * 12;
    if (at + 12 > copy.length) break;
    if (r16(at) === 0x0112 && r16(at + 2) === 3) {
      if (le) { copy[at + 8] = 1; copy[at + 9] = 0; }
      else { copy[at + 8] = 0; copy[at + 9] = 1; }
    }
  }
  return copy;
}

function resetXmpOrientation(raw: Uint8Array): Uint8Array {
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

export function extractHeicMetadata(bytes: Uint8Array): {exif: Uint8Array | null; xmp: Uint8Array | null} | null {
  if (bytes.length < 16) return null;
  for (let at = 0; at + 8 <= bytes.length;) {
    const box = readBox(bytes, at, bytes.length);
    if (!box) break;
    at = box.end;
    if (box.type !== 'meta' || box.body + 4 > box.end) continue;
    let primaryId: number | null = null;
    const kinds = new Map<number, 'exif' | 'xmp'>();
    const locs = new Map<number, [number, number, number][]>();
    const describes = new Map<number, number[]>();
    let idatStart = -1;
    let idatEnd = -1;
    for (let m = box.body + 4; m + 8 <= box.end;) {
      const child = readBox(bytes, m, box.end);
      if (!child) break;
      m = child.end;
      if (child.type === 'pitm' && child.body + 6 <= child.end) {
        const ver = bytes[child.body];
        primaryId = ver === 0 ? u16be(bytes, child.body + 4) : child.body + 8 <= child.end ? u32be(bytes, child.body + 4) : null;
      } else if (child.type === 'idat') {
        idatStart = child.body;
        idatEnd = child.end;
      } else if (child.type === 'iref' && child.body + 4 <= child.end) {
        const ver = bytes[child.body];
        const idLen = ver === 0 ? 2 : 4;
        for (let r = child.body + 4; r + 8 <= child.end;) {
          const ref = readBox(bytes, r, child.end);
          if (!ref) break;
          r = ref.end;
          if (ref.type !== 'cdsc' || ref.body + idLen + 2 > ref.end) continue;
          const from = ver === 0 ? u16be(bytes, ref.body) : u32be(bytes, ref.body);
          const count = u16be(bytes, ref.body + idLen);
          let cur = ref.body + idLen + 2;
          const tos = describes.get(from) ?? [];
          for (let i = 0; i < count && cur + idLen <= ref.end; i++, cur += idLen) {
            tos.push(ver === 0 ? u16be(bytes, cur) : u32be(bytes, cur));
          }
          describes.set(from, tos);
        }
      } else if (child.type === 'iinf' && child.body + 6 <= child.end) {
        const ver = bytes[child.body];
        let cur = child.body + 4 + (ver === 0 ? 2 : 4);
        while (cur + 8 <= child.end) {
          const infe = readBox(bytes, cur, child.end);
          if (!infe) break;
          cur = infe.end;
          if (infe.type === 'infe' && infe.body + 12 <= infe.end && bytes[infe.body] >= 2) {
            const v = bytes[infe.body];
            const id = v === 2 ? u16be(bytes, infe.body + 4) : u32be(bytes, infe.body + 4);
            const tOff = infe.body + (v === 2 ? 8 : 10);
            if (tOff + 4 <= infe.end) {
              const itemType = tag4(bytes, tOff);
              if (itemType === 'Exif') kinds.set(id, 'exif');
              else if (itemType === 'mime') {
                let p = tOff + 4;
                while (p < infe.end && bytes[p] !== 0) p++;
                p++;
                let end = p;
                while (end < infe.end && bytes[end] !== 0) end++;
                const mime = new TextDecoder().decode(bytes.subarray(p, end));
                const unencoded = end + 1 >= infe.end || bytes[end + 1] === 0;
                if (mime === 'application/rdf+xml' && unencoded) kinds.set(id, 'xmp');
              }
            }
          }
        }
      } else if (child.type === 'iloc' && child.body + 8 <= child.end) {
        const ver = bytes[child.body];
        if (ver > 2) continue;
        const s0 = bytes[child.body + 4];
        const s1 = bytes[child.body + 5];
        const offSize = s0 >> 4;
        const lenSize = s0 & 15;
        const baseSize = s1 >> 4;
        const idxSize = ver === 1 || ver === 2 ? s1 & 15 : 0;
        let cur = child.body + 6;
        const itemCount = ver < 2 ? u16be(bytes, cur) : u32be(bytes, cur);
        cur += ver < 2 ? 2 : 4;
        const readN = (n: number) => {
          if (cur + n > child.end) { cur = child.end + 1; return 0; }
          let val = 0;
          for (let k = 0; k < n; k++) val = val * 256 + bytes[cur++];
          return val;
        };
        for (let i = 0; i < itemCount && cur < child.end; i++) {
          const itemId = readN(ver < 2 ? 2 : 4);
          const method = ver === 1 || ver === 2 ? readN(2) & 15 : 0;
          const dataRef = readN(2);
          const base = readN(baseSize);
          const extCount = readN(2);
          if (cur > child.end) break;
          const exts: [number, number, number][] = [];
          for (let e = 0; e < extCount && cur <= child.end; e++) {
            if (idxSize) readN(idxSize);
            const eo = readN(offSize);
            const el = readN(lenSize);
            if (cur <= child.end && dataRef === 0) exts.push([base + eo, el, method]);
          }
          if (exts.length) locs.set(itemId, exts);
        }
      }
    }
    const ordered = [...kinds.entries()].sort(([a], [b]) => {
      const aPrimary = primaryId !== null && describes.get(a)?.includes(primaryId) ? 0 : 1;
      const bPrimary = primaryId !== null && describes.get(b)?.includes(primaryId) ? 0 : 1;
      return aPrimary - bPrimary;
    });
    let exif: Uint8Array | null = null;
    let xmp: Uint8Array | null = null;
    for (const [id, kind] of ordered) {
      const exts = locs.get(id);
      if (!exts?.length) continue;
      const chunks: Uint8Array[] = [];
      let total = 0;
      let ok = true;
      for (const [off, len, method] of exts) {
        if (method !== 0 && method !== 1) { ok = false; break; }
        if (method === 1 && idatStart < 0) { ok = false; break; }
        const start = method === 1 ? idatStart + off : off;
        const lim = method === 1 ? idatEnd : bytes.length;
        if (start < 0 || start + len > lim) { ok = false; break; }
        chunks.push(bytes.subarray(start, start + len));
        total += len;
      }
      if (!ok || !total) continue;
      const raw = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) { raw.set(c, pos); pos += c.length; }
      if (kind === 'exif' && !exif && raw.length > 12) {
        const tiffStart = 4 + u32be(raw, 0);
        if (tiffStart < raw.length && isTiff(raw.subarray(tiffStart))) {
          exif = resetTiffOrientation(raw.subarray(tiffStart));
        }
      } else if (kind === 'xmp' && !xmp) {
        xmp = resetXmpOrientation(raw);
      }
    }
    return exif || xmp ? {exif, xmp} : null;
  }
  return null;
}

function makeBmffBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function joinBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export function carryHeicMetadata(jxlBytes: Uint8Array, heicBytes: Uint8Array): Uint8Array {
  const meta = extractHeicMetadata(heicBytes);
  if (!meta || !jxlBytes.length) return jxlBytes;
  const added: Uint8Array[] = [];
  if (meta.exif) added.push(makeBmffBox('Exif', new Uint8Array(4), meta.exif));
  if (meta.xmp) added.push(makeBmffBox('xml ', meta.xmp));
  if (!added.length) return jxlBytes;
  if (jxlBytes[0] === 0xff && jxlBytes[1] === 0x0a) {
    return joinBytes([JXL_SIGNATURE, JXL_FTYP, ...added, makeBmffBox('jxlc', jxlBytes)]);
  }
  if (jxlBytes.length >= 12 && JXL_SIGNATURE.every((v, i) => jxlBytes[i] === v)) {
    const head: Uint8Array[] = [JXL_SIGNATURE];
    const tail: Uint8Array[] = [];
    let end = 12;
    for (let at = 12; at + 8 <= jxlBytes.length;) {
      const box = readBox(jxlBytes, at, jxlBytes.length);
      if (!box) break;
      end = box.end;
      const whole = jxlBytes.subarray(box.start, box.end);
      if (box.type === 'ftyp' || box.type === 'jxll') head.push(whole);
      else if (box.type !== 'Exif' && box.type !== 'xml ') tail.push(whole);
      at = box.end;
    }
    if (end === jxlBytes.length) return joinBytes([...head, ...added, ...tail]);
  }
  return jxlBytes;
}

let libPromise: Promise<LibHeifModule> | null = null;

export function isHeicLoaded(): boolean {
  return libPromise !== null;
}

async function inflateWasm(base64: string): Promise<Uint8Array> {
  const bin = atob(base64);
  const packed = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) packed[i] = bin.charCodeAt(i);
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadLibheif(): Promise<LibHeifModule> {
  if (!libPromise) {
    libPromise = (async () => {
      const wasmBinary = await inflateWasm(__LIBHEIF_WASM_Z__);
      return libheifFactory({wasmBinary, print: () => undefined, printErr: () => undefined});
    })().catch(err => {
      libPromise = null;
      throw err;
    });
  }
  return libPromise;
}

function hasHeifError(obj: {readonly code?: unknown} | null | undefined): boolean {
  if (!obj || obj.code === undefined || obj.code === null) return false;
  if (typeof obj.code === 'number') return obj.code !== 0;
  if (typeof obj.code === 'object' && 'value' in obj.code) return (obj.code as {value: number}).value !== 0;
  return Boolean(obj.code);
}

export async function decodeHeic(bytes: Uint8Array, maxPixels?: number): Promise<HeicRaster> {
  const meta = parseHeicMeta(bytes);
  const cicp = cicpFromNclx(meta.nclx);
  const lib = await loadLibheif();
  const ctx = lib.heif_context_alloc();
  if (!ctx) throw new Error('HEIC decoder allocation failed.');
  let handle: HeifImageHandle | null = null;
  let img: HeifDecodedImage | null = null;
  try {
    const readErr = lib.heif_context_read_from_memory(ctx, bytes);
    if (readErr.code !== lib.heif_error_code.heif_error_Ok) {
      throw new Error(readErr.message || 'Invalid HEIC file.');
    }
    const primary = lib.heif_js_context_get_primary_image_handle(ctx);
    if (primary && !hasHeifError(primary)) {
      handle = primary;
    } else if (meta.primaryId !== null) {
      const byId = lib.heif_js_context_get_image_handle(ctx, meta.primaryId);
      if (byId && !hasHeifError(byId)) handle = byId;
    }
    if (!handle) {
      const list = lib.heif_js_context_get_list_of_top_level_image_IDs(ctx);
      if (Array.isArray(list) && list.length) {
        const chosen = meta.primaryId !== null && list.includes(meta.primaryId) ? meta.primaryId : list[0];
        const byList = lib.heif_js_context_get_image_handle(ctx, chosen);
        if (byList && !hasHeifError(byList)) handle = byList;
      }
    }
    if (!handle || hasHeifError(handle)) throw new Error(handle?.message || 'HEIC primary image unreadable.');
    const hw = lib.heif_image_handle_get_width(handle);
    const hh = lib.heif_image_handle_get_height(handle);
    if (maxPixels && hw > 0 && hh > 0 && hw * hh > maxPixels) {
      throw new Error(`Too large to convert on this device (${Math.round((hw * hh) / 1e6)} MP).`);
    }
    let lumaBits = meta.bitDepth;
    const ptr = handle.$$?.ptr;
    if (typeof ptr === 'number' && typeof lib._heif_image_handle_get_luma_bits_per_pixel === 'function') {
      const reported = lib._heif_image_handle_get_luma_bits_per_pixel(ptr);
      if (reported > 0) lumaBits = Math.max(lumaBits, reported);
    }
    const useWide = lumaBits > 8;
    const csRgb = lib.heif_colorspace.heif_colorspace_RGB;
    const chroma8 = lib.heif_chroma.heif_chroma_interleaved_RGBA;
    const chroma16 = lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE;
    img = lib.heif_js_decode_image2(handle, csRgb, useWide ? chroma16 : chroma8);
    let gotWide = useWide;
    if ((!img || hasHeifError(img) || !img.channels?.length) && useWide) {
      if (img?.image) lib.heif_image_release(img.image);
      img = lib.heif_js_decode_image2(handle, csRgb, chroma8);
      gotWide = false;
    }
    if (!img || hasHeifError(img) || !img.channels?.length) {
      throw new Error(img?.message || 'HEIC decode failed.');
    }
    const ch = img.channels.find(c => c.id === lib.heif_channel.heif_channel_interleaved) ?? img.channels[0];
    const width = ch.width || img.width || hw;
    const height = ch.height || img.height || hh;
    if (!(width > 0 && height > 0)) throw new Error('Invalid HEIC dimensions.');
    if (maxPixels && width * height > maxPixels) {
      throw new Error(`Too large to convert on this device (${Math.round((width * height) / 1e6)} MP).`);
    }
    const plane = ch.data;
    const color = meta.icc ? {icc: meta.icc} : cicp ? {colorSpace: cicp.colorSpace, transferFunction: cicp.transferFunction} : {};
    if (gotWide) {
      const stride = ch.stride || width * 8;
      const out = new Uint16Array(width * height * 4);
      const maxNative = (1 << lumaBits) - 1;
      let alreadyScaled = false;
      for (let check = 0; check < Math.min(plane.length - 1, 64); check += 2) {
        if ((plane[check] | (plane[check + 1] << 8)) > maxNative) { alreadyScaled = true; break; }
      }
      const shift = alreadyScaled && lumaBits < 16 ? 16 - lumaBits : 0;
      for (let y = 0; y < height; y++) {
        const rowOff = y * stride;
        const dstRow = y * width * 4;
        for (let i = 0; i < width * 4; i++) {
          const p = rowOff + i * 2;
          const v = plane[p] | (plane[p + 1] << 8);
          out[dstRow + i] = shift ? v >>> shift : v;
        }
      }
      return {data: out, width, height, bitDepth: lumaBits, ...color};
    }
    const stride = ch.stride || width * 4;
    const rowBytes = width * 4;
    const out = new Uint8Array(rowBytes * height);
    if (stride === rowBytes && plane.length >= out.length) out.set(plane.subarray(0, out.length));
    else for (let y = 0; y < height; y++) out.set(plane.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
    return {data: out, width, height, bitDepth: 8, ...color};
  } finally {
    if (img?.image) try { lib.heif_image_release(img.image); } catch { void 0; }
    if (handle) try { lib.heif_image_handle_release(handle); } catch { void 0; }
    try { lib.heif_context_free(ctx); } catch { void 0; }
  }
}
