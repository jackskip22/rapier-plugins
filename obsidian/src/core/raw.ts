import {encode} from 'jpegxl/max';
import {decode} from 'jpegxl/decode';
import {clearlySmaller, EFFORT, RAW_EFFORT, effortOf} from '../../jxl/choices.mjs';
import {inspect, isDng, madeOf, toJxlDng} from '../../jxl/dng.mjs';
import {formatOf} from '../../jxl/formats.mjs';
import {cameraDng, plainDng, unpack, type Unpacked} from '../../jxl/raw.mjs';
import RapierRaw from '../../images/vendor/libraw/libraw.cjs';
import {inflated} from './inflate.js';
import {hasHole} from './whole.js';
import type {Check, Converted, Receipt} from './engine.js';

declare const __LIBRAW_WASM_Z__: string;

const JXL_INSIDE = 52546;

const codec = async (operation: 'encode' | 'decode', input: unknown, options: object): Promise<unknown> => {
  if (operation === 'decode') return decode(input as Uint8Array, options);
  const made = await encode(input as never, options);
  if (!made.bytes) throw new Error(made.reason?.message ?? 'Not converted.');
  return made.bytes;
};

let wasm: Promise<Uint8Array> | undefined;
async function opened(input: Uint8Array): Promise<Unpacked> {
  const wasmBinary = await (wasm ??= inflated(__LIBRAW_WASM_Z__));
  const found = unpack(input, await RapierRaw({wasmBinary}));
  if (!found) throw new Error('Not converted.');
  return found;
}

const plainly = (e: unknown): string => {
  const {code, message, shown} = e as {code?: string; message?: string; shown?: boolean};
  return shown || !code ? message ?? 'Not converted.' : 'Not converted.';
};

export async function convertRaw(input: Uint8Array, ext: string, o: {quality: number; effort: number; keepRaw: boolean; maxPixels: number}): Promise<Converted> {
  try {
    const dng = isDng(input);
    if (!dng && formatOf(input, `raw.${ext}`)?.id !== 'camraw') return {bytes: null, reason: 'Not converted.'};
    const seen = dng ? inspect(input) : null;
    if (seen?.compression === JXL_INSIDE) return {bytes: null, reason: 'No smaller.'};
    const effort = o.effort === EFFORT.start ? RAW_EFFORT : effortOf(o.effort, EFFORT);
    const make = async (quality: number) => {
      const found = dng ? null : await opened(input);
      const pixels = seen ? seen.width * seen.height : found!.about.rawWidth * found!.about.rawHeight;
      if (pixels > o.maxPixels) throw new Error(`Too large to convert on this device (${Math.round(pixels / 1e6)} MP).`);
      return toJxlDng(found ? {...cameraDng(found, input), before: input.length} : input, {codec, effort, quality});
    };
    const quality = o.keepRaw ? 100 : o.quality;
    let made = await make(quality);
    if (!made.exact && !clearlySmaller(made.bytes.length, input.length)) made = await make(100);
    if (made.bytes.length >= input.length) return {bytes: null, reason: 'No smaller.'};
    return {bytes: made.bytes, kept: made.exact ? 'pixels' : 'lossy', look: 'photo', receipt: {quality: made.exact ? 100 : quality}};
  } catch (e) { return {bytes: null, reason: plainly(e)}; }
}

export async function verifyRaw(source: Uint8Array, made: Uint8Array, receipt: Receipt | undefined): Promise<Check> {
  const changed: Check = {ok: false, reason: 'The new file did not read back the same.'};
  try {
    const {quality} = receipt as {quality: number};
    if (!isDng(source)) {
      const found = await opened(source), {rawWidth, top, height, pictures, sure} = found.about, seen = found.values.slice(top * rawWidth, (top + height) * rawWidth);
      const whole = !!sure && !hasHole(new Uint8Array(seen.buffer));
      if (!await madeOf(made, plainDng(found, source), {codec, quality})) return changed;
      return {ok: true, whole, ...(pictures > 1 && {others: true})};
    }
    if (!await madeOf(made, source, {codec, quality})) return changed;
    const {digests} = inspect(source);
    return {ok: true, whole: [digests.new, digests.old].some(digest => digest?.some(Boolean)) || !hasHole(source)};
  } catch { return changed; }
}
