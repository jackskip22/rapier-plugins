import {countLinks, rewriteLinks} from './links.js';
import {join, planBatch, split, type Candidate, type Planned} from './plan.js';
import type {Check, Receipt} from './engine.js';
import {isVideoExt} from './format.js';
import {sha256} from './hash.js';
import {sourceWhole} from './whole.js';

export interface Stat {size: number; mtime: number; ctime?: number}

export interface BatchPort {
  exists(path: string): boolean;
  stat(path: string): Stat | null;
  read(path: string): Promise<Uint8Array>;
  create(path: string, bytes: Uint8Array, dates?: {ctime?: number; mtime?: number}): Promise<void>;
  noteReferrers(path: string): string[] | Promise<string[]>;
  otherReferrers(path: string): string[] | Promise<string[]>;
  processNote(path: string, change: (text: string) => string): Promise<void>;
  readNote(path: string): Promise<string>;
  refersTo(note: string, target: string, file: string): boolean;
  nameIsUnique(name: string): boolean;
  trash(path: string): Promise<void>;
}

export type Transformed = {bytes: Uint8Array; kept?: string; receipt?: Receipt} | {bytes: null; reason: string};
export interface Job {
  destExt: string;
  transform(bytes: Uint8Array, ext: string, signal?: AbortSignal): Promise<Transformed>;
  verify(source: Uint8Array, ext: string, output: Uint8Array, kept: string | undefined, receipt: Receipt | undefined): Promise<Check>;
  removeOriginals: boolean;
  removeVideos?: boolean;
}

export interface JournalEntry {src: string; dest: string; kept?: string; notes: string[]; removed: boolean; srcSize: number; srcSha: string; destSize: number; destSha: string}
export type Outcome =
  | {status: 'done'; src: string; dest: string; before: number; after: number; removed: boolean; notes: string[]; kept?: string; srcSha: string; destSha: string}
  | {status: 'skipped'; src: string; reason: string};

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const unchanged = (a: Stat | null, b: Stat | null) => !!a && !!b && a.size === b.size && a.mtime === b.mtime;

export function plan(port: Pick<BatchPort, 'exists'>, candidates: Candidate[], destExt: string): Planned[] {
  return planBatch(candidates, destExt, p => port.exists(p));
}

export function pending(port: Pick<BatchPort, 'exists'>, candidates: Candidate[], destExt: string): {todo: Candidate[]; done: number} {
  const todo = candidates.filter(c => { const {dir, base} = split(c.path); return !port.exists(join(dir, base, destExt)); });
  return {todo, done: candidates.length - todo.length};
}

async function relink(port: BatchPort, notes: string[], from: string, to: string): Promise<{ok: boolean; touched: string[]}> {
  const {base, ext} = split(to);
  const destName = base + '.' + ext;
  const touched: string[] = [];
  let ok = true;
  for (const note of notes) {
    const refers = (t: string) => port.refersTo(note, t, from);
    try {
      let count = 0;
      await port.processNote(note, text => {
        const r = rewriteLinks(text, {refersTo: refers, destName, destPath: to, nameIsUnique: port.nameIsUnique(destName)});
        count = r.count;
        return r.text;
      });
      if (countLinks(await port.readNote(note), refers) > 0) ok = false;
      if (count > 0) touched.push(note);
    } catch { ok = false; }
  }
  return {ok, touched};
}

async function convertOne(port: BatchPort, job: Job, item: Planned, signal?: AbortSignal): Promise<Outcome> {
  const {src, dest} = item;
  const skip = (reason: string): Outcome => ({status: 'skipped', src: src.path, reason});
  if (signal?.aborted) return skip('Canceled.');
  const before = port.stat(src.path);
  if (!before) return skip('The picture is gone.');
  if (before.size !== src.size || before.mtime !== src.mtime) return skip('The picture changed after it was listed.');
  const input = await port.read(src.path);
  const srcSha = await sha256(input);
  if (!unchanged(before, port.stat(src.path))) return skip('The picture changed while it was read.');
  const out = await job.transform(input, split(src.path).ext, signal);
  if (!out.bytes) return skip(out.reason);
  if (signal?.aborted) return skip('Canceled.');
  if (port.exists(dest)) return skip('A file appeared where the new picture goes.');
  const dates = before.ctime || before.mtime ? {ctime: before.ctime, mtime: before.mtime} : undefined;
  try { await port.create(dest, out.bytes, dates); } catch { return skip('A file appeared where the new picture goes.'); }
  const destSha = await sha256(out.bytes);
  const fail = async (reason: string): Promise<Outcome> => {
    const now = await port.read(dest).catch(() => null);
    if (!now) return skip(reason);
    if (await sha256(now) !== destSha) return skip(`${reason} The new file was changed by something else and was left.`);
    try { await port.trash(dest); } catch { return skip(`${reason} The new file could not be moved to the trash.`); }
    return skip(reason);
  };
  let check: Check;
  try {
    const back = await port.read(dest);
    if (!same(back, out.bytes)) return fail('The new file did not read back the same.');
    check = await job.verify(input, split(src.path).ext, back, out.kept, out.receipt);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  if (!check.ok) return fail(check.reason);
  if (!unchanged(before, port.stat(src.path))) return fail('The picture changed while it was converted.');
  const notes = await port.noteReferrers(src.path);
  const linked = await relink(port, notes, src.path, dest);
  const others = await port.otherReferrers(src.path);
  let removed = false;
  if ((isVideoExt(split(src.path).ext) ? job.removeVideos : job.removeOriginals) && !check.rounded && (out.kept === 'jpeg-bytes' || check.whole || sourceWhole(input)) && linked.ok && others.length === 0 && unchanged(before, port.stat(src.path))) {
    const again = await port.read(src.path).catch(() => null);
    if (again && await sha256(again) === srcSha) {
      try { await port.trash(src.path); removed = true; } catch { removed = false; }
    }
  }
  return {status: 'done', src: src.path, dest, before: src.size, after: out.bytes.length, removed, notes: linked.touched, kept: out.kept, srcSha, destSha};
}

export async function runBatch(port: BatchPort, job: Job, items: Planned[], signal: AbortSignal, onStep: (i: number, path: string) => void = () => undefined): Promise<Outcome[]> {
  const results: Outcome[] = [];
  for (let i = 0; i < items.length; i++) {
    if (signal.aborted) break;
    onStep(i, items[i].src.path);
    if (signal.aborted) break;
    try {
      const r = await convertOne(port, job, items[i], signal);
      if (signal.aborted && r.status === 'skipped') break;
      results.push(r);
    }
    catch (e) { if (signal.aborted) break; results.push({status: 'skipped', src: items[i].src.path, reason: e instanceof Error ? e.message : String(e)}); }
  }
  return results;
}

export const journalOf = (results: Outcome[]): JournalEntry[] =>
  results.flatMap(r => (r.status === 'done' ? [{src: r.src, dest: r.dest, kept: r.kept, notes: r.notes, removed: r.removed, srcSize: r.before, srcSha: r.srcSha, destSize: r.after, destSha: r.destSha}] : []));

export interface Left {path: string; reason: string}

export async function undoRun(port: BatchPort, journal: JournalEntry[], recreate: (entry: JournalEntry) => Promise<Uint8Array | null>): Promise<{undone: number; left: Left[]}> {
  let undone = 0;
  const left: Left[] = [];
  for (const e of [...journal].reverse()) {
    const hold = (path: string, reason: string) => { left.push({path, reason}); };
    const dest = port.exists(e.dest) ? await port.read(e.dest).catch(() => null) : null;
    if (!dest) { hold(e.dest, 'The new file is gone.'); continue; }
    if (dest.length !== e.destSize || await sha256(dest) !== e.destSha) { hold(e.dest, 'The new file was changed since it was made.'); continue; }
    const destOthers = await port.otherReferrers(e.dest);
    if (destOthers.length) { hold(e.dest, `Used by ${destOthers[0]}, which this plugin does not edit.`); continue; }
    if (port.exists(e.src)) {
      const src = await port.read(e.src).catch(() => null);
      if (!src || src.length !== e.srcSize || await sha256(src) !== e.srcSha) { hold(e.src, 'The original was changed or replaced since.'); continue; }
    } else {
      const bytes = await recreate(e).catch(() => null);
      if (!bytes) { hold(e.src, e.kept === 'lossy' ? 'The original was saved with loss, so it cannot be made again. It is in the trash.' : 'The original cannot be made again. It is in the trash.'); continue; }
      try { await port.create(e.src, bytes); } catch { hold(e.src, 'A file is now where the original was.'); continue; }
    }
    const notes = [...new Set([...await port.noteReferrers(e.dest), ...e.notes])];
    const r = await relink(port, notes, e.dest, e.src);
    if (!r.ok) { hold(e.dest, 'A link could not be put back.'); continue; }
    try { await port.trash(e.dest); } catch { hold(e.dest, 'The new file could not be moved to the trash.'); continue; }
    undone++;
  }
  return {undone, left};
}
