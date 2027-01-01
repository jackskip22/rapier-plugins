import type {Check, ConvertOptions, Converted, Kept, Part, Receipt, VideoAnimationInput} from './engine.js';
import type {Look} from '../../jxl/classify.mjs';

declare const __WORKER_SOURCE_Z__: string;

function unfold(b: Uint8Array): Uint8Array {
  let i = 0;
  const varint = () => { let x = 0, scale = 1, c: number; do { c = b[i++]; x += (c & 127) * scale; scale *= 128; } while (c > 127); return x; };
  const out = new Uint8Array(varint());
  for (let o = 0; ;) {
    const lit = varint();
    out.set(b.subarray(i, i + lit), o);
    i += lit; o += lit;
    if (o >= out.length) return out;
    const distance = varint(), length = varint();
    out.copyWithin(o, o - distance, o - distance + length);
    o += length;
  }
}

let code: Promise<Blob> | undefined;
export function workerCode(): Promise<Blob> {
  if (code) return code;
  const text = atob(__WORKER_SOURCE_Z__), packed = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) packed[i] = text.charCodeAt(i);
  code = new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')))
    .arrayBuffer().then(b => new Blob([unfold(new Uint8Array(b)) as BlobPart], {type: 'text/javascript'}));
  return code;
}

type Reply = {id: number; ok: true; result: unknown} | {id: number; ok: false; error: string} | {id: number; part: unknown};
type Pending = {resolve: (v: unknown) => void; reject: (e: Error) => void; part?: (v: unknown) => unknown};

class Lane {
  private worker: Worker | null = null;
  private starting: Promise<Worker> | null = null;
  private url: string | null = null;
  private next = 1;
  private pending = new Map<number, Pending>();

  constructor(private readonly lifetime: AbortSignal) {}

  private start(): Promise<Worker> {
    if (this.starting) return this.starting;
    const starting: Promise<Worker> = workerCode().then(code => {
      if (this.starting !== starting) throw new Error('The converter stopped.');
      return this.open(code);
    });
    this.starting = starting;
    starting.catch(() => { if (this.starting === starting) this.starting = null; });
    return starting;
  }

  private open(code: Blob): Worker {
    const url = URL.createObjectURL(code);
    let w: Worker;
    try { w = new Worker(url); }
    catch (e) { URL.revokeObjectURL(url); throw e; }
    w.onmessage = (e: MessageEvent<Reply>) => {
      const reply = e.data;
      const p = this.pending.get(reply.id);
      if (!p) return;
      if ('part' in reply) {
        const seq = (reply as {seq?: number}).seq;
        const ack = (more: unknown) => { if (this.worker === w && this.pending.get(reply.id) === p) w.postMessage({ack: reply.id, seq, stop: more === false}); };
        let taken: unknown;
        try { taken = p.part?.(reply.part); } catch { ack(false); return; }
        Promise.resolve(taken).then(ack, () => ack(false));
        return;
      }
      this.pending.delete(reply.id);
      if (reply.ok) p.resolve(reply.result); else p.reject(new Error(reply.error));
    };
    w.onerror = e => { if (this.worker === w) this.fail(new Error(e.message || 'The converter stopped.')); };
    this.worker = w;
    this.url = url;
    return w;
  }

  private fail(error: Error) {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.starting = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  stop() {
    this.fail(new Error('The converter stopped.'));
  }

  call<T>(op: string, args: unknown[], transfer: Transferable[] = [], signal?: AbortSignal, part?: (v: unknown) => unknown): Promise<T> {
    if (signal?.aborted) return Promise.reject(new DOMException('Canceled', 'AbortError'));
    if (this.lifetime.aborted) return Promise.reject(this.lifetime.reason as Error);
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      const onAbort = () => {
        this.pending.delete(id);
        this.fail(new Error('Canceled'));
        reject(new DOMException('Canceled', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      this.pending.set(id, {
        part,
        resolve: v => { signal?.removeEventListener('abort', onAbort); resolve(v as T); },
        reject: e => { signal?.removeEventListener('abort', onAbort); reject(e instanceof Error ? e : new Error(String(e))); },
      });
      this.start().then(w => { if (this.pending.has(id)) w.postMessage({id, op, args}, transfer); }).catch((e: unknown) => {
        const p = this.pending.get(id);
        this.pending.delete(id);
        p?.reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }
}

export class Engine {
  private readonly work: Lane;
  private readonly show: Lane;
  constructor(lifetime: AbortSignal) { this.work = new Lane(lifetime); this.show = new Lane(lifetime); }

  stop() { this.work.stop(); this.show.stop(); }

  private copy(bytes: Uint8Array): Uint8Array { return bytes.slice(); }

  convert(bytes: Uint8Array, ext: string, o: ConvertOptions, signal?: AbortSignal) {
    const b = this.copy(bytes);
    return this.work.call<Converted>('convert', [b, ext, o], [b.buffer], signal);
  }
  analyze(bytes: Uint8Array, ext: string, signal?: AbortSignal) {
    const b = this.copy(bytes);
    return this.work.call<{look: Look; width: number; height: number; kind: 'jpeg' | 'gif' | 'animation' | 'still' | 'lossy-webp' | 'separate-apng' | 'heic' | 'raw'}>('analyze', [b, ext], [b.buffer], signal);
  }
  toPng(bytes: Uint8Array) { const b = this.copy(bytes); return this.work.call<{bytes: Uint8Array}>('toPng', [b], [b.buffer]); }
  toJpeg(bytes: Uint8Array) { const b = this.copy(bytes); return this.work.call<Uint8Array>('toJpeg', [b], [b.buffer]); }
  canRestoreJpeg(bytes: Uint8Array) { const b = this.copy(bytes); return this.work.call<boolean>('canRestoreJpeg', [b], [b.buffer]); }
  remake(ext: string, jxl: Uint8Array, kept?: string) { const b = this.copy(jxl); return this.work.call<Uint8Array | null>('remake', [ext, b, kept], [b.buffer]); }
  display(bytes: Uint8Array, maxPixels: number, onPart?: (part: Part) => void | boolean | Promise<void | boolean>, keepBytes?: number) {
    const b = this.copy(bytes);
    return this.show.call<{png: Uint8Array; width: number; height: number; frames: number; animated: boolean; streamed?: true}>('display', [b, maxPixels, keepBytes], [b.buffer], undefined, onPart as ((v: unknown) => unknown) | undefined);
  }
  isAnimated(bytes: Uint8Array) { const b = this.copy(bytes); return this.show.call<boolean>('isAnimated', [b], [b.buffer]); }
  verifyJxl(source: Uint8Array, ext: string, jxl: Uint8Array, kept: Kept, receipt?: Receipt) {
    const a = this.copy(source), b = this.copy(jxl);
    return this.work.call<Check>('verifyJxl', [a, ext, b, kept, receipt], [a.buffer, b.buffer]);
  }
  verifyPng(jxl: Uint8Array, png: Uint8Array) {
    const a = this.copy(jxl), b = this.copy(png);
    return this.work.call<Check>('verifyPng', [a, b], [a.buffer, b.buffer]);
  }
  verifyJpeg(jpeg: Uint8Array) { const b = this.copy(jpeg); return this.work.call<Check>('verifyJpeg', [b], [b.buffer]); }
  encodeVideo(anim: VideoAnimationInput, o: {quality?: number; effort?: number; maxPixels?: number} = {}, signal?: AbortSignal) {
    const frames = anim.frames.map(f => ({data: this.copy(f.data), duration: f.duration}));
    return this.work.call<Converted>('encodeVideo', [{width: anim.width, height: anim.height, loops: anim.loops ?? 0, frames}, o], frames.map(f => f.data.buffer), signal);
  }
  verifyVideoJxl(jxl: Uint8Array, expected: {width: number; height: number; frames: number; seconds: number}) {
    const b = this.copy(jxl);
    return this.work.call<Check>('verifyVideoJxl', [b, expected], [b.buffer]);
  }
}
