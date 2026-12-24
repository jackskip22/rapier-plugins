import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {convert, fitSide, pixelsOf, remake, verifyJxl, analyze} from '../src/core/engine.js';
import {decodePng, encodePng, type Raster} from '../src/core/png.js';
import {configureDecoder} from 'jpegxl/max';
import {decode} from 'jpegxl/decode';
import {recompress} from 'jpegxl/jpeg';

configureDecoder(decode as never, null, recompress as never);

const fx = (n: string) => new Uint8Array(readFileSync('test/fixtures/' + n));
const noBrowser = async () => { throw new Error('no browser decoder in tests'); };
const longest = (r: {width: number; height: number}) => Math.max(r.width, r.height);

function turned(jpeg: Uint8Array): Uint8Array {
  const tiff = [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
  const body = [...new TextEncoder().encode('Exif\0\0'), ...tiff], len = body.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, ...jpeg.subarray(2)]);
}
function screenshot(w: number, h: number): Raster {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, ink = ((x >> 2) + (y >> 3)) % 5 === 0 && y % 16 < 9, v = ink ? 20 : 250;
    data[i] = v; data[i + 1] = v; data[i + 2] = ink ? v : 246; data[i + 3] = 255;
  }
  return {data, width: w, height: h};
}

test('fitSide brings the longest side down and keeps the shape, and never enlarges', () => {
  assert.deepEqual(fitSide(4000, 3000, 2560), {width: 2560});
  assert.deepEqual(fitSide(3000, 4000, 2560), {height: 2560});
  assert.equal(fitSide(2000, 1000, 2560), undefined);
  assert.equal(fitSide(2560, 1000, 2560), undefined);
  assert.equal(fitSide(4000, 3000, 0), undefined);
  assert.equal(fitSide(4000, 3000, undefined), undefined);
});

test('a PNG photograph bigger than Largest side is scaled down, its shape kept, and verifies', async () => {
  const png = fx('photo.png'), src = (await decodePng(png))!, side = Math.floor(longest(src) / 2);
  const out = await convert(png, 'png', {mode: 'auto', largestSide: side}, noBrowser);
  assert.equal(out.kept, 'resized');
  const px = await pixelsOf(out.bytes!);
  assert.equal(longest(px), side);
  assert.ok(Math.abs(px.width / px.height - src.width / src.height) < 0.02);
  assert.deepEqual(await verifyJxl(png, 'png', out.bytes!, 'resized', out.receipt, noBrowser), {ok: true});
  assert.equal(await remake('png', out.bytes!, 'resized'), null);
});

test('a JPEG bigger than Largest side is scaled down at the chosen quality and cannot be restored as the original', async () => {
  const jpeg = fx('photo.jpg'), plain = await convert(jpeg, 'jpg', {mode: 'auto'}, noBrowser);
  assert.equal(plain.kept, 'jpeg-bytes');
  const shown = await analyze(jpeg, 'jpg');
  const side = Math.floor(longest(shown) / 2);
  const out = await convert(jpeg, 'jpg', {mode: 'auto', largestSide: side}, noBrowser);
  assert.equal(out.kept, 'resized');
  assert.equal(out.look, 'photo');
  const px = await pixelsOf(out.bytes!);
  assert.equal(longest(px), side);
  assert.ok(out.bytes!.length < plain.bytes!.length);
  assert.deepEqual(await verifyJxl(jpeg, 'jpg', out.bytes!, 'resized', out.receipt, noBrowser), {ok: true, whole: true});
  assert.equal(await remake('jpg', out.bytes!, 'resized'), null);
});

test('a turned JPEG is measured as shown, so its shown longest side is the one brought down', async () => {
  const jpeg = turned(fx('photo.jpg')), stored = await analyze(fx('photo.jpg'), 'jpg'), shown = await analyze(jpeg, 'jpg');
  assert.equal(shown.width, stored.height);
  assert.equal(shown.height, stored.width);
  const side = Math.floor(longest(shown) / 2);
  const out = await convert(jpeg, 'jpg', {mode: 'auto', largestSide: side}, noBrowser);
  assert.equal(out.kept, 'resized');
  const px = await pixelsOf(out.bytes!);
  assert.equal(longest(px), side);
  assert.equal(px.width > px.height, shown.width > shown.height);
});

test('a picture that already fits is converted as before', async () => {
  const jpeg = fx('photo.jpg'), png = fx('photo.png');
  const j = await convert(jpeg, 'jpg', {mode: 'auto', largestSide: 100000}, noBrowser);
  assert.equal(j.kept, 'jpeg-bytes');
  const p = await convert(png, 'png', {mode: 'auto', largestSide: 100000}, noBrowser);
  const before = await convert(png, 'png', {mode: 'auto'}, noBrowser);
  assert.equal(p.kept, before.kept);
  assert.equal(p.bytes!.length, before.bytes!.length);
});

test('a screenshot kept exact by its setting keeps its pixels, and is scaled down when that setting is off', async () => {
  const shot = screenshot(1200, 640), png = await encodePng(shot);
  const exact = await convert(png, 'png', {mode: 'auto', exactScreenshots: true, largestSide: 600}, noBrowser);
  assert.equal(exact.look, 'screenshot');
  assert.equal(exact.kept, 'pixels');
  assert.equal((await pixelsOf(exact.bytes!)).width, 1200);
  const scaled = await convert(png, 'png', {mode: 'auto', largestSide: 600}, noBrowser);
  assert.equal(scaled.kept, 'resized');
  assert.equal((await pixelsOf(scaled.bytes!)).width, 600);
});
