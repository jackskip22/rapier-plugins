// SPDX-License-Identifier: MIT
const FILL = 'display:block!important;margin:0;padding:0;border:0;height:0';

function unbroken(host) {
	const box = host.ownerDocument.createElement('div');
	box.style.cssText = 'position:absolute;visibility:hidden;width:90px;height:50px;padding:0;border:0;column-width:90px;column-gap:0;column-fill:auto';
	box.innerHTML = '<table style="border-collapse:collapse;width:90px;margin:0;border:0">' + '<tr><td style="padding:0;border:0;height:20px"></td></tr>'.repeat(4) + '</table>';
	host.append(box);
	const whole = box.querySelector('tr:last-child').getClientRects()[0].left - box.getBoundingClientRect().left < 45; box.remove();
	return whole;
}

function unpaged(main) {
	const kept = ['column-width', 'height', 'display'].map(name => [name, main.style.getPropertyValue(name), main.style.getPropertyPriority(name)]);
	main.style.setProperty('display', 'none', 'important'); void main.offsetHeight;
	for (const [name] of kept) main.style.setProperty(name, name === 'display' ? 'block' : 'auto', 'important');
	return () => { for (const [name, value, priority] of kept) main.style.setProperty(name, value, priority); };
}

function rowGroups(table) {
	const groups = []; let until = 0;
	[...table.rows].forEach((row, n) => {
		const height = row.getBoundingClientRect().height;
		if (n < until) { const group = groups.at(-1); group.rows.push(row); group.height += height; }
		else groups.push({rows: [row], height, head: row.parentElement.localName === 'thead'});
		for (const cell of row.cells) until = Math.max(until, n + (cell.rowSpan || table.rows.length));
	});
	return groups.filter(group => group.height > 0);
}
function cellColumns(table, tell) {
	const taken = [];
	[...table.rows].forEach((row, n) => {
		let at = 0; taken[n] ||= [];
		for (const cell of row.cells) {
			while (taken[n][at]) at++;
			for (let down = 0; down < (cell.rowSpan || 1); down++) for (let over = 0; over < cell.colSpan; over++) (taken[n + down] ||= [])[at + over] = true;
			tell(cell, at); at += cell.colSpan;
		}
	});
}
function columnWidths(table) {
	const widths = [];
	cellColumns(table, (cell, at) => { if (cell.colSpan === 1) widths[at] ||= cell.getBoundingClientRect().width; widths.length = Math.max(widths.length, at + cell.colSpan); });
	return Array.from(widths, width => width || 0);
}

export function keepWords(main) {
	const tables = [...main.querySelectorAll('table')].filter(table => table.rows.length), view = main.ownerDocument.defaultView, set = (node, name, value) => node.style.setProperty(name, value, 'important');
	if (!tables.length) return;
	const join = unpaged(main), rooms = tables.map(table => table.getBoundingClientRect().width), breaking = new Map();
	const plans = tables.map(table => {
		const cells = [...table.rows].flatMap(row => [...row.cells]), size = Number.parseFloat(view.getComputedStyle(cells[0] || table).fontSize) || 14;
		for (const cell of cells) for (const node of [cell, ...cell.querySelectorAll('*')]) {
			if (node.closest('td,th') !== cell || view.getComputedStyle(node).overflowWrap !== 'anywhere') continue;
			breaking.has(cell) ? breaking.get(cell).push(node) : breaking.set(cell, [node]); set(node, 'overflow-wrap', 'break-word');
			if (node === cell && cell.textContent.trim().length <= 8) set(node, 'word-break', 'keep-all');
			if (node === cell && /^\S{1,14}$/.test(cell.textContent.trim())) set(node, 'white-space', 'nowrap');
		}
		return {table, cells, size, width: table.style.getPropertyValue('width'), priority: table.style.getPropertyPriority('width')};
	});
	for (const {table} of plans) set(table, 'width', '1px');
	const sum = widths => widths.reduce((all, one) => all + one, 0), wide = plans.filter((plan, n) => sum(plan.least = columnWidths(plan.table)) > rooms[n]);
	for (const {cells} of wide) for (const cell of cells) for (const side of ['padding-left', 'padding-right']) set(cell, side, '.4em');
	for (const plan of wide) plan.least = columnWidths(plan.table);
	plans.forEach(({table, least, size, width, priority}, n) => {
		const order = least.map((_, at) => at).sort((a, b) => least[b] - least[a]), broken = new Set(order.filter(at => least[at] > 16 * size));
		const need = () => sum(least.map((one, at) => broken.has(at) ? Math.min(one, 5 * size) : one));
		for (const at of order) if (need() > rooms[n]) broken.add(at);
		if (broken.size) cellColumns(table, (cell, at) => { if ([...broken].some(one => one >= at && one < at + cell.colSpan)) for (const node of breaking.get(cell) || []) { for (const name of ['overflow-wrap', 'word-break', 'white-space']) node.style.removeProperty(name); } });
		table.style.removeProperty('width'); if (width) table.style.setProperty('width', width, priority);
	});
	join();
}
export function shareTables(main, surface) {
	const tables = [...main.querySelectorAll('table')].filter(table => table.rows.length && !table.parentElement.closest('table'));
	if (!tables.length) return () => {};
	const never = unbroken(surface);
	const doc = main.ownerDocument, make = (name, css) => { const node = doc.createElement(name); node.style.cssText = css; return node; };
	const pageHeight = main.clientHeight, top = node => (node.getClientRects()[0]?.top ?? 0) - main.getBoundingClientRect().top;
	const fill = before => {
		const rest = make('div', FILL); before.before(rest);
		if (top(rest) < 1) { rest.remove(); return; }
		const height = Math.max(0, pageHeight - top(rest)); rest.style.height = height + 'px';
		if (Math.abs(before.getClientRects()[0].left - rest.getClientRects()[0].left) < 1) rest.style.height = height + 1 + 'px';
	};
	const moveOver = (outer, mark) => {
		let before = outer; while (/^H[1-6]$/.test(before.previousElementSibling?.tagName)) before = before.previousElementSibling;
		if (before === outer) { fill(before); return 0; }
		outer.before(mark); if (top(before) > 0) fill(before); const start = top(mark); mark.remove(); return start;
	};
	const outside = table => table.parentElement.matches('.table-scroll-wrap') ? table.parentElement : table;
	const join = unpaged(main);
	const plans = tables.map(table => ({table, widths: columnWidths(table), width: table.getBoundingClientRect().width}));
	for (const plan of plans) {
		const {table, widths, width} = plan, columns = plan.columns = make('colgroup', ''); for (const one of widths) columns.append(make('col', one ? `width:${one}px` : ''));
		for (const old of table.querySelectorAll(':scope>colgroup,:scope>col')) old.remove();
		table.prepend(columns); table.style.setProperty('table-layout', 'fixed', 'important'); table.style.setProperty('width', width + 'px', 'important');
	}
	for (const plan of plans) { plan.groups = rowGroups(plan.table); plan.edge = Math.max(0, plan.table.getBoundingClientRect().height - plan.groups.reduce((sum, group) => sum + group.height, 0)) + 2; }
	for (const plan of plans) {
		const caption = outside(plan.table).nextElementSibling; plan.tail = 0;
		if (!caption?.matches('[data-md-caption],.rapier-table-caption')) continue;
		const own = caption.getBoundingClientRect(); plan.tail = Math.max(0, own.bottom - outside(plan.table).getBoundingClientRect().bottom); if (plan.tail > pageHeight / 4) plan.tail = 0;
	}
	join();
	return within => { for (const plan of plans) {
		const {table, groups, widths, columns, edge, tail} = plan; if (plan.done || !within.contains(table)) continue; plan.done = true;
		const outer = outside(table), mark = make('div', FILL);
		outer.before(mark); let start = top(mark); mark.remove();
		if (groups.reduce((sum, group) => sum + group.height, 0) <= pageHeight - start - edge - tail) continue;
		const heads = groups.findIndex(group => !group.head), first = heads > 0 ? groups.slice(0, heads + 1) : groups.slice(0, 1);
		if (first.reduce((sum, group) => sum + group.height, 0) > pageHeight - start - edge - (first.length === groups.length ? tail : 0) && start > 0) start = moveOver(outer, mark);
		const headed = groups.filter(group => group.head).reduce((sum, group) => sum + group.height, 0), repeats = headed > 0 && headed < pageHeight / 4 && heads > 0;
		const next = (from, rows) => {
			const piece = from.cloneNode(false); piece.removeAttribute('id'); piece.append(columns.cloneNode(true)); piece._rapierWhole = table;
			if (repeats) { const head = table.tHead.cloneNode(true); head.setAttribute('data-rapier-repeats', ''); for (const node of [head, ...head.querySelectorAll('[id]')]) node.removeAttribute('id'); piece.append(head); }
			for (const row of rows) {
				const section = row.parentElement; let into = piece;
				if (section.localName !== 'table') { into = piece.lastElementChild; if (into.from !== section) { into = section.cloneNode(false); into.removeAttribute('id'); into.from = section; piece.append(into); } }
				into.append(row);
			}
			for (const section of from.querySelectorAll(':scope>:is(thead,tbody,tfoot)')) if (!section.rows.length) section.remove();
			return piece;
		};
		let part = table, block = outer, rest = groups.slice();
		for (;;) {
			const space = pageHeight - start - edge - (repeats && part !== table ? headed : 0); let used = 0, count = 0;
			while (count < rest.length && (!count || used + rest[count].height <= space + .5)) used += rest[count++].height;
			const least = part === table && heads > 0 ? heads + 1 : 1;
			if (count === rest.length && count > least && used + tail > space + .5) count--;
			const tall = count === 1 && rest[0].height > space ? rest[0].rows : null;
			if (count === rest.length) { if (tall) letBreak(part, tall, never && widths); break; }
			const piece = next(part, rest.slice(count).flatMap(group => group.rows));
			let after = piece; if (outer !== table) { after = block.cloneNode(false); after.removeAttribute('id'); after.append(piece); }
			block.style.setProperty('margin-bottom', '0', 'important'); block.after(after);
			while (count > 1 && block.getClientRects().length > 1) for (const row of rest[--count].rows.toReversed()) {
				const from = row.parentElement; let into = piece;
				if (from.localName !== 'table') { into = piece.querySelector(':scope>:is(thead,tbody,tfoot):not([data-rapier-repeats])'); if (into?.from !== from) { into = from.cloneNode(false); into.removeAttribute('id'); into.from = from; (piece.querySelector(':scope>[data-rapier-repeats]') || columnsOf(piece)).after(into); } }
				if (into === piece) columnsOf(piece).after(row); else into.prepend(row);
				if (from !== part && !from.rows.length) from.remove();
			}
			if (tall) letBreak(part, tall, never && widths);
			fill(after);
			rest = rest.slice(count); part = piece; block = after; start = 0;
		}
	} };
}
const columnsOf = table => table.querySelector(':scope>colgroup');
function letBreak(table, rows, widths) {
	for (const row of rows) row.style.setProperty('break-inside', 'auto', 'important');
	if (!widths) return;
	for (const node of [table, ...table.querySelectorAll(':scope>:is(thead,tbody,tfoot)')]) node.style.setProperty('display', 'block', 'important');
	columnsOf(table)?.remove();
	for (const row of table.rows) {
		row.style.setProperty('display', 'flex', 'important'); row.style.setProperty('break-inside', 'auto', 'important'); let at = 0;
		for (const cell of row.cells) {
			const width = widths.slice(at, at += cell.colSpan).reduce((sum, one) => sum + one, 0);
			cell.style.cssText += `;display:block!important;box-sizing:border-box!important;flex:0 0 ${width}px!important;width:${width}px!important`;
		}
	}
}
