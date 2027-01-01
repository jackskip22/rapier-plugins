declare module '*/family/video-trim.mjs' {
  export interface VideoTrimCredit { prefix?: string; label: string; href: string; suffix?: string }
  export interface VideoTrimChoice {
    start: number;
    end: number;
    resolution: number;
    width: number;
    height: number;
    duration: number;
    sourceWidth: number;
    sourceHeight: number;
  }
  export function openVideoTrim(
    source: Blob | File | Record<string, unknown>,
    options?: {
      document?: Document;
      container?: HTMLElement;
      mediabunny?: unknown;
      credit?: VideoTrimCredit;
      initialStart?: number;
      initialEnd?: number;
      initialResolution?: number;
      onReady?: (handle: { sheet: { close(reason?: string): void } }) => void;
    },
  ): Promise<VideoTrimChoice | null>;
}

declare module '*/jxl/mediabunny-reader.mjs' {
  export interface MediabunnyReadResult {
    width: number;
    height: number;
    loops: number;
    frames: { data: Uint8Array; duration: number }[];
    total: number;
    cut: boolean;
    sound: boolean;
  }
  export function createMediabunnyReader(M: unknown): {
    version: string;
    Mediabunny: unknown;
    probe(file: Blob, signal?: AbortSignal): Promise<{ width: number; height: number; origin: number; duration: number; sound: boolean }>;
    read(
      file: Blob,
      options: {
        signal?: AbortSignal;
        say?: (text: string) => void;
        progress?: (value: number) => void;
        start?: number;
        end?: number;
        fps?: number;
        longSide?: number;
        width?: number;
        height?: number;
        budget: number;
      },
      videoPlan: unknown,
    ): Promise<MediabunnyReadResult>;
  };
}

declare module '*/jxl/frames.mjs' {
  export const FRAME_PIXELS: number;
  export function videoPlan(width: number, height: number, seconds: number, options?: Record<string, unknown>): Record<string, unknown>;
  export function readVideo(file: Blob, options?: Record<string, unknown>): Promise<{
    width: number;
    height: number;
    loops: number;
    frames: { data: Uint8Array; duration: number }[];
    total: number;
    cut: boolean;
    sound: boolean;
  }>;
}

declare module '*/jxl/formats.mjs' {
  export interface Format {id: string; kind: 'still' | 'moving' | 'raw'; type: string; endings: readonly string[]; opens: string; looks(bytes: Uint8Array, name?: string): boolean}
  export const FORMATS: readonly Format[];
  export function formatOf(bytes: Uint8Array, name?: string): Format | null;
  export function formatNamed(name: string): Format | null;
}
declare module '*/jxl/raw.mjs' {
  export interface Unpacked {about: {rawWidth: number; rawHeight: number; top: number; height: number; pictures: number; sure: number}; values: Uint16Array; preview: Uint8Array | null}
  export interface Picture {tiff: object; node: object; raw: object}
  export function unpack(bytes: Uint8Array, part: unknown): Unpacked | null;
  export function cameraDng(found: Unpacked, bytes: Uint8Array): Picture;
  export function plainDng(found: Unpacked, bytes: Uint8Array): Uint8Array;
}
declare module '*/jxl/dng.mjs' {
  import type {Picture} from '*/jxl/raw.mjs';
  type Codec = (operation: 'encode' | 'decode', input: unknown, options: object) => Promise<unknown>;
  export function isDng(bytes: Uint8Array): boolean;
  export function inspect(bytes: Uint8Array): {compression: number; width: number; height: number; digests: {new: number[] | null; old: number[] | null}};
  export function toJxlDng(source: Uint8Array | Picture & {before: number}, options: {codec: Codec; effort: number; quality: number}): Promise<{bytes: Uint8Array; exact: boolean}>;
  export function madeOf(made: Uint8Array, source: Uint8Array, options: {codec: Codec; quality: number}): Promise<boolean>;
}
declare module '*/libraw/libraw.cjs' {
  export default function RapierRaw(options: {wasmBinary: Uint8Array}): Promise<unknown>;
}
declare module '*/jxl/classify.mjs' {
  export type Look = 'screenshot' | 'photo';
  export function classify(data: Uint8Array, width: number, height: number): {look: Look; distinct: number; top: number; soft: number};
}
declare module '*/images/turn.mjs' {
  export function turnOf(tiff: Uint8Array | null): number;
  export function uprightExif(tiff: Uint8Array): Uint8Array;
  export function uprightXmp(xmp: Uint8Array): Uint8Array;
  export function turned<T extends {data: Uint8Array | Uint16Array; width: number; height: number}>(picture: T, turn: number): T;
}
declare module '*/images/heic-head.mjs' {
  export interface HeicCicp {colorSpace: 'srgb' | 'display-p3' | 'rec2020'; transferFunction: 'srgb' | 'pq' | 'hlg' | 'linear'}
  export interface HeicMeta {primaryId: number | null; bitDepth: number; icc: Uint8Array | null; turned: boolean; size: {width: number; height: number} | null}
  export function isHeic(bytes: Uint8Array): boolean;
  export function parseHeicMeta(bytes: Uint8Array): HeicMeta;
  export function heicCicp(bytes: Uint8Array): HeicCicp | null;
  export function heicTurn(bytes: Uint8Array): number;
  export function heicSize(bytes: Uint8Array): HeicMeta['size'];
}
declare module '*/images/png-write.mjs' {
  export interface Picture {width: number; height: number; data: Uint8Array | Uint16Array}
  export function pngChunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer>;
  export function profileChunk(icc: Uint8Array): Promise<Uint8Array>;
  export function pngRows(picture: Picture, channels: 2 | 3 | 4): Promise<Uint8Array>;
  export function pngHead(width: number, height: number, channels: 2 | 3 | 4, deep: boolean): Uint8Array;
  export function pngFile(chunks: Uint8Array[]): Uint8Array;
  export function writePng(picture: Picture, colors?: Uint8Array[], gray?: boolean): Promise<Uint8Array>;
}
declare module '*/images/whole-picture.mjs' {
  export function pictureBroken(bytes: Uint8Array): boolean;
  export function scanBroken(error: unknown): boolean;
}
declare module '*/jxl/choices.mjs' {
  export const KEEP: {readonly jpeg: boolean; readonly raw: boolean; readonly screenshots: boolean};
  export function clearlySmaller(made: number, exact: number): boolean;
  export const RAW_EFFORT: number;
  export const NAMES: {readonly keep: string; readonly jpeg: string; readonly raw: string; readonly screenshots: string};
  export interface EffortRange { readonly min: number; readonly max: number; readonly start: number; readonly long?: number; readonly slow?: number }
  export const QUALITY: { readonly high: number; readonly veryhigh: number; readonly lossless: number };
  export const EFFORT: { readonly min: number; readonly max: number; readonly start: number };
  export const STILL_EFFORT: { readonly min: number; readonly max: number; readonly start: number; readonly long: number; readonly slow: number };
  export const SLOW_WORDS: string;
  export function effortOf(value: unknown, range?: EffortRange): number;
}

declare module '*/.test/mediabunny.cjs' {
  const Mediabunny: Record<string, unknown>;
  export default Mediabunny;
}
