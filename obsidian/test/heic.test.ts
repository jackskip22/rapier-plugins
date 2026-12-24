import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decode} from 'jpegxl/decode';
import {header} from 'jpegxl/metadata';
import {analyze, convert, display, pixelsOf, verifyJxl} from '../src/core/engine.js';
import {IMAGE_EXTENSIONS, jxlSize} from '../src/core/format.js';
import {heicSize} from '../src/core/heic-meta.js';
import {decodePng} from '../src/core/png.js';
import {partsOf} from '../src/core/carry.js';
import {decodeHeic, heicCicp, isHeic, isHeicLoaded, parseHeicMeta} from '../src/core/heic.js';

const fx = (n: string) => new Uint8Array(readFileSync('test/fixtures/' + n));
const noBrowser = async () => { throw new Error('no browser decoder in tests'); };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

function makeHeader(brand: string, extra: string[] = []): Uint8Array {
  const compat = [brand, ...extra];
  const len = 16 + compat.length * 4;
  const out = new Uint8Array(len);
  new DataView(out.buffer).setUint32(0, len);
  out.set([0x66, 0x74, 0x79, 0x70], 4);
  for (let i = 0; i < 4; i++) out[8 + i] = brand.charCodeAt(i);
  compat.forEach((b, idx) => {
    for (let i = 0; i < 4; i++) out[16 + idx * 4 + i] = b.charCodeAt(i);
  });
  return out;
}

function readTiffOrientation(jxl: Uint8Array): number | null {
  const view = new DataView(jxl.buffer, jxl.byteOffset, jxl.byteLength);
  for (let pos = 12; pos + 8 <= jxl.length;) {
    const size = view.getUint32(pos);
    const type = String.fromCharCode(jxl[pos + 4], jxl[pos + 5], jxl[pos + 6], jxl[pos + 7]);
    if (size < 8 || pos + size > jxl.length) break;
    if (type === 'Exif' && size > 20) {
      const skip = view.getUint32(pos + 8);
      const tiff = jxl.subarray(pos + 12 + skip, pos + size);
      const le = tiff[0] === 0x49 && tiff[1] === 0x49;
      const r16 = (o: number) => (le ? tiff[o] | (tiff[o + 1] << 8) : (tiff[o] << 8) | tiff[o + 1]);
      const r32 = (o: number) => (le ? (tiff[o] | (tiff[o + 1] << 8) | (tiff[o + 2] << 16) | (tiff[o + 3] << 24)) >>> 0 : ((tiff[o] << 24) | (tiff[o + 1] << 16) | (tiff[o + 2] << 8) | tiff[o + 3]) >>> 0);
      const ifd0 = r32(4);
      const count = r16(ifd0);
      for (let i = 0; i < count; i++) {
        const at = ifd0 + 2 + i * 12;
        if (r16(at) === 0x0112) return r16(at + 8);
      }
    }
    pos += size;
  }
  return null;
}

test('libheif stays unloaded before any HEIC decode, brand detection rejects AVIF and misnamed files, and analyze does not load libheif', async () => {
  assert.equal(isHeicLoaded(), false);
  assert.equal(IMAGE_EXTENSIONS.includes('heic'), true);
  assert.equal(IMAGE_EXTENSIONS.includes('heif'), true);

  assert.equal(isHeic(makeHeader('heic')), true);
  assert.equal(isHeic(makeHeader('heix')), true);
  assert.equal(isHeic(makeHeader('mif1', ['heic'])), true);
  assert.equal(isHeic(makeHeader('mif1'), 'image/heif', 'IMG_0001.HEIF'), true);
  assert.equal(isHeic(makeHeader('avif')), false);
  assert.equal(isHeic(makeHeader('mif1', ['avif']), 'image/avif', 'photo.avif'), false);
  assert.equal(isHeic(fx('photo.png'), 'image/heic', 'misnamed.heic'), false);
  assert.equal(isHeic(fx('photo.jpg'), 'image/heic', 'misnamed.heic'), false);

  const a = await analyze(fx('iphone-p3-exif.heic'), 'heic', noBrowser);
  assert.deepEqual(a, {look: 'photo', width: 0, height: 0, kind: 'heic'});
  const jpg = await convert(fx('photo.jpg'), 'jpg', {mode: 'auto'}, noBrowser);
  assert.ok(jpg.bytes);
  assert.equal(isHeicLoaded(), false);
});

test('iPhone Display P3 HEIC with Exif and XMP converts at High, Very high, and Lossless while keeping metadata and color', async () => {
  const heic = fx('iphone-p3-exif.heic');
  const expectedIcc = fx('display-p3.icc');
  assert.ok(same(parseHeicMeta(heic).icc!, expectedIcc));
  const rawMeta = partsOf(heic);
  assert.ok(rawMeta.exif && rawMeta.xmp);

  const decodedSrc = await decodeHeic(heic);
  assert.equal(isHeicLoaded(), true);
  assert.equal(decodedSrc.width, 64);
  assert.equal(decodedSrc.height, 48);
  assert.equal(decodedSrc.bitDepth, 8);

  for (const quality of [90, 95, 100]) {
    const out = await convert(heic, 'heic', {mode: 'photo', quality, effort: 3}, noBrowser);
    assert.ok(out.bytes, `quality ${quality}: ${out.reason ?? ''}`);
    assert.deepEqual(await verifyJxl(heic, 'heic', out.bytes, out.kept!, out.receipt, noBrowser), {ok: true});
    assert.deepEqual(jxlSize(out.bytes), {width: 64, height: 48});

    const latin1 = new TextDecoder('latin1').decode(out.bytes);
    assert.ok(latin1.includes('2024:07:14 18:22:09'), `Exif DateTimeOriginal kept at q=${quality}`);
    assert.ok(latin1.includes('iPhone 15 Pro'), `Exif Model kept at q=${quality}`);
    assert.ok(latin1.includes('CreatorTool="iPhone 15 Pro"'), `XMP kept at q=${quality}`);

    const d = await decode(out.bytes, {format: 'uint8'});
    if (quality === 100) {
      assert.equal(out.kept, 'pixels');
      assert.ok(same(new Uint8Array(d.data.buffer, d.data.byteOffset, d.data.byteLength), decodedSrc.data as Uint8Array));
      assert.ok(d.rgbaICC && same(d.rgbaICC, expectedIcc), 'Display P3 ICC preserved in Lossless');
    } else {
      assert.ok(d.colorSpace === 'display-p3' || (d.rgbaICC && same(d.rgbaICC, expectedIcc)), `Display P3 kept at q=${quality}`);
    }

    const shown = await display(out.bytes, 40_000_000);
    assert.equal(shown.width, 64);
    assert.equal(shown.height, 48);
  }
});

test('rotated HEIC (irot+imir) and iPhone-style portrait apply orientation once and reset Exif and XMP orientation to 1', async () => {
  const rot = fx('rotated-irot-imir.heic');
  const outRot = await convert(rot, 'heic', {mode: 'photo', quality: 100, effort: 3}, noBrowser);
  assert.ok(outRot.bytes, outRot.reason);
  assert.deepEqual(await verifyJxl(rot, 'heic', outRot.bytes, outRot.kept!, outRot.receipt, noBrowser), {ok: true});
  const pxRot = await pixelsOf(outRot.bytes);
  assert.equal(pxRot.width, 32);
  assert.equal(pxRot.height, 48);
  const atRot = (x: number, y: number) => { const i = (y * 32 + x) * 4; return [pxRot.data[i], pxRot.data[i + 1], pxRot.data[i + 2]]; };
  assert.ok(atRot(4, 4)[0] > 200 && atRot(4, 4)[1] < 60, 'TL is red');
  assert.ok(atRot(28, 4)[1] > 180 && atRot(28, 4)[0] < 60, 'TR is green');
  assert.ok(atRot(4, 44)[2] > 200 && atRot(4, 44)[0] < 60, 'BL is blue');
  assert.ok(atRot(28, 44)[0] > 200 && atRot(28, 44)[1] > 180 && atRot(28, 44)[2] < 60, 'BR is yellow');
  assert.equal(readTiffOrientation(outRot.bytes), 1);
  const rotText = new TextDecoder('latin1').decode(outRot.bytes);
  assert.ok(rotText.includes('2025:02:19 09:15:44'));
  assert.ok(rotText.includes('tiff:Orientation="1"'));

  const portrait = fx('iphone-portrait.heic');
  for (const quality of [60, 30]) {
    const outP = await convert(portrait, 'heic', {mode: 'photo', quality, effort: 7}, noBrowser);
    assert.ok(outP.bytes, outP.reason);
    assert.deepEqual(await verifyJxl(portrait, 'heic', outP.bytes, outP.kept!, outP.receipt, noBrowser), {ok: true});
    assert.deepEqual(jxlSize(outP.bytes), {width: 48, height: 64});
    const pxP = await pixelsOf(outP.bytes);
    assert.equal(pxP.width, 48);
    assert.equal(pxP.height, 64);
    const tl = [pxP.data[(4 * 48 + 4) * 4], pxP.data[(4 * 48 + 4) * 4 + 1], pxP.data[(4 * 48 + 4) * 4 + 2]];
    const bot = [pxP.data[(56 * 48 + 4) * 4], pxP.data[(56 * 48 + 4) * 4 + 1], pxP.data[(56 * 48 + 4) * 4 + 2]];
    assert.ok(tl[0] > 210 && tl[1] > 200 && tl[2] < 60, 'portrait TL yellow marker upright');
    assert.ok(bot[2] > 180 && bot[0] < 80, 'portrait bottom is blue');
    assert.equal(readTiffOrientation(outP.bytes), 1);
    const pText = new TextDecoder('latin1').decode(outP.bytes);
    assert.ok(pText.includes('iPhone 16 Pro'));
    assert.ok(pText.includes('2026:03:22 14:05:11'));
    assert.ok(pText.includes('tiff:Orientation="1"'));
  }
});

test('a HEIC that tells its turn in its Exif alone stands as it was taken, and one that turns itself is not turned twice', async () => {
  const told = fx('iphone-portrait.heic'), at = Buffer.from(told).indexOf('irot'), exifAt = Buffer.from(told).indexOf('II*\0') < 0 ? Buffer.from(told).indexOf('MM\0*') : Buffer.from(told).indexOf('II*\0');
  assert.ok(at > 0 && exifAt > 0);
  const lost = told.slice(); lost.set([0x66, 0x72, 0x65, 0x65], at);
  const whole = await decodeHeic(told), again = await decodeHeic(lost);
  assert.deepEqual([heicSize(told), heicSize(lost)], Array(2).fill({width: whole.width, height: whole.height}), 'its place in a note is kept at the size it is shown at');
  assert.deepEqual([again.width, again.height], [whole.width, whole.height]);
  assert.ok(whole.height > whole.width);
  assert.ok(same(again.data as Uint8Array, whole.data as Uint8Array));
  const out = await convert(lost, 'heic', {mode: 'photo', quality: 60, effort: 7}, noBrowser);
  assert.deepEqual(jxlSize(out.bytes!), {width: whole.width, height: whole.height});
  assert.deepEqual(await verifyJxl(lost, 'heic', out.bytes!, out.kept!, out.receipt, noBrowser), {ok: true});
  const stored = lost.slice(), turnAt = (() => { for (let k = exifAt + 10; ; k += 12) if ((told[k] | told[k + 1]) === 0x13 || (told[k] === 1 && told[k + 1] === 0x12) || (told[k] === 0x12 && told[k + 1] === 1)) return k + 8; })();
  const little = told[exifAt] === 0x49, turned = async (n: number) => { stored[turnAt] = little ? n : 0; stored[turnAt + 1] = little ? 0 : n; return decodeHeic(stored); };
  const px = (r: {data: Uint8Array | Uint16Array; width: number}, x: number, y: number) => r.data.slice((y * r.width + x) * 4, (y * r.width + x) * 4 + 3).join();
  const kept = told.slice(), none = told.slice(); none[at + 4] = 0;
  const own = {kept: await decodeHeic(kept), none: await decodeHeic(none)};
  for (const n of [1, 3, 6, 8]) for (const [name, file] of Object.entries({kept, none})) {
    file[turnAt] = little ? n : 0; file[turnAt + 1] = little ? 0 : n;
    const r = await decodeHeic(file), want = own[name as 'kept' | 'none'];
    assert.deepEqual([r.width, r.height, heicSize(file)], [want.width, want.height, {width: want.width, height: want.height}], `${name}, Exif says ${n}`);
    assert.ok(same(r.data as Uint8Array, want.data as Uint8Array), `${name}, Exif says ${n}`);
  }
  const base = await turned(1), {width: W, height: H} = base;
  for (const [n, f] of Object.entries({2: (x: number, y: number) => [W - 1 - x, y], 3: (x: number, y: number) => [W - 1 - x, H - 1 - y], 4: (x: number, y: number) => [x, H - 1 - y], 5: (x: number, y: number) => [y, x],
    6: (x: number, y: number) => [H - 1 - y, x], 7: (x: number, y: number) => [H - 1 - y, W - 1 - x], 8: (x: number, y: number) => [y, W - 1 - x]})) {
    const r = await turned(Number(n));
    for (const [x, y] of [[0, 0], [5, 9], [W - 1, 0], [W - 1, H - 1], [17, H - 3]]) { const [u, v] = f(x, y); assert.equal(px(r, u, v), px(base, x, y), `turn ${n}`); }
  }
});

test('a HEIC is shown as it is seen: upright, 8 bits, its colors told, and one that would grow stays a HEIC', async () => {
  const cicp = (png: Uint8Array) => { const at = Buffer.from(png).indexOf('cICP'); return at < 0 ? null : [...png.subarray(at + 4, at + 8)]; };
  for (const [name, colors] of [['iphone-portrait.heic', undefined], ['rotated-irot-imir.heic', undefined], ['hdr-10bit-p3.heic', [12, 13, 0, 1]], ['hdr-10bit-pq.heic', [9, 16, 0, 1]], ['iphone-p3-exif.heic', undefined]] as const) {
    const file = fx(name), px = await decodeHeic(file), out = await display(file), back = (await decodePng(out.png))!;
    assert.deepEqual([out.width, out.height, out.frames, out.animated, heicSize(file)], [px.width, px.height, 1, false, {width: px.width, height: px.height}], name);
    const top = 2 ** px.bitDepth - 1;
    assert.ok(back.data.every((v, i) => Math.abs(v - px.data[i] * 255 / top) <= 0.5), name);
    if (px.icc) assert.ok(back.icc && same(back.icc, px.icc), name);
    else assert.deepEqual(cicp(out.png), colors ?? [1, 13, 0, 1], name);
  }
  assert.equal((await convert(fx('iphone-portrait.heic'), 'heic', {mode: 'photo', quality: 100, effort: 3}, noBrowser)).reason, 'No smaller.');
});

test('10-bit HEIC stays more than 8 bits into JPEG XL with Display P3 and Rec.2020 PQ nclx', async () => {
  const p3 = fx('hdr-10bit-p3.heic');
  assert.deepEqual(heicCicp(p3), {colorSpace: 'display-p3', transferFunction: 'srgb'});
  for (const quality of [90, 100]) {
    const out = await convert(p3, 'heic', {mode: 'photo', quality, effort: 3}, noBrowser);
    assert.ok(out.bytes, out.reason);
    assert.deepEqual(await verifyJxl(p3, 'heic', out.bytes, out.kept!, out.receipt, noBrowser), {ok: true});
    const bits = (header(out.bytes) as {bitDepth?: {bits?: number}}).bitDepth?.bits ?? 8;
    assert.ok(bits > 8, `expected >8 bits at q=${quality}, got ${bits}`);
    const d16 = await decode(out.bytes, {format: 'uint16'});
    assert.equal(d16.colorSpace, 'display-p3');
    assert.equal(d16.transferFunction, 'srgb');
    const distinct = new Set<number>();
    for (let i = 0; i < d16.width * d16.height; i++) distinct.add(d16.data[i * 4]);
    assert.ok(distinct.size > 256, `expected >256 distinct 10-bit levels, got ${distinct.size}`);
  }

  const pq = fx('hdr-10bit-pq.heic');
  assert.deepEqual(heicCicp(pq), {colorSpace: 'rec2020', transferFunction: 'pq'});
  const outPq = await convert(pq, 'heic', {mode: 'photo', quality: 100, effort: 3}, noBrowser);
  assert.ok(outPq.bytes, outPq.reason);
  assert.deepEqual(await verifyJxl(pq, 'heic', outPq.bytes, outPq.kept!, outPq.receipt, noBrowser), {ok: true});
  const dPq = await decode(outPq.bytes, {format: 'uint16'});
  assert.equal(dPq.colorSpace, 'rec2020');
  assert.equal(dPq.transferFunction, 'pq');
  const pqLevels = new Set<number>();
  for (let i = 0; i < dPq.width * dPq.height; i++) pqLevels.add(dPq.data[i * 4]);
  assert.ok(pqLevels.size > 256);
});

test('multi-image HEIC converts its primary image (pitm), enforces maxPixels, and fails cleanly on corrupt HEIC', async () => {
  const multi = fx('multi-pitm.heic');
  const out = await convert(multi, 'heif', {mode: 'photo', quality: 100, effort: 3}, noBrowser);
  assert.ok(out.bytes, out.reason);
  assert.deepEqual(await verifyJxl(multi, 'heif', out.bytes, out.kept!, out.receipt, noBrowser), {ok: true});
  const px = await pixelsOf(out.bytes);
  assert.equal(px.width, 48);
  assert.equal(px.height, 36);
  assert.ok(px.data[2] > 180 && px.data[0] < 60, 'left half is cyan primary, not magenta decoy');
  const ri = (18 * 48 + 36) * 4;
  assert.ok(px.data[ri] > 200 && px.data[ri + 2] < 60, 'right half is gold primary');

  const over = await convert(fx('iphone-p3-exif.heic'), 'heic', {mode: 'auto', maxPixels: 1000}, noBrowser);
  assert.equal(over.bytes, null);
  assert.match(over.reason ?? '', /Too large/);

  const bad = await convert(makeHeader('heic'), 'heic', {mode: 'auto'}, noBrowser);
  assert.equal(bad.bytes, null);
  assert.ok(bad.reason);
});
