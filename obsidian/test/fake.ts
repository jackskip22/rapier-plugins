import type {BatchPort, Stat} from '../src/core/batch.js';
import {resolveVaultLink} from '../src/core/links.js';

export class FakeVault implements BatchPort {
  files = new Map<string, {bytes: Uint8Array; mtime: number; ctime?: number}>();
  notes = new Map<string, string>();
  others = new Map<string, string[]>();
  trashed: string[] = [];
  clock = 1;
  hooks: {beforeCreate?: (p: string) => void; beforeProcess?: (note: string) => void; afterRead?: (p: string) => void} = {};
  failProcess = false;
  failTrash = false;

  add(path: string, bytes: Uint8Array, mtime?: number, ctime?: number) { this.files.set(path, {bytes, mtime: mtime ?? this.clock++, ctime}); }
  touch(path: string, bytes: Uint8Array) { this.files.set(path, {bytes, mtime: this.clock++}); }
  exists(p: string) { return this.files.has(p) || this.notes.has(p); }
  stat(p: string): Stat | null { const f = this.files.get(p); return f ? {size: f.bytes.length, mtime: f.mtime, ctime: f.ctime} : null; }
  async read(p: string) { const f = this.files.get(p); if (!f) throw new Error('missing ' + p); const b = f.bytes; this.hooks.afterRead?.(p); return b; }
  async create(p: string, b: Uint8Array, dates?: {ctime?: number; mtime?: number}) { this.hooks.beforeCreate?.(p); if (this.exists(p)) throw new Error('exists'); this.add(p, b, dates?.mtime, dates?.ctime); }
  noteReferrers() { return [...this.notes.keys()]; }
  otherReferrers(p: string) { return this.others.get(p) ?? []; }
  async processNote(n: string, change: (t: string) => string) {
    this.hooks.beforeProcess?.(n);
    if (this.failProcess) throw new Error('could not write');
    this.notes.set(n, change(this.notes.get(n)!));
  }
  async readNote(n: string) { return this.notes.get(n)!; }
  refersTo(note: string, target: string, file: string) { return resolveVaultLink([...this.files.keys()], note, target) === file; }
  async trash(p: string) { if (this.failTrash) throw new Error('trash failed'); this.files.delete(p); this.trashed.push(p); }
}
