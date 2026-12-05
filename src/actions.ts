import { ChatImportModal } from "./chatimport";
import { cleanCurrent, targetMarkdown } from "./clean";
import { Notice, TFile } from "obsidian";
import type FlowKitPlugin from "./main";
import {
	AreaHealthModal, CleanupModal, CreateObjectModal, openTopDesign, FlattenModal, SimplifyModal, TidyModal, completeObject, openTradeReview, insertProjectType, insertRelatedBase, openPeriodic, pickRelation,
} from "./core";
import { ScheduleModal } from "./services";
import { setDueOnCurrentLine } from "./todos";
import { ConvertTasksModal } from "./health";
import { ThemeColor } from "./settings";

export interface FlowAction {
	id: string;
	label: string;
	icon: string;
	group: "create" | "page" | "general";
	run: (p: FlowKitPlugin) => unknown;
}

const THEMES: ThemeColor[] = ["mint", "ocean", "violet", "amber", "rose", "graphite", "obsidian"];

const activeFile = (p: FlowKitPlugin): TFile | null => {
	const f = p.app.workspace.getActiveFile();
	if (!f) new Notice("没有打开的文件");
	return f;
};

export const ACTIONS: FlowAction[] = [
	{ id: "top-design", label: "顶层设计", icon: "mountain", group: "general", run: (p) => openTopDesign(p) },
	// create
	{ id: "create-project", label: "新建项目", icon: "folder-kanban", group: "create", run: (p) => new CreateObjectModal(p, "Project").open() },
	{ id: "create-note", label: "新建笔记", icon: "file-pen-line", group: "create", run: (p) => new CreateObjectModal(p, "Note").open() },
	{ id: "create-area", label: "新建领域", icon: "compass", group: "create", run: (p) => new CreateObjectModal(p, "Area").open() },
	{ id: "create-info", label: "新建信息", icon: "bookmark-plus", group: "create", run: (p) => new CreateObjectModal(p, "Info").open() },
	{ id: "open-daily", label: "今日日笔记", icon: "calendar-check", group: "create", run: (p) => openPeriodic(p, "day") },
	{ id: "trade-review", label: "今日交易复盘", icon: "candlestick-chart", group: "create", run: (p) => openTradeReview(p) },
	{ id: "open-weekly", label: "本周笔记", icon: "calendar-range", group: "create", run: (p) => openPeriodic(p, "week") },
	{ id: "open-monthly", label: "本月笔记", icon: "calendar-days", group: "create", run: (p) => openPeriodic(p, "month") },
	{ id: "create-canvas", label: "新建白板", icon: "layout-dashboard", group: "create", run: async (p) => {
		const f = await p.app.vault.create(`${p.settings.dirs.inbox}/白板 ${Date.now()}.canvas`, "{}");
		await p.app.workspace.getLeaf("tab").openFile(f);
	} },
	// page
	{ id: "set-reminder", label: "排期 / 提醒", icon: "alarm-clock", group: "page", run: (p) => { const f = activeFile(p); if (f) new ScheduleModal(p, f).open(); } },
	{ id: "complete-object", label: "标记完成", icon: "circle-check-big", group: "page", run: (p) => completeObject(p, activeFile(p)) },
	{ id: "relate-area", label: "关联领域", icon: "compass", group: "page", run: (p) => pickRelation(p, ["Area"]) },
	{ id: "relate-project", label: "关联项目", icon: "folder-kanban", group: "page", run: (p) => pickRelation(p, ["Project"]) },
	{ id: "relate-recent", label: "关联最近打开", icon: "history", group: "page", run: (p) => pickRelation(p, "recent") },
	{ id: "insert-project-type", label: "插入项目类型", icon: "list-tree", group: "page", run: (p) => insertProjectType(p) },
	{ id: "insert-notes-base", label: "插入关联笔记", icon: "table", group: "page", run: (p) => insertRelatedBase(p, "Note") },
	{ id: "insert-projects-base", label: "插入关联项目", icon: "table", group: "page", run: (p) => insertRelatedBase(p, "Project") },
	{ id: "import-chat", label: "导入聊天", icon: "messages-square", group: "general", run: (p) => new ChatImportModal(p).open() },
	{ id: "clean-paste", label: "整理粘贴", icon: "sparkles", group: "page", run: (p) => { const v = targetMarkdown(p); if (v) cleanCurrent(p, v.editor, v); else new Notice("先打开一篇笔记"); } },
	{ id: "set-due", label: "待办加日期", icon: "calendar-plus", group: "page", run: (p) => setDueOnCurrentLine(p) },
	{ id: "start-today", label: "今天开始", icon: "play", group: "page", run: async (p) => {
		const f = activeFile(p); if (!f) return;
		await p.app.fileManager.processFrontMatter(f, (fm) => (fm["计划开始"] = window.moment().format("YYYY-MM-DD")));
		new Notice("计划开始 = 今天");
	} },
	{ id: "due-today", label: "今天截止", icon: "flag", group: "page", run: async (p) => {
		const f = activeFile(p); if (!f) return;
		await p.app.fileManager.processFrontMatter(f, (fm) => (fm["计划结束"] = window.moment().format("YYYY-MM-DD")));
		new Notice("计划结束 = 今天");
	} },
	{ id: "start-focus", label: "开始专注", icon: "timer", group: "page", run: (p) => { p.focus.start(); p.openPanel("focus"); } },
	// general
	{ id: "open-report", label: "打开报表", icon: "presentation", group: "general", run: (p) => p.openReport() },
	{ id: "open-capture", label: "速记面板", icon: "zap", group: "general", run: (p) => p.openPanel("capture") },
	{ id: "open-checkin", label: "打卡面板", icon: "calendar-heart", group: "general", run: (p) => p.openPanel("checkin") },
	{ id: "open-scratch", label: "草稿面板", icon: "notebook-pen", group: "general", run: (p) => p.openPanel("scratch") },
	{ id: "area-health", label: "领域体检", icon: "stethoscope", group: "general", run: (p) => new AreaHealthModal(p).open() },
	{ id: "tidy", label: "清理杂项", icon: "trash-2", group: "general", run: (p) => new TidyModal(p).open() },
	{ id: "simplify", label: "简化文件夹结构", icon: "folder-tree", group: "general", run: (p) => new SimplifyModal(p).open() },
	{ id: "flatten-notes", label: "整理笔记结构", icon: "list-ordered", group: "general", run: (p) => new FlattenModal(p).open() },
	{ id: "convert-tasks", label: "任务转为待办", icon: "list-checks", group: "general", run: (p) => new ConvertTasksModal(p).open() },
	{ id: "cleanup-samples", label: "清理出厂示例", icon: "eraser", group: "general", run: (p) => new CleanupModal(p).open() },
	{ id: "toggle-theme", label: "明暗切换", icon: "sun-moon", group: "general", run: (p) => {
		const dark = document.body.hasClass("theme-dark");
		(p.app as any).commands?.executeCommandById(dark ? "theme:use-light" : "theme:use-dark");
	} },
	{ id: "cycle-color", label: "切换主题色", icon: "palette", group: "general", run: async (p) => {
		const i = THEMES.indexOf(p.settings.theme.color);
		p.settings.theme.color = THEMES[(i + 1) % THEMES.length];
		await p.saveSettings();
		p.applyTheme();
		new Notice(`主题色：${p.settings.theme.color}`);
	} },
	{ id: "toggle-readable", label: "可读行宽", icon: "text", group: "general", run: (p) => {
		const v = (p.app.vault as any).getConfig?.("readableLineLength");
		(p.app.vault as any).setConfig?.("readableLineLength", !v);
		p.app.workspace.updateOptions();
	} },
	{ id: "copy-path", label: "复制路径", icon: "copy", group: "general", run: async (p) => {
		const f = activeFile(p); if (!f) return;
		await navigator.clipboard.writeText(f.path);
		new Notice("已复制路径");
	} },
	{ id: "copy-link", label: "复制链接", icon: "link", group: "general", run: async (p) => {
		const f = activeFile(p); if (!f) return;
		await navigator.clipboard.writeText(`[[${f.basename}]]`);
		new Notice("已复制链接");
	} },
	{ id: "open-settings", label: "插件设置", icon: "settings", group: "general", run: (p) => {
		const s = (p.app as any).setting;
		s?.open?.();
		s?.openTabById?.(p.manifest.id);
	} },
];

export function actionById(id: string) {
	return ACTIONS.find((a) => a.id === id);
}

export const GROUP_LABEL = { create: "创建", page: "当前页面", general: "通用" } as const;
