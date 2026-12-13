import { MarkdownRenderChild, TFile, normalizePath } from "obsidian";
import { moment, Moment } from "./moment";
import type FlowKitPlugin from "./main";
import { healthData } from "./health";
import { asArray, ensureFolder, fm, isBloggerPage, isExcluded } from "./utils";

/**
 * Two live blocks:
 *  ```flowkit-review```  on 笔记/每周回顾.md — what came in this week, what still waits to be sorted,
 *                       博主 without a 可信度, body numbers this week vs last, this week's 交易复盘.
 *  ```flowkit-adopted``` on a 博主 page — the 交易复盘 whose 参考 points at this person or at
 *                       something they wrote: the evidence for 可信度.
 */

const linkName = (v: string) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();

function link(p: FlowKitPlugin, el: HTMLElement, f: TFile, text = f.basename) {
	const a = el.createEl("a", { cls: "internal-link", text, href: f.path });
	a.onclick = (e) => {
		e.preventDefault();
		void p.app.workspace.getLeaf(e.ctrlKey || e.metaKey).openFile(f);
	};
}

function section(root: HTMLElement, title: string, note?: string): HTMLElement {
	const s = root.createDiv("fk-rv-sec");
	const h = s.createDiv("fk-rv-head");
	h.createSpan({ cls: "fk-rv-title", text: title });
	if (note) h.createSpan({ cls: "fk-rv-note", text: note });
	return s;
}

function list(p: FlowKitPlugin, sec: HTMLElement, files: TFile[], meta: (f: TFile) => string, empty: string, max = 12) {
	if (!files.length) {
		sec.createDiv({ cls: "fk-rv-empty", text: empty });
		return;
	}
	const ul = sec.createEl("ul", { cls: "fk-rv-list" });
	for (const f of files.slice(0, max)) {
		const li = ul.createEl("li");
		link(p, li, f);
		const m = meta(f);
		if (m) li.createSpan({ cls: "fk-rv-meta", text: m });
	}
	if (files.length > max) sec.createDiv({ cls: "fk-rv-empty", text: `还有 ${files.length - max} 篇` });
}

const isCollected = (p: FlowKitPlugin, f: TFile) => {
	const front = fm(p.app, f);
	return !!String(front["链接"] ?? "").trim() || asArray(front["来源"]).length > 0;
};

export function renderReview(p: FlowKitPlugin, el: HTMLElement) {
	el.empty();
	const s = p.settings;
	const root = el.createDiv("fk-rv");
	const start = moment().startOf("isoWeek");
	const lastStart = start.clone().subtract(1, "week");
	root.createDiv({ cls: "fk-rv-range", text: `本周 ${start.format("M/D")} – ${start.clone().add(6, "day").format("M/D")}` });
	const files = p.app.vault.getMarkdownFiles().filter((f) => !isExcluded(s, f.path));
	const note = s.dirs.note || "笔记";
	const diary = s.capture.dailyFolder;

	// 1 本周新进的资料
	const newIn = files.filter((f) => isCollected(p, f) && !isBloggerPage(f) && f.stat.ctime >= start.valueOf()).sort((a, b) => b.stat.ctime - a.stat.ctime);
	list(p, section(root, "本周新进的资料", `${newIn.length} 篇`), newIn, (f) => f.parent?.path ?? "", "这周还没有新资料");

	// 2 待整理
	const waiting = files.filter((f) => f.parent?.path === note && isCollected(p, f) && !f.path.startsWith(`${diary}/`)).sort((a, b) => b.stat.ctime - a.stat.ctime);
	list(p, section(root, "待整理", waiting.length ? `${waiting.length} 篇还在「${note}」里，拖进对应的领域` : ""), waiting, (f) => moment(f.stat.ctime).format("M/D"), "都整理好了");

	// 3 博主档案待补
	const unrated = files.filter((f) => isBloggerPage(f) && !String(fm(p.app, f)["可信度"] ?? "").trim());
	list(p, section(root, "博主档案待补", unrated.length ? "还没填可信度" : ""), unrated, (f) => String(fm(p.app, f)["平台"] ?? ""), "每个博主都评过了");

	// 4 身体：本周 vs 上周
	const sec4 = section(root, "身体", "本周平均 · 上周平均");
	const data = healthData(p);
	const avg = (from: Moment, key: string) => {
		const v: number[] = [];
		for (let i = 0; i < 7; i++) {
			const x = data.get(from.clone().add(i, "day").format("YYYY-MM-DD"))?.[key];
			if (x != null) v.push(x);
		}
		return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
	};
	const grid = sec4.createDiv("fk-rv-health");
	let any = false;
	for (const m of s.health) {
		const a = avg(start, m.key);
		const b = avg(lastStart, m.key);
		if (a == null && b == null) continue;
		any = true;
		const cell = grid.createDiv("fk-rv-h");
		cell.createDiv({ cls: "fk-rv-h-name", text: `${m.icon} ${m.key}` });
		const fmt = (x: number | null) => (x == null ? "—" : x.toLocaleString("zh-CN", { maximumFractionDigits: (m.step ?? 1) < 1 ? 1 : 0 }));
		const v = cell.createDiv({ cls: "fk-rv-h-val" });
		v.createSpan({ text: fmt(a) });
		v.createSpan({ cls: "fk-rv-h-prev", text: ` · ${fmt(b)}` });
		if (a != null && b != null && a !== b) {
			const better = m.key === "体重" ? a < b : a > b;
			v.createSpan({ cls: better ? "fk-rv-up" : "fk-rv-down", text: a > b ? " ↑" : " ↓" });
		}
	}
	if (!any) sec4.createDiv({ cls: "fk-rv-empty", text: "这两周还没有身体数据" });

	// 5 本周交易复盘
	const trades = files
		.filter((f) => String(fm(p.app, f)["复盘类型"] ?? "") === "交易")
		.filter((f) => {
			const d = moment(String(fm(p.app, f)["日期"] ?? ""), "YYYY-MM-DD", true);
			return (d.isValid() ? d : moment(f.stat.ctime)).isSameOrAfter(start, "day");
		})
		.sort((a, b) => b.basename.localeCompare(a.basename));
	list(p, section(root, "本周交易复盘", `${trades.length} 篇`), trades, (f) => {
		const front = fm(p.app, f);
		return [front["盈亏"] != null && front["盈亏"] !== "" ? `盈亏 ${front["盈亏"]}` : "", front["犯错"] ? `犯错 ${front["犯错"]}` : ""].filter(Boolean).join(" · ");
	}, "这周没有交易复盘");
}

/** the 交易复盘 that cite this person (参考: [[Mistery]]) or something they wrote (参考: [[趋势的底层逻辑]]) */
export function adoptedBy(p: FlowKitPlugin, person: TFile): { review: TFile; cited: TFile[] }[] {
	const out: { review: TFile; cited: TFile[] }[] = [];
	for (const f of p.app.vault.getMarkdownFiles()) {
		const refs = asArray(fm(p.app, f)["参考"]).map(linkName).filter(Boolean);
		if (!refs.length) continue;
		const cited: TFile[] = [];
		for (const r of refs) {
			const t = p.app.metadataCache.getFirstLinkpathDest(r, f.path);
			if (!t) continue;
			if (t === person) cited.push(t);
			else if (asArray(fm(p.app, t)["来源"]).map(linkName).includes(person.basename)) cited.push(t);
		}
		if (cited.length) out.push({ review: f, cited });
	}
	return out.sort((a, b) => b.review.basename.localeCompare(a.review.basename));
}

export function renderAdopted(p: FlowKitPlugin, el: HTMLElement, sourcePath: string) {
	el.empty();
	const person = p.app.vault.getAbstractFileByPath(sourcePath);
	const root = el.createDiv("fk-rv fk-rv-adopted");
	if (!(person instanceof TFile)) return;
	const rows = adoptedBy(p, person);
	if (!rows.length) {
		root.createDiv({ cls: "fk-rv-empty", text: `还没有交易复盘参考过${person.basename}。在交易复盘的「参考」里填上他的帖子（或他的名字），这里会自动列出来。` });
		return;
	}
	const ul = root.createEl("ul", { cls: "fk-rv-list" });
	for (const r of rows) {
		const li = ul.createEl("li");
		link(p, li, r.review);
		const front = fm(p.app, r.review);
		const meta = li.createSpan({ cls: "fk-rv-meta" });
		const cited = r.cited.filter((c) => c !== person);
		if (cited.length) {
			meta.appendText("参考 ");
			cited.forEach((c, i) => {
				if (i) meta.appendText("、");
				link(p, meta, c);
			});
		}
		if (front["盈亏"] != null && front["盈亏"] !== "") meta.appendText(`${cited.length ? " · " : ""}盈亏 ${front["盈亏"]}`);
	}
}

export function registerReviewBlocks(p: FlowKitPlugin) {
	const live = (name: string, draw: (el: HTMLElement, path: string) => void) =>
		p.registerMarkdownCodeBlockProcessor(name, (_src, el, ctx) => {
			const child = new MarkdownRenderChild(el);
			ctx.addChild(child);
			draw(el, ctx.sourcePath);
			let t: number | undefined;
			child.registerEvent(
				p.app.metadataCache.on("changed", () => {
					window.clearTimeout(t);
					t = window.setTimeout(() => draw(el, ctx.sourcePath), 800);
				}),
			);
		});
	live("flowkit-review", (el) => renderReview(p, el));
	live("flowkit-adopted", (el, path) => renderAdopted(p, el, path));
}

/** 笔记/每周回顾.md, once */
export async function ensureReviewPage(p: FlowKitPlugin): Promise<void> {
	const s = p.settings;
	if ((s.done ?? []).includes("weekly-review")) return;
	const note = s.dirs.note || "笔记";
	const path = normalizePath(`${note}/每周回顾.md`);
	if (!p.app.vault.getAbstractFileByPath(path)) {
		await ensureFolder(p.app, note);
		await p.app.vault.create(path, "\n```flowkit-review\n```\n");
	}
	(s.done ??= []).push("weekly-review");
	await p.saveSettings();
}

/** 博主 pages get 「## 被我采用过的观点」 (before 「## 内容」); the 交易复盘 template gets 参考 */
export async function adoptedSections(p: FlowKitPlugin, templatePath: string): Promise<void> {
	const s = p.settings;
	if ((s.done ?? []).includes("adopted-views")) return;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (!isBloggerPage(f)) continue;
		await p.app.vault.process(f, (doc) => {
			if (doc.includes("```flowkit-adopted")) return doc;
			const block = "## 被我采用过的观点\n\n```flowkit-adopted\n```\n\n";
			const at = doc.search(/^## 内容/m);
			return at >= 0 ? `${doc.slice(0, at)}${block}${doc.slice(at)}` : `${doc.replace(/\s+$/, "")}\n\n${block}`;
		});
	}
	const tpl = p.app.vault.getAbstractFileByPath(templatePath);
	if (tpl instanceof TFile) {
		await p.app.vault.process(tpl, (doc) => (/^参考:/m.test(doc) ? doc : doc.replace(/^(犯错:.*)$/m, "$1\n参考:")));
	}
	(s.done ??= []).push("adopted-views");
	await p.saveSettings();
}

