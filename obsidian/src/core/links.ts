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

export const plain = (s: string) => s.replace(/(?:%[0-9a-f]{2})+/gi, decodeLink).replace(/&amp;/g, '&').normalize('NFC').toLowerCase();

const propertiesEnd = (text: string) => /^---\r?\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)?.[0].length ?? 0;
const isDrawing = (text: string) => /^excalidraw-plugin:/m.test(text.slice(0, propertiesEnd(text)));

export interface Link {from: number; to: number; path: string; write: (path: string) => string}
const URL_LINK = String.raw`(<[^>\n]+>|(?:[^()\s]|\([^()\s]*\))+)`;
const FORMS: ReadonlyArray<{form: RegExp; kind: 'wiki' | 'url' | 'html' | 'property'}> = [
  {kind: 'wiki', form: /(\[\[)([^\]\n|#^]+?)(?=(?:\\?\||[#^])[^\]\n]*\]\]|\]\])/g},
  {kind: 'url', form: new RegExp(String.raw`(\]\(\s*)${URL_LINK}(?=\s*(?:\s(?:"[^"]*"|'[^']*')\s*)?\))`, 'g')},
  {kind: 'url', form: /(^ {0,3}\[[^\]^\n][^\]\n]*\]:[ \t]*)(<[^>\n]+>|\S+)/gm},
  {kind: 'html', form: /(<(?:img|a)\b[^>]*?\s(?:src|href)\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/gi},
  {kind: 'property', form: /(^[ \t]*(?:-[ \t]+)?(?:[^\s:#'"-][^:\n]*:[ \t]+)?)("[^"\n]*"|'[^'\n]*'|[^\s"'[{|>#-][^\n#]*?)(?=[ \t\r]*$)/gm},
];

export function links(text: string): Link[] {
  if (isDrawing(text)) return [];
  const code = codeRanges(text), head = propertiesEnd(text), out: Link[] = [];
  for (const {form, kind} of FORMS) for (const m of text.matchAll(form)) {
    const raw = m[2], from = m.index + m[1].length;
    if (kind === 'property' ? from >= head || !m[1].trim() : code.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const quote = kind !== 'wiki' && /^["'<]/.test(raw) ? [raw[0], raw.at(-1)!] : ['', ''], inside = quote[0] ? raw.slice(1, -1) : raw;
    const whole = kind === 'url' || kind === 'html' ? decodeLink(kind === 'html' ? inside.replace(/&amp;/g, '&') : inside) : inside, hash = kind === 'property' ? -1 : whole.indexOf('#');
    const path = (hash < 0 ? whole : whole.slice(0, hash)).trim(), after = hash < 0 ? '' : whole.slice(hash);
    if (!path || isUrl(path)) continue;
    const escaped = (next: string) => kind === 'url' && !quote[0] ? encodeURI(next).replace(/\(/g, '%28').replace(/\)/g, '%29')
      : kind === 'html' ? (inside.includes('%') ? encodeURI(next) : next).replace(/&/g, '&amp;') : next;
    out.push({from, to: from + raw.length, path, write: next => quote[0] + escaped(next + after) + quote[1]});
  }
  return out.sort((a, b) => a.from - b.from);
}

export interface Rewrite {
  refersTo: (target: string) => boolean;
  finds: (target: string) => boolean;
  destName: string;
  destPath: string;
}

export function rewriteLinks(text: string, r: Rewrite): {text: string; count: number} {
  let out = '', at = 0, count = 0;
  for (const l of links(text)) {
    if (l.from < at || !r.refersTo(l.path)) continue;
    const next = [lastSegment(l.path, r.destName), r.destPath].find(r.finds);
    if (next === undefined) continue;
    out += text.slice(at, l.from) + l.write(next);
    at = l.to;
    count++;
  }
  return {text: out + text.slice(at), count};
}

const RUN = /^(?:`\$?=|\s{0,3}(?:`{3,}|~{3,})[ \t]*(?!(?:md|markdown|text|txt|plaintext)?[ \t]*(?:\r?\n|$)))/;
const READ = /(?:\[\[[^\]|]*|\]\([^)]*|^ {0,3}\[[^\]]*\]:.*|::.*)$/;

export function stillNames(text: string, file: string, refersTo: (target: string) => boolean, everywhere = isDrawing(text)): boolean {
  let rest = '', last = 0;
  for (const l of links(text)) {
    if (refersTo(l.path)) return true;
    if (l.from < last) continue;
    rest += text.slice(last, l.from) + ' ';
    last = l.to;
  }
  rest = plain(rest + text.slice(last));
  const name = plain(file.slice(file.lastIndexOf('/') + 1)), head = propertiesEnd(rest);
  const code = codeRanges(rest);
  for (let at = rest.indexOf(name); at >= 0; at = rest.indexOf(name, at + 1)) {
    const end = at + name.length;
    if (/\w/.test(rest[end] ?? '')) continue;
    const inside = code.find(([a, b]) => at >= a && at < b);
    if (!everywhere && at >= head && !(inside ? RUN.test(rest.slice(inside[0], inside[0] + 200))
      : /^<[a-z][^>]*$/.test(rest.slice(rest.lastIndexOf('<', at), at)) || READ.test(rest.slice(rest.lastIndexOf('\n', at - 1) + 1, at)))) continue;
    for (let from = at; from >= 0 && end - from < 1024; from--) {
      const before = rest[from - 1] ?? '\n';
      if (/[\s"'()[\]<>|=,:;`]/.test(before) && refersTo(rest.slice(from, end))) return true;
      if (/[\n"<>|]/.test(before)) break;
    }
  }
  return false;
}

export function otherNames(content: string, file: string, refersTo: (target: string) => boolean): boolean {
  let found = false;
  try {
    JSON.parse(content, (_key, value: unknown) => { found ||= typeof value === 'string' && (value.replace(/^\/+/, '') === file || stillNames(value, file, refersTo)); return value; });
    return found;
  } catch { return stillNames(content, file, refersTo, true); }
}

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
