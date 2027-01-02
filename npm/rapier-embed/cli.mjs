#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createHash, randomBytes} from 'node:crypto';
import {constants, existsSync, readFileSync} from 'node:fs';
import {mkdir, lstat, open, realpath, rename, rm} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {library} from './add.mjs';

const BUILDS = ['reader', 'full'];
const MANIFEST_BYTES = 1024 * 1024, FILE_BYTES = 64 * 1024 * 1024, TOTAL_BYTES = 512 * 1024 * 1024;
const NOFOLLOW = constants.O_NOFOLLOW || 0;
const OPTIONAL = {reader: ['ocr']};
const sha384 = bytes => createHash('sha384').update(bytes).digest('hex');

function arguments_(argv) {
  const [, directory, ...rest] = argv, options = {};
  if (!directory || directory.startsWith('--')) throw fault('OPTIONS', help, 'Run `npx rapier-embed add` to install into a project, or `npx rapier-embed plugins <dir>` to fetch plug-in files.');
  for (let at = 0; at < rest.length; at++) {
    const name = rest[at];
    if (name === '--check') options.check = true;
    else if (['--build', '--with', '--only', '--from', '--manifest'].includes(name) && rest[at + 1] !== undefined) options[name.slice(2)] = rest[++at];
    else throw fault('OPTIONS', help);
  }
  if (options.build !== undefined && !BUILDS.includes(options.build)) throw fault('OPTIONS', '--build is ' + BUILDS.join(', ') + ' (the page that will read the directory)');
  return {directory: resolve(directory), ...options};
}

async function readManifest(source) {
  const own = fileURLToPath(new URL('./rapier-plugins.json', import.meta.url));
  const bytes = /^https?:\/\//.test(source || '') ? await fetchChecked(source, MANIFEST_BYTES) : await readBoundedFile(source || own, MANIFEST_BYTES);
  const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  if (manifest.schema !== 1 || !Array.isArray(manifest.plugins)) throw new Error('not a Rapier plug-in manifest');
  const paths = new Set(); let total = 0;
  for (const plugin of manifest.plugins) {
    if (!plugin || typeof plugin !== 'object' || !Array.isArray(plugin.files)) throw new Error('not a Rapier plug-in file list');
    for (const file of plugin.files) {
      if (!file || typeof file !== 'object') throw new Error('not a Rapier plug-in file');
      if ([plugin.builds, file.builds].some(builds => builds !== undefined && !(Array.isArray(builds) && builds.every(build => BUILDS.includes(build)))))
        throw new Error('the manifest names a build this command does not know: ' + JSON.stringify(file.file));
      if (typeof file.file !== 'string' || file.file.length > 1024 || !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(file.file) || file.file.split('/').some(part => part.endsWith('.')) ||
          paths.has(file.file) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > FILE_BYTES || !/^[0-9a-f]{96}$/.test(file.sha384) || typeof file.url !== 'string')
        throw new Error('the manifest names a file it cannot pin: ' + JSON.stringify(file.file));
      paths.add(file.file); total += file.bytes;
      if (total > TOTAL_BYTES) throw new Error('the manifest exceeds the total plug-in byte limit');
    }
  }
  return manifest;
}

async function boundedBytes(source, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > limit) throw new Error('response exceeds the permitted ' + limit + ' bytes');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
async function fetchChecked(address, limit) {
  const url = new URL(address);
  if (url.username || url.password || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('a plug-in address needs HTTPS, or HTTP on localhost, without credentials');
  const ask = () => fetch(url, {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(60000)});
  let response = await ask();
  if (response.status === 503 || response.status === 504) {
    await response.body?.cancel();
    await new Promise(done => setTimeout(done, 2000));
    response = await ask();
    if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP ' + response.status + ' from ' + url.href + ' twice; try again later, or fetch from another address with --from'); }
  }
  if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP ' + response.status + ' from ' + url.href); }
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > limit)) {
    await response.body?.cancel(); throw new Error('response exceeds the permitted ' + limit + ' bytes');
  }
  return response.body ? boundedBytes(response.body, limit) : Buffer.alloc(0);
}

async function readBoundedFile(path, limit, {missing = false} = {}) {
  let handle;
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error('a plug-in path must be an ordinary file without links');
    if (before.size > limit) throw new Error('file exceeds the permitted ' + limit + ' bytes');
    handle = await open(path, constants.O_RDONLY | NOFOLLOW);
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || before.ino !== after.ino || before.dev !== after.dev) throw new Error('the plug-in file changed while opening');
    return await boundedBytes(handle.createReadStream({autoClose: false}), limit);
  } catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
  finally { await handle?.close(); }
}
export async function plugins(argv) {
  const options = arguments_(argv), manifest = await readManifest(options.manifest);
  const only = options.only ? new Set(options.only.split(',')) : null, names = new Set(manifest.plugins.map(plugin => plugin.name));
  for (const name of only || []) if (!names.has(name)) throw new Error('no plug-in named ' + name + '; the manifest has ' + [...names].join(', '));
  let failed = 0;
  await mkdir(options.directory, {recursive: true});
  const directory = await realpath(options.directory);
  const wanted = new Set(options.with ? options.with.split(',') : []);
  for (const name of wanted) if (!names.has(name)) throw new Error('no plug-in named ' + name + '; the manifest has ' + [...names].join(', '));
  const optional = plugin => !!options.build && (OPTIONAL[options.build] || []).includes(plugin.name) && !wanted.has(plugin.name) && !only?.has(plugin.name);
  const uses = (plugin, file) => !options.build || !optional(plugin) && (file.builds || plugin.builds || BUILDS).includes(options.build);
  const jobs = manifest.plugins.filter(plugin => !only || only.has(plugin.name)).flatMap(plugin => plugin.files.filter(file => uses(plugin, file)).map(file => ({plugin, file})));
  if (!jobs.length) throw new Error('nothing in the manifest matches that --build and --only');
  const total = jobs.reduce((sum, {file}) => sum + file.bytes, 0);
  const skipped = manifest.plugins.filter(optional).map(plugin => plugin.name);
  console.log(jobs.length + ' files, ' + (total / 1048576).toFixed(1) + ' MiB' + (options.build ? ' for the ' + options.build + ' build' : ' for every build; --build reader or full keeps only what that page uses') +
    (skipped.length ? '; without ' + skipped.join(', ') + ' (add --with ' + skipped.join(',') + ')' : ''));
  const work = async ({plugin, file}) => {
    const name = plugin.name + '  ' + file.file;
    let temp = null;
    try {
      const path = await destinationPath(directory, file.file, !options.check);
      const existing = path ? await readBoundedFile(path, FILE_BYTES, {missing: true}) : null;
      if (existing && existing.length === file.bytes && sha384(existing) === file.sha384) return console.log('kept      ' + name);
      if (options.check) { console.log((existing ? 'WRONG     ' : 'MISSING   ') + name); failed++; return; }
      const address = options.from ? new URL(file.file, options.from.endsWith('/') ? options.from : options.from + '/').href : file.url;
      const bytes = await fetchChecked(address, file.bytes);
      if (bytes.length !== file.bytes) throw new Error('expected ' + file.bytes + ' bytes, got ' + bytes.length);
      if (sha384(bytes) !== file.sha384) throw new Error('SHA-384 does not match the manifest');
      await destinationPath(directory, file.file, false);
      const staged = join(dirname(path), '.rapier-plugin-' + randomBytes(18).toString('hex'));
      const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o644);
      temp = staged;
      try { await handle.writeFile(bytes); } finally { await handle.close(); }
      await destinationPath(directory, file.file, false);
      await rename(temp, path); temp = null;
      console.log('fetched   ' + name + '  (' + file.bytes + ' bytes)');
    } catch (error) {
      console.error('FAILED    ' + name + ': ' + error.message);
      failed++;
    } finally { if (temp) await rm(temp, {force: true}); }
  };
  let next = 0;
  await Promise.all(Array.from({length: 6}, async () => { while (next < jobs.length) await work(jobs[next++]); }));
  return failed;
}

const SAVE = `async save(request) {
        if (ONSAVE) {
          const next = await ONSAVE(request);
          rev = next.revision;
          return next;
        }
        rev = typeof rev === 'number' ? rev + 1 : String(Date.now());
        localStorage.setItem(key, JSON.stringify({content: request.content, revision: rev}));
        return {revision: rev};
      },`;
const PROPS = `content?: string;
  filename?: string;
  revision?: number | string;
  src?: string;
  plugins?: string;
  theme?: Theme;
  height?: string;
  onSave?: (request: SaveRequest) => Promise<{revision: number | string}> | {revision: number | string};`;

function reactTemplate(ts, client) {
  const type = text => ts ? text : '';
  return `${client ? "'use client';\n" : ''}import {useEffect, useRef} from 'react';
import {Rapier${type(', type SaveRequest, type Theme')}} from 'rapier-embed';
${type(`
export interface RapierEditorProps {
  ${PROPS}
}
`)}
export function RapierEditor({
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  src,
  plugins,
  theme = 'system',
  height = '32rem',
  onSave,
}${type(': RapierEditorProps')}) {
  const ref = useRef${type('<HTMLDivElement>')}(null);
  const saveRef = useRef(onSave);
  useEffect(() => { saveRef.current = onSave; });

  useEffect(() => {
    if (!ref.current) return;
    const key = 'rapier:' + filename;
    const kept = saveRef.current ? null : JSON.parse(localStorage.getItem(key) || 'null');
    let rev${type(': number | string')} = kept?.revision ?? revision;
    const editor = Rapier.mount(ref.current, {
      ...(src ? {src} : {}),
      ...(plugins ? {plugins} : {}),
      theme,
      keepUnsaved: true,
      load: {content: kept?.content ?? content, filename, revision: rev},
      ${SAVE.replaceAll('ONSAVE', 'saveRef.current')}
    });
    return () => editor.disconnect();
  }, [src, plugins, filename]);

  return <div ref={ref} style={{width: '100%', height}} />;
}
`;
}

function vueTemplate(ts) {
  const type = text => ts ? text : '';
  return `<script setup${type(' lang="ts"')}>
import {onBeforeUnmount, onMounted, ref} from 'vue';
import {Rapier${type(', type MountedEditor, type SaveRequest, type Theme')}} from 'rapier-embed';

${ts ? `const props = withDefaults(defineProps<{
  ${PROPS}
}>(), {
  content: '# Notes\\n',
  filename: 'notes.md',
  revision: 1,
  theme: 'system',
  height: '32rem',
});` : `const props = defineProps({
  content: {type: String, default: '# Notes\\n'},
  filename: {type: String, default: 'notes.md'},
  revision: {type: [Number, String], default: 1},
  src: {type: String, default: undefined},
  plugins: {type: String, default: undefined},
  theme: {type: String, default: 'system'},
  height: {type: String, default: '32rem'},
  onSave: {type: Function, default: undefined},
});`}

const root = ref${type('<HTMLElement | null>')}(null);
let editor${type(': MountedEditor | null')} = null;

onMounted(() => {
  if (!root.value) return;
  const key = 'rapier:' + props.filename;
  const kept = props.onSave ? null : JSON.parse(localStorage.getItem(key) || 'null');
  let rev${type(': number | string')} = kept?.revision ?? props.revision;
  editor = Rapier.mount(root.value, {
    ...(props.src ? {src: props.src} : {}),
    ...(props.plugins ? {plugins: props.plugins} : {}),
    theme: props.theme,
    keepUnsaved: true,
    load: {content: kept?.content ?? props.content, filename: props.filename, revision: rev},
    ${SAVE.replaceAll('ONSAVE', 'props.onSave').replaceAll('\n  ', '\n')}
  });
});

onBeforeUnmount(() => { editor?.disconnect(); editor = null; });
</script>

<template>
  <div ref="root" :style="{width: '100%', height: props.height}"></div>
</template>
`;
}

function svelteTemplate(svelte5, ts) {
  const type = text => ts ? text : '';
  const decl = svelte5
    ? `  let {content = '# Notes\\n', filename = 'notes.md', revision = 1, src, plugins, theme = 'system', height = '32rem', onSave}${type(`: {
    ${PROPS.replaceAll('\n', '\n  ')}
  }`)} = $props();`
    : `  export let content = '# Notes\\n';\n  export let filename = 'notes.md';\n  export let revision = 1;\n  export let src = undefined;\n  export let plugins = undefined;\n  export let theme = 'system';\n  export let height = '32rem';\n  export let onSave = undefined;`;
  return `<script${type(' lang="ts"')}>
  import {onMount} from 'svelte';
  import {Rapier${type(', type SaveRequest, type Theme')}} from 'rapier-embed';

${decl}
  let root${type(': HTMLElement')};

  onMount(() => {
    const key = 'rapier:' + filename;
    const kept = onSave ? null : JSON.parse(localStorage.getItem(key) || 'null');
    let rev${type(': number | string')} = kept?.revision ?? revision;
    const editor = Rapier.mount(root, {
      ...(src ? {src} : {}),
      ...(plugins ? {plugins} : {}),
      theme,
      keepUnsaved: true,
      load: {content: kept?.content ?? content, filename, revision: rev},
      ${SAVE.replaceAll('ONSAVE', 'onSave')}
    });
    return () => editor.disconnect();
  });
</script>

<div bind:this={root} style={\`width:100%;height:\${height}\`}></div>
`;
}

const ASTRO_TEMPLATE = `---
const {content = '# Notes\\n', filename = 'notes.md', src, plugins, theme = 'system', height = '32rem'} = Astro.props;
---
<div
  data-rapier-editor
  data-content={content}
  data-filename={filename}
  data-src={src}
  data-plugins={plugins}
  data-theme={theme}
  style={\`width:100%;height:\${height}\`}
></div>
<script>
  import {Rapier} from 'rapier-embed';
  for (const el of document.querySelectorAll('[data-rapier-editor]')) {
    if (el.dataset.mounted) continue;
    el.dataset.mounted = '1';
    const filename = el.dataset.filename || 'notes.md';
    const stored = JSON.parse(localStorage.getItem('rapier:' + filename) || 'null');
    let revision = stored?.revision ?? 1;
    Rapier.mount(el, {
      ...(el.dataset.src ? {src: el.dataset.src} : {}),
      ...(el.dataset.plugins ? {plugins: el.dataset.plugins} : {}),
      theme: el.dataset.theme || 'system',
      keepUnsaved: true,
      load: {content: stored?.content ?? el.dataset.content ?? '# Notes\\n', filename, revision},
      async save({content}) {
        revision = typeof revision === 'number' ? revision + 1 : 1;
        localStorage.setItem('rapier:' + filename, JSON.stringify({content, revision}));
        return {revision};
      },
    });
  }
</script>
`;

function npmTemplate(ts) {
  const type = text => ts ? text : '';
  return `import {Rapier, defineRapierEditor${type(', type MountOptions, type MountedEditor')}} from 'rapier-embed';
export {Rapier, defineRapierEditor};

export function mountEditor(target${type(': HTMLElement')}, {
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  ...options
}${type(': MountOptions & {content?: string; filename?: string; revision?: number | string}')} = {})${type(': MountedEditor')} {
  const key = 'rapier:' + filename;
  const kept = options.save ? null : JSON.parse(localStorage.getItem(key) || 'null');
  let rev${type(': number | string')} = kept?.revision ?? revision;
  return Rapier.mount(target, {
    keepUnsaved: true,
    load: {content: kept?.content ?? content, filename, revision: rev},
    async save(request) {
      rev = typeof rev === 'number' ? rev + 1 : String(Date.now());
      localStorage.setItem(key, JSON.stringify({content: request.content, revision: rev}));
      return {revision: rev};
    },
    ...options,
  });
}
`;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notes</title>
<style>html,body,#editor{margin:0;height:100%;font:16px system-ui,sans-serif}</style>
<div id="editor"></div>
<script>
if (location.protocol === 'file:') document.querySelector('#editor').textContent = 'The editor cannot be framed by a file: page: it needs an https page, or http on localhost. Serve your app over one of those.';
</script>
<script type="module">
import {Rapier} from './rapier-embed.mjs';

const key = 'rapier:notes.md';
const saved = JSON.parse(localStorage.getItem(key) || 'null');
let revision = saved?.revision ?? 1;
Rapier.mount(document.querySelector('#editor'), {
  keepUnsaved: true,
  load: {content: saved?.content ?? '# Notes\\n', filename: 'notes.md', revision},
  async save({content}) {
    localStorage.setItem(key, JSON.stringify({content, revision: ++revision}));
    return {revision};
  },
});
</script>
</html>
`;

const BUNDLERS = ['vite', 'webpack', 'esbuild', 'rollup', 'rolldown', 'parcel', '@rspack/core', '@rsbuild/core', 'tsup'];
function bundled(directory) {
  const pkg = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  return BUNDLERS.some(name => pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
}

function use(place, file, directory) {
  if (place === 'html') {
    const folder = relative(process.cwd(), directory);
    return 'npx serve' + (folder ? ' "' + folder + '"' : '') + (file === 'index.html' ? '' : '\nhttp://localhost:3000/' + file);
  }
  const local = file.replace(/^src\//, ''), bare = local.replace(/\.(tsx|jsx|ts)$/, '');
  if (place === 'npm') return (bundled(directory) ? '' : 'needs a bundler: vite, webpack or esbuild\n') + `import {mountEditor} from './${bare}';\nmountEditor(document.querySelector('#editor'));`;
  if (place === 'react') return `import {RapierEditor} from './${bare}';`;
  if (place === 'next') return `import {RapierEditor} from '../${bare}';`;
  if (place === 'astro') return `import RapierEditor from '../${local}';`;
  const kit = place === 'svelte' && existsSync(join(directory, 'src/routes'));
  return `import RapierEditor from '${kit ? '../' : './'}${local}';`;
}

const root = fileURLToPath(new URL('.', import.meta.url));
const version = () => JSON.parse(readFileSync(root + 'package.json', 'utf8')).version;
const {main, fault, help, destinationPath} = library({name: 'rapier-embed', version, root, component: 'RapierEditor', starter: 'rapier-editor', use,
  page: () => ({'rapier-embed.mjs': readFileSync(root + 'embed.mjs')}),
  starters: {html: HTML_TEMPLATE, npm: npmTemplate, react: reactTemplate, vue: vueTemplate, svelte: svelteTemplate, astro: ASTRO_TEMPLATE},
  usage: '\n       rapier-embed plugins <directory> [--build reader|full] [--with ocr] [--only name,name] [--from <address>] [--manifest <file or address>] [--check]',
  commands: {plugins: async argv => { if (await plugins(['plugins', ...argv])) process.exitCode = 1; }},
});

if (process.argv[1] && await realpath(fileURLToPath(import.meta.url)) === await realpath(process.argv[1]).catch(() => null)) await main(process.argv.slice(2));
