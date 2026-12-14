import {codeRanges, decodeLink, isUrl} from './links.js';

/** Width and height from an embed's text: `300` or `300x200`. */
export function embedSize(alt: string | null): {width?: number; height?: number} {
  const m = /(?:^|\|)\s*(\d+)(?:x(\d+))?\s*$/.exec(alt ?? '');
  return m ? {width: Number(m[1]), height: m[2] ? Number(m[2]) : undefined} : {};
}

/** The size an embed was written with, from what Obsidian gives: `alt` first, then `width` and `height`. */
export function embedSizeOf(attrs: {alt?: string | null; width?: string | null; height?: string | null}): {width?: number; height?: number} {
  const fromAlt = embedSize(attrs.alt ?? null);
  if (fromAlt.width) return fromAlt;
  const w = Number(attrs.width), h = Number(attrs.height);
  return Number.isInteger(w) && w > 0 ? {width: w, height: Number.isInteger(h) && h > 0 ? h : undefined} : {};
}

/** The size written in a note's embeds of one file, from the link cache (`![[x.jxl|200]]`). Only when they all agree. */
export function embedSizeInNote(embeds: {link: string; original?: string; displayText?: string}[] | undefined, names: (link: string) => boolean): {width?: number; height?: number} {
  const sizes = new Map<string, {width?: number; height?: number}>();
  for (const e of embeds ?? []) {
    if (!names(e.link)) continue;
    const text = e.original ? e.original.replace(/^!\[\[/, '').replace(/\]\]$/, '') : e.displayText;
    const s = embedSize(text ?? null);
    sizes.set(`${s.width}x${s.height}`, s);
  }
  return sizes.size === 1 ? [...sizes.values()][0] : {};
}

export type Size = {width?: number; height?: number};
export interface EmbedAttrs {alt: string | null; width: string | null; height: string | null}
export interface EmbedMatch {from: number; to: number; target: string; size: Size}

/**
 * The size an embed shows now. Obsidian reuses an embed's element when the note's text changes, and may update `alt` or
 * `width`/`height` but not both, so the one that changed since the last look wins. First look: `alt`, then the attributes.
 */
export function embedSizeNow(prev: EmbedAttrs | null, now: EmbedAttrs, last?: Size): Size {
  if (prev) {
    // Nothing changed since the last look: keep what that look chose (a stale `alt` must not win on the second look).
    if (last && prev.alt === now.alt && prev.width === now.width && prev.height === now.height) return last;
    if (prev.alt !== now.alt) { const s = embedSize(now.alt); if (s.width) return s; }
    if (prev.width !== now.width || prev.height !== now.height) { const s = embedSizeOf({width: now.width, height: now.height}); if (s.width) return s; }
    if (prev.alt !== now.alt || prev.width !== now.width || prev.height !== now.height) return {};
  }
  return embedSizeOf(now);
}

const WIKI_EMBED = /!\[\[([^\]\n|#^]*\.jxl)(?:[#^][^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/gi;
const MD_EMBED = /!\[([^\]\n]*)\]\((<[^>\n]+>|(?:[^()\s\n]+|\([^()\s\n]*\))+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/g;

/** The `.jxl` embeds of a note's text (wiki and Markdown, skipping code ranges), in document order with character offsets. */
export function embedsInText(text: string): EmbedMatch[] {
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const out: EmbedMatch[] = [];
  for (const m of text.matchAll(WIKI_EMBED)) {
    const from = m.index;
    if (!inCode(from)) out.push({from, to: from + m[0].length, target: m[1].trim(), size: embedSize(m[2] ?? null)});
  }
  for (const m of text.matchAll(MD_EMBED)) {
    const from = m.index;
    if (inCode(from)) continue;
    const raw = m[2];
    const inner = decodeLink(raw.startsWith('<') ? raw.slice(1, -1) : raw);
    const hash = inner.indexOf('#');
    const target = (hash < 0 ? inner : inner.slice(0, hash)).trim();
    if (isUrl(target) || !/\.jxl$/i.test(target)) continue;
    out.push({from, to: from + m[0].length, target, size: embedSize(m[1] ?? null)});
  }
  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}
