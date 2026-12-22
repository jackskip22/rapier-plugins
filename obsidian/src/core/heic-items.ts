export interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

export const tag4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
export const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
export const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

export function readBox(bytes: Uint8Array, offset: number, end: number): Box | null {
  if (offset + 8 > end) return null;
  let size = u32be(bytes, offset);
  let head = 8;
  const type = tag4(bytes, offset + 4);
  if (size === 1) {
    if (offset + 16 > end) return null;
    size = u32be(bytes, offset + 8) * 4294967296 + u32be(bytes, offset + 12);
    head = 16;
  } else if (size === 0) {
    size = end - offset;
  }
  if (size < head || offset + size > end) return null;
  return {type, start: offset, body: offset + head, end: offset + size};
}

export interface HeicItems {
  primaryId: number | null;
  kinds: Map<number, 'exif' | 'xmp' | 'picture'>;
  describes: Map<number, number[]>;
  partsOf: (id: number) => Uint8Array[] | null;
}

export function heicItems(bytes: Uint8Array): HeicItems | null {
  if (bytes.length < 16) return null;
  for (let at = 0; at + 8 <= bytes.length;) {
    const box = readBox(bytes, at, bytes.length);
    if (!box) break;
    at = box.end;
    if (box.type !== 'meta' || box.body + 4 > box.end) continue;
    let primaryId: number | null = null;
    const kinds = new Map<number, 'exif' | 'xmp' | 'picture'>();
    const locs = new Map<number, [number, number, number][]>();
    const describes = new Map<number, number[]>();
    let idatStart = -1;
    let idatEnd = -1;
    for (let m = box.body + 4; m + 8 <= box.end;) {
      const child = readBox(bytes, m, box.end);
      if (!child) break;
      m = child.end;
      if (child.type === 'pitm' && child.body + 6 <= child.end) {
        const ver = bytes[child.body];
        primaryId = ver === 0 ? u16be(bytes, child.body + 4) : child.body + 8 <= child.end ? u32be(bytes, child.body + 4) : null;
      } else if (child.type === 'idat') {
        idatStart = child.body;
        idatEnd = child.end;
      } else if (child.type === 'iref' && child.body + 4 <= child.end) {
        const ver = bytes[child.body];
        const idLen = ver === 0 ? 2 : 4;
        for (let r = child.body + 4; r + 8 <= child.end;) {
          const ref = readBox(bytes, r, child.end);
          if (!ref) break;
          r = ref.end;
          if (ref.type !== 'cdsc' || ref.body + idLen + 2 > ref.end) continue;
          const from = ver === 0 ? u16be(bytes, ref.body) : u32be(bytes, ref.body);
          const count = u16be(bytes, ref.body + idLen);
          let cur = ref.body + idLen + 2;
          const tos = describes.get(from) ?? [];
          for (let i = 0; i < count && cur + idLen <= ref.end; i++, cur += idLen) {
            tos.push(ver === 0 ? u16be(bytes, cur) : u32be(bytes, cur));
          }
          describes.set(from, tos);
        }
      } else if (child.type === 'iinf' && child.body + 6 <= child.end) {
        const ver = bytes[child.body];
        let cur = child.body + 4 + (ver === 0 ? 2 : 4);
        while (cur + 8 <= child.end) {
          const infe = readBox(bytes, cur, child.end);
          if (!infe) break;
          cur = infe.end;
          if (infe.type === 'infe' && infe.body + 12 <= infe.end && bytes[infe.body] >= 2) {
            const v = bytes[infe.body];
            const id = v === 2 ? u16be(bytes, infe.body + 4) : u32be(bytes, infe.body + 4);
            const tOff = infe.body + (v === 2 ? 8 : 10);
            if (tOff + 4 <= infe.end) {
              const itemType = tag4(bytes, tOff);
              if (itemType === 'Exif') kinds.set(id, 'exif');
              else if (itemType === 'hvc1') kinds.set(id, 'picture');
              else if (itemType === 'mime') {
                let p = tOff + 4;
                while (p < infe.end && bytes[p] !== 0) p++;
                p++;
                let end = p;
                while (end < infe.end && bytes[end] !== 0) end++;
                const mime = new TextDecoder().decode(bytes.subarray(p, end));
                const unencoded = end + 1 >= infe.end || bytes[end + 1] === 0;
                if (mime === 'application/rdf+xml' && unencoded) kinds.set(id, 'xmp');
              }
            }
          }
        }
      } else if (child.type === 'iloc' && child.body + 8 <= child.end) {
        const ver = bytes[child.body];
        if (ver > 2) continue;
        const s0 = bytes[child.body + 4];
        const s1 = bytes[child.body + 5];
        const offSize = s0 >> 4;
        const lenSize = s0 & 15;
        const baseSize = s1 >> 4;
        const idxSize = ver === 1 || ver === 2 ? s1 & 15 : 0;
        let cur = child.body + 6;
        const itemCount = ver < 2 ? u16be(bytes, cur) : u32be(bytes, cur);
        cur += ver < 2 ? 2 : 4;
        const readN = (n: number) => {
          if (cur + n > child.end) { cur = child.end + 1; return 0; }
          let val = 0;
          for (let k = 0; k < n; k++) val = val * 256 + bytes[cur++];
          return val;
        };
        for (let i = 0; i < itemCount && cur < child.end; i++) {
          const itemId = readN(ver < 2 ? 2 : 4);
          const method = ver === 1 || ver === 2 ? readN(2) & 15 : 0;
          const dataRef = readN(2);
          const base = readN(baseSize);
          const extCount = readN(2);
          if (cur > child.end) break;
          const exts: [number, number, number][] = [];
          for (let e = 0; e < extCount && cur <= child.end; e++) {
            if (idxSize) readN(idxSize);
            const eo = readN(offSize);
            const el = readN(lenSize);
            if (cur <= child.end && dataRef === 0) exts.push([base + eo, el, method]);
          }
          if (exts.length) locs.set(itemId, exts);
        }
      }
    }
    const partsOf = (id: number): Uint8Array[] | null => {
      const parts: Uint8Array[] = [];
      for (const [off, len, method] of locs.get(id) ?? []) {
        if (method !== 0 && method !== 1) return null;
        if (method === 1 && idatStart < 0) return null;
        const start = method === 1 ? idatStart + off : off;
        if (start < 0 || start + len > (method === 1 ? idatEnd : bytes.length)) return null;
        parts.push(bytes.subarray(start, start + len));
      }
      return parts;
    };
    return {primaryId, kinds, describes, partsOf};
  }
  return null;
}
