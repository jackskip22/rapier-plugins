import libheifFactory, {type HeifDecodedImage, type HeifImageHandle, type LibHeifModule} from 'libheif-js/libheif-wasm/libheif.js';
import type {Raster} from './png.js';
import {exifTurn} from './carry.js';
import {cicpFromNclx, type HeicCicp, parseHeicMeta} from './heic-meta.js';

export {heicCicp, isHeic, parseHeicMeta} from './heic-meta.js';

declare const __LIBHEIF_WASM_Z__: string;

export interface HeicRaster {
  data: Uint8Array | Uint16Array;
  width: number;
  height: number;
  bitDepth: number;
  icc?: Uint8Array;
  colorSpace?: HeicCicp['colorSpace'];
  transferFunction?: HeicCicp['transferFunction'];
}

export function heicRaster({data, width, height, bitDepth, icc, colorSpace = 'srgb', transferFunction = 'srgb'}: HeicRaster): Raster {
  const top = 2 ** bitDepth - 1;
  const eight = data instanceof Uint8Array ? data : Uint8Array.from(data, v => (v * 255 + top / 2) / top);
  if (icc) return {data: eight, width, height, icc};
  return {data: eight, width, height, cicp: [{srgb: 1, 'display-p3': 12, rec2020: 9}[colorSpace], {srgb: 13, linear: 8, pq: 16, hlg: 18}[transferFunction]]};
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
  const picture = await decodeStored(bytes, maxPixels), turn = parseHeicMeta(bytes).turned ? 1 : exifTurn(bytes);
  if (turn === 1) return picture;
  const {data, width, height} = picture, across = turn > 4, w = across ? height : width, h = across ? width : height;
  const from = data instanceof Uint16Array ? new BigUint64Array(data.buffer, data.byteOffset, width * height) : new Uint32Array(data.buffer, data.byteOffset, width * height), to = new (from.constructor as Uint32ArrayConstructor)(w * h);
  const right = turn === 2 || turn === 3 || turn === 7 || turn === 8, down = turn === 3 || turn === 4 || turn === 6 || turn === 7;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = across ? y : x, b = across ? x : y;
    to[y * w + x] = (from as Uint32Array)[(down ? height - 1 - b : b) * width + (right ? width - 1 - a : a)];
  }
  return {...picture, data: data instanceof Uint16Array ? new Uint16Array(to.buffer) : new Uint8Array(to.buffer), width: w, height: h};
}
async function decodeStored(bytes: Uint8Array, maxPixels?: number): Promise<HeicRaster> {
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
