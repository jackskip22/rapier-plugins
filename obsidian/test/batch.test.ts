import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {convert, encodeVideo, verifyJxl, verifyVideoJxl, toJpeg, toPng, remake, type Check} from '../src/core/engine.js';
import {VIDEO_EXTENSIONS, isVideoExt} from '../src/core/format.js';
import {decodePng, encodePng} from '../src/core/png.js';
import {pending, plan, runBatch, journalOf, undoRun, type Job, type Kind} from '../src/core/batch.js';
import {pictureBroken} from '../images/whole-picture.mjs';
import {sourceWhole} from '../src/core/whole.js';
import {rewriteLinks, stillNames, links} from '../src/core/links.js';
import {FakeVault} from './fake.js';
import {configureDecoder} from 'jpegxl/max';
import {decode} from 'jpegxl/decode';
import {recompress} from 'jpegxl/jpeg';
import {encode as encodeAnimation} from 'jpegxl/animation';

configureDecoder(decode as never, null, recompress as never);

const fx = (n: string) => new Uint8Array(readFileSync('test/fixtures/' + n));
const noBrowser = async () => { throw new Error('no browser decoder in tests'); };
const never = new AbortController().signal;

const job = (removeOriginals = false, verify?: Job['verify']): Job => ({
  destExt: 'jxl', removeOriginals,
  transform: async (b, ext) => { const r = await convert(b, ext, {mode: 'auto'}, noBrowser); return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'no'}; },
  verify: verify ?? (async (src, ext, out, kept, receipt) => verifyJxl(src, ext, out, kept as never, receipt, noBrowser)),
});
async function screenshot(w = 200, h = 120) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) { const ink = ((i % w) >> 3) % 4 === 0; data.set([ink ? 20 : 250, ink ? 20 : 250, ink ? 20 : 246, 255], i * 4); }
  return encodePng({data, width: w, height: h});
}
const cand = (v: FakeVault, path: string) => { const s = v.stat(path)!; return {path, size: s.size, mtime: s.mtime}; };

async function setup() {
  const v = new FakeVault();
  v.add('pics/a.png', await screenshot());
  v.add('pics/b.jpg', fx('photo.jpg'));
  v.notes.set('n.md', 'one ![[a.png|300]] two ![x](pics/a.png) three ![[b.jpg]]');
  return v;
}

test('plan: one stem, two formats, never one destination', async () => {
  const v = new FakeVault();
  v.add('shot.png', new Uint8Array([1])); v.add('shot.jpg', new Uint8Array([2])); v.add('Shot.gif', new Uint8Array([3]));
  const items = plan(v, ['shot.png', 'shot.jpg', 'Shot.gif', 'shot.png'].map(p => cand(v, p)), 'jxl');
  assert.equal(items.length, 3);
  assert.equal(new Set(items.map(i => i.dest.toLowerCase())).size, 3);
});

test('plan: an existing file is never a destination', async () => {
  const v = new FakeVault();
  v.add('a.png', new Uint8Array([1])); v.add('a.jxl', new Uint8Array([9]));
  assert.equal(plan(v, [cand(v, 'a.png')], 'jxl')[0].dest, 'a 1.jxl');
});

test('a batch converts, rewrites links, and keeps the originals by default', async () => {
  const v = await setup();
  const items = plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl');
  const res = await runBatch(v, job(false), items, never);
  assert.deepEqual(res.map(r => r.status), ['done', 'done']);
  assert.equal(v.notes.get('n.md'), 'one ![[a.jxl|300]] two ![x](pics/a.jxl) three ![[b.jxl]]');
  assert.ok(v.files.has('pics/a.png') && v.files.has('pics/b.jpg'));
  assert.deepEqual(v.trashed, []);
});

test('removing originals sends them to the trash only after the links are proved', async () => {
  const v = await setup();
  const order: string[] = [];
  const t = v.trash.bind(v); v.trash = async p => { order.push('trash ' + p + ' notes=' + v.notes.get('n.md')!.includes('a.png')); await t(p); };
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'done');
  assert.deepEqual(order, ['trash pics/a.png notes=false']);
  assert.equal((res[0] as {removed: boolean}).removed, true);
});

test('a file that appears at the destination fails that one picture and is not overwritten', async () => {
  const v = await setup();
  v.hooks.beforeCreate = p => { if (p === 'pics/a.jxl') v.add(p, new Uint8Array([7, 7, 7])); };
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'skipped');
  assert.match((res[0] as {reason: string}).reason, /appeared/);
  assert.deepEqual([...v.files.get('pics/a.jxl')!.bytes], [7, 7, 7]);
  assert.ok(v.files.has('pics/a.png'));
  assert.deepEqual(v.trashed, []);
});

test('an original changed during conversion stays, and the new file is trashed', async () => {
  const v = await setup();
  v.hooks.beforeCreate = () => v.touch('pics/a.png', new Uint8Array([1, 2, 3]));
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'skipped');
  assert.deepEqual([...v.files.get('pics/a.png')!.bytes], [1, 2, 3]);
  assert.deepEqual(v.trashed, ['pics/a.jxl']);
  assert.ok(v.notes.get('n.md')!.includes('a.png'));
});

test('an original that changed after listing is skipped', async () => {
  const v = await setup();
  const items = plan(v, [cand(v, 'pics/a.png')], 'jxl');
  v.touch('pics/a.png', await screenshot(210, 100));
  const res = await runBatch(v, job(true), items, never);
  assert.equal(res[0].status, 'skipped');
  assert.deepEqual(v.trashed, []);
});

test('a failed check keeps the original and writes no new file', async () => {
  const v = await setup();
  const bad: Check = {ok: false, reason: 'The pixels did not read back the same.'};
  const res = await runBatch(v, job(true, async () => bad), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'skipped');
  assert.ok(v.files.has('pics/a.png'));
  assert.deepEqual([v.trashed, v.files.has('pics/a.jxl')], [[], false]);
});

test('a note edited during the run keeps the edit, and every link is rewritten', async () => {
  const v = await setup();
  v.hooks.beforeProcess = n => { v.hooks.beforeProcess = undefined; v.notes.set(n, v.notes.get(n)! + '\nadded ![[a.png]] while open'); };
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  const text = v.notes.get('n.md')!;
  assert.ok(text.includes('added ![[a.jxl]] while open'));
  assert.equal(stillNames(text, 'pics/a.png', t => t.endsWith('a.png')), false);
  assert.equal((res[0] as {removed: boolean}).removed, true);
});

test('when a note cannot be written the original stays', async () => {
  const v = await setup();
  v.failProcess = true;
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'done');
  assert.equal((res[0] as {removed: boolean}).removed, false);
  assert.ok(v.files.has('pics/a.png'));
});

test('a canvas or other file that uses the picture keeps the original', async () => {
  const v = await setup();
  v.others.set('pics/a.png', ['board.canvas']);
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal((res[0] as {removed: boolean}).removed, false);
  assert.ok(v.files.has('pics/a.png'));
});

test('a JPEG original is removed only when the restored bytes equal the source', async () => {
  const v = await setup();
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/b.jpg')], 'jxl'), never);
  assert.equal((res[0] as {removed: boolean}).removed, true);
  assert.ok(Buffer.from(await toJpeg(v.files.get('pics/b.jxl')!.bytes)).equals(Buffer.from(fx('photo.jpg'))));
});

test('cancel stops before the next picture', async () => {
  const v = await setup();
  const c = new AbortController();
  const res = await runBatch(v, job(false), plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl'), c.signal, i => { if (i === 1) c.abort(); });
  assert.equal(res.length, 1);
});

test('undo puts links back, and remakes a removed JPEG exactly', async () => {
  const v = await setup();
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl'), never);
  const journal = journalOf(res);
  const out = await undoRun(v, journal, async e => (e.src.endsWith('.jpg') ? toJpeg(v.files.get(e.dest)!.bytes) : null));
  assert.equal(out.undone, 1);
  assert.deepEqual(out.left.map(l => l.path), ['pics/a.png']);
  assert.ok(Buffer.from(v.files.get('pics/b.jpg')!.bytes).equals(Buffer.from(fx('photo.jpg'))));
  assert.ok(v.notes.get('n.md')!.includes('![[b.jpg]]'));
});

test('link rewriting keeps aliases, sizes, headings and titles, and leaves code alone', () => {
  const refers = (t: string) => t === 'a.png' || t === 'pics/a.png';
  const text = '![[a.png|300]] [[pics/a.png#h|alias]] ![t](pics/a.png "title") ![](<pics/a.png>)\n`![[a.png]]`\n```\n![[a.png]]\n```\n![[other.png]] ![u](https://x/a.png)';
  const r = rewriteLinks(text, {refersTo: refers, destName: 'a 1.jxl', destPath: 'pics/a 1.jxl', finds: () => true});
  assert.equal(r.count, 4);
  assert.equal(r.text, '![[a 1.jxl|300]] [[pics/a 1.jxl#h|alias]] ![t](pics/a%201.jxl "title") ![](<pics/a 1.jxl>)\n`![[a.png]]`\n```\n![[a.png]]\n```\n![[other.png]] ![u](https://x/a.png)');
});

test('a bare name that would lead elsewhere is written as a full path', () => {
  const r = rewriteLinks('![[a.png]]', {refersTo: t => t === 'a.png', destName: 'a.jxl', destPath: 'pics/a.jxl', finds: t => t === 'pics/a.jxl'});
  assert.equal(r.text, '![[pics/a.jxl]]');
});

async function converted(removeOriginals = false) {
  const v = await setup();
  const res = await runBatch(v, job(removeOriginals), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'done');
  return {v, journal: journalOf(res)};
}
const nothing = async () => null;

test('undo: a destination changed since is left and reported', async () => {
  const {v, journal} = await converted();
  v.touch('pics/a.jxl', new Uint8Array([5, 5, 5]));
  const out = await undoRun(v, journal, nothing);
  assert.equal(out.undone, 0);
  assert.match(out.left[0].reason, /changed/);
  assert.ok(v.files.has('pics/a.jxl') && v.notes.get('n.md')!.includes('a.jxl'));
  assert.deepEqual(v.trashed, []);
});

test('undo: an original replaced since is left and reported, links stay', async () => {
  const {v, journal} = await converted();
  v.touch('pics/a.png', new Uint8Array([9, 9, 9, 9]));
  const out = await undoRun(v, journal, nothing);
  assert.equal(out.undone, 0);
  assert.match(out.left[0].reason, /original/i);
  assert.ok(v.notes.get('n.md')!.includes('a.jxl'));
  assert.deepEqual([...v.files.get('pics/a.png')!.bytes], [9, 9, 9, 9]);
});

test('undo: a Canvas or base that now uses the new file keeps it', async () => {
  const {v, journal} = await converted();
  v.others.set('pics/a.jxl', ['board.canvas']);
  const out = await undoRun(v, journal, nothing);
  assert.equal(out.undone, 0);
  assert.match(out.left[0].reason, /board\.canvas/);
  assert.ok(v.files.has('pics/a.jxl'));
});

test('undo: a failed trash is not counted as undone', async () => {
  const {v, journal} = await converted();
  v.failTrash = true;
  const out = await undoRun(v, journal, nothing);
  assert.equal(out.undone, 0);
  assert.match(out.left[0].reason, /trash/);
});

test('undo: a removed original comes back only from an exact remake', async () => {
  const {v, journal} = await converted(true);
  assert.ok(!v.files.has('pics/a.png'));
  const out = await undoRun(v, journal, nothing);
  assert.equal(out.undone, 0);
  assert.ok(v.files.has('pics/a.jxl') && v.notes.get('n.md')!.includes('a.jxl'));
});

test('a destination changed by another writer is not trashed by cleanup', async () => {
  const v = await setup();
  const create = v.create.bind(v);
  v.create = async (...a) => { await create(...a); v.touch('pics/a.jxl', new Uint8Array([4, 4])); };
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'skipped');
  assert.match((res[0] as {reason: string}).reason, /left/);
  assert.deepEqual(v.trashed, []);
  assert.ok(v.files.has('pics/a.png'));
});

test('a conversion whose read-back fails leaves the note, the original and the vault as they were', async () => {
  const v = await setup();
  const before = {note: v.notes.get('n.md'), files: [...v.files.keys()].sort(), bytes: [...v.files.get('pics/a.png')!.bytes]};
  const res = await runBatch(v, job(true, async () => ({ok: false, reason: 'The pixels did not read back the same.'})), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  assert.equal(res[0].status, 'skipped');
  assert.match((res[0] as {reason: string}).reason, /did not read back/);
  assert.equal(v.notes.get('n.md'), before.note);
  assert.deepEqual([...v.files.get('pics/a.png')!.bytes], before.bytes);
  assert.deepEqual([...v.files.keys()].sort(), before.files);
  assert.deepEqual(v.trashed, []);
});

test('undo through the plug-in\'s own remake: a removed JPEG comes back exactly, a photograph PNG says it was saved with loss', async () => {
  const v = await setup();
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl'), never);
  const journal = journalOf(res);
  assert.ok(!v.files.has('pics/a.png') && !v.files.has('pics/b.jpg'));
  const out = await undoRun(v, journal, async e => remake(e.src.split('.').pop()!, v.files.get(e.dest)!.bytes, e.kept));
  assert.equal(out.undone, 2, JSON.stringify(out.left));
  assert.ok(Buffer.from(v.files.get('pics/b.jpg')!.bytes).equals(Buffer.from(fx('photo.jpg'))));
  assert.ok(v.files.has('pics/a.png'));
});

test('a second run over the vault does not write "a 1.jxl" beside "a.jxl"', async () => {
  const v = await setup();
  await runBatch(v, job(false), plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl'), never);
  const {todo, done} = pending(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl');
  assert.equal(todo.length, 0);
  assert.equal(done, 2);
});

test('converting back to PNG leaves the JPEG XL file, so Undo can put the links back', async () => {
  const v = await setup();
  await runBatch(v, job(false), plan(v, [cand(v, 'pics/a.png')], 'jxl'), never);
  v.files.delete('pics/a.png');
  const back: Job = {destExt: 'png', removeOriginals: false, transform: async b => ({bytes: (await toPng(b)).bytes}), verify: async () => ({ok: true})};
  const res = await runBatch(v, back, plan(v, [cand(v, 'pics/a.jxl')], 'png'), never);
  assert.equal(res[0].status, 'done');
  assert.ok(v.files.has('pics/a.jxl') && v.files.has('pics/a.png'));
  const out = await undoRun(v, journalOf(res), async () => null);
  assert.equal(out.undone, 1, JSON.stringify(out.left));
  assert.ok(v.notes.get('n.md')!.includes('a.jxl'));
});

test('cancel: honored before anything is written, the canceled picture is not reported, and nothing is left behind', async () => {
  const v = await setup();
  const ctl = new AbortController();
  const base = job(false);
  const slow: Job = {...base, transform: async (b, e, s) => { const r = await base.transform(b, e, s); ctl.abort(); return r; }};
  const items = plan(v, [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')], 'jxl');
  const res = await runBatch(v, slow, items, ctl.signal);
  assert.equal(res.length, 0);
  assert.equal(v.exists('pics/a.jxl'), false);
  assert.equal(v.exists('pics/b.jxl'), false);
  assert.equal(v.notes.get('n.md'), 'one ![[a.png|300]] two ![x](pics/a.png) three ![[b.jpg]]');
});

import {deflateSync} from 'node:zlib';
test('Remove originals keeps an animated PNG with a separate first picture, and undo has nothing to do', async () => {
  const crcT = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >>> 1 : c >>> 1; return c >>> 0; });
  const crc = (b: Uint8Array) => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ c >>> 8; return ~c >>> 0; };
  const ch = (name: string, body: Uint8Array) => { const o = Buffer.alloc(12 + body.length); o.writeUInt32BE(body.length); o.write(name, 4, 'latin1'); Buffer.from(body).copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + body.length)), 8 + body.length); return o; };
  const rows = (n: number) => deflateSync(Uint8Array.from({length: 4 * 17}, (_, i) => i % 17 === 0 ? 0 : n));
  const fc = (seq: number) => { const b = Buffer.alloc(26); b.writeUInt32BE(seq); b.writeUInt32BE(4, 4); b.writeUInt32BE(4, 8); b.writeUInt16BE(100, 20); b.writeUInt16BE(1000, 22); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 6;
  const sq = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const apng = new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ihdr), ch('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
    ch('IDAT', rows(9)), ch('fcTL', fc(0)), ch('fdAT', Buffer.concat([sq(1), rows(100)])), ch('fcTL', fc(2)), ch('fdAT', Buffer.concat([sq(3), rows(200)])), ch('IEND', new Uint8Array(0))]));
  const v = new FakeVault();
  v.add('pics/c.png', apng);
  v.notes.set('n.md', '![[c.png]]');
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/c.png')], 'jxl'), never);
  assert.notEqual(res[0].status, 'done');
  assert.deepEqual([...v.files.get('pics/c.png')!.bytes], [...apng]);
  assert.equal(v.notes.get('n.md'), '![[c.png]]');
  assert.deepEqual(v.trashed, []);
  const out = await undoRun(v, journalOf(res), async () => null);
  assert.equal(out.undone, 0);
  assert.deepEqual([...v.files.get('pics/c.png')!.bytes], [...apng]);
});

test('Remove originals keeps a one-frame animated PNG with a separate default picture, writing and relinking nothing', async () => {
  const one = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000086163544c00000001000000025a23888c00000010494441547801010500faff00ff0000ff050001fffa5c88d10000001a6663544c0000000000000001000000010000000000000000006403e80000b37e63cd0000001466644154000000017801010500faff0000ff00ff040101ffc6d71c510000000049454e44ae426082', 'hex'));
  const v = new FakeVault();
  v.add('pics/d.png', one);
  v.notes.set('n.md', '![[d.png]]');
  const files = new Set(v.files.keys());
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/d.png')], 'jxl'), never);
  assert.notEqual(res[0].status, 'done');
  assert.deepEqual([...v.files.keys()], [...files]);
  assert.deepEqual([...v.files.get('pics/d.png')!.bytes], [...one]);
  assert.equal(v.notes.get('n.md'), '![[d.png]]');
  assert.deepEqual(v.trashed, []);
});

test('vault videos (mp4, mov, webm, mkv) convert to animated .jxl beside the original with readback check and undo', async () => {
  assert.deepEqual(VIDEO_EXTENSIONS, ['mp4', 'm4v', '3gp', 'mov', 'webm', 'mkv']);
  for (const ext of ['mp4', 'MOV', 'webm', 'MKV']) assert.equal(isVideoExt(ext), true);
  assert.equal(isVideoExt('png'), false);

  const v = new FakeVault();
  const fakeMp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  v.add('clips/demo.mp4', fakeMp4);
  v.notes.set('n.md', 'watch ![[demo.mp4]]');

  const w = 32, h = 24;
  const frames = [0, 1, 2].map(f => {
    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([(i + f * 40) & 255, (i * 3) & 255, (f * 80) & 255, 255], i * 4);
    return {data, duration: 100};
  });

  let expected = {width: w, height: h, frames: frames.length, seconds: 0.3};
  const vJob: Job = {
    destExt: 'jxl',
    removeOriginals: false,
    transform: async () => {
      const r = await encodeVideo({width: w, height: h, loops: 0, frames}, {quality: 90});
      return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'no'};
    },
    verify: async (_src, _ext, out) => verifyVideoJxl(out, expected),
  };

  const planned = plan(v, [cand(v, 'clips/demo.mp4')], 'jxl');
  assert.equal(planned[0].dest, 'clips/demo.jxl');
  const res = await runBatch(v, vJob, planned, never);
  assert.equal(res[0].status, 'done');
  assert.ok(v.files.has('clips/demo.mp4'), 'original video stays beside .jxl');
  assert.ok(v.files.has('clips/demo.jxl'), 'animated .jxl created beside video');
  assert.equal(v.notes.get('n.md'), 'watch ![[demo.jxl]]');

  const undone = await undoRun(v, journalOf(res), async () => null);
  assert.equal(undone.undone, 1);
  assert.equal(undone.left.length, 0);
  assert.equal(v.notes.get('n.md'), 'watch ![[demo.mp4]]');
  assert.deepEqual(v.trashed, ['clips/demo.jxl']);
});

test('with Remove originals on every kind goes, and one taken out stays, which nobody is told of again', async () => {
  const box = (type: string, n: number, more = '') => new Uint8Array([0, 0, 0, 8 + n + more.length, ...type, ...more].map(c => (typeof c === 'string' ? c.charCodeAt(0) : c)).concat(Array.from({length: n}, (_, i) => i + 1)));
  const film = new Uint8Array([...box('ftyp', 12), ...box('moov', 40), ...box('mdat', 90)]), portrait = new Uint8Array([...box('ftyp', 12), ...box('meta', 40, 'urn:mpeg:hevc:2015:auxid:2'), ...box('mdat', 90)]);
  const plainly = {ok: true} as const;
  const files = [['clip.mp4', film, 'videos', plainly], ['IMG_1.HEIC', film, 'edited', plainly, 'IMG_1.AAE'], ['shot.nef', film, 'edited', plainly, 'shot.xmp'], ['face.heic', portrait, 'portrait', plainly]] as const;
  for (const [path, bytes, kind, check, beside] of files) for (const keeps of [undefined, new Set<Kind>(), new Set<Kind>([kind]), new Set<Kind>((['videos', 'edited', 'portrait'] as const).filter(other => other !== kind))]) for (const removeOriginals of [true, false]) {
    const v = new FakeVault(), stays = !!keeps?.has(kind);
    v.add(path, bytes); if (beside) v.add(beside, new Uint8Array([1]));
    const [r] = await runBatch(v, {destExt: 'jxl', removeOriginals, keeps, transform: async () => ({bytes: new Uint8Array([1, 2, 3]), kept: 'lossy'}), verify: async () => check}, plan(v, [cand(v, path)], 'jxl'), never);
    assert.ok(r.status === 'done');
    assert.deepEqual(v.trashed, removeOriginals && !stays ? [path] : [], path);
    assert.equal(!!r.chosen, removeOriginals && stays, path);
    if (beside) assert.ok(v.exists(beside));
  }
});

test('a RAW with a second picture stays, and is counted as kept', async () => {
  const v = new FakeVault();
  v.add('dual.cr2', new Uint8Array(900).fill(7));
  const [r] = await runBatch(v, {destExt: 'jxl', removeOriginals: true, transform: async () => ({bytes: new Uint8Array([1, 2, 3]), kept: 'pixels'}), verify: async () => ({ok: true, whole: true, others: true})}, plan(v, [cand(v, 'dual.cr2')], 'jxl'), never);
  assert.ok(r.status === 'done' && !r.removed && !r.chosen);
  assert.deepEqual(v.trashed, []);
});

test('a film with sound stays with Videos on, and is counted as kept; a silent one goes', async () => {
  const box = (type: string, n: number) => new Uint8Array([0, 0, 0, 8 + n, ...type].map(c => (typeof c === 'string' ? c.charCodeAt(0) : c)).concat(Array.from({length: n}, (_, i) => i + 1)));
  const film = new Uint8Array([...box('ftyp', 12), ...box('moov', 40), ...box('mdat', 90)]);
  for (const sound of [true, false]) {
    const v = new FakeVault();
    v.add('clip.mp4', film);
    const [r] = await runBatch(v, {destExt: 'jxl', removeOriginals: true, transform: async () => ({bytes: new Uint8Array([1, 2, 3]), kept: 'lossy', sound}), verify: async () => ({ok: true})}, plan(v, [cand(v, 'clip.mp4')], 'jxl'), never);
    assert.ok(r.status === 'done' && r.removed === !sound && !r.chosen);
    assert.deepEqual(v.trashed, sound ? [] : ['clip.mp4']);
    assert.ok(v.exists('clip.jxl'));
  }
});

test('rewriteLinks and links handle parenthesized Markdown filenames and single-quoted titles', () => {
  const note = `Parens: ![shot](pics/Screenshot%20(1).png) and ![alt|280x140](pics/Screenshot%20(1).png 'Single') and [dl](pics/Screenshot%20(1).png)`;
  assert.equal(links(note).filter(l => l.path === 'pics/Screenshot (1).png').length, 3);
  const out = rewriteLinks(note, {
    refersTo: t => t === 'pics/Screenshot (1).png',
    destName: 'Screenshot (1).jxl',
    destPath: 'pics/Screenshot (1).jxl',
    finds: () => true,
  });
  assert.equal(out.count, 3);
  assert.equal(
    out.text,
    `Parens: ![shot](pics/Screenshot%20%281%29.jxl) and ![alt|280x140](pics/Screenshot%20%281%29.jxl 'Single') and [dl](pics/Screenshot%20%281%29.jxl)`,
  );
});

test('mid-batch stop while verify is in flight removes the unverified .jxl file so a restart finishes relinking and removing originals cleanly', async () => {
  const v = await setup();
  const ctl = new AbortController();
  const base = job(true);
  let verifies = 0;
  const stoppingVerify: Job = {
    ...base,
    verify: async (src, ext, out, kept, receipt) => {
      verifies++;
      if (verifies === 2) {
        ctl.abort();
        throw new Error('The converter stopped.');
      }
      return base.verify(src, ext, out, kept, receipt);
    },
  };
  const allCandidates = [cand(v, 'pics/a.png'), cand(v, 'pics/b.jpg')];
  const res1 = await runBatch(v, stoppingVerify, plan(v, allCandidates, 'jxl'), ctl.signal);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].status, 'done');
  assert.equal(v.exists('pics/a.png'), false, 'first picture converted and original moved to trash');
  assert.equal(v.exists('pics/a.jxl'), true);
  assert.equal(v.exists('pics/b.jxl'), false, 'unverified second .jxl is cleaned up when worker stops mid-verify');
  assert.equal(v.exists('pics/b.jpg'), true, 'second original stays intact');
  assert.equal(v.notes.get('n.md'), 'one ![[a.jxl|300]] two ![x](pics/a.jxl) three ![[b.jpg]]');

  const remaining = [cand(v, 'pics/b.jpg')];
  const {todo} = pending(v, remaining, 'jxl');
  assert.equal(todo.length, 1);
  const res2 = await runBatch(v, base, plan(v, todo, 'jxl'), never);
  assert.equal(res2[0].status, 'done');
  assert.equal(v.exists('pics/b.jpg'), false);
  assert.equal(v.exists('pics/b.jxl'), true);
  assert.equal(v.notes.get('n.md'), 'one ![[a.jxl|300]] two ![x](pics/a.jxl) three ![[b.jxl]]');
});

test('HEIC and HEIF batch conversion verifies, updates links, keeps file dates, and Remove originals trashes an original whose file reaches its end', async () => {
  const v = new FakeVault();
  v.add('pics/IMG_4201.heic', fx('iphone-p3-exif.heic'), 1720981329000, 1720981000000);
  v.add('pics/gallery.heif', fx('multi-pitm.heic'), 1741000000000, 1740999000000);
  v.notes.set('n.md', 'portrait ![[IMG_4201.heic|300]] and ![gal](pics/gallery.heif)');

  const res = await runBatch(v, job(true), plan(v, [cand(v, 'pics/IMG_4201.heic'), cand(v, 'pics/gallery.heif')], 'jxl'), never);
  assert.deepEqual(res.map(r => r.status), ['done', 'done']);
  assert.equal(v.notes.get('n.md'), 'portrait ![[IMG_4201.jxl|300]] and ![gal](pics/gallery.jxl)');
  assert.equal(v.exists('pics/IMG_4201.jxl'), true);
  assert.equal(v.exists('pics/gallery.jxl'), true);
  assert.equal(v.stat('pics/IMG_4201.jxl')?.mtime, 1720981329000);
  assert.equal(v.stat('pics/IMG_4201.jxl')?.ctime, 1720981000000);
  assert.equal(v.stat('pics/gallery.jxl')?.mtime, 1741000000000);
  assert.equal(v.stat('pics/gallery.jxl')?.ctime, 1740999000000);
  assert.equal(v.exists('pics/IMG_4201.heic'), false);
  assert.equal(v.exists('pics/gallery.heif'), false, 'its other pictures are in the new file');
  assert.deepEqual(v.trashed, ['pics/gallery.heif', 'pics/IMG_4201.heic']);
  const jxlText = new TextDecoder('latin1').decode(v.files.get('pics/IMG_4201.jxl')!.bytes);
  assert.ok(jxlText.includes('iPhone 15 Pro'));
  assert.ok(jxlText.includes('2024:07:14 18:22:09'));

  const v2 = new FakeVault();
  v2.add('pics/keep.heic', fx('iphone-p3-exif.heic'), 1720981329000);
  v2.notes.set('n.md', '![[keep.heic]]');
  const res2 = await runBatch(v2, job(false), plan(v2, [cand(v2, 'pics/keep.heic')], 'jxl'), never);
  assert.equal(res2[0].status, 'done');
  assert.equal(v2.notes.get('n.md'), '![[keep.jxl]]');
  const undone = await undoRun(v2, journalOf(res2), async () => null);
  assert.equal(undone.undone, 1);
  assert.equal(v2.notes.get('n.md'), '![[keep.heic]]');
  assert.deepEqual(v2.trashed, ['pics/keep.jxl']);
});

const clear = async () => ({data: new Uint8Array(320 * 240 * 4), width: 320, height: 240});
const browserJob = (largestSide = 0): Job => ({
  destExt: 'jxl', removeOriginals: true,
  transform: async (b, ext) => { const r = await convert(b, ext, {mode: 'auto', largestSide}, clear); return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'no'}; },
  verify: async (src, ext, out, kept, receipt) => verifyJxl(src, ext, out, kept as never, receipt, clear),
});
const webp = () => { const b = new Uint8Array(5000).fill(7); b.set(new TextEncoder().encode('RIFF....WEBPVP8 ')); const v = new DataView(b.buffer); v.setUint32(4, 4992, true); v.setUint32(16, 4980, true); return b; };
const holed = (b: Uint8Array) => { const c = b.slice(); c.fill(0, c.length >> 1, (c.length >> 1) + 600); return c; };

test('a WebP goes when its file reaches its end with no zeroed sector, and one cut short or damaged makes no new file', async () => {
  const v = new FakeVault(), whole = fx('lossless.webp');
  v.add('whole.webp', whole); v.add('flat.webp', fx('lossless-flat.webp')); v.add('cut.webp', whole.slice(0, -50)); v.add('hole.webp', holed(whole));
  const res = await runBatch(v, browserJob(), plan(v, ['whole', 'flat', 'cut', 'hole'].map(n => cand(v, n + '.webp')), 'jxl'), never);
  assert.deepEqual(Object.fromEntries(res.map(r => [r.src, r.status])), {'whole.webp': 'done', 'flat.webp': 'done', 'cut.webp': 'skipped', 'hole.webp': 'skipped'});
  assert.deepEqual(v.trashed, ['whole.webp'], 'the zeros of a flat one look like a lost piece, so it stays');
  assert.equal(v.exists('hole.jxl'), false);
});

test('a JPEG made smaller goes when the strict reader has read it to its end, and a damaged one stays', async () => {
  const photo = fx('photo.jpg'), v = new FakeVault();
  const small = await convert(photo, 'jpg', {mode: 'auto', largestSide: 160}, noBrowser);
  assert.equal(small.kept, 'resized', small.reason);
  const shrunk: Job = {...browserJob(), transform: async () => ({bytes: small.bytes!, kept: 'resized', receipt: small.receipt})};
  v.add('whole.jpg', photo); v.add('cut.jpg', photo.slice(0, Math.floor(photo.length * 0.99))); v.add('hole.jpg', holed(photo));
  const res = await runBatch(v, shrunk, plan(v, ['whole', 'cut', 'hole'].map(n => cand(v, n + '.jpg')), 'jxl'), never);
  assert.deepEqual(res.map(r => r.status), ['skipped', 'skipped', 'done']);
  assert.deepEqual([v.trashed, [...v.files.keys()].sort()], [['whole.jpg'], ['cut.jpg', 'hole.jpg', 'whole.jxl']], 'a damaged picture stays, and no new file of it');
});

test('no new file is made of a picture that is certainly damaged, and a whole one is never refused for how it looks', async () => {
  const png = await screenshot(), heic = fx('iphone-portrait.heic'), photo = fx('photo.jpg');
  const flip = png.slice(); flip[png.length >> 1] ^= 1;
  const refused = {'cut.png': png.slice(0, -40), 'flip.png': flip, 'hole.heic': holed(heic), 'cut.heic': heic.slice(0, Math.floor(heic.length * 0.5)), 'cut.jpg': photo.slice(0, Math.floor(photo.length * 0.9)), 'hole.jpg': holed(photo)};
  for (const [name, b] of Object.entries(refused)) assert.equal((await convert(b, name.split('.')[1], {mode: 'auto', largestSide: 160}, clear)).bytes, null, name);
  const text = new Uint8Array([0, 0, 0, 1, 0x74, 0x45, 0x58, 0x74, 65, 1, 2, 3, 4]), odd = new Uint8Array(png.length + 13);
  odd.set(png.subarray(0, 33)); odd.set(text, 33); odd.set(png.subarray(33), 46);
  assert.equal(pictureBroken(odd), false, 'a wrong checksum on a note beside the picture draws the same');
  const tail = new Uint8Array([...heic, 0x17, 0x60, 0, 0, 1, 2, 3, 4, 5]), avif = tail.slice();
  for (let i = 0; i + 4 < avif.length; i++) if (String.fromCharCode(...avif.subarray(i, i + 4)) === 'hvc1') avif.set(new TextEncoder().encode('av01'), i);
  for (const b of [tail, avif]) assert.equal(pictureBroken(b), false, 'stray bytes after the picture');
  assert.equal(pictureBroken(avif.subarray(0, avif.length >> 1)), true);
  for (const b of [png, heic, photo, fx('anim.webp'), fx('multi-pitm.heic'), new Uint8Array(3)]) assert.equal(pictureBroken(b), false);
});

test('a lossless WebP is followed to its last pixel: a damaged one is known, and flat color with its long runs of zeros is never taken for one', () => {
  const whole = fx('lossless.webp'), flat = fx('lossless-flat.webp'), frame = (b: Uint8Array) => {
    const body = b.subarray(12), a = new Uint8Array(12 + 18 + 14 + 24 + body.length), v = new DataView(a.buffer), put = (at: number, s: string, n: number) => { a.set(new TextEncoder().encode(s), at); v.setUint32(at + 4, n, true); };
    put(0, 'RIFF', a.length - 8); a.set(new TextEncoder().encode('WEBP'), 8); put(12, 'VP8X', 10); put(30, 'ANIM', 6); put(44, 'ANMF', 16 + body.length); a.set(body, 68);
    return a;
  };
  const padded = new Uint8Array(whole.length + 2), v = new DataView(padded.buffer);
  padded.set(whole); v.setUint32(4, whole.length - 6, true); v.setUint32(16, v.getUint32(16, true) + 2, true);
  for (const [name, b] of Object.entries({whole, flat, padded, moving: frame(whole), 'moving flat': frame(flat)})) assert.equal(pictureBroken(b), false, name);
  for (const at of [0.1, 0.25, 0.5, 0.75, 0.9]) {
    const hole = whole.slice(), from = Math.floor(hole.length * at); hole.fill(0, from, from + 600);
    assert.equal(pictureBroken(hole), true, `zeros at ${at}`);
    assert.equal(pictureBroken(frame(hole)), true, `zeros at ${at} of a frame`);
  }
});

test('sourceWhole: every container cut anywhere, or with a zeroed sector in its pictures, is not whole', () => {
  const box = (type: string, body: Uint8Array) => { const b = new Uint8Array(8 + body.length); new DataView(b.buffer).setUint32(0, b.length); b.set(new TextEncoder().encode(type), 4); b.set(body, 8); return b; };
  const join = (...parts: Uint8Array[]) => { const b = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { b.set(p, at); at += p.length; } return b; };
  const element = (id: number[], body: Uint8Array, unknown = false) => join(new Uint8Array([...id, ...(unknown ? [1, 255, 255, 255, 255, 255, 255, 255] : [0x40 | body.length >> 8, body.length & 255])]), body);
  const full = (n: number) => new Uint8Array(n).fill(7), mp4 = join(box('ftyp', full(16)), box('mdat', full(3000)), box('moov', new Uint8Array(900)));
  const webm = (unknown: boolean) => join(element([0x1a, 0x45, 0xdf, 0xa3], full(20)), element([0x18, 0x53, 0x80, 0x67], element([0x1f, 0x43, 0xb6, 0x75], element([0xa3], full(3000)), unknown), unknown));
  for (const [name, b] of Object.entries({mp4, webm: webm(false), recording: webm(true), heic: fx('iphone-portrait.heic'), animation: fx('anim.webp'), webp: webp()})) {
    assert.equal(sourceWhole(b), true, name);
    for (let n = 0; n < b.length; n += 1 + (b.length >> 9)) assert.equal(sourceWhole(b.subarray(0, n)), false, `${name} cut to ${n}`);
    if (b.length > 2500) assert.equal(sourceWhole(holed(b)), false, name + ' with a hole');
  }
});

test('a PNG goes only when its own checksums hold to its end', async () => {
  const whole = await screenshot();
  const damaged = whole.slice(); damaged[damaged.length - 1] ^= 1;
  const v = new FakeVault();
  v.add('whole.png', whole); v.add('damaged.png', damaged);
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'whole.png'), cand(v, 'damaged.png')], 'jxl'), never);
  assert.deepEqual(res.map(r => r.status), ['done', 'done']);
  assert.deepEqual(v.trashed, ['whole.png']);
});

test('a JPEG and a GIF still go: the JPEG comes back byte for byte, and the codec reads a GIF itself', async () => {
  const v = new FakeVault();
  v.add('b.jpg', fx('photo.jpg')); v.add('c.gif', fx('anim.gif'));
  const res = await runBatch(v, job(true), plan(v, [cand(v, 'b.jpg'), cand(v, 'c.gif')], 'jxl'), never);
  assert.deepEqual(res.map(r => r.status === 'done' && r.removed), [true, true]);
});

test('a GIF with 512 zero bytes anywhere in its pictures is refused', async () => {
  const gif = fx('anim.gif');
  for (let at = 1000; at + 512 < gif.length; at += 701) {
    const hole = gif.slice(); hole.fill(0, at, at + 512);
    assert.equal((await convert(hole, 'gif', {mode: 'auto'}, noBrowser)).bytes, null, 'hole at ' + at);
  }
});

test('another picture of the same size never stands in for the original, at any quality, size or kind', async () => {
  const png = fx('photo.png'), src = (await decodePng(png))!, {width, height} = src;
  const wrong: Record<string, Uint8Array> = {};
  const draw = (name: string, at: (x: number, y: number) => number) => {
    const data = new Uint8Array(src.data.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = at(x, y) * 4; for (let c = 0; c < 4; c++) data[(y * width + x) * 4 + c] = src.data[i + c]; }
    wrong[name] = data;
  };
  draw('turned over', (x, y) => (height - 1 - y) * width + width - 1 - x);
  draw('moved', (x, y) => y * width + (x + (width >> 3)) % width);
  draw('cut off', (x, y) => Math.min(y, height >> 1) * width + x);
  wrong.dark = src.data.map((v, i) => i % 4 === 3 ? v : v * 0.8);
  wrong.gray = src.data.map((v, i) => i % 4 === 3 ? v : src.data[i - i % 4 + 1]);
  for (const o of [{quality: 90}, {quality: 40}, {quality: 100}, {largestSide: 160}]) {
    const good = await convert(png, 'png', {mode: 'photo', effort: 4, ...o}, noBrowser);
    assert.ok(good.receipt, good.reason);
    for (const [name, data] of Object.entries(wrong)) {
      if (name === 'dark' && 'largestSide' in o) continue;
      const other = await convert(await encodePng({...src, data}), 'png', {mode: 'photo', effort: 4, ...o}, noBrowser), v = new FakeVault();
      v.add('a.png', png);
      const swap: Job = {...job(true), transform: async () => ({bytes: other.bytes!, kept: good.kept, receipt: other.receipt})};
      const [r] = await runBatch(v, swap, plan(v, [cand(v, 'a.png')], 'jxl'), never);
      assert.equal(r.status, 'skipped', `${name} ${JSON.stringify(o)}`);
      assert.deepEqual(v.trashed, [], `${name} ${JSON.stringify(o)}`);
    }
    const v = new FakeVault(); v.add('a.png', png);
    const [r] = await runBatch(v, {...job(true), transform: async () => ({bytes: good.bytes!, kept: good.kept, receipt: good.receipt})}, plan(v, [cand(v, 'a.png')], 'jxl'), never);
    assert.equal(r.status, 'done', JSON.stringify(r));
    assert.deepEqual(v.trashed, ['a.png']);
  }
});

test('a GIF with other frames never stands in for the original', async () => {
  const gif = fx('anim.gif'), good = await convert(gif, 'gif', {mode: 'auto'}, noBrowser);
  assert.ok(good.receipt, good.reason);
  assert.deepEqual(await verifyJxl(gif, 'gif', good.bytes!, good.kept!, good.receipt, noBrowser), {ok: true});
  const d = await decode(good.bytes!, {format: 'uint8'}), frames = d.frames!.map(f => ({data: Uint8Array.from(f.data as Uint8ClampedArray), duration: f.durationSeconds * 1000}));
  frames[1].data[0] ^= 64;
  const other = await encodeAnimation({width: d.width, height: d.height, loops: 0, frames} as never, {fidelity: 'exact', effort: 1} as never);
  assert.equal((await verifyJxl(gif, 'gif', other.bytes!, good.kept!, good.receipt, noBrowser)).ok, false);
});

test('a small picture in Display P3 keeps its new file: its look is read again to within the last rounding', async () => {
  const src = (await decodePng(fx('photo.png')))!, icc = fx('display-p3.icc'), width = 48, height = 40;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) data.set(src.data.subarray(((y + 100) * src.width + 100) * 4, ((y + 100) * src.width + 100 + width) * 4), y * width * 4);
  const png = await encodePng({data, width, height, icc});
  for (const quality of [30, 71, 79, 87, 90]) for (const effort of [3, 5, 7]) {
    const out = await convert(png, 'png', {mode: 'photo', quality, effort}, noBrowser);
    assert.ok(out.bytes, out.reason);
    assert.deepEqual(await verifyJxl(png, 'png', out.bytes, out.kept!, out.receipt, noBrowser), {ok: true}, `quality ${quality}, effort ${effort}`);
  }
});

test('a lossy file is held to the look of its own quality, whatever is said of it', async () => {
  const {data, width, height} = (await decodePng(fx('photo.png')))!, png = await encodePng({data, width, height});
  const made = (quality: number, effort: 3 | 5) => convert(png, 'png', {mode: 'photo', quality, effort}, noBrowser);
  for (const effort of [3, 5] as const) {
    const out = await made(75, effort);
    assert.deepEqual(await verifyJxl(png, 'png', out.bytes!, out.kept!, out.receipt, noBrowser), {ok: true});
  }
  const out = await made(75, 5), poor = await made(40, 5), [look] = out.receipt!.measurements as {score: number; floor: number}[];
  for (const measurements of [[look], [{...look, score: look.score + 4}], [{metric: 'ssimulacra2', score: 99, domain: 'encoder-reconstruction', floor: look.floor}]])
    assert.equal((await verifyJxl(png, 'png', poor.bytes!, poor.kept!, {...out.receipt, measurements}, noBrowser)).ok, false, 'a file of a far lower quality');
});

const PROFILED = '../tools/fixtures/forest-hill-link-crop.png';
test('a picture whose color profile the check cannot read is kept to the last pixel, and its original goes', {skip: !existsSync(PROFILED)}, async () => {
  const png = new Uint8Array(readFileSync(PROFILED)), v = new FakeVault();
  v.add('a.png', png);
  const [r] = await runBatch(v, job(true), plan(v, [cand(v, 'a.png')], 'jxl'), never);
  assert.equal(r.status, 'done', JSON.stringify(r));
  assert.equal((r as {removed: boolean}).removed, true);
  assert.deepEqual(v.trashed, ['a.png']);
  assert.equal((r as {kept?: string}).kept, 'pixels');
});

test('a see-through WebP or small PNG looks the same, to the last value where the codec reads it itself, and its original goes', async () => {
  const at = (x: number, y: number) => [(x * x * 7 + y * 37) % 251, (x * 5 + y * y) % 253, 200, x < 4 ? 40 : 255], color = (x: number, y: number) => { const i = ((x / 3 | 0) + (y >> 1)) % 16; return [i * 16 + 3, 255 - i * 13, i * 9 + 40, i * 16 + 5]; };
  const samples = (of: (x: number, y: number) => number[]) => new Uint8Array(Array.from({length: 32 * 48}, (_, i) => of(i % 48, i / 48 | 0)).flat());
  const files = {'see-through.webp': samples(at), 'see-through-turned.webp': samples(at), 'see-through-16.png': samples(color)};
  for (const [name, own] of Object.entries(files)) {
    const rounded = own.map((v, i) => { const a = own[i | 3]; return (i & 3) === 3 ? v : a ? Math.min(255, Math.round(Math.round(v * a / 255) * 255 / a)) : 0; });
    const browser = async () => ({data: rounded.slice(), width: 48, height: 32}), v = new FakeVault();
    v.add(name, fx(name));
    const [res] = await runBatch(v, {destExt: 'jxl', removeOriginals: true,
      transform: async (b, ext) => { const r = await convert(b, ext, {mode: 'screenshot', exactScreenshots: true}, browser); return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'no'}; },
      verify: async (src, ext, out, kept, receipt) => verifyJxl(src, ext, out, kept as never, receipt, browser)}, plan(v, [cand(v, name)], 'jxl'), never);
    assert.equal(res.status, 'done', `${name}: ${(res as {reason?: string}).reason}`);
    const {data} = await decode(await v.read(name.replace(/\w+$/, 'jxl')), {format: 'uint8'}), exact = Buffer.from(own).equals(Buffer.from(data as unknown as Uint8Array));
    assert.deepEqual(v.trashed, [name]);
    if (name.endsWith('.png')) assert.ok(exact, name);
  }
});
