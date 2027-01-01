import {rewriteLinks, stillNames} from './links.js';
import {endingFor, join, planBatch, split, type Candidate, type Planned} from './plan.js';
import type {Check, Receipt} from './engine.js';
import {isRawExt, isVideoExt} from './format.js';
import {sha256} from './hash.js';
import {hasDepth, sourceWhole} from './whole.js';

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
  trash(path: string): Promise<void>;
}

export type Transformed = {bytes: Uint8Array; kept?: string; receipt?: Receipt; sound?: boolean} | {bytes: null; reason: string};
export interface Job {
  destExt: string;
  transform(bytes: Uint8Array, ext: string, signal?: AbortSignal): Promise<Transformed>;
  verify(source: Uint8Array, ext: string, output: Uint8Array, kept: string | undefined, receipt: Receipt | undefined): Promise<Check>;
  removeOriginals: boolean;
  keeps?: ReadonlySet<Kind>;
}
export type Kind = 'videos' | 'edited' | 'portrait';

export interface JournalEntry {src: string; dest: string; kept?: string; notes: string[]; removed: boolean; srcSize: number; srcSha: string; destSize: number; destSha: string}
export type Outcome =
  | {status: 'done'; src: string; dest: string; before: number; after: number; removed: boolean; chosen?: boolean; notes: string[]; kept?: string; srcSha: string; destSha: string}
  | {status: 'skipped'; src: string; reason: string};

const unchanged = (a: Stat | null, b: Stat | null) => !!a && !!b && a.size === b.size && a.mtime === b.mtime;

export const mayReplace = (input: Uint8Array, kept: string | undefined, check: Extract<Check, {ok: true}>): boolean =>
  !check.others && (kept === 'jpeg-bytes' || (check.whole ?? sourceWhole(input)));

export function plan(port: Pick<BatchPort, 'exists'>, candidates: Candidate[], destExt: string): Planned[] {
  return planBatch(candidates, destExt, p => port.exists(p));
}

export function pending(port: Pick<BatchPort, 'exists'>, candidates: Candidate[], destExt: string): {todo: Candidate[]; done: number} {
  const todo = candidates.filter(c => { const {dir, base, ext} = split(c.path); return !port.exists(join(dir, base, endingFor(ext, destExt))); });
  return {todo, done: candidates.length - todo.length};
}

async function relink(port: BatchPort, notes: string[], from: string, to: string): Promise<{ok: boolean; touched: string[]}> {
  const {base, ext} = split(to);
  const touched: string[] = [];
  let ok = true;
  for (const note of notes) {
    const refers = (t: string) => port.refersTo(note, t, from);
    try {
      let count = 0;
      await port.processNote(note, text => {
        const r = rewriteLinks(text, {refersTo: refers, finds: t => port.refersTo(note, t, to), destName: base + '.' + ext, destPath: to});
        count = r.count;
        return r.text;
      });
      if (stillNames(await port.readNote(note), from, refers)) ok = false;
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
  const check = await job.verify(input, split(src.path).ext, out.bytes, out.kept, out.receipt);
  if (!check.ok) return skip(check.reason);
  if (signal?.aborted) return skip('Canceled.');
  if (port.exists(dest)) return skip('A file appeared where the new picture goes.');
  const dates = before.ctime || before.mtime ? {ctime: before.ctime, mtime: before.mtime} : undefined;
  try { await port.create(dest, out.bytes, dates); } catch (e) { return skip(port.exists(dest) ? 'A file appeared where the new picture goes.' : (e as Error).message); }
  const destSha = await sha256(out.bytes);
  const fail = async (reason: string): Promise<Outcome> => {
    const now = await port.read(dest).catch(() => null);
    if (!now) return skip(reason);
    if (await sha256(now) !== destSha) return skip(`${reason} The new file was changed by something else and was left.`);
    try { await port.trash(dest); } catch { return skip(`${reason} The new file could not be moved to the trash.`); }
    return skip(reason);
  };
  const back = await port.read(dest).catch(() => null);
  if (!back || await sha256(back) !== destSha) return fail('The new file did not read back the same.');
  if (!unchanged(before, port.stat(src.path))) return fail('The picture changed while it was converted.');
  const notes = await port.noteReferrers(src.path);
  const linked = await relink(port, notes, src.path, dest);
  const others = await port.otherReferrers(src.path);
  let removed = false;
  const {dir, base, ext} = split(src.path), stands = (...paths: string[]) => paths.some(path => port.exists(path)), of: Record<Kind, () => boolean> = {
    videos: () => isVideoExt(ext),
    edited: () => stands(join(dir, base, 'AAE'), join(dir, base, 'aae')) || (isRawExt(ext) && stands(join(dir, base, 'xmp'), join(dir, base, 'XMP'), src.path + '.xmp', src.path + '.XMP')),
    portrait: () => hasDepth(input),
  };
  const chosen = job.removeOriginals && [...job.keeps ?? []].some(kind => of[kind]());
  if (job.removeOriginals && !chosen && !out.sound && mayReplace(input, out.kept, check) && linked.ok && others.length === 0 && unchanged(before, port.stat(src.path))) {
    const again = await port.read(src.path).catch(() => null);
    if (again && await sha256(again) === srcSha) {
      try { await port.trash(src.path); removed = true; } catch { removed = false; }
    }
  }
  return {status: 'done', src: src.path, dest, before: src.size, after: out.bytes.length, removed, ...(chosen && {chosen}), notes: linked.touched, kept: out.kept, srcSha, destSha};
}

export async function runBatch(port: BatchPort, job: Job, items: Planned[], signal: AbortSignal, onStep: (i: number, path: string, done: Outcome[]) => void | Promise<void> = () => undefined): Promise<Outcome[]> {
  const results: Outcome[] = [];
  for (let i = 0; i < items.length; i++) {
    if (signal.aborted) break;
    await onStep(i, items[i].src.path, results);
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

export async function undoRun(port: BatchPort, journal: JournalEntry[], recreate: (entry: JournalEntry) => Promise<Uint8Array | null>): Promise<{undone: number; left: Left[]; held: JournalEntry[]}> {
  let undone = 0;
  const left: Left[] = [], held: JournalEntry[] = [];
  for (const e of [...journal].reverse()) {
    const hold = (path: string, reason: string) => { left.push({path, reason}); held.unshift(e); };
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
      const {ctime, mtime} = port.stat(e.dest) ?? {};
      try { await port.create(e.src, bytes, {ctime, mtime}); } catch (error) { hold(e.src, port.exists(e.src) ? 'A file is now where the original was.' : (error as Error).message); continue; }
    }
    const notes = [...new Set([...await port.noteReferrers(e.dest), ...e.notes])];
    const r = await relink(port, notes, e.dest, e.src);
    if (!r.ok) { hold(e.dest, 'A link could not be put back.'); continue; }
    try { await port.trash(e.dest); } catch { hold(e.dest, 'The new file could not be moved to the trash.'); continue; }
    undone++;
  }
  return {undone, left, held};
}
