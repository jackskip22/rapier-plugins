// SPDX-License-Identifier: AGPL-3.0-only
const view = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const f2 = n => n / 16384;
const reach = (at, region) => region.reduce((all, [start, peak, end], i) => !peak || at[i] === peak ? all : at[i] <= start || at[i] >= end ? 0
	: all * (at[i] < peak ? (at[i] - start) / (peak - start) : (end - at[i]) / (end - peak)), 1);
function opened(bytes) {
	const v = view(bytes);
	return new Map(Array.from({length: v.getUint16(4)}, (_, i) => { const a = 12 + i * 16, from = v.getUint32(a + 8); return [String.fromCharCode(...bytes.subarray(a, a + 4)), bytes.subarray(from, from + v.getUint32(a + 12))]; }));
}
function closed(tables) {
	const rows = [...tables].sort(([a], [b]) => a < b ? -1 : 1), count = rows.length, padded = n => n + 3 & ~3, power = 2 ** (31 - Math.clz32(count));
	const out = new Uint8Array(12 + count * 16 + rows.reduce((sum, [, b]) => sum + padded(b.length), 0)), v = view(out), sum = (from, to) => { let all = 0; for (; from < to; from += 4) all = all + v.getUint32(from) >>> 0; return all; };
	v.setUint32(0, 0x10000); [count, power * 16, Math.log2(power), (count - power) * 16].forEach((value, i) => v.setUint16(4 + i * 2, value));
	let at = 12 + count * 16, head = 0;
	rows.forEach(([tag, b], i) => { const a = 12 + i * 16; out.set([...tag].map(c => c.charCodeAt()), a); out.set(b, at); if (tag === 'head') { head = at; v.setUint32(at + 8, 0); }
		v.setUint32(a + 4, sum(at, at + padded(b.length))); v.setUint32(a + 8, at); v.setUint32(a + 12, b.length); at += padded(b.length); });
	v.setUint32(head + 8, 0xb1b0afba - sum(0, out.length) >>> 0);
	return out;
}
export function plainFont(bytes, place, {name = null, weight = place.wght, bold = weight >= 600} = {}) {
	const tables = opened(bytes), fvar = view(tables.get('fvar')), axes = [], first = fvar.getUint16(4), size = fvar.getUint16(10);
	for (let i = 0; i < fvar.getUint16(8); i++) { const a = first + i * size; axes.push([String.fromCharCode(...tables.get('fvar').subarray(a, a + 4)), ...[4, 8, 12].map(n => fvar.getInt32(a + n) / 65536)]); }
	const avar = tables.has('avar') && view(tables.get('avar')); let walk = 8;
	const at = axes.map(([tag, low, usual, high]) => {
		const want = Math.min(high, Math.max(low, place[tag] ?? usual)); let n = want < usual ? (want - usual) / (usual - low) : want > usual ? (want - usual) / (high - usual) : 0;
		if (avar) { const count = avar.getUint16(walk), rows = []; walk += 2; for (let i = 0; i < count; i++, walk += 4) rows.push([f2(avar.getInt16(walk)), f2(avar.getInt16(walk + 2))]);
			const to = rows.findIndex(row => row[0] >= n); if (to > 0) { const [a, p] = rows[to - 1], [b, q] = rows[to]; n = p + (q - p) * (n - a) / (b - a); } else if (!to) n = rows[0][1]; }
		return Math.round(n * 16384) / 16384;
	});
	if (at.some(Boolean)) outlines(tables, at);
	kerning(tables, at);
	for (const tag of ['fvar', 'gvar', 'avar', 'cvar', 'HVAR', 'MVAR', 'STAT']) tables.delete(tag);
	const os2 = tables.get('OS/2').slice(), head = tables.get('head').slice(); tables.set('OS/2', os2); tables.set('head', head);
	view(os2).setUint16(4, weight); view(os2).setUint16(62, view(os2).getUint16(62) & ~0x61 | (bold ? 0x20 : 0x40)); view(head).setUint16(44, bold ? 1 : 0);
	if (name) tables.set('name', named(tables.get('name'), name));
	return closed(tables);
}
function named(bytes, names) {
	const v = view(bytes), start = v.getUint16(4), rows = [];
	for (let i = 0, a = 6; i < v.getUint16(2); i++, a += 12) { const id = v.getUint16(a + 6); if (id < 25) { const from = start + v.getUint16(a + 10);
		rows.push([[0, 2, 4, 6].map(n => v.getUint16(a + n)), names[id] ? Uint8Array.from([...names[id]].flatMap(c => [0, c.charCodeAt()])) : bytes.subarray(from, from + v.getUint16(a + 8))]); } }
	const out = new Uint8Array(6 + rows.length * 12 + rows.reduce((sum, row) => sum + row[1].length, 0)), w = view(out); let used = 0;
	w.setUint16(2, rows.length); w.setUint16(4, 6 + rows.length * 12);
	rows.forEach(([key, text], i) => { const a = 6 + i * 12; key.forEach((n, j) => w.setUint16(a + j * 2, n)); w.setUint16(a + 8, text.length); w.setUint16(a + 10, used); out.set(text, 6 + rows.length * 12 + used); used += text.length; });
	return out;
}
function outlines(tables, at) {
	const glyf = tables.get('glyf'), g = view(glyf), gvar = tables.get('gvar'), v = view(gvar), head = tables.get('head').slice(), long = view(head).getInt16(50), l = view(tables.get('loca'));
	const count = view(tables.get('maxp')).getUint16(4), start = i => long ? l.getUint32(i * 4) : l.getUint16(i * 2) * 2, wide = v.getUint16(14) & 1, shared = v.getUint32(8), data = v.getUint32(16);
	const n = at.length, tuple = a => at.map((_, i) => f2(v.getInt16(a + i * 2))), place = i => data + (wide ? v.getUint32(20 + i * 4) : v.getUint16(20 + i * 2) * 2);
	const hmtx = tables.get('hmtx'), h = view(hmtx), many = view(tables.get('hhea')).getUint16(34), advances = [], bearings = [], parts = [];
	for (let i = 0; i < count; i++) {
		let a = start(i); const end = start(i + 1), empty = a === end, contours = empty ? 0 : g.getInt16(a), xs = [], ys = [], ends = [], flags = [], pieces = []; let left = empty ? 0 : g.getInt16(a + 2), tail = null, body = a + 10;
		if (contours > 0) {
			for (let c = 0; c < contours; c++, body += 2) ends.push(g.getUint16(body));
			const hints = 2 + g.getUint16(body); tail = glyf.subarray(body, body + hints); body += hints;
			const points = ends.at(-1) + 1; while (flags.length < points) { const flag = glyf[body++]; flags.push(flag); if (flag & 8) for (let more = glyf[body++]; more; more--) flags.push(flag); }
			for (const [list, short, same] of [[xs, 2, 16], [ys, 4, 32]]) { let p = 0; for (const flag of flags) { if (flag & short) { const d = glyf[body++]; p += flag & same ? d : -d; } else if (!(flag & same)) { p += g.getInt16(body); body += 2; } list.push(p); } }
		} else if (contours < 0) for (let flag = 32; flag & 32;) {
			flag = g.getUint16(body); const words = flag & 1, from = body, dx = words ? g.getInt16(body + 4) : g.getInt8(body + 4), dy = words ? g.getInt16(body + 6) : g.getInt8(body + 5); body += words ? 8 : 6;
			const scale = flag & 8 ? 2 : flag & 64 ? 4 : flag & 128 ? 8 : 0; pieces.push([flag, g.getUint16(from + 2), glyf.subarray(body, body + scale)]); body += scale; xs.push(dx); ys.push(dy);
		}
		const row = Math.min(i, many - 1), advance = h.getUint16(row * 4), bearing = i < many ? h.getInt16(i * 4 + 2) : h.getInt16(many * 4 + (i - many) * 2), points = xs.length;
		const x = [...xs, left - bearing, left - bearing + advance, 0, 0], y = [...ys, 0, 0, 0, 0], ox = [...x], oy = [...y]; let from = place(i);
		if (place(i + 1) > from) {
			const tuples = v.getUint16(from); let serial = from + v.getUint16(from + 2), row = from + 4;
			const packed = total => { const list = []; let p = 0; while (list.length < total) { const run = gvar[serial++]; for (let k = (run & 127) + 1; k; k--) { p += run & 128 ? v.getUint16((serial += 2) - 2) : gvar[serial++]; list.push(p); } } return list; };
			const listed = () => { let total = gvar[serial++]; if (total & 128) total = (total & 127) << 8 | gvar[serial++]; return total ? packed(total) : null; };
			const deltas = total => { const list = []; while (list.length < total) { const run = gvar[serial++]; for (let k = (run & 63) + 1; k; k--) list.push(run & 128 ? 0 : run & 64 ? v.getInt16((serial += 2) - 2) : v.getInt8(serial++)); } return list; };
			const all = tuples & 0x8000 ? listed() : null;
			for (let t = tuples & 4095; t; t--) {
				const length = v.getUint16(row), index = v.getUint16(row + 2); row += 4; let peak; if (index & 0x8000) { peak = tuple(row); row += n * 2; } else peak = tuple(shared + (index & 4095) * n * 2);
				let region = peak.map(p => [Math.min(p, 0), p, Math.max(p, 0)]); if (index & 0x4000) { const low = tuple(row), high = tuple(row + n * 2); row += n * 4; region = peak.map((p, k) => [low[k], p, high[k]]); }
				const next = serial + length, by = reach(at, region);
				if (by) {
					const own = index & 0x2000 ? listed() : all, total = own ? own.length : x.length, dx = deltas(total), dy = deltas(total);
					if (!own) dx.forEach((d, k) => { x[k] += by * d; y[k] += by * dy[k]; });
					else for (const [out, old, d] of [[x, ox, dx], [y, oy, dy]]) {
						const given = new Map(own.map((p, k) => [p, d[k]])); for (const [p, k] of given) out[p] += by * k;
						if (contours > 0) ends.forEach((last, c) => { const begin = c ? ends[c - 1] + 1 : 0, set = []; for (let p = begin; p <= last; p++) if (given.has(p)) set.push(p); if (!set.length) return;
							for (let p = begin; p <= last; p++) if (!given.has(p)) { const b = set.find(q => q > p) ?? set[0], e = set.findLast(q => q < p) ?? set.at(-1), [lo, hi] = old[e] <= old[b] ? [e, b] : [b, e], dl = given.get(lo), dh = given.get(hi);
								out[p] += by * (old[lo] === old[hi] ? dl === dh ? dl : 0 : old[p] <= old[lo] ? dl : old[p] >= old[hi] ? dh : dl + (dh - dl) * (old[p] - old[lo]) / (old[hi] - old[lo])); } });
					}
				}
				serial = next;
			}
		}
		const X = x.map(Math.round), Y = y.map(Math.round), width = X[points + 1] - X[points];
		parts.push({contours, ends, tail, flags, pieces, X: X.slice(0, points), Y: Y.slice(0, points), empty, rest: contours < 0 ? glyf.subarray(body, end) : null}); advances.push(width); bearings.push(-X[points]);
	}
	const box = i => { const p = parts[i]; if (p.box) return p.box; let all = [Infinity, Infinity, -Infinity, -Infinity]; const add = (a, b, c, d) => { all = [Math.min(all[0], a), Math.min(all[1], b), Math.max(all[2], c), Math.max(all[3], d)]; };
		if (p.contours > 0) add(Math.min(...p.X), Math.min(...p.Y), Math.max(...p.X), Math.max(...p.Y)); else p.pieces.forEach(([, id], k) => { const b = box(id); if (b[0] !== Infinity) add(b[0] + p.X[k], b[1] + p.Y[k], b[2] + p.X[k], b[3] + p.Y[k]); }); return p.box = all; };
	const out = [], offsets = [0], wideHead = [Infinity, Infinity, -Infinity, -Infinity]; let used = 0;
	parts.forEach((p, i) => { const b = [], w = value => b.push(value >> 8 & 255, value & 255);
		if (!p.empty) { const box4 = box(i); box4.forEach((value, k) => { wideHead[k] = k < 2 ? Math.min(wideHead[k], value) : Math.max(wideHead[k], value); }); w(p.contours); box4.forEach(w); bearings[i] += box4[0];
			if (p.contours > 0) { p.ends.forEach(w); b.push(...p.tail); const fx = [], fy = [], ff = []; let px = 0, py = 0;
				p.X.forEach((value, k) => { let flag = p.flags[k] & 0x41; const step = (d, list, short, same) => { if (!d) flag |= same; else if (d > -256 && d < 256) { flag |= short | (d > 0 ? same : 0); list.push(Math.abs(d)); } else list.push(d >> 8 & 255, d & 255); }; step(value - px, fx, 2, 16); step(p.Y[k] - py, fy, 4, 32); px = value; py = p.Y[k]; ff.push(flag); }); b.push(...ff, ...fx, ...fy); }
			else { p.pieces.forEach(([flag, id, scale], k) => { w(flag | 1); w(id); w(p.X[k]); w(p.Y[k]); b.push(...scale); }); b.push(...p.rest); }
			if (b.length % 2) b.push(0); }
		out.push(b); used += b.length; offsets.push(used); });
	const made = new Uint8Array(used), wideLoca = used > 131070, loca = new Uint8Array((count + 1) * (wideLoca ? 4 : 2)), wide2 = new Uint8Array(count * 4), hhea = tables.get('hhea').slice(); out.forEach((b, i) => made.set(b, offsets[i])); offsets.forEach((o, i) => wideLoca ? view(loca).setUint32(i * 4, o) : view(loca).setUint16(i * 2, o / 2));
	advances.forEach((value, i) => { view(wide2).setUint16(i * 4, value); view(wide2).setInt16(i * 4 + 2, parts[i].empty ? 0 : bearings[i]); }); view(hhea).setUint16(34, count); view(hhea).setUint16(10, Math.max(...advances));
	view(head).setInt16(50, wideLoca ? 1 : 0); wideHead.forEach((value, k) => view(head).setInt16(36 + k * 2, value));
	for (const [tag, value] of [['glyf', made], ['loca', loca], ['hmtx', wide2], ['hhea', hhea], ['head', head]]) tables.set(tag, value);
}
function kerning(tables, at) {
	if (!tables.has('GPOS') || !tables.has('GDEF')) return;
	const gdef = tables.get('GDEF'), d = view(gdef), gpos = tables.get('GPOS'), v = view(gpos), store = d.getUint16(2) > 2 ? d.getUint32(14) : 0, regionAt = store && store + d.getUint32(store + 2), n = store && d.getUint16(regionAt);
	const reaches = Array.from({length: store && d.getUint16(regionAt + 2)}, (_, r) => reach(at, at.map((_, i) => [0, 2, 4].map(k => f2(d.getInt16(regionAt + 4 + (r * n + i) * 6 + k))))));
	const moved = (outer, inner) => {
		if (!store || outer === 0xffff) return 0;
		const a = store + d.getUint32(store + 8 + outer * 4), wide = d.getUint16(a + 2), regions = d.getUint16(a + 4); let p = a + 6 + regions * 2 + inner * (regions + wide), sum = 0;
		for (let r = 0; r < regions; r++) { const by = reaches[d.getUint16(a + 6 + r * 2)]; if (r < wide) { sum += by * d.getInt16(p); p += 2; } else sum += by * d.getInt8(p++); }
		return Math.round(sum);
	};
	const words = list => { const out = new Uint8Array(list.length * 2); list.forEach((value, i) => view(out).setUint16(i * 2, value)); return out; };
	const join = list => { const out = new Uint8Array(list.reduce((sum, b) => sum + b.length, 0)); let p = 0; for (const b of list) { out.set(b, p); p += b.length; } return out; };
	const table = (head, slots, blocks) => { const known = new Map(), body = []; let p = head.length * 2;
		blocks.forEach((block, i) => { const key = block.join(); if (!known.has(key)) { known.set(key, p); body.push(block); p += block.length; } head[slots + i] = known.get(key); }); return join([words(head), ...body]); };
	const covered = a => gpos.subarray(a, a + 4 + v.getUint16(a + 2) * (v.getUint16(a) === 1 ? 2 : 6));
	const classed = (b, a) => { const w = view(b); return b.subarray(a, a + (w.getUint16(a) === 1 ? 6 + w.getUint16(a + 4) * 2 : 4 + w.getUint16(a + 2) * 6)); };
	const list = v.getUint16(8), lookups = Array.from({length: v.getUint16(list)}, (_, i) => {
		const look = list + v.getUint16(list + 2 + i * 2), type = v.getUint16(look), subs = Array.from({length: v.getUint16(look + 4)}, (_, s) => {
			let a = look + v.getUint16(look + 6 + s * 2); if (type === 9) a += v.getUint32(a + 4);
			const format = v.getUint16(a + 4), slot = format & 64 ? 2 : 0;
			if ((type === 9 ? v.getUint16(look + v.getUint16(look + 6 + s * 2) + 2) : type) !== 2 || format & ~68 || v.getUint16(a + 6)) throw new Error('This font spaces its letters in another way.');
			const value = (p, base) => { const by = slot && v.getUint16(p + 2); return v.getInt16(p) + (by ? moved(v.getUint16(base + by), v.getUint16(base + by + 2)) : 0); };
			if (v.getUint16(a) === 1) {
				const count = v.getUint16(a + 8), sets = Array.from({length: count}, (_, k) => { const set = a + v.getUint16(a + 10 + k * 2), pairs = [v.getUint16(set)];
					for (let r = 0; r < pairs[0]; r++) { const p = set + 2 + r * (4 + slot); pairs.push(v.getUint16(p), value(p + 2, set)); } return words(pairs); });
				const made = table([1, 0, 4, 0, count, ...sets.map(() => 0)], 5, sets), out = join([made, covered(a + v.getUint16(a + 2))]); view(out).setUint16(2, made.length); return out;
			}
			const one = v.getUint16(a + 12), two = v.getUint16(a + 14), numbers = Array.from({length: one * two}, (_, r) => value(a + 16 + r * (2 + slot), a)), parts = [covered(a + v.getUint16(a + 2)), classed(gpos, a + v.getUint16(a + 8)), classed(gpos, a + v.getUint16(a + 10))];
			let p = 16 + numbers.length * 2; const [cover, first, second] = parts.map(part => (p += part.length) - part.length);
			return join([words([2, cover, 4, 0, first, second, one, two, ...numbers]), ...parts]);
		});
		return table([2, v.getUint16(look + 2), subs.length, ...subs.map(() => 0)], 3, subs);
	});
	const head = gpos.slice(0, list); view(head).setUint32(0, 0x10000);
	tables.set('GPOS', join([head, table([lookups.length, ...lookups.map(() => 0)], 1, lookups)]));
	const classes = classed(gdef, d.getUint16(4)); tables.set('GDEF', join([words([1, 0, 12, 0, 0, 0]), classes]));
}
