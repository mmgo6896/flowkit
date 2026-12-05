import { TFile, moment } from "obsidian";
import { mergeSettings } from "../src/settings";
import { FlowPanelView } from "../src/panel";
import { ReportView } from "../src/report";
import { FocusService } from "../src/services";

const now = Date.now();
const D = 86400000;
const files: TFile[] = [];
const meta = new Map<string, any>();
const contents = new Map<string, string>();
function add(path: string, fm: any, daysAgo: number, modAgo = daysAgo, body = "正文内容 一些文字 some words here") {
	const f = new TFile(path, now - daysAgo * D, now - modAgo * D);
	files.push(f);
	meta.set(path, { frontmatter: fm, listItems: [{ task: " " }, { task: "x" }, { task: "x" }] });
	contents.set(path, body);
}
const areas = ["工作", "学习", "健康", "生活", "财务"];
areas.forEach((a, i) => add(`领域/${a}.md`, { "FLO.W": ["Area"], 创建日期: moment().subtract(300 - i * 40, "d").format("YYYY-MM-DD") }, 300 - i * 40, i * 12));
const projects = ["发布个人手册", "年度述职材料", "考取驾照", "整理家庭账本", "学习 TypeScript", "半马训练"];
projects.forEach((p, i) => add(`项目/${p}.md`, { "FLO.W": ["Project"], Status: ["Doing", "Done", "Doing", "Todo", "Doing", "Doing"][i], 关联领域: [`[[${areas[i % 5]}]]`], 计划结束: moment().add(i * 3 - 2, "d").format("YYYY-MM-DD"), 完成时间: i === 1 ? moment().subtract(3, "d").format("YYYY-MM-DD HH:mm") : null }, 80 - i * 10, i));
const tasks = ["整理周报清单", "撰写访谈提纲", "核对报销单据", "更新风险清单", "准备季度复盘", "重构设置页文案", "梳理标签体系", "练习听力", "预约体检", "采购换季衣物", "规划读书清单", "复盘时间分配", "整理周会纪要", "校对排版", "备份文档", "研究竞品"];
tasks.forEach((t, i) => {
	const st = ["Doing", "Todo", "Done"][i % 3];
	add(`任务/${t}.md`, {
		"FLO.W": ["Task"], Status: st, 关联项目: [`[[${projects[i % 6]}]]`],
		计划结束: i % 4 === 0 ? moment().add((i % 7) - 3, "d").format("YYYY-MM-DD") : null,
		完成时间: st === "Done" ? moment().subtract(i * 5, "d").format("YYYY-MM-DD HH:mm") : null,
	}, 120 - i * 7, i);
});
for (let i = 0; i < 40; i++) {
	const t = ["Idea", "How", "Exp", "Ask", "Ref", "Log"][i % 6];
	add(`笔记/笔记 ${i}.md`, { "FLO.W": ["Note"], 关联领域: [`[[${areas[i % 5]}]]`] }, (i * 37) % 170, (i * 11) % 60, "这是一篇笔记。".repeat(20 + i));
}
const srcNames = ["Mistery", "Mistery", "Mistery", "模型先生", "大风", "Mistery", "秋生", "模型先生"];
for (let i = 0; i < 12; i++) add(`信息/${srcNames[i % 8]} · 资料 ${i}.md`, { "FLO.W": ["Info"], 来源: [`[[${srcNames[i % 8]}]]`], 关联: [`[[${areas[i % 5]}]]`] }, i * 9, i * 3);
for (const n of ["Mistery", "模型先生", "大风", "秋生", "淳中", "上帝的操盘手", "Hong", "老王", "小李", "张三"]) add(`信息/${n}.md`, { "FLO.W": ["Source"] }, 30, 30);
for (let i = 0; i < 60; i++) {
	const d = moment().subtract(i, "d");
	const sleep = 5.5 + ((i * 7) % 6) * 0.5;
	add(`笔记/${d.format("YYYYMMDD")} - 日笔记.md`, { "FLO.W": ["Note"], 睡眠: i === 0 ? 7 : sleep, 精力: 1 + ((i * 3) % 5), 运动: (i % 3) * 25, 步数: 4000 + ((i * 1300) % 9000), 喝水: 4 + (i % 6), 体重: i % 4 === 0 ? 68 + Math.sin(i / 9) : null }, i, i,
		`### 快速捕捉\n\n- 09:12：早上想到可以把周报模板再精简一下\n- [ ] 10:30：给设计同学回邮件\n- [x] 14:05：整理会议纪要并同步\n- 16:40：读到一篇关于深度工作的文章，值得收藏\n`);
}

for (let i = 0; i < 45; i++) {
	const d = moment().subtract(i * 1.4, "d");
	if (d.isoWeekday() > 5) continue;
	const pnl = Math.round((Math.sin(i * 1.7) * 900 + (i % 5) * 120 - 200));
	add(`笔记/${d.format("YYYYMMDD")} - 交易复盘.md`, { "FLO.W": ["Note"], 笔记类型: ["Log"], 复盘类型: "交易", 日期: d.format("YYYY-MM-DD"), 盈亏: pnl, 情绪: 1 + (i % 5), 犯错: ["追高", "扛单", "仓位过重", "", "提前离场"][i % 5] }, i * 1.4, i * 1.4);
}
const byName = new Map(files.map((f) => [f.basename, f]));
const app: any = {
	vault: {
		getMarkdownFiles: () => files.filter((f) => f.extension === "md"),
		getAbstractFileByPath: (p: string) => files.find((f) => f.path === p) ?? null,
		cachedRead: async (f: TFile) => contents.get(f.path) ?? "",
		read: async (f: TFile) => contents.get(f.path) ?? "",
		on: () => ({}),
	},
	metadataCache: {
		getFileCache: (f: TFile) => meta.get(f.path) ?? null,
		getFirstLinkpathDest: (l: string) => byName.get(l) ?? null,
		on: () => ({}),
	},
	workspace: { getActiveFile: () => files[10], getLeaf: () => ({ openFile: async () => {} }), getLastOpenFiles: () => [] },
	fileManager: { processFrontMatter: async () => {} },
};

const settings = mergeSettings({ report: { birthDate: "1994-05-01" } });
settings.capture.dailyPattern = "YYYYMMDD - [日笔记]";
for (let i = 0; i < 40; i++) {
	const start = now - (i % 14) * D - 3600_000 * (i % 5);
	settings.focus.records.push({ start, end: start + 25 * 60000, minutes: 25, label: tasks[i % tasks.length] });
}
for (let i = 0; i < 30; i++) {
	const k = moment().subtract(i, "d").format("YYYY-MM-DD");
	settings.checkin.log[k] = settings.checkin.habits.filter((_, j) => (i + j) % 3 !== 0).map((h) => h.id);
}
settings.scratch.drafts = [{ id: "d1", title: "周末想写的文章", content: "关于如何建立稳定的个人工作流……\n\n1. 收集\n2. 整理\n3. 执行", updatedAt: now - 3600_000 }];

const plugin: any = {
	app, settings, manifest: { id: "flowkit" },
	saveSettings: async () => {}, openPanel: () => {}, runAction: () => {}, refreshPanels: () => {},
	registerInterval: (n: number) => n,
};
plugin.focus = new FocusService(plugin);
const pf = (n: string) => files.find((f) => f.basename.includes(n))!;
const todoList = [
	{ file: pf("发布个人手册"), line: 5, text: "确认封面设计", raw: "", done: false, due: moment().subtract(1, "d").toDate(), hasTime: false },
	{ file: pf("20261204 - 日笔记") ?? files[0], line: 3, text: "给房东发续租消息", raw: "", done: false, due: moment().toDate(), hasTime: false },
	{ file: pf("考取驾照"), line: 8, text: "预约科目二", raw: "", done: false, due: moment().add(2, "d").toDate(), hasTime: true },
	{ file: pf("发布个人手册"), line: 6, text: "整理第三章", raw: "", done: false, due: null, hasTime: false },
	{ file: pf("发布个人手册"), line: 7, text: "写前言", raw: "", done: true, due: null, hasTime: false },
];
plugin.todos = { open: () => todoList.filter((t) => !t.done), all: () => todoList, ready: true };

document.body.classList.add(`fk-theme-${new URLSearchParams(location.search).get("theme") ?? "mint"}`);
if (location.search.includes("dark")) document.body.classList.add("theme-dark");
else document.body.classList.add("theme-light");

async function main() {
	const mode = new URLSearchParams(location.search).get("view") ?? "panel";
	const tab = new URLSearchParams(location.search).get("tab") ?? "dock";
	const host = document.getElementById("host")!;
	const leaf = { app };
	if (mode === "panel") {
		host.className = "panel-host";
		const v = new FlowPanelView(leaf as any, plugin);
		host.appendChild(v.containerEl);
		await (v as any).open(v.containerEl);
		v.setTab(tab as any);
	} else {
		host.className = "report-host";
		const v = new ReportView(leaf as any, plugin);
		(v as any).tab = tab;
		host.appendChild(v.containerEl);
		await (v as any).open(v.containerEl);
	}
	await new Promise((r) => setTimeout(r, 300));
	(window as any).__ready = true;
}
main().catch((e) => { console.error(e); (window as any).__error = String(e.stack ?? e); });
