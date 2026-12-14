const WIKI = /(!?)\[\[([^\]\n|#^]*)([#^][^\]\n|]*)?(\|[^\]\n]*)?\]\]/g;
const MD = /(!?)\[([^\]\n]*)\]\((<[^>\n]+>|(?:[^()\s\n]+|\([^()\s\n]*\))+)(\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/g;

export function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let pos = 0, open = -1, fence = '';
  for (const line of text.split('\n')) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (open < 0 && m) { open = pos; fence = m[1][0]; }
    else if (open >= 0 && m && m[1][0] === fence) { ranges.push([open, pos + line.length]); open = -1; }
    pos += line.length + 1;
  }
  if (open >= 0) ranges.push([open, text.length]);
  const inline = /`[^`\n]+`/g;
  for (let m = inline.exec(text); m; m = inline.exec(text)) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

export const decodeLink = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
export const isUrl = (s: string) => /^[a-z][a-z0-9+.-]*:/i.test(s);
const lastSegment = (path: string, name: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) + name : name);

function normalizeRel(baseDir: string, rel: string): string | null {
  const parts = (baseDir ? baseDir.split('/') : []).filter(Boolean);
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** Resolves a wiki or Markdown link target written in `notePath` against the vault's file paths. */
export function resolveVaultLink(files: readonly string[], notePath: string, rawTarget: string): string | null {
  const clean = decodeLink(rawTarget).replace(/\\/g, '/').split('#')[0].split('^')[0].trim();
  if (!clean || isUrl(clean)) return null;
  const slash = notePath.lastIndexOf('/');
  const noteDir = slash < 0 ? '' : notePath.slice(0, slash);
  const byLower = new Map<string, string>();
  const exactSet = new Set<string>();
  for (const f of files) {
    exactSet.add(f);
    if (!byLower.has(f.toLowerCase())) byLower.set(f.toLowerCase(), f);
  }
  const pickExact = (p: string | null): string | null => {
    if (!p) return null;
    if (exactSet.has(p)) return p;
    return byLower.get(p.toLowerCase()) ?? null;
  };
  if (clean.startsWith('./') || clean.startsWith('../')) return pickExact(normalizeRel(noteDir, clean));
  if (clean.startsWith('/')) return pickExact(clean.replace(/^\/+/, ''));
  if (noteDir) {
    const sibling = pickExact(`${noteDir}/${clean}`);
    if (sibling) return sibling;
  }
  const rootMatch = pickExact(clean);
  if (rootMatch) return rootMatch;
  const suffix = '/' + clean.toLowerCase();
  const hits = files.filter(f => f.toLowerCase() === clean.toLowerCase() || f.toLowerCase().endsWith(suffix));
  if (!hits.length) return null;
  hits.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return hits[0];
}

/** Whether a non-Markdown vault file (.canvas or .base) references `filePath`. */
export function nonNoteMentionsFile(content: string, filePath: string): boolean {
  try {
    const parsed = JSON.parse(content) as {nodes?: Array<{type?: string; file?: string}>};
    if (Array.isArray(parsed?.nodes)) {
      return parsed.nodes.some(n => typeof n?.file === 'string' && n.file.replace(/^\/+/, '') === filePath);
    }
  } catch {
    // Non-JSON (.base YAML): check path reference lines.
  }
  return content.includes(filePath);
}

export interface Rewrite {
  /** True when this link target (as written, decoded) names the file being replaced. */
  refersTo: (target: string) => boolean;
  /** The new file's name and vault path. */
  destName: string;
  destPath: string;
  /** True when no other file in the vault has the new file's name, so a bare name still finds it. */
  nameIsUnique: boolean;
}

/** Rewrites every link to the file. Keeps aliases, sizes, headings and titles. Returns the new text and how many links changed. */
export function rewriteLinks(text: string, r: Rewrite): {text: string; count: number} {
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  let count = 0;
  const target = (old: string) => (old.includes('/') ? lastSegment(old, r.destName) : r.nameIsUnique ? r.destName : r.destPath);
  let out = text.replace(WIKI, (all, bang: string, t: string, sub: string | undefined, alias: string | undefined, at: number) => {
    if (inCode(at) || !r.refersTo(t.trim())) return all;
    count++;
    return `${bang}[[${target(t.trim())}${sub ?? ''}${alias ?? ''}]]`;
  });
  // Positions in `out` differ from `text` only after a change; recompute code ranges for the second pass.
  const code2 = codeRanges(out);
  const inCode2 = (i: number) => code2.some(([a, b]) => i >= a && i < b);
  out = out.replace(MD, (all, bang: string, alt: string, raw: string, title: string | undefined, at: number) => {
    if (inCode2(at)) return all;
    const angle = raw.startsWith('<');
    const inner = decodeLink(angle ? raw.slice(1, -1) : raw);
    const hash = inner.indexOf('#');
    const path = hash < 0 ? inner : inner.slice(0, hash);
    if (isUrl(path) || !r.refersTo(path)) return all;
    count++;
    const next = target(path) + (hash < 0 ? '' : inner.slice(hash));
    const written = angle ? `<${next}>` : encodeURI(next).replace(/\(/g, '%28').replace(/\)/g, '%29');
    return `${bang}[${alt}](${written}${title ?? ''})`;
  });
  return {text: out, count};
}

/** How many links in the text still name the file. */
export function countLinks(text: string, refersTo: (target: string) => boolean): number {
  let n = 0;
  rewriteLinks(text, {refersTo: t => { const hit = refersTo(t); if (hit) n++; return false; }, destName: '', destPath: '', nameIsUnique: true});
  return n;
}

/** Link target under column `ch` on a single editor line (or the sole link on that line). */
export function linkAtOffset(line: string, ch?: number): string | null {
  const code = codeRanges(line);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const found: Array<{from: number; to: number; target: string}> = [];
  for (const m of line.matchAll(WIKI)) {
    const at = m.index;
    const t = m[2].trim();
    if (!inCode(at) && t) found.push({from: at, to: at + m[0].length, target: t});
  }
  for (const m of line.matchAll(MD)) {
    const at = m.index;
    if (inCode(at)) continue;
    const raw = m[3];
    const inner = decodeLink(raw.startsWith('<') ? raw.slice(1, -1) : raw);
    const hash = inner.indexOf('#');
    const t = (hash < 0 ? inner : inner.slice(0, hash)).trim();
    if (t && !isUrl(t)) found.push({from: at, to: at + m[0].length, target: t});
  }
  if (!found.length) return null;
  found.sort((a, b) => a.from - b.from);
  if (typeof ch === 'number') {
    const hit = found.find(l => ch >= l.from && ch <= l.to);
    if (hit) return hit.target;
  }
  return found.length === 1 ? found[0].target : null;
}
