import type {Part} from './core/engine.js';

export type Show = (url: string) => boolean;

const WINDOW = 3;

export class LiveFrames {
  private queue: {url: string; delayMs: number}[] = [];
  private current: string | null = null;
  private due = 0;
  private timer = 0;
  private ended: (() => void) | null = null;
  private stopped = false;
  private waiting: (() => void)[] = [];
  private watching: Document | null = null;
  constructor(private readonly show: Show, private readonly active: () => boolean, public streaming = false) {}
  get over() { return this.stopped; }
  keep(): string | null {
    const url = this.stopped ? null : this.current;
    this.current = null; this.stop();
    return url;
  }
  add(part: Part): Promise<void> {
    if (this.stopped || (part.loops === 1 && !this.streaming)) return Promise.resolve();
    this.queue.push({url: URL.createObjectURL(new Blob([part.png as BlobPart], {type: 'image/png'})), delayMs: part.delayMs});
    this.pump();
    return this.queue.length < WINDOW ? Promise.resolve() : new Promise(resolve => { this.waiting.push(resolve); });
  }
  private release() {
    while (this.waiting.length && (this.stopped || this.queue.length < WINDOW)) this.waiting.shift()!();
  }
  private seen = () => { if (!this.watching?.hidden) { this.unwatch(); this.pump(); } };
  private unwatch() { this.watching?.removeEventListener('visibilitychange', this.seen); this.watching = null; }
  private pump() {
    if (this.timer || this.stopped) return;
    const next = this.queue[0];
    if (!next) {
      if (this.ended) this.timer = window.setTimeout(() => { this.timer = 0; this.ended?.(); }, Math.max(0, this.due - Date.now()));
      return;
    }
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (this.streaming && activeDocument.hidden) { this.watching = activeDocument; activeDocument.addEventListener('visibilitychange', this.seen); return; }
      const frame = this.queue.shift()!;
      if (!this.active() || !this.show(frame.url)) { URL.revokeObjectURL(frame.url); this.stop(); return; }
      if (this.current) URL.revokeObjectURL(this.current);
      this.current = frame.url;
      this.due = Date.now() + frame.delayMs;
      this.release();
      this.pump();
    }, Math.max(0, this.due - Date.now()));
  }
  finish(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise(resolve => { this.ended = resolve; this.pump(); });
  }
  stop() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.unwatch();
    for (const f of this.queue) URL.revokeObjectURL(f.url);
    this.queue = [];
    if (this.current) { const url = this.current; window.setTimeout(() => URL.revokeObjectURL(url), 1000); this.current = null; }
    this.release();
    this.ended?.();
  }
}
