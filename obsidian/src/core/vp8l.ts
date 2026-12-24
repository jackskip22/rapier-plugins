export function vp8lLeft(b: Uint8Array): number | null {
  const end = b.length * 8;
  let at = 0;
  const bits = (n: number): number => {
    if (at + n > end) throw new RangeError();
    let v = 0;
    for (let i = 0; i < n; i++, at++) v |= (b[at >> 3] >> (at & 7) & 1) << i;
    return v;
  };

  type Code = {only: number} | {table: Uint32Array; mask: number};
  const codeOf = (lengths: Uint8Array): Code => {
    const count = new Uint32Array(17);
    let used = 0, only = 0, left = 1, most = 0;
    lengths.forEach((l, i) => { if (l) { count[l]++; used++; only = i; most = Math.max(most, l); } });
    if (used < 2) return {only};
    const next = new Uint32Array(17), table = new Uint32Array(1 << most);
    for (let l = 1; l < 16; l++) {
      left = left * 2 - count[l];
      if (left < 0) throw new RangeError();
      next[l + 1] = (next[l] + count[l]) << 1;
    }
    if (left) throw new RangeError();
    lengths.forEach((l, symbol) => {
      if (!l) return;
      let code = next[l]++, turned = 0;
      for (let i = 0; i < l; i++, code >>= 1) turned = turned << 1 | (code & 1);
      for (let i = turned; i < table.length; i += 1 << l) table[i] = symbol << 4 | l;
    });
    return {table, mask: table.length - 1};
  };
  const read = (code: Code): number => {
    if ('only' in code) return code.only;
    const o = at >> 3, entry = code.table[((b[o] | b[o + 1] << 8 | b[o + 2] << 16) >>> (at & 7)) & code.mask];
    at += entry & 15;
    if (at > end) throw new RangeError();
    return entry >> 4;
  };
  const readCode = (size: number): Code => {
    const lengths = new Uint8Array(size);
    if (bits(1)) {
      const two = bits(1), first = bits(bits(1) ? 8 : 1), second = two ? bits(8) : first;
      if (first >= size || second >= size) throw new RangeError();
      lengths[first] = lengths[second] = 1;
      return codeOf(lengths);
    }
    const own = new Uint8Array(19), count = bits(4) + 4;
    for (let i = 0; i < count; i++) own[LENGTH_ORDER[i]] = bits(3);
    const code = codeOf(own);
    let tokens = bits(1) ? 2 + bits(2 + 2 * bits(3)) : size, last = 8;
    if (tokens > size) throw new RangeError();
    for (let i = 0; i < size && tokens > 0; tokens--) {
      const symbol = read(code);
      if (symbol < 16) { lengths[i++] = symbol; last = symbol || last; continue; }
      const times = symbol === 16 ? 3 + bits(2) : symbol === 17 ? 3 + bits(3) : 11 + bits(7);
      if (i + times > size) throw new RangeError();
      if (symbol === 16) lengths.fill(last, i, i + times);
      i += times;
    }
    return codeOf(lengths);
  };
  const extent = (symbol: number): number => {
    if (symbol < 4) return symbol + 1;
    const extra = (symbol - 2) >> 1;
    return ((2 + (symbol & 1)) << extra) + bits(extra) + 1;
  };

  const image = (width: number, height: number, keep: boolean): Uint32Array => {
    const cacheBits = bits(1) ? bits(4) : 0, total = width * height;
    if (cacheBits > 11) throw new RangeError();
    let steps = 0, across = 0, groups = 1, steer: Uint32Array | null = null;
    if (!keep && bits(1)) {
      steps = bits(3) + 2;
      across = (width + (1 << steps) - 1) >> steps;
      steer = image(across, (height + (1 << steps) - 1) >> steps, true).map(v => v >>> 8 & 0xffff);
      for (const v of steer) groups = Math.max(groups, v + 1);
    }
    const codes = Array.from({length: groups}, () => [280 + (cacheBits && 1 << cacheBits), 256, 256, 256, 40].map(readCode));
    const pixels = new Uint32Array(keep ? total : 0), cache = new Uint32Array(keep && cacheBits ? 1 << cacheBits : 0);
    let done = 0, x = 0, y = 0;
    const put = (v: number): void => {
      pixels[done++] = v;
      if (cache.length) cache[Math.imul(v, 0x1e35a7bd) >>> (32 - cacheBits)] = v;
    };
    while (done < total) {
      const code = codes[steer ? steer[(y >> steps) * across + (x >> steps)] : 0], symbol = read(code[0]);
      if (symbol >= 256 && symbol < 280) {
        const length = extent(symbol - 256), near = extent(read(code[4]));
        const back = near > 120 ? near - 120 : Math.max(1, NEAR[near * 2 - 1] * width + NEAR[near * 2 - 2]);
        if (back > done || done + length > total) throw new RangeError();
        if (keep) for (let i = 0; i < length; i++) put(pixels[done - back]);
        else done += length;
        x += length;
      } else {
        const v = symbol < 256 ? (read(code[1]) << 16 | symbol << 8 | read(code[2]) | read(code[3]) << 24) >>> 0 : cache[symbol - 280];
        if (keep) put(v); else done++;
        x++;
      }
      while (x >= width) { x -= width; y++; }
    }
    return pixels;
  };

  try {
    if (bits(8) !== 0x2f) return null;
    let width = bits(14) + 1;
    const height = bits(14) + 1, seen = new Set<number>();
    bits(1);
    if (bits(3)) return null;
    while (bits(1)) {
      const kind = bits(2);
      if (seen.has(kind)) return null;
      seen.add(kind);
      if (kind < 2) {
        const steps = bits(3) + 2, size = (1 << steps) - 1;
        image((width + size) >> steps, (height + size) >> steps, true);
      } else if (kind === 3) {
        const colors = bits(8) + 1, packed = colors <= 2 ? 3 : colors <= 4 ? 2 : colors <= 16 ? 1 : 0;
        image(colors, 1, true);
        width = (width + (1 << packed) - 1) >> packed;
      }
    }
    image(width, height, false);
    return b.length - Math.ceil(at / 8);
  } catch {
    return null;
  }
}

const LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const NEAR = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1, 2, 3, -2, 3,
  3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0,
  1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1,
  2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1,
  4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4,
  -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];
