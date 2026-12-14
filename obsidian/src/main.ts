import {
  App, ButtonComponent, Editor, FileView, MarkdownFileInfo, MarkdownView, Menu, Modal, Notice, Platform, Plugin, PluginSettingTab, setIcon,
  type BasesEntry, type BasesPropertyId, type BasesViewConfig, type SettingDefinitionItem, TFile, TFolder, WorkspaceLeaf, editorInfoField, editorLivePreviewField, normalizePath,
} from 'obsidian';
import {Prec, RangeSetBuilder, StateField, type EditorState, type Extension, type Transaction} from '@codemirror/state';
import {Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType} from '@codemirror/view';
import {Engine} from './core/client.js';
import {ANIMATION_KEEP_BYTES, ANIMATION_KEEP_BYTES_MOBILE, maxPixelsFor, type Mode, type Part} from './core/engine.js';
import {LiveFrames, type Show} from './live.js';
import {embedSizeInNote, embedSizeNow, embedsInText, type EmbedAttrs, type Size} from './core/text.js';
import {countLinks, decodeLink, linkAtOffset, nonNoteMentionsFile, resolveVaultLink} from './core/links.js';
import {bytes as fmt, IMAGE_EXTENSIONS, isVideoExt, pictures} from './core/format.js';
import {openVideoTrim, type VideoTrimChoice} from '../family/video-trim.mjs';
import {createMediabunnyReader} from '../jxl/mediabunny-reader.mjs';
import {FRAME_PIXELS, readVideo, videoPlan} from '../jxl/frames.mjs';
import Mediabunny from '../.test/mediabunny.cjs';
import {KEEPS} from './core/estimate.js';
import {ANIMATED_JXL, TINY_JXL} from './core/tiny.js';
import {journalOf, pending, plan, runBatch, undoRun, type BatchPort, type Job, type JournalEntry, type Outcome} from './core/batch.js';
import {split} from './core/plan.js';
import {FEEDBACK as W, reportLink} from './feedback';

declare const __OBSIDIAN_DEFAULTS__: {fidelity: {quality: number}};

interface Settings {
  convertOnImport: boolean;
  quality?: number;
  exactScreenshots: boolean;
  look: Mode;
  removeOriginals: boolean;
  lastRun: JournalEntry[];
}
const DEFAULTS: Settings = {convertOnImport: false, exactScreenshots: false, look: 'auto', removeOriginals: false, lastRun: []};

const VIEW_TYPE = 'jxl-picture';
const MOBILE_PIXELS = 40_000_000;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isConvertible = (f: TFile) => IMAGE_EXTENSIONS.includes(f.extension.toLowerCase());
const isVideo = (f: TFile) => isVideoExt(f.extension);
const videoMime = (ext: string): string => ({mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska'})[ext.toLowerCase()] ?? 'video/mp4';
const maxPixels = () => maxPixelsFor(Platform.isMobile);
const imageKind = (f: File): string | null => {
  const t = /^image\/(png|jpeg|webp|gif)$/.exec(f.type)?.[1];
  if (t) return t === 'jpeg' ? 'jpg' : t;
  const e = /\.(png|jpe?g|webp|gif)$/i.exec(f.name)?.[1]?.toLowerCase();
  return e ? (e === 'jpeg' ? 'jpg' : e) : null;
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
  return /dimension|pixel|limit|memory/i.test(m) ? 'This picture is too large to show on this device.' : `Can't show this picture. ${m}`;
}

/** Resolves a link target written inside `notePath` using `metadataCache` first and vault path rules when cold or relative. */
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

/** The core's view of the vault, over Obsidian's documented vault, file manager and metadata cache. */
class VaultPort implements BatchPort {
  constructor(private app: App) {}
  private file(path: string): TFile {
    const f = this.app.vault.getFileByPath(normalizePath(path));
    if (!f) throw new Error(`Missing file: ${path}`);
    return f;
  }
  exists(path: string) { return this.app.vault.getAbstractFileByPath(normalizePath(path)) !== null; }
  stat(path: string) { const f = this.app.vault.getFileByPath(normalizePath(path)); return f ? {size: f.stat.size, mtime: f.stat.mtime} : null; }
  async read(path: string) { return new Uint8Array(await this.app.vault.readBinary(this.file(path))); }
  // createBinary never replaces: it fails if the path is taken.
  async create(path: string, bytes: Uint8Array) { await this.app.vault.createBinary(normalizePath(path), toBuffer(bytes)); }
  private cachedReferrers(path: string): string[] {
    const target = normalizePath(path);
    const links = this.app.metadataCache.resolvedLinks ?? {};
    return Object.keys(links).filter(note => Boolean(links[note]?.[target]));
  }
  private async readCachedText(file: TFile): Promise<string> {
    return typeof this.app.vault.cachedRead === 'function' ? this.app.vault.cachedRead(file) : this.app.vault.read(file);
  }
  async noteReferrers(path: string): Promise<string[]> {
    const target = normalizePath(path);
    const hasFile = (p: string) => this.app.vault.getFileByPath(normalizePath(p)) !== null;
    const found = new Set<string>(this.cachedReferrers(target).filter(p => p.endsWith('.md') && hasFile(p)));
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const p = (leaf.view as MarkdownView).file?.path;
      if (p && hasFile(p)) found.add(p);
    }
    const mdFiles = typeof this.app.vault.getMarkdownFiles === 'function'
      ? this.app.vault.getMarkdownFiles()
      : this.app.vault.getFiles().filter(f => f.extension === 'md');
    for (const note of mdFiles) {
      if (found.has(note.path)) continue;
      try {
        const text = await this.readCachedText(note);
        if (countLinks(text, t => this.refersTo(note.path, t, target)) > 0) found.add(note.path);
      } catch {
        found.add(note.path);
      }
    }
    return [...found];
  }
  async otherReferrers(path: string): Promise<string[]> {
    const target = normalizePath(path);
    const found = new Set<string>(this.cachedReferrers(target).filter(p => !p.endsWith('.md') && this.app.vault.getFileByPath(normalizePath(p)) !== null));
    for (const f of this.app.vault.getFiles()) {
      const ext = f.extension.toLowerCase();
      if (ext !== 'canvas' && ext !== 'base') continue;
      if (found.has(f.path)) continue;
      try {
        const text = await this.readCachedText(f);
        if (nonNoteMentionsFile(text, target)) found.add(f.path);
      } catch {
        found.add(f.path);
      }
    }
    return [...found];
  }
  async processNote(path: string, change: (text: string) => string) { await this.app.vault.process(this.file(path), change); }
  async readNote(path: string) { return this.app.vault.read(this.file(path)); }
  refersTo(note: string, target: string, file: string) {
    return resolveFileInVault(this.app, target, note)?.path === normalizePath(file);
  }
  nameIsUnique(name: string) { return this.app.vault.getFiles().filter(f => f.name === name).length <= 1; }
  // The person's own trash setting, never a permanent delete chosen by this plugin.
  async trash(path: string) { await this.app.fileManager.trashFile(this.file(path)); }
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
    const failed = (e: unknown) => { if (current()) this.contentEl.createEl('p', {text: failureText(e), cls: 'jxl-error'}); };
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

/** CodeMirror 6 widget that renders a `.jxl` embed in Live Preview. An embed alone on its line is a block, as Obsidian draws
 *  one (Obsidian 1.15.1: its own block box hid an inline widget over the same text). */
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
    this.plugin.mountEmbedImage(this.file, el, img, () => this.alive && this.plugin.active);
    return el;
  }
  destroy(): void {
    this.alive = false;
  }
}

export default class JxlPlugin extends Plugin {
  settings: Settings = {...DEFAULTS};
  // One terminal lifetime owns deferred reads, display callbacks and the restartable worker.
  private readonly lifetime = new AbortController();
  engine = new Engine(this.lifetime.signal);
  get active() { return !this.lifetime.signal.aborted; }
  port!: VaultPort;
  private nativeSupport: Promise<boolean> | null = null;
  private cache = new Map<string, string>();
  private trimClose: (() => void) | null = null;

  async onload() {
    if (!this.active) return;
    const settings = (await this.loadData()) as Partial<Settings> | null;
    if (!this.active) return;
    this.settings = {...DEFAULTS, ...settings};
    this.port = new VaultPort(this.app);
    this.addSettingTab(new JxlSettingTab(this.app, this));

    // Documented: a file view for .jxl, a reading-view post-processor, and a CodeMirror 6 editor extension for Live Preview.
    this.registerView(VIEW_TYPE, leaf => new JxlView(leaf, this));
    this.registerExtensions(['jxl'], VIEW_TYPE);
    this.registerMarkdownPostProcessor((el, ctx) => this.hydrate(el, ctx.sourcePath));
    this.registerEditorExtension(this.livePreviewExtension());
    // Pictures other views draw from a vault .jxl file (a Base's cards, the properties block, other plugins), in every window.
    this.watchPictures(activeDocument);
    this.registerEvent(this.app.workspace.on('window-open', win => this.watchPictures(win.doc)));
    this.registerEvent(this.app.workspace.on('window-close', win => { this.watched.get(win.doc)?.(); this.watched.delete(win.doc); }));
    this.app.workspace.onLayoutReady(() => {
      if (!this.active) return;
      for (const leaf of this.app.workspace.getLeavesOfType('markdown')) (leaf.view as MarkdownView).previewMode?.rerender(true);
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
      checkCallback: c => { const n = this.app.workspace.getActiveFile(); if (!n || n.extension !== 'md') return false; if (!c) void this.convertNote(n); return true; },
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
    this.trimClose?.();
    activeDocument?.getElementById?.('rapier-video-trim-style')?.remove();
    this.running?.abort();
    this.engine.stop();
    for (const url of this.cache.values()) URL.revokeObjectURL(url);
    this.cache.clear();
  }

  async saveSettings() { await this.saveData(this.settings); }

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

  // ---- showing ----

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

  /** The app's own decoder where it has one. */
  async url(file: TFile, show?: Show): Promise<string> {
    this.lifetime.signal.throwIfAborted();
    const native = await this.hasNative();
    this.lifetime.signal.throwIfAborted();
    if (!native) return this.decodedUrl(file, show);
    // The app's own decoder plays an animation where it animates (checked once). Where it shows only the first frame, an
    // animation plays through the package's decoder as an animated PNG.
    if (await this.hasNativeAnimation()) return this.app.vault.getResourcePath(file);
    this.lifetime.signal.throwIfAborted();
    return (await this.animated(file)) ? this.decodedUrl(file, show) : this.app.vault.getResourcePath(file);
  }

  private nativeAnimation: Promise<boolean> | null = null;
  /** Whether this app's decoder animates JPEG XL, read once: ImageDecoder must report two frames for a two-frame probe. */
  private hasNativeAnimation(): Promise<boolean> {
    this.nativeAnimation ??= (async () => {
      try {
        if (typeof ImageDecoder !== 'undefined') {
          if (!(await ImageDecoder.isTypeSupported('image/jxl'))) return false;
          const decoder = new ImageDecoder({data: Uint8Array.from(atob(ANIMATED_JXL), c => c.charCodeAt(0)), type: 'image/jxl'});
          try { await decoder.tracks.ready; return (decoder.tracks.selectedTrack?.frameCount ?? 1) > 1; } finally { decoder.close(); }
        }
        // No ImageDecoder (an older Safari): not known to animate, so an animation plays as an animated PNG.
        return false;
      } catch { return false; }
    })();
    return this.nativeAnimation;
  }

  // A picture that takes a moment to open says so, with Obsidian's own notice. One notice serves every picture opening at once,
  // and none shows while a conversion's own notice is up (Obsidian 1.15.1 then left that one on screen after it was hidden).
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
    const key = `${file.path}:${file.stat.mtime}:${file.stat.size}`;
    const known = this.animatedKnown.get(key);
    if (known !== undefined) return known;
    const yes = await this.engine.isAnimated(new Uint8Array(await this.app.vault.readBinary(file))).catch(() => false);
    this.lifetime.signal.throwIfAborted();
    if (this.animatedKnown.size > 200) this.animatedKnown.clear();
    this.animatedKnown.set(key, yes);
    return yes;
  }

  /** An animation too long to keep: the loops after the first (all of them where it plays once, as the first showed none), each
   *  decoded again as it plays. Returns the last frame where the animation ends, '' where the picture went first. */
  private async stream(input: ArrayBuffer, live: LiveFrames, loops: number): Promise<string> {
    live.streaming = true;
    const passes = loops === 1 ? 1 : loops === 0 ? Infinity : loops - 1;
    try {
      for (let pass = 0; pass < passes && !live.over && this.active; pass++)
        await this.engine.display(new Uint8Array(input), MOBILE_PIXELS, p => live.add(p).then(() => live.over ? false : undefined), 0)
          .catch(e => { if (!live.over) throw e; });
      if (!live.over) await live.finish();
    } catch (e) { live.stop(); throw e; }
    return live.keep() ?? '';
  }

  /** The package's decoder, always available. */
  async decodedUrl(file: TFile, show?: Show): Promise<string> {
    this.lifetime.signal.throwIfAborted();
    const key = `${file.path}:${file.stat.mtime}:${file.stat.size}`;
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit; }
    const input = await this.app.vault.readBinary(file);
    this.lifetime.signal.throwIfAborted();
    const done = this.slowNotice();
    let released = false;
    const release = () => { if (!released) { released = true; done(); } };
    const live = show ? new LiveFrames(show, () => this.active) : null;
    // A frame is taken only when the one before it has been; false once nothing shows the picture, which ends the decode.
    const take = (p: Part) => { release(); loops = p.loops; return live ? live.add(p).then(() => live.over ? false : undefined) : undefined; };
    let shown, loops = 0;
    try {
      shown = await this.engine.display(new Uint8Array(input), MOBILE_PIXELS, take, Platform.isMobile ? ANIMATION_KEEP_BYTES_MOBILE : ANIMATION_KEEP_BYTES)
        .catch(e => { if (live?.over) return null; throw e; });
      release();
      // Too long to keep as one animated PNG: it plays frame by frame, each loop decoded again, and nothing is held but a few frames.
      if (live && shown?.streamed) return await this.stream(input, live, loops);
      // The first time round plays as the frames arrive. The whole animation then takes over where the last frame ends.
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
  }

  /** CodeMirror 6 editor extension for Live Preview `.jxl` embeds. */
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
      this.hydrate(view.contentDOM, sourcePath, view.state.doc.toString());
    };
    const syncPreview = ViewPlugin.fromClass(class {
      constructor(view: EditorView) { sync(view); }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet) sync(u.view);
      }
    });
    return [field, syncPreview];
  }

  mountEmbedImage(file: TFile, container: HTMLElement, shown: HTMLImageElement, current: () => boolean) {
    const renderFailure = (e: unknown) => {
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
      return this.decodedUrl(file, u => { if (current()) shown.src = u; return current(); }).then(u => { if (current()) shown.src = u; }, renderFailure);
    };
    shown.onerror = () => { if (!current()) return; shown.onerror = null; void decoded(); };
    this.url(file, u => { if (current()) shown.src = u; return current(); }).then(u => { if (current()) shown.src = u; }, () => void decoded());
  }

  private sizeInNoteText(root: HTMLElement, el: HTMLElement, src: string, noteText?: string): Size | null {
    if (!noteText) return null;
    const drawn = [...root.querySelectorAll<HTMLElement>('.internal-embed[src]')].filter(e => /\.jxl(#|$)/i.test(e.getAttribute('src') ?? ''));
    const written = embedsInText(noteText);
    const i = drawn.indexOf(el);
    if (i < 0 || drawn.length !== written.length) return null;
    const name = (t: string) => t.split('/').pop()!.toLowerCase();
    return name(written[i].target) === name(src) ? written[i].size : null;
  }

  hydrate(root: HTMLElement, sourcePath: string, noteText?: string) {
    if (!this.active) return;
    root.querySelectorAll<HTMLElement>('.internal-embed[src]').forEach(el => {
      const src = (el.getAttribute('src') ?? '').split('#')[0];
      if (!/\.jxl$/i.test(src)) return;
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
      // Current while the picture has a parent: another view may move it out of the embed and show it (Pretty Properties renders
      // a cover's link and keeps the picture), and a new render of the embed empties it.
      this.mountEmbedImage(file, el, shown, () => this.active && shown.parentNode !== null);
    });
  }

  private watched = new Map<Document, () => void>();
  private shownFor = new WeakMap<HTMLImageElement, string>();
  /** Watches a window for pictures drawn from a vault .jxl file anywhere in it, by Obsidian or another plugin, and shows each
   *  through the package's decoder where the app has none, or where the app's own decoder failed on it. */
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
      el.querySelectorAll('img[src*=".jxl" i]').forEach(img => this.showPicture(img, false));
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

  /** The vault file a picture's address names: the vault's resource address plus the file's path. */
  private fileOfPicture(src: string): TFile | null {
    if (!/\.jxl(\?|$)/i.test(src)) return null;
    try {
      const prefix = decodeURIComponent(this.app.vault.adapter.getResourcePath('').split('?')[0]).replace(/\/+$/, '');
      const clean = decodeURIComponent(src.split('?')[0]);
      return clean.startsWith(prefix + '/') ? this.app.vault.getFileByPath(normalizePath(clean.slice(prefix.length + 1))) : null;
    } catch { return null; }
  }

  /** A Base's card view draws a cover only from the picture types it knows (Obsidian 1.15.1), and leaves a .jxl cover blank. The
   *  card's note and the view's image property name the picture, which is shown here. */
  private fillCover(el: HTMLElement) {
    if (!this.active || !el.isConnected || el.style.backgroundImage) return;
    for (const leaf of this.app.workspace.getLeavesOfType('bases')) {
      const view = (leaf.view as unknown as {controller?: {view?: {items?: {entry?: BasesEntry; coverEl?: HTMLElement}[]; config?: BasesViewConfig}}}).controller?.view;
      const item = view?.items?.find(i => i.coverEl === el);
      if (!item?.entry) continue;
      const prop = view?.config?.get('image');
      const file = typeof prop === 'string' ? this.coverFile(item.entry, prop) : null;
      const shows = () => this.active && el.isConnected && view?.items?.some(i => i.coverEl === el && i.entry === item.entry);
      const show = (u: string) => { if (u && shows() && !el.style.backgroundImage.includes(u)) el.style.backgroundImage = `url("${u}")`; return Boolean(shows()); };
      if (file) this.url(file, show).then(show, () => undefined);
      return;
    }
  }

  /** The .jxl file a card's image property names: a link, a path or a Markdown link, in the note's properties or the view's value. */
  private coverFile(entry: BasesEntry, prop: string): TFile | null {
    const raw: unknown = prop.startsWith('note.') ? this.app.metadataCache.getFileCache(entry.file)?.frontmatter?.[prop.slice(5)] : entry.getValue(prop as BasesPropertyId)?.toString();
    const text = String((Array.isArray(raw) ? raw[0] : raw) ?? '').trim();
    const target = /^!?\[\[([^\]|]+)/.exec(text)?.[1] ?? /\]\(<?([^)>]+)>?\)$/.exec(text)?.[1] ?? text;
    const file = /\.jxl(#|$)/i.test(target) ? resolveFileInVault(this.app, target, entry.file.path) : null;
    return file?.extension.toLowerCase() === 'jxl' ? file : null;
  }

  private showPicture(node: EventTarget | null, failed: boolean) {
    if (!this.active || !node || (node as Node).nodeName !== 'IMG') return;
    const img = node as HTMLImageElement, src = img.getAttribute('src') ?? '';
    // Each address is looked at once as drawn and once if it fails, and decoded at most once.
    const seen = failed ? 'jxlFailed' : 'jxlSeen';
    if (img.dataset[seen] === src || img.dataset.jxlDecoding === src) return;
    const file = this.fileOfPicture(src);
    if (!file) return;
    img.dataset[seen] = src;
    // Still this picture: its address is the file's, or the decoded picture shown for it.
    const still = () => this.active && [src, this.shownFor.get(img)].includes(img.getAttribute('src') ?? '');
    const show: Show = u => { if (!still()) return false; this.shownFor.set(img, u); img.src = u; return img.isConnected; };
    void (failed ? Promise.resolve(false) : this.hasNative()).then(native => {
      if (native || !still() || img.dataset.jxlDecoding === src) return;
      img.dataset.jxlDecoding = src;
      return this.decodedUrl(file, show).then(u => { if (u) show(u); });
    }).catch(() => undefined);
  }

  // ---- converting what is there ----

  private async convertNote(note: TFile) {
    const seen = new Set<string>();
    const files: TFile[] = [];
    const add = (f: TFile | null) => {
      if (f && isConvertible(f) && !seen.has(f.path)) { seen.add(f.path); files.push(f); }
    };
    const links = this.app.metadataCache.resolvedLinks[note.path] ?? {};
    for (const p of Object.keys(links)) add(this.app.vault.getFileByPath(p));
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const text = view?.file?.path === note.path
      ? view.editor.getValue()
      : await (typeof this.app.vault.cachedRead === 'function' ? this.app.vault.cachedRead(note) : this.app.vault.read(note)).catch(() => '');
    if (text) {
      countLinks(text, target => { add(resolveFileInVault(this.app, target, note.path)); return false; });
    }
    if (!files.length) { new Notice('No pictures to convert in this note.'); return; }
    this.convert(files, 'Convert pictures in this note');
  }

  private jxlJob(): Job {
    const {quality, exactScreenshots, look, removeOriginals} = this.settings;
    return {
      destExt: 'jxl', removeOriginals,
      transform: async (b, ext, signal) => {
        const r = await this.engine.convert(b, ext, {mode: look, quality, exactScreenshots, maxPixels: maxPixels()}, signal);
        return r.bytes ? {bytes: r.bytes, kept: r.kept} : {bytes: null, reason: r.reason ?? 'Not converted.'};
      },
      verify: (src, ext, out, kept) => this.engine.verifyJxl(src, ext, out, (kept ?? 'lossy') as 'pixels'),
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

  /**
   * Runs a planned batch in the background. Progress is a notice, where Obsidian shows background work, never a modal:
   * the person keeps typing, and each note changes in one atomic step (`vault.process`), so what they type stays.
   * Clicking a notice dismisses it in Obsidian; the run goes on, and the "Cancel the conversion" command still reaches it.
   */
  private videoJob(fileName: string, choice: VideoTrimChoice): Job {
    const {quality} = this.settings;
    const reader = createMediabunnyReader(Mediabunny);
    let expected = {width: choice.width, height: choice.height, frames: 1};
    return {
      destExt: 'jxl', removeOriginals: false,
      transform: async (b, ext, signal) => {
        const blob = new File([toBuffer(b)], fileName, {type: videoMime(ext)});
        const opts = {
          signal,
          start: choice.start,
          end: choice.end,
          width: choice.width,
          height: choice.height,
          budget: FRAME_PIXELS,
        };
        let read;
        try {
          read = await reader.read(blob, opts, videoPlan);
        } catch (err) {
          if (signal?.aborted) throw err;
          read = await readVideo(blob, opts);
        }
        expected = {width: read.width, height: read.height, frames: read.frames.length};
        const r = await this.engine.encodeVideo(
          {width: read.width, height: read.height, loops: 0, frames: read.frames},
          {quality, maxPixels: maxPixels()},
          signal,
        );
        read.frames.length = 0;
        return r.bytes ? {bytes: r.bytes, kept: r.kept} : {bytes: null, reason: r.reason ?? 'Not converted.'};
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
    this.startJobRun(this.videoJob(file.name, choice), planned);
  }

  startRun(kind: 'jxl' | 'png' | 'jpg', planned: ReturnType<typeof plan>) {
    this.startJobRun(this.job(kind), planned);
  }

  private startJobRun(jobToRun: Job, planned: ReturnType<typeof plan>) {
    if (!this.active) return;
    const controller = new AbortController();
    this.running = controller;
    const box = activeDocument.createDocumentFragment();
    const wrap = box.createDiv({cls: 'jxl-progress-notice'});
    const top = wrap.createDiv({cls: 'jxl-progress-top'});
    const text = top.createSpan({text: `Converting 1 of ${planned.length}`});
    const cancel = top.createEl('button', {cls: 'jxl-cancel', text: 'Cancel'});
    const bar = wrap.createEl('progress', {cls: 'jxl-progress', attr: {max: String(planned.length), value: '0'}});
    cancel.addEventListener('click', e => { e.stopPropagation(); controller.abort(); if (this.active) text.textContent = 'Canceling…'; });
    const notice = new Notice(box, 0);
    void (async () => {
      let results: Outcome[];
      try {
        results = await runBatch(this.port, jobToRun, planned, controller.signal, (i) => { if (!controller.signal.aborted) { text.textContent = `Converting ${i + 1} of ${planned.length}`; bar.value = i; } });
      } finally {
        this.running = null;
        notice.hide();
      }
      await this.finish(results, controller.signal.aborted);
    })();
  }

  job(kind: 'jxl' | 'png' | 'jpg'): Job { return kind === 'jxl' ? this.jxlJob() : this.backJob(kind); }

  async finish(results: Outcome[], canceled: boolean) {
    this.settings.lastRun = journalOf(results);
    await this.saveSettings();
    const done = results.filter((r): r is Extract<Outcome, {status: 'done'}> => r.status === 'done');
    const left = results.length - done.length;
    const before = done.reduce((s, r) => s + r.before, 0), after = done.reduce((s, r) => s + r.after, 0);
    const saved = before > 0 ? Math.round((1 - after / before) * 100) : 0;
    const text = done.length
      ? `Converted ${pictures(done.length)}, ${fmt(before)} to ${fmt(after)}${saved > 0 ? ` (${saved}% smaller)` : ''}`
      : results.length ? 'Nothing was converted.' : 'No pictures to convert.';
    const why = results.find(r => r.status === 'skipped');
    if (!this.active) return;
    new Notice(canceled ? `Canceled. ${text}` : left ? `${text}. ${left} left as they were.${done.length === 0 && why?.status === 'skipped' ? ' ' + why.reason : ''}` : text, 8000);
  }

  private async undo() {
    if (this.busy()) return;
    const journal = this.settings.lastRun;
    const out = await undoRun(this.port, journal, async e => this.engine.remake(split(e.src).ext, await this.port.read(e.dest), e.kept));
    this.settings.lastRun = [];
    await this.saveSettings();
    if (!this.active) return;
    new Notice(out.left.length ? `Undid ${pictures(out.undone)}. ${out.left.length} left as they are: ${out.left[0].reason}` : `Undid ${pictures(out.undone)}.`, 10000);
  }

  // ---- converting on the way in ----

  // Drops: this listens to Obsidian's `editor-drop`, which carries `dataTransfer.files`. A file dragged from a Linux file manager (Thunar, seen in
  // Obsidian 1.15.0) never reached it: the host did not deliver the drop to plug-ins, so only paste and drops from inside Obsidian work there.
  private paste(evt: ClipboardEvent | DragEvent, list: FileList | null | undefined, editor: Editor, info: MarkdownView | MarkdownFileInfo) {
    if (!this.active || !this.settings.convertOnImport || evt.defaultPrevented || !list?.length) return;
    // A file dragged from the file manager can arrive without a type: its name says what it is.
    const files = [...list].filter(f => imageKind(f) !== null);
    if (!files.length || files.length !== list.length) return;
    evt.preventDefault();
    void this.importAll(files, editor, editor.getCursor(), info.file?.path ?? '');
  }

  private async importAll(files: File[], editor: Editor, at: {line: number; ch: number}, sourcePath: string) {
    if (!this.active) return;
    const links: string[] = [];
    const notes: string[] = [];
    // A large picture takes a while: say so, and take the notice away when it is done.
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
    const ext = imageKind(f)!;
    const base = f.name && !/^image\.\w+$/.test(f.name) ? split(f.name).base : `Pasted image ${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
    const out = await this.engine.convert(input, ext, {mode: this.settings.look, quality: this.settings.quality, exactScreenshots: this.settings.exactScreenshots, maxPixels: maxPixels()});
    // The pasted picture is the only copy: the converted file is used only after it is read back and checked against it.
    let bytes: Uint8Array = input, outExt = ext, note = '';
    if (out.bytes) {
      const check = await this.engine.verifyJxl(input, ext, out.bytes, out.kept ?? 'lossy');
      if (check.ok) { bytes = out.bytes; outExt = 'jxl'; note = `Saved as JPEG XL, ${fmt(input.length)} to ${fmt(bytes.length)}.`; }
      else note = `Saved as ${ext.toUpperCase()}. ${check.reason}`;
    } else if (out.reason !== 'No smaller.') note = `Saved as ${ext.toUpperCase()}. ${out.reason ?? ''}`;
    this.lifetime.signal.throwIfAborted();
    const path = await this.app.fileManager.getAvailablePathForAttachment(`${base}.${outExt}`, sourcePath);
    this.lifetime.signal.throwIfAborted();
    const file = await this.app.vault.createBinary(path, toBuffer(bytes));
    this.lifetime.signal.throwIfAborted();
    let link = this.app.fileManager.generateMarkdownLink(file, sourcePath);
    if (!link.startsWith('!')) link = '!' + link;
    return {link, note};
  }
}

/** Plans the whole batch, shows exactly that plan, then runs it with progress and a cancel button. */
class ConvertModal extends Modal {
  private controller = new AbortController();
  private started = false;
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
    const all = this.files.map(f => ({path: f.path, size: f.stat.size, mtime: f.stat.mtime}));
    // Many pictures: one that already has its converted file beside it is not converted again under a new name.
    const {todo, done} = this.files.length > 1 ? pending(port, all, this.kind) : {todo: all, done: 0};
    const items = plan(port, todo, this.kind);
    let before = 0, after = 0;
    const rows: {src: string; dest: string; size: number; look: string}[] = [];
    try {
      for (const it of items) {
        if (!this.plugin.active || this.controller.signal.aborted) return;
        let look = this.kind === 'jxl' ? '' : '', guess = 1;
        if (this.kind === 'jxl') {
          const a = await engine.analyze(await port.read(it.src.path), split(it.src.path).ext, this.controller.signal).catch(() => null);
          if (!this.plugin.active || this.controller.signal.aborted) return;
          if (!a) continue;
          look = a.kind === 'still' ? a.look : a.kind;
          guess = a.kind === 'jpeg' ? KEEPS.jpeg : a.kind === 'gif' ? KEEPS.gif : a.kind === 'lossy-webp' ? 1 : a.look === 'photo' ? KEEPS['png-photo'] : KEEPS['png-screenshot'];
        }
        before += it.src.size; after += it.src.size * Math.min(1, guess);
        rows.push({src: it.src.path, dest: it.dest, size: it.src.size, look});
      }
    } catch { return; }
    if (!this.plugin.active || this.controller.signal.aborted) return;
    contentEl.empty();
    const head = contentEl.createDiv({cls: 'jxl-summary'});
    if (!rows.length) head.createDiv({cls: 'jxl-summary-sizes', text: 'No pictures to convert'});
    else if (this.kind === 'jxl') {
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
    const buttons = contentEl.createDiv({cls: 'modal-button-container'});
    new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
    new ButtonComponent(buttons).setButtonText(rows.length > 1 ? `Convert ${rows.length} pictures` : 'Convert').setCta().setDisabled(!rows.length).onClick(() => this.run(planned));
  }

  private run(planned: ReturnType<typeof plan>) {
    if (!this.plugin.active || this.controller.signal.aborted) return;
    this.started = true;
    this.close();
    this.plugin.startRun(this.kind, planned);
  }

  onClose() { if (!this.started) this.controller.abort(); this.contentEl.empty(); }
}

// The Video Shrinker plugin, linked from settings: it makes videos smaller the way this makes pictures smaller.
const VIDEO_SHRINKER = 'obsidian://show-plugin?id=video-shrinker';

class JxlSettingTab extends PluginSettingTab {
  private feedbackKind = 'bug';
  private feedbackText = '';
  constructor(app: App, private plugin: JxlPlugin) { super(app, plugin); }

  // Obsidian's own settings, declared so Obsidian draws them and its settings search finds them.
  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {type: 'group', items: [
        {name: 'Convert pasted and dropped pictures', desc: 'PNG, JPEG, WebP and GIF are saved as JPEG XL.',
          aliases: ['paste', 'drop', 'import'], control: {type: 'toggle', key: 'convertOnImport'}},
        {name: 'Remove originals', desc: 'After a picture is converted, checked and its links updated, move the original to the trash. Off: originals stay.',
          aliases: ['trash', 'delete'], control: {type: 'toggle', key: 'removeOriginals'}},
        {name: 'Quality', desc: 'For every picture. Text in pictures is always kept exact. JPEG files are kept exactly and can be restored.',
          control: {type: 'dropdown', key: 'quality', options: {'90': 'High', '95': 'Very high', '100': 'Lossless'}}},
        // Quality's sub-setting: indented, no divider.
        {name: 'Screenshots and diagrams stay lossless with any quality level selected.', aliases: ['lossless', 'screenshot', 'exact'],
          render: setting => {
            setting.setName('Screenshots and diagrams stay lossless with any quality level selected.');
            setting.settingEl.addClass('jxl-sub-setting');
            setting.addToggle(t => t.setValue(this.plugin.settings.exactScreenshots).onChange(async v => {
              this.plugin.settings.exactScreenshots = v;
              await this.plugin.saveSettings();
            }));
          }},
        {name: 'Treat pictures as', desc: 'Automatic looks at the colors in each picture.',
          control: {type: 'dropdown', key: 'look', options: {auto: 'Automatic', screenshot: 'Screenshots', photo: 'Photographs'}}},
      ]},
      {type: 'group', heading: 'Other devices', items: [
        {name: 'Opening converted pictures', desc: 'A converted vault opens on another device only where this plugin is installed.'},
      ]},
      {type: 'group', heading: 'Videos', items: [
        {name: 'Video Shrinker', desc: 'Trim videos without re-encoding, edit their details, or compress and convert them, free in Obsidian.',
          action: () => { window.open(VIDEO_SHRINKER); }},
      ]},
      {type: 'group', heading: W.title, items: [
        {name: W.ask, control: {type: 'dropdown', key: 'feedbackKind', options: {bug: W.bug, idea: W.idea, other: W.other}}},
        {name: 'Message', control: {type: 'textarea', key: 'feedbackText', placeholder: W.hint, rows: 4}},
        {name: W.report, desc: W.help, action: () => {
          try { window.open(reportLink(this.feedbackKind, this.feedbackText, this.plugin.manifest.version)); } catch (e) { new Notice(message(e)); }
        }},
      ]},
    ];
  }

  // Feedback is never stored: its kind and words live only while settings are open.
  getControlValue(key: string): unknown {
    if (key === 'feedbackKind') return this.feedbackKind;
    if (key === 'feedbackText') return this.feedbackText;
    if (key === 'quality') return String(this.plugin.settings.quality ?? __OBSIDIAN_DEFAULTS__.fidelity.quality);
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === 'feedbackKind') { this.feedbackKind = String(value); return; }
    if (key === 'feedbackText') { this.feedbackText = String(value); return; }
    (this.plugin.settings as unknown as Record<string, unknown>)[key] = key === 'quality' ? Number(value) : value;
    await this.plugin.saveSettings();
  }
}
