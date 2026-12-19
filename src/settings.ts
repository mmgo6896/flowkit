export type ObjectKind = "Task" | "Project" | "Note" | "Area" | "Info";
export const OBJECT_KINDS: ObjectKind[] = ["Task", "Project", "Note", "Area", "Info"];

export const KIND_LABEL: Record<ObjectKind, string> = {
	Task: "任务",
	Project: "项目",
	Note: "笔记",
	Area: "领域",
	Info: "信息",
};

export interface RouteGroup {
	enabled: boolean;
	name: string;
	/** value in the type property, e.g. "Task" */
	kind: string;
	/** property whose value decides the folder, e.g. "Status" */
	propertyName: string;
	defaultFolder: string;
	/** value written back when the property is cleared (optional) */
	defaultValueOnClear?: string;
	routes: Record<string, string>;
}

export type ThemeColor = "mint" | "ocean" | "violet" | "amber" | "rose" | "graphite" | "obsidian";

export interface Habit {
	id: string;
	name: string;
	icon: string;
	archived?: boolean;
	createdAt: string;
}

export interface FocusRecord {
	start: number;
	end: number;
	minutes: number;
	label: string;
	path?: string;
}

export interface Draft {
	id: string;
	title: string;
	content: string;
	updatedAt: number;
}

export interface HealthMetric {
	key: string; // frontmatter key in the daily note
	unit: string;
	icon: string;
	goal?: number;
	step?: number;
	max?: number;
}

export const DEFAULT_HEALTH: HealthMetric[] = [
	{ key: "睡眠", unit: "小时", icon: "🌙", goal: 7.5, step: 0.5, max: 14 },
	{ key: "精力", unit: "/5", icon: "⚡", goal: 4, step: 1, max: 5 },
	{ key: "运动", unit: "分钟", icon: "🏃", goal: 30, step: 5, max: 600 },
	{ key: "步数", unit: "步", icon: "👣", goal: 8000, step: 500, max: 100000 },
	{ key: "喝水", unit: "杯", icon: "💧", goal: 8, step: 1, max: 30 },
	{ key: "体重", unit: "kg", icon: "⚖️", step: 0.1, max: 300 },
];

export interface FlowKitSettings {
	version: number;
	/** minutes east of UTC for imported chat times (480 = 北京时间) */
	chatTz?: number;
	/** auto-import substack-chat-*.json from the downloads folder (desktop) */
	chatWatch?: boolean;
	chatWatchDir?: string;
	/** "area-folders": each area is a folder holding its page and its material */
	layout?: "area-folders";
	/** one-off jobs already run */
	done?: string[];
	health: HealthMetric[];
	typeProperty: string;
	statusProperty: string;
	dirs: {
		home: string;
		area: string;
		info: string;
		inbox: string;
		tool: string;
		task: string;
		project: string;
		note: string;
	};
	templateFolder: string;
	title: { includeTimestamp: boolean; dateFormat: string };
	routing: { enabled: boolean; groups: RouteGroup[]; stampDoneTime: boolean };
	excludedFolders: string[];
	theme: { color: ThemeColor; syncAccent: boolean; pnl: "cn" | "us" };
	features: {
		routing: boolean;
		capture: boolean;
		reminders: boolean;
		focus: boolean;
		checkin: boolean;
		scratch: boolean;
		reports: boolean;
		dock: boolean;
		editorTimestamps: boolean;
	};
	capture: {
		dailyFolder: string;
		dailyPattern: string;
		sectionHeading: string;
		autoTimestampOnEnter: boolean;
		historyDays: number;
	};
	periodic: {
		weekPattern: string;
		monthPattern: string;
		quarterPattern: string;
		yearPattern: string;
	};
	reminders: {
		defaultTime: string;
		/** minutes before */
		advanceMinutes: number;
		systemNotification: boolean;
		notified: Record<string, number>;
	};
	focus: { minutes: number; breakMinutes: number; records: FocusRecord[] };
	checkin: { habits: Habit[]; log: Record<string, string[]>; writeToDaily: boolean };
	scratch: { drafts: Draft[]; activeId: string | null; confirmDelete: boolean };
	dock: { common: string[] };
	report: {
		tabs: string[];
		defaultTab: string;
		heatmapDays: number;
		birthDate: string;
		lifespan: number;
		dormantDays: number;
	};
	explorer: { bigFolder: number; smartOnStartup: boolean };
	startupOpen: "none" | "report" | "daily" | "custom";
	startupPath: string;
}

export const DEFAULT_ROUTE_GROUPS: RouteGroup[] = [
	{
		enabled: false, name: "任务状态", kind: "Task", propertyName: "Status", defaultFolder: "任务",
		defaultValueOnClear: "Doing",
		routes: { Doing: "任务", Todo: "任务/待处理", Done: "任务/已完成" },
	},
	{
		enabled: true, name: "项目状态", kind: "Project", propertyName: "Status", defaultFolder: "项目",
		defaultValueOnClear: "Doing",
		routes: { Doing: "项目", Todo: "项目/待处理", Done: "项目/已完成" },
	},
	{
		enabled: false, name: "信息状态", kind: "Info", propertyName: "Status", defaultFolder: "信息",
		defaultValueOnClear: "Todo",
		routes: { Doing: "信息", Todo: "信息/待处理", Done: "信息/已完成" },
	},
];


export const DEFAULT_SETTINGS: FlowKitSettings = {
	version: 5,
	health: DEFAULT_HEALTH,
	typeProperty: "类型",
	statusProperty: "Status",
	dirs: {
		home: "",
		area: "领域",
		info: "信息",
		inbox: "Inbox",
		tool: "工具",
		task: "任务",
		project: "项目",
		note: "笔记",
	},
	templateFolder: "工具/模板",
	/* if the vault already has 工具/插件/FLO.W Core/模板, FlowKit adopts it on first run */
	title: { includeTimestamp: true, dateFormat: "YYYYMMDD" },
	routing: { enabled: false, groups: DEFAULT_ROUTE_GROUPS, stampDoneTime: true },
	excludedFolders: ["工具"],
	theme: { color: "mint", syncAccent: false, pnl: "cn" },
	features: {
		routing: true,
		capture: true,
		reminders: true,
		focus: false,
		checkin: true,
		scratch: false,
		reports: true,
		dock: true,
		editorTimestamps: true,
	},
	capture: {
		dailyFolder: "笔记",
		dailyPattern: "YYYYMMDD - [日笔记]",
		sectionHeading: "### 快速捕捉",
		autoTimestampOnEnter: true,
		historyDays: 365,
	},
	periodic: {
		weekPattern: "gggg-[W]ww - [周笔记]",
		monthPattern: "YYYY-MM - [月笔记]",
		quarterPattern: "YYYY-[Q]Q - [季笔记]",
		yearPattern: "YYYY - [年笔记]",
	},
	reminders: { defaultTime: "09:00", advanceMinutes: 0, systemNotification: true, notified: {} },
	focus: { minutes: 25, breakMinutes: 5, records: [] },
	checkin: {
		habits: [
			{ id: "h-sleep", name: "23 点前睡", icon: "🌙", createdAt: "" },
			{ id: "h-move", name: "运动", icon: "🏃", createdAt: "" },
			{ id: "h-stretch", name: "拉伸 / 冥想", icon: "🧘", createdAt: "" },
		],
		log: {},
		writeToDaily: false,
	},
	scratch: { drafts: [], activeId: null, confirmDelete: true },
	dock: {
		common: [
			"top-design", "trade-review", "open-daily", "create-note", "create-info",
			"open-report", "set-reminder", "open-settings",
		],
	},
	report: { tabs: ["overview", "actions", "trade", "health", "notes", "info", "areas"], defaultTab: "overview", heatmapDays: 182, birthDate: "", lifespan: 90, dormantDays: 30 },
	explorer: { bigFolder: 50, smartOnStartup: false },
	startupOpen: "none",
	startupPath: "",
};

export function mergeSettings(raw: unknown): FlowKitSettings {
	const base = structuredClone(DEFAULT_SETTINGS);
	if (!raw || typeof raw !== "object") return base;
	return deepMerge(base, raw as Record<string, unknown>) as FlowKitSettings;
}

function deepMerge(target: any, src: any): any {
	for (const key of Object.keys(src)) {
		const sv = src[key];
		const tv = target[key];
		if (sv && typeof sv === "object" && !Array.isArray(sv) && tv && typeof tv === "object" && !Array.isArray(tv)) {
			// records (routes, log, notified) are replaced wholesale only when tv is an empty "map" default
			target[key] = deepMerge(tv, sv);
		} else if (sv !== undefined) {
			target[key] = sv;
		}
	}
	return target;
}

/** how a note is used, derived from its name / fields (there is no note-type property any more) */
export type NoteUse = "想法" | "日记" | "复盘";
export const PERIODIC_SUFFIX = /\s-\s(日笔记|周笔记|月笔记|季笔记|年笔记|日记|周记|月记)$/;
export function noteUse(basename: string, front: Record<string, any>): NoteUse {
	if (String(front?.["复盘类型"] ?? "") === "交易" || /交易复盘$/.test(basename)) return "复盘";
	const legacy = ([] as unknown[]).concat(front?.["笔记类型"] ?? []).map(String);
	if (PERIODIC_SUFFIX.test(basename) || legacy.includes("Log")) return "日记";
	return "想法";
}

export const HIDDEN_KINDS: ObjectKind[] = ["Task", "Project"];
export const VISIBLE_KINDS: ObjectKind[] = OBJECT_KINDS.filter((k) => !HIDDEN_KINDS.includes(k));

/** one-time upgrades of saved settings */
export function migrateSettings(s: FlowKitSettings): boolean {
	let changed = false;
	if ((s.version ?? 1) < 2) {
		s.features.checkin = true;
		const oldIds = ["h-read", "h-walk", "h-review"];
		const untouched = s.checkin.habits.every((h) => oldIds.includes(h.id)) && !Object.keys(s.checkin.log).length;
		if (untouched) s.checkin.habits = structuredClone(DEFAULT_SETTINGS.checkin.habits);
		if (!s.report.tabs.includes("health")) {
			const i = s.report.tabs.indexOf("trade");
			s.report.tabs.splice(i >= 0 ? i + 1 : s.report.tabs.length, 0, "health");
		}
		s.dock.common = s.dock.common.filter((id) => id !== "create-task");
		if (!s.health?.length) s.health = structuredClone(DEFAULT_HEALTH);
		s.version = 2;
		changed = true;
	}
	if (s.version < 3) {
		if (!s.dock.common.includes("top-design")) s.dock.common.unshift("top-design");
		s.version = 3;
		changed = true;
	}
	if (s.version < 4) {
		if (!s.dock.common.includes("clean-paste")) {
			const at = s.dock.common.indexOf("create-info");
			s.dock.common.splice(at >= 0 ? at + 1 : s.dock.common.length, 0, "clean-paste");
		}
		s.version = 4;
		changed = true;
	}
	if (s.version < 5) {
		if (!s.dock.common.includes("import-chat")) {
			const at = s.dock.common.indexOf("clean-paste");
			s.dock.common.splice(at >= 0 ? at : s.dock.common.length, 0, "import-chat");
		}
		s.version = 5;
		changed = true;
	}
	return changed;
}


/** what is written in the 类型 property for each kind (the old "FLO.W" property used the English names) */
export const KIND_VALUE_CN: Record<string, string> = { Area: "领域", Info: "资料", Source: "来源", Note: "笔记", Task: "任务", Project: "项目" };
const KIND_FROM_VALUE: Record<string, string> = Object.fromEntries([
	...Object.keys(KIND_VALUE_CN).map((k) => [k, k]),
	...Object.entries(KIND_VALUE_CN).map(([k, v]) => [v, k]),
]);
export function kindValue(s: { typeProperty: string }, kind: string): string {
	return s.typeProperty === "FLO.W" ? kind : KIND_VALUE_CN[kind] ?? kind;
}
/** "资料" / "Info" → "Info" */
export function kindFromValue(v: unknown): string | null {
	return KIND_FROM_VALUE[String(v ?? "").trim()] ?? null;
}

// Repair stale pre-migration preferences only for a vault with the new root indexes.
export async function restoreLibrary(s: FlowKitSettings, exists: (path: string) => Promise<boolean>): Promise<boolean> {
	if (s.layout !== "area-folders") return false;
	const central = await exists("主页/其他总览.base") && await exists("主页/投资总览.base") && await exists("主页/资源总览.base");
	if (central && s.dirs.note === "其他" && !s.dirs.area && s.dirs.info === "其他") {
		if (s.dirs.home === "主页") return false;
		s.dirs.home = "主页";
		return true;
	}
	if (!["笔记","思考"].includes(s.dirs.note)) return false;
	if (central) s.dirs.home = "主页";
	else
	for (const path of ["其他/其他总览.md","投资/投资总览.md","资源/资源总览.md"]) if (!await exists(path)) return false;
	Object.assign(s.dirs, { area: "", info: "其他", note: "其他", log: "其他/Log" });
	s.capture.dailyFolder = "其他";
	for (const group of s.routing.groups) if (group.kind === "Info") {
		group.defaultFolder = "其他";
		for (const k of Object.keys(group.routes)) group.routes[k] = "其他";
	}
	s.startupOpen = "report";
	s.startupPath = "";
	s.features.reports = true;
	s.report.defaultTab = "overview";
	if (s.report.tabs.length && !s.report.tabs.includes("overview")) s.report.tabs.unshift("overview");
	return true;
}
