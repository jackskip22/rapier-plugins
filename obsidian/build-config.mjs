import {readFileSync} from 'node:fs';
import {deflateRawSync, deflateSync} from 'node:zlib';

const {jpegxlDefaults} = JSON.parse(readFileSync(new URL('./node_modules/jpegxl/package.json', import.meta.url), 'utf8'));
const packed = path => JSON.stringify(deflateSync(readFileSync(new URL(path, import.meta.url)), {level: 9}).toString('base64'));
export const codecDefines = {
  __OBSIDIAN_DEFAULTS__: JSON.stringify(jpegxlDefaults.products.obsidian),
  __LIBHEIF_WASM_Z__: packed('./node_modules/libheif-js/libheif-wasm/libheif.wasm'),
  __LIBRAW_WASM_Z__: packed('./images/vendor/libraw/libraw.wasm'),
};
function fold(b) {
  const out = [], seen = new Map(), K = 32;
  const key = i => b.toString('latin1', i, i + K);
  const varint = x => { for (; x > 127; x = Math.floor(x / 128)) out.push((x & 127) | 128); out.push(x); };
  const literal = (from, to) => { varint(to - from); for (let j = from; j < to; j++) out.push(b[j]); };
  varint(b.length);
  let i = 0, lit = 0;
  while (i + K <= b.length) {
    const k = key(i), c = seen.get(k);
    seen.set(k, i);
    let n = 0;
    if (c !== undefined) for (const max = Math.min(b.length - i, i - c); n < max && b[c + n] === b[i + n];) n++;
    if (n < K) { i++; continue; }
    literal(lit, i); varint(i - c); varint(n);
    for (let j = i + 8; j < i + n && j + K <= b.length; j += 8) seen.set(key(j), j);
    i = lit = i + n;
  }
  literal(lit, b.length);
  return Buffer.from(out);
}
export const workerDefine = text => ({__WORKER_SOURCE_Z__: JSON.stringify(deflateRawSync(fold(Buffer.from(text)), {level: 9}).toString('base64'))});
const stubNodeBuiltins = {
  name: 'stub-node-builtins',
  setup(build) {
    build.onResolve({filter: /^(node:)?(fs|path|crypto)$/}, args => ({path: args.path, namespace: 'stub-node'}));
    build.onLoad({filter: /.*/, namespace: 'stub-node'}, () => ({contents: 'export default {};', loader: 'js'}));
  },
};
export const workerOptions = {platform: 'neutral', conditions: ['import'], mainFields: ['module', 'main'], define: codecDefines, plugins: [stubNodeBuiltins]};
