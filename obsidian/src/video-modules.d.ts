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

declare module '*/jxl/choices.mjs' {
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
