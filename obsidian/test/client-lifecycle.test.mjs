import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {createHash} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, rm, symlink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let bundle;
before(async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'jxl-obsidian-lifecycle-'));
  const scratch = join(rootDir, 'repo/jxl-obsidian');
  try {
    await mkdir(scratch, {recursive: true});
    await symlink(resolve(here, 'family'), join(scratch, 'family'), 'dir');
    await symlink(resolve(here, 'jxl'), join(scratch, 'jxl'), 'dir');
    await cp(join(here, 'src'), join(scratch, 'src'), {recursive: true});
    for (const file of ['build.mjs', 'build-config.mjs']) await cp(join(here, file), join(scratch, file));
    await mkdir(join(scratch, 'node_modules'));
    await symlink(resolve(process.env.JXL_PACKAGE || join(here, 'node_modules/jpegxl')), join(scratch, 'node_modules/jpegxl'), 'dir');
    await symlink(dirname(require.resolve((process.env.ESBUILD || 'esbuild') + '/package.json')), join(scratch, 'node_modules/esbuild'), 'dir');
    const built = spawnSync(process.execPath, ['build.mjs'], {
      cwd: scratch,
      encoding: 'utf8',
      env: {...process.env, MEDIABUNNY_VENDOR: resolve(here, 'vendor/mediabunny-1.66.5.min.cjs.gz')},
    });
    assert.equal(built.status, 0, built.stderr);
    bundle = await readFile(join(scratch, 'main.js'), 'utf8');
  } finally { await rm(rootDir, {recursive: true, force: true}); }
});

function host(imageDecoder) {
  const state = {imageDecoder, created: [], revoked: [], scripts: [], workers: [], constructorError: null, postError: null,
    dom: 0, notices: [], views: new Map(), layout: [], frames: new Map(), canceledFrames: [], observers: [],
    registered: [], modals: [], reads: 0, resourcePaths: 0, writes: 0, editorWrites: 0, nextFrame: 1, pathCalls: 0,
    attachmentPath: async name => name,
    loadData: async () => null, readBinary: async () => new Uint8Array([1, 2, 3]).buffer,
    probe: async () => { throw new Error('no native decoder'); }};
  class Element {
    constructor(tag = 'div') { this.tag = tag; this.dataset = {}; this.children = []; this.attrs = new Map(); }
    empty() { state.dom++; this.children = []; }
    append(...nodes) { for (const n of nodes) { if (typeof n === 'object' && n) n.parent = this; this.children.push(n); } }
    appendChild(n) { this.append(n); return n; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
    addEventListener() {}
    removeEventListener() {}
    addClass() { state.dom++; }
    addClasses() { state.dom++; }
    createEl(tag) { state.dom++; const child = tag === 'img' ? new Image() : new Element(tag); this.children.push(child); return child; }
    createSpan() { return this.createEl('span'); }
    createDiv() { return this.createEl('div'); }
    setAttribute(name, value) { state.dom++; this.attrs.set(name, value); }
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    removeAttribute(name) { state.dom++; this.attrs.delete(name); }
    querySelector(selector) { return selector === 'img' ? this.children.find(child => child.tag === 'img') ?? null : null; }
    querySelectorAll(selector) { return selector === '.internal-embed[src]' ? this.embeds ?? [] : []; }
    contains(child) { return this.children.includes(child); }
    set textContent(value) { state.dom++; this.text = value; }
    set src(value) { state.dom++; this.source = value; }
    get src() { return this.source ?? ''; }
  }
  class Image extends Element {
    constructor() { super('img'); this.shown = []; }
    set src(value) { this.shown.push(value); this._src = value; }
    get src() { return this._src; }
  }
  class Worker {
    constructor(url) {
      if (state.constructorError) throw state.constructorError;
      this.url = url; this.messages = []; this.terminated = 0; state.workers.push(this);
    }
    postMessage(message) { if (state.postError) throw state.postError; this.messages.push(message); }
    terminate() { this.terminated++; }
    reply(result, message = this.messages.shift()) { this.onmessage?.({data: {id: message.id, ok: true, result}}); }
  }
  state.vaultFiles = new Map();
  state.vaultText = new Map();
  state.trashed = [];
  state.openLeaves = [];
  state.resolvedLinks = {};
  state.editorExtensions = [];
  state.requiredModules = [];
  state.failNoteProcess = new Set();
  state.saveData = async d => { state.savedData = d; };
  const normalizePath = p => String(p ?? '').replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '');
  const putVaultFile = (rawPath, content, mtime = 1) => {
    const path = normalizePath(rawPath);
    const name = path.split('/').pop();
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 ? name.slice(dot + 1) : '';
    const basename = dot > 0 ? name.slice(0, dot) : name;
    const raw = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
    const f = Object.assign(new state.obsidian.TFile(), {path, name, extension, basename, stat: {size: raw.byteLength, mtime, ctime: 1}, _bytes: raw});
    state.vaultFiles.set(path, f);
    if (typeof content === 'string' || extension === 'md' || extension === 'canvas' || extension === 'base') {
      state.vaultText.set(path, typeof content === 'string' ? content : new TextDecoder().decode(raw));
    }
    return f;
  };
  state.putVaultFile = putVaultFile;

  const app = {
    workspace: {
      onLayoutReady(callback) { state.layout.push(callback); }, on(name, cb) { (state.workspaceEvents ||= {})[name] = cb; return name; },
      getLeavesOfType: type => (type === 'markdown' ? state.openLeaves : []),
      getActiveFile: () => null, getActiveViewOfType: type => (state.activeView && (!type || state.activeView instanceof type) ? state.activeView : null),
    },
    vault: {
      getAbstractFileByPath: p => state.vaultFiles.get(normalizePath(p)) ?? null,
      getFileByPath: p => state.vaultFiles.get(normalizePath(p)) ?? null,
      getFiles: () => [...state.vaultFiles.values()],
      getMarkdownFiles: () => [...state.vaultFiles.values()].filter(f => f.extension === 'md'),
      async readBinary(file) {
        state.reads++;
        if (file && file._bytes) return file._bytes.slice().buffer;
        return state.readBinary(file);
      },
      async read(file) {
        if (state.failNoteProcess.has(file.path)) throw new Error('Note read failed');
        return state.vaultText.get(file.path) ?? '';
      },
      async cachedRead(file) {
        if (state.failNoteProcess.has(file.path)) throw new Error('Note cachedRead failed');
        return state.vaultText.get(file.path) ?? '';
      },
      async process(file, fn) {
        if (state.failNoteProcess.has(file.path)) throw new Error('Note write failed');
        const cur = state.vaultText.get(file.path) ?? '';
        const next = fn(cur);
        state.vaultText.set(file.path, next);
        const raw = new TextEncoder().encode(next);
        file._bytes = raw;
        file.stat = {...file.stat, size: raw.byteLength};
        return next;
      },
      getResourcePath(file) { state.resourcePaths++; return 'vault:' + file.path; },
      async createBinary(path, buf) {
        state.writes++;
        const clean = normalizePath(path);
        if (state.vaultFiles.has(clean)) throw new Error('File already exists: ' + clean);
        if (buf instanceof ArrayBuffer || ArrayBuffer.isView(buf)) {
          return putVaultFile(clean, buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        }
        return {path: clean};
      },
    },
    metadataCache: {
      get resolvedLinks() { return state.resolvedLinks; },
      getFirstLinkpathDest: (link, fromNote) => {
        if (state.getFirstLinkpathDest) return state.getFirstLinkpathDest(link, fromNote);
        return state.file ?? null;
      },
      getCache: p => state.getCache?.(p) ?? null,
      getFileCache: f => state.getCache?.(f?.path) ?? null,
    },
    fileManager: {
      getAvailablePathForAttachment(...args) { state.pathCalls++; return state.attachmentPath(...args); },
      generateMarkdownLink: file => '[[' + file.path + ']]',
      async trashFile(file) {
        state.trashed.push(file.path);
        state.vaultFiles.delete(file.path);
        state.vaultText.delete(file.path);
      },
    },
  };
  class Plugin {
    constructor() { this.app = app; }
    loadData() { return state.loadData(); }
    saveData(d) { return state.saveData(d); }
    addSettingTab() { state.registered.push('settings'); }
    registerView(type, factory) { state.views.set(type, factory); }
    registerExtensions() { state.registered.push('extensions'); }
    registerMarkdownPostProcessor(callback) { state.markdown = callback; }
    registerEditorExtension(ext) { state.registered.push('editor-extension'); state.editorExtensions.push(ext); }
    registerEvent() { state.registered.push('event'); }
    registerDomEvent() { state.registered.push('dom'); }
    register(cleanup) { (state.cleanups ||= []).push(cleanup); }
    addCommand(cmd) { state.registered.push('command'); (state.commands ||= []).push(cmd); return cmd; }
  }
  const editorLivePreviewField = {__id: 'editorLivePreviewField'};
  const editorInfoField = {__id: 'editorInfoField'};
  const obsidian = {
    Plugin, normalizePath, editorLivePreviewField, editorInfoField,
    TFile: class {}, TFolder: class { constructor(path = '') { this.path = path; this.name = path.split('/').pop() || ''; } isRoot() { return !this.path; } }, MarkdownView: class {},
    FileView: class { constructor(leaf) { this.contentEl = leaf.contentEl; } },
    Modal: class { constructor() { this.contentEl = new Element(); state.modals.push(this); } setTitle() {} open() { this.onOpen(); } close() { this.onClose(); } },
    PluginSettingTab: class {}, Platform: {isMobile: false},
    Setting: class { addButton(callback) { const button = {setButtonText() { return this; }, onClick() { return this; }, setCta() { return this; }, setDisabled() { return this; }}; callback(button); return this; } },
    Notice: class { constructor(text) { this.text = text; state.notices.push(this); } hide() { this.hidden = true; } },
  };
  class WidgetType { eq() { return false; } ignoreEvent() { return false; } destroy() {} }
  const Decoration = {
    none: {size: 0, items: []},
    replace: spec => ({kind: 'replace', spec, range: (from, to) => ({from, to, value: {kind: 'replace', spec}})}),
    widget: spec => ({kind: 'widget', spec, range: (from, to = from) => ({from, to, value: {kind: 'widget', spec}})}),
  };
  class RangeSetBuilder {
    constructor() { this.items = []; }
    add(from, to, value) { this.items.push({from, to, value}); }
    finish() { return {size: this.items.length, items: this.items}; }
  }
  const StateField = { define: config => ({kind: 'StateField', config}) };
  const Prec = { highest: ext => ({kind: 'Prec.highest', ext}) };
  const ViewPlugin = { fromClass: (cls, spec) => ({kind: 'ViewPlugin', cls, spec}) };
  const EditorView = { decorations: { from: field => ({kind: 'decorations.from', field}) } };
  const cmState = {RangeSetBuilder, StateField, Prec};
  const cmView = {WidgetType, Decoration, ViewPlugin, EditorView};
  state.cm = {editorLivePreviewField, editorInfoField, cmState, cmView};

  const module = {exports: {}}, body = new Element(), head = new Element('head');
  state.head = head;
  state.obsidian = obsidian;
  runInNewContext(bundle, {
    module, exports: module.exports,
    require: name => {
      state.requiredModules.push(name);
      if (name === 'obsidian') return obsidian;
      if (name === '@codemirror/state') return cmState;
      if (name === '@codemirror/view') return cmView;
      throw new Error('Unexpected require: ' + name);
    },
    Worker, Blob, File, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Error, DOMException, AbortController, atob, btoa, crypto: globalThis.crypto,
    ImageDecoder: state.imageDecoder, HTMLImageElement: Image, activeDocument: {
      body, head,
      getElementById(id) { return [...this.head.children, ...this.body.children].find(c => c.id === id || c.attrs?.get('id') === id) ?? null; },
      addEventListener() {}, removeEventListener() {},
      createDocumentFragment: () => new Element('fragment'),
      createElement: tag => tag === 'img' ? new Image() : new Element(tag),
      createElementNS: (_ns, tag) => new Element(tag),
    }, createImageBitmap: (...args) => state.probe(...args),
    MutationObserver: class {
      constructor(callback) { this.callback = callback; state.observers.push(this); }
      observe(_target, options) { this.observing = true; this.options = options; } disconnect() { this.observing = false; }
    },
    window: {
      setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: id => globalThis.clearTimeout(id),
      requestAnimationFrame(callback) { const id = state.nextFrame++; state.frames.set(id, callback); return id; },
      cancelAnimationFrame(id) { state.canceledFrames.push(id); state.frames.delete(id); },
    },
    URL: {
      createObjectURL(blob) { const url = `blob:worker-${state.created.length}`; state.created.push(url); state.scripts.push(blob); return url; },
      revokeObjectURL(url) { state.revoked.push(url); },
    },
  }, {filename: 'main.js'});
  const plugin = new module.exports.default();
  return {state, plugin, body, head, Element, engine: plugin.engine, unload: () => plugin.onunload()};
}
const bytes = () => new Uint8Array([1, 2, 3]);
const settled = promise => promise.then(value => ({value}), error => ({error}));
async function completes(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('worker call did not settle')), 1000); })]);
  } finally { clearTimeout(timer); }
}
const listeners = controller => getEventListeners(controller.signal, 'abort').length;
const clean = h => {
  assert.deepEqual([...h.state.revoked].sort(), [...h.state.created].sort());
  assert.ok(h.state.workers.every(w => w.terminated === 1 && w.onmessage === null && w.onerror === null));
};

test('saved quality is honored and an untouched quality stays unset', async t => {
  for (const data of [null, {quality: 73}]) {
    const h = host(); t.after(h.unload); h.state.loadData = async () => data;
    await h.plugin.onload();
    assert.equal(h.plugin.settings.quality, data?.quality);
  }
});

test('failed worker construction releases its URL and abort listener', {timeout: 2000}, async t => {
  const h = host(), old = new AbortController();
  t.after(h.unload);
  h.state.constructorError = new Error('worker construction failed');
  await assert.rejects(h.engine.analyze(bytes(), 'png', old.signal), /worker construction failed/);
  const worker = Buffer.from(await h.state.scripts[0].arrayBuffer());
  t.diagnostic(JSON.stringify({pluginBytes: Buffer.byteLength(bundle), workerBytes: worker.length, workerSHA256: createHash('sha256').update(worker).digest('hex')}));
  assert.deepEqual([...h.state.revoked], [...h.state.created]);
  assert.equal(listeners(old), 0);
  h.state.constructorError = null;
  const retry = settled(h.engine.analyze(bytes(), 'png'));
  old.abort();
  h.state.workers[0].reply('retried');
  assert.deepEqual(await retry, {value: 'retried'});
  h.unload();
  clean(h);
});

test('failed posting cannot cancel another call when its old signal aborts', {timeout: 2000}, async t => {
  const h = host(), old = new AbortController();
  t.after(h.unload);
  h.state.postError = new Error('posting failed');
  await assert.rejects(h.engine.analyze(bytes(), 'png', old.signal), /posting failed/);
  h.state.postError = null;
  const retry = settled(h.engine.analyze(bytes(), 'png'));
  old.abort();
  h.state.workers[0].reply('retried');
  assert.deepEqual(await retry, {value: 'retried'});
  assert.equal(listeners(old), 0);
  assert.equal(h.state.workers.length, 1);
  h.unload();
  clean(h);
});

test('plug-in unload settles calls without abort signals and releases the worker once', {timeout: 2000}, async () => {
  const h = host();
  const display = settled(h.engine.display(bytes(), 100));
  const png = settled(h.engine.toPng(bytes()));
  h.unload();
  h.unload();
  assert.equal((await completes(display)).error?.message, 'The converter stopped.');
  assert.equal((await completes(png)).error?.message, 'The converter stopped.');
  clean(h);
});

test('a picture shown and a picture converted never share a worker, and cancelling the conversion leaves the picture shown', {timeout: 2000}, async () => {
  const h = host(), controller = new AbortController();
  const shown = settled(h.engine.display(bytes(), 100));
  const converting = settled(h.engine.convert(bytes(), 'png', {mode: 'auto'}, controller.signal));
  assert.equal(h.state.workers.length, 2);
  const [show, work] = h.state.workers;
  assert.deepEqual(show.messages.map(m => m.op), ['display']);
  assert.deepEqual(work.messages.map(m => m.op), ['convert']);
  controller.abort();
  assert.equal((await converting).error?.name, 'AbortError');
  assert.equal(show.terminated, 0);
  show.reply({png: bytes()});
  assert.ok((await shown).value);
  h.unload();
  clean(h);
});

test('cancel preserves each caller error and the next worker can complete', {timeout: 2000}, async t => {
  const h = host(), controller = new AbortController();
  t.after(h.unload);
  const canceled = settled(h.engine.analyze(bytes(), 'png', controller.signal));
  const peer = settled(h.engine.toPng(bytes()));
  controller.abort();
  assert.equal((await canceled).error?.name, 'AbortError');
  assert.equal((await canceled).error?.message, 'Canceled');
  assert.equal((await peer).error?.message, 'Canceled');
  assert.equal(listeners(controller), 0);
  const retry = h.engine.toPng(bytes());
  h.state.workers[1].reply('retried');
  assert.equal(await retry, 'retried');
  h.unload();
  clean(h);
});

test('a failed worker settles all jobs and its late error cannot stop its replacement', {timeout: 2000}, async t => {
  const h = host(), controller = new AbortController();
  t.after(h.unload);
  const first = settled(h.engine.analyze(bytes(), 'png', controller.signal));
  const peer = settled(h.engine.toPng(bytes()));
  const oldError = h.state.workers[0].onerror;
  oldError({message: 'worker failed'});
  assert.equal((await first).error?.message, 'worker failed');
  assert.equal((await peer).error?.message, 'worker failed');
  assert.equal(listeners(controller), 0);
  const retry = settled(h.engine.toPng(bytes()));
  oldError({message: 'late worker error'});
  h.state.workers[1].reply('retried');
  assert.deepEqual(await retry, {value: 'retried'});
  h.unload();
  clean(h);
});


const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };
const turn = () => new Promise(resolve => setImmediate(resolve));
const file = () => ({path: 'picture.jxl', basename: 'picture', stat: {mtime: 1, size: 3}});

test('unload during a vault read cannot restart the engine or refill its cache', async t => {
  const h = host(), read = deferred(); t.after(h.unload);
  h.state.readBinary = () => read.promise;
  const result = settled(h.plugin.decodedUrl(file()));
  h.unload(); read.resolve(bytes().buffer); await turn();
  if (h.state.workers.length) h.state.workers[0].reply({png: bytes()});
  const done = await completes(result);
  assert.equal(h.state.workers.length, 0);
  assert.equal(h.state.created.length, 0);
  assert.equal(h.plugin.cache.size, 0);
  assert.equal(done.error?.message, 'The converter stopped.');
});

test('a completed worker reply cannot publish its URL after unload', async t => {
  const h = host(); t.after(h.unload);
  const result = settled(h.plugin.decodedUrl(file())); await turn();
  h.state.workers[0].reply({png: bytes()});
  h.unload();
  const done = await completes(result);
  assert.equal(h.state.created.length, 1, 'only the retired worker URL was created');
  assert.equal(h.plugin.cache.size, 0);
  assert.equal(done.error?.message, 'The converter stopped.');
  clean(h);
});

for (const supported of [true, false]) test(`a late native probe cannot publish or decode after unload (${supported})`, async t => {
  const h = host(), probe = deferred(); t.after(h.unload);
  let closed = 0; h.state.probe = () => probe.promise;
  const result = settled(h.plugin.url(file())); h.unload();
  if (supported) probe.resolve({close() { closed++; }}); else probe.reject(new Error('no native decoder'));
  await turn();
  if (h.state.workers.length) h.state.workers[0].reply({png: bytes()});
  const done = await completes(result);
  assert.equal(closed, supported ? 1 : 0);
  assert.equal(h.state.resourcePaths, 0); assert.equal(h.state.reads, 0);
  assert.equal(h.state.workers.length, 0); assert.equal(h.state.created.length, 0);
  assert.equal(done.error?.message, 'The converter stopped.');
});

test('unload before saved settings resolve cannot register the plugin', async () => {
  const h = host(), settings = deferred(); h.state.loadData = () => settings.promise;
  const loading = h.plugin.onload(); h.unload(); settings.resolve(null); await loading;
  assert.equal(h.state.registered.length, 0); assert.equal(h.state.layout.length, 0); assert.equal(h.state.views.size, 0);
});

test('a deferred layout callback cannot install after unload', async () => {
  const h = host(); await h.plugin.onload(); h.unload();
  const registrations = h.state.registered.length, dom = h.state.dom, observers = h.state.observers.length;
  h.state.layout[0]();
  assert.equal(h.state.observers.length, observers); assert.equal(h.state.registered.length, registrations); assert.equal(h.state.dom, dom);
});

test('unload stops an in-flight Live Preview widget decode from touching DOM', async t => {
  const h = host(), read = deferred(); t.after(h.unload);
  h.state.putVaultFile('Attachments/pic.jxl', new Uint8Array([0xff, 0x0a]));
  h.state.readBinary = () => read.promise;
  await h.plugin.onload();
  const flat = x => Array.isArray(x) ? x.flatMap(flat) : x?.kind === 'Prec.highest' ? flat(x.ext) : [x];
  const stateField = flat(h.state.editorExtensions[0]).find(e => e?.kind === 'StateField');
  const decos = stateField.config.create({
    doc: {length: 25, toString: () => '![[Attachments/pic.jxl]]\n'},
    selection: {ranges: [{from: 25, to: 25}]},
    field: f => f === h.state.cm.editorLivePreviewField ? true : f === h.state.cm.editorInfoField ? {file: {path: 'Note.md'}} : undefined,
  });
  const widget = decos.items[0].value.spec.widget;
  const domEl = widget.toDOM();
  await turn();
  h.unload();
  const domBefore = h.state.dom;
  read.resolve(bytes().buffer);
  await turn(); await turn();
  assert.equal(h.state.dom, domBefore);
  assert.equal(domEl.querySelector('img').shown.length, 0);
});

test('a native-probe continuation cannot update a file view after plugin unload', async () => {
  const h = host(), probe = deferred(); h.state.probe = () => probe.promise; await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file()); h.unload(); const dom = h.state.dom;
  probe.resolve({close() {}}); await loading;
  assert.equal(h.state.dom, dom); assert.equal(h.state.resourcePaths, 0);
});

test('a file view closed during native probing stays empty', async t => {
  const h = host(), probe = deferred(); t.after(h.unload); h.state.probe = () => probe.promise; await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file()); await view.onUnloadFile(); const dom = h.state.dom;
  probe.resolve({close() {}}); await turn(); if (h.state.workers.length) h.state.workers[0].reply(false); await loading;
  assert.equal(h.state.dom, dom); assert.equal(contentEl.children.length, 0);
});

test('an embed fallback failure after unload cannot replace its DOM', async t => {
  const h = host(), read = deferred(); t.after(h.unload); h.state.file = file(); h.state.readBinary = () => read.promise;
  const embed = new h.Element(); embed.attrs.set('src', 'picture.jxl'); h.body.embeds = [embed];
  h.plugin.hydrate(h.body, 'note.md'); await turn(); h.unload(); const dom = h.state.dom;
  read.reject(new Error('vault read failed')); await turn(); await turn();
  assert.equal(h.state.dom, dom); assert.equal(h.state.workers.length, 0); assert.equal(h.state.created.length, 0);
});

test('a pasted file read after unload cannot restart conversion or publish a notice or link', async () => {
  const h = host(), read = deferred(), input = {name: 'picture.png', type: 'image/png', arrayBuffer: () => read.promise};
  const editor = {replaceRange() { h.state.editorWrites++; }};
  const importing = h.plugin.importAll([input], editor, {line: 0, ch: 0}, 'note.md');
  h.unload(); read.resolve(bytes().buffer); await turn();
  if (h.state.workers.length) h.state.workers[0].reply({bytes: null, reason: 'No smaller.'});
  await completes(importing);
  assert.equal(h.state.workers.length, 0); assert.equal(h.state.writes, 0); assert.equal(h.state.editorWrites, 0);
  assert.equal(h.state.notices.length, 1); assert.equal(h.state.notices[0].hidden, true);
});


test('a deferred attachment path cannot start a vault write after unload', async () => {
  const h = host(), path = deferred(), input = {name: 'picture.png', type: 'image/png', arrayBuffer: async () => bytes().buffer};
  h.state.attachmentPath = () => path.promise;
  const editor = {replaceRange() { h.state.editorWrites++; }};
  const importing = h.plugin.importAll([input], editor, {line: 0, ch: 0}, 'note.md'); await turn();
  h.state.workers[0].reply({bytes: null, reason: 'No smaller.'}); await turn(); assert.equal(h.state.pathCalls, 1);
  h.unload(); path.resolve('picture.png'); await completes(importing);
  assert.equal(h.state.writes, 0); assert.equal(h.state.editorWrites, 0); assert.equal(h.state.notices.length, 1);
});

for (const closePlugin of [true, false]) test(`late modal analysis cannot redraw a closed owner (${closePlugin})`, async t => {
  const h = host(), read = deferred(); t.after(h.unload);
  h.plugin.port = {exists: () => false, read: () => read.promise};
  h.plugin.convert([{...file(), path: 'picture.png', extension: 'png'}], 'Convert this picture');
  const modal = h.state.modals[0];
  if (closePlugin) h.unload(); else modal.close();
  const dom = h.state.dom; read.resolve(bytes()); await turn();
  if (h.state.workers.length) h.state.workers[0].reply({kind: 'still', look: 'photo'});
  await turn();
  assert.equal(h.state.workers.length, 0); assert.equal(h.state.dom, dom);
});


test('a live display publishes the same bytes, reuses its cache and releases both URLs on unload', async () => {
  const h = host(), picture = file(), png = bytes();
  const reading = h.plugin.decodedUrl(picture); await turn(); h.state.workers[0].reply({png});
  const url = await reading;
  assert.equal(await h.plugin.decodedUrl(picture), url); assert.equal(h.state.reads, 1);
  assert.deepEqual(new Uint8Array(await h.state.scripts[1].arrayBuffer()), png);
  assert.equal(h.plugin.cache.size, 1); h.unload(); assert.equal(h.plugin.cache.size, 0); clean(h);
});

test('a live file view publishes its native URL after the bitmap is closed', async t => {
  const h = host(); t.after(h.unload); let closed = 0;
  h.state.probe = async () => ({close() { closed++; }}); await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file());
  await turn(); h.state.workers[0].reply(false); await loading;
  assert.equal(closed, 1); assert.equal(contentEl.children[0].src, 'vault:picture.jxl');
  assert.equal(h.state.workers.length, 1);
});

test('where the app animates JPEG XL itself, an animation shows natively with no decode and no read', async t => {
  const h = host(class {
    static async isTypeSupported() { return true; }
    constructor() { this.tracks = {ready: Promise.resolve(), selectedTrack: {frameCount: 2}}; }
    close() {}
  }); t.after(h.unload);
  h.state.probe = async () => ({close() {}}); await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  await view.onLoadFile(file());
  assert.equal(contentEl.children[0].src, 'vault:picture.jxl');
  assert.equal(h.state.workers.length, 0); assert.equal(h.state.reads, 0);
});

test('an animation plays its first loop as its frames arrive, then the whole animation takes over', async t => {
  const h = host(); t.after(h.unload);
  h.state.probe = async () => { throw new Error('no native JPEG XL'); }; await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file());
  await turn(); const worker = h.state.workers[0], call = worker.messages[0];
  const part = (index, loops = 0) => worker.onmessage({data: {id: call.id, part: {index, delayMs: 30, png: bytes(), width: 1, height: 1, loops}}});
  part(0); await new Promise(r => setTimeout(r, 10));
  const img = contentEl.children[0];
  assert.equal(img.shown.length, 1, 'the first frame shows at once');
  part(1); part(2);
  worker.reply({png: bytes(), animated: true, frames: 3, width: 1, height: 1});
  await loading;
  assert.equal(img.shown.length, 4);
  assert.equal(h.state.revoked.filter(u => img.shown.slice(0, 3).includes(u)).length >= 2, true, 'earlier frames are released');
  assert.equal(img.shown[3], 'blob:worker-4', 'the whole animation is the last url');
});

test('an animation that plays once waits for the whole animation', async t => {
  const h = host(); t.after(h.unload);
  h.state.probe = async () => { throw new Error('no native JPEG XL'); }; await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file());
  await turn(); const worker = h.state.workers[0], call = worker.messages[0];
  worker.onmessage({data: {id: call.id, part: {index: 0, delayMs: 30, png: bytes(), width: 1, height: 1, loops: 1}}});
  await new Promise(r => setTimeout(r, 10));
  const img = contentEl.children[0];
  assert.equal(img.shown.length, 0);
  worker.reply({png: bytes(), animated: true, frames: 2, width: 1, height: 1});
  await loading;
  assert.equal(img.shown.length, 1);
});

test('a live file view plays an animation with the package decoder', async t => {
  const h = host(); t.after(h.unload);
  h.state.probe = async () => ({close() {}}); await h.plugin.onload();
  const contentEl = new h.Element(), view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(file());
  await turn(); h.state.workers[0].reply(true);
  await turn(); h.state.workers[0].reply({png: bytes(), animated: true});
  await loading;
  assert.match(contentEl.children[0].src, /^blob:/);
});


for (const stage of ['convert', 'verify']) test(`a completed import reply cannot acquire an attachment path after unload (${stage})`, async () => {
  const h = host(), input = {name: 'picture.png', type: 'image/png', arrayBuffer: async () => bytes().buffer};
  const editor = {replaceRange() { h.state.editorWrites++; }};
  const importing = h.plugin.importAll([input], editor, {line: 0, ch: 0}, 'note.md'); await turn();
  if (stage === 'verify') {
    h.state.workers[0].reply({bytes: bytes(), kept: 'pixels'}); await turn();
    h.state.workers[0].reply({ok: true});
  } else h.state.workers[0].reply({bytes: null, reason: 'No smaller.'});
  h.unload(); await completes(importing);
  assert.equal(h.state.pathCalls, 0); assert.equal(h.state.writes, 0); assert.equal(h.state.editorWrites, 0);
  assert.equal(h.state.notices.length, 1); assert.equal(h.state.notices[0].hidden, true); clean(h);
});

test('Live preview embeds use a CodeMirror 6 editor extension with external @codemirror/*, and one observer watches only for pictures other views draw', async t => {
  const h = host(); t.after(h.unload);
  h.state.putVaultFile('Attachments/diagram.jxl', new Uint8Array([0xff, 0x0a, 1, 2]));
  h.state.putVaultFile('Attachments/my shot (1).jxl', new Uint8Array([0xff, 0x0a, 3, 4]));
  h.state.putVaultFile('Notes/Walk.md', 'Intro ![[diagram.jxl|300]]');
  h.state.getFirstLinkpathDest = () => null;
  await h.plugin.onload();
  for (const fn of h.state.layout) fn();

  assert.equal(h.state.observers.length, 1, 'one observer per window, for pictures other views draw (a Base\'s card covers, other plugins)');
  assert.deepEqual([...h.state.observers[0].options.attributeFilter], ['src', 'style']);
  assert.ok(h.state.requiredModules.includes('@codemirror/state'));
  assert.ok(h.state.requiredModules.includes('@codemirror/view'));
  assert.equal(h.state.editorExtensions.length, 1);

  const flat = x => Array.isArray(x) ? x.flatMap(flat) : x?.kind === 'Prec.highest' ? flat(x.ext) : [x];
  const stateField = flat(h.state.editorExtensions[0]).find(e => e?.kind === 'StateField');
  assert.ok(stateField);

  const docText = [
    'Intro ![[diagram.jxl|300]] text',
    'Second ![[Attachments/diagram.jxl|320x180]] line',
    'Markdown ![240](<Attachments/my shot (1).jxl>)',
    '`![[diagram.jxl|100]]`',
    '![[diagram.jxl]]',
  ].join('\n');
  const mkState = (text, live, pos) => ({
    doc: {length: text.length, toString: () => text},
    selection: {ranges: [{from: pos, to: pos}]},
    field: f => f === h.state.cm.editorLivePreviewField ? live : f === h.state.cm.editorInfoField ? {file: {path: 'Notes/Walk.md'}} : undefined,
  });

  assert.equal(stateField.config.create(mkState(docText, false, 0)).items.length, 0);
  const decos = stateField.config.create(mkState(docText, true, 0));
  assert.equal(decos.items.length, 4);
  assert.deepEqual(decos.items.map(d => d.value.spec.block), [false, false, false, true]);
  assert.equal(decos.items[3].value.spec.widget.toDOM().tag, 'div');
  const dom1 = decos.items[0].value.spec.widget.toDOM();
  await turn();
  h.state.workers[0].reply({png: bytes(), animated: false, frames: 1, width: 300, height: 200});
  await turn();
  assert.equal(dom1.querySelector('img').getAttribute('width'), '300');
  const edited = stateField.config.update(decos, {state: mkState(docText, true, 10), docChanged: false, selectionSet: true});
  assert.equal(edited.items.length, 3);
});

test('Closed-note vault with Remove originals on rewrites every wiki and Markdown link and embed without dangling, and keeps originals if any link cannot update', async t => {
  const h = host(); t.after(h.unload);
  const srcA = h.state.putVaultFile('pics/diagram.png', new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]));
  const srcB = h.state.putVaultFile('pics/Screenshot (1).png', new Uint8Array([137, 80, 78, 71, 5, 6, 7, 8]));
  const srcGuarded = h.state.putVaultFile('pics/guarded.png', new Uint8Array([137, 80, 78, 71, 9, 10]));

  h.state.putVaultFile('Notes/open-active.md', 'Open note: ![[diagram.png|300]] and ![caption|320x180](pics/diagram.png)');
  h.state.openLeaves = [{view: {file: {path: 'Notes/open-active.md'}}}];
  h.state.putVaultFile('Notes/closed-cached.md', 'Cached closed: ![[pics/diagram.png|200]]');
  h.state.resolvedLinks = {'Notes/closed-cached.md': {'pics/diagram.png': 1}};

  h.state.putVaultFile('closed-root-wiki.md', 'Root wiki: ![[diagram.png]] and ![[diagram.png|400x250]] and [[pics/diagram.png#section|Diagram alias]]');
  h.state.putVaultFile('Notes/closed-md-sizes.md', `MD embeds: ![](pics/diagram.png) and ![360](pics/diagram.png "Hover") and ![alt|280x140](pics/diagram.png 'Single') and [raw](pics/diagram.png)`);
  h.state.putVaultFile('Notes/Deep/closed-relative.md', 'Relative: ![250](../../pics/diagram.png) and [dl](../../pics/Screenshot%20(1).png)');
  h.state.putVaultFile('pics/closed-sibling.md', 'Sibling: ![](./diagram.png) and ![180](./Screenshot%20(1).png)');
  h.state.putVaultFile('Archive/closed-parens.md', 'Parens: ![[Screenshot (1).png|500]] and ![alt](<pics/Screenshot (1).png>) and ![alt](pics/Screenshot%20%281%29.png)');
  h.state.putVaultFile('Archive/closed-frontmatter-and-code.md', [
    '---',
    'cover: "[[pics/diagram.png]]"',
    '---',
    'Keep code: `![[diagram.png|300]]`',
    '```md',
    '![](pics/diagram.png)',
    '```',
    'Real embed: ![[diagram.png|150]]',
  ].join('\n'));
  h.state.putVaultFile('Archive/closed-untouched.md', 'Unrelated note with ![[other.png]] only.');
  h.state.getFirstLinkpathDest = () => null;
  h.state.loadData = async () => ({convertOnImport: false, look: 'auto', removeOriginals: true, lastRun: []});
  await h.plugin.onload();

  h.plugin.startRun('jxl', [
    {src: {path: srcA.path, size: srcA.stat.size, mtime: srcA.stat.mtime}, dest: 'pics/diagram.jxl'},
    {src: {path: srcB.path, size: srcB.stat.size, mtime: srcB.stat.mtime}, dest: 'pics/Screenshot (1).jxl'},
  ]);
  const waitW = async () => { for (let i = 0; i < 100 && (!h.state.workers[0] || !h.state.workers[0].messages.length); i++) await new Promise(r => setTimeout(r, 5)); };
  for (let i = 0; i < 2; i++) {
    await waitW(); h.state.workers[0].reply({bytes: new Uint8Array([0xff, 0x0a, 10 + i]), kept: 'pixels'});
    await waitW(); h.state.workers[0].reply({ok: true});
  }
  for (let i = 0; i < 100 && h.plugin.running; i++) await new Promise(r => setTimeout(r, 5));

  assert.deepEqual(h.state.trashed, ['pics/diagram.png', 'pics/Screenshot (1).png']);
  assert.equal(h.state.vaultText.get('Notes/open-active.md'), 'Open note: ![[diagram.jxl|300]] and ![caption|320x180](pics/diagram.jxl)');
  assert.equal(h.state.vaultText.get('Notes/closed-cached.md'), 'Cached closed: ![[pics/diagram.jxl|200]]');
  assert.equal(h.state.vaultText.get('closed-root-wiki.md'), 'Root wiki: ![[diagram.jxl]] and ![[diagram.jxl|400x250]] and [[pics/diagram.jxl#section|Diagram alias]]');
  assert.equal(h.state.vaultText.get('Notes/closed-md-sizes.md'), `MD embeds: ![](pics/diagram.jxl) and ![360](pics/diagram.jxl "Hover") and ![alt|280x140](pics/diagram.jxl 'Single') and [raw](pics/diagram.jxl)`);
  assert.equal(h.state.vaultText.get('Notes/Deep/closed-relative.md'), 'Relative: ![250](../../pics/diagram.jxl) and [dl](../../pics/Screenshot%20%281%29.jxl)');
  assert.equal(h.state.vaultText.get('pics/closed-sibling.md'), 'Sibling: ![](./diagram.jxl) and ![180](./Screenshot%20%281%29.jxl)');
  assert.equal(h.state.vaultText.get('Archive/closed-parens.md'), 'Parens: ![[Screenshot (1).jxl|500]] and ![alt](<pics/Screenshot (1).jxl>) and ![alt](pics/Screenshot%20%281%29.jxl)');
  assert.ok(h.state.vaultText.get('Archive/closed-frontmatter-and-code.md').includes('cover: "[[pics/diagram.jxl]]"'));
  assert.ok(h.state.vaultText.get('Archive/closed-frontmatter-and-code.md').includes('Keep code: `![[diagram.png|300]]`'));

  h.state.putVaultFile('Boards/map.canvas', JSON.stringify({nodes: [{id: '1', type: 'file', file: 'pics/guarded.png'}]}));
  h.state.putVaultFile('Notes/guarded-note.md', 'See ![[guarded.png|200]]');
  h.plugin.startRun('jxl', [{src: {path: srcGuarded.path, size: srcGuarded.stat.size, mtime: srcGuarded.stat.mtime}, dest: 'pics/guarded.jxl'}]);
  await waitW(); h.state.workers[0].reply({bytes: new Uint8Array([0xff, 0x0a, 99]), kept: 'pixels'});
  await waitW(); h.state.workers[0].reply({ok: true});
  for (let i = 0; i < 100 && h.plugin.running; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.state.vaultText.get('Notes/guarded-note.md'), 'See ![[guarded.jxl|200]]');
  assert.ok(h.state.vaultFiles.has('pics/guarded.png'));
  assert.ok(!h.state.trashed.includes('pics/guarded.png'));
});

test('convert-video and editor-menu resolve videos and pictures at the note cursor, and onunload cleans up injected trim host style', async t => {
  const h = host(); t.after(h.unload);
  h.state.putVaultFile('Clips/demo.mp4', new Uint8Array([0, 0, 0, 24]));
  h.state.putVaultFile('Pics/shot.png', new Uint8Array([137, 80, 78, 71]));
  const note = h.state.putVaultFile('Notes/Log.md', 'Clip: ![[Clips/demo.mp4]]\nPic: ![](Pics/shot.png)');
  h.state.getFirstLinkpathDest = () => null;
  await h.plugin.onload();

  let cursorLine = 0;
  const fakeEditor = {
    getCursor: () => ({line: cursorLine, ch: 10}),
    getLine: l => (l === 0 ? 'Clip: ![[Clips/demo.mp4]]' : 'Pic: ![](Pics/shot.png)'),
    getValue: () => 'Clip: ![[Clips/demo.mp4]]\nPic: ![](Pics/shot.png)',
  };
  const mdView = Object.assign(new h.state.obsidian.MarkdownView(), {file: note, editor: fakeEditor});
  h.state.activeView = mdView;

  const videoCmd = h.state.commands.find(c => c.id === 'convert-video');
  assert.equal(videoCmd.checkCallback(true), true, 'convert-video command enabled when cursor sits on video link in note');

  cursorLine = 1;
  const picCmd = h.state.commands.find(c => c.id === 'convert-picture');
  assert.equal(picCmd.checkCallback(true), true, 'convert-picture command enabled when cursor sits on picture link in note');

  cursorLine = 0;
  const items = [];
  const fakeMenu = {
    addItem(fn) {
      const it = {title: '', setTitle(s) { this.title = s; return this; }, setIcon() { return this; }, onClick(cb) { this.cb = cb; return this; }};
      fn(it); items.push(it);
    },
  };
  assert.equal(typeof h.state.workspaceEvents['editor-menu'], 'function', 'registers editor-menu');
  h.state.workspaceEvents['editor-menu'](fakeMenu, fakeEditor, {file: note});
  assert.ok(items.some(i => i.title === 'Convert to JPEG XL'), 'editor-menu offers Convert to JPEG XL on video link');

  const styleEl = new h.Element('style');
  styleEl.id = 'rapier-video-trim-style';
  styleEl.setAttribute('id', 'rapier-video-trim-style');
  h.head.append(styleEl);
  assert.equal(h.head.children.length, 1);
  h.unload();
  assert.equal(h.head.children.length, 0, 'onunload removes #rapier-video-trim-style');
});

test('file-menu on a folder and files-menu on a selection convert only the chosen pictures', async t => {
  const h = host(); t.after(h.unload);
  const a = h.state.putVaultFile('Pictures/shot.png', new Uint8Array([137, 80, 78, 71]));
  const b = h.state.putVaultFile('Pictures/Sub/cam.jpg', new Uint8Array([255, 216, 255, 217]));
  h.state.putVaultFile('Other/keep.png', new Uint8Array([137, 80, 78, 71]));
  await h.plugin.onload();

  const makeMenu = () => {
    const items = [];
    return {
      items,
      addItem(fn) {
        const it = {title: '', setTitle(x) { this.title = x; return this; }, setIcon() { return this; }, onClick(cb) { this.cb = cb; return this; }};
        fn(it); items.push(it);
      },
    };
  };

  const folderMenu = makeMenu();
  h.state.workspaceEvents['file-menu'](folderMenu, new h.state.obsidian.TFolder('Pictures'));
  const folderItem = folderMenu.items.find(i => i.title === 'Convert pictures in folder');
  assert.ok(folderItem, 'file-menu on a TFolder offers Convert pictures in folder');
  folderItem.cb();
  assert.equal(h.state.modals.length, 1);
  assert.deepEqual(h.state.modals[0].files.map(f => f.path), ['Pictures/shot.png', 'Pictures/Sub/cam.jpg']);
  h.state.modals[0].close();

  const emptyMenu = makeMenu();
  h.state.workspaceEvents['file-menu'](emptyMenu, new h.state.obsidian.TFolder('EmptyFolder'));
  assert.equal(emptyMenu.items.length, 0);

  const multiMenu = makeMenu();
  assert.equal(typeof h.state.workspaceEvents['files-menu'], 'function', 'registers files-menu for multi-selection');
  h.state.workspaceEvents['files-menu'](multiMenu, [a, b]);
  const multiItem = multiMenu.items.find(i => i.title === 'Convert 2 pictures to JPEG XL');
  assert.ok(multiItem, 'files-menu offers Convert 2 pictures to JPEG XL');
});
