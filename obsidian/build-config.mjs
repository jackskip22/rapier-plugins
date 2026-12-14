import {readFileSync} from 'node:fs';
import {deflateSync} from 'node:zlib';

const {jpegxlDefaults} = JSON.parse(readFileSync(new URL('./node_modules/jpegxl/package.json', import.meta.url), 'utf8'));
const libheifWasm = deflateSync(readFileSync(new URL('./node_modules/libheif-js/libheif-wasm/libheif.wasm', import.meta.url)), {level: 9}).toString('base64');
export const codecDefines = {
  __OBSIDIAN_DEFAULTS__: JSON.stringify(jpegxlDefaults.products.obsidian),
  __LIBHEIF_WASM_Z__: JSON.stringify(libheifWasm),
};
const stubNodeBuiltins = {
  name: 'stub-node-builtins',
  setup(build) {
    build.onResolve({filter: /^(fs|path|crypto)$/}, args => ({path: args.path, namespace: 'stub-node'}));
    build.onLoad({filter: /.*/, namespace: 'stub-node'}, () => ({contents: 'export default {};', loader: 'js'}));
  },
};
export const workerOptions = {platform: 'neutral', conditions: ['import'], mainFields: ['module', 'main'], define: codecDefines, plugins: [stubNodeBuiltins]};
