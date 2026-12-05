
import { moment, Moment, MomentInput } from "./moment";

const NS = "http://www.w3.org/2000/svg";

function svg(parent: HTMLElement, w: number, h: number, cls = ""): SVGSVGElement {
	const s = document.createElementNS(NS, "svg");
	s.setAttribute("viewBox", `0 0 ${w} ${h}`);
	s.setAttribute("class", `fk-svg ${cls}`);
	parent.appendChild(s);
	return s;
}

function node<K extends keyof SVGElementTagNameMap>(parent: Element, tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
	const e = document.createElementNS(NS, tag);
	for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
	parent.appendChild(e);
	return e;
}

function title(e: Element, text: string) {
	const t = document.createElementNS(NS, "title");
	t.textContent = text;
	e.appendChild(t);
}

/** progress ring 0..1 */
export function ring(parent: HTMLElement, value: number, label: string, sub: string, size = 120, tone = "accent") {
	const wrap = parent.createDiv("fk-ring");
	const s = svg(wrap, size, size);
	s.setAttribute("width", String(size));
	s.setAttribute("height", String(size));
	const r = size / 2 - 9;
	const c = 2 * Math.PI * r;
	node(s, "circle", { cx: size / 2, cy: size / 2, r, class: "fk-ring-track", "stroke-width": 9, fill: "none" });
	const arc = node(s, "circle", {
		cx: size / 2, cy: size / 2, r, class: `fk-ring-bar tone-${tone}`, "stroke-width": 9, fill: "none",
		"stroke-linecap": "round", "stroke-dasharray": `${c * Math.max(0, Math.min(1, value))} ${c}`,
		transform: `rotate(-90 ${size / 2} ${size / 2})`,
	});
	title(arc, `${label} ${(value * 100).toFixed(1)}%`);
	const center = wrap.createDiv("fk-ring-center");
	center.createDiv({ cls: "fk-ring-value", text: `${Math.round(value * 100)}%` });
	center.createDiv({ cls: "fk-ring-label", text: label });
	if (sub) wrap.createDiv({ cls: "fk-ring-sub", text: sub });
	return wrap;
}

/** github-style heatmap; data key = YYYY-MM-DD */
export function heatmap(parent: HTMLElement, data: Map<string, number>, days = 182, unit = "") {
	const wrap = parent.createDiv("fk-heatmap");
	const end = moment().startOf("day");
	const start = end.clone().subtract(days - 1, "d").startOf("isoWeek");
	const weeks = Math.ceil((end.diff(start, "d") + 1) / 7);
	const cell = 12, gap = 3, top = 16, left = 22;
	const natural = left + weeks * (cell + gap);
	const s = svg(wrap, natural, top + 7 * (cell + gap));
	s.style.width = `${Math.round(natural * 1.35)}px`;
	s.style.maxWidth = "100%";
	const max = Math.max(1, ...data.values());
	let lastMonth = -1;
	for (let w = 0; w < weeks; w++) {
		for (let d = 0; d < 7; d++) {
			const day = start.clone().add(w * 7 + d, "d");
			if (day.isAfter(end)) continue;
			const key = day.format("YYYY-MM-DD");
			const v = data.get(key) ?? 0;
			const lvl = v === 0 ? 0 : Math.min(4, Math.ceil((v / max) * 4));
			const r = node(s, "rect", { x: left + w * (cell + gap), y: top + d * (cell + gap), width: cell, height: cell, rx: 3, class: `fk-heat l${lvl}` });
			title(r, `${key}：${v}${unit}`);
			if (d === 0 && day.month() !== lastMonth) {
				lastMonth = day.month();
				const t = node(s, "text", { x: left + w * (cell + gap), y: 11, class: "fk-axis" });
				t.textContent = `${day.month() + 1}月`;
			}
		}
	}
	["一", "三", "五"].forEach((t, i) => {
		const e = node(s, "text", { x: 0, y: top + (i * 2) * (cell + gap) + cell - 2, class: "fk-axis" });
		e.textContent = t;
	});
	const legend = wrap.createDiv("fk-heat-legend");
	legend.createSpan({ text: "少" });
	for (let i = 0; i <= 4; i++) legend.createSpan({ cls: `fk-heat-key l${i}` });
	legend.createSpan({ text: "多" });
	return wrap;
}

export interface Bar {
	label: string;
	value: number;
	tone?: string;
	onClick?: () => void;
}

export function hbars(parent: HTMLElement, bars: Bar[], unit = "") {
	const wrap = parent.createDiv("fk-hbars");
	const max = Math.max(1, ...bars.map((b) => b.value));
	for (const b of bars) {
		const row = wrap.createDiv("fk-hbar");
		if (b.onClick) {
			row.addClass("is-clickable");
			row.onclick = b.onClick;
		}
		row.createDiv({ cls: "fk-hbar-label", text: b.label });
		const track = row.createDiv("fk-hbar-track");
		const fill = track.createDiv(`fk-hbar-fill tone-${b.tone ?? "accent"}`);
		fill.style.width = `${(b.value / max) * 100}%`;
		row.createDiv({ cls: "fk-hbar-value", text: `${b.value}${unit}` });
	}
	return wrap;
}

export function vbars(parent: HTMLElement, bars: Bar[], h = 140) {
	const wrap = parent.createDiv("fk-vbars");
	const w = Math.max(240, bars.length * 26);
	const s = svg(wrap, w, h + 20);
	const max = Math.max(1, ...bars.map((b) => b.value));
	const bw = w / bars.length;
	bars.forEach((b, i) => {
		const bh = (b.value / max) * (h - 8);
		const r = node(s, "rect", { x: i * bw + bw * 0.2, y: h - bh, width: bw * 0.6, height: Math.max(bh, b.value ? 2 : 0), rx: 4, class: `fk-vbar tone-${b.tone ?? "accent"}` });
		title(r, `${b.label}：${b.value}`);
		const t = node(s, "text", { x: i * bw + bw / 2, y: h + 15, "text-anchor": "middle", class: "fk-axis" });
		t.textContent = b.label;
	});
	return wrap;
}

export interface Slice {
	label: string;
	value: number;
	tone: string;
}

export function donut(parent: HTMLElement, slices: Slice[], centerText: string, centerSub: string) {
	const wrap = parent.createDiv("fk-donut");
	const size = 140, r = 52, sw = 18;
	const s = svg(wrap, size, size);
	const total = slices.reduce((a, b) => a + b.value, 0);
	const c = 2 * Math.PI * r;
	let off = 0;
	node(s, "circle", { cx: size / 2, cy: size / 2, r, fill: "none", "stroke-width": sw, class: "fk-ring-track" });
	for (const sl of slices) {
		if (!sl.value || !total) continue;
		const len = (sl.value / total) * c;
		const e = node(s, "circle", {
			cx: size / 2, cy: size / 2, r, fill: "none", "stroke-width": sw, class: `fk-donut-seg tone-${sl.tone}`,
			"stroke-dasharray": `${Math.max(0, len - 2)} ${c}`, "stroke-dashoffset": -off, transform: `rotate(-90 ${size / 2} ${size / 2})`,
		});
		title(e, `${sl.label}：${sl.value}`);
		off += len;
	}
	const center = wrap.createDiv("fk-ring-center");
	center.createDiv({ cls: "fk-ring-value", text: centerText });
	center.createDiv({ cls: "fk-ring-label", text: centerSub });
	const legend = parent.createDiv("fk-legend");
	for (const sl of slices) {
		const it = legend.createDiv("fk-legend-item");
		it.createSpan({ cls: `fk-dot tone-${sl.tone}` });
		it.createSpan({ text: sl.label });
		it.createSpan({ cls: "fk-legend-val", text: String(sl.value) });
	}
	return wrap;
}

/** smooth area curve; handles negative values with a zero line */
export function curve(parent: HTMLElement, values: number[], labels: string[], h = 120, fromZero = true) {
	const wrap = parent.createDiv("fk-curve");
	const w = 520;
	const s = svg(wrap, w, h + 18);
	let max = Math.max(0, ...values);
	let min = Math.min(0, ...values);
	if (!fromZero && values.length) {
		const lo = Math.min(...values), hi = Math.max(...values);
		const pad = Math.max((hi - lo) * 0.25, 0.5);
		min = lo - pad;
		max = hi + pad;
	}
	const span = max - min || 1;
	const yOf = (v: number) => h - 6 - ((v - min) / span) * (h - 16);
	const step = values.length > 1 ? w / (values.length - 1) : w;
	const pts = values.map((v, i) => [i * step, yOf(v)]);
	if (!pts.length) return wrap;
	let d = `M ${pts[0][0]} ${pts[0][1]}`;
	for (let i = 1; i < pts.length; i++) {
		const [x0, y0] = pts[i - 1];
		const [x1, y1] = pts[i];
		const cx = (x0 + x1) / 2;
		d += ` C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`;
	}
	const zero = fromZero ? yOf(0) : h - 6;
	node(s, "path", { d: `${d} L ${pts[pts.length - 1][0]} ${zero} L 0 ${zero} Z`, class: "fk-curve-area" });
	if (!fromZero) {
		for (const v of [min + (max - min) * 0.2, max - (max - min) * 0.2]) {
			const t = node(s, "text", { x: 2, y: yOf(v) - 3, class: "fk-axis" });
			t.textContent = String(Math.round(v * 10) / 10);
		}
	}
	if (min < 0) node(s, "line", { x1: 0, x2: w, y1: zero, y2: zero, class: "fk-zero-line" });
	node(s, "path", { d, class: "fk-curve-line", fill: "none" });
	pts.forEach(([x, y], i) => {
		const c = node(s, "circle", { cx: x, cy: y, r: 3, class: `fk-curve-dot ${values[i] < 0 ? "is-neg" : ""}` });
		title(c, `${labels[i]}：${values[i]}`);
		if (values.length <= 14 || i % Math.ceil(values.length / 10) === 0) {
			const t = node(s, "text", { x, y: h + 14, "text-anchor": i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle", class: "fk-axis" });
			t.textContent = labels[i];
		}
	});
	return wrap;
}

/** bars that can go below zero */
export function pnlBars(parent: HTMLElement, bars: { label: string; value: number }[], h = 130) {
	const wrap = parent.createDiv("fk-vbars");
	const w = Math.max(240, bars.length * 26);
	const s = svg(wrap, w, h + 20);
	const max = Math.max(0, ...bars.map((b) => b.value));
	const min = Math.min(0, ...bars.map((b) => b.value));
	const span = max - min || 1;
	const zero = 4 + (max / span) * (h - 8);
	const bw = w / Math.max(1, bars.length);
	node(s, "line", { x1: 0, x2: w, y1: zero, y2: zero, class: "fk-zero-line" });
	bars.forEach((b, i) => {
		const bh = (Math.abs(b.value) / span) * (h - 8);
		const r = node(s, "rect", { x: i * bw + bw * 0.2, y: b.value >= 0 ? zero - bh : zero, width: bw * 0.6, height: Math.max(bh, b.value ? 2 : 0), rx: 3, class: `fk-vbar ${b.value < 0 ? "tone-down" : "tone-up"}` });
		title(r, `${b.label}：${b.value}`);
		const t = node(s, "text", { x: i * bw + bw / 2, y: h + 15, "text-anchor": "middle", class: "fk-axis" });
		t.textContent = b.label;
	});
	return wrap;
}

/** stacked horizontal composition bar */
export function stack(parent: HTMLElement, label: string, parts: Slice[], onClick?: () => void) {
	const row = parent.createDiv("fk-stack-row");
	if (onClick) {
		row.addClass("is-clickable");
		row.onclick = onClick;
	}
	row.createDiv({ cls: "fk-stack-label", text: label });
	const bar = row.createDiv("fk-stack-bar");
	const total = parts.reduce((a, b) => a + b.value, 0);
	for (const p of parts) {
		if (!p.value) continue;
		const seg = bar.createDiv(`fk-stack-seg tone-${p.tone}`);
		seg.style.flexGrow = String(p.value);
		seg.setAttr("aria-label", `${p.label} ${p.value}`);
		seg.title = `${p.label}：${p.value}`;
	}
	if (!total) bar.createDiv({ cls: "fk-stack-empty", text: "空" });
	row.createDiv({ cls: "fk-stack-total", text: String(total) });
	return row;
}

/** treemap (squarified-lite: slice and dice alternating) */
export function treemap(parent: HTMLElement, items: { label: string; value: number; tone: string; onClick?: () => void }[], w = 560, h = 240) {
	const wrap = parent.createDiv("fk-treemap");
	wrap.style.aspectRatio = `${w} / ${h}`;
	const list = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value);
	const layout = (arr: typeof list, x: number, y: number, ww: number, hh: number, horizontal: boolean) => {
		if (!arr.length) return;
		if (arr.length === 1) {
			place(arr[0], x, y, ww, hh);
			return;
		}
		const total = arr.reduce((a, b) => a + b.value, 0);
		let acc = 0, split = 0;
		while (split < arr.length - 1 && acc + arr[split].value <= total / 2) acc += arr[split++].value;
		if (split === 0) acc = arr[split++].value;
		const ratio = acc / total;
		if (horizontal) {
			layout(arr.slice(0, split), x, y, ww * ratio, hh, !horizontal);
			layout(arr.slice(split), x + ww * ratio, y, ww * (1 - ratio), hh, !horizontal);
		} else {
			layout(arr.slice(0, split), x, y, ww, hh * ratio, !horizontal);
			layout(arr.slice(split), x, y + hh * ratio, ww, hh * (1 - ratio), !horizontal);
		}
	};
	const place = (it: (typeof list)[number], x: number, y: number, ww: number, hh: number) => {
		const c = wrap.createDiv(`fk-tm-cell tone-${it.tone}`);
		c.style.left = `${(x / w) * 100}%`;
		c.style.top = `${(y / h) * 100}%`;
		c.style.width = `${(ww / w) * 100}%`;
		c.style.height = `${(hh / h) * 100}%`;
		c.createDiv({ cls: "fk-tm-label", text: it.label });
		c.createDiv({ cls: "fk-tm-value", text: String(it.value) });
		c.title = `${it.label}：${it.value}`;
		if (it.onClick) c.onclick = it.onClick;
	};
	layout(list, 0, 0, w, h, true);
	if (!list.length) wrap.createDiv({ cls: "fk-empty", text: "暂无数据" });
	return wrap;
}

export const TONES = ["accent", "blue", "violet", "amber", "rose", "teal", "slate"];
