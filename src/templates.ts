import type { FlowKitSettings, ObjectKind } from "./settings";
import { libraryMode } from "./utils";
import { kindValue } from "./settings";

/* ---------- object templates ---------- */

function front(settings: FlowKitSettings, kind: ObjectKind, fields: string[]): string[] {
	return ["---", `${settings.typeProperty}:`, `  - ${kindValue(settings, kind)}`, ...fields, "---"];
}

/** the info table on an area page: grouped by source (who wrote it) */
export function areaInfoBase(settings: FlowKitSettings): string[] {
	const tp = settings.typeProperty;
	return [
		"```base",
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, "Info")}")`,
		"    - or:",
		"        - note[\"关联\"].contains(this.file.asLink())",
		"        - note[\"关联\"] == this.file.asLink()",
		"        - file.hasLink(this.file)",
		"views:",
		"  - type: table",
		"    name: 按来源",
		"    order:",
		"      - file.name",
		"      - file.ctime",
		"    sort:",
		"      - property: file.name",
		"        direction: DESC",
		"    groupBy:",
		"      property: 来源",
		"      direction: ASC",
		"  - type: table",
		"    name: 最近收藏",
		"    order:",
		"      - file.name",
		"      - 来源",
		"      - file.ctime",
		"    sort:",
		"      - property: file.ctime",
		"        direction: DESC",
		"```",
	];
}

/** the one table on an area page: what lives in its folder plus anything that points at it, listed once */
/** source pages (投资/Mistery/Mistery.md) are folders, not content: leave them out of the area table */
export const SKIP_SOURCE_PAGES = `    - '!file.folder.endsWith("/" + file.basename)'`;

/**
 * Two more views on an area page: 资料 (from outside — it has a link or a source) and 笔记 (written by
 * you — neither). The 按来源 view groups by 博主.
 */
export const SPLIT_VIEWS = [
	"  - type: table",
	"    name: 资料",
	"    filters:",
	"      or:",
	'        - file.hasProperty("链接")',
	'        - file.hasProperty("来源")',
	"    order:",
	"      - file.name",
	"      - 来源",
	"      - 日期",
	"    sort:",
	"      - property: 日期",
	"        direction: DESC",
	"  - type: table",
	"    name: 笔记",
	"    filters:",
	"      and:",
	"        - '!file.hasProperty(\"链接\")'",
	"        - '!file.hasProperty(\"来源\")'",
	"    order:",
	"      - file.name",
	'      - "file.mtime"',
	"    sort:",
	'      - property: "file.mtime"',
	"        direction: DESC",
];

export function areaBase(settings: FlowKitSettings): string[] {
	if (libraryMode(settings)) return [
		"```base", "filters:", "  and:", '    - file.ext == "md"', '    - file.path != this.file.path',
		'    - or:', '        - file.inFolder(this.file.folder)', ...["关联领域","关联"].map(key => '        - list(note["'+key+'"]).contains(this.file.asLink())'),
		"views:", ...["全部内容","按来源","最近更新"].flatMap(name => [
			"  - type: table", "    name: " + name,
			...(name === "按来源" ? ["    groupBy:", "      property: 来源", "      direction: ASC"] : []),
			"    order:","      - file.name","      - 来源","      - 日期","    sort:","      - property: " + (name === "最近更新" ? "file.mtime" : "日期"),"        direction: DESC"
		]), "```"
	];
	return [
		"```base",
		"filters:",
		"  and:",
		"    - file.path != this.file.path",
		`    - '!file.inFolder("${settings.dirs.tool}")'`,
		SKIP_SOURCE_PAGES,
		"    - or:",
		"        - file.inFolder(this.file.folder)",
		"        - note[\"关联\"].contains(this.file.asLink())",
		"        - note[\"关联领域\"].contains(this.file.asLink())",
		"        - file.hasLink(this.file)",
		"views:",
		"  - type: table",
		"    name: 全部内容",
		"    order:",
		"      - file.name",
		"      - 来源",
		"      - 日期",
		"    sort:",
		"      - property: 日期",
		"        direction: DESC",
		...SPLIT_VIEWS,
		"  - type: table",
		"    name: 按来源",
		"    order:",
		"      - file.name",
		"      - 日期",
		"    sort:",
		"      - property: 日期",
		"        direction: DESC",
		"    groupBy:",
		"      property: 来源",
		"      direction: ASC",
		"```",
		"",
	];
}

export function relatedBase(settings: FlowKitSettings, kind: "Task" | "Project" | "Note" | "Info", title: string, relField: string): string[] {
	const tp = settings.typeProperty;
	if (kind === "Info" && relField === "关联") return [`### ${title}`, "", ...areaInfoBase(settings), ""];
	return [
		`### ${title}`,
		"",
		"```base",
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, kind)}")`,
		"    - or:",
		`        - note["${relField}"].contains(this.file.asLink())`,
		`        - note["${relField}"] == this.file.asLink()`,
		"        - file.hasLink(this.file)",
		"views:",
		"  - type: table",
		`    name: ${title}`,
		"    order:",
		"      - file.name",
		kind === "Note" ? "      - 关联领域" : `      - ${settings.statusProperty}`,
		"      - file.mtime",
		"    sort:",
		"      - property: file.mtime",
		"        direction: DESC",
		"```",
		"",
	];
}

export function defaultObjectTemplate(settings: FlowKitSettings, kind: ObjectKind): string {
	const st = settings.statusProperty;
	switch (kind) {
		case "Task":
			return [
				...front(settings, kind, [`${st}:`, "  - Doing", "计划开始:", "计划结束:", "完成时间:", "关联项目:", "备注:"]),
				"",
				"### 要做什么",
				"",
				"- [ ] ",
				"",
				"### 过程记录",
				"",
				"- ",
				"",
			].join("\n");
		case "Project":
			return [
				...front(settings, kind, [`${st}:`, "  - Doing", "项目类型:", "计划开始:", "计划结束:", "完成时间:", "关联领域:", "备注:"]),
				"",
				"### 目标与边界",
				"",
				"- 想达成：",
				"- 怎样算完成：",
				"- 不做什么：",
				"",
				"### 里程碑",
				"",
				"- [ ] ",
				"",
				...relatedBase(settings, "Task", "项目任务", "关联项目"),
				...relatedBase(settings, "Note", "项目笔记", "关联项目"),
				"### 复盘",
				"",
				"- 做得好的：",
				"- 可以更好的：",
				"",
			].join("\n");
		case "Note":
			return ""; // a plain page: where it sits says what it belongs to
		case "Area":
			return [
				// areas at the vault root are known by their folder: no properties
				...(libraryMode(settings) || settings.layout === "area-folders" && settings.dirs.area === "" ? [""] : [...front(settings, kind, []), ""]),
				...areaBase(settings),
			].join("\n");
		case "Info":
			return [
				...libraryMode(settings) ? ["---","来源: []",'日期: "{{date}}"',"链接:","---"] : front(settings, kind, ["来源:", "关联:", "创建日期: \"{{date}}\""]),
				"",
				"",
			].join("\n");
	}
}

export const PROJECT_TYPE_TEMPLATES: Record<string, string[]> = {
	"交付型": ["### 交付物清单", "", "- [ ] ", "", "### 验收标准", "", "- ", ""],
	"学习型": ["### 学习路线", "", "1. ", "", "### 资料清单", "", "- ", "", "### 输出计划", "", "- ", ""],
	"活动型": ["### 时间线", "", "| 时间 | 事项 | 负责人 |", "| --- | --- | --- |", "|  |  |  |", "", "### 物料与预算", "", "- ", ""],
	"习惯型": ["### 节奏", "", "- 频率：", "- 最小行动：", "", "### 追踪", "", "- ", ""],
};

/* ---------- periodic templates ---------- */

function periodicFront(_settings: FlowKitSettings): string[] {
	return []; // weekly / monthly … notes are plain pages
}

export function defaultPeriodicTemplate(settings: FlowKitSettings, period: "day" | "week" | "month" | "quarter" | "year"): string {
	const f = period === "day"
		? ["---", ...settings.health.map((h) => `${h.key}:`), "---", ""]
		: periodicFront(settings);
	const bodies: Record<typeof period, string[]> = {
		day: ["### 今天最重要的三件事", "", "- [ ] ", "- [ ] ", "- [ ] ", "", settings.capture.sectionHeading, "", "", "### 晚间回顾", "", "- 今天的收获：", "- 明天的第一步：", ""],
		week: ["### 本周焦点", "", "- ", "", "### 发生了什么", "", "- ", "", "### 回看", "", "- 推进了：", "- 卡住了：", "- 想保留的做法：", "", "### 下周", "", "- ", ""],
		month: ["### 本月主题", "", "- ", "", "### 阶段成果", "", "- ", "", "### 回看", "", "- 最大的变化：", "- 还没解决的：", "- 想坚持的判断：", ""],
		quarter: ["### 季度目标", "", "- ", "", "### 领域进展", "", "- ", "", "### 回看与调整", "", "- ", ""],
		year: ["### 年度关键词", "", "- ", "", "### 年度目标", "", "- ", "", "### 年度回顾", "", "- ", ""],
	};
	return [...f, ...bodies[period]].join("\n");
}

/* ---------- home bases ---------- */

export function projectsOverviewBase(settings: FlowKitSettings): string {
	return homeBases(settings)["项目总览.base"];
}

export function homeBases(settings: FlowKitSettings): Record<string, string> {
	const tp = settings.typeProperty;
	const st = settings.statusProperty;
	const kindFilter = (k: string) => `    - note["${tp}"].contains("${kindValue(settings, k)}")`;
	const table = (name: string, filters: string[], order: string[], sort = "file.mtime") =>
		[
			"  - type: table",
			`    name: ${name}`,
			...(filters.length ? ["    filters:", "      and:", ...filters.map((f) => `        - ${f.startsWith("!") ? `'${f}'` : f}`)] : []),
			"    order:",
			...order.map((o) => `      - ${o}`),
			"    sort:",
			`      - property: ${sort}`,
			"        direction: DESC",
		];
	const head = (k: string) => ["filters:", "  and:", kindFilter(k), `    - '!file.inFolder("${settings.dirs.tool}")'`, "views:"];
	const sq = (s: string) => s.replace(/"/g, '\\"');

	return {
		"项目总览.base": [
			...head("Project"),
			...table("进行中", [`!note["${st}"].contains("Done")`], ["file.name", st, "计划结束", "关联领域"]),
			...table("按领域分组", [`!note["${st}"].contains("Done")`], ["file.name", st, "计划结束"]),
			"    groupBy:",
			"      property: 关联领域",
			"      direction: ASC",
			...table("已完成", [`note["${st}"].contains("Done")`], ["file.name", "完成时间", "关联领域"], "完成时间"),
			...table("全部项目", [], ["file.name", st, "关联领域", "计划结束"]),
		].join("\n") + "\n",
	};
}

const PERIODIC_NAMES = ["日笔记", "周笔记", "月笔记", "季笔记", "年笔记"];

export function notesOverviewBase(settings: FlowKitSettings): string {
	const tp = settings.typeProperty;
	const isPeriodic = PERIODIC_NAMES.map((n) => `file.name.contains("${n}")`);
	const view = (name: string, filters: string[], or = false) => [
		"  - type: table",
		`    name: ${name}`,
		...(filters.length
			? ["    filters:", `      ${or ? "or" : "and"}:`, ...filters.map((f) => `        - ${f.startsWith("!") ? `'${f}'` : f}`)]
			: []),
		"    order:",
		"      - file.name",
		"      - 关联领域",
		"      - file.mtime",
		"    sort:",
		"      - property: file.name",
		"        direction: DESC",
	];
	return [
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, "Note")}")`,
		`    - '!file.inFolder("${settings.dirs.tool}")'`,
		"views:",
		...view("全部（按时间）", []),
		...view("想法", [...isPeriodic.map((x) => `!${x}`), `!file.name.contains("交易复盘")`]),
		...view("日记", isPeriodic, true),
		"  - type: table",
		"    name: 交易复盘",
		"    filters:",
		"      or:",
		'        - note["复盘类型"] == "交易"',
		'        - file.name.contains("交易复盘")',
		"    order:",
		"      - file.name",
		"      - 盈亏",
		"      - 仓位",
		"      - 情绪",
		"      - 犯错",
		"    sort:",
		"      - property: file.name",
		"        direction: DESC",
	].join("\n") + "\n";
}

/** the trade-review table that sits on the 投资 page (all reviews, with the numbers) */
export function tradeTableBlock(): string[] {
	return [
		"```base",
		"filters:",
		"  or:",
		'    - note["复盘类型"] == "交易"',
		'    - file.name.contains("交易复盘")',
		"views:",
		"  - type: table",
		"    name: 交易复盘",
		"    order:",
		"      - file.name",
		"      - 盈亏",
		"      - 仓位",
		"      - 情绪",
		"      - 犯错",
		"    sort:",
		"      - property: file.name",
		"        direction: DESC",
		"```",
		"",
	];
}

/** 主页/总览: your own notes (全部 / 想法 / 日记 / 交易复盘) and collected material (资料, by source) in one table */
export function overviewBase(settings: FlowKitSettings): string {
	const tp = settings.typeProperty;
	const isNote = `note["${tp}"].contains("${kindValue(settings, "Note")}")`;
	const isInfo = `note["${tp}"].contains("${kindValue(settings, "Info")}")`;
	const isPeriodic = PERIODIC_NAMES.map((n) => `file.name.contains("${n}")`);
	const q = (f: string) => (f.startsWith("!") ? `'${f}'` : f);
	const view = (name: string, filters: string[], order: string[], sort: string, extra: string[] = [], or = false) => [
		"  - type: table",
		`    name: ${name}`,
		...(filters.length ? ["    filters:", `      ${or ? "or" : "and"}:`, ...filters.map((f) => `        - ${q(f)}`)] : []),
		"    order:",
		...order.map((o) => `      - ${o}`),
		"    sort:",
		`      - property: ${sort}`,
		"        direction: DESC",
		...extra,
	];
	return [
		"filters:",
		"  and:",
		`    - '!file.inFolder("${settings.dirs.tool}")'`,
		"    - or:",
		`        - ${isNote}`,
		`        - ${isInfo}`,
		"views:",
		...view("最近", [], ["file.name", "file.folder", "file.mtime"], "file.mtime"),
		...view("想法", [isNote, ...isPeriodic.map((x) => `!${x}`), `!file.name.contains("交易复盘")`], ["file.name", "关联领域", "file.mtime"], "file.name"),
		...view("日记", isPeriodic, ["file.name", "file.mtime"], "file.name", [], true),
		...view("交易复盘", ['note["复盘类型"] == "交易"', 'file.name.contains("交易复盘")'], ["file.name", "盈亏", "仓位", "情绪", "犯错"], "file.name", [], true),
		...view("资料", [isInfo], ["file.name", "来源", "file.folder", "file.ctime"], "file.ctime", ["    groupBy:", "      property: 来源", "      direction: ASC"]),
	].join("\n") + "\n";
}

export function infoOverviewBase(settings: FlowKitSettings): string {
	const tp = settings.typeProperty;
	const view = (name: string, group?: string, sort = "file.name", dir = "ASC") => [
		"  - type: table",
		`    name: ${name}`,
		"    order:",
		"      - file.name",
		"      - 来源",
		"      - 关联",
		"      - file.ctime",
		"    sort:",
		`      - property: ${sort}`,
		`        direction: ${dir}`,
		...(group ? ["    groupBy:", `      property: ${group}`, "      direction: ASC"] : []),
	];
	return [
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, "Info")}")`,
		`    - '!file.inFolder("${settings.dirs.tool}")'`,
		"views:",
		...view("最近收藏", undefined, "file.ctime", "DESC"),
		...view("按来源分组", "来源"),
		...view("按领域分组", "关联"),
		...view("全部（按名称）"),
	].join("\n") + "\n";
}

/** 主页/顶层设计: one plain page, a section per area, written by hand */
export function topDesignContent(areaNames: string[]): string {
	const names = areaNames.length ? areaNames : ["健康", "人生", "生活", "生意", "投资"];
	return names.map((n) => `## ${n}\n\n- \n`).join("\n");
}

/** the 1.9.2 generated page, used to recognise an untouched copy */
/** 主页/顶层设计: what the user writes on top, live summaries below */
export function legacyTopDesignContent(settings: FlowKitSettings): string {
	const tp = settings.typeProperty;
	const st = settings.statusProperty;
	return [
		"## 人生愿景",
		"",
		"- ",
		"",
		"## 今年最重要的三件事",
		"",
		"1. ",
		"2. ",
		"3. ",
		"",
		"## 做事原则",
		"",
		"- ",
		"",
		"## 各领域的方向",
		"",
		"在每个领域页的属性里填「愿景」，这里会自动汇总。",
		"",
		"```base",
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, "Area")}")`,
		"views:",
		"  - type: table",
		"    name: 领域与愿景",
		"    order:",
		"      - file.name",
		"      - 愿景",
		"    sort:",
		"      - property: file.name",
		"        direction: ASC",
		"```",
		"",
		"## 正在推进",
		"",
		"```base",
		"filters:",
		"  and:",
		`    - note["${tp}"].contains("${kindValue(settings, "Project")}")`,
		`    - '!note["${st}"].contains("Done")'`,
		"views:",
		"  - type: table",
		"    name: 按领域",
		"    order:",
		"      - file.name",
		"      - 计划结束",
		"    sort:",
		"      - property: 计划结束",
		"        direction: ASC",
		"    groupBy:",
		"      property: 关联领域",
		"      direction: ASC",
		"```",
		"",
	].join("\n");
}
