import {
  App, ButtonComponent, Editor, FileView, MarkdownFileInfo, MarkdownView, Menu, Modal, Notice, Platform, Plugin, PluginSettingTab, setIcon, type Setting,
  type BasesEntry, type BasesPropertyId, type BasesViewConfig, type SettingDefinitionItem, TFile, TFolder, WorkspaceLeaf, editorInfoField, editorLivePreviewField, normalizePath,
} from 'obsidian';
import {Prec, RangeSetBuilder, StateField, type EditorState, type Extension, type Transaction} from '@codemirror/state';
import {Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType} from '@codemirror/view';
import {Engine} from './core/client.js';
import type {Mode, Part} from './core/engine.js';
import {LiveFrames, type Show} from './live.js';
import {embedSizeInNote, embedSizeNow, embedsInText, type EmbedAttrs, type Size} from './core/text.js';
import {decodeLink, linkAtOffset, links, otherNames, plain, resolveVaultLink, stillNames} from './core/links.js';
import {ANIMATION_KEEP_BYTES, ANIMATION_KEEP_BYTES_MOBILE, bytes as fmt, extOfMime, FORMAT_GROUPS, type FormatSelection, formatOfExt, IMAGE_EXTENSIONS, isDone, isHeicExt, isRawExt, isVideoExt, jxlEndingOf, jxlSize, maxPixelsFor, mimeOf, isShown, normalizeFormats, pictures, SHOWN_EXTENSIONS} from './core/format.js';
import {openVideoTrim, type VideoTrimChoice} from '../family/video-trim.mjs';
import {KEEP, NAMES, EFFORT, SLOW_WORDS, STILL_EFFORT, effortOf} from '../jxl/choices.mjs';
import {createMediabunnyReader} from '../jxl/mediabunny-reader.mjs';
import {FRAME_PIXELS, readVideo, videoPlan} from '../jxl/frames.mjs';
import Mediabunny from '../.test/mediabunny.cjs';
import {KEEPS} from './core/estimate.js';
import {ANIMATED_JXL, TINY_HEIC, TINY_JXL} from './core/tiny.js';
import {heicSize} from '../images/heic-head.mjs';
import {journalOf, mayReplace, pending, plan, runBatch, undoRun, type BatchPort, type Job, type JournalEntry, type Kind, type Outcome, type Transformed} from './core/batch.js';
import {join as joinPath, split} from './core/plan.js';
import {FEEDBACK as W, reportLink} from './feedback';

declare const __OBSIDIAN_DEFAULTS__: {fidelity: {quality: number}};

interface Settings {
  convertOnImport: boolean;
  convertNewFiles: boolean;
  nameAfterNote: boolean;
  quality?: number;
  effort: number;
  keepJpeg: boolean;
  keepRaw: boolean;
  exactScreenshots: boolean;
  largestSide: number;
  look: Mode;
  removeOriginals: boolean;
  removeVideos: boolean;
  removeEdited: boolean;
  removePortrait: boolean;
  lastRun: JournalEntry[];
  formats: FormatSelection;
}

function normalizeSettings(raw: unknown): Settings {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    convertOnImport: r.convertOnImport === true,
    convertNewFiles: r.convertNewFiles === true,
    nameAfterNote: r.nameAfterNote === true,
    ...(typeof r.quality === 'number' ? {quality: r.quality} : {}),
    effort: typeof r.effort === 'number' ? r.effort : STILL_EFFORT.start,
    keepJpeg: typeof r.keepJpeg === 'boolean' ? r.keepJpeg : KEEP.jpeg,
    keepRaw: typeof r.keepRaw === 'boolean' ? r.keepRaw : KEEP.raw,
    exactScreenshots: typeof r.exactScreenshots === 'boolean' ? r.exactScreenshots : KEEP.screenshots,
    largestSide: typeof r.largestSide === 'number' ? r.largestSide : 0,
    look: r.look === 'screenshot' || r.look === 'photo' || r.look === 'auto' ? r.look : 'auto',
    removeOriginals: r.removeOriginals === true,
    removeVideos: r.removeVideos !== false || r.removeOriginals !== true,
    removeEdited: r.removeEdited !== false,
    removePortrait: r.removePortrait !== false,
    lastRun: Array.isArray(r.lastRun) ? (r.lastRun as JournalEntry[]) : [],
    formats: normalizeFormats(r.formats),
  };
}

interface Expected {width: number; height: number; frames: number; seconds: number}
const expectedOf = (width: number, height: number, frames: {duration: number}[]): Expected => ({width, height, frames: frames.length, seconds: frames.reduce((sum, f) => sum + f.duration, 0) / 1000});
const VIEW_TYPE = 'jxl-picture';
const MOBILE_PIXELS = 40_000_000;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isConvertible = (f: TFile) => IMAGE_EXTENSIONS.includes(f.extension.toLowerCase()) && !isDone(f.path);
const PICTURES = SHOWN_EXTENSIONS.map(ext => `img[src*=".${ext}" i]`).join();
const keyOf = (f: TFile) => `${f.path}:${f.stat.mtime}:${f.stat.size}`;
const isVideo = (f: TFile) => isVideoExt(f.extension);
const videoMime = (ext: string): string => mimeOf(ext) || 'video/mp4';
const shownPixels = () => Math.max(MOBILE_PIXELS, maxPixels());
const maxPixels = () => maxPixelsFor(Platform.isMobile);
const importExt = (f: File): string | null => {
  const ending = split(f.name ?? '').ext.toLowerCase(), key = formatOfExt(ending);
  return extOfMime(f.type ?? '') ?? (key ? (key === 'jpeg' ? 'jpg' : ending) : null);
};
const toBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

function applySizeAttrs(img: HTMLImageElement, size: Size) {
  for (const k of ['width', 'height'] as const) {
    const want = size[k] ? String(size[k]) : null;
    if (img.getAttribute(k) === want) continue;
    if (want) img.setAttribute(k, want); else img.removeAttribute(k);
  }
}

function failureText(e: unknown): string {
  const m = message(e);
  return /dimension|pixel|limit|memory|allocate/i.test(m) ? 'This picture is too large to show on this device.' : "Can't show this picture.";
}

function resolveFileInVault(app: App, rawTarget: string, notePath: string): TFile | null {
  const clean = decodeLink(rawTarget).split('#')[0].split('^')[0].trim();
  if (!clean) return null;
  if (!clean.startsWith('./') && !clean.startsWith('../')) {
    const hit = app.metadataCache.getFirstLinkpathDest(clean, notePath);
    if (hit) return hit;
  }
  const files = app.vault.getFiles();
  const resolved = resolveVaultLink(files.map(f => normalizePath(f.path)), normalizePath(notePath), clean);
  return resolved ? app.vault.getFileByPath(resolved) : null;
}

async function createWhole(app: App, path: string, bytes: Uint8Array, opts?: {ctime?: number; mtime?: number}): Promise<TFile> {
  const {vault} = app, {adapter} = vault, clean = normalizePath(path), before = await adapter.exists(clean);
  try { return await (opts ? vault.createBinary(clean, toBuffer(bytes), opts) : vault.createBinary(clean, toBuffer(bytes))); } catch (e) {
    const begun = before ? null : await adapter.readBinary(clean).catch(() => null);
    if (begun && begun.byteLength < bytes.length && new Uint8Array(begun).every((v, i) => v === bytes[i])) await adapter.remove(clean).catch(() => undefined);
    throw e;
  }
}

class VaultPort implements BatchPort {
  constructor(private app: App, private createdPaths: Set<string> = new Set()) {}
  private file(path: string): TFile {
    const f = this.app.vault.getFileByPath(normalizePath(path));
    if (!f) throw new Error(`Missing file: ${path}`);
    return f;
  }
  exists(path: string) { return this.app.vault.getAbstractFileByPath(normalizePath(path)) !== null; }
  stat(path: string) { const f = this.app.vault.getFileByPath(normalizePath(path)); return f ? {size: f.stat.size, mtime: f.stat.mtime, ctime: f.stat.ctime} : null; }
  async read(path: string) { return new Uint8Array(await this.app.vault.readBinary(this.file(path))); }
  async create(path: string, bytes: Uint8Array, dates?: {ctime?: number; mtime?: number}) {
    const clean = normalizePath(path);
    const opts = dates && (dates.ctime || dates.mtime) ? {
      ...(dates.ctime ? {ctime: dates.ctime} : {}),
      ...(dates.mtime ? {mtime: dates.mtime} : {}),
    } : undefined;
    this.createdPaths.add(clean);
    try {
      await createWhole(this.app, clean, bytes, opts);
    } catch (e) {
      this.createdPaths.delete(clean);
      throw e;
    }
  }
  private cachedReferrers(path: string): string[] {
    const target = normalizePath(path);
    const links = this.app.metadataCache.resolvedLinks ?? {};
    return Object.keys(links).filter(note => Boolean(links[note]?.[target]));
  }
  private endings = new Map<string, {mtime: number; size: number; ends: Set<string>}>();
  private async *naming(path: string): AsyncGenerator<[TFile, string | null]> {
    const {base, ext} = split(plain(path)), name = `${base.slice(-10)}.${ext}`;
    for (const f of this.app.vault.getFiles()) {
      if (!['md', 'canvas', 'base'].includes(f.extension.toLowerCase())) continue;
      const known = this.endings.get(f.path), {mtime, size} = f.stat, fresh = known?.mtime === mtime && known.size === size;
      if (fresh && !known.ends.has(name)) continue;
      const text = await this.app.vault.cachedRead(f).catch(() => null);
      if (text !== null && !fresh) {
        const ends = new Set<string>(), said = plain(text);
        for (const m of said.matchAll(/\.[a-z0-9]{2,5}(?!\w)/g)) for (let n = 1; n <= Math.min(10, m.index); n++) ends.add(said.slice(m.index - n, m.index) + m[0]);
        this.endings.set(f.path, {mtime, size, ends});
        if (!ends.has(name)) continue;
      }
      yield [f, text];
    }
  }
  private async saveOpen(): Promise<string[]> {
    const views: {file?: TFile | null; save?: () => Promise<void>}[] = [], failed: string[] = [];
    this.app.workspace.iterateAllLeaves(leaf => { views.push(leaf.view as object); });
    for (const view of views) if (view?.file && typeof view.save === 'function') await view.save().catch(() => failed.push(view.file!.path));
    return failed;
  }
  async noteReferrers(path: string): Promise<string[]> {
    await this.saveOpen();
    const target = normalizePath(path);
    const hasFile = (p: string) => this.app.vault.getFileByPath(normalizePath(p)) !== null;
    const found = new Set<string>(this.cachedReferrers(target).filter(p => p.endsWith('.md') && hasFile(p)));
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const p = (leaf.view as MarkdownView).file?.path;
      if (p && hasFile(p)) found.add(p);
    }
    for await (const [note, text] of this.naming(target)) if (note.extension === 'md' && (text === null || stillNames(text, target, t => this.refersTo(note.path, t, target)))) found.add(note.path);
    return [...found];
  }
  async otherReferrers(path: string): Promise<string[]> {
    const target = normalizePath(path);
    const found = new Set<string>(await this.saveOpen());
    this.cachedReferrers(target).filter(p => !p.endsWith('.md') && this.app.vault.getFileByPath(normalizePath(p)) !== null).forEach(p => found.add(p));
    for await (const [f, text] of this.naming(target)) if (f.extension !== 'md' && (text === null || otherNames(text, target, t => this.refersTo(f.path, t, target)))) found.add(f.path);
    return [...found];
  }
  async processNote(path: string, change: (text: string) => string) { await this.app.vault.process(this.file(path), change); }
  async readNote(path: string) { return this.app.vault.read(this.file(path)); }
  refersTo(note: string, target: string, file: string) {
    return resolveFileInVault(this.app, target, note)?.path === normalizePath(file);
  }
  async trash(path: string) {
    const files = this.app.fileManager as App['fileManager'] & {getTrashOption?: () => unknown};
    await this.app.vault.trash(this.file(path), files.getTrashOption?.() !== 'local');
  }
}

class JxlView extends FileView {
  navigation = true;
  private fileGeneration = 0;
  constructor(leaf: WorkspaceLeaf, private plugin: JxlPlugin) { super(leaf); }
  getViewType() { return VIEW_TYPE; }
  getIcon() { return 'image'; }
  async onLoadFile(file: TFile) {
    const generation = ++this.fileGeneration, current = () => this.plugin.active && generation === this.fileGeneration;
    if (!current()) return;
    this.contentEl.empty();
    this.contentEl.addClass('jxl-view');
    const failed = (e: unknown) => { if (current()) { this.contentEl.empty(); this.contentEl.createEl('p', {text: failureText(e), cls: 'jxl-error'}); } };
    try {
      const img = this.contentEl.createEl('img', {cls: 'jxl-view-image'});
      img.onerror = () => { if (!current()) return; img.onerror = null; void this.plugin.decodedUrl(file, u => { if (current()) img.src = u; return current(); }).then(u => { if (current()) img.src = u; }, failed); };
      const show: Show = u => { if (current()) img.src = u; return current(); };
      const url = await this.plugin.url(file, show);
      if (current()) img.src = url;
    } catch (e) { failed(e); }
  }
  async onUnloadFile() { this.fileGeneration++; this.contentEl.empty(); }
}

class JxlEmbedWidget extends WidgetType {
  private alive = true;
  constructor(private plugin: JxlPlugin, private file: TFile, private size: Size, readonly block = false) { super(); }
  eq(other: JxlEmbedWidget): boolean {
    return other.file.path === this.file.path
      && other.block === this.block
      && other.file.stat.mtime === this.file.stat.mtime
      && other.file.stat.size === this.file.stat.size
      && other.size.width === this.size.width
      && other.size.height === this.size.height;
  }
  toDOM(): HTMLElement {
    const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
    const el = doc.createElement(this.block ? 'div' : 'span');
    el.dataset.jxl = '1';
    el.className = 'internal-embed image-embed is-loaded jxl-embed';
    const img = doc.createElement('img');
    img.alt = this.file.basename;
    applySizeAttrs(img, this.size);
    el.append(img);
    void this.plugin.mountEmbedImage(this.file, el, img, () => this.alive && this.plugin.active);
    return el;
  }
  destroy(): void {
    this.alive = false;
  }
}

export default class JxlPlugin extends Plugin {
  settings: Settings = normalizeSettings(null);
  private readonly lifetime = new AbortController();
  engine = new Engine(this.lifetime.signal);
  get active() { return !this.lifetime.signal.aborted; }
  port!: VaultPort;
  private nativeSupport: Promise<boolean> | null = null;
  private cache = new Map<string, string>();
  private dims = new Map<string, {width: number; height: number}>();
  private inflight = new Map<string, {promise: Promise<string>; shows: Set<Show>; sizes: Set<(d: {width: number; height: number}) => void>}>();
  private trimClose: (() => void) | null = null;
  private createdPaths = new Set<string>();
  private queuedPaths = new Set<string>();
  private pendingAuto: string[] = [];
  private autoScheduled = false;
  private autoChain: Promise<void> = Promise.resolve();
  private activeRun: Promise<void> | null = null;

  async onload() {
    if (!this.active) return;
    const settings = (await this.loadData()) as Partial<Settings> | null;
    if (!this.active) return;
    this.settings = normalizeSettings(settings);
    this.stored = settings;
    this.port = new VaultPort(this.app, this.createdPaths);
    this.addSettingTab(new JxlSettingTab(this.app, this));

    this.registerView(VIEW_TYPE, leaf => new JxlView(leaf, this));
    for (const ext of SHOWN_EXTENSIONS) try { this.registerExtensions([ext], VIEW_TYPE); } catch (e) { if (ext === 'jxl') throw e; }
    this.registerMarkdownPostProcessor((el, ctx) => this.hydrate(el, ctx.sourcePath));
    this.registerEditorExtension(this.livePreviewExtension());
    this.watchPictures(this.app.workspace.containerEl.doc);
    this.registerEvent(this.app.workspace.on('window-open', win => this.watchPictures(win.doc)));
    this.registerEvent(this.app.workspace.on('window-close', win => { this.watched.get(win.doc)?.(); this.watched.delete(win.doc); }));
    this.app.workspace.onLayoutReady(() => {
      if (!this.active) return;
      this.app.workspace.iterateAllLeaves(leaf => this.watchPictures(leaf.getContainer().doc));
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) (leaf.view as MarkdownView).previewMode?.rerender(true);
      this.registerEvent(this.app.vault.on('create', file => this.onVaultCreate(file)));
    });

    this.registerEvent(this.app.workspace.on('editor-paste', (evt, editor, info) => this.paste(evt, evt.clipboardData?.files, editor, info)));
    this.registerEvent(this.app.workspace.on('editor-drop', (evt, editor, info) => this.paste(evt, evt.dataTransfer?.files, editor, info)));

    const addConvertMenuItems = (menu: Menu, file: TFile) => {
      if (isConvertible(file)) menu.addItem(i => i.setTitle('Convert to JPEG XL').setIcon('image').onClick(() => this.convert([file], 'Convert this picture')));
      if (isVideo(file)) menu.addItem(i => i.setTitle('Convert to JPEG XL').setIcon('image').onClick(() => { void this.convertVideo(file); }));
      if (file.extension === 'jxl') {
        menu.addItem(i => i.setTitle('Convert back to PNG').setIcon('image').onClick(() => this.back([file], 'png')));
        menu.addItem(i => i.setTitle('Restore the original JPEG').setIcon('image').onClick(() => this.back([file], 'jpg')));
      }
    };
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (file instanceof TFile) addConvertMenuItems(menu, file);
      else if (file instanceof TFolder) {
        const pics = this.picturesInFolder(file);
        if (pics.length) {
          menu.addItem(i => i.setTitle('Convert pictures in folder').setIcon('image').onClick(() => {
            this.convert(pics, file.name ? `Convert pictures in ${file.name}` : 'Convert all pictures');
          }));
        }
      }
    }));
    this.registerEvent(this.app.workspace.on('files-menu', (menu, files) => {
      const seen = new Set<string>(), pics: TFile[] = [];
      const add = (f: TFile) => { if (isConvertible(f) && !seen.has(f.path)) { seen.add(f.path); pics.push(f); } };
      for (const item of files) {
        if (item instanceof TFile) add(item);
        else if (item instanceof TFolder) for (const f of this.picturesInFolder(item)) add(f);
      }
      if (pics.length > 1) {
        menu.addItem(i => i.setTitle(`Convert ${pics.length} pictures to JPEG XL`).setIcon('image').onClick(() => {
          this.convert(pics, `Convert ${pics.length} pictures`);
        }));
      }
    }));
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => {
      const file = this.linkedAtCursor(editor, info.file?.path ?? '');
      if (file) addConvertMenuItems(menu, file);
    }));
    this.addCommand({
      id: 'convert-picture', name: 'Convert this picture',
      checkCallback: c => { const f = this.activeMedia(isConvertible); if (!f) return false; if (!c) this.convert([f], 'Convert this picture'); return true; },
    });
    this.addCommand({
      id: 'convert-video', name: 'Convert this video',
      checkCallback: c => { const f = this.activeMedia(isVideo); if (!f) return false; if (!c) void this.convertVideo(f); return true; },
    });
    this.addCommand({
      id: 'convert-note', name: 'Convert all pictures in this note',
      checkCallback: c => { const n = this.app.workspace.getActiveViewOfType(MarkdownView)?.file ?? this.app.workspace.getActiveFile(); if (!n || n.extension !== 'md') return false; if (!c) void this.convertNote(n); return true; },
    });
    this.addCommand({
      id: 'convert-vault', name: 'Convert all pictures in the vault',
      callback: () => this.convert(this.app.vault.getFiles().filter(isConvertible), 'Convert all pictures'),
    });
    this.addCommand({
      id: 'to-png', name: 'Convert this picture back to PNG',
      checkCallback: c => { const f = this.activeMedia(x => x.extension === 'jxl'); if (!f) return false; if (!c) this.back([f], 'png'); return true; },
    });
    this.addCommand({
      id: 'to-jpeg', name: 'Restore the original JPEG',
      checkCallback: c => { const f = this.activeMedia(x => x.extension === 'jxl'); if (!f) return false; if (!c) this.back([f], 'jpg'); return true; },
    });
    this.addCommand({
      id: 'cancel-conversion', name: 'Cancel the conversion',
      checkCallback: c => { if (!this.running) return false; if (!c) this.running.abort(); return true; },
    });
    this.addCommand({
      id: 'undo', name: 'Undo the last conversion',
      checkCallback: c => { if (!this.settings.lastRun.length) return false; if (!c) void this.undo(); return true; },
    });
  }

  onunload() {
    this.lifetime.abort(new Error('The converter stopped.'));
    this.pendingAuto.length = 0;
    this.queuedPaths.clear();
    this.trimClose?.();
    activeDocument?.getElementById?.('rapier-video-trim-style')?.remove();
    this.running?.abort();
    this.engine.stop();
    for (const url of this.cache.values()) URL.revokeObjectURL(url);
    this.cache.clear();
    this.dims.clear();
    this.seen.clear();
    this.inflight.clear();
  }

  private stored: unknown = null;
  async saveSettings() {
    const text = JSON.stringify(this.settings), next: unknown = JSON.parse(text);
    try {
      await this.saveData(next);
      if (JSON.stringify(await this.loadData()) !== text) throw new Error('cut short');
      this.stored = next;
    } catch (e) { if (this.stored) await this.saveData(this.stored).catch(() => undefined); throw e; }
  }

  private picturesInFolder(folder: TFolder): TFile[] {
    const clean = normalizePath(folder.path ?? '');
    const root = (typeof folder.isRoot === 'function' && folder.isRoot()) || !clean || clean === '/';
    const prefix = root ? '' : clean + '/';
    return this.app.vault.getFiles().filter(f => (root || f.path.startsWith(prefix)) && isConvertible(f));
  }

  private linkedAtCursor(editor?: Editor, sourcePath?: string): TFile | null {
    const md = this.app.workspace.getActiveViewOfType(MarkdownView);
    const ed = editor ?? md?.editor;
    const path = sourcePath ?? md?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? '';
    if (!ed) return null;
    const pos = ed.getCursor();
    const target = linkAtOffset(ed.getLine(pos.line), pos.ch);
    return target ? resolveFileInVault(this.app, target, path) : null;
  }

  private activeMedia(match: (f: TFile) => boolean): TFile | null {
    const open = this.app.workspace.getActiveViewOfType(FileView)?.file ?? this.app.workspace.getActiveFile();
    if (open && match(open)) return open;
    const linked = this.linkedAtCursor();
    return linked && match(linked) ? linked : null;
  }

  private hasNative(): Promise<boolean> {
    this.nativeSupport ??= (async () => {
      try {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(TINY_JXL), c => c.charCodeAt(0))], {type: 'image/jxl'}));
        bitmap.close();
        return true;
      } catch { return false; }
    })();
    return this.nativeSupport;
  }

  async url(file: TFile, show?: Show, onSize?: (d: {width: number; height: number}) => void): Promise<string> {
    this.lifetime.signal.throwIfAborted();
    const key = keyOf(file);
    const dim = this.dims.get(key);
    if (dim) onSize?.(dim);
    if (isHeicExt(file.extension)) return await this.hasNativeHeic() ? this.app.vault.getResourcePath(file) : this.decodedUrl(file, show, onSize);
    const native = await this.hasNative();
    this.lifetime.signal.throwIfAborted();
    if (!native) return this.decodedUrl(file, show, onSize);
    if (await this.hasNativeAnimation()) return this.app.vault.getResourcePath(file);
    this.lifetime.signal.throwIfAborted();
    const anim = await this.animated(file);
    const parsed = this.dims.get(key);
    if (parsed && !dim) onSize?.(parsed);
    return anim ? this.decodedUrl(file, show, onSize) : this.app.vault.getResourcePath(file);
  }

  private nativeHeic: Promise<boolean> | null = null;
  private hasNativeHeic(): Promise<boolean> {
    if (!this.nativeHeic) {
      const probe = activeDocument.createElement('img');
      probe.src = `data:image/heic;base64,${TINY_HEIC}`;
      this.nativeHeic = probe.decode().then(() => true, () => false);
    }
    return this.nativeHeic;
  }

  private nativeAnimation: Promise<boolean> | null = null;
  private hasNativeAnimation(): Promise<boolean> {
    this.nativeAnimation ??= (async () => {
      try {
        if (typeof ImageDecoder !== 'undefined') {
          if (!(await ImageDecoder.isTypeSupported('image/jxl'))) return false;
          const decoder = new ImageDecoder({data: Uint8Array.from(atob(ANIMATED_JXL), c => c.charCodeAt(0)), type: 'image/jxl'});
          try { await decoder.tracks.ready; return (decoder.tracks.selectedTrack?.frameCount ?? 1) > 1; } finally { decoder.close(); }
        }
        return false;
      } catch { return false; }
    })();
    return this.nativeAnimation;
  }

  private opening = 0;
  private openingNotice: Notice | null = null;
  private slowNotice(): () => void {
    const timer = window.setTimeout(() => {
      if (this.active && !this.openingNotice && !this.running) this.openingNotice = new Notice('Opening picture…', 0);
    }, 700);
    this.opening++;
    return () => {
      window.clearTimeout(timer);
      if (--this.opening <= 0) { this.openingNotice?.hide(); this.openingNotice = null; }
    };
  }

  private animatedKnown = new Map<string, boolean>();
  private async animated(file: TFile): Promise<boolean> {
    const key = keyOf(file);
    const known = this.animatedKnown.get(key);
    if (known !== undefined) return known;
    const raw = new Uint8Array(await this.app.vault.readBinary(file));
    const parsed = jxlSize(raw);
    if (parsed) { if (this.dims.size > 200) this.dims.clear(); this.dims.set(key, parsed); }
    const yes = await this.engine.isAnimated(raw).catch(() => false);
    this.lifetime.signal.throwIfAborted();
    if (this.animatedKnown.size > 200) this.animatedKnown.clear();
    this.animatedKnown.set(key, yes);
    return yes;
  }

  private async stream(input: ArrayBuffer, live: LiveFrames, loops: number): Promise<string> {
    live.streaming = true;
    const passes = loops === 1 ? 1 : loops === 0 ? Infinity : loops - 1;
    try {
      for (let pass = 0; pass < passes && !live.over && this.active; pass++)
        await this.engine.display(new Uint8Array(input), shownPixels(), p => live.add(p).then(() => live.over ? false : undefined), 0)
          .catch(e => { if (!live.over) throw e; });
      if (!live.over) await live.finish();
    } catch (e) { live.stop(); throw e; }
    return live.keep() ?? '';
  }

  async decodedUrl(file: TFile, show?: Show, onSize?: (d: {width: number; height: number}) => void): Promise<string> {
    this.lifetime.signal.throwIfAborted();
    const key = keyOf(file);
    const dim = this.dims.get(key);
    if (dim) onSize?.(dim);
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit; }
    const existing = this.inflight.get(key);
    if (existing) {
      if (show) existing.shows.add(show);
      if (onSize && !dim) existing.sizes.add(onSize);
      return existing.promise;
    }
    const shows = new Set<Show>();
    if (show) shows.add(show);
    const sizes = new Set<(d: {width: number; height: number}) => void>();
    if (onSize && !dim) sizes.add(onSize);
    const task = (async () => {
      const input = await this.app.vault.readBinary(file);
      this.lifetime.signal.throwIfAborted();
      const raw = new Uint8Array(input);
      const parsed = isHeicExt(file.extension) ? heicSize(raw) : jxlSize(raw);
      if (parsed) {
        if (this.dims.size > 200) this.dims.clear();
        this.dims.set(key, parsed);
        for (const fn of sizes) fn(parsed);
        sizes.clear();
      }
      const done = this.slowNotice();
      let released = false;
      const release = () => { if (!released) { released = true; done(); } };
      const fan: Show | undefined = shows.size ? u => {
        let any = false;
        for (const fn of [...shows]) { if (fn(u)) any = true; else shows.delete(fn); }
        return any;
      } : undefined;
      const live = fan ? new LiveFrames(fan, () => this.active) : null;
      const take = (p: Part) => { release(); loops = p.loops; return live ? live.add(p).then(() => live.over ? false : undefined) : undefined; };
      let shown, loops = 0;
      try {
        shown = await this.engine.display(raw, shownPixels(), take, Platform.isMobile ? ANIMATION_KEEP_BYTES_MOBILE : ANIMATION_KEEP_BYTES)
          .catch(e => { if (live?.over) return null; throw e; });
        release();
        if (live && shown?.streamed) return await this.stream(input, live, loops);
        await live?.finish();
      } finally { release(); live?.stop(); }
      if (!shown) return '';
      this.lifetime.signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob([shown.png as BlobPart], {type: 'image/png'}));
      this.cache.set(key, url);
      while (this.cache.size > 24) {
        const [oldest] = this.cache.keys();
        URL.revokeObjectURL(this.cache.get(oldest)!);
        this.cache.delete(oldest);
      }
      return url;
    })().finally(() => { this.inflight.delete(key); });
    this.inflight.set(key, {promise: task, shows, sizes});
    return task;
  }

  private buildEmbedDecorations(state: EditorState): DecorationSet {
    if (!this.active || !state.field(editorLivePreviewField, false)) return Decoration.none;
    const sourcePath = state.field(editorInfoField, false)?.file?.path ?? '';
    const text = state.doc.toString();
    const embeds = embedsInText(text);
    if (!embeds.length) return Decoration.none;
    const builder = new RangeSetBuilder<Decoration>();
    for (const e of embeds) {
      if (state.selection.ranges.some(r => r.to >= e.from && r.from <= e.to)) continue;
      const file = resolveFileInVault(this.app, e.target, sourcePath);
      if (!file) continue;
      const block = (e.from === 0 || text[e.from - 1] === '\n') && (e.to === text.length || text[e.to] === '\n');
      builder.add(e.from, e.to, Decoration.replace({widget: new JxlEmbedWidget(this, file, e.size, block), block}));
    }
    return builder.finish();
  }

  private livePreviewExtension(): Extension {
    const field = StateField.define<DecorationSet>({
      create: state => this.buildEmbedDecorations(state),
      update: (decos, tr: Transaction) => {
        const modeChanged = tr.startState?.field
          ? tr.state.field(editorLivePreviewField, false) !== tr.startState.field(editorLivePreviewField, false)
          : true;
        if (tr.docChanged || tr.selection || (tr as unknown as {selectionSet?: boolean}).selectionSet || modeChanged) {
          return this.buildEmbedDecorations(tr.state);
        }
        return decos;
      },
      provide: f => Prec.highest(EditorView.decorations.from(f)),
    });
    const sync = (view: EditorView) => {
      if (!this.active || !view.contentDOM || !view.state.field(editorLivePreviewField, false)) return;
      const sourcePath = view.state.field(editorInfoField, false)?.file?.path ?? '';
      void this.hydrate(view.contentDOM, sourcePath, view.state.doc.toString());
    };
    const syncPreview = ViewPlugin.fromClass(class {
      private frame = 0;
      private readonly observer: MutationObserver;
      constructor(private readonly view: EditorView) {
        sync(view);
        this.observer = new MutationObserver(changes => {
          const embeds = changes.some(c => [...c.addedNodes].some(n => n.nodeType === 1 && ((n as Element).matches('.internal-embed') || !!(n as Element).querySelector('.internal-embed'))));
          if (!embeds || this.frame) return;
          const win = view.contentDOM.win;
          this.frame = win.requestAnimationFrame(() => { this.frame = 0; sync(view); });
        });
        this.observer.observe(view.contentDOM, {childList: true, subtree: true});
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet) sync(u.view);
      }
      destroy() {
        this.observer.disconnect();
        if (this.frame) this.view.contentDOM.win.cancelAnimationFrame(this.frame);
      }
    });
    return [field, syncPreview];
  }

  private seen = new Map<Element, () => Promise<unknown>>();
  private reading = false;
  private whenSeen(el: HTMLElement, read: () => Promise<unknown>) {
    const observer = new IntersectionObserver(changes => {
      if (!changes.at(-1)!.isIntersecting) { this.seen.delete(el); return; }
      this.seen.set(el, () => { observer.disconnect(); return read(); });
      window.setTimeout(() => this.readSeen());
    });
    observer.observe(el);
  }
  private readSeen() {
    if (this.reading || !this.active) return;
    const top = (el: Element) => el.getBoundingClientRect().top;
    const next = [...this.seen.keys()].sort((a, b) => top(a) - top(b))[0], read = this.seen.get(next);
    if (!read) return;
    this.seen.delete(next);
    this.reading = true;
    void read().finally(() => { this.reading = false; this.readSeen(); });
  }

  mountEmbedImage(file: TFile, container: HTMLElement, shown: HTMLImageElement, current: () => boolean): Promise<unknown> | undefined {
    const clearReserve = () => {
      shown.classList?.remove('jxl-sizing');
      shown.style?.removeProperty('--jxl-w');
      shown.style?.removeProperty('--jxl-ratio');
    };
    const reserve = (d: {width: number; height: number}) => {
      if (!current() || d.width <= 0 || d.height <= 0) return;
      shown.style?.setProperty('--jxl-w', `${d.width}px`);
      shown.style?.setProperty('--jxl-ratio', `${d.width} / ${d.height}`);
      shown.classList?.add('jxl-sizing');
    };
    shown.addEventListener('load', clearReserve, {once: true});
    const renderFailure = (e: unknown) => {
      clearReserve();
      if (!current()) return;
      if (typeof container.empty === 'function') container.empty();
      else container.replaceChildren?.();
      if (typeof container.createSpan === 'function') container.createSpan({text: failureText(e), cls: 'jxl-error'});
      else {
        const doc = typeof activeDocument !== 'undefined' ? activeDocument : document;
        const span = doc.createElement('span');
        span.className = 'jxl-error';
        span.textContent = failureText(e);
        container.append(span);
      }
    };
    const decoded = () => {
      if (!current()) return;
      return this.decodedUrl(file, u => { if (current()) shown.src = u; return current(); }, reserve).then(u => { if (current()) shown.src = u; }, renderFailure);
    };
    shown.onerror = () => { if (!current()) return; shown.onerror = null; void decoded(); };
    const read = () => this.url(file, u => { if (current()) shown.src = u; return current(); }, reserve).then(u => { if (current()) shown.src = u; }, () => void decoded());
    if (!isHeicExt(file.extension) || this.cache.has(keyOf(file))) { void read(); return undefined; }
    if (container.closest('.print')) return read().then(() => shown.decode().catch(() => undefined));
    this.whenSeen(shown, read);
    return undefined;
  }

  private sizeInNoteText(root: HTMLElement, el: HTMLElement, src: string, noteText?: string): Size | null {
    if (!noteText) return null;
    const drawn = [...root.querySelectorAll<HTMLElement>('.internal-embed[src]')].filter(e => isShown(e.getAttribute('src') ?? ''));
    const written = embedsInText(noteText);
    const i = drawn.indexOf(el);
    if (i < 0 || drawn.length !== written.length) return null;
    const name = (t: string) => t.split('/').pop()!.toLowerCase();
    return name(written[i].target) === name(src) ? written[i].size : null;
  }

  hydrate(root: HTMLElement, sourcePath: string, noteText?: string): Promise<unknown> | undefined {
    if (!this.active) return undefined;
    const printed: Promise<unknown>[] = [];
    root.querySelectorAll<HTMLElement>('.internal-embed[src]').forEach(el => {
      const src = (el.getAttribute('src') ?? '').split('#')[0];
      if (!isShown(src)) return;
      const file = resolveFileInVault(this.app, src, sourcePath);
      if (!file) return;
      const attrs: EmbedAttrs = {alt: el.getAttribute('alt'), width: el.getAttribute('width'), height: el.getAttribute('height')};
      const prev: EmbedAttrs | null = el.dataset.jxlAttrs ? JSON.parse(el.dataset.jxlAttrs) as EmbedAttrs : null;
      let img = el.dataset.jxl ? el.querySelector('img') : null;
      let size = this.sizeInNoteText(root, el, src, noteText) ?? embedSizeNow(img ? prev : null, attrs, el.dataset.jxlSize ? JSON.parse(el.dataset.jxlSize) as Size : undefined);
      if (!img && !size.width) size = embedSizeInNote(this.app.metadataCache.getCache(sourcePath)?.embeds, link => resolveFileInVault(this.app, link, sourcePath)?.path === file.path);
      el.dataset.jxlAttrs = JSON.stringify(attrs);
      el.dataset.jxlSize = JSON.stringify(size);
      if (img) { applySizeAttrs(img, size); return; }
      el.dataset.jxl = '1';
      el.empty();
      el.addClasses(['image-embed', 'is-loaded', 'jxl-embed']);
      img = el.createEl('img');
      applySizeAttrs(img, size);
      const shown = img;
      shown.alt = file.basename;
      const there = this.mountEmbedImage(file, el, shown, () => this.active && shown.parentNode !== null);
      if (there) printed.push(there);
    });
    return printed.length ? Promise.all(printed) : undefined;
  }

  private watched = new Map<Document, () => void>();
  private shownFor = new WeakMap<HTMLImageElement, string>();
  private watchPictures(doc: Document) {
    if (this.watched.has(doc)) return;
    this.registerDomEvent(doc, 'error', e => this.showPicture(e.target, true), true);
    const covers = new Set<HTMLElement>();
    let frame = 0;
    const cover = (el: Element) => {
      covers.add(el as HTMLElement);
      frame ||= doc.win.requestAnimationFrame(() => { frame = 0; for (const c of covers) this.fillCover(c); covers.clear(); });
    };
    const look = (node: Node) => {
      this.showPicture(node, false);
      if (node.nodeType !== 1) return;
      const el = node as Element;
      el.querySelectorAll(PICTURES).forEach(img => this.showPicture(img, false));
      if (el.classList.contains('bases-cards-cover')) cover(el);
      el.querySelectorAll('.bases-cards-cover').forEach(cover);
    };
    const observer = new MutationObserver(changes => {
      for (const c of changes) {
        if (c.type === 'childList') c.addedNodes.forEach(look);
        else if (c.attributeName === 'src') this.showPicture(c.target, false);
        else if ((c.target as Element).classList.contains('bases-cards-cover')) cover(c.target as Element);
      }
    });
    observer.observe(doc.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'style']});
    const stop = () => { observer.disconnect(); if (frame) doc.win.cancelAnimationFrame(frame); };
    this.watched.set(doc, stop);
    this.register(stop);
    look(doc.body);
  }

  private fileOfPicture(src: string): TFile | null {
    if (!isShown(src)) return null;
    try {
      const prefix = decodeURIComponent(this.app.vault.adapter.getResourcePath('').split('?')[0]).replace(/\/+$/, '');
      const clean = decodeURIComponent(src.split('?')[0]);
      return clean.startsWith(prefix + '/') ? this.app.vault.getFileByPath(normalizePath(clean.slice(prefix.length + 1))) : null;
    } catch { return null; }
  }

  private fillCover(el: HTMLElement) {
    if (!this.active || !el.isConnected || el.style.backgroundImage) return;
    const found = this.coverView(el);
    if (!found) return;
    const {view, item} = found;
    const prop = view.config?.get('image');
    const file = typeof prop === 'string' && item.entry ? this.coverFile(item.entry, prop) : null;
    const shows = () => this.active && el.isConnected && view.items?.some(i => i.coverEl === el && i.entry === item.entry);
    const show = (u: string) => { if (u && shows() && !el.style.backgroundImage.includes(u)) el.style.backgroundImage = `url("${u}")`; return Boolean(shows()); };
    if (file) this.url(file, show).then(show, () => undefined);
  }

  private coverView(el: HTMLElement) {
    type Item = {entry?: BasesEntry; coverEl?: HTMLElement};
    type View = {items?: Item[]; config?: BasesViewConfig};
    type Part = {controller?: Part; view?: View; _children?: Part[]; children?: Part[]};
    let found: {view: View; item: Item} | undefined;
    const seen = new Set<Part>();
    const visit = (part: Part | undefined) => {
      if (found || !part || seen.has(part)) return;
      seen.add(part);
      const view = (part.controller ?? part).view, item = Array.isArray(view?.items) ? view.items.find(i => i.coverEl === el) : undefined;
      if (view && item?.entry) { found = {view, item}; return; }
      for (const kids of [part._children, part.children]) if (Array.isArray(kids)) kids.forEach(visit);
    };
    const block = el.closest('.cm-preview-code-block') as {cmTile?: {widget?: Part}; cmView?: {widget?: Part}} | null;
    visit(block?.cmTile?.widget ?? block?.cmView?.widget);
    this.app.workspace.iterateAllLeaves(leaf => visit(leaf.view as unknown as Part));
    return found;
  }

  private coverFile(entry: BasesEntry, prop: string): TFile | null {
    const raw: unknown = prop.startsWith('note.') ? this.app.metadataCache.getFileCache(entry.file)?.frontmatter?.[prop.slice(5)] : entry.getValue(prop as BasesPropertyId)?.toString();
    const text = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
    const target = /^!?\[\[([^\]|]+)/.exec(text)?.[1] ?? /\]\(<?([^)>]+)>?\)$/.exec(text)?.[1] ?? text;
    const file = isShown(target) ? resolveFileInVault(this.app, target, entry.file.path) : null;
    return file && isShown(file.path) ? file : null;
  }

  private showPicture(node: EventTarget | null, failed: boolean) {
    if (!this.active || !node || (node as Node).nodeName !== 'IMG') return;
    const img = node as HTMLImageElement, src = img.getAttribute('src') ?? '';
    const seen = failed ? 'jxlFailed' : 'jxlSeen';
    if (img.dataset[seen] === src || img.dataset.jxlDecoding === src) return;
    const file = this.fileOfPicture(src);
    if (!file) return;
    img.dataset[seen] = src;
    const still = () => this.active && [src, this.shownFor.get(img)].includes(img.getAttribute('src') ?? '');
    const show: Show = u => { if (!still()) return false; this.shownFor.set(img, u); img.src = u; return img.isConnected; };
    img.dataset.jxlDecoding = src;
    const target = failed ? this.decodedUrl(file, show) : this.url(file, show);
    void target.then(u => {
      if (u && u !== this.app.vault.getResourcePath(file)) show(u);
    }).catch(() => undefined).finally(() => {
      if (img.dataset.jxlDecoding === src) delete img.dataset.jxlDecoding;
    });
  }

  private async convertNote(note: TFile) {
    const seen = new Set<string>();
    const files: TFile[] = [];
    const add = (f: TFile | null) => {
      if (f && isConvertible(f) && !seen.has(f.path)) { seen.add(f.path); files.push(f); }
    };
    for (const p of Object.keys(this.app.metadataCache.resolvedLinks[note.path] ?? {})) add(this.app.vault.getFileByPath(p));
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const text = view?.file?.path === note.path && view.editor
      ? view.editor.getValue()
      : await (typeof this.app.vault.cachedRead === 'function' ? this.app.vault.cachedRead(note) : this.app.vault.read(note)).catch(() => '');
    if (text) {
      for (const {path} of links(text)) add(resolveFileInVault(this.app, path, note.path));
    }
    if (!files.length) { new Notice('No pictures to convert in this note.'); return; }
    this.convert(files, 'Convert pictures in this note');
  }

  private keeps(): Set<Kind> {
    const {removeVideos, removeEdited, removePortrait} = this.settings;
    return new Set(([['videos', removeVideos], ['edited', removeEdited], ['portrait', removePortrait]] as const).flatMap(([kind, goes]) => goes ? [] : [kind]));
  }
  private jxlJob(): Job {
    const {quality, keepJpeg, keepRaw, exactScreenshots, largestSide, look, removeOriginals} = this.settings;
    const effort = effortOf(this.settings.effort, STILL_EFFORT);
    return {
      destExt: 'jxl', removeOriginals, keeps: this.keeps(),
      transform: async (b, ext, signal) => {
        const r = await this.engine.convert(b, ext, {mode: look, quality, effort, keepJpeg, keepRaw, exactScreenshots, largestSide, maxPixels: maxPixels()}, signal);
        return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'Not converted.'};
      },
      verify: (src, ext, out, kept, receipt) => this.engine.verifyJxl(src, ext, out, (kept ?? 'lossy') as 'pixels', receipt),
    };
  }

  private backJob(ext: 'png' | 'jpg'): Job {
    return {
      destExt: ext, removeOriginals: false,
      transform: async b => {
        try {
          if (ext === 'png') return {bytes: (await this.engine.toPng(b)).bytes};
          if (!(await this.engine.canRestoreJpeg(b))) return {bytes: null, reason: 'This file does not hold a JPEG.'};
          return {bytes: await this.engine.toJpeg(b)};
        } catch (e) { return {bytes: null, reason: message(e)}; }
      },
      verify: async (src, _e, out) => (ext === 'png' ? this.engine.verifyPng(src, out) : this.engine.verifyJpeg(out)),
    };
  }

  private busy(): boolean {
    if (this.running) new Notice('A conversion is already running.');
    return !!this.running;
  }
  private convert(files: TFile[], title: string) { if (this.active && !this.busy()) new ConvertModal(this.app, this, files, title, 'jxl').open(); }
  private back(files: TFile[], ext: 'png' | 'jpg') { if (this.active && !this.busy()) new ConvertModal(this.app, this, files, ext === 'png' ? 'Convert back to PNG' : 'Restore the original JPEG', ext).open(); }

  private running: AbortController | null = null;

  async waitForIdle(): Promise<void> {
    await this.autoChain;
    if (this.activeRun) await this.activeRun;
  }

  private isPickedExt(ext: string | null | undefined): boolean {
    const key = ext ? formatOfExt(ext) : null;
    return key !== null && Boolean(this.settings.formats[key]);
  }

  private hasSyncedCounterpart(path: string, mtime: number): boolean {
    const {dir, base, ext} = split(path);
    const jxl = this.port.stat(joinPath(dir, base, jxlEndingOf(ext)));
    return jxl !== null && Math.abs(jxl.mtime - mtime) <= 2000;
  }

  private onVaultCreate(file: unknown) {
    if (!this.active || !this.settings.convertNewFiles || !(file instanceof TFile)) return;
    const path = normalizePath(file.path);
    if (this.createdPaths.delete(path)) return;
    if (!this.isPickedExt(file.extension) || isDone(path) || this.queuedPaths.has(path)) return;
    if (this.hasSyncedCounterpart(path, file.stat.mtime)) return;
    this.queuedPaths.add(path);
    this.pendingAuto.push(path);
    if (this.autoScheduled) return;
    this.autoScheduled = true;
    void Promise.resolve().then(() => {
      this.autoScheduled = false;
      const batch = this.pendingAuto.splice(0);
      if (!batch.length) return;
      const step = () => this.runAutoBatch(batch);
      this.autoChain = this.autoChain.then(step, step).catch(() => undefined);
    });
  }

  private async settled(paths: string[]) {
    for (let seen = ''; this.active;) {
      const now = paths.map(p => { const f = this.app.vault.getFileByPath(p); return f ? `${f.stat.size} ${f.stat.mtime}` : ''; }).join();
      if (now === seen) return;
      seen = now;
      await sleep(1000);
    }
  }

  private async runAutoBatch(paths: string[]) {
    try {
      await this.settled(paths);
      while (this.activeRun && this.active) await this.activeRun.catch(() => undefined);
      if (!this.active || !this.settings.convertNewFiles) return;
      const candidates = [];
      for (const p of paths) {
        const f = this.app.vault.getFileByPath(p);
        if (!f || !this.isPickedExt(f.extension) || this.hasSyncedCounterpart(f.path, f.stat.mtime)) continue;
        candidates.push({path: f.path, size: f.stat.size, mtime: f.stat.mtime});
      }
      if (!candidates.length) return;
      const planned = plan(this.port, candidates, 'jxl');
      if (!planned.length) return;
      await this.startJobRun(this.autoJob(), planned, true);
    } finally {
      for (const p of paths) this.queuedPaths.delete(p);
    }
  }

  private async readVideoFrames(blob: File, opts: {signal?: AbortSignal; start?: number; end?: number; width?: number; height?: number; longSide?: number; budget: number}) {
    const reader = createMediabunnyReader(Mediabunny);
    try {
      return await reader.read(blob, opts, videoPlan);
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      return await readVideo(blob, opts);
    }
  }

  private async wholeVideo(input: Uint8Array, ext: string, o: Pick<Settings, 'quality' | 'largestSide' | 'effort'>, signal?: AbortSignal): Promise<{expected: Expected; out: Transformed}> {
    const blob = new File([toBuffer(input)], `clip.${ext.toLowerCase()}`, {type: videoMime(ext)});
    const {width, height, frames, cut, sound} = await this.readVideoFrames(blob, {signal, ...(o.largestSide > 0 ? {longSide: o.largestSide} : {}), budget: FRAME_PIXELS});
    const expected = expectedOf(width, height, frames);
    if (cut) return {expected, out: {bytes: null, reason: 'Too long to keep whole as JPEG XL.'}};
    const r = await this.engine.encodeVideo({width, height, loops: 0, frames}, {quality: o.quality, effort: effortOf(o.effort, EFFORT), maxPixels: maxPixels()}, signal);
    frames.length = 0;
    if (!r.bytes) return {expected, out: {bytes: null, reason: r.reason ?? 'Not converted.'}};
    if (r.bytes.length >= input.length) return {expected, out: {bytes: null, reason: 'No smaller.'}};
    return {expected, out: {bytes: r.bytes, kept: r.kept, receipt: r.receipt, sound}};
  }

  private autoJob(): Job {
    const imgJob = this.jxlJob();
    const {quality, largestSide, effort} = this.settings;
    let expected: Expected = {width: 0, height: 0, frames: 1, seconds: 0};
    return {
      ...imgJob,
      transform: async (b, ext, signal) => {
        if (!isVideoExt(ext)) return imgJob.transform(b, ext, signal);
        const r = await this.wholeVideo(b, ext, {quality, largestSide, effort}, signal);
        expected = r.expected;
        return r.out;
      },
      verify: (src, ext, out, kept, receipt) => isVideoExt(ext) ? this.engine.verifyVideoJxl(out, expected) : imgJob.verify(src, ext, out, kept, receipt),
    };
  }

  private videoJob(fileName: string, choice: VideoTrimChoice): Job {
    const {quality} = this.settings;
    const effort = effortOf(this.settings.effort, EFFORT);
    let expected: Expected = {width: choice.width, height: choice.height, frames: 1, seconds: 0};
    return {
      destExt: 'jxl', removeOriginals: false,
      transform: async (b, ext, signal) => {
        const blob = new File([toBuffer(b)], fileName, {type: videoMime(ext)});
        const read = await this.readVideoFrames(blob, {
          signal,
          start: choice.start,
          end: choice.end,
          width: choice.width,
          height: choice.height,
          budget: FRAME_PIXELS,
        });
        expected = expectedOf(read.width, read.height, read.frames);
        const r = await this.engine.encodeVideo(
          {width: read.width, height: read.height, loops: 0, frames: read.frames},
          {quality, effort, maxPixels: maxPixels()},
          signal,
        );
        read.frames.length = 0;
        return r.bytes ? {bytes: r.bytes, kept: r.kept, receipt: r.receipt} : {bytes: null, reason: r.reason ?? 'Not converted.'};
      },
      verify: (_src, _ext, out) => this.engine.verifyVideoJxl(out, expected),
    };
  }

  private async convertVideo(file: TFile) {
    if (!this.active || this.busy()) return;
    let choice: VideoTrimChoice | null;
    try {
      const input = await this.port.read(file.path);
      if (!this.active) return;
      const blob = new File([toBuffer(input)], file.name, {type: videoMime(file.extension)});
      choice = await openVideoTrim(blob, {
        document: activeDocument,
        container: activeDocument.body,
        mediabunny: Mediabunny,
        credit: {prefix: 'powered by ', label: 'shrinker.video', href: 'https://shrinker.video'},
        onReady: handle => { this.trimClose = () => handle.sheet.close('dismiss'); },
      });
    } catch (e) {
      if (this.active) new Notice(`Can't open this video. ${message(e)}`);
      return;
    } finally {
      this.trimClose = null;
    }
    if (!choice || !this.active || this.busy()) return;
    const planned = plan(this.port, [{path: file.path, size: file.stat.size, mtime: file.stat.mtime}], 'jxl');
    void this.startJobRun(this.videoJob(file.name, choice), planned);
  }

  startRun(kind: 'jxl' | 'png' | 'jpg', planned: ReturnType<typeof plan>, passed = 0) {
    void this.startJobRun(this.job(kind), planned, false, passed);
  }

  private startJobRun(jobToRun: Job, planned: ReturnType<typeof plan>, auto = false, passed = 0): Promise<void> {
    if (!this.active) return Promise.resolve();
    const controller = new AbortController();
    const multi = planned.length > 1;
    let notice: Notice;
    let text: HTMLElement;
    let bar: HTMLProgressElement;
    try {
      const box = createFragment();
      const wrap = box.createDiv({cls: 'jxl-progress-notice'});
      const top = wrap.createDiv({cls: 'jxl-progress-top'});
      text = top.createSpan({text: `Converting 1 of ${planned.length}`});
      const cancel = top.createEl('button', {cls: 'jxl-cancel', text: 'Cancel'});
      bar = wrap.createEl('progress', {cls: 'jxl-progress', attr: multi ? {max: String(planned.length), value: '0'} : {max: '1'}});
      cancel.addEventListener('click', e => { e.stopPropagation(); controller.abort(); if (this.active) text.textContent = 'Canceling…'; });
      notice = new Notice(box, 0);
    } catch (e) {
      this.running = null;
      throw e;
    }
    this.running = controller;
    const run = (async () => {
      let results: Outcome[], saved = Date.now();
      try {
        results = await runBatch(this.port, jobToRun, planned, controller.signal, async (i, _path, done) => {
          if (Date.now() - saved > 15_000) { saved = Date.now(); await this.remember(done); }
          if (!controller.signal.aborted) {
            text.textContent = `Converting ${i + 1} of ${planned.length}`;
            if (multi) bar.value = i;
          }
        });
      } finally {
        this.running = null;
        notice.hide();
      }
      if (auto && !controller.signal.aborted && !results.some(r => r.status === 'done')) return;
      await this.finish(results, controller.signal.aborted, passed, jobToRun);
    })().finally(() => {
      if (this.activeRun === run) this.activeRun = null;
    });
    this.activeRun = run;
    return run;
  }

  job(kind: 'jxl' | 'png' | 'jpg'): Job { return kind === 'jxl' ? this.jxlJob() : this.backJob(kind); }

  private async remember(results: Outcome[]) {
    const journal = journalOf(results);
    if (!journal.length) return;
    this.settings.lastRun = journal;
    await this.saveSettings().catch(() => undefined);
  }

  async finish(results: Outcome[], canceled: boolean, passed = 0, job?: Job) {
    await this.remember(results);
    const done = results.filter((r): r is Extract<Outcome, {status: 'done'}> => r.status === 'done');
    const left = results.length - done.length + passed, kept = job?.removeOriginals ? done.filter(r => !r.removed && !r.chosen).length : 0;
    const before = done.reduce((s, r) => s + r.before, 0), after = done.reduce((s, r) => s + r.after, 0);
    const saved = before > 0 ? Math.round((1 - after / before) * 100) : 0;
    const text = done.length
      ? `Converted ${pictures(done.length)}, ${fmt(before)} to ${fmt(after)}${saved > 0 ? ` (${saved}% smaller)` : ''}`
      : results.length ? 'Nothing was converted' : 'No pictures to convert';
    const why = results.find(r => r.status === 'skipped');
    if (!this.active) return;
    const more = [
      left && !canceled ? `${left} left as they were.` : '',
      kept ? `${kept} original${kept === 1 ? '' : 's'} kept.` : '',
      !done.length && !canceled && why?.status === 'skipped' ? why.reason : '',
    ].filter(Boolean);
    new Notice([canceled ? 'Canceled.' : '', more.length || !done.length ? `${text}.` : text, ...more].filter(Boolean).join(' '), 8000);
  }

  private async undo() {
    if (this.busy()) return;
    const journal = this.settings.lastRun;
    const out = await undoRun(this.port, journal, async e => this.engine.remake(split(e.src).ext, await this.port.read(e.dest), e.kept));
    this.settings.lastRun = out.held;
    await this.saveSettings();
    if (!this.active) return;
    new Notice(out.left.length ? `Undid ${pictures(out.undone)}. ${out.left.length} left as they are: ${out.left[0].reason}` : `Undid ${pictures(out.undone)}.`, 10000);
  }

  private paste(evt: ClipboardEvent | DragEvent, list: FileList | null | undefined, editor: Editor, info: MarkdownView | MarkdownFileInfo) {
    if (!this.active || !this.settings.convertOnImport || evt.defaultPrevented || !list?.length) return;
    const all = [...list];
    if (!all.every(f => importExt(f) !== null) || !all.some(f => this.isPickedExt(importExt(f)))) return;
    evt.preventDefault();
    void this.importAll(all, editor, editor.getCursor(), info.file?.path ?? '');
  }

  private async importAll(files: File[], editor: Editor, at: {line: number; ch: number}, sourcePath: string) {
    if (!this.active) return;
    const links: string[] = [];
    const notes: string[] = [];
    const working = new Notice(files.length > 1 ? `Converting ${files.length} pictures…` : 'Converting…', 0);
    try {
    for (const f of files) {
      if (!this.active) break;
      try { const r = await this.importOne(f, sourcePath); links.push(r.link); if (r.note) notes.push(r.note); }
      catch (e) { if (this.active) new Notice(`Not saved. ${message(e)}`); }
    }
    } finally { working.hide(); }
    if (!this.active) return;
    if (links.length) editor.replaceRange(links.join('\n'), at);
    if (notes.length) new Notice(notes.join(' '), 8000);
  }

  private async importOne(f: File, sourcePath: string): Promise<{link: string; note: string}> {
    const input = new Uint8Array(await f.arrayBuffer());
    this.lifetime.signal.throwIfAborted();
    const ext = importExt(f)!;
    const d = new Date(), p2 = (n: number) => String(n).padStart(2, '0');
    const own = f.name && !/^(?:image|video)\.\w+$/i.test(f.name) ? split(f.name).base : '';
    const noteName = this.settings.nameAfterNote && sourcePath ? split(sourcePath.split('/').pop()!).base.replace(/[\p{Cc}\\/:*?"<>|#[\]^]/gu, '').trim().replace(/[. ]+$/, '') : '';
    const kindWord = isVideoExt(ext) ? 'Pasted video' : 'Pasted image';
    const base = own || noteName || `${kindWord} ${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    let bytes: Uint8Array = input, outExt = ext, note = '';
    if (this.isPickedExt(ext)) {
      const job = this.autoJob();
      const why = await (async () => {
        const out = await job.transform(input, ext, this.lifetime.signal);
        if (!out.bytes) return out.reason === 'No smaller.' ? null : out.reason;
        const check = await job.verify(input, ext, out.bytes, out.kept, out.receipt);
        if (!check.ok) return check.reason;
        if (mayReplace(input, out.kept, check)) { bytes = out.bytes; outExt = jxlEndingOf(ext); }
        return '';
      })().catch(message);
      this.lifetime.signal.throwIfAborted();
      note = outExt !== ext ? `Saved as JPEG XL, ${fmt(input.length)} to ${fmt(bytes.length)}.` : why === null ? '' : `Saved as ${ext.toUpperCase()}. ${why}`.trim();
    }
    this.lifetime.signal.throwIfAborted();
    const path = await this.app.fileManager.getAvailablePathForAttachment(`${base}.${outExt}`, sourcePath);
    this.lifetime.signal.throwIfAborted();
    const cleanPath = normalizePath(path);
    const opts = typeof f.lastModified === 'number' && f.lastModified > 0 ? {mtime: f.lastModified} : undefined;
    this.createdPaths.add(cleanPath);
    let file: TFile;
    try {
      file = await createWhole(this.app, path, bytes, opts);
    } catch (e) {
      this.createdPaths.delete(cleanPath);
      throw e;
    }
    this.lifetime.signal.throwIfAborted();
    let link = this.app.fileManager.generateMarkdownLink(file, sourcePath);
    if (!isRawExt(ext) && !link.startsWith('!')) link = '!' + link;
    return {link, note};
  }
}

class ConvertModal extends Modal {
  private controller = new AbortController();
  private started = false;
  private passed = 0;
  constructor(app: App, private plugin: JxlPlugin, private files: TFile[], private title: string, private kind: 'jxl' | 'png' | 'jpg') { super(app); }

  onOpen() {
    if (!this.plugin.active) return;
    this.setTitle(this.title);
    this.contentEl.createDiv({cls: 'jxl-checking', text: 'Checking pictures…'});
    void this.dry();
  }

  private async dry() {
    const {contentEl} = this;
    if (!this.plugin.active || this.controller.signal.aborted) return;
    const {port, engine} = this.plugin;
    const {look: mode, quality, keepJpeg, keepRaw, exactScreenshots, largestSide} = this.plugin.settings;
    const lossless = (quality ?? __OBSIDIAN_DEFAULTS__.fidelity.quality) >= 100;
    const all = this.files.map(f => ({path: f.path, size: f.stat.size, mtime: f.stat.mtime}));
    const {todo, done} = this.files.length > 1 ? pending(port, all, this.kind) : {todo: all, done: 0};
    const items = plan(port, todo, this.kind);
    let before = 0, after = 0, reason = '';
    const rows: {src: string; dest: string; size: number; look: string}[] = [];
    try {
      for (const it of items) {
        if (!this.plugin.active || this.controller.signal.aborted) return;
        let look = '', guess = 1;
        if (this.kind === 'jxl') {
          const a = await engine.analyze(await port.read(it.src.path), split(it.src.path).ext, this.controller.signal).catch(() => null);
          if (!this.plugin.active || this.controller.signal.aborted) return;
          if (!a) continue;
          if (a.kind === 'lossy-webp' || a.kind === 'separate-apng') {
            reason ||= a.kind === 'lossy-webp' ? 'Already saved with loss.' : 'An animation with a separate first picture.';
            continue;
          }
          const eff = mode === 'auto' ? a.look : mode;
          look = a.kind === 'still' ? eff : a.kind;
          guess = a.kind === 'jpeg' ? KEEPS[lossless || keepJpeg ? 'jpeg' : 'jpeg-quality']
            : a.kind === 'heic' ? KEEPS.heic
            : a.kind === 'raw' ? KEEPS[lossless || keepRaw ? 'raw' : 'raw-quality']
            : a.kind === 'gif' || a.kind === 'animation' ? KEEPS.gif
            : eff === 'photo' ? KEEPS[lossless ? 'png-photo-lossless' : 'png-photo']
            : KEEPS[lossless || exactScreenshots ? 'png-screenshot-lossless' : 'png-screenshot'];
          const longest = Math.max(a.width, a.height);
          if (largestSide > 0 && longest > largestSide && !(eff === 'screenshot' && exactScreenshots) && (a.kind === 'jpeg' || a.kind === 'heic' || a.kind === 'still')) guess *= (largestSide / longest) ** 2;
        } else if (this.kind === 'jpg') {
          const ok = await engine.canRestoreJpeg(await port.read(it.src.path)).catch(() => false);
          if (!this.plugin.active || this.controller.signal.aborted) return;
          if (!ok) { reason ||= 'This file does not hold a JPEG.'; continue; }
        }
        before += it.src.size; after += it.src.size * Math.min(1, guess);
        rows.push({src: it.src.path, dest: it.dest, size: it.src.size, look});
      }
    } catch { return; }
    if (!this.plugin.active || this.controller.signal.aborted) return;
    contentEl.empty();
    const head = contentEl.createDiv({cls: 'jxl-summary'});
    if (!rows.length) {
      head.createDiv({cls: 'jxl-summary-sizes', text: 'No pictures to convert'});
      if (reason) head.createDiv({cls: 'jxl-summary-caption', text: reason});
    } else if (this.kind === 'jxl') {
      const sizes = head.createDiv({cls: 'jxl-summary-sizes'});
      sizes.createSpan({text: fmt(before)});
      sizes.createSpan({cls: 'jxl-summary-arrow', text: '→'});
      sizes.createSpan({cls: 'jxl-summary-after', text: `about ${fmt(after)}`});
      const saved = before > 0 ? Math.round((1 - after / before) * 100) : 0;
      head.createDiv({cls: 'jxl-summary-caption', text: [pictures(rows.length), saved > 0 ? `${saved}% smaller` : ''].filter(Boolean).join(' · ')});
    } else head.createDiv({cls: 'jxl-summary-sizes', text: `${pictures(rows.length)} to ${this.kind === 'png' ? 'PNG' : 'JPEG'}`});
    if (done) head.createDiv({cls: 'jxl-summary-caption', text: `${done} already converted`});
    if (rows.length) {
      const list = contentEl.createDiv({cls: 'jxl-list'});
      for (const r of rows.slice(0, 200)) {
        const line = list.createDiv({cls: 'jxl-row'});
        setIcon(line.createSpan({cls: 'jxl-row-icon'}), 'image');
        const name = line.createDiv({cls: 'jxl-row-name'});
        const {dir, base} = (({path}) => { const i = path.lastIndexOf('/'); return {dir: i < 0 ? '' : path.slice(0, i), base: path.slice(i + 1)}; })({path: r.dest});
        name.createSpan({text: base});
        if (dir) name.createSpan({cls: 'jxl-row-folder', text: dir});
        line.createSpan({text: [fmt(r.size), r.look].filter(Boolean).join(' · '), cls: 'jxl-row-size'});
      }
      if (rows.length > 200) list.createDiv({text: `and ${rows.length - 200} more`, cls: 'jxl-row jxl-row-more'});
    }
    contentEl.createDiv({
      text: [this.plugin.settings.removeOriginals && this.kind === 'jxl' ? 'Originals go to the trash once their links are updated.' : 'Originals stay where they are.',
        this.kind === 'jxl' ? 'Other devices need this plugin to show JPEG XL.' : ''].filter(Boolean).join(' '),
      cls: 'setting-item-description jxl-note',
    });
    const planned = items.filter(i => rows.some(r => r.src === i.src.path));
    this.passed = items.length - planned.length;
    const buttons = contentEl.createDiv({cls: 'modal-button-container'});
    new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
    new ButtonComponent(buttons).setButtonText(rows.length > 1 ? `Convert ${rows.length} pictures` : 'Convert').setCta().setDisabled(!rows.length).onClick(() => this.run(planned));
  }

  private run(planned: ReturnType<typeof plan>) {
    if (!this.plugin.active || this.controller.signal.aborted) return;
    this.started = true;
    this.close();
    this.plugin.startRun(this.kind, planned, this.passed);
  }

  onClose() { if (!this.started) this.controller.abort(); this.contentEl.empty(); }
}

const VIDEO_SHRINKER = 'obsidian://show-plugin?id=video-shrinker';

class SlowEffortModal extends Modal {
  private confirmed = false;
  constructor(app: App, private finish: (ok: boolean) => void) { super(app); }
  onOpen() {
    this.setTitle(`Effort ${STILL_EFFORT.slow}`);
    this.contentEl.createEl('p', {text: SLOW_WORDS});
    const buttons = this.contentEl.createDiv({cls: 'modal-button-container'});
    new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
    new ButtonComponent(buttons).setButtonText(`Use effort ${STILL_EFFORT.slow}`).setCta().onClick(() => {
      this.confirmed = true;
      this.close();
    });
  }
  onClose() {
    this.contentEl.empty();
    this.finish(this.confirmed);
  }
}

class JxlSettingTab extends PluginSettingTab {
  private feedbackKind = 'bug';
  private feedbackText = '';
  private formatsRowEl: HTMLElement | null = null;
  constructor(app: App, private plugin: JxlPlugin) { super(app, plugin); }

  private syncFormatsQuiet() {
    this.formatsRowEl?.classList.toggle('is-quiet', !this.plugin.settings.convertOnImport && !this.plugin.settings.convertNewFiles);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const lossy = () => Number(this.getControlValue('quality')) < 100;
    return [
      {type: 'group', items: [
        {name: 'Convert pasted and dropped files', desc: 'Files pasted or dropped into a note are saved as JPEG XL.',
          aliases: ['paste', 'drop', 'import'], control: {type: 'toggle', key: 'convertOnImport'}},
        {name: 'Convert new files in the vault',
          aliases: ['automatic', 'vault', 'watch', 'folder'], control: {type: 'toggle', key: 'convertNewFiles'}},
        {name: 'Formats',
          aliases: ['format', 'images', 'videos', 'png', 'jpeg', 'jpg', 'webp', 'gif', 'heic', 'heif', 'raw', 'dng', 'mp4', 'mov', 'webm', 'mkv'],
          render: setting => {
            setting.setName('Formats');
            setting.settingEl.addClass('jxl-sub-setting', 'jxl-formats-setting');
            this.formatsRowEl = setting.settingEl;
            this.syncFormatsQuiet();
            const groupsEl = setting.controlEl.createDiv({cls: 'jxl-format-groups'});
            for (const group of FORMAT_GROUPS) {
              const groupEl = groupsEl.createDiv({cls: 'jxl-format-group'});
              groupEl.createSpan({cls: 'jxl-format-group-label', text: group.label});
              const badgesEl = groupEl.createDiv({cls: 'jxl-format-badges', attr: {role: 'group', 'aria-label': group.label}});
              for (const item of group.items) {
                const on = Boolean(this.plugin.settings.formats[item.key]);
                const btn = badgesEl.createEl('button', {
                  cls: on ? 'jxl-format-badge is-active' : 'jxl-format-badge',
                  text: item.label,
                  attr: {type: 'button', 'data-format': item.key, 'aria-pressed': String(on)},
                });
                btn.addEventListener('click', () => {
                  const next = !this.plugin.settings.formats[item.key];
                  this.plugin.settings.formats[item.key] = next;
                  btn.classList.toggle('is-active', next);
                  btn.setAttribute('aria-pressed', String(next));
                  void this.plugin.saveSettings();
                });
              }
            }
          }},
        {name: 'Name after the note', aliases: ['rename', 'name', 'paste'],
          render: setting => {
            setting.setName('Name after the note');
            setting.settingEl.addClass('jxl-sub-setting');
            setting.addToggle(t => t.setValue(this.plugin.settings.nameAfterNote).onChange(async v => {
              this.plugin.settings.nameAfterNote = v;
              await this.plugin.saveSettings();
            }));
          }},
        {name: 'Remove originals', desc: 'After conversion, verification and link updating, move original to trash. Off: originals kept.',
          aliases: ['trash', 'delete'], control: {type: 'toggle', key: 'removeOriginals'}},
        ...([['removeEdited', 'Edited photos'], ['removePortrait', 'Portrait photos'], ['removeVideos', 'Videos']] as const).map(([key, name]) => ({
          name, aliases: ['trash', 'delete'], visible: () => this.plugin.settings.removeOriginals,
          render: (setting: Setting) => {
            setting.setName(name);
            setting.settingEl.addClass('jxl-sub-setting');
            setting.addToggle(t => t.setValue(this.plugin.settings[key]).onChange(async v => {
              this.plugin.settings[key] = v;
              await this.plugin.saveSettings();
            }));
          }})),
        {name: 'Quality', desc: 'Text in screenshots is always kept exact.',
          control: {type: 'dropdown', key: 'quality', options: {'85': 'High', '90': 'Very high', '100': 'Lossless'}}},
        {name: NAMES.keep, visible: lossy},
        ...([['keepJpeg', NAMES.jpeg, 'JPEGs can be restored from the converted JXL without keeping the original.'], ['keepRaw', NAMES.raw, ''], ['exactScreenshots', NAMES.screenshots, '']] as const).map(([key, name, desc]) => ({
          name, ...(desc && {desc}), aliases: ['lossless', 'exact'], visible: lossy,
          render: (setting: Setting) => {
            setting.setName(name).setDesc(desc);
            setting.settingEl.addClass('jxl-sub-setting');
            setting.addToggle(t => t.setValue(this.plugin.settings[key]).onChange(async v => {
              this.plugin.settings[key] = v;
              await this.plugin.saveSettings();
            }));
          }})),
        {name: 'Effort', aliases: ['fast', 'small'],
          render: setting => {
            setting.setName('Effort');
            setting.settingEl.addClass('jxl-effort');
            let current = effortOf(this.plugin.settings.effort, STILL_EFFORT);
            let asking = false;
            const span = STILL_EFFORT.max - STILL_EFFORT.min;
            const pct = (n: number) => `${((n - STILL_EFFORT.min) / span) * 100}%`;
            setting.addSlider(s => {
              s.setLimits(STILL_EFFORT.min, STILL_EFFORT.max, 1);
              s.setInstant(false);
              s.setValue(current);
              const el = s.sliderEl;
              el.addClass('jxl-effort-slider');
              el.setAttribute('aria-label', 'Effort');
              el.style.setProperty('--jxl-effort-long', pct(STILL_EFFORT.long - 1));
              el.style.setProperty('--jxl-effort-slow', pct(STILL_EFFORT.slow - 1));
              const end = (text: string) => {
                const label = el.ownerDocument.createElement('span');
                label.className = 'jxl-effort-end';
                label.textContent = text;
                return label;
              };
              el.before(end('Fast'));
              el.after(end('Small'));
              const paint = (n: number) => {
                el.style.setProperty('--jxl-effort-pct', pct(n));
                setting.settingEl.classList.toggle('jxl-effort--long', n === STILL_EFFORT.long);
                setting.settingEl.classList.toggle('jxl-effort--slow', n === STILL_EFFORT.slow);
                el.setAttribute('aria-valuetext', `Effort ${n}`);
              };
              paint(current);
              el.addEventListener('input', () => paint(effortOf(el.value, STILL_EFFORT)));
              s.onChange(async raw => {
                const chosen = effortOf(raw, STILL_EFFORT);
                paint(chosen);
                if (chosen === current) return;
                if (chosen === STILL_EFFORT.slow) {
                  if (asking) return;
                  asking = true;
                  const yes = await new Promise<boolean>(resolve => new SlowEffortModal(this.app, resolve).open());
                  asking = false;
                  if (!this.plugin.active) return;
                  if (!yes) {
                    s.setValue(current);
                    paint(current);
                    return;
                  }
                }
                current = chosen;
                this.plugin.settings.effort = chosen;
                await this.plugin.saveSettings();
              });
            });
          }},
        {name: 'You can test effort level and quality settings on rapier.website/jxl', aliases: ['test', 'try'],
          render: setting => {
            setting.settingEl.addClass('jxl-sub-setting', 'jxl-effort-note');
            setting.setName('');
            setting.descEl.appendText('You can test effort level and quality settings on ');
            setting.descEl.createEl('a', {text: 'rapier.website/jxl', href: 'https://rapier.website/jxl'});
          }},
        {type: 'page', name: 'Advanced', items: [
          {name: 'Largest side', desc: 'Bigger pictures are scaled down to fit when converted. Smaller ones are never enlarged.',
            aliases: ['resize', 'size', 'scale', 'width', 'height'],
            control: {type: 'dropdown', key: 'largestSide', options: {'0': 'Original', '3840': '3840 px', '2560': '2560 px', '1920': '1920 px', '1280': '1280 px'}}},
          {name: 'Treat pictures as', desc: 'Automatic looks at the colors in each picture.',
            control: {type: 'dropdown', key: 'look', options: {auto: 'Automatic', screenshot: 'Screenshots', photo: 'Photographs'}}},
        ]},
      ]},
      {type: 'group', heading: 'Videos', items: [
        {name: 'Video Shrinker', desc: 'Compress & convert any video into formats which make the smallest files like AV1, H.265 & VP9. Free, offline, no ads. Trim quickly without re-encoding the video. Edit metadata. Automatic vault options',
          action: () => { window.open(VIDEO_SHRINKER); }},
      ]},
      {type: 'group', heading: W.title, items: [
        {name: W.ask, control: {type: 'dropdown', key: 'feedbackKind', options: {bug: W.bug, idea: W.idea, other: W.other}}},
        {name: 'Message', render: setting => {
          setting.setName('Message').addTextArea(t => {
            t.inputEl.addClass('jxl-feedback-text');
            t.inputEl.rows = 4;
            t.setPlaceholder(W.hint).setValue(this.feedbackText).onChange(v => { void this.setControlValue('feedbackText', v); });
          });
        }},
        {name: W.report, desc: W.help, render: setting => {
          setting.setName(W.report).setDesc(W.help).addButton(b => b.setButtonText(W.report).onClick(() => {
            try { window.open(reportLink(this.feedbackKind, this.feedbackText, this.plugin.manifest.version)); } catch (e) { new Notice(message(e)); }
          }));
        }},
        {name: W.note, render: setting => {
          const [lead] = W.note.split('github.com/jackskip22');
          setting.settingEl.addClass('jxl-sub-setting', 'jxl-effort-note');
          setting.setName('');
          setting.descEl.append(lead);
          const link = setting.descEl.createEl('a', {text: 'github.com/jackskip22', href: 'https://github.com/jackskip22',
            attr: {href: 'https://github.com/jackskip22', target: '_blank', rel: 'noopener noreferrer'}});
          link.addEventListener('click', event => { event.preventDefault(); window.open('https://github.com/jackskip22'); });
        }},
      ]},
    ];
  }

  getControlValue(key: string): unknown {
    if (key === 'feedbackKind') return this.feedbackKind;
    if (key === 'feedbackText') return this.feedbackText;
    if (key === 'quality') {
      const quality = this.plugin.settings.quality ?? __OBSIDIAN_DEFAULTS__.fidelity.quality;
      return quality > 90 && quality < 100 ? '90' : String(quality);
    }
    if (key === 'largestSide') return String(this.plugin.settings.largestSide ?? 0);
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === 'feedbackKind') { this.feedbackKind = String(value); return; }
    if (key === 'feedbackText') { this.feedbackText = String(value); return; }
    (this.plugin.settings as unknown as Record<string, unknown>)[key] = key === 'quality' || key === 'largestSide' ? Number(value) : value;
    if (key === 'convertOnImport' || key === 'convertNewFiles') this.syncFormatsQuiet();
    if (key === 'quality' || key === 'removeOriginals') this.refreshDomState();
    await this.plugin.saveSettings();
  }
}
