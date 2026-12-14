import {build} from 'esbuild';
import {codecDefines, workerOptions} from './build-config.mjs';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

const mbGz = readFileSync(process.env.MEDIABUNNY_VENDOR || new URL('./vendor/mediabunny-1.66.5.min.cjs.gz', import.meta.url));
mkdirSync('.test', {recursive: true});
writeFileSync('.test/mediabunny.cjs', gunzipSync(mbGz));

const common = {bundle: true, minify: true, target: 'es2022', legalComments: 'none', logLevel: 'warning'};
const worker = await build({...common, entryPoints: ['src/worker.ts'], format: 'iife', ...workerOptions, write: false});
const workerSource = worker.outputFiles[0].text;
await build({
  ...common, entryPoints: ['src/main.ts'], outfile: 'main.js', format: 'cjs', platform: 'browser', external: ['obsidian', '@codemirror/state', '@codemirror/view', '@codemirror/language'],
  define: {...codecDefines, __WORKER_SOURCE__: JSON.stringify(workerSource)},
});
console.log('worker', (workerSource.length / 1024).toFixed(0), 'KB; main.js', (readFileSync('main.js').length / 1024).toFixed(0), 'KB');
