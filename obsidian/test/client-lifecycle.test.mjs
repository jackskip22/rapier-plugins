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
import {EFFORT, SLOW_WORDS, STILL_EFFORT} from '../jxl/choices.mjs';
import {crc32} from 'node:zlib';

const pngChunk = (name, body) => { const c = Buffer.alloc(12 + body.length); c.writeUInt32BE(body.length); c.write(name, 4, 'latin1'); Buffer.from(body).copy(c, 8); c.writeUInt32BE(crc32(c.subarray(4, -4)), c.length - 4); return c; };
const wholePng = (...n) => new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('tEXt', n), pngChunk('IEND', [])]));

const WHOLE_CLIP = new Uint8Array([0, 0, 0, 12, 109, 111, 111, 118, 1, 1, 1, 1, 0, 0, 0, 12, 109, 100, 97, 116, 1, 2, 3, 4]);
const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let bundle;
const workerAt = async (h, i = 0) => { for (let k = 0; k < 2000 && !h.state.workers.at(i)?.messages.length; k++) await new Promise(r => setTimeout(r, 1)); return h.state.workers.at(i); };
before(async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'jxl-obsidian-lifecycle-'));
  const scratch = join(rootDir, 'repo/jxl-obsidian');
  try {
    await mkdir(scratch, {recursive: true});
    await symlink(resolve(here, 'family'), join(scratch, 'family'), 'dir');
    for (const dir of ['jxl', 'images']) await symlink(resolve(here, dir), join(scratch, dir), 'dir');
    await cp(join(here, 'src'), join(scratch, 'src'), {recursive: true});
    for (const file of ['build.mjs', 'build-config.mjs']) await cp(join(here, file), join(scratch, file));
    await mkdir(join(scratch, 'node_modules'));
    await symlink(resolve(process.env.JXL_PACKAGE || join(here, 'node_modules/jpegxl')), join(scratch, 'node_modules/jpegxl'), 'dir');
    await symlink(join(here, 'node_modules/libheif-js'), join(scratch, 'node_modules/libheif-js'), 'dir');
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

function host(imageDecoder, customDate) {
  const state = {imageDecoder, Date: customDate, created: [], revoked: [], scripts: [], workers: [], constructorError: null, postError: null,
    dom: 0, notices: [], views: new Map(), layout: [], frames: new Map(), canceledFrames: [], observers: [],
    registered: [], modals: [], reads: 0, resourcePaths: 0, writes: 0, editorWrites: 0, nextFrame: 1, pathCalls: 0,
    attachmentPath: async name => name,
    loadData: async () => null, readBinary: async () => new Uint8Array([1, 2, 3]).buffer,
    probe: async () => { throw new Error('no native decoder'); }};
  class Element {
    constructor(tag = 'div', opts = {}) {
      this.tag = tag; this.dataset = {}; this.children = []; this.attrs = new Map();
      this.classes = new Set(opts?.cls ? String(opts.cls).split(/\s+/).filter(Boolean) : []);
      this.text = typeof opts === 'string' ? opts : opts?.text ?? '';
      for (const [k, v] of Object.entries(opts?.attr ?? {})) this.attrs.set(k, String(v));
      this.listeners = new Map();
      this.styles = new Map();
      this.style = {setProperty: (k, v) => { this.styles.set(k, String(v)); }, getPropertyValue: k => this.styles.get(k) ?? ''};
      this.classList = {
        add: (...cs) => { for (const c of cs) this.classes.add(c); },
        remove: (...cs) => { for (const c of cs) this.classes.delete(c); },
        contains: c => this.classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !this.classes.has(c) : Boolean(force);
          if (on) this.classes.add(c); else this.classes.delete(c);
          return on;
        },
      };
    }
    empty() { state.dom++; this.children = []; this.text = ''; }
    append(...nodes) { for (const n of nodes) { if (typeof n === 'object' && n) n.parent = this; this.children.push(n); } }
    appendChild(n) { this.append(n); return n; }
    before(...nodes) {
      if (!this.parent) return;
      const i = this.parent.children.indexOf(this);
      if (i < 0) return;
      for (const n of nodes) if (typeof n === 'object' && n) n.parent = this.parent;
      this.parent.children.splice(i, 0, ...nodes);
    }
    after(...nodes) {
      if (!this.parent) return;
      const i = this.parent.children.indexOf(this);
      if (i < 0) return;
      for (const n of nodes) if (typeof n === 'object' && n) n.parent = this.parent;
      this.parent.children.splice(i + 1, 0, ...nodes);
    }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
    addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)).push(fn); }
    removeEventListener(type, fn) { const list = this.listeners.get(type); if (list) this.listeners.set(type, list.filter(f => f !== fn)); }
    dispatch(type) { for (const fn of this.listeners.get(type) ?? []) fn({target: this}); }
    addClass(c) { state.dom++; for (const p of String(c).split(/\s+/).filter(Boolean)) this.classes.add(p); }
    addClasses(cs) { state.dom++; for (const c of cs) this.addClass(c); }
    createEl(tag, opts) { state.dom++; const child = tag === 'img' ? new Image() : new Element(tag, opts); child.ownerDocument = this.ownerDocument; this.append(child); return child; }
    createSpan(opts) { return this.createEl('span', opts); }
    createDiv(opts) { return this.createEl('div', opts); }
    setAttribute(name, value) { state.dom++; this.attrs.set(name, value); }
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    removeAttribute(name) { state.dom++; this.attrs.delete(name); }
    querySelector(selector) { return selector === 'img' ? this.children.find(child => child.tag === 'img') ?? null : null; }
    querySelectorAll(selector) { return selector === '.internal-embed[src]' ? this.embeds ?? [] : []; }
    contains(child) { return this.children.includes(child); }
    set textContent(value) { state.dom++; this.text = value; }
    get textContent() { return this.text + this.children.map(c => c.textContent ?? '').join(''); }
    set src(value) { state.dom++; this.source = value; }
    get src() { return this.source ?? ''; }
  }
  class Image extends Element {
    constructor() {
      super('img');
      this.shown = [];
      this.nodeName = 'IMG';
      this.isConnected = true;
      this.styleProps = new Map();
      this.classes = new Set();
      this.style = {
        setProperty: (k, v) => { this.styleProps.set(k, v); },
        removeProperty: k => { this.styleProps.delete(k); },
      };
      this.classList = {
        add: (...cs) => { for (const c of cs) this.classes.add(c); },
        remove: (...cs) => { for (const c of cs) this.classes.delete(c); },
        contains: c => this.classes.has(c),
      };
    }
    set src(value) { this.shown.push(value); this._src = value; this.attrs.set('src', value); }
    get src() { return this._src ?? ''; }
    async decode() { if (this.src.startsWith('data:image/heic') && !state.drawsHeic) throw new Error('no HEIC here'); }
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
  state.deletedFiles = 'system'; state.bins = {system: true, local: true}; state.wentTo = {system: [], local: [], gone: []};
  const leave = (file, to) => {
    if (to !== 'gone' && !state.bins[to]) return false;
    state.wentTo[to].push(file.path); if (to !== 'gone') state.trashed.push(file.path);
    state.vaultFiles.delete(file.path); state.vaultText.delete(file.path);
    return true;
  };
  const vaultTrash = async (file, system) => { if (!(system && leave(file, 'system')) && !leave(file, 'local')) throw new Error('EACCES: .trash'); };
  state.openLeaves = [];
  state.resolvedLinks = {};
  state.editorExtensions = [];
  state.requiredModules = [];
  state.failNoteProcess = new Set();
  state.saveData = async d => { state.savedData = d; };
  const normalizePath = p => String(p ?? '').replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '');
  const putVaultFile = (rawPath, content, mtime = 1, ctime = 1) => {
    const path = normalizePath(rawPath);
    const name = path.split('/').pop();
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 ? name.slice(dot + 1) : '';
    const basename = dot > 0 ? name.slice(0, dot) : name;
    const raw = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
    const f = Object.assign(new state.obsidian.TFile(), {path, name, extension, basename, stat: {size: raw.byteLength, mtime, ctime}, _bytes: raw});
    state.vaultFiles.set(path, f);
    if (typeof content === 'string' || extension === 'md' || extension === 'canvas' || extension === 'base') {
      state.vaultText.set(path, typeof content === 'string' ? content : new TextDecoder().decode(raw));
    }
    return f;
  };
  state.putVaultFile = putVaultFile;
  state.addVaultFile = (rawPath, content, mtime = 1, ctime = 1) => {
    const f = putVaultFile(rawPath, content, mtime, ctime);
    for (const fn of state.vaultEvents?.create ?? []) fn(f);
    return f;
  };
  state.triggerLayoutReady = () => { while (state.layout.length) state.layout.shift()(); };

  const app = {
    workspace: {
      get containerEl() { return {doc: body.ownerDocument}; }, iterateAllLeaves(fn) { state.openLeaves.forEach(leaf => fn({getContainer: () => ({doc: body.ownerDocument}), ...leaf})); },
      onLayoutReady(callback) { state.layout.push(callback); }, on(name, cb) { (state.workspaceEvents ||= {})[name] = cb; return name; },
      getLeavesOfType: type => (type === 'markdown' ? state.openLeaves : []),
      getActiveFile: () => state.activeFile ?? null, getActiveViewOfType: type => (state.activeView && (!type || state.activeView instanceof type) ? state.activeView : null),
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
        file.stat = {...file.stat, size: raw.byteLength, mtime: file.stat.mtime + 1};
        return next;
      },
      adapter: {getResourcePath: p => 'vault:/' + p, exists: async p => state.vaultFiles.has(p) || !!state.begun?.has(p), readBinary: async p => state.begun.get(p).slice().buffer, remove: async p => { state.begun.delete(p); }},
      trash: vaultTrash,
      getResourcePath(file) { state.resourcePaths++; return 'vault:' + file.path; },
      on(name, cb) { ((state.vaultEvents ||= {})[name] ||= []).push(cb); return name; },
      async createBinary(path, buf, opts) {
        state.writes++;
        const clean = normalizePath(path);
        if (state.vaultFiles.has(clean)) throw new Error('File already exists: ' + clean);
        if (state.room !== undefined) { (state.begun ??= new Map()).set(clean, new Uint8Array(buf).slice(0, state.room)); throw new Error('ENOSPC: no space left on device, write'); }
        if (buf instanceof ArrayBuffer || ArrayBuffer.isView(buf)) {
          const created = putVaultFile(
            clean,
            buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            opts?.mtime ?? 1,
            opts?.ctime ?? 1,
          );
          for (const fn of state.vaultEvents?.create ?? []) fn(created);
          return created;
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
      getTrashOption: () => state.deletedFiles,
      async trashFile(file) {
        if (state.deletedFiles === 'system') return leave(file, 'system');
        if (state.deletedFiles === 'local') await vaultTrash(file, false); else leave(file, 'gone');
        return true;
      },
    },
  };
  class Plugin {
    constructor() { this.app = app; this.manifest = {version: '1.3.1'}; }
    loadData() { return state.wrote ? Promise.resolve(state.savedData) : state.loadData(); }
    saveData(d) { state.wrote = true; return state.saveData(d); }
    addSettingTab(tab) { state.registered.push('settings'); (state.settingTabs ||= []).push(tab); }
    registerView(type, factory) { state.views.set(type, factory); }
    registerExtensions(exts) { if (state.takenExtensions?.some(e => exts.includes(e))) throw new Error('Attempting to register an existing file extension'); state.registered.push('extensions'); (state.extensions ||= []).push(...exts); }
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
    Modal: class { constructor() { this.titleText = ''; this.contentEl = new Element(); this.buttons = []; state.modals.push(this); } setTitle(t) { this.titleText = t; return this; } open() { this.onOpen(); } close() { this.onClose(); } },
    ButtonComponent: class {
      constructor(container) { this.buttonEl = container.createEl('button'); this.cta = false; }
      setButtonText(t) { this.text = t; this.buttonEl.text = t; return this; }
      setCta() { this.cta = true; this.buttonEl.cta = true; this.buttonEl.addClass('mod-cta'); return this; }
      setDisabled(d) { this.disabled = this.buttonEl.disabled = !!d; return this; }
      onClick(fn) { this.onClickFn = this.buttonEl.onClickFn = this.buttonEl.onclick = fn; return this; }
    },
    PluginSettingTab: class { constructor(a, p) { this.app = a; this.plugin = p; this.containerEl = new Element(); } refreshDomState() { this.refreshed = (this.refreshed ?? 0) + 1; } }, Platform: {isMobile: false},
    Setting: class { addButton(callback) { const button = {setButtonText() { return this; }, onClick() { return this; }, setCta() { return this; }, setDisabled() { return this; }}; callback(button); return this; } },
    setIcon(el, name) { el.icon = name; },
    Notice: class { constructor(text) { if (state.noticeError) throw state.noticeError; this.text = text; state.notices.push(this); } hide() { this.hidden = true; } },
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
  const activeDocument = {
    body, head,
    getElementById(id) { return [...this.head.children, ...this.body.children].find(c => c.id === id || c.attrs?.get('id') === id) ?? null; },
    addEventListener() {}, removeEventListener() {},
    createDocumentFragment: () => { const el = new Element('fragment'); el.ownerDocument = activeDocument; return el; },
    createElement: tag => { const el = tag === 'img' ? new Image() : new Element(tag); el.ownerDocument = activeDocument; return el; },
    createElementNS: (_ns, tag) => { const el = new Element(tag); el.ownerDocument = activeDocument; return el; },
  };
  body.ownerDocument = activeDocument;
  head.ownerDocument = activeDocument;
  const ctx = {
    module, exports: module.exports,
    require: name => {
      state.requiredModules.push(name);
      if (name === 'obsidian') return obsidian;
      if (name === '@codemirror/state') return cmState;
      if (name === '@codemirror/view') return cmView;
      throw new Error('Unexpected require: ' + name);
    },
    Date: state.Date ?? Date, Worker, Blob, File, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Error, DOMException, AbortController, atob, btoa, crypto: globalThis.crypto,
    ImageDecoder: state.imageDecoder, HTMLImageElement: Image, activeDocument, document: activeDocument, createFragment: () => activeDocument.createDocumentFragment(), Response, DecompressionStream, createImageBitmap: (...args) => state.probe(...args),
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; (state.sights ||= []).push(this); }
      observe(el) { this.el = el; el.sight = on => { if (!this.over) this.callback([{target: el, isIntersecting: on}]); }; } disconnect() { this.over = true; }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; state.observers.push(this); }
      observe(_target, options) { this.observing = true; this.options = options; } disconnect() { this.observing = false; }
    },
    sleep: ms => new Promise(done => globalThis.setTimeout(done, ms / 50)),
    window: {
      setTimeout: (f, ms) => globalThis.setTimeout(f, ms), clearTimeout: id => globalThis.clearTimeout(id),
      requestAnimationFrame(callback) { const id = state.nextFrame++; state.frames.set(id, callback); return id; },
      cancelAnimationFrame(id) { state.canceledFrames.push(id); state.frames.delete(id); },
      open(url) { (state.opened ||= []).push(url); return {}; },
    },
    URL: {
      createObjectURL(blob) { const url = `blob:worker-${state.created.length}`; state.created.push(url); state.scripts.push(blob); return url; },
      revokeObjectURL(url) { state.revoked.push(url); },
    },
  };
  runInNewContext(bundle, ctx, {filename: 'main.js'});
  const plugin = new module.exports.default();
  return {state, plugin, body, head, Element, activeDocument, ctx, engine: plugin.engine, unload: () => plugin.onunload()};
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
  (await workerAt(h)).reply('retried');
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
  (await workerAt(h)).reply('retried');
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
  await workerAt(h, 1);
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
  (await workerAt(h, -1)).reply('retried');
  assert.equal(await retry, 'retried');
  h.unload();
  clean(h);
});

test('a failed worker settles all jobs and its late error cannot stop its replacement', {timeout: 2000}, async t => {
  const h = host(), controller = new AbortController();
  t.after(h.unload);
  const first = settled(h.engine.analyze(bytes(), 'png', controller.signal));
  const peer = settled(h.engine.toPng(bytes()));
  const oldError = (await workerAt(h)).onerror;
  oldError({message: 'worker failed'});
  assert.equal((await first).error?.message, 'worker failed');
  assert.equal((await peer).error?.message, 'worker failed');
  assert.equal(listeners(controller), 0);
  const retry = settled(h.engine.toPng(bytes()));
  oldError({message: 'late worker error'});
  (await workerAt(h, 1)).reply('retried');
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
  (await workerAt(h)).reply({png: bytes()});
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
  probe.resolve({close() {}}); (await workerAt(h)).reply(false); await loading;
  assert.equal(h.state.dom, dom); assert.equal(contentEl.children.length, 0);
});

test('an embed fallback failure after unload cannot replace its DOM', async t => {
  const h = host(), read = deferred(); t.after(h.unload); h.state.file = file(); h.state.readBinary = () => read.promise;
  const embed = new h.Element(); embed.attrs.set('src', 'picture.jxl'); h.body.embeds = [embed];
  h.plugin.hydrate(h.body, 'note.md'); await turn(); h.unload(); const dom = h.state.dom;
  read.reject(new Error('vault read failed')); await turn(); await turn();
  assert.equal(h.state.dom, dom); assert.equal(h.state.workers.length, 0); assert.equal(h.state.created.length, 0);
});

const heics = (h, names) => names.map((name, i) => {
  h.state.putVaultFile(name, new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, i]));
  const embed = new h.Element(); embed.attrs.set('src', name); embed.closest = sel => (sel === '.print' && h.state.printing ? embed : null);
  return embed;
});
const drawn = {png: new Uint8Array([1]), width: 1, height: 1, frames: 1, animated: false};
const asked = h => h.state.workers.flatMap(w => w.messages).filter(m => m.op === 'display').length;

test('HEICs in a note are read one at a time, from the top, and only those on the screen', async t => {
  const h = host(); t.after(h.unload); await h.plugin.onload();
  const names = ['a.heic', 'b.HEIC', 'c.heif', 'far.heic'], embeds = heics(h, names); h.body.embeds = embeds;
  h.plugin.hydrate(h.body, 'n.md');
  const imgs = embeds.map(e => e.querySelector('img'));
  imgs.forEach((img, i) => { img.parentNode = embeds[i]; img.getBoundingClientRect = () => ({top: [300, 100, 200, 9000][i]}); });
  assert.ok(imgs.every(Boolean), 'all are ours');
  await new Promise(r => setTimeout(r, 20)); assert.equal(h.state.reads, 0, 'nothing is read before it is seen');
  imgs.slice(0, 3).forEach(img => img.sight(true)); imgs[3].sight(false);
  for (const i of [1, 2]) {
    const w = await workerAt(h, -1); assert.equal(asked(h), 1); assert.equal(w.messages[0].args[0].at(-1), i);
    if (i === 2) imgs[0].sight(false);
    w.reply(drawn); for (let k = 0; k < 200 && !imgs[i].src; k++) await new Promise(r => setTimeout(r, 1));
    assert.match(imgs[i].src, /^blob:/);
  }
  await new Promise(r => setTimeout(r, 20));
  assert.equal(asked(h), 0, 'one that left the screen is not read'); assert.equal(h.state.reads, 2);
});

test('a system that draws HEIC does it, with no worker of ours', async t => {
  const h = host(); t.after(h.unload); await h.plugin.onload(); h.state.drawsHeic = true;
  const [embed] = h.body.embeds = heics(h, ['a.heic']); h.plugin.hydrate(h.body, 'n.md');
  const img = embed.querySelector('img'); img.parentNode = embed; img.getBoundingClientRect = () => ({top: 0}); img.sight(true);
  for (let k = 0; k < 200 && !img.src; k++) await new Promise(r => setTimeout(r, 1));
  assert.equal(img.src, 'vault:a.heic'); assert.deepEqual([h.state.workers.length, h.state.reads], [0, 0]);
});

test('a printed page waits for its HEICs', async t => {
  const h = host(); t.after(h.unload); await h.plugin.onload(); h.state.printing = true;
  const [embed] = h.body.embeds = heics(h, ['a.heic']); let there = false;
  const page = h.plugin.hydrate(h.body, 'n.md').then(() => { there = true; }); embed.querySelector('img').parentNode = embed;
  const w = await workerAt(h, -1); assert.equal(there, false); w.reply(drawn); await page;
  assert.match(embed.querySelector('img').src, /^blob:/);
});

test('HEIC files open in a tab, and another plug-in that opens them already goes on doing so', async t => {
  for (const [taken, ours] of [[[], ['jxl', 'heic', 'heif', 'hif']], [['heic'], ['jxl', 'heif', 'hif']]]) {
    const h = host(); t.after(h.unload); h.state.takenExtensions = taken; await h.plugin.onload();
    assert.deepEqual(h.state.extensions, ours); assert.ok(h.state.commands.length > 3, 'the rest is there');
  }
});

test('switched on in the settings window, it looks after the main window', async t => {
  const h = host(); t.after(h.unload); const main = h.activeDocument, seen = [];
  h.plugin.watchPictures = doc => { seen.push(doc); };
  h.ctx.activeDocument = {body: new h.Element()}; await h.plugin.onload(); h.state.triggerLayoutReady();
  assert.ok(seen.includes(main) && !seen.includes(h.ctx.activeDocument));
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
  (await workerAt(h)).reply({bytes: null, reason: 'No smaller.'}); await turn(); assert.equal(h.state.pathCalls, 1);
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
  const reading = h.plugin.decodedUrl(picture); await turn(); (await workerAt(h)).reply({png});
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
  await turn(); (await workerAt(h)).reply(false); await loading;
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
  const worker = await workerAt(h), call = worker.messages[0];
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
  const worker = await workerAt(h), call = worker.messages[0];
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
  await turn(); (await workerAt(h)).reply(true);
  await turn(); (await workerAt(h)).reply({png: bytes(), animated: true});
  await loading;
  assert.match(contentEl.children[0].src, /^blob:/);
});

for (const stage of ['convert', 'verify']) test(`a completed import reply cannot acquire an attachment path after unload (${stage})`, async () => {
  const h = host(), input = {name: 'picture.png', type: 'image/png', arrayBuffer: async () => bytes().buffer};
  const editor = {replaceRange() { h.state.editorWrites++; }};
  const importing = h.plugin.importAll([input], editor, {line: 0, ch: 0}, 'note.md'); await turn();
  if (stage === 'verify') {
    (await workerAt(h)).reply({bytes: bytes(), kept: 'pixels'}); await turn();
    (await workerAt(h)).reply({ok: true});
  } else (await workerAt(h)).reply({bytes: null, reason: 'No smaller.'});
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
  (await workerAt(h)).reply({png: bytes(), animated: false, frames: 1, width: 300, height: 200});
  await turn();
  assert.equal(dom1.querySelector('img').getAttribute('width'), '300');
  const edited = stateField.config.update(decos, {state: mkState(docText, true, 10), docChanged: false, selectionSet: true});
  assert.equal(edited.items.length, 3);
});

test('Closed-note vault with Remove originals on rewrites every wiki and Markdown link and embed without dangling, and keeps originals if any link cannot update', async t => {
  const h = host(); t.after(h.unload);
  const srcA = h.state.putVaultFile('pics/diagram.png', wholePng(1, 2, 3, 4));
  const srcB = h.state.putVaultFile('pics/Screenshot (1).png', wholePng(5, 6, 7, 8));
  const srcGuarded = h.state.putVaultFile('pics/guarded.png', wholePng(9, 10));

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
    await waitW(); (await workerAt(h)).reply({bytes: new Uint8Array([0xff, 0x0a, 10 + i]), kept: 'pixels'});
    await waitW(); (await workerAt(h)).reply({ok: true});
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
  await waitW(); (await workerAt(h)).reply({bytes: new Uint8Array([0xff, 0x0a, 99]), kept: 'pixels'});
  await waitW(); (await workerAt(h)).reply({ok: true});
  for (let i = 0; i < 100 && h.plugin.running; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.state.vaultText.get('Notes/guarded-note.md'), 'See ![[guarded.jxl|200]]');
  assert.ok(h.state.vaultFiles.has('pics/guarded.png'));
  assert.ok(!h.state.trashed.includes('pics/guarded.png'));
});

for (const [setting, bins, where] of [
  ['system', {system: true, local: true}, 'system'], ['local', {system: true, local: true}, 'local'], [undefined, {system: true, local: true}, 'system'], ['none', {system: true, local: true}, 'system'],
  ['none', {system: false, local: true}, 'local'], ['system', {system: false, local: true}, 'local'], ['system', {system: false, local: false}, null],
]) test(`Remove originals with Deleted files on "${setting}" and ${JSON.stringify(bins)}: ${where ? `the original is in the ${where} trash` : 'the original stays, and is counted as kept'}`, async t => {
  const h = host(); t.after(h.unload);
  Object.assign(h.state, {deletedFiles: setting, bins});
  const src = h.state.putVaultFile('pics/a.png', wholePng(1, 2, 3));
  h.state.putVaultFile('n.md', '![[a.png]]');
  h.state.loadData = async () => ({convertOnImport: false, look: 'auto', removeOriginals: true, lastRun: []});
  await h.plugin.onload();
  h.plugin.startRun('jxl', [{src: {path: src.path, size: src.stat.size, mtime: src.stat.mtime}, dest: 'pics/a.jxl'}]);
  await nextMsg(h); h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1]), kept: 'pixels'});
  await nextMsg(h); h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();
  assert.deepEqual(h.state.wentTo, {system: [], local: [], gone: [], ...(where ? {[where]: ['pics/a.png']} : {})});
  assert.equal(h.state.vaultFiles.has('pics/a.png'), !where);
  assert.equal(h.state.savedData.lastRun[0].removed, !!where);
  assert.equal(h.state.vaultText.get('n.md'), '![[a.jxl]]');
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

test('convert-note resolves the active MarkdownView note when getActiveFile returns null', async t => {
  const h = host(); t.after(h.unload);
  const pic = h.state.putVaultFile('Pictures/shot.png', new Uint8Array([137, 80, 78, 71]));
  const note = h.state.putVaultFile('Note.md', '![[Pictures/shot.png]]');
  h.state.resolvedLinks = {'Note.md': {'Pictures/shot.png': 1}};
  await h.plugin.onload();

  const cmd = h.state.commands.find(c => c.id === 'convert-note');
  assert.equal(cmd.checkCallback(true), false);

  h.state.activeView = Object.assign(new h.state.obsidian.MarkdownView(), {file: note});
  assert.equal(h.plugin.app.workspace.getActiveFile(), null);
  assert.equal(cmd.checkCallback(true), true);
  cmd.checkCallback(false);
  await turn();
  assert.equal(h.state.modals.length, 1);
  assert.deepEqual([...h.state.modals[0].files.map(f => f.path)], [pic.path]);
  h.state.modals[0].close();
});

test('JxlSettingTab declares native Obsidian setting groups with no text under controls and round-trips values', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  assert.equal(h.state.settingTabs.length, 1);
  const tab = h.state.settingTabs[0];
  const groups = tab.getSettingDefinitions();
  assert.equal(groups.length, 3);
  assert.deepEqual([...groups.map(g => g.heading ?? null)], [null, 'Videos', 'Feedback']);

  const firstItems = groups[0].items;
  assert.deepEqual([...firstItems.map(i => i.name)], [
    'Convert pasted and dropped files',
    'Convert new files in the vault',
    'Formats',
    'Name after the note',
    'Remove originals',
    'Edited photos',
    'Portrait photos',
    'Videos',
    'Quality',
    'Keep lossless',
    'JPEG',
    'RAW',
    'Screenshots',
    'Effort',
    'You can test effort level and quality settings on rapier.website/jxl',
    'Advanced',
  ]);
  const advanced = firstItems.at(-1);
  assert.equal(advanced.type, 'page');
  assert.deepEqual([...advanced.items.map(i => i.name)], ['Largest side', 'Treat pictures as']);
  const keep = firstItems.slice(9, 13), shown = () => [...keep.map(i => i.visible())];
  assert.deepEqual(shown(), [true, true, true, true]);
  await tab.setControlValue('quality', '100');
  assert.deepEqual(shown(), [false, false, false, false]);
  assert.equal(tab.refreshed, 1);
  await tab.setControlValue('quality', '90');
  assert.deepEqual(shown(), [true, true, true, true]);
  assert.deepEqual(JSON.parse(JSON.stringify(firstItems[8].control)), {
    type: 'dropdown',
    key: 'quality',
    options: {'85': 'High', '90': 'Very high', '100': 'Lossless'},
  });
  assert.deepEqual(JSON.parse(JSON.stringify(advanced.items[0].control)), {
    type: 'dropdown',
    key: 'largestSide',
    options: {'0': 'Original', '3840': '3840 px', '2560': '2560 px', '1920': '1920 px', '1280': '1280 px'},
  });
  assert.equal(tab.getControlValue('largestSide'), '0');
  await tab.setControlValue('largestSide', '2560');
  assert.equal(h.plugin.settings.largestSide, 2560);
  await tab.setControlValue('largestSide', '0');

  const classes = [];
  let toggleChange = null;
  let toggleVal = null;
  const fakeSetting = {
    settingEl: {addClass(c) { classes.push(c); }},
    setDesc() { return this; },
    setName(n) { this.renderedName = n; return this; },
    addToggle(cb) {
      const tg = {
        setValue(v) { toggleVal = v; return this; },
        onChange(fn) { toggleChange = fn; return this; },
      };
      cb(tg);
      return this;
    },
  };
  firstItems[10].render(fakeSetting);
  assert.equal(toggleVal, true, 'a JPEG is kept lossless at first');
  await toggleChange(false);
  assert.equal(h.plugin.settings.keepJpeg, false);
  classes.length = 0;
  firstItems[12].render(fakeSetting);
  assert.deepEqual(classes, ['jxl-sub-setting']);
  assert.equal(toggleVal, false);
  await toggleChange(true);
  assert.equal(h.plugin.settings.exactScreenshots, true);

  const kinds = firstItems.slice(5, 8), there = () => [...kinds.map(i => i.visible())];
  assert.deepEqual(there(), [false, false, false]);
  await tab.setControlValue('removeOriginals', true);
  assert.deepEqual(there(), [true, true, true]);
  for (const [i, key] of ['removeEdited', 'removePortrait', 'removeVideos'].entries()) {
    classes.length = 0;
    kinds[i].render(fakeSetting);
    assert.deepEqual(classes, ['jxl-sub-setting']);
    assert.equal(toggleVal, true, key);
    await toggleChange(false);
    assert.equal(h.state.savedData[key], false);
  }
  assert.deepEqual([...h.plugin.jxlJob().keeps].sort(), ['edited', 'portrait', 'videos']);
  await tab.setControlValue('removeOriginals', false);

  assert.equal(tab.getControlValue('quality'), '90');
  await tab.setControlValue('quality', '85');
  assert.equal(h.plugin.settings.quality, 85);
  assert.equal(tab.getControlValue('quality'), '85');
  h.plugin.settings.quality = 95;
  assert.equal(tab.getControlValue('quality'), '90');
  assert.equal(h.plugin.settings.quality, 95);

  await tab.setControlValue('feedbackKind', 'idea');
  await tab.setControlValue('feedbackText', 'Works well on phone');
  assert.equal(tab.getControlValue('feedbackKind'), 'idea');
  assert.equal(tab.getControlValue('feedbackText'), 'Works well on phone');
  assert.equal('feedbackText' in (h.state.savedData ?? {}), false);
});

test('what 1.5.6 saved: Remove videos off counts only where Remove originals was on', async t => {
  for (const [saved, goes] of [[{removeOriginals: false, removeVideos: false}, true], [{removeOriginals: true, removeVideos: false}, false], [{removeOriginals: true, removeVideos: true}, true], [null, true]]) {
    const h = host(); t.after(h.unload);
    h.state.loadData = async () => saved;
    await h.plugin.onload();
    assert.equal(h.plugin.settings.removeVideos, goes, JSON.stringify(saved));
    assert.equal(h.plugin.settings.removeOriginals, saved?.removeOriginals ?? false);
  }
});

test('a .jxl cover in a base block inside a note is found in reading view and in Live Preview (rapier-plugins#4)', () => {
  const h = host();
  const entry = {file: {path: 'Trip.md'}};
  const controller = coverEl => ({get view() { return {items: [{entry, coverEl}], config: {get: () => 'note.cover'}}; }});
  const leaves = [];
  h.plugin.app.workspace.iterateAllLeaves = callback => leaves.forEach(callback);
  const tab = {closest: () => null};
  leaves.splice(0, Infinity, {view: {controller: controller(tab)}});
  assert.equal(h.plugin.coverView(tab)?.item.entry, entry);
  const read = {closest: () => null};
  leaves.splice(0, Infinity, {view: {_children: [{_children: [{_children: [controller(read)]}]}]}});
  assert.equal(h.plugin.coverView(read)?.item.entry, entry);
  const live = {closest: selector => selector === '.cm-preview-code-block' ? {cmTile: {widget: {children: [{_children: [controller(live)]}]}}} : null};
  leaves.splice(0, Infinity, {view: {_children: []}});
  assert.equal(h.plugin.coverView(live)?.item.entry, entry);
  assert.equal(h.plugin.coverView({closest: () => null}), undefined);
});

test('saved effort defaults to 7 when absent and honors saved values', async t => {
  for (const [data, expected] of [[null, STILL_EFFORT.start], [{quality: 95}, STILL_EFFORT.start], [{effort: 4}, 4], [{effort: 10}, 10]]) {
    const h = host(); t.after(h.unload); h.state.loadData = async () => data;
    await h.plugin.onload();
    assert.equal(h.plugin.settings.effort, expected);
  }
});

test('Effort setting uses STILL_EFFORT (1 to 10 starting at 7) with Fast/Small, marks 9 and 10, asks SLOW_WORDS on 10, and Cancel restores prior effort', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  const tab = h.state.settingTabs[0];
  const effortItem = tab.getSettingDefinitions()[0].items.find(i => i.name === 'Effort');
  assert.ok(effortItem);
  assert.equal(effortItem.desc, undefined, 'Effort has no explanatory description');

  const settingEl = h.activeDocument.createElement('div');
  const controlEl = settingEl.createDiv({cls: 'setting-item-control'});
  let limits = null, instant = null, value = null, changeFn = null, sliderEl = null;
  const fakeSetting = {
    settingEl, controlEl,
    setName(n) { this.renderedName = n; return this; },
    addSlider(cb) {
      sliderEl = controlEl.createEl('input');
      const slider = {
        sliderEl,
        setLimits(min, max, step) { limits = {min, max, step}; return this; },
        setInstant(v) { instant = v; return this; },
        setValue(v) { value = v; sliderEl.value = String(v); return this; },
        onChange(fn) { changeFn = fn; return this; },
      };
      cb(slider);
      return this;
    },
  };
  effortItem.render(fakeSetting);
  assert.equal(fakeSetting.renderedName, 'Effort');
  assert.deepEqual(limits, {min: STILL_EFFORT.min, max: STILL_EFFORT.max, step: 1});
  assert.equal(instant, false);
  assert.equal(value, STILL_EFFORT.start);
  const idx = controlEl.children.indexOf(sliderEl);
  assert.equal(controlEl.children[idx - 1]?.text, 'Fast');
  assert.equal(controlEl.children[idx + 1]?.text, 'Small');
  assert.equal(settingEl.classList.contains('jxl-effort--long'), false);
  assert.equal(settingEl.classList.contains('jxl-effort--slow'), false);

  await changeFn(5);
  assert.equal(h.plugin.settings.effort, 5);
  assert.equal(h.state.savedData.effort, 5);
  assert.equal(h.state.modals.length, 0);

  const canceling = changeFn(STILL_EFFORT.slow);
  assert.equal(h.state.modals.length, 1);
  const cancelModal = h.state.modals[0];
  assert.equal(cancelModal.titleText, `Effort ${STILL_EFFORT.slow}`);
  assert.equal(cancelModal.contentEl.children.find(c => c.tag === 'p')?.text, SLOW_WORDS);
  assert.equal(h.plugin.settings.effort, 5, 'effort does not save 10 before confirmation');
  const cancelBtn = cancelModal.contentEl.children.find(c => c.classes.has('modal-button-container')).children[0];
  assert.equal(cancelBtn.text, 'Cancel');
  cancelBtn.onClickFn();
  await canceling;
  assert.equal(h.plugin.settings.effort, 5);
  assert.equal(value, 5);
  assert.equal(settingEl.classList.contains('jxl-effort--slow'), false);

  await changeFn(STILL_EFFORT.long);
  assert.equal(h.plugin.settings.effort, STILL_EFFORT.long);
  assert.equal(settingEl.classList.contains('jxl-effort--long'), true);
  assert.equal(settingEl.classList.contains('jxl-effort--slow'), false);
  assert.equal(h.state.modals.length, 1);

  const confirming = changeFn(STILL_EFFORT.slow);
  assert.equal(h.state.modals.length, 2);
  const confirmBtn = h.state.modals[1].contentEl.children.find(c => c.classes.has('modal-button-container')).children[1];
  assert.equal(confirmBtn.text, `Use effort ${STILL_EFFORT.slow}`);
  confirmBtn.onClickFn();
  await confirming;
  assert.equal(h.plugin.settings.effort, STILL_EFFORT.slow);
  assert.equal(h.state.savedData.effort, STILL_EFFORT.slow);
  assert.equal(settingEl.classList.contains('jxl-effort--slow'), true);
});

test('chosen effort reaches the engine for pasted still, batch conversion, and video (capped at 9)', async t => {
  const h = host(); t.after(h.unload);
  h.state.loadData = async () => ({effort: STILL_EFFORT.slow});
  await h.plugin.onload();

  const pasted = {name: 'shot.png', type: 'image/png', arrayBuffer: async () => bytes().buffer};
  const editor = {replaceRange() {}};
  const imp = h.plugin.importAll([pasted], editor, {line: 0, ch: 0}, 'note.md');
  await turn();
  const pasteCall = (await workerAt(h)).messages[0];
  assert.equal(pasteCall.op, 'convert');
  assert.equal(pasteCall.args[2].effort, STILL_EFFORT.slow);
  (await workerAt(h)).reply({bytes: null, reason: 'No smaller.'});
  await completes(imp);

  const pic = h.state.putVaultFile('pics/a.png', new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
  h.plugin.startRun('jxl', [{src: {path: pic.path, size: pic.stat.size, mtime: pic.stat.mtime}, dest: 'pics/a.jxl'}]);
  const waitMsg = async () => { for (let i = 0; i < 100 && !h.state.workers[0]?.messages.length; i++) await new Promise(r => setTimeout(r, 5)); };
  await waitMsg();
  const batchCall = (await workerAt(h)).messages[0];
  assert.equal(batchCall.op, 'convert');
  assert.equal(batchCall.args[2].effort, STILL_EFFORT.slow);
  (await workerAt(h)).reply({bytes: null, reason: 'No smaller.'});
  for (let i = 0; i < 100 && h.plugin.running; i++) await new Promise(r => setTimeout(r, 5));

  h.ctx._rapierMediabunnyPart = {
    read: async () => ({width: 16, height: 16, loops: 0, frames: [{data: new Uint8Array(16 * 16 * 4), duration: 100}]}),
  };
  const choice = {start: 0, end: 1, resolution: 16, width: 16, height: 16, duration: 1, sourceWidth: 16, sourceHeight: 16};
  for (const [saved, expected] of [[STILL_EFFORT.slow, EFFORT.max], [4, 4]]) {
    h.plugin.settings.effort = saved;
    const job = h.plugin.videoJob('clip.mp4', choice);
    const running = job.transform(new Uint8Array([0, 0, 0, 24]), 'mp4');
    await waitMsg();
    const vidCall = (await workerAt(h)).messages[0];
    assert.equal(vidCall.op, 'encodeVideo');
    assert.equal(vidCall.args[1].effort, expected);
    (await workerAt(h)).reply({bytes: bytes(), kept: 'lossy'});
    await completes(running);
  }
});

test('Feedback settings attach jxl-feedback-text to Message and label the Report button Report', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  const tab = h.state.settingTabs[0];
  const feedback = tab.getSettingDefinitions().find(g => g.heading === 'Feedback');
  assert.equal(feedback.heading, 'Feedback');
  const [, messageItem, reportItem] = feedback.items;
  assert.equal(messageItem.name, 'Message');
  assert.equal(typeof messageItem.render, 'function');
  assert.equal(reportItem.name, 'Report');
  assert.equal(typeof reportItem.render, 'function');

  const areaClasses = [];
  let areaPlaceholder = '', areaVal = '', onInput = null;
  messageItem.render({
    setName(n) { this.name = n; return this; },
    addTextArea(cb) {
      cb({
        inputEl: {rows: 0, addClass(c) { areaClasses.push(c); }},
        setPlaceholder(ph) { areaPlaceholder = ph; return this; },
        setValue(v) { areaVal = v; return this; },
        onChange(fn) { onInput = fn; return this; },
      });
      return this;
    },
  });
  assert.deepEqual(areaClasses, ['jxl-feedback-text']);
  assert.equal(areaPlaceholder, '');
  assert.equal(areaVal, '');
  await tab.setControlValue('feedbackKind', 'idea');
  onInput('Phone report check');
  assert.equal(tab.getControlValue('feedbackText'), 'Phone report check');
  assert.equal('feedbackText' in (h.state.savedData ?? {}), false);

  let btnText = '', btnClick = null, reportDesc = '';
  reportItem.render({
    setName(n) { this.name = n; return this; },
    setDesc(d) { reportDesc = d; return this; },
    addButton(cb) {
      cb({
        setButtonText(txt) { btnText = txt; return this; },
        onClick(fn) { btnClick = fn; return this; },
      });
      return this;
    },
  });
  assert.equal(btnText, 'Report');
  assert.match(reportDesc, /^Report opens your browser\./);
  btnClick();
  assert.equal(h.state.opened.length, 1);
  assert.match(h.state.opened[0], /^https:\/\/rapier\.website\/feedback#r=/);
  const payload = JSON.parse(Buffer.from(h.state.opened[0].split('#r=')[1], 'base64url').toString('utf8'));
  assert.equal(payload.kind, 'idea');
  assert.equal(payload.message, 'Phone report check');
  assert.equal(payload.version, '1.3.1');
  assert.equal(payload.source, 'jxl-obsidian');
});

test('ConvertModal excludes unconvertible lossy WebP and non-JPEG JXL files and honors look and lossless settings', async t => {
  const h = host(); t.after(h.unload);
  const pic = h.state.putVaultFile('Attachments/photo.png', new Uint8Array(100000));
  const lossy = h.state.putVaultFile('Attachments/hero.webp', new Uint8Array(4000));
  const pngJxl = h.state.putVaultFile('Attachments/diagram.jxl', new Uint8Array(5000));
  const jpgJxl = h.state.putVaultFile('Attachments/camera.jxl', new Uint8Array(8000));
  await h.plugin.onload();
  const walkText = el => [el.text ?? '', ...(el.children ?? []).flatMap(walkText)].filter(Boolean);

  h.plugin.settings.look = 'screenshot';
  h.plugin.settings.quality = 100;
  h.plugin.convert([pic, lossy], 'Convert all pictures');
  const modal1 = h.state.modals.at(-1);
  for (let k = 0; k < 2; k++) {
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    const w = h.state.workers.at(-1);
    const ext = w.messages[0].args[1];
    w.reply(ext === 'webp' ? {kind: 'lossy-webp', look: 'photo', width: 0, height: 0} : {kind: 'still', look: 'photo', width: 400, height: 300});
  }
  for (let i = 0; i < 20; i++) await turn();
  const texts1 = walkText(modal1.contentEl);
  assert.equal(texts1.some(x => x.includes('lossy-webp')), false);
  assert.equal(texts1.some(x => x.includes('hero.jxl')), false);
  assert.equal(texts1.some(x => x.includes('screenshot')), true);
  assert.equal(texts1.some(x => x.includes('90% smaller')), false);
  modal1.close();

  h.plugin.convert([lossy], 'Convert this picture');
  const modal2 = h.state.modals.at(-1);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({kind: 'lossy-webp', look: 'photo', width: 0, height: 0});
  for (let i = 0; i < 20; i++) await turn();
  const texts2 = walkText(modal2.contentEl);
  assert.equal(texts2.includes('No pictures to convert'), true);
  assert.equal(texts2.includes('Already saved with loss.'), true);
  assert.equal(modal2.contentEl.children.find(c => c.classes.has('modal-button-container')).children[1].disabled, true);
  modal2.close();

  h.plugin.back([pngJxl, jpgJxl], 'jpg');
  const modal3 = h.state.modals.at(-1);
  for (let k = 0; k < 2; k++) {
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    const w = h.state.workers.at(-1);
    w.reply(w.messages[0].args[0].byteLength === 8000);
  }
  for (let i = 0; i < 20; i++) await turn();
  const texts3 = walkText(modal3.contentEl);
  assert.equal(texts3.includes('1 picture to JPEG'), true);
  assert.equal(texts3.includes('camera.jpg'), true);
  assert.equal(texts3.includes('diagram.jpg'), false);
  modal3.close();
});

test('the last notice counts every picture that was not converted, and every original kept beside its new picture', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  const done = removed => ({status: 'done', src: 'a.webp', dest: 'a.jxl', before: 2000, after: 1000, removed, notes: [], srcSha: '', destSha: ''}), skipped = {status: 'skipped', src: 'b.png', reason: 'Not converted.'};
  const said = async (...args) => { await h.plugin.finish(...args); return h.state.notices.at(-1).text; };
  assert.equal(await said([done(true)], false, 0, {removeOriginals: true}), 'Converted 1 picture, 2 KB to 1 KB (50% smaller)');
  assert.equal(await said([done(true), done(false)], false, 0, {removeOriginals: true}), 'Converted 2 pictures, 4 KB to 2 KB (50% smaller). 1 original kept.');
  assert.equal(await said([done(false), done(false), skipped], false, 3, {removeOriginals: true}), 'Converted 2 pictures, 4 KB to 2 KB (50% smaller). 4 left as they were. 2 originals kept.');
  assert.equal(await said([done(false)], false, 2, {removeOriginals: false}), 'Converted 1 picture, 2 KB to 1 KB (50% smaller). 2 left as they were.', 'Remove originals is off: they all stay, as the window said');
  assert.equal(await said([skipped], false, 1, {removeOriginals: true}), 'Nothing was converted. 2 left as they were. Not converted.');
  assert.equal(await said([done(false)], true, 1, {removeOriginals: true}), 'Canceled. Converted 1 picture, 2 KB to 1 KB (50% smaller). 1 original kept.');
  const film = {...done(false), src: 'a.mp4', chosen: true};
  assert.equal(await said([done(true), film], false, 0, {removeOriginals: true}), 'Converted 2 pictures, 4 KB to 2 KB (50% smaller)');
  assert.equal(await said([done(true), {...film, chosen: false}], false, 0, {removeOriginals: true}), 'Converted 2 pictures, 4 KB to 2 KB (50% smaller). 1 original kept.');
  assert.equal(await said([], true, 0, {removeOriginals: true}), 'Canceled. No pictures to convert.');

  const pic = h.state.putVaultFile('Attachments/photo.png', new Uint8Array(100000)), lossy = h.state.putVaultFile('Attachments/hero.webp', new Uint8Array(4000));
  let run = null;
  h.plugin.startJobRun = (...args) => { run = args; return Promise.resolve(); };
  h.plugin.convert([pic, lossy], 'Convert all pictures');
  for (let k = 0; k < 2; k++) {
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    const w = h.state.workers.at(-1);
    w.reply(w.messages[0].args[1] === 'webp' ? {kind: 'lossy-webp', look: 'photo', width: 0, height: 0} : {kind: 'still', look: 'photo', width: 400, height: 300});
  }
  for (let i = 0; i < 20; i++) await turn();
  h.state.modals.at(-1).contentEl.children.find(c => c.classes.has('modal-button-container')).children[1].onclick();
  assert.equal(run[1].length, 1);
  assert.equal(run[3], 1, 'the one the window passed over is counted in the end');
});

test('startRun clears running if notice setup throws and uses indeterminate progress for single-file runs', async t => {
  const h = host(); t.after(h.unload);
  const a = h.state.putVaultFile('Attachments/a.png', new Uint8Array([1, 2, 3]));
  const b = h.state.putVaultFile('Attachments/b.png', new Uint8Array([4, 5, 6]));
  await h.plugin.onload();

  h.state.noticeError = new Error('notice failed');
  assert.throws(() => h.plugin.startRun('jxl', [{src: {path: a.path, size: 3, mtime: 1}, dest: 'Attachments/a.jxl'}]), /notice failed/);
  h.state.noticeError = null;
  assert.equal(h.plugin.running, null);

  const findProgress = n => !n ? null : n.tag === 'progress' ? n : (n.children ?? []).map(findProgress).find(Boolean) ?? null;

  h.plugin.startRun('jxl', [{src: {path: a.path, size: 3, mtime: 1}, dest: 'Attachments/a.jxl'}]);
  const bar1 = findProgress(h.state.notices.at(-1).text);
  assert.ok(bar1);
  assert.equal(bar1.attrs.has('value'), false);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({bytes: null, reason: 'No smaller.'});
  while (h.plugin.running) await turn();

  h.plugin.startRun('jxl', [
    {src: {path: a.path, size: 3, mtime: 1}, dest: 'Attachments/a.jxl'},
    {src: {path: b.path, size: 3, mtime: 1}, dest: 'Attachments/b.jxl'},
  ]);
  const bar2 = findProgress(h.state.notices.at(-1).text);
  assert.equal(bar2.attrs.get('value'), '0');
  assert.equal(bar2.attrs.get('max'), '2');
  for (let k = 0; k < 2; k++) {
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    h.state.workers.at(-1).reply({bytes: null, reason: 'No smaller.'});
  }
  while (h.plugin.running) await turn();
});

test('concurrent embeds share one in-flight decode, reserve header dimensions before paint, and showPicture cleans up decoding state', async t => {
  const h = host(); t.after(h.unload);
  const validJxl = new Uint8Array([0xff, 0x0a, 0x79, 0x10, 0x40, 0x00, 0x00, 0x00]);
  const pic = h.state.putVaultFile('Attachments/hero.jxl', validJxl);
  await h.plugin.onload();

  const c1 = new h.Element(), i1 = c1.createEl('img'); i1.parentNode = c1;
  const c2 = new h.Element(), i2 = c2.createEl('img'); i2.parentNode = c2;
  h.plugin.mountEmbedImage(pic, c1, i1, () => true);
  h.plugin.mountEmbedImage(pic, c2, i2, () => true);
  await workerAt(h);

  assert.equal(h.state.reads, 1);
  assert.equal(h.state.workers[0].messages.length, 1);
  assert.equal(i1.classList.contains('jxl-sizing'), true);
  assert.ok(i1.styleProps.has('--jxl-ratio'));
  assert.ok(i2.styleProps.has('--jxl-ratio'));

  (await workerAt(h)).reply({png: bytes(), width: 248, height: 248, frames: 1, animated: false});
  for (let k = 0; k < 50 && !i1.src; k++) await new Promise(r => setTimeout(r, 5));
  assert.match(i1.src, /^blob:/);
  assert.equal(i1.src, i2.src);

  const propImg = new i1.constructor();
  propImg.setAttribute('src', 'vault:/Attachments/hero.jxl');
  h.plugin.showPicture(propImg, false);
  for (let k = 0; k < 50 && !propImg.src; k++) await new Promise(r => setTimeout(r, 5));
  assert.equal(propImg.dataset.jxlDecoding, undefined);
  assert.equal(propImg.src, i1.src);
});

test('JxlView clears broken img element on decode failure and shows plain words without raw decoder tokens', async t => {
  const h = host(); t.after(h.unload);
  const bad = h.state.putVaultFile('Attachments/corrupt.jxl', new Uint8Array([0xff, 0x0a, 0xff]));
  await h.plugin.onload();
  const contentEl = new h.Element();
  const view = h.state.views.get('jxl-picture')({contentEl});
  const loading = view.onLoadFile(bad);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  const w = h.state.workers.at(-1);
  const msg = w.messages.shift();
  w.onmessage({data: {id: msg.id, ok: false, error: 'bit depth'}});
  await loading;
  assert.equal(contentEl.children.length, 1);
  assert.equal(contentEl.children[0].tag, 'p');
  assert.equal(contentEl.children[0].text, "Can't show this picture.");

  const big = h.state.putVaultFile('Attachments/huge.jxl', new Uint8Array([0xff, 0x0a, 0x00]));
  const loading2 = view.onLoadFile(big);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  const msg2 = w.messages.shift();
  w.onmessage({data: {id: msg2.id, ok: false, error: 'pixel limit exceeded'}});
  await loading2;
  assert.equal(contentEl.children.length, 1);
  assert.equal(contentEl.children[0].text, 'This picture is too large to show on this device.');
});

test('pasted unnamed clipboard picture uses local clock timestamp rather than UTC', async t => {
  class FakeLocalDate extends Date {
    getFullYear() { return 2026; }
    getMonth() { return 11; }
    getDate() { return 14; }
    getHours() { return 22; }
    getMinutes() { return 35; }
    getSeconds() { return 9; }
    toISOString() { return '2026-12-14T14:35:09.000Z'; }
  }
  const h = host(undefined, FakeLocalDate); t.after(h.unload);
  await h.plugin.onload();
  let written = '';
  h.state.attachmentPath = async name => { written = name; return name; };
  const clip = {name: 'image.png', type: 'image/png', arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer};
  const editor = {replaceRange() {}};
  const importing = h.plugin.importAll([clip], editor, {line: 0, ch: 0}, 'Notes/Walk.md');
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({bytes: bytes(), kept: 'pixels'});
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({ok: true});
  await importing;
  assert.equal(written, 'Pasted image 20261214223509.jxl');
});

test('Name after the note names a pasted picture after its note, keeps a named picture\'s name, and is off by default', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  assert.equal(h.plugin.settings.nameAfterNote, false);
  h.plugin.settings.nameAfterNote = true;
  let written = '';
  h.state.attachmentPath = async name => { written = name; return name; };
  const save = async (name, type, notePath) => {
    const importing = h.plugin.importAll([{name, type, arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer}], {replaceRange() {}}, {line: 0, ch: 0}, notePath);
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    h.state.workers.at(-1).reply({bytes: bytes(), kept: 'pixels'});
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    h.state.workers.at(-1).reply({ok: true});
    await importing;
    return written;
  };
  assert.equal(await save('image.png', 'image/png', 'Notes/Walk in the hills.md'), 'Walk in the hills.jxl');
  assert.equal(await save('image.png', 'image/png', 'Notes/Plan #2 [draft].md'), 'Plan 2 draft.jxl');
  assert.equal(await save('Mountain view.png', 'image/png', 'Notes/Walk in the hills.md'), 'Mountain view.jxl');
});

test('ConvertModal counts .heic and .heif in vault and folder, paste and drop handle .heic with Name after the note and file dates, and Remove originals removes a whole .heic', async t => {
  const h = host(); t.after(h.unload);
  const heicBytes = new Uint8Array(await readFile(join(here, 'test/fixtures/iphone-portrait.heic')));
  const heifBytes = new Uint8Array(await readFile(join(here, 'test/fixtures/multi-pitm.heic')));
  const h1 = h.state.putVaultFile('Attachments/IMG_4201.heic', heicBytes, 1720981329000, 1720981000000);
  const h2 = h.state.putVaultFile('Attachments/clip.heif', heifBytes, 1741000000000, 1740999000000);
  h.state.putVaultFile('Attachments/shot.png', new Uint8Array([137, 80, 78, 71, 1, 2, 3]));
  h.state.putVaultFile('Notes/Trip.md', 'See ![[IMG_4201.heic]]');
  h.state.resolvedLinks = {'Notes/Trip.md': {'Attachments/IMG_4201.heic': 1}};
  h.state.getFirstLinkpathDest = link => (link.includes('IMG_4201.heic') ? h1 : null);
  await h.plugin.onload();

  const walkText = el => [el.text ?? '', ...(el.children ?? []).flatMap(walkText)].filter(Boolean);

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
  const singleMenu = makeMenu();
  h.state.workspaceEvents['file-menu'](singleMenu, h1);
  assert.ok(singleMenu.items.some(i => i.title === 'Convert to JPEG XL'));

  const folderMenu = makeMenu();
  h.state.workspaceEvents['file-menu'](folderMenu, new h.state.obsidian.TFolder('Attachments'));
  const folderItem = folderMenu.items.find(i => i.title === 'Convert pictures in folder');
  assert.ok(folderItem);
  folderItem.cb();
  const modal = h.state.modals.at(-1);
  assert.deepEqual([...modal.files.map(f => f.path)].sort(), ['Attachments/IMG_4201.heic', 'Attachments/clip.heif', 'Attachments/shot.png']);
  for (let k = 0; k < 3; k++) {
    while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
    const w = h.state.workers.at(-1);
    const ext = w.messages[0].args[1];
    w.reply(ext === 'heic' || ext === 'heif' ? {kind: 'heic', look: 'photo', width: 0, height: 0} : {kind: 'still', look: 'photo', width: 320, height: 240});
  }
  for (let i = 0; i < 20; i++) await turn();
  const modalTexts = walkText(modal.contentEl);
  assert.ok(modalTexts.some(x => x.includes('3 pictures')));
  assert.ok(modalTexts.includes('IMG_4201.jxl'));
  assert.ok(modalTexts.includes('clip.jxl'));
  assert.ok(modalTexts.includes('Convert 3 pictures'));
  modal.close();

  h.plugin.settings.convertOnImport = true;
  h.plugin.settings.nameAfterNote = true;
  const inserted = [];
  const editor = {getCursor: () => ({line: 0, ch: 0}), replaceRange: txt => { inserted.push(txt); }};

  let prevented = false;
  const dropFile = {name: 'IMG_5500.HEIC', type: '', lastModified: 1720981329000, arrayBuffer: async () => heicBytes.buffer.slice(heicBytes.byteOffset, heicBytes.byteOffset + heicBytes.byteLength)};
  h.state.workspaceEvents['editor-drop']({defaultPrevented: false, preventDefault() { prevented = true; }, dataTransfer: {files: [dropFile]}}, editor, {file: {path: 'Notes/Trip.md'}});
  assert.equal(prevented, true);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  assert.equal(h.state.workers.at(-1).messages[0].op, 'convert');
  assert.equal(h.state.workers.at(-1).messages[0].args[1], 'heic');
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1, 2]), kept: 'lossy'});
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  assert.equal(h.state.workers.at(-1).messages[0].op, 'verifyJxl');
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 30 && inserted.length < 1; i++) await turn();
  assert.equal(inserted[0], '![[IMG_5500.jxl]]');
  assert.equal(h.state.vaultFiles.get('IMG_5500.jxl')?.stat.mtime, 1720981329000);

  let pastePrevented = false;
  const pasteFile = {name: 'image.heic', type: 'image/heic', lastModified: 1730000000000, arrayBuffer: async () => heicBytes.buffer.slice(heicBytes.byteOffset, heicBytes.byteOffset + heicBytes.byteLength)};
  h.state.workspaceEvents['editor-paste']({defaultPrevented: false, preventDefault() { pastePrevented = true; }, clipboardData: {files: [pasteFile]}}, editor, {file: {path: 'Notes/Trip to Kyoto.md'}});
  assert.equal(pastePrevented, true);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  assert.equal(h.state.workers.at(-1).messages[0].args[1], 'heic');
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 3, 4]), kept: 'lossy'});
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 30 && inserted.length < 2; i++) await turn();
  assert.equal(inserted[1], '![[Trip to Kyoto.jxl]]');
  assert.equal(h.state.vaultFiles.get('Trip to Kyoto.jxl')?.stat.mtime, 1730000000000);

  h.plugin.settings.removeOriginals = true;
  h.plugin.startRun('jxl', [{src: {path: h1.path, size: h1.stat.size, mtime: h1.stat.mtime}, dest: 'Attachments/IMG_4201.jxl'}]);
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 5, 6]), kept: 'lossy'});
  while ((h.state.workers.at(-1)?.messages.length ?? 0) === 0) await turn();
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 100 && h.plugin.running; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(h.state.vaultText.get('Notes/Trip.md'), 'See ![[IMG_4201.jxl]]');
  assert.equal(h.state.vaultFiles.get('Attachments/IMG_4201.jxl')?.stat.mtime, 1720981329000);
  assert.equal(h.state.vaultFiles.get('Attachments/IMG_4201.jxl')?.stat.ctime, 1720981000000);
  assert.ok(h.state.trashed.includes('Attachments/IMG_4201.heic'));
  assert.equal(h2.extension, 'heif');
});

const nextMsg = async h => { for (let i = 0; i < 400 && (h.state.workers.at(-1)?.messages.length ?? 0) === 0; i++) await new Promise(r => setTimeout(r, 2)); const w = h.state.workers.at(-1); assert.ok(w?.messages.length, 'expected worker call'); return w; };

test('two automatic toggles sit one above the other, both off by default, and paste description and README line 42 follow copy rules', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  assert.equal(h.plugin.settings.convertOnImport, false);
  assert.equal(h.plugin.settings.convertNewFiles, false);

  const tab = h.state.settingTabs[0];
  const items = tab.getSettingDefinitions()[0].items;
  assert.equal(items[0].name, 'Convert pasted and dropped files');
  assert.equal(items[0].control?.type, 'toggle');
  assert.equal(items[0].control?.key, 'convertOnImport');
  assert.ok(typeof items[0].desc === 'string' && items[0].desc.length > 0);
  assert.doesNotMatch(items[0].desc, /\b(?:png|jpeg(?!\s+xl)|jpg|webp|gif|heic|heif|mp4|mov|webm|mkv)\b/i);
  assert.equal(items[0].desc.includes(';'), false);

  assert.equal(items[1].name, 'Convert new files in the vault');
  assert.equal(items[1].control?.type, 'toggle');
  assert.equal(items[1].control?.key, 'convertNewFiles');

  const readme = await readFile(join(here, 'README.md'), 'utf8');
  assert.equal(readme.includes(';'), false);
  const line42 = readme.split('\n')[41];
  assert.doesNotMatch(readme, /Videos in the vault \(MP4, MOV, WebM and MKV\) convert to animated JPEG XL beside the original/);
  assert.match(line42, /Convert to JPEG XL/);
  assert.match(line42, /automatically only when/i);
});

test('Formats badge row renders Images (on) and Videos (off) groups as shared sub-setting, toggles badges, tracks quiet vs active state, and uses Obsidian CSS variables with 44px touch targets', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  const tab = h.state.settingTabs[0];
  const items = tab.getSettingDefinitions()[0].items;
  const formatsItem = items[2];
  assert.equal(formatsItem.name, 'Formats');
  assert.equal(typeof formatsItem.render, 'function');

  const settingEl = h.activeDocument.createElement('div');
  const infoEl = settingEl.createDiv({cls: 'setting-item-info'});
  const nameEl = infoEl.createDiv({cls: 'setting-item-name'});
  const descEl = infoEl.createDiv({cls: 'setting-item-description'});
  const controlEl = settingEl.createDiv({cls: 'setting-item-control'});
  const fakeSetting = {
    settingEl, infoEl, nameEl, descEl, controlEl,
    setName(n) { nameEl.textContent = n; return this; },
    setDesc(d) { descEl.textContent = d; return this; },
  };
  formatsItem.render(fakeSetting);

  assert.equal(nameEl.textContent, 'Formats');
  assert.equal(settingEl.classList.contains('jxl-sub-setting'), true);
  assert.equal(settingEl.classList.contains('is-quiet'), true);

  const findByClass = (root, cls) => [
    ...(root.classes?.has(cls) ? [root] : []),
    ...(root.children ?? []).flatMap(c => findByClass(c, cls)),
  ];
  const groups = findByClass(controlEl, 'jxl-format-group');
  assert.equal(groups.length, 2);
  const groupInfo = groups.map(g => ({
    label: findByClass(g, 'jxl-format-group-label')[0]?.textContent,
    badges: findByClass(g, 'jxl-format-badge').map(b => ({
      text: b.textContent,
      key: b.getAttribute('data-format'),
      pressed: b.getAttribute('aria-pressed'),
      active: b.classList.contains('is-active'),
      el: b,
    })),
  }));

  assert.equal(groupInfo[0].label, 'Images');
  assert.deepEqual(groupInfo[0].badges.map(b => [b.text, b.key, b.pressed, b.active]), [
    ['PNG', 'png', 'true', true],
    ['JPEG', 'jpeg', 'true', true],
    ['WebP', 'webp', 'true', true],
    ['GIF', 'gif', 'true', true],
    ['HEIC', 'heic', 'true', true],
    ['RAW', 'raw', 'true', true],
  ]);

  assert.equal(groupInfo[1].label, 'Videos');
  assert.deepEqual(groupInfo[1].badges.map(b => [b.text, b.key, b.pressed, b.active]), [
    ['MP4', 'mp4', 'false', false],
    ['MOV', 'mov', 'false', false],
    ['WebM', 'webm', 'false', false],
    ['MKV', 'mkv', 'false', false],
  ]);

  await tab.setControlValue('convertOnImport', true);
  assert.equal(settingEl.classList.contains('is-quiet'), false);
  await tab.setControlValue('convertOnImport', false);
  assert.equal(settingEl.classList.contains('is-quiet'), true);
  await tab.setControlValue('convertNewFiles', true);
  assert.equal(settingEl.classList.contains('is-quiet'), false);
  await tab.setControlValue('convertNewFiles', false);
  assert.equal(settingEl.classList.contains('is-quiet'), true);

  const heicBtn = groupInfo[0].badges.find(b => b.key === 'heic').el;
  heicBtn.dispatch('click');
  await turn();
  assert.equal(h.plugin.settings.formats.heic, false);
  assert.equal(h.state.savedData.formats.heic, false);
  assert.equal(heicBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(heicBtn.classList.contains('is-active'), false);

  const mp4Btn = groupInfo[1].badges.find(b => b.key === 'mp4').el;
  mp4Btn.dispatch('click');
  await turn();
  assert.equal(h.plugin.settings.formats.mp4, true);
  assert.equal(h.state.savedData.formats.mp4, true);
  assert.equal(mp4Btn.getAttribute('aria-pressed'), 'true');
  assert.equal(mp4Btn.classList.contains('is-active'), true);

  const css = await readFile(join(here, 'styles.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /--rapier-/);
  assert.match(css, /\.jxl-format-badge\s*\{[^}]*min-height:\s*44px/s);
  assert.match(css, /\.is-quiet/);
});

test('saved settings from older versions and partial format maps load with the new defaults', async t => {
  const expectedDefaults = {png: true, jpeg: true, webp: true, gif: true, heic: true, raw: true, mp4: false, mov: false, webm: false, mkv: false};
  for (const [saved, wantImport, wantVault, wantFormats] of [
    [null, false, false, expectedDefaults],
    [{}, false, false, expectedDefaults],
    [{convertOnImport: true, quality: 95, removeOriginals: true}, true, false, expectedDefaults],
    [{convertNewFiles: true, formats: {heic: false, mp4: true}}, false, true, {...expectedDefaults, heic: false, mp4: true}],
    [{convertOnImport: 'yes', convertNewFiles: 1, formats: {png: 'no', mov: 1, extra: true}}, false, false, expectedDefaults],
  ]) {
    const h = host(); t.after(h.unload);
    h.state.loadData = async () => saved;
    await h.plugin.onload();
    assert.equal(h.plugin.settings.convertOnImport, wantImport);
    assert.equal(h.plugin.settings.convertNewFiles, wantVault);
    assert.deepEqual({...h.plugin.settings.formats}, wantFormats);
  }
});

test('paste and drop convert only picked formats, leaving unpicked images alone and converting picked videos', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  h.plugin.settings.convertOnImport = true;
  h.plugin.settings.formats.heic = false;
  h.plugin.settings.formats.jpeg = false;

  const inserted = [];
  const editor = {getCursor: () => ({line: 0, ch: 0}), replaceRange: txt => { inserted.push(txt); }};

  for (const [name, type] of [['IMG_1.heic', 'image/heic'], ['IMG_2.heif', ''], ['photo.jpg', 'image/jpeg'], ['photo.jpeg', ''], ['clip.mp4', 'video/mp4']]) {
    let prevented = false;
    const f = {name, type, arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer};
    h.state.workspaceEvents['editor-drop']({defaultPrevented: false, preventDefault() { prevented = true; }, dataTransfer: {files: [f]}}, editor, {file: {path: 'Note.md'}});
    assert.equal(prevented, false, `${name} must not be intercepted when its badge is off`);
  }
  assert.equal(h.state.workers.length, 0);

  let pngPrevented = false;
  const pngFile = {name: 'diagram.png', type: 'image/png', arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer};
  h.state.workspaceEvents['editor-paste']({defaultPrevented: false, preventDefault() { pngPrevented = true; }, clipboardData: {files: [pngFile]}}, editor, {file: {path: 'Note.md'}});
  assert.equal(pngPrevented, true);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 30 && inserted.length < 1; i++) await turn();
  assert.equal(inserted[0], '![[diagram.jxl]]');

  let mixedPrevented = false;
  const mixPng = {name: 'keep-jxl.png', type: 'image/png', arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer};
  const mixHeic = {name: 'leave-raw.heic', type: 'image/heic', arrayBuffer: async () => wholePng(1, 2, 3, 4, 5, 6, 7, 8, 9).buffer};
  h.state.workspaceEvents['editor-drop']({defaultPrevented: false, preventDefault() { mixedPrevented = true; }, dataTransfer: {files: [mixPng, mixHeic]}}, editor, {file: {path: 'Note.md'}});
  assert.equal(mixedPrevented, true);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 2]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 40 && inserted.length < 2; i++) await turn();
  assert.equal(inserted[1], '![[keep-jxl.jxl]]\n![[leave-raw.heic]]');

  let seenReadOpts = null;
  h.plugin.readVideoFrames = async (_blob, opts) => {
    seenReadOpts = opts;
    return {width: 32, height: 24, loops: 0, frames: [{data: new Uint8Array(32 * 24 * 4), duration: 100}]};
  };
  h.plugin.settings.formats.mp4 = true;
  h.plugin.settings.quality = 95;
  h.plugin.settings.effort = 10;
  h.plugin.settings.largestSide = 1280;
  h.plugin.settings.nameAfterNote = true;

  let vidPrevented = false;
  const mp4File = {name: 'video.mp4', type: 'video/mp4', lastModified: 1740000000000, arrayBuffer: async () => WHOLE_CLIP.buffer};
  h.state.workspaceEvents['editor-drop']({defaultPrevented: false, preventDefault() { vidPrevented = true; }, dataTransfer: {files: [mp4File]}}, editor, {file: {path: 'Notes/Sprint Demo.md'}});
  assert.equal(vidPrevented, true);
  await nextMsg(h);
  const encCall = h.state.workers.at(-1).messages[0];
  assert.equal(encCall.op, 'encodeVideo');
  assert.equal(encCall.args[1].quality, 95);
  assert.equal(encCall.args[1].effort, EFFORT.max);
  assert.equal(seenReadOpts?.longSide, 1280);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 9]), kept: 'lossy'});
  await nextMsg(h);
  assert.equal(h.state.workers.at(-1).messages[0].op, 'verifyVideoJxl');
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 40 && inserted.length < 3; i++) await turn();
  assert.equal(inserted[2], '![[Sprint Demo.jxl]]');
});

test('new vault files convert only picked formats with manual quality, effort, largestSide, collision naming, link update, and removeOriginals', async t => {
  const h = host(); t.after(h.unload);
  h.state.loadData = async () => ({
    convertNewFiles: true,
    quality: 95,
    effort: 10,
    exactScreenshots: true,
    largestSide: 1280,
    look: 'screenshot',
    removeOriginals: true,
    formats: {png: true, jpeg: true, webp: true, gif: true, heic: false, mp4: true, mov: false, webm: false, mkv: false},
  });
  h.state.putVaultFile('Notes/Log.md', 'Shot: ![[Attachments/shot.png]] and Clip: ![[Clips/demo.mp4]]');
  h.state.getFirstLinkpathDest = () => null;
  await h.plugin.onload();
  h.state.triggerLayoutReady();

  h.state.addVaultFile('Attachments/skip.heic', new Uint8Array([1, 2, 3, 4]), 2000, 2000);
  h.state.addVaultFile('Attachments/skip2.heif', new Uint8Array([1, 2, 3, 4]), 2000, 2000);
  h.state.addVaultFile('Clips/skip.mov', new Uint8Array([1, 2, 3, 4]), 2000, 2000);
  await turn(); await turn();
  assert.equal(h.state.workers.length, 0);
  assert.equal(h.state.trashed.length, 0);

  h.state.addVaultFile('Attachments/shot.png', wholePng(1, 2, 3, 4), 3000, 2500);
  await nextMsg(h);
  const imgCall = h.state.workers.at(-1).messages[0];
  assert.equal(imgCall.op, 'convert');
  assert.equal(imgCall.args[1], 'png');
  assert.equal(imgCall.args[2].quality, 95);
  assert.equal(imgCall.args[2].effort, 10);
  assert.equal(imgCall.args[2].exactScreenshots, true);
  assert.equal(imgCall.args[2].largestSide, 1280);
  assert.equal(imgCall.args[2].mode, 'screenshot');
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 7]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();

  assert.ok(h.state.vaultFiles.has('Attachments/shot.jxl'));
  assert.equal(h.state.vaultFiles.has('Attachments/shot.png'), false);
  assert.ok(h.state.trashed.includes('Attachments/shot.png'));
  assert.equal(h.state.vaultFiles.get('Attachments/shot.jxl')?.stat.mtime, 3000);
  assert.equal(h.state.vaultText.get('Notes/Log.md'), 'Shot: ![[Attachments/shot.jxl]] and Clip: ![[Clips/demo.mp4]]');

  h.state.addVaultFile('Attachments/shot.png', new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9]), 9000, 9000);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 8]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Attachments/shot 1.jxl'));

  let vidReadOpts = null;
  h.plugin.readVideoFrames = async (_blob, opts) => {
    vidReadOpts = opts;
    return {width: 16, height: 16, loops: 0, frames: [{data: new Uint8Array(16 * 16 * 4), duration: 100}]};
  };
  h.state.addVaultFile('Clips/demo.mp4', new Uint8Array([0, 0, 0, 24, 1, 2, 3, 4]), 4000, 4000);
  await nextMsg(h);
  const vidCall = h.state.workers.at(-1).messages[0];
  assert.equal(vidCall.op, 'encodeVideo');
  assert.equal(vidCall.args[1].quality, 95);
  assert.equal(vidCall.args[1].effort, EFFORT.max);
  assert.equal(vidReadOpts?.longSide, 1280);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 11]), kept: 'lossy'});
  await nextMsg(h);
  assert.equal(h.state.workers.at(-1).messages[0].op, 'verifyVideoJxl');
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();

  assert.ok(h.state.vaultFiles.has('Clips/demo.jxl'));
  assert.ok(!h.state.trashed.includes('Clips/demo.mp4'), 'only the browser has read a video');

  h.state.addVaultFile('Clips/grows.mp4', new Uint8Array([0, 0, 0, 24]), 4000, 4000);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1, 2, 3]), kept: 'lossy'});
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Clips/grows.mp4') && !h.state.vaultFiles.has('Clips/grows.jxl'), 'a clip that would grow stays a clip');
  assert.equal(h.state.vaultText.get('Notes/Log.md'), 'Shot: ![[Attachments/shot.jxl]] and Clip: ![[Clips/demo.jxl]]');
});

test('a new vault file still being copied is converted when it has stopped growing', async t => {
  const h = host(); t.after(h.unload);
  h.state.loadData = async () => ({convertNewFiles: true});
  await h.plugin.onload();
  h.state.triggerLayoutReady();
  const file = h.state.addVaultFile('Attachments/copied.png', new Uint8Array([137, 80, 78, 71, 8, 9, 10]), 6000, 6000) ?? h.state.vaultFiles.get('Attachments/copied.png');
  file.stat.size = 0;
  for (const size of [2, 5]) { await new Promise(r => setTimeout(r, 12)); assert.equal(h.state.workers.length, 0, 'not read yet'); file.stat.size = size; }
  file.stat.size = 7;
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Attachments/copied.jxl'));
});

test('a picture pasted a moment ago is linked in a note not saved yet: the link follows it before the original goes, and what cannot be saved keeps the original', async t => {
  for (const saves of [true, false]) {
    const h = host(); t.after(h.unload);
    h.state.loadData = async () => ({convertNewFiles: true, removeOriginals: true});
    await h.plugin.onload();
    h.state.triggerLayoutReady();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    h.state.addVaultFile('Trip.md', new Uint8Array(), 1000, 1000); h.state.vaultText.set('Trip.md', '');
    h.state.addVaultFile('Pasted.jpg', jpeg, 6000, 6000);
    h.state.openLeaves.push({view: {file: h.state.vaultFiles.get('Trip.md'), save: async () => { if (!saves) throw new Error('no'); h.state.vaultText.set('Trip.md', h.state.vaultText.get('Trip.md') || '![[Pasted.jpg]]'); }}});
    await nextMsg(h);
    h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a]), kept: 'jpeg-bytes'});
    await nextMsg(h);
    h.state.workers.at(-1).reply({ok: true});
    await h.plugin.waitForIdle();
    assert.equal(h.state.trashed.includes('Pasted.jpg'), saves);
    if (saves) assert.equal(h.state.vaultText.get('Trip.md'), '![[Pasted.jxl]]');
  }
});

test('a run begun by hand while a new file is still being copied is waited for: never two at once', async t => {
  const h = host(); t.after(h.unload);
  h.state.loadData = async () => ({convertNewFiles: true});
  await h.plugin.onload();
  const png = n => new Uint8Array([137, 80, 78, 71, 8, 9, n]);
  h.state.addVaultFile('Attachments/hand.png', png(1), 5000, 5000);
  h.state.triggerLayoutReady();
  h.state.addVaultFile('Attachments/copied.png', png(2), 6000, 6000);
  const copied = h.state.vaultFiles.get('Attachments/copied.png');
  copied.stat.size = 3;
  await new Promise(r => setTimeout(r, 5));
  h.plugin.startRun('jxl', [{src: {path: 'Attachments/hand.png', size: 7, mtime: 5000}, dest: 'Attachments/hand.jxl'}]);
  const byHand = h.plugin.running;
  await nextMsg(h);
  copied.stat.size = 7;
  await new Promise(r => setTimeout(r, 120));
  assert.equal(h.plugin.running, byHand, 'Cancel still stops the run begun by hand');
  assert.equal(h.state.workers.at(-1).messages.length, 1, 'and the new file waits its turn');
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 400 && !(h.plugin.running && h.plugin.running !== byHand); i++) await new Promise(r => setTimeout(r, 2));
  assert.notEqual(h.plugin.running, byHand);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 2]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();
  for (const name of ['hand', 'copied']) assert.ok(h.state.vaultFiles.has(`Attachments/${name}.jxl`), name);
});

test('a new vault file converts once: ignores startup files before layoutReady, .jxl files, plugin-written files, duplicate events, and already-converted synced files', async t => {
  const h = host(); t.after(h.unload);
  h.state.loadData = async () => ({convertOnImport: true, convertNewFiles: true});
  await h.plugin.onload();

  h.state.addVaultFile('Attachments/startup.png', new Uint8Array([137, 80, 78, 71, 1, 2, 3]), 1000, 1000);
  await turn(); await turn();
  assert.equal(h.state.workers.length, 0);
  assert.equal(h.state.vaultFiles.has('Attachments/startup.jxl'), false);

  h.state.triggerLayoutReady();

  h.state.addVaultFile('Attachments/already.jxl', new Uint8Array([0xff, 0x0a, 1, 2]), 2000, 2000);
  await turn(); await turn();
  assert.equal(h.state.workers.length, 0);

  h.state.addVaultFile('Attachments/synced.jxl', new Uint8Array([0xff, 0x0a, 3, 4]), 5000, 5000);
  h.state.addVaultFile('Attachments/synced.png', new Uint8Array([137, 80, 78, 71, 5, 6, 7]), 5000, 5000);
  await turn(); await turn();
  assert.equal(h.state.workers.length, 0);
  assert.equal(h.state.vaultFiles.has('Attachments/synced 1.jxl'), false);

  h.state.addVaultFile('Attachments/synced-reverse.png', new Uint8Array([137, 80, 78, 71, 5, 6, 7]), 5500, 5500);
  h.state.addVaultFile('Attachments/synced-reverse.jxl', new Uint8Array([0xff, 0x0a, 3, 4]), 5500, 5500);
  await h.plugin.waitForIdle();
  assert.equal(h.state.workers.length, 0);
  assert.equal(h.state.vaultFiles.has('Attachments/synced-reverse 1.jxl'), false);

  const dup = h.state.putVaultFile('Attachments/once.png', new Uint8Array([137, 80, 78, 71, 8, 9, 10]), 6000, 6000);
  for (const fn of h.state.vaultEvents?.create ?? []) { fn(dup); fn(dup); }
  await nextMsg(h);
  assert.equal(h.state.workers.at(-1).messages.length, 1);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 12]), kept: 'pixels'});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Attachments/once.jxl'));
  assert.equal(h.state.vaultFiles.has('Attachments/once 1.jxl'), false);

  h.plugin.startRun('png', [{src: {path: 'Attachments/once.jxl', size: 3, mtime: 6000}, dest: 'Attachments/restored.png'}]);
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: new Uint8Array([137, 80, 78, 71, 1, 1, 1])});
  await nextMsg(h);
  h.state.workers.at(-1).reply({ok: true});
  for (let i = 0; i < 50 && h.plugin.running; i++) await turn();
  await turn(); await turn();
  assert.ok(h.state.vaultFiles.has('Attachments/restored.png'));
  assert.equal(h.state.vaultFiles.has('Attachments/restored.jxl'), false);

  const editor = {getCursor: () => ({line: 0, ch: 0}), replaceRange() {}};
  const unshrunk = {name: 'tiny.png', type: 'image/png', arrayBuffer: async () => bytes().buffer};
  const imp = h.plugin.importAll([unshrunk], editor, {line: 0, ch: 0}, 'Note.md');
  await nextMsg(h);
  h.state.workers.at(-1).reply({bytes: null, reason: 'No smaller.'});
  await imp;
  await turn(); await turn();
  assert.ok(h.state.vaultFiles.has('tiny.png'));
  assert.equal(h.state.vaultFiles.has('tiny.jxl'), false);

  h.plugin.settings.removeOriginals = true;
  h.state.addVaultFile('Attachments/burst-a.png', wholePng(1), 8000, 8000);
  h.state.addVaultFile('Attachments/burst-b.png', wholePng(2), 8000, 8000);
  await nextMsg(h);
  h.state.addVaultFile('Attachments/burst-c.png', wholePng(3), 8000, 8000);
  for (let k = 0; k < 3; k++) {
    await nextMsg(h);
    h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 20 + k]), kept: 'pixels'});
    await nextMsg(h);
    h.state.workers.at(-1).reply({ok: true});
  }
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Attachments/burst-a.jxl'));
  assert.ok(h.state.vaultFiles.has('Attachments/burst-b.jxl'));
  assert.ok(h.state.vaultFiles.has('Attachments/burst-c.jxl'));
  assert.equal(h.state.notices.some(n => String(n.text).includes('already running')), false);

  const undoCmd = h.state.commands.find(c => c.id === 'undo');
  assert.equal(undoCmd.checkCallback(true), true);
  undoCmd.checkCallback(false);
  await nextMsg(h);
  h.state.workers.at(-1).reply(new Uint8Array([137, 80, 78, 71, 3]));
  for (let i = 0; i < 40 && h.plugin.settings.lastRun.length > 0; i++) await turn();
  await h.plugin.waitForIdle();
  assert.ok(h.state.vaultFiles.has('Attachments/burst-c.png'));
  assert.equal(h.state.vaultFiles.has('Attachments/burst-c.jxl'), false);
});

test('an embed Obsidian draws after the live preview update, as on the cursor line, is still turned into a picture', async t => {
  const h = host(); t.after(h.unload);
  h.state.putVaultFile('Attachments/diagram.jxl', new Uint8Array([0xff, 0x0a, 1, 2]));
  h.state.putVaultFile('Notes/Walk.md', '![[diagram.jxl]]');
  await h.plugin.onload();
  const flat = x => Array.isArray(x) ? x.flatMap(flat) : x?.kind === 'Prec.highest' ? flat(x.ext) : [x];
  const viewPlugin = flat(h.state.editorExtensions[0]).find(e => e?.kind === 'ViewPlugin');
  assert.ok(viewPlugin);
  const frames = [], canceled = [];
  const contentDOM = new h.Element();
  contentDOM.embeds = [];
  contentDOM.win = {requestAnimationFrame: f => { frames.push(f); return frames.length; }, cancelAnimationFrame: id => canceled.push(id)};
  const view = {
    contentDOM,
    state: {doc: {toString: () => '![[diagram.jxl]]'}, field: f => f === h.state.cm.editorLivePreviewField ? true : f === h.state.cm.editorInfoField ? {file: {path: 'Notes/Walk.md'}} : undefined},
  };
  const before = h.state.observers.length;
  const instance = new viewPlugin.cls(view);
  const observer = h.state.observers[before];
  assert.ok(observer.observing);
  assert.deepEqual({...observer.options}, {childList: true, subtree: true});
  const embed = new h.Element(); embed.attrs.set('src', 'diagram.jxl'); embed.matches = s => s === '.internal-embed'; embed.querySelector = () => null; embed.nodeType = 1;
  contentDOM.embeds = [embed];
  assert.equal(embed.dataset?.jxl, undefined);
  observer.callback([{addedNodes: [embed]}]);
  observer.callback([{addedNodes: [embed]}]);
  assert.equal(frames.length, 1, 'one look per frame');
  frames[0]();
  assert.equal(embed.dataset.jxl, '1', 'the embed became a picture');
  const other = new h.Element(); other.matches = () => false; other.querySelector = () => null; other.nodeType = 1;
  observer.callback([{addedNodes: [other]}]);
  assert.equal(frames.length, 1, 'nodes that hold no embed cause no look');
  observer.callback([{addedNodes: [embed]}]);
  instance.destroy();
  assert.equal(observer.observing, false);
  assert.equal(canceled.length, 1);
});

const drop = async (h, file, note = 'Note.md') => {
  const said = [];
  const run = h.plugin.importAll([file], {replaceRange: text => said.push(text)}, {line: 0, ch: 0}, note);
  return {said, run};
};
test('a clip longer than memory holds stays a clip, pasted and in a run that removes videos', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  Object.assign(h.plugin.settings, {convertOnImport: true, removeOriginals: true, removeVideos: true, formats: {...h.plugin.settings.formats, mp4: true}});
  h.plugin.readVideoFrames = async () => ({width: 32, height: 24, loops: 0, cut: true, frames: [{data: new Uint8Array(32 * 24 * 4), duration: 100}]});
  h.state.attachmentPath = async name => name;
  const {said, run} = await drop(h, {name: 'walk.mp4', type: 'video/mp4', arrayBuffer: async () => new Uint8Array(64).fill(9).buffer});
  await run;
  assert.deepEqual(said, ['![[walk.mp4]]']);
  const out = await h.plugin.autoJob().transform(new Uint8Array(64), 'mp4');
  assert.equal(out.bytes, null); assert.match(out.reason, /Too long/);
  assert.equal(h.state.workers.length, 0);
});
test('what is pasted is saved as it came when it is half a file or the converter stops', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  h.state.attachmentPath = async name => name;
  const half = await drop(h, {name: 'half.png', type: 'image/png', arrayBuffer: async () => wholePng(1, 2, 3, 4).slice(0, -6).buffer});
  await nextMsg(h); h.state.workers.at(-1).reply({bytes: bytes(), kept: 'pixels'});
  await nextMsg(h); h.state.workers.at(-1).reply({ok: true});
  await half.run;
  assert.deepEqual(half.said, ['![[half.png]]']);
  const stopped = await drop(h, {name: 'whole.png', type: 'image/png', arrayBuffer: async () => wholePng(1, 2, 3, 4).buffer});
  await nextMsg(h); h.state.workers.at(-1).onerror?.({message: 'out of memory', preventDefault() {}});
  await stopped.run;
  assert.deepEqual(stopped.said, ['![[whole.png]]']);
  assert.ok(h.state.vaultFiles.has('whole.png'));
});
test('a run that converted nothing leaves the last one to be undone, and a long run can be undone halfway', async t => {
  const h = host(undefined, class extends Date { static at = 0; static now() { return this.at += 20_000; } }); t.after(h.unload);
  const last = [{src: 'old.png', dest: 'old.jxl', notes: [], removed: true, srcSize: 1, srcSha: '', destSize: 1, destSha: ''}];
  h.state.loadData = async () => ({lastRun: last});
  await h.plugin.onload();
  await h.plugin.finish([{status: 'skipped', src: 'a.png', reason: 'No smaller.'}], false);
  assert.deepEqual(h.plugin.settings.lastRun, last);
  const files = [1, 2].map(n => h.state.putVaultFile(`p.v${n}.x.png`, wholePng(n, 5, 6, 7)));
  h.state.putVaultFile('n.md', '![[p.v1.x.png]]');
  h.state.getFirstLinkpathDest = () => null;
  h.plugin.startRun('jxl', files.map(f => ({src: {path: f.path, size: f.stat.size, mtime: f.stat.mtime}, dest: f.path.replace('png', 'jxl')})));
  await nextMsg(h); h.state.workers.at(-1).reply({bytes: new Uint8Array([0xff, 0x0a, 1]), kept: 'pixels'});
  await nextMsg(h); h.state.workers.at(-1).reply({ok: true});
  await nextMsg(h);
  assert.equal([...h.state.savedData.lastRun].map(e => e.src).join(), 'p.v1.x.png');
  assert.equal(h.state.vaultText.get('n.md'), '![[p.v1.x.jxl]]');
});

test('a full disk: what was begun of a new file goes, one that was there before stays, and the settings are as they were', async t => {
  const h = host(); t.after(h.unload);
  await h.plugin.onload();
  for (const room of [0, 2]) {
    h.state.room = room;
    await assert.rejects(h.plugin.port.create('new.jxl', bytes()), /ENOSPC/);
    assert.equal(h.state.begun.size, 0, `${room} bytes of it`);
  }
  h.state.begun.set('new.jxl', bytes().slice(0, 1));
  await assert.rejects(h.plugin.port.create('new.jxl', bytes()));
  assert.equal(h.state.begun.size, 1);
  await h.plugin.saveSettings();
  const good = h.state.savedData; let full = true;
  for (const say of [true, false]) {
    full = true;
    h.state.saveData = async d => { h.state.savedData = null; if (full) { full = false; if (say) throw new Error('ENOSPC'); return; } h.state.savedData = d; };
    h.plugin.settings.effort = 3;
    await assert.rejects(h.plugin.saveSettings());
    assert.deepEqual(h.state.savedData, good);
  }
});
