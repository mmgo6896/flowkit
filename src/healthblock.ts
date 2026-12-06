import { MarkdownRenderChild, TFile } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { healthData } from "./health";
import { curve } from "./charts";
import { dailyNotesByDate } from "./services";

/**
 * ```flowkit-health``` on the 健康 page: the numbers written in the daily notes (睡眠 / 精力 / 运动 / 步数 /
 * 喝水 / 体重) for the last 30 days — per metric the latest value, the 30-day average and a curve —
 * then the last 14 days as a table (click a date to open that daily note). Refreshes as you type.
 */

const DAYS = 30;
const ROWS = 14;

function fmt(v: number | null | undefined, step = 1): string {
	if (v == null || !Number.isFinite(v)) return "—";
	const digits = step < 1 ? 1 : 0;
	return v.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function renderHealthBlock(p: FlowKitPlugin, el: HTMLElement) {
	el.empty();
	const root = el.createDiv("fk-hb");
	const data = healthData(p);
	const days: string[] = [];
	for (let i = DAYS - 1; i >= 0; i--) days.push(moment().subtract(i, "day").format("YYYY-MM-DD"));
	const any = days.some((d) => data.has(d));
	if (!any) {
		root.createDiv({ cls: "fk-hb-empty", text: "最近 30 天的日笔记里还没有身体数据。在侧栏「身体」或日笔记的属性里填写后，这里会自动出现。" });
		return;
	}

	const grid = root.createDiv("fk-hb-grid");
	for (const m of p.settings.health) {
		const pts = days.map((d) => ({ d, v: data.get(d)?.[m.key] })).filter((x): x is { d: string; v: number } => x.v != null);
		const card = grid.createDiv("fk-hb-card");
		const head = card.createDiv("fk-hb-head");
		head.createSpan({ cls: "fk-hb-name", text: `${m.icon} ${m.key}` });
		const last = pts[pts.length - 1];
		const big = card.createDiv("fk-hb-big");
		big.createSpan({ text: fmt(last?.v, m.step) });
		big.createSpan({ cls: "fk-hb-unit", text: m.unit });
		const avg = pts.length ? pts.reduce((a, b) => a + b.v, 0) / pts.length : null;
		const sub = card.createDiv("fk-hb-sub");
		sub.setText(pts.length ? `均 ${fmt(avg, m.step)}${m.goal ? ` · 目标 ${fmt(m.goal, m.step)}` : ""}` : "最近 30 天没有记录");
		sub.title = `最近 30 天记了 ${pts.length} 天`;
		if (m.goal && avg != null) card.toggleClass("is-met", avg >= m.goal);
		// weight changes by tenths: scale to its own range; the rest start at zero
		if (pts.length >= 2) curve(card, pts.map((x) => x.v), pts.map((x) => moment(x.d).format("M/D")), 150, m.key !== "体重");
	}

	// the last two weeks as a table
	const files = dailyNotesByDate(p);
	const table = root.createEl("table", { cls: "fk-hb-table" });
	const hr = table.createEl("thead").createEl("tr");
	hr.createEl("th", { text: "日期" });
	for (const m of p.settings.health) hr.createEl("th", { text: m.key });
	const tb = table.createEl("tbody");
	for (const d of days.slice(-ROWS).reverse()) {
		const row = data.get(d);
		const tr = tb.createEl("tr");
		const td = tr.createEl("td");
		const f = files.get(d);
		const label = `${moment(d).format("M/D")} 周${"日一二三四五六"[moment(d).day()]}`;
		if (f instanceof TFile) {
			const a = td.createEl("a", { cls: "internal-link", text: label, href: f.path });
			a.onclick = (e) => {
				e.preventDefault();
				void p.app.workspace.getLeaf(e.ctrlKey || e.metaKey).openFile(f);
			};
		} else td.setText(label);
		for (const m of p.settings.health) {
			const v = row?.[m.key];
			const cell = tr.createEl("td", { text: fmt(v, m.step) });
			if (v != null && m.goal) cell.toggleClass(v >= m.goal ? "is-met" : "is-low", true);
		}
	}
}

export function registerHealthBlock(p: FlowKitPlugin) {
	p.registerMarkdownCodeBlockProcessor("flowkit-health", (_src, el, ctx) => {
		const child = new MarkdownRenderChild(el);
		ctx.addChild(child);
		renderHealthBlock(p, el);
		// redraw when a daily note's numbers change
		let t: number | undefined;
		child.registerEvent(
			p.app.metadataCache.on("changed", (f) => {
				if (![...dailyNotesByDate(p).values()].includes(f)) return;
				window.clearTimeout(t);
				t = window.setTimeout(() => renderHealthBlock(p, el), 500);
			}),
		);
	});
}

/** put the block at the top of the 健康 page once (above its table) */
export async function addHealthBlock(p: FlowKitPlugin): Promise<boolean> {
	const s = p.settings;
	if ((s.done ?? []).includes("health-block")) return false;
	const page = p.app.metadataCache.getFirstLinkpathDest("健康", "");
	let added = false;
	if (page instanceof TFile && page.path === "健康/健康.md") {
		const t = await p.app.vault.read(page);
		if (!t.includes("```flowkit-health")) {
			const block = "```flowkit-health\n```\n\n";
			const fmEnd = t.match(/^---\n[\s\S]*?\n---\n?/)?.[0] ?? "";
			await p.app.vault.modify(page, `${fmEnd}${block}${t.slice(fmEnd.length).replace(/^\n+/, "")}`);
			added = true;
		}
	}
	(s.done ??= []).push("health-block");
	await p.saveSettings();
	return added;
}
