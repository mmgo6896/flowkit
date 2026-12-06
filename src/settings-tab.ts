import { defaultWatchDir } from "./chatwatch";
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type FlowKitPlugin from "./main";
import { ACTIONS } from "./actions";
import { CleanupModal, ConfirmModal, FlattenModal, SimplifyModal, setupVault } from "./core";
import { DEFAULT_ROUTE_GROUPS, OBJECT_KINDS, ThemeColor } from "./settings";

const THEME_OPTIONS: [ThemeColor, string][] = [
	["mint", "青黛"], ["ocean", "靛蓝"], ["violet", "紫藤"], ["amber", "琥珀"], ["rose", "朱砂"], ["graphite", "墨"], ["obsidian", "跟随 Obsidian"],
];

export class FlowKitSettingTab extends PluginSettingTab {
	private section = "basic";
	constructor(app: App, private p: FlowKitPlugin) {
		super(app, p);
	}

	display() {
		const { containerEl: c } = this;
		c.empty();
		c.addClass("fk-root", "fk-settings");
		const nav = c.createDiv("fk-seg fk-settings-nav");
		const sections: [string, string][] = [
			["basic", "基础"], ["routing", "路由"], ["features", "功能"], ["capture", "速记与周期"], ["reminders", "提醒与专注"],
			["dock", "动作面板"], ["report", "报表"], ["maintain", "维护"],
		];
		for (const [id, label] of sections) {
			const b = nav.createEl("button", { text: label, cls: this.section === id ? "is-active" : "" });
			b.onclick = () => {
				this.section = id;
				this.display();
			};
		}
		const body = c.createDiv("fk-settings-body");
		(this as any)[`s_${this.section}`](body);
	}

	private save = async (rerender = false) => {
		await this.p.saveSettings();
		if (rerender) this.display();
	};

	private text(el: HTMLElement, name: string, desc: string, get: () => string, set: (v: string) => void) {
		new Setting(el).setName(name).setDesc(desc).addText((t) => t.setValue(get()).onChange(async (v) => {
			set(v.trim());
			await this.save();
		}));
	}

	private toggle(el: HTMLElement, name: string, desc: string, get: () => boolean, set: (v: boolean) => void, after?: () => void) {
		new Setting(el).setName(name).setDesc(desc).addToggle((t) => t.setValue(get()).onChange(async (v) => {
			set(v);
			await this.save();
			after?.();
		}));
	}

	/* -------- sections -------- */
	s_basic(el: HTMLElement) {
		const s = this.p.settings;
		new Setting(el).setName("聊天导入").setHeading();
		this.toggle(el, "自动导入下载的聊天", "书签「抓取聊天 → Obsidian」下载的 substack-chat-*.json 会被自动导入「信息」，导入后删除下载文件（所有消息另存一份在插件自己的隐藏目录里，不占文件列表）", () => s.chatWatch !== false, (v) => (s.chatWatch = v));
		this.text(el, "下载文件夹", `留空 = ${defaultWatchDir() || "系统下载文件夹"}`, () => s.chatWatchDir ?? "", (v) => (s.chatWatchDir = v || undefined));
		new Setting(el).setName("对象与属性").setHeading();
		this.text(el, "类型属性名", "标记对象类型的 frontmatter 字段，值为 Task / Project / Note / Area / Info", () => s.typeProperty, (v) => (s.typeProperty = v || "FLO.W"));
		this.text(el, "状态属性名", "任务 / 项目 / 信息使用的状态字段，值为 Doing / Todo / Done", () => s.statusProperty, (v) => (s.statusProperty = v || "Status"));
		new Setting(el).setName("核心目录").setHeading();
		const d = s.dirs;
		this.text(el, "主页", "放总览 Base 的位置", () => d.home, (v) => (d.home = v));
		this.text(el, "领域", "", () => d.area, (v) => (d.area = v));
		this.text(el, "Inbox", "无法路由的对象会放这里", () => d.inbox, (v) => (d.inbox = v));
		this.text(el, "工具", "模板、附件等，默认不参与统计", () => d.tool, (v) => (d.tool = v));
		this.text(el, "模板文件夹", "对象模板与周期笔记模板", () => s.templateFolder, (v) => (s.templateFolder = v));
		this.text(el, "排除文件夹", "逗号分隔；这些文件夹不参与路由与报表", () => s.excludedFolders.join(", "), (v) => (s.excludedFolders = v.split(/[,，]/).map((x) => x.trim()).filter(Boolean)));
		new Setting(el).setName("新建标题").setHeading();
		this.toggle(el, "标题加日期前缀", "例如 20261204 - 写周报", () => s.title.includeTimestamp, (v) => (s.title.includeTimestamp = v));
		new Setting(el).setName("日期格式").addDropdown((dd) => dd
			.addOptions({ YYYYMMDD: "20261204", "YYYY-MM-DD": "2026-12-04", YYMMDD: "261204", "YYYYMMDDHHmm": "202612041830" })
			.setValue(s.title.dateFormat).onChange(async (v) => { s.title.dateFormat = v; await this.save(); }));
		new Setting(el).setName("外观").setHeading();
		const sw = new Setting(el).setName("主题色").setDesc("面板、报表的强调色").controlEl.createDiv("fk-swatches");
		for (const [id, label] of THEME_OPTIONS) {
			const b = sw.createDiv({ cls: `fk-swatch fk-theme-${id} ${s.theme.color === id ? "is-active" : ""}`, attr: { "aria-label": label } });
			b.onclick = async () => {
				s.theme.color = id;
				await this.save(true);
				this.p.applyTheme();
			};
		}
		new Setting(el).setName("盈亏颜色").setDesc("交易复盘、报表里盈利和亏损的颜色").addDropdown((d) => d
			.addOptions({ cn: "红涨绿跌（A 股习惯）", us: "绿涨红跌（美股习惯）" })
			.setValue(s.theme.pnl).onChange(async (v) => { s.theme.pnl = v as "cn" | "us"; await this.save(); this.p.applyTheme(); }));
		new Setting(el).setName("文件列表").setHeading();
		this.text(el, "大文件夹阈值", "智能展开时，文件数超过这个数的文件夹保持折叠", () => String(s.explorer.bigFolder), (v) => (s.explorer.bigFolder = Math.max(1, Number(v) || 50)));
		this.toggle(el, "启动时智能展开", "打开 Obsidian 时自动整理文件列表的展开状态", () => s.explorer.smartOnStartup, (v) => (s.explorer.smartOnStartup = v));
		new Setting(el).setName("启动时打开").addDropdown((dd) => dd
			.addOptions({ none: "不打开", report: "报表", daily: "今日日笔记", custom: "指定文件" })
			.setValue(s.startupOpen).onChange(async (v) => { s.startupOpen = v as any; await this.save(true); }));
		if (s.startupOpen === "custom") this.text(el, "启动文件路径", "", () => s.startupPath, (v) => (s.startupPath = v));
	}

	s_routing(el: HTMLElement) {
		const s = this.p.settings;
		el.createEl("p", { cls: "fk-muted", text: "对象的类型 + 某个属性的值决定它所在的文件夹。修改属性后文件会自动移动；只会移动位于该组目录、Inbox 或库根目录里的文件，你手动放到别处的文件不会被搬走。" });
		this.toggle(el, "启用自动路由", "", () => s.routing.enabled, (v) => (s.routing.enabled = v));
		this.toggle(el, "完成时自动记录「完成时间」", "状态改为 Done 时写入，改回其他状态时清空", () => s.routing.stampDoneTime, (v) => (s.routing.stampDoneTime = v));
		s.routing.groups.forEach((g, i) => {
			const box = el.createDiv("fk-route-card");
			const head = new Setting(box).setName(g.name || `规则 ${i + 1}`).setHeading();
			head.addToggle((t) => t.setValue(g.enabled).onChange(async (v) => { g.enabled = v; await this.save(); }));
			head.addExtraButton((b) => b.setIcon("trash-2").setTooltip("删除").onClick(async () => {
				s.routing.groups.splice(i, 1);
				await this.save(true);
			}));
			this.text(box, "名称", "", () => g.name, (v) => (g.name = v));
			new Setting(box).setName("对象类型").addDropdown((dd) => {
				OBJECT_KINDS.forEach((k) => dd.addOption(k, k));
				dd.setValue(g.kind).onChange(async (v) => { g.kind = v; await this.save(); });
			});
			this.text(box, "依据属性", "", () => g.propertyName, (v) => (g.propertyName = v));
			this.text(box, "默认文件夹", "属性为空或不在下表时", () => g.defaultFolder, (v) => (g.defaultFolder = v));
			this.text(box, "清空时回填", "可留空", () => g.defaultValueOnClear ?? "", (v) => (g.defaultValueOnClear = v || undefined));
			new Setting(box).setName("值 → 文件夹").setDesc("每行一条，例如  Done = 任务/已完成").addTextArea((t) => {
				t.inputEl.rows = Math.max(3, Object.keys(g.routes).length + 1);
				t.inputEl.addClass("fk-mono");
				t.setValue(Object.entries(g.routes).map(([k, v]) => `${k} = ${v}`).join("\n")).onChange(async (v) => {
					const r: Record<string, string> = {};
					for (const line of v.split("\n")) {
						const mm = line.match(/^\s*([^=]+?)\s*=\s*(.+?)\s*$/);
						if (mm) r[mm[1]] = mm[2];
					}
					g.routes = r;
					await this.save();
				});
			});
		});
		new Setting(el)
			.addButton((b) => b.setButtonText("添加规则").onClick(async () => {
				s.routing.groups.push({ enabled: true, name: "新规则", kind: "Task", propertyName: "Status", defaultFolder: s.dirs.inbox, routes: {} });
				await this.save(true);
			}))
			.addButton((b) => b.setButtonText("恢复默认规则").setWarning().onClick(() => new ConfirmModal(this.app, "恢复默认路由规则", "会覆盖当前所有规则。", async () => {
				s.routing.groups = structuredClone(DEFAULT_ROUTE_GROUPS);
				await this.save(true);
			}, true).open()))
			.addButton((b) => b.setButtonText("立即整理全库").setCta().onClick(async () => new Notice(`已移动 ${await this.p.router.routeAll()} 个文件`)));
	}

	s_features(el: HTMLElement) {
		const f = this.p.settings.features;
		const items: [keyof typeof f, string, string][] = [
			["routing", "自动路由", "根据属性移动文件"],
			["capture", "速记", "面板里的速记页签"],
			["editorTimestamps", "编辑器时间戳", "在日笔记里，在「- 12:30：」行末回车会自动生成下一条带时间的记录"],
			["reminders", "排期提醒", "根据 计划开始 / 计划结束 提醒"],
			["focus", "专注番茄钟", ""],
			["checkin", "习惯打卡", ""],
			["scratch", "草稿", "随手写的暂存区，存在插件数据里"],
			["dock", "动作面板", ""],
			["reports", "报表", ""],
		];
		for (const [k, n, d] of items) this.toggle(el, n, d, () => f[k], (v) => (f[k] = v), () => this.p.refreshPanels());
		el.createEl("p", { cls: "fk-muted fk-small", text: "部分开关（如编辑器时间戳、提醒）重新加载插件后完全生效。" });
	}

	s_capture(el: HTMLElement) {
		const c = this.p.settings.capture;
		const pr = this.p.settings.periodic;
		new Setting(el).setName("日笔记 / 速记").setHeading();
		this.text(el, "周期笔记文件夹", "", () => c.dailyFolder, (v) => (c.dailyFolder = v));
		this.text(el, "日笔记文件名格式", "moment 格式，方括号内为原文", () => c.dailyPattern, (v) => (c.dailyPattern = v));
		this.text(el, "速记写入的标题", "速记会追加到这个标题下面", () => c.sectionHeading, (v) => (c.sectionHeading = v));
		this.toggle(el, "回车自动时间戳", "", () => c.autoTimestampOnEnter, (v) => (c.autoTimestampOnEnter = v));
		new Setting(el).setName("周期笔记格式").setHeading();
		this.text(el, "周笔记", "", () => pr.weekPattern, (v) => (pr.weekPattern = v));
		this.text(el, "月笔记", "", () => pr.monthPattern, (v) => (pr.monthPattern = v));
		this.text(el, "季笔记", "", () => pr.quarterPattern, (v) => (pr.quarterPattern = v));
		this.text(el, "年笔记", "", () => pr.yearPattern, (v) => (pr.yearPattern = v));
		new Setting(el).setName("打卡").setHeading();
		this.toggle(el, "打卡时写入日笔记", "在速记区追加一条打卡记录", () => this.p.settings.checkin.writeToDaily, (v) => (this.p.settings.checkin.writeToDaily = v));
		const archived = this.p.settings.checkin.habits.filter((h) => h.archived);
		for (const h of archived) {
			new Setting(el).setName(`${h.icon} ${h.name}`).setDesc("已归档")
				.addButton((b) => b.setButtonText("恢复").onClick(async () => { h.archived = false; await this.save(true); }))
				.addButton((b) => b.setButtonText("删除").setWarning().onClick(async () => {
					this.p.settings.checkin.habits = this.p.settings.checkin.habits.filter((x) => x.id !== h.id);
					await this.save(true);
				}));
		}
	}

	s_reminders(el: HTMLElement) {
		const r = this.p.settings.reminders;
		new Setting(el).setName("提醒").setHeading();
		this.text(el, "默认时间", "只填日期时在这个时间提醒（HH:mm）", () => r.defaultTime, (v) => (r.defaultTime = /^\d{1,2}:\d{2}$/.test(v) ? v : "09:00"));
		new Setting(el).setName("提前提醒").addDropdown((d) => d
			.addOptions({ "0": "准时", "5": "提前 5 分钟", "15": "提前 15 分钟", "30": "提前 30 分钟", "60": "提前 1 小时", "1440": "提前 1 天" })
			.setValue(String(r.advanceMinutes)).onChange(async (v) => { r.advanceMinutes = Number(v); await this.save(); }));
		this.toggle(el, "系统通知", "除了 Obsidian 内通知外，再发一条系统通知（桌面端）", () => r.systemNotification, (v) => (r.systemNotification = v));
		new Setting(el).setName("专注").setHeading();
		new Setting(el).setName("专注时长（分钟）").addSlider((s) => s.setLimits(5, 90, 5).setValue(this.p.settings.focus.minutes).setDynamicTooltip().onChange(async (v) => { this.p.settings.focus.minutes = v; await this.save(); }));
		new Setting(el).setName("休息时长（分钟）").addSlider((s) => s.setLimits(1, 30, 1).setValue(this.p.settings.focus.breakMinutes).setDynamicTooltip().onChange(async (v) => { this.p.settings.focus.breakMinutes = v; await this.save(); }));
		new Setting(el).setName("清空专注记录").addButton((b) => b.setButtonText("清空").setWarning().onClick(() =>
			new ConfirmModal(this.app, "清空专注记录", "所有专注历史会被删除，无法恢复。", async () => {
				this.p.settings.focus.records = [];
				await this.save();
			}, true).open()));
	}

	s_dock(el: HTMLElement) {
		el.createEl("p", { cls: "fk-muted", text: "勾选的动作会出现在面板的「常用」区，顺序按勾选先后。" });
		const common = this.p.settings.dock.common;
		for (const a of ACTIONS) {
			new Setting(el).setName(a.label).setDesc(a.id).addToggle((t) => t.setValue(common.includes(a.id)).onChange(async (v) => {
				const i = common.indexOf(a.id);
				if (v && i < 0) common.push(a.id);
				if (!v && i >= 0) common.splice(i, 1);
				await this.save();
				this.p.refreshPanels();
			}));
		}
	}

	s_report(el: HTMLElement) {
		const r = this.p.settings.report;
		new Setting(el).setName("显示的页签").setHeading();
		const all: [string, string][] = [["overview", "总览"], ["actions", "行动"], ["trade", "交易"], ["health", "健康"], ["tasks", "任务"], ["projects", "项目"], ["notes", "笔记"], ["info", "信息"], ["areas", "领域"], ["time", "时间"]];
		for (const [id, label] of all) {
			new Setting(el).setName(label).addToggle((t) => t.setValue(r.tabs.includes(id)).onChange(async (v) => {
				const set = new Set(r.tabs);
				v ? set.add(id) : set.delete(id);
				r.tabs = all.map(([x]) => x).filter((x) => set.has(x));
				await this.save();
			}));
		}
		new Setting(el).setName("其他").setHeading();
		new Setting(el).setName("默认页签").addDropdown((d) => d
			.addOptions({ overview: "总览", actions: "行动", trade: "交易", health: "健康", tasks: "任务", projects: "项目", notes: "笔记", info: "信息", areas: "领域", time: "时间" })
			.setValue(r.defaultTab).onChange(async (v) => { r.defaultTab = v; await this.save(); }));
		new Setting(el).setName("热力图天数").addDropdown((d) => d
			.addOptions({ "91": "3 个月", "182": "半年", "365": "一年" })
			.setValue(String(r.heatmapDays)).onChange(async (v) => { r.heatmapDays = Number(v); await this.save(); }));
		this.text(el, "沉睡领域阈值（天）", "", () => String(r.dormantDays), (v) => (r.dormantDays = Math.max(1, Number(v) || 30)));
		this.text(el, "出生日期", "YYYY-MM-DD，用于「人生进度」，只保存在本地", () => r.birthDate, (v) => (r.birthDate = v));
		this.text(el, "预期寿命（岁）", "", () => String(r.lifespan), (v) => (r.lifespan = Math.max(1, Number(v) || 90)));
	}

	s_maintain(el: HTMLElement) {
		new Setting(el).setName("简化文件夹结构").setDesc("项目、信息平铺（去掉待处理 / 已完成），关闭自动路由，删除任务总览，重写项目总览")
			.addButton((b) => b.setButtonText("查看并执行").setCta().onClick(() => new SimplifyModal(this.p).open()));
		new Setting(el).setName("整理笔记结构").setDesc("把笔记子文件夹（Idea / Log / Ref…）里的文件移到「笔记」一个文件夹按时间排，Ref 转为信息，去掉笔记类型")
			.addButton((b) => b.setButtonText("查看并整理").setCta().onClick(() => new FlattenModal(this.p).open()));
		new Setting(el).setName("清理出厂示例").setDesc("把 FLO.W 自带的「什么是 XX」说明、各文件夹里重复的「全部 XX.base」、不用的笔记类型空文件夹移到回收站")
			.addButton((b) => b.setButtonText("查看并清理").setCta().onClick(() => new CleanupModal(this.p).open()));
		new Setting(el).setName("初始化库结构").setDesc("创建缺失的文件夹、默认模板与主页 Base（不会覆盖已有文件）")
			.addButton((b) => b.setButtonText("初始化").setCta().onClick(async () => new Notice(`完成，新建 ${await setupVault(this.p)} 个文件`)));
		new Setting(el).setName("恢复默认模板").setDesc("覆盖模板文件夹里的对象模板与周期模板；已创建的笔记不受影响")
			.addButton((b) => b.setButtonText("恢复").setWarning().onClick(() => new ConfirmModal(this.app, "恢复默认模板", "模板里的自定义内容会被覆盖，确定吗？", async () => {
				new Notice(`已写入 ${await setupVault(this.p, true)} 个文件`);
			}, true).open()));
		new Setting(el).setName("整理全库路由").setDesc("按当前规则把所有对象移动到对应文件夹")
			.addButton((b) => b.setButtonText("执行").onClick(async () => new Notice(`已移动 ${await this.p.router.routeAll()} 个文件`)));
		new Setting(el).setName("重置提醒记录").setDesc("清空「已提醒」标记；过去 12 小时内到期的提醒会再弹一次")
			.addButton((b) => b.setButtonText("重置").onClick(async () => { this.p.settings.reminders.notified = {}; await this.save(); this.p.reminders.start(); }));
	}
}
