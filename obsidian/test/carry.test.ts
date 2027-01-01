import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {brotliDecompressSync, deflateSync} from 'node:zlib';
import {readBox} from '../images/jxl/v7/heic-items.mjs';
import {isParts, packParts, unpackParts} from '../images/jxl/v7/carried-box.mjs';
import {header, inspect} from 'jpegxl/metadata';
import {carried, carry, partsOf} from '../src/core/carry.js';
import {decodePng, encodePng} from '../src/core/png.js';
import {convert, remake, verifyJxl} from '../src/core/engine.js';
import {runBatch, plan, type Job} from '../src/core/batch.js';
import {FakeVault} from './fake.js';

const fx = (n: string) => new Uint8Array(readFileSync('test/fixtures/' + n));
const text = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
const join = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const be = (n: number) => new Uint8Array([n >>> 24, n >>> 16, n >>> 8, n]), le = (n: number) => be(n).reverse();
const crc = (b: Uint8Array) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return be(~c); };
const chunk = (name: string, body: Uint8Array) => { const t = join(text(name), body); return join(be(body.length), t, crc(t)); };
const withChunk = (png: Uint8Array, name: string, body: Uint8Array) => join(png.subarray(0, 33), chunk(name, body), png.subarray(33));
const exif = (orientation = 1) => join(text('II*\0'), le(8), new Uint8Array([1, 0, 0x12, 1, 3, 0]), le(1), le(orientation), le(0));
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF/></x:xmpmeta>';
const riff = (webp: Uint8Array, name: string, body: Uint8Array) => { const out = join(webp, text(name), le(body.length), body, new Uint8Array(body.length & 1)); out.set(le(out.length - 8), 4); return out; };
const segment = (jpeg: Uint8Array, marker: number, body: Uint8Array) => join(jpeg.subarray(0, 2), new Uint8Array([0xff, marker, body.length + 2 >> 8, body.length + 2 & 255]), body, jpeg.subarray(2));

const plain = async () => { const p = (await decodePng(fx('photo.png')))!; return encodePng({data: p.data, width: p.width, height: p.height}); };

const words = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const listed = (b: Uint8Array) => partsOf(b).other.map(p => p.name);

test('what goes along with a PNG: every chunk that does not draw it, known or not, and what follows its end', async () => {
  const png = await plain();
  assert.deepEqual(partsOf(png), {other: []});
  const names = ['tIME', 'pHYs', 'tEXt', 'zTXt', 'bKGD', 'gAMA', 'cHRM', 'cICP', 'sBIT', 'mkBF', 'vpAg', 'abCd'];
  const full = join(names.reduceRight((b, name) => withChunk(b, name, text(name + ' body')), png), text('a zip'));
  assert.deepEqual(listed(full), [...names, 'end']);
  for (const {at, data} of partsOf(full).other) assert.deepEqual(data, full.subarray(at!, at! + data.length));
  const noted = partsOf(withChunk(withChunk(png, 'iTXt', text('XML:com.adobe.xmp\0\0\0\0\0' + XMP)), 'eXIf', exif(6)));
  assert.equal(words(noted.xmp!), XMP);
  assert.deepEqual(noted.exif, exif(1), 'the picture is stored the way up it is seen');
  assert.deepEqual(noted.other, []);
  assert.deepEqual(listed(withChunk(png, 'eXIf', text('no'))), ['eXIf'], 'an Exif that is none goes as it stands');
});

test('what goes along with a WebP, a GIF, a JPEG made smaller and a HEIC', () => {
  const webp = fx('lossless.webp'), gif = fx('anim.gif'), jpeg = fx('photo.jpg'), heic = fx('iphone-portrait.heic'), end = gif.length - 1;
  const block = (body: Uint8Array) => join(gif.subarray(0, end), new Uint8Array([0x21]), body, gif.subarray(end));
  for (const b of [webp, gif, fx('anim.webp'), fx('p3-anim.webp')]) assert.deepEqual(partsOf(b), {other: []});
  assert.deepEqual(partsOf(riff(webp, 'JUNK', new Uint8Array(6))), {other: []}, 'filler is no part of what the picture holds');
  const xap = 'http://ns.adobe.com/xap/1.0/\0';
  assert.deepEqual(partsOf(riff(webp, 'EXIF', exif(6))).exif, exif(6), 'browsers show a WebP without its turn, so the turn is still told');
  for (const [b, names] of [
    [riff(webp, 'WXYZ', exif()), ['WXYZ']], [riff(webp, 'EXIF', exif()), []], [join(webp, text('tail')), ['end']],
    [block(join(new Uint8Array([0xff, 11]), text('XMP DataXMP\x01<\0'))), ['application']], [block(new Uint8Array([0xfe, 2, 104, 105, 0])), ['comment']], [join(gif, text('x')), ['end']],
    [jpeg, ['APP0']], [segment(jpeg, 0xe1, join(text('Exif\0\0'), exif(6))), ['APP0']], [segment(jpeg, 0xe1, text(xap + XMP)), ['APP0']],
    [segment(jpeg, 0xed, text('Photoshop 3.0\0')), ['APP13', 'APP0']], [segment(jpeg, 0xfe, text('hi')), ['COM', 'APP0']], [segment(jpeg, 0xe2, text('MPF\0')), ['APP2', 'APP0']], [join(jpeg, jpeg), ['APP0', 'end']],
    [heic, ['ftyp', 'meta', 'mdat']], [join(heic, be(12), text('mpvdclip')), ['ftyp', 'meta', 'mdat', 'mpvd']], [fx('multi-pitm.heic'), ['ftyp', 'meta', 'mdat']],
    [text('II*\0 a TIFF, not named here'), ['file']],
  ] as [Uint8Array, string[]][]) {
    const {other} = partsOf(b);
    assert.deepEqual(other.map(p => p.name), names);
    for (const {at, data} of other) assert.deepEqual(data, b.subarray(at!, at! + data.length));
  }
});

test('nothing of a source is lost, wherever it is cut or written over: what is not carried draws the picture', () => {
  for (const n of ['photo.png', 'photo.jpg', 'anim.gif', 'anim.webp', 'lossless.webp', 'iphone-p3-exif.heic', 'multi-pitm.heic']) {
    const b = fx(n);
    for (let i = 0; i < 60; i++) {
      const c = b.slice(0, i % 2 ? b.length : Math.floor(b.length * i / 60));
      if (i % 2) for (let k = 0; k < 8; k++) c[(i * 7919 + k * 104729) % Math.min(c.length, k < 4 ? 200 : c.length)] ^= i * 5 + k;
      let at = 0;
      for (const p of partsOf(c).other) { assert.ok(p.at! >= at && p.data.length > 0, n); at = p.at! + p.data.length; assert.deepEqual(p.data, c.subarray(p.at!, at)); }
      assert.ok(at <= c.length);
    }
  }
});

const none = async () => { throw new Error('no browser decoder in tests'); };
const job: Job = {destExt: 'jxl', removeOriginals: true,
  transform: async (b, ext) => { const r = await convert(b, ext, {mode: 'auto', effort: 3}, none); return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'no'}; },
  verify: (src, ext, out, kept, receipt) => verifyJxl(src, ext, out, kept as never, receipt, none)};

const run = async (files: Record<string, Uint8Array>) => {
  const v = new FakeVault();
  for (const [path, b] of Object.entries(files)) v.add(path, b);
  const list = Object.keys(files).map(path => ({path, ...v.stat(path)!, look: 'photo' as const, width: 1, height: 1}));
  const done = await runBatch(v, job, plan(v, list as never, 'jxl'), new AbortController().signal);
  return {v, done: Object.fromEntries(done.map(r => [r.src, r.status === 'done' ? r.removed : r.reason]))};
};

test('an original goes whatever it holds, and all of it is in the new file', async () => {
  const png = await plain(), heic = fx('iphone-p3-exif.heic');
  const files = {
    'drawing.png': withChunk(png, 'tEXt', text('application/vnd.excalidraw+json\0{}')),
    'noted.png': withChunk(withChunk(png, 'iTXt', text('XML:com.adobe.xmp\0\0\0\0\0' + XMP)), 'eXIf', exif()),
    'moving.gif': join(fx('anim.gif').subarray(0, -1), new Uint8Array([0x21, 0xfe, 2, 104, 105, 0, 0x3b])),
    'phone.heic': join(heic, be(12), text('mpvdclip')),
  };
  const {v, done} = await run(files);
  assert.deepEqual(done, {'drawing.png': true, 'noted.png': true, 'moving.gif': true, 'phone.heic': true});
  for (const [path, b] of Object.entries(files)) assert.deepEqual(await carried(await v.read(path.replace(/\w+$/, 'jxl'))), partsOf(b), path);
  const {metadata} = await inspect(await v.read('noted.jxl'), {details: ['metadata']});
  const flat = (list: unknown) => (list as Uint8Array[]).map(words).join();
  assert.ok(flat(metadata!.xmp).includes(XMP));
  assert.ok(flat(metadata!.exif).includes('II*\0'));
});

test('a new file that lost a part, or holds another one, is refused', async () => {
  const png = withChunk(await plain(), 'tEXt', text('Author\0somebody')), out = await convert(png, 'png', {mode: 'photo', effort: 3}, none);
  const check = (jxl: Uint8Array, source = png) => verifyJxl(source, 'png', jxl, out.kept!, out.receipt, none);
  assert.deepEqual(await check(out.bytes!), {ok: true});
  const other = out.bytes!.slice(); other[other.length - 6] ^= 1;
  assert.equal((await check(other)).ok, false);
  assert.equal((await check(out.bytes!, withChunk(png, 'tEXt', text('Title\0a')))).ok, false);
});

test('a bare picture, one with no boxes, keeps its picture when parts are put beside it, and stays bare without any', async () => {
  const boxed = (await convert(await plain(), 'png', {mode: 'photo', effort: 3}, none)).bytes!, bare = boxed.slice();
  const at = Buffer.from(bare).indexOf('jxlc'), stream = bare.slice(at + 4, at - 4 + new DataView(bare.buffer).getUint32(at - 4));
  assert.equal(stream[0], 0xff);
  const parts = partsOf(withChunk(await plain(), 'tEXt', text('Author\0somebody'))), out = carry(stream, parts);
  assert.ok(Buffer.from(out).includes(Buffer.from(stream)));
  assert.deepEqual((await inspect(out)).width, (await inspect(stream)).width);
  assert.deepEqual(await carried(out), parts);
  assert.equal(carry(stream, {other: []}), stream);
});

test('undo makes the PNG again with its chunks, and says so when it cannot', async () => {
  const png = join(withChunk(withChunk(await plain(), 'tEXt', text('Author\0somebody')), 'eXIf', exif()), text('tail'));
  const out = await convert(png, 'png', {mode: 'photo', quality: 100, effort: 3}, none), again = await remake('png', out.bytes!, out.kept);
  assert.equal(out.kept, 'pixels');
  assert.deepEqual((await decodePng(again!))!.data, (await decodePng(png))!.data);
  assert.deepEqual(partsOf(again!).exif, exif());
  assert.deepEqual(partsOf(again!).other.map(p => words(p.data)), partsOf(png).other.map(p => words(p.data)));
});

test('the box of parts is version 1 as rapier-jxl froze it: its fixed file reads whole, writes again to the same bytes, and ours is of that layout', async () => {
  const facts = (b: Uint8Array) => ({length: b.length, sha256: createHash('sha256').update(b).digest('hex')});
  const boxOf = (file: Uint8Array) => { for (let at = 0, box; (box = readBox(file, at, file.length)); at = box.end) if (box.type === 'uuid') return file.subarray(box.body, box.end); throw new Error('no box'); };
  const file = fx('carried-parts-v1.jxl'), said = JSON.parse(readFileSync('test/fixtures/carried-parts-v1.json', 'utf8'));
  assert.deepEqual(facts(file), said.file);
  const box = boxOf(file), packed = new Map<Uint8Array, Uint8Array>();
  assert.ok(isParts(box));
  const parts = await unpackParts(box, held => { const data = new Uint8Array(brotliDecompressSync(held)); packed.set(data, held); return data; });
  assert.deepEqual(parts.map(({data, ...rest}) => ({...rest, ...facts(data)})), said.other);
  assert.equal(packed.size, 2);
  assert.deepEqual(packParts(parts, data => packed.get(data) ?? null), new Uint8Array(box));

  const png = withChunk(await plain(), 'tEXt', text('Author\0somebody')), out = await convert(png, 'png', {mode: 'photo', effort: 3}, none), body = join(text('Author\0somebody'));
  const whole = chunk('tEXt', body), none64 = new Uint8Array(8), long = (n: number) => { const b = none64.slice(); b.set(be(n), 4); return b; };
  assert.deepEqual(new Uint8Array(boxOf(out.bytes!)), join(box.subarray(0, 16), new Uint8Array([1, 0, 4]), text('tEXt'), new Uint8Array([0, 0]), long(33), new Uint8Array([0]), long(whole.length), whole));
});

const deep = (...chunks: Uint8Array[]) => {
  const w = 96, h = 64, raw = new Uint8Array((w * 6 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 3; x++) { const v = (x * 211 + y * 307 + (x * y * 31) % 257) & 65535, at = y * (w * 6 + 1) + 1 + x * 2; raw[at] = v >> 8; raw[at + 1] = v; }
  return join(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', join(be(w), be(h), new Uint8Array([16, 2, 0, 0, 0]))), ...chunks, chunk('IDAT', new Uint8Array(deflateSync(raw))), chunk('IEND', new Uint8Array(0)));
};
const canvas = async () => ({data: new Uint8Array(96 * 64 * 4).map((_, i) => i * 37), width: 96, height: 64});
const encoding = (jxl: Uint8Array) => header(jxl) as unknown as {bitDepth: {bits: number}; width: number; colorEncoding: {primaries: string; transferFunction: string}};

test('a PNG of 16 bits keeps them, its own colors and the way it is turned', async () => {
  for (const [name, png, colors, wide] of [['srgb', deep(), ['srgb', 'srgb'], 96], ['linear', deep(chunk('gAMA', be(100000))), ['srgb', 'linear'], 96], ['pq', deep(chunk('cICP', new Uint8Array([9, 16, 0, 1]))), ['rec2020', 'pq'], 96],
    ['turned', deep(chunk('eXIf', exif(6))), ['srgb', 'srgb'], 64]] as [string, Uint8Array, string[], number][]) for (const quality of [90, 100]) {
    const out = await convert(png, 'png', {mode: 'photo', quality, effort: 3}, canvas);
    assert.ok(out.bytes, `${name}: ${out.reason}`);
    const {bitDepth, width, colorEncoding} = encoding(out.bytes!);
    assert.deepEqual([bitDepth.bits, width, colorEncoding.primaries, colorEncoding.transferFunction], [16, wide, ...colors], name);
    assert.deepEqual(await verifyJxl(png, 'png', out.bytes!, out.kept!, out.receipt, canvas), {ok: true}, name);
    if (out.kept === 'pixels') assert.equal(await remake('png', out.bytes!, 'pixels'), null);
  }
});

test("a WebP's profile, which a browser's canvas leaves out, goes into the new file", async () => {
  const icc = fx('display-p3.icc'), webp = riff(fx('lossless.webp'), 'ICCP', icc), p = (await decodePng(fx('photo.png')))!;
  const canvas = async () => ({data: p.data, width: p.width, height: p.height});
  const lossy = await convert(webp, 'webp', {mode: 'photo', effort: 3}, canvas);
  assert.ok(lossy.bytes, lossy.reason);
  assert.equal((header(lossy.bytes) as {colorEncoding: {primaries: string}}).colorEncoding.primaries, 'display-p3');
  assert.deepEqual(await verifyJxl(webp, 'webp', lossy.bytes!, lossy.kept!, lossy.receipt, canvas), {ok: true});
});
