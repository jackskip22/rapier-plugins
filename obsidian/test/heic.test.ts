import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decode} from 'jpegxl/decode';
import {header} from 'jpegxl/metadata';
import {analyze, convert, display, pixelsOf, verifyJxl} from '../src/core/engine.js';
import {IMAGE_EXTENSIONS, jxlSize} from '../src/core/format.js';
import {decodeHeic, extractHeicMetadata, heicCicp, isHeic, isHeicLoaded, parseHeicMeta} from '../src/core/heic.js';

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
  const rawMeta = extractHeicMetadata(heic);
  assert.ok(rawMeta?.exif && rawMeta.xmp);

  const decodedSrc = await decodeHeic(heic);
  assert.equal(isHeicLoaded(), true);
  assert.equal(decodedSrc.width, 64);
  assert.equal(decodedSrc.height, 48);
  assert.equal(decodedSrc.bitDepth, 8);

  for (const quality of [90, 95, 100]) {
    const out = await convert(heic, 'heic', {mode: 'photo', quality, effort: 3}, noBrowser);
    assert.ok(out.bytes, `quality ${quality}: ${out.reason ?? ''}`);
    assert.deepEqual(await verifyJxl(heic, 'heic', out.bytes, out.kept!, noBrowser), {ok: true});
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
  assert.deepEqual(await verifyJxl(rot, 'heic', outRot.bytes, outRot.kept!, noBrowser), {ok: true});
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
  for (const quality of [90, 100]) {
    const outP = await convert(portrait, 'heic', {mode: 'photo', quality, effort: 3}, noBrowser);
    assert.ok(outP.bytes, outP.reason);
    assert.deepEqual(await verifyJxl(portrait, 'heic', outP.bytes, outP.kept!, noBrowser), {ok: true});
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

test('10-bit HEIC stays more than 8 bits into JPEG XL with Display P3 and Rec.2020 PQ nclx', async () => {
  const p3 = fx('hdr-10bit-p3.heic');
  assert.deepEqual(heicCicp(p3), {colorSpace: 'display-p3', transferFunction: 'srgb'});
  for (const quality of [90, 100]) {
    const out = await convert(p3, 'heic', {mode: 'photo', quality, effort: 3}, noBrowser);
    assert.ok(out.bytes, out.reason);
    assert.deepEqual(await verifyJxl(p3, 'heic', out.bytes, out.kept!, noBrowser), {ok: true});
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
  assert.deepEqual(await verifyJxl(pq, 'heic', outPq.bytes, outPq.kept!, noBrowser), {ok: true});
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
  assert.deepEqual(await verifyJxl(multi, 'heif', out.bytes, out.kept!, noBrowser), {ok: true});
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
