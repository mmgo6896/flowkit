import { libraryMode, libraryFiles } from "./utils";
import { FilePickerModal, tradeArea } from "./core";
import { homeFile } from "./utils";
import { ItemView, TFile, WorkspaceLeaf, normalizePath, setIcon } from "obsidian";
import { moment, Moment, MomentInput } from "./moment";
import type FlowKitPlugin from "./main";
import { AreaHealthModal, CreateObjectModal, areaStats, groupFor, setStatus } from "./core";
import { curve, donut, hbars, heatmap, pnlBars, ring, stack, treemap, vbars, TONES } from "./charts";
import { agenda, collectReminders, openCheckboxes } from "./services";
import { KIND_LABEL, NoteUse, ObjectKind, OBJECT_KINDS, VISIBLE_KINDS, noteUse } from "./settings";
import { toggleTodo } from "./todos";
import { healthData, num } from "./health";
import { sourceNames, sourcePages } from "./sources";
import { DAY, asArray, cnDow, countWords, fileKind, fm, isExcluded, parseDate, relativeDay, shortWhen, ymd } from "./utils";

export const REPORT_VIEW = "flowkit-report";

interface Obj {
	file: TFile;
	kind: ObjectKind;
	status: string;
	use: NoteUse | null;
	created: number;
	modified: number;
	done: number | null;
	planEnd: Date | null;
}

const TABS = [
	["overview", "总览", "layout-dashboard"],
	["actions", "行动", "list-checks"],
	["trade", "交易", "candlestick-chart"],
	["health", "健康", "heart-pulse"],
	["tasks", "任务", "check-square"],
	["projects", "项目", "folder-kanban"],
	["notes", "笔记", "file-text"],
	["info", "信息", "bookmark"],
	["areas", "领域", "compass"],
	["time", "时间", "hourglass"],
] as const;
type Tab = (typeof TABS)[number][0];

const STATUS_LABEL: Record<string, string> = { Doing: "进行中", Todo: "待处理", Done: "已完成", "": "未设置" };
const INFO_LABEL: Record<string, string> = { Todo: "未读", Doing: "在读", Done: "已读", "": "未设置" };
const STATUS_TONE: Record<string, string> = { Doing: "accent", Todo: "amber", Done: "slate", "": "rose" };

export class ReportView extends ItemView {
	private tab: Tab;
	private objs: Obj[] = [];
	private body!: HTMLElement;
	private nav!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private p: FlowKitPlugin) {
		super(leaf);
		this.tab = (p.settings.report.defaultTab as Tab) || "overview";
		if (!this.visibleTabs().some(([id]) => id === this.tab)) this.tab = this.visibleTabs()[0]?.[0] ?? "overview";
	}
	getViewType() {
		return REPORT_VIEW;
	}
	getDisplayText() {
		return "FlowKit 报表";
	}
	getIcon() {
		return "presentation";
	}

	async onOpen() {
		this.containerEl.addClass("fk-root");
		this.contentEl.addClass("fk-report");
		this.addAction("refresh-cw", "刷新", () => this.refresh());
		this.registerEvent(this.p.app.metadataCache.on("resolved", () => this.debounced()));
		this.refresh();
	}

	private t: number | null = null;
	private debounced() {
		if (this.t) window.clearTimeout(this.t);
		this.t = window.setTimeout(() => this.refresh(), 1500);
	}

	showOverview() {
		this.tab = "overview";
		if (this.body) this.body.scrollTop = 0;
		this.refresh();
	}

	refresh() {
		try {
			this.render();
		} catch (e) {
			this.showError(e);
		}
	}

	private showError(e: unknown) {
		console.error("FlowKit report", e);
		const box = (this.body ?? this.contentEl).createDiv("fk-card fk-error");
		box.createDiv({ cls: "fk-card-title", text: "报表出错了 😵" });
		box.createEl("p", { cls: "fk-muted fk-small", text: "把这一块截图发给开发者（就是我）就能修：" });
		box.createEl("pre", { text: `页签：${this.tab}\n${e instanceof Error ? e.stack ?? e.message : String(e)}` });
	}

	private render() {
		this.collect();
		const scroll = this.body?.scrollTop ?? 0;
		this.contentEl.empty();
		const head = this.contentEl.createDiv("fk-report-head");
		const hero = head.createDiv("fk-hero");
		const now = moment();
		const date = hero.createDiv("fk-hero-date");
		date.createSpan({ cls: "fk-hero-md", text: now.format("MM.DD") });
		const side = date.createDiv("fk-hero-side");
		side.createDiv({ cls: "fk-hero-dow", text: `星期${cnDow(new Date())}` });
		side.createDiv({ cls: "fk-hero-week", text: `${now.year()} 年第 ${now.isoWeek()} 周` });
		const yr = (now.valueOf() - now.clone().startOf("year").valueOf()) / (now.clone().endOf("year").valueOf() - now.clone().startOf("year").valueOf());
		const band = hero.createDiv("fk-hero-year");
		band.createDiv("fk-hero-year-fill").style.width = `${(yr * 100).toFixed(1)}%`;
		hero.createDiv({ cls: "fk-hero-year-label", text: `今年已过 ${Math.round(yr * 100)}%，还剩 ${now.clone().endOf("year").diff(now, "days")} 天` });
		this.nav = head.createDiv("fk-report-nav");
		for (const [id, label, icon] of this.visibleTabs()) {
			const b = this.nav.createDiv({ cls: `fk-report-tab ${this.tab === id ? "is-active" : ""}` });
			setIcon(b.createSpan(), icon);
			b.createSpan({ text: label });
			b.onclick = () => {
				this.tab = id;
				this.refresh();
			};
		}
		this.body = this.contentEl.createDiv("fk-report-body");
		const fn: Record<Tab, () => void | Promise<void>> = {
			overview: this.overview, actions: this.actions, trade: this.trade, health: this.health, tasks: () => this.objectTab("Task"), projects: () => this.objectTab("Project"),
			notes: this.notes, info: this.info, areas: this.areas, time: this.time,
		};
		try {
			const r = fn[this.tab].call(this);
			if (r instanceof Promise) r.catch((e) => this.showError(e));
		} catch (e) {
			this.showError(e);
		}
		this.body.scrollTop = scroll;
	}

	private visibleTabs() {
		const want = this.p.settings.report.tabs;
		const list = TABS.filter(([id]) => !want?.length || want.includes(id));
		return list.length ? list : [...TABS];
	}

	/* ---------- health ---------- */
	private health() {
		const data = healthData(this.p);
		const metrics = this.p.settings.health;
		const M = (k: string) => metrics.find((m) => m.key === k);
		const days = (n: number) => [...Array(n)].map((_, i) => moment().subtract(n - 1 - i, "d").format("YYYY-MM-DD"));
		const vals = (key: string, keys: string[]) => keys.map((d) => data.get(d)?.[key]).filter((v): v is number => v != null);
		const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
		const r1 = (v: number | null, d = 1) => (v == null ? "—" : String(Math.round(v * 10 ** d) / 10 ** d));
		if (!data.size) {
			const c = this.card(this.body, "健康");
			c.createDiv({ cls: "fk-empty", text: "还没有身体数据。在侧栏「身体」页签里填今天的睡眠、精力、运动……，数据会写进日笔记，这里自动出统计。" });
			const b = c.createEl("button", { cls: "mod-cta", text: "去填今天的数据" });
			b.onclick = () => void this.p.openPanel("checkin");
			return;
		}
		const w7 = days(7), w30 = days(30), w90 = days(90);
		const kpis = this.body.createDiv("fk-kpi-row");
		const k = (key: string, value: string, label: string, sub: string, tone: string) => {
			if (M(key)) this.kpi(kpis, value, label, sub, undefined, tone);
		};
		const sleep7 = avg(vals("睡眠", w7));
		k("睡眠", r1(sleep7), "近 7 天平均睡眠", `目标 ${M("睡眠")?.goal ?? "—"} 小时`, sleep7 != null && sleep7 < (M("睡眠")?.goal ?? 0) ? "rose" : "accent");
		k("精力", r1(avg(vals("精力", w7))), "近 7 天平均精力", "1 很差 · 5 很好", "violet");
		k("运动", String(vals("运动", w7).reduce((a, b) => a + b, 0)), "近 7 天运动（分钟）", `${vals("运动", w7).filter((v) => v > 0).length} 天有运动`, "teal");
		k("步数", r1(avg(vals("步数", w7)), 0), "近 7 天日均步数", "", "blue");
		k("喝水", r1(avg(vals("喝水", w7))), "近 7 天日均喝水（杯）", "", "blue");
		const weights = w90.map((d) => data.get(d)?.["体重"]).filter((v): v is number => v != null);
		if (M("体重")) {
			const last = weights[weights.length - 1];
			const first = vals("体重", w30)[0];
			k("体重", last != null ? r1(last) : "—", "最新体重（kg）", last != null && first != null ? `30 天 ${last - first >= 0 ? "+" : ""}${r1(last - first)} kg` : "", "amber");
		}

		const g = this.grid("2");
		if (M("睡眠")) curve(this.card(g, "睡眠 · 近 30 天（小时）"), w30.map((d) => data.get(d)?.["睡眠"] ?? 0), w30.map((d) => d.slice(5)));
		if (M("精力")) curve(this.card(g, "精力 · 近 30 天"), w30.map((d) => data.get(d)?.["精力"] ?? 0), w30.map((d) => d.slice(5)));
		const g2 = this.grid("2");
		if (M("运动")) {
			const weeks = [...Array(12)].map((_, i) => moment().startOf("isoWeek").subtract(11 - i, "w"));
			vbars(this.card(g2, "每周运动（分钟）"), weeks.map((wk) => ({
				label: wk.format("M/D"),
				value: [...Array(7)].map((_, j) => data.get(wk.clone().add(j, "d").format("YYYY-MM-DD"))?.["运动"] ?? 0).reduce((a, b) => a + b, 0),
				tone: "teal",
			})), 120);
		}
		if (M("体重") && weights.length >= 2) {
			const wd = w90.filter((d) => data.get(d)?.["体重"] != null);
			curve(this.card(g2, "体重 · 近 90 天（kg）"), wd.map((d) => data.get(d)!["体重"]), wd.map((d) => d.slice(5)), 120, false);
		} else if (M("喝水")) {
			const d14 = days(14);
			vbars(this.card(g2, "喝水 · 近 14 天（杯）"), d14.map((d) => ({ label: d.slice(8), value: data.get(d)?.["喝水"] ?? 0, tone: "blue" })), 120);
		}

		// sleep / energy vs trading
		const pnlByDay = new Map<string, number>();
		for (const f of this.p.app.vault.getMarkdownFiles()) {
			const front = fm(this.p.app, f);
			if (String(front["复盘类型"] ?? "") !== "交易") continue;
			const d = parseDate(front["日期"]);
			const v = num(front["盈亏"]);
			if (d && v != null) pnlByDay.set(ymd(d), v);
		}
		const g3 = this.grid("2");
		const bucketCard = (title: string, key: string, buckets: [string, (v: number) => boolean][]) => {
			const c = this.card(g3, title);
			const rows = buckets.map(([label, test]) => {
				const ps = [...pnlByDay.entries()].filter(([d]) => { const v = data.get(d)?.[key]; return v != null && test(v); }).map(([, p]) => p);
				return { label: `${label}（${ps.length}天）`, value: ps.length ? Math.round(avg(ps)! * 100) / 100 : 0 };
			});
			if (rows.every((r) => r.value === 0)) c.createDiv({ cls: "fk-empty", text: "交易复盘和身体数据都有记录的日子多了之后，这里会显示两者的关系" });
			else pnlBars(c, rows, 110);
			c.createDiv({ cls: "fk-muted fk-small", text: "同一天的平均交易盈亏" });
		};
		if (M("睡眠")) bucketCard("睡眠 × 交易盈亏", "睡眠", [["<6h", (v) => v < 6], ["6–7h", (v) => v >= 6 && v < 7], ["7–8h", (v) => v >= 7 && v < 8], ["≥8h", (v) => v >= 8]]);
		if (M("精力")) bucketCard("精力 × 交易盈亏", "精力", [["1–2", (v) => v <= 2], ["3", (v) => v === 3], ["4", (v) => v === 4], ["5", (v) => v >= 5]]);

		const habits = this.p.settings.checkin.habits.filter((h) => !h.archived);
		if (habits.length) {
			const log = this.p.settings.checkin.log;
			hbars(this.card(this.body, "打卡 · 近 30 天完成天数"), habits.map((h, i) => ({ label: `${h.icon} ${h.name}`, value: w30.filter((d) => (log[d] ?? []).includes(h.id)).length, tone: TONES[i % TONES.length] })), " 天");
		}
		heatmap(this.card(this.body, "记录连续性 · 每天填了几项身体数据"), new Map([...data.entries()].map(([d, r]) => [d, Object.keys(r).length])), this.p.settings.report.heatmapDays, " 项");
	}

	/* ---------- trade ---------- */
	private async trade() {
		const rows: { file: TFile; date: Date; pnl: number | null; pos: string; mood: number | null; errs: string[] }[] = [];
		for (const f of this.p.app.vault.getMarkdownFiles()) {
			const front = fm(this.p.app, f);
			if (String(front["复盘类型"] ?? "") !== "交易") continue;
			const date = parseDate(front["日期"]) ?? new Date(f.stat.ctime);
			const num = (v: unknown) => {
				const n = parseFloat(String(v ?? "").replace(/[,，\s]/g, ""));
				return Number.isFinite(n) ? n : null;
			};
			const errs = asArray(front["犯错"]).flatMap((e) => e.split(/[,，、;；]/)).map((e) => e.trim()).filter(Boolean);
			rows.push({ file: f, date, pnl: num(front["盈亏"]), pos: String(front["仓位"] ?? ""), mood: num(front["情绪"]), errs });
		}
		rows.sort((a, b) => a.date.getTime() - b.date.getTime());
		if (!rows.length) {
			const c = this.card(this.body, "交易复盘");
			c.createDiv({ cls: "fk-empty", text: "还没有交易复盘。在动作面板点「今日交易复盘」开始第一篇，填上 盈亏 / 情绪 / 犯错 后这里会出统计。" });
			const b = c.createEl("button", { cls: "mod-cta", text: "写今天的复盘" });
			b.onclick = () => void this.p.runAction("trade-review");
			return;
		}
		const fmt = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}`;
		const withPnl = rows.filter((r) => r.pnl != null);
		const monthStart = moment().startOf("month").valueOf();
		const month = withPnl.filter((r) => r.date.getTime() >= monthStart);
		const sum = (a: typeof rows) => a.reduce((x, r) => x + (r.pnl ?? 0), 0);
		const wins = withPnl.filter((r) => (r.pnl ?? 0) > 0).length;
		const moods = rows.filter((r) => r.mood != null);
		const kpis = this.body.createDiv("fk-kpi-row");
		this.kpi(kpis, fmt(sum(month)), "本月盈亏", `${month.length} 个交易日`, undefined, sum(month) >= 0 ? "up" : "down");
		this.kpi(kpis, fmt(sum(withPnl)), "累计盈亏", `${withPnl.length} 天有记录`, undefined, sum(withPnl) >= 0 ? "up" : "down");
		this.kpi(kpis, withPnl.length ? `${Math.round((wins / withPnl.length) * 100)}%` : "—", "胜率（按天）", `${wins} 胜 / ${withPnl.length - wins} 负`, undefined, "blue");
		this.kpi(kpis, moods.length ? (moods.reduce((a, r) => a + r.mood!, 0) / moods.length).toFixed(1) : "—", "平均情绪", "1 很差 · 5 很好", undefined, "violet");
		this.kpi(kpis, rows.length, "复盘篇数", `连续性看下面热力图`, () => this.openTrades(), "amber");

		const cum: number[] = [];
		let acc = 0;
		const recent = withPnl.slice(-60);
		for (const r of recent) cum.push((acc += r.pnl!));
		const g = this.grid("2");
		const c1 = this.card(g, "累计盈亏曲线（最近 60 个记录日）");
		curve(c1, cum.map((v) => Math.round(v * 100) / 100), recent.map((r) => moment(r.date).format("MM-DD")));
		const weeks = [...Array(12)].map((_, i) => moment().startOf("isoWeek").subtract(11 - i, "w"));
		pnlBars(this.card(g, "每周盈亏"), weeks.map((w) => ({ label: w.format("M/D"), value: Math.round(sum(withPnl.filter((r) => moment(r.date).isSame(w, "isoWeek"))) * 100) / 100 })));

		const g2 = this.grid("2");
		const errCount = new Map<string, number>();
		for (const r of rows.filter((x) => x.date.getTime() > Date.now() - 90 * DAY)) for (const e of r.errs) errCount.set(e, (errCount.get(e) ?? 0) + 1);
		const errCard = this.card(g2, "近 90 天常犯的错");
		const errs = [...errCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
		if (errs.length) hbars(errCard, errs.map(([label, value], i) => ({ label, value, tone: i === 0 ? "rose" : "amber" })), " 次");
		else errCard.createDiv({ cls: "fk-empty", text: "在复盘的「犯错」里写关键词（用逗号分隔），比如：追高，扛单，仓位过重" });

		const moodCard = this.card(g2, "情绪 × 盈亏");
		const byMood = [1, 2, 3, 4, 5].map((m) => {
			const list = withPnl.filter((r) => r.mood === m);
			return { label: `情绪 ${m}`, value: list.length ? Math.round((sum(list) / list.length) * 100) / 100 : 0 };
		});
		pnlBars(moodCard, byMood, 110);
		moodCard.createDiv({ cls: "fk-muted fk-small", text: "每档情绪下的平均日盈亏，用来看心态对结果的影响" });

		heatmap(this.card(this.body, "复盘连续性"), this.byDay(rows.map((r) => r.date.getTime())), this.p.settings.report.heatmapDays, " 篇");
		const list = this.card(this.body, "最近复盘", "", { label: "打开汇总表", run: () => this.openTrades() });
		const l = list.createDiv("fk-list");
		for (const r of [...rows].reverse().slice(0, 12)) {
			const row = l.createDiv("fk-list-row");
			row.createDiv({ cls: "fk-list-main", text: r.file.basename });
			if (r.errs.length) row.createSpan({ cls: "fk-tag tone-amber", text: r.errs.slice(0, 2).join("、") });
			row.createDiv({ cls: `fk-small ${r.pnl == null ? "fk-muted" : r.pnl >= 0 ? "fk-up" : "fk-down"}`, text: r.pnl == null ? "未填" : fmt(r.pnl) });
			row.onclick = () => this.openFileTab(r.file);
		}
	}

	private collect() {
		const s = this.p.settings;
		this.objs = [];
		for (const f of libraryFiles(this.p.app,s)) {
			if (isExcluded(s, f.path)) continue;
			const kind = fileKind(this.p.app, s, f);
			if (!kind) continue;
			const front = fm(this.p.app, f);
			const created = parseDate(front["创建日期"])?.getTime() ?? f.stat.ctime;
			this.objs.push({
				file: f, kind,
				status: asArray(front[s.statusProperty])[0] ?? "",
				use: kind === "Note" ? noteUse(f.basename, front) : null,
				created, modified: f.stat.mtime,
				done: parseDate(front["完成时间"])?.getTime() ?? null,
				planEnd: parseDate(front["计划结束"]),
			});
		}
	}

	/* ---------- helpers ---------- */
	private card(parent: HTMLElement, title: string, cls = "", action?: { label: string; run: () => void }) {
		const c = parent.createDiv(`fk-card ${cls}`);
		const h = c.createDiv("fk-card-head");
		h.createDiv({ cls: "fk-card-title", text: title });
		if (action) {
			const a = h.createEl("a", { cls: "fk-link fk-small", text: action.label });
			a.onclick = action.run;
		}
		return c.createDiv("fk-card-body");
	}
	private grid(cols = "auto") {
		return this.body.createDiv(`fk-grid cols-${cols}`);
	}
	private openFileTab(f: TFile) {
		void this.p.app.workspace.getLeaf("tab").openFile(f);
	}
	private openBase(name: string) {
		const f = this.p.app.vault.getAbstractFileByPath(homeFile(this.p.settings, `${name}`));
		if (f instanceof TFile) this.openFileTab(f);
	}
	/** trade reviews live on the 投资 page */
	private openTrades() {
		const f = tradeArea(this.p);
		if (f) this.openFileTab(f);
	}
	/** show a folder in the file list (notes are just the 笔记 folder now) */
	private revealFolder(path: string) {
		const folder = this.p.app.vault.getAbstractFileByPath(path);
		const leaf = this.p.app.workspace.getLeavesOfType("file-explorer")[0];
		if (!folder || !leaf) return;
		void this.p.app.workspace.revealLeaf(leaf);
		(leaf.view as any).revealInFolder?.(folder);
	}
	private fileList(parent: HTMLElement, files: { file: TFile; meta: string; tag?: string; tone?: string; title?: string }[], empty = "暂无") {
		const list = parent.createDiv("fk-list");
		if (!files.length) list.createDiv({ cls: "fk-empty", text: empty });
		for (const it of files) {
			const row = list.createDiv("fk-list-row");
			if (it.tag) row.createSpan({ cls: `fk-tag tone-${it.tone ?? "accent"}`, text: it.tag });
			row.createDiv({ cls: "fk-list-main", text: it.title ?? it.file.basename });
			row.createDiv({ cls: "fk-muted fk-small", text: it.meta });
			row.onclick = () => this.openFileTab(it.file);
		}
		return list;
	}
	private byDay(times: number[]) {
		const m = new Map<string, number>();
		for (const t of times) {
			const k = ymd(t);
			m.set(k, (m.get(k) ?? 0) + 1);
		}
		return m;
	}
	private of(kind: ObjectKind) {
		return this.objs.filter((o) => o.kind === kind);
	}
	private kpi(parent: HTMLElement, value: string | number, label: string, sub = "", onClick?: () => void, tone = "accent") {
		const k = parent.createDiv(`fk-kpi fk-kpi-card tone-${tone}`);
		if (onClick) {
			k.addClass("is-clickable");
			k.onclick = onClick;
		}
		k.createDiv({ cls: "fk-kpi-value", text: String(value) });
		k.createDiv({ cls: "fk-kpi-label", text: label });
		if (sub) k.createDiv({ cls: "fk-kpi-sub", text: sub });
	}

	/* ---------- overview ---------- */
	private overview() {
		const weekAgo = Date.now() - 7 * DAY;
		const kpis = this.body.createDiv("fk-kpi-row");
		const baseFor: Record<ObjectKind, string> = { Task: "任务总览.base", Project: "项目总览.base", Note: "总览.base", Info: "总览.base", Area: "领域总览.base" };
		VISIBLE_KINDS.forEach((k, i) => {
			const list = this.of(k);
			const open = k === "Note" || k === "Area" ? list.length : list.filter((o) => o.status !== "Done").length;
			const added = list.filter((o) => o.created > weekAgo).length;
			const go =
				k === "Area" ? () => { this.tab = "areas"; this.refresh(); }
				: k === "Note" ? () => { this.tab = "notes"; this.refresh(); }
				: k === "Info" ? () => { this.tab = "info"; this.refresh(); }
				: () => this.openBase(baseFor[k]);
			this.kpi(kpis, open, k === "Note" || k === "Area" ? `${KIND_LABEL[k]}` : `未完成${KIND_LABEL[k]}`, `本周 +${added}`, go, TONES[i]);
		});

		const g = this.grid("2");
		const launch = this.card(g, "启动台");
		const lp = launch.createDiv("fk-launch");
		const btn = (icon: string, label: string, fn: () => void) => {
			const b = lp.createDiv("fk-launch-btn");
			setIcon(b.createDiv("fk-launch-icon"), icon);
			b.createDiv({ text: label });
			b.onclick = fn;
		};
		btn("bookmark-plus", "新信息", () => new CreateObjectModal(this.p, "Info").open());
		btn("file-pen-line", "新笔记", () => new CreateObjectModal(this.p, "Note").open());
		btn("calendar-check", "日笔记", () => void this.p.runAction("open-daily"));
		btn("zap", "速记", () => this.p.openPanel("capture"));
		btn("candlestick-chart", "交易复盘", () => void this.p.runAction("trade-review"));
		btn("heart-pulse", "身体", () => this.p.openPanel("checkin"));
		btn("stethoscope", "领域体检", () => new AreaHealthModal(this.p).open());

		const growth = this.card(g, "近 30 天新增");
		const days = [...Array(30)].map((_, i) => moment().subtract(29 - i, "d").format("YYYY-MM-DD"));
		const counts = days.map((d) => this.objs.filter((o) => ymd(o.created) === d).length);
		curve(growth, counts, days.map((d) => d.slice(5)));
		const legend = growth.createDiv("fk-legend");
		for (const k of OBJECT_KINDS) {
			const n = this.of(k).filter((o) => o.created > Date.now() - 30 * DAY).length;
			const it = legend.createDiv("fk-legend-item");
			it.createSpan({ text: KIND_LABEL[k] });
			it.createSpan({ cls: "fk-legend-val", text: `+${n}` });
		}

		const act = this.card(this.body, "活跃度 · 每天新建与修改的对象");
		const times = [...this.objs.map((o) => o.created), ...this.objs.map((o) => o.modified), ...this.p.settings.focus.records.map((r) => r.start)];
		heatmap(act, this.byDay(times), this.p.settings.report.heatmapDays, " 次");

		const g2 = this.grid("2");
		const recent = [...this.objs].sort((a, b) => b.modified - a.modified).slice(0, 10);
		this.fileList(this.card(g2, "最近编辑"), recent.map((o) => ({ file: o.file, meta: moment(o.modified).fromNow(), tag: KIND_LABEL[o.kind], tone: TONES[OBJECT_KINDS.indexOf(o.kind)] })));
		const ag = agenda(this.p, 7).slice(0, 10);
		this.fileList(this.card(g2, "近期安排", "", { label: "查看全部", run: () => { this.tab = "actions"; this.refresh(); } }),
			ag.map((a) => ({ file: a.file, title: a.label, meta: a.field === "待办" ? `来自 ${a.file.basename}` : `${a.field} ${shortWhen(a.date)}`, tag: a.overdue ? "逾期" : relativeDay(a.date), tone: a.overdue ? "rose" : "accent" })), "未来 7 天没有排期");
	}

	/* ---------- actions ---------- */
	private actions() {
		const g = this.grid("2");
		const all = agenda(this.p, 60);
		const today0 = moment().startOf("day").valueOf();
		const todayEnd = today0 + DAY;
		const overdue = all.filter((a) => a.overdue);
		const today = all.filter((a) => !a.overdue && a.date.getTime() < todayEnd);
		const later = all.filter((a) => a.date.getTime() >= todayEnd);

		const list = this.card(g, `待办 · 逾期 ${overdue.filter((a) => a.field === "待办").length} / 今天 ${today.filter((a) => a.field === "待办").length}`);
		const cl = list.createDiv("fk-checklist");
		const row = (label: string, file: TFile, meta: string, tone: string, onCheck: () => Promise<void>, line?: number) => {
			const r = cl.createDiv("fk-check-row");
			const cb = r.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox" });
			cb.onclick = async () => {
				await onCheck();
				r.addClass("is-done");
			};
			const name = r.createDiv({ cls: "fk-list-main", text: label });
			name.onclick = () => void this.p.app.workspace.getLeaf("tab").openFile(file, line != null ? { eState: { line } } : undefined);
			r.createSpan({ cls: "fk-muted fk-small fk-check-src", text: file.basename });
			r.createSpan({ cls: `fk-tag tone-${tone}`, text: meta });
		};
		const todos = this.p.todos?.open() ?? [];
		const byKey = (a: (typeof all)[number]) => todos.find((t) => t.file === a.file && t.line === a.line);
		// only real todos get a checkbox here; project deadlines live in the project card / calendar
		const put = (a: (typeof all)[number], meta: string, tone: string) => {
			if (a.field !== "待办") return;
			const t = byKey(a);
			if (t) row(t.text, t.file, meta, tone, () => toggleTodo(this.p, t), t.line);
		};
		overdue.forEach((a) => put(a, `逾期 ${moment(a.date).format("MM-DD")}`, "rose"));
		today.forEach((a) => put(a, "今天", "amber"));
		later.filter((a) => a.date.getTime() < todayEnd + 7 * DAY).forEach((a) => put(a, relativeDay(a.date), "accent"));
		// undated open todos from the last 14 days of notes and from project pages
		const recentCut = Date.now() - 14 * DAY;
		const undated = todos.filter((t) => !t.due && (t.file.stat.mtime > recentCut || fileKind(this.p.app, this.p.settings, t.file) === "Project")).slice(0, 15);
		for (const t of undated) row(t.text, t.file, meta(t), "slate", () => toggleTodo(this.p, t), t.line);
		function meta(_: unknown) {
			return "无日期";
		}
		if (!cl.childElementCount) cl.createDiv({ cls: "fk-empty", text: "没有待办，喝杯茶 🍵" });
		const tip = list.createDiv({ cls: "fk-muted fk-small", text: "在任意笔记里写 - [ ] 就是待办；行尾加 📅 2026-12-08 会按时提醒（命令：给当前行待办设置日期）" });
		tip.addClass("fk-tip");

		if (this.of("Project").length) this.projectCard(g, todos);
		else g.removeClass("cols-2"), g.addClass("cols-1");
		this.afterActions(later, today);
	}

	private projectCard(g: HTMLElement, todos: { file: TFile }[]) {
		const proj = this.card(g, "进行中的项目", "", { label: "查看全部", run: () => this.openBase("项目总览.base") });
		const doingProjects = this.of("Project").filter((o) => o.status !== "Done" && o.status !== "Todo").sort((a, b) => b.modified - a.modified);
		const pl = proj.createDiv("fk-list");
		for (const o of doingProjects.slice(0, 10)) {
			const open = todos.filter((t) => t.file === o.file).length;
			const done = (this.p.todos?.all() ?? []).filter((t) => t.file === o.file && t.done).length;
			const r = pl.createDiv("fk-list-row");
			r.createDiv({ cls: "fk-list-main", text: o.file.basename });
			if (open + done) {
				const bar = r.createDiv("fk-mini-bar");
				bar.createDiv("fk-mini-fill").style.width = `${(done / (open + done)) * 100}%`;
				r.createSpan({ cls: "fk-muted fk-small", text: `${done}/${open + done}` });
			}
			if (o.planEnd) r.createSpan({ cls: "fk-tag tone-amber", text: `截止 ${moment(o.planEnd).format("MM-DD")}` });
			r.onclick = () => this.openFileTab(o.file);
		}
		if (!doingProjects.length) pl.createDiv({ cls: "fk-empty", text: "没有进行中的项目" });
	}

	private afterActions(later: any[], today: any[]) {

		const g1b = this.grid("2");
		const cal = this.card(g1b, "未来规划");
		this.calendar(cal, later.concat(today));

		const g2 = this.grid("2");
		const rem = collectReminders(this.p).filter((r) => r.trigger.getTime() > Date.now()).slice(0, 10);
		const remCard = this.card(g1b, "即将提醒");
		const rl = remCard.createDiv("fk-list");
		for (const r of rem) {
			const row2 = rl.createDiv("fk-list-row");
			row2.createSpan({ cls: `fk-tag tone-${r.field === "待办" ? "accent" : r.field === "计划开始" ? "blue" : "amber"}`, text: r.field === "待办" ? "待办" : r.field === "计划开始" ? "开始" : "截止" });
			row2.createDiv({ cls: "fk-list-main", text: r.label ?? r.file.basename });
			row2.createDiv({ cls: "fk-muted fk-small", text: moment(r.trigger).format("MM-DD HH:mm") });
			row2.onclick = () => this.openFileTab(r.file);
		}
		if (!rem.length) rl.createDiv({ cls: "fk-empty", text: "没有即将到来的提醒" });
		if (groupFor(this.p, "Info")) {
			const unread = this.of("Info").filter((o) => o.status === "Todo").sort((a, b) => b.created - a.created).slice(0, 10);
			this.fileList(this.card(g2, "未读信息"), unread.map((o) => ({ file: o.file, meta: moment(o.created).fromNow() })), "全部读完了");
		} else {
			const recent = this.of("Info").sort((a, b) => b.created - a.created).slice(0, 10);
			this.fileList(this.card(g2, "最近收藏的信息"), recent.map((o) => ({ file: o.file, meta: moment(o.created).fromNow() })), "还没有信息");
		}

		const cbs = openCheckboxes(this.p);
		const cbCard = this.card(this.body, "Checkbox 全局统计");
		const row2 = cbCard.createDiv("fk-row-center");
		ring(row2, cbs.total ? cbs.done / cbs.total : 0, "完成率", `${cbs.done} / ${cbs.total}`, 120);
	}

	private calendar(parent: HTMLElement, items: ReturnType<typeof agenda>) {
		const wrap = parent.createDiv("fk-cal");
		const start = moment().startOf("isoWeek");
		["一", "二", "三", "四", "五", "六", "日"].forEach((d) => wrap.createDiv({ cls: "fk-cal-dow", text: d }));
		for (let i = 0; i < 28; i++) {
			const d = start.clone().add(i, "d");
			const key = d.format("YYYY-MM-DD");
			const cell = wrap.createDiv(`fk-cal-cell ${key === ymd() ? "is-today" : ""} ${d.isBefore(moment(), "day") ? "is-past" : ""}`);
			cell.createDiv({ cls: "fk-cal-num", text: d.format("D") });
			for (const it of items.filter((x) => ymd(x.date) === key).slice(0, 3)) {
				const e = cell.createDiv({ cls: `fk-cal-item ${it.field === "计划结束" ? "is-due" : ""}`, text: it.label ?? it.file.basename });
				e.onclick = () => this.openFileTab(it.file);
			}
		}
	}

	/* ---------- task / project ---------- */
	private objectTab(kind: "Task" | "Project") {
		const list = this.of(kind);
		const base = kind === "Task" ? "任务总览.base" : "项目总览.base";
		const kpis = this.body.createDiv("fk-kpi-row");
		const by = (s: string) => list.filter((o) => o.status === s).length;
		const overdue = list.filter((o) => o.status !== "Done" && o.planEnd && o.planEnd.getTime() < moment().startOf("day").valueOf()).length;
		const doneWeek = list.filter((o) => o.done && o.done > moment().startOf("isoWeek").valueOf()).length;
		this.kpi(kpis, by("Doing"), "进行中", "", () => this.openBase(base), "accent");
		this.kpi(kpis, by("Todo"), "待处理", "", () => this.openBase(base), "amber");
		this.kpi(kpis, overdue, "已逾期", "", () => this.openBase(base), "rose");
		this.kpi(kpis, doneWeek, "本周完成", "", () => this.openBase(base), "teal");
		this.kpi(kpis, by("Done"), "累计完成", "", () => this.openBase(base), "slate");

		const g = this.grid("2");
		const st = this.card(g, "状态分布");
		const row = st.createDiv("fk-row-center");
		donut(row, ["Doing", "Todo", "Done", ""].map((s) => ({ label: STATUS_LABEL[s], value: by(s), tone: STATUS_TONE[s] })), String(list.length), `全部${KIND_LABEL[kind]}`);

		const weeks = [...Array(12)].map((_, i) => moment().startOf("isoWeek").subtract(11 - i, "w"));
		const wk = this.card(g, "每周完成");
		const created = weeks.map((w) => list.filter((o) => moment(o.created).isSame(w, "isoWeek")).length);
		const done = weeks.map((w) => list.filter((o) => o.done && moment(o.done).isSame(w, "isoWeek")).length);
		vbars(wk, weeks.map((w, i) => ({ label: w.format("M/D"), value: done[i], tone: "accent" })), 110);
		wk.createDiv({ cls: "fk-muted fk-small", text: `近 12 周新建 ${created.reduce((a, b) => a + b, 0)}，完成 ${done.reduce((a, b) => a + b, 0)}` });

		heatmap(this.card(this.body, "完成热力图"), this.byDay(list.map((o) => o.done).filter((x): x is number => !!x)), this.p.settings.report.heatmapDays, " 个");

		const g2 = this.grid("2");
		this.fileList(this.card(g2, "进行中（最近更新）"), list.filter((o) => o.status === "Doing").sort((a, b) => b.modified - a.modified).slice(0, 10)
			.map((o) => ({ file: o.file, meta: o.planEnd ? `截止 ${moment(o.planEnd).format("MM-DD")}` : moment(o.modified).fromNow() })));
		this.fileList(this.card(g2, "最近完成"), list.filter((o) => o.done).sort((a, b) => b.done! - a.done!).slice(0, 10)
			.map((o) => ({ file: o.file, meta: moment(o.done!).format("MM-DD HH:mm"), tag: "✓", tone: "teal" })));
	}

	/* ---------- notes ---------- */
	private browseItems(items: Obj[]) {
		if (!libraryMode(this.p.settings)) return this.revealFolder(this.p.settings.dirs.note);
		new FilePickerModal(this.p, items.map(o => o.file), "按标题查找", file => this.openFileTab(file), file => file.basename + " · " + file.path.split("/")[0]).open();
	}

	private notes() {
		const list = this.of("Note");
		const by = (u: NoteUse) => list.filter((o) => o.use === u);
		const ideas = by("想法");
		const kpis = this.body.createDiv("fk-kpi-row");
		this.kpi(kpis, ideas.length, "想法", `本月 +${ideas.filter((o) => o.created > moment().startOf("month").valueOf()).length}`, () => this.browseItems(ideas), "accent");
		this.kpi(kpis, by("日记").length, "日记", "", () => this.browseItems(by("日记")), "blue");
		this.kpi(kpis, by("复盘").length, "交易复盘", "", () => this.openTrades(), "violet");
		this.kpi(kpis, list.filter((o) => o.created > Date.now() - 7 * DAY).length, "本周新增", "", undefined, "amber");

		const g = this.grid("2");
		const months = [...Array(12)].map((_, i) => moment().startOf("month").subtract(11 - i, "M"));
		vbars(this.card(g, "每月新增想法"), months.map((mm) => ({ label: mm.format("M月"), value: ideas.filter((o) => moment(o.created).isSame(mm, "month")).length })), 120);
		// ideas by area
		const byArea = new Map<string, number>();
		for (const o of ideas) {
			const names = libraryMode(this.p.settings) ? [o.file.path.split("/")[0]] : asArray(fm(this.p.app, o.file)["关联领域"]).map((x) => x.replace(/^\[\[|\]\]$/g, "").split("|")[0]);
			if (!names.length) byArea.set("未关联领域", (byArea.get("未关联领域") ?? 0) + 1);
			for (const n of new Set(names)) byArea.set(n, (byArea.get(n) ?? 0) + 1);
		}
		hbars(this.card(g, "想法按领域"), [...byArea.entries()].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, tone: label === "未关联领域" ? "slate" : TONES[i % TONES.length] })));

		heatmap(this.card(this.body, "写作热力图 · 每天新建的笔记"), this.byDay(list.map((o) => o.created)), this.p.settings.report.heatmapDays, " 篇");
		this.fileList(this.card(this.body, "最近的想法", "", { label: "查看全部", run: () => this.browseItems(ideas) }),
			[...ideas].sort((a, b) => b.modified - a.modified).slice(0, 12).map((o) => ({ file: o.file, meta: moment(o.modified).fromNow() })), "还没有想法笔记");
	}

	/* ---------- info ---------- */
	private info() {
		const list = this.of("Info");
		const withStatus = !!groupFor(this.p, "Info");
		const kpis = this.body.createDiv("fk-kpi-row");
		this.kpi(kpis, list.length, "全部信息", "", () => this.browseItems(list));
		this.kpi(kpis, list.filter((o) => o.created > Date.now() - 7 * DAY).length, "本周收藏", "", undefined, "blue");
		this.kpi(kpis, list.filter((o) => o.created > moment().startOf("month").valueOf()).length, "本月收藏", "", undefined, "violet");
		const g = this.grid("2");
		if (withStatus) {
			const st = this.card(g, "阅读状态");
			donut(st.createDiv("fk-row-center"), ["Todo", "Doing", "Done", ""].map((s) => ({ label: INFO_LABEL[s], value: list.filter((o) => o.status === s).length, tone: STATUS_TONE[s] })), String(list.length), "全部信息");
		}
		// by area
		const byArea = new Map<string, number>();
		for (const o of list) {
			const front = fm(this.p.app, o.file);
			const names = asArray(front["关联"]).concat(asArray(front["关联领域"])).map((x) => x.replace(/^\[\[|\]\]$/g, "").split("|")[0]);
			const areas = libraryMode(this.p.settings) ? [o.file.path.split("/")[0]] : names.filter((n) => this.objs.some((a) => a.kind === "Area" && a.file.basename === n));
			if (!areas.length) byArea.set("未关联领域", (byArea.get("未关联领域") ?? 0) + 1);
			for (const a of new Set(areas)) byArea.set(a, (byArea.get(a) ?? 0) + 1);
		}
		const bySource = new Map<string, number>();
		for (const o of list) {
			const names = sourceNames(this.p, o.file);
			if (!names.length) bySource.set("未填来源", (bySource.get("未填来源") ?? 0) + 1);
			for (const n of names) bySource.set(n, (bySource.get(n) ?? 0) + 1);
		}
		const srcCard = this.card(g, "按来源");
		const srcPages = new Map(sourcePages(this.p).map((f) => [f.basename, f]));
		hbars(srcCard, [...bySource.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([label, value], i) => ({
			label, value, tone: label === "未填来源" ? "slate" : TONES[i % TONES.length],
			onClick: srcPages.get(label) ? () => this.openFileTab(srcPages.get(label)!) : undefined,
		})));
		hbars(this.card(g, "按领域"), [...byArea.entries()].sort((a, b) => b[1] - a[1]).map(([label, value], i) => ({ label, value, tone: label === "未关联领域" ? "slate" : TONES[i % TONES.length] })));
		heatmap(this.card(this.body, "收藏热力图"), this.byDay(list.map((o) => o.created)), this.p.settings.report.heatmapDays, " 条");
		if (withStatus) {
			const unread = list.filter((o) => o.status === "Todo").sort((a, b) => a.created - b.created).slice(0, 15);
			this.fileList(this.card(this.body, "未读（最旧优先）"), unread.map((o) => ({ file: o.file, meta: moment(o.created).fromNow() })), "全部读完了");
		} else {
			const recent = [...list].sort((a, b) => b.created - a.created).slice(0, 15);
			this.fileList(this.card(this.body, "最近收藏"), recent.map((o) => ({ file: o.file, meta: moment(o.created).fromNow() })), "还没有信息");
		}
	}

	/* ---------- areas ---------- */
	private areas() {
		const stats = areaStats(this.p);
		if (!stats.length) {
			const c = this.card(this.body, "领域");
			c.createDiv({ cls: "fk-empty", text: "还没有领域。领域是你长期要维护的生活/工作版图。" });
			const b = c.createEl("button", { cls: "mod-cta", text: "创建第一个领域" });
			b.onclick = () => new CreateObjectModal(this.p, "Area").open();
			return;
		}
		const tm = this.card(this.body, "领域版图 · 面积 = 关联对象数");
		treemap(tm, stats.map((s, i) => ({ label: s.file.basename, value: s.projects + s.tasks + s.notes + s.infos, tone: TONES[i % TONES.length], onClick: () => this.openFileTab(s.file) })));

		const g = this.grid("2");
		const comp = this.card(g, "领域构成");
		for (const s of stats.sort((a, b) => b.projects + b.tasks + b.notes - (a.projects + a.tasks + a.notes)))
			stack(comp, s.file.basename, [
				{ label: "项目", value: s.projects, tone: "accent" },
				{ label: "任务", value: s.tasks, tone: "blue" },
				{ label: "笔记", value: s.notes, tone: "violet" },
				{ label: "信息", value: s.infos, tone: "amber" },
			], () => this.openFileTab(s.file));
		const leg = comp.createDiv("fk-legend");
		[["项目", "accent"], ["任务", "blue"], ["笔记", "violet"], ["信息", "amber"]].forEach(([l, t]) => {
			const it = leg.createDiv("fk-legend-item");
			it.createSpan({ cls: `fk-dot tone-${t}` });
			it.createSpan({ text: l });
		});

		const quad = this.card(g, "投入象限 · 横轴=未完成负荷 纵轴=近期活跃");
		this.quadrant(quad, stats);

		const dormantDays = this.p.settings.report.dormantDays;
		const dormant = stats.filter((s) => Date.now() - s.lastActivity > dormantDays * DAY).sort((a, b) => a.lastActivity - b.lastActivity);
		this.fileList(this.card(this.body, `沉睡领域 · 超过 ${dormantDays} 天无活动`), dormant.map((s) => ({ file: s.file, meta: `上次活动 ${moment(s.lastActivity).fromNow()}`, tag: "沉睡", tone: "slate" })), "所有领域都很活跃 🌱");
	}

	private quadrant(parent: HTMLElement, stats: ReturnType<typeof areaStats>) {
		const wrap = parent.createDiv("fk-quad");
		["低负荷 · 活跃", "高负荷 · 活跃", "低负荷 · 沉寂", "高负荷 · 沉寂"].forEach((t, i) => wrap.createDiv({ cls: `fk-quad-label q${i}`, text: t }));
		const maxLoad = Math.max(1, ...stats.map((s) => s.openTasks + s.openProjects * this.p.settings.report.dormantDays / 3));
		for (const [i, s] of stats.entries()) {
			const days = (Date.now() - s.lastActivity) / DAY;
			const x = Math.max(0.04, Math.min(0.96, 1 - days / (this.p.settings.report.dormantDays * 2)));
			const load = s.openTasks + s.openProjects * this.p.settings.report.dormantDays / 3;
			const y = Math.max(0.06, Math.min(0.94, load / maxLoad));
			const dot = wrap.createDiv(`fk-quad-dot tone-${TONES[i % TONES.length]}`);
			dot.style.left = `${(y) * 100}%`;
			dot.style.top = `${(1 - x) * 100}%`;
			dot.setAttr("aria-label", `${s.file.basename}：未完成任务 ${s.openTasks}，进行中项目 ${s.openProjects}`);
			dot.createSpan({ text: s.file.basename });
			dot.onclick = () => this.openFileTab(s.file);
		}
	}

	/* ---------- time ---------- */
	private async time() {
		const now = moment();
		const rings = this.card(this.body, "时间进度");
		const row = rings.createDiv("fk-rings");
		const frac = (a: Moment, b: Moment) => (now.valueOf() - a.valueOf()) / (b.valueOf() - a.valueOf());
		ring(row, frac(now.clone().startOf("day"), now.clone().endOf("day")), "今天", `还剩 ${24 - now.hours()} 小时`, 110, "accent");
		ring(row, frac(now.clone().startOf("isoWeek"), now.clone().endOf("isoWeek")), "本周", `第 ${now.isoWeek()} 周`, 110, "blue");
		ring(row, frac(now.clone().startOf("month"), now.clone().endOf("month")), "本月", `还剩 ${now.daysInMonth() - now.date()} 天`, 110, "violet");
		ring(row, frac(now.clone().startOf("quarter"), now.clone().endOf("quarter")), "本季", `Q${now.quarter()}`, 110, "amber");
		ring(row, frac(now.clone().startOf("year"), now.clone().endOf("year")), "今年", `第 ${now.dayOfYear()} 天`, 110, "rose");

		const g = this.grid("2");
		const fc = this.card(g, "专注");
		const recs = this.p.settings.focus.records;
		const days = [...Array(14)].map((_, i) => moment().subtract(13 - i, "d"));
		vbars(fc, days.map((d) => ({ label: d.format("D"), value: recs.filter((r) => ymd(r.start) === d.format("YYYY-MM-DD")).reduce((a, r) => a + r.minutes, 0) })), 110);
		const tot = recs.filter((r) => r.start > Date.now() - 14 * DAY).reduce((a, r) => a + r.minutes, 0);
		fc.createDiv({ cls: "fk-muted fk-small", text: `近 14 天专注 ${(tot / 60).toFixed(1)} 小时，日均 ${Math.round(tot / 14)} 分钟` });

		const ci = this.card(g, "打卡");
		const habits = this.p.settings.checkin.habits.filter((h) => !h.archived);
		const log = this.p.settings.checkin.log;
		const thirty = [...Array(30)].map((_, i) => moment().subtract(29 - i, "d").format("YYYY-MM-DD"));
		hbars(ci, habits.map((h, i) => ({ label: `${h.icon} ${h.name}`, value: thirty.filter((d) => (log[d] ?? []).includes(h.id)).length, tone: TONES[i % TONES.length] })), " 天");
		ci.createDiv({ cls: "fk-muted fk-small", text: "近 30 天打卡天数" });

		const cd = this.card(g, "倒计时");
		const dues = this.objs.filter((o) => o.status !== "Done" && o.planEnd && o.planEnd.getTime() >= moment().startOf("day").valueOf()).sort((a, b) => a.planEnd!.getTime() - b.planEnd!.getTime()).slice(0, 6);
		const cdl = cd.createDiv("fk-countdowns");
		for (const o of dues) {
			const d = Math.ceil((moment(o.planEnd!).startOf("day").valueOf() - moment().startOf("day").valueOf()) / DAY);
			const it = cdl.createDiv("fk-countdown");
			it.createDiv({ cls: "fk-countdown-num", text: d === 0 ? "今天" : String(d) });
			it.createDiv({ cls: "fk-countdown-unit", text: d === 0 ? "" : "天" });
			it.createDiv({ cls: "fk-countdown-name", text: o.file.basename });
			it.onclick = () => this.openFileTab(o.file);
		}
		if (!dues.length) cdl.createDiv({ cls: "fk-empty", text: "没有带截止日期的事项" });

		const life = this.card(g, "人生进度");
		const bd = this.p.settings.report.birthDate ? moment(this.p.settings.report.birthDate) : null;
		if (!bd || !bd.isValid()) life.createDiv({ cls: "fk-empty", text: "在设置里填写出生日期后显示" });
		else {
			const span = this.p.settings.report.lifespan;
			const age = now.diff(bd, "years", true);
			ring(life.createDiv("fk-row-center"), age / span, "已走过", `${age.toFixed(1)} / ${span} 岁 · 还有约 ${Math.round((span - age) * 52)} 周`, 120, "teal");
			const grid = life.createDiv("fk-life-grid");
			for (let y = 0; y < span; y++) grid.createDiv({ cls: `fk-life-year ${y < Math.floor(age) ? "is-past" : y === Math.floor(age) ? "is-now" : ""}`, attr: { "aria-label": `${y} 岁` } });
		}

		const words = this.card(this.body, "字数 · 近 30 天新建笔记");
		words.createDiv({ cls: "fk-muted fk-small", text: "统计中…" });
		const recent = this.objs.filter((o) => o.kind === "Note" && o.created > Date.now() - 30 * DAY);
		const per = new Map<string, number>();
		let total = 0;
		for (const o of recent) {
			const n = countWords(await this.p.app.vault.cachedRead(o.file));
			total += n;
			const k = ymd(o.created);
			per.set(k, (per.get(k) ?? 0) + n);
		}
		words.empty();
		curve(words, thirty.map((d) => per.get(d) ?? 0), thirty.map((d) => d.slice(5)));
		words.createDiv({ cls: "fk-muted fk-small", text: `共 ${total.toLocaleString()} 字 · ${recent.length} 篇` });
	}
}
