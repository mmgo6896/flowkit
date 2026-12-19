import { libraryMode } from "./utils";
import { groupAttachments } from "./localimages";
import { renameTypeProperty } from "./typerename";
import { chatPostId, migrateChatArchive, rerenderChat } from "./chatimport";
import { DropProjectsModal } from "./dropprojects";
import { AreaFoldersModal, planRepair, planSourceFolders, RepairModal, SourceFoldersModal } from "./areafolders";
import { startChatWatch } from "./chatwatch";
import { ChatImportModal } from "./chatimport";
import { cleanCurrent } from "./clean";
import { MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { fileKind, isBloggerPage, isSourceByPlace } from "./utils";
import { addHealthBlock, registerHealthBlock } from "./healthblock";
import { registerReviewBlocks, ensureReviewPage, adoptedSections } from "./review";
import { moment } from "./moment";
import { authorOfNote, untagTopics, polishXhsPages, rerenderXhsNote, rerenderXhsNotes, xhsNoteId } from "./xhsimport";
import { askFollow, authorToSource, moveSourcesToBloggers } from "./blogger";
import { sourcePages } from "./sources";
import { moveToAttachmentFolder } from "./localimages";
import { offerSnapshotRemoval, removeSnapshots } from "./snapshot";
import { rerenderPostComments } from "./postimport";
import { ACTIONS, actionById } from "./actions";
import {
	AreaHealthModal, diaryFolder, overviewNames, ensureNotesOverview, offerUntitledCleanup, tradeReviewTemplatePath, CleanupModal, CreateObjectModal, FlattenModal, Router, flattenTemplates, findTemplateFolder, upgradeHomeBases, flattenHome, dropOverview, pinToTopDesign, templateBlankNote, plainNotes, leanSources, leanMaterial, tidyDateNames, sourceDateColumns, tidyAreaPages, tidyAreaPage, leadingLine, commentHeadings, renameInvestArea, openTopDesign, SimplifyModal, TidyModal, completeObject, openTradeReview, insertProjectType, insertRelatedBase, openPeriodic, pickRelation, setupVault,
} from "./core";
import { FlowPanelView, PANEL_VIEW, PanelTab } from "./panel";
import { REPORT_VIEW, ReportView } from "./report";
import { FocusService, ReminderService, ScheduleModal, selectionToScratch, timestampExtension } from "./services";
import { FlowKitSettings, mergeSettings, migrateSettings, restoreLibrary } from "./settings";
import { TodoIndex, setDueOnCurrentLine } from "./todos";
import { addExplorerButton, collapseAll, smartExpand, toggleSmart } from "./explorer";
import { ConvertTasksModal, ensureTemplateHealthFields } from "./health";
import { FlowKitSettingTab } from "./settings-tab";

export default class FlowKitPlugin extends Plugin {
	settings!: FlowKitSettings;
	router!: Router;
	reminders!: ReminderService;
	focus!: FocusService;
	todos!: TodoIndex;
	private statusEl: HTMLElement | null = null;

	async onload() {
		const raw = await this.loadData();
		this.settings = mergeSettings(raw);
		if (await restoreLibrary(this.settings, path => this.app.vault.adapter.exists(path))) await this.saveSettings();
		registerHealthBlock(this);
		registerReviewBlocks(this);
		if (!raw) {
			// first run: reuse an existing FLO.W-style template folder if the vault has one
			await this.saveSettings();
		}
		if (migrateSettings(this.settings)) await this.saveSettings();
		this.router = new Router(this);
		this.todos = new TodoIndex(this);
		this.reminders = new ReminderService(this);
		this.focus = new FocusService(this);

		this.registerView(PANEL_VIEW, (leaf) => new FlowPanelView(leaf, this));
		this.registerView(REPORT_VIEW, (leaf) => new ReportView(leaf, this));
		this.addSettingTab(new FlowKitSettingTab(this.app, this));
		this.applyTheme();

		this.addRibbonIcon("waves", "FlowKit 面板", () => this.openPanel("dock"));
		this.addRibbonIcon("presentation", "FlowKit 报表", () => this.openReport());
		this.addRibbonIcon("zap", "FlowKit 速记", () => this.openPanel("capture"));

		this.registerCommands();
		this.registerEditorExtension(timestampExtension(this));

		// routing
		this.registerEvent(this.app.metadataCache.on("changed", (file) => {
			window.setTimeout(() => void this.router.handle(file), 250);
			if (this.todos.ready) void this.todos.update(file);
		}));
		this.registerEvent(this.app.vault.on("delete", (f) => this.todos.remove(f.path)));
		this.registerEvent(this.app.vault.on("rename", (f, old) => f instanceof TFile && this.todos.rename(old, f)));

		// focus status bar
		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("fk-status");
		this.statusEl.onclick = () => this.openPanel("focus");
		this.focus.onChange(() => this.updateStatus());
		this.updateStatus();

		// file menu
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile)) return;
			menu.addItem((i) => i.setTitle("加入顶层设计").setIcon("pin").onClick(() => pinToTopDesign(this, file)));
			if (file.extension !== "md") return;
			menu.addItem((i) => i.setTitle("FlowKit：排期 / 提醒").setIcon("alarm-clock").onClick(() => new ScheduleModal(this, file).open()));
			// a 小红书 note whose blogger has no folder of their own yet
			if (authorOfNote(this, file) && !isSourceByPlace(this.app, this.settings, file) && !sourcePages(this).some((x) => x.basename === authorOfNote(this, file)))
				menu.addItem((i) => i.setTitle(`建博主档案「${authorOfNote(this, file)}」`).setIcon("user-plus").onClick(() => askFollow(this, file)));
		}));
		this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor) => {
			if (!this.settings.features.scratch || !editor.getSelection()) return;
			menu.addItem((i) => i.setTitle("复制到 FlowKit 草稿").setIcon("notebook-pen").onClick(() => selectionToScratch(this, editor, false)));
			menu.addItem((i) => i.setTitle("移动到 FlowKit 草稿").setIcon("scissors").onClick(() => selectionToScratch(this, editor, true)));
		}));

		// click a picture in a chat card → full size; click again or Esc to close
		this.registerDomEvent(document, "click", (e) => {
			const t = e.target as HTMLElement | null;
			// pictures in chat cards, and any picture in a note in reading view (not ones that are links)
			if (!(t instanceof HTMLImageElement) || t.closest("a")) return;
			if (!t.closest('.callout[data-callout="chat"]') && !t.closest(".markdown-reading-view .image-embed")) return;
			e.preventDefault();
			e.stopPropagation();
			// every picture of the same note (or the same chat card), in page order
			const scope = t.closest(".markdown-reading-view, .markdown-preview-view, .markdown-source-view") ?? document.body;
			const all = Array.from(scope.querySelectorAll("img")).filter(
				(x) => !x.closest("a") && (!!x.closest('.callout[data-callout="chat"]') || !!x.closest(".image-embed")),
			) as HTMLImageElement[];
			let i = Math.max(0, all.indexOf(t));
			const box = document.body.createDiv({ cls: "fk-lightbox" });
			const img = box.createEl("img");
			const count = box.createDiv({ cls: "fk-lb-count" });
			const show = () => {
				img.src = all[i].currentSrc || all[i].src;
				count.setText(all.length > 1 ? `${i + 1} / ${all.length}` : "");
			};
			const step = (d: number) => {
				i = (i + d + all.length) % all.length;
				show();
			};
			if (all.length > 1) {
				const prev = box.createDiv({ cls: "fk-lb-nav fk-lb-prev", text: "‹" });
				const next = box.createDiv({ cls: "fk-lb-nav fk-lb-next", text: "›" });
				prev.onclick = (ev) => (ev.stopPropagation(), step(-1));
				next.onclick = (ev) => (ev.stopPropagation(), step(1));
			}
			show();
			const close = () => {
				box.remove();
				document.removeEventListener("keydown", onKey, true);
			};
			const onKey = (k: KeyboardEvent) => {
				if (k.key === "Escape") close();
				else if (k.key === "ArrowLeft" && all.length > 1) step(-1);
				else if (k.key === "ArrowRight" && all.length > 1) step(1);
				else return;
				k.stopPropagation();
				k.preventDefault();
			};
			box.onclick = close;
			document.addEventListener("keydown", onKey, true);
		}, { capture: true });

		this.app.workspace.onLayoutReady(async () => {
			await findTemplateFolder(this).catch(() => null);
			const moved = await flattenTemplates(this);
			if (moved) new Notice(`FlowKit：模板已整理到「工具/模板」（${moved} 个）`);
			// creates only what is missing (folders, templates, home bases); never overwrites
			const rn = await renameInvestArea(this);
			if (rn) new Notice(`FlowKit：${rn}`, 8000);
			const plain = await plainNotes(this).catch(() => 0);
			if (plain) new Notice(`FlowKit：${plain} 篇笔记去掉了用不到的属性（类型：笔记、空的关联领域、笔记类型）`, 7000);
			// blank notes from Obsidian's own "new note" get FlowKit's properties
			this.registerEvent(
				this.app.vault.on("create", (f) => {
					if (!(f instanceof TFile) || f.extension !== "md") return;
					window.setTimeout(() => void templateBlankNote(this, f).catch(() => {}), 300);
					// whatever filled it (a template, another plugin): drop what the folder already says
					window.setTimeout(() => void tidyAreaPage(this, f).catch(() => {}), 1500);
				}),
			);
			// one-time restructuring prompts, shown one after the other — only once all properties are read
			await this.cacheReady();
			const lean = await leanSources(this).catch(() => 0);
			const leanM = await leanMaterial(this).catch(() => 0);
			const renamed = await tidyDateNames(this).catch(() => 0);
			await sourceDateColumns(this).catch(() => 0);
			await tidyAreaPages(this).catch(() => 0);
			if (await addHealthBlock(this).catch(() => false)) new Notice("FlowKit：健康页加上了最近 30 天的身体数据", 6000);
			await leadingLine(this).catch(() => 0);
			await commentHeadings(this).catch(() => 0);
			const movedImgs = await moveToAttachmentFolder(this).catch(() => 0);
			if (movedImgs) new Notice(`FlowKit：${movedImgs} 个图片移到了 Obsidian 设置的附件文件夹，笔记里的链接已跟着更新`, 8000);
			offerSnapshotRemoval(this);
			const diaryMoved = await diaryFolder(this).catch(() => 0);
			if (diaryMoved) new Notice(`FlowKit：${diaryMoved} 篇日记、周记、交易复盘移到了「${this.settings.capture.dailyFolder}」`, 8000);
			const renamedAreas = await overviewNames(this).catch(() => 0);
			if (renamedAreas) new Notice(`FlowKit：${renamedAreas} 个领域页统一改名为「X总览」`, 6000);
			await ensureNotesOverview(this).catch(() => {});
			await ensureReviewPage(this).catch(() => {});
			await adoptedSections(this, tradeReviewTemplatePath(this)).catch(() => {});
			// empty 「未命名」 notes: looked for once a day
			const today = moment().format("YYYY-MM-DD");
			if ((this.settings as any).untitledChecked !== today) {
				(this.settings as any).untitledChecked = today;
				await this.saveSettings();
				window.setTimeout(() => void offerUntitledCleanup(this).catch(() => {}), 4000);
			}
			const toBloggers = await moveSourcesToBloggers(this).catch(() => 0);
			if (toBloggers) new Notice(`FlowKit：${toBloggers} 个博主页移到了「博主」文件夹，他们的内容留在原处`, 8000);
			await polishXhsPages(this).catch(() => 0);
			await untagTopics(this).catch(() => 0);
			await rerenderPostComments(this).catch(() => 0);
			const xr = await rerenderXhsNotes(this).catch(() => 0);
			// filling in 作者 on a 小红书 note marks that person's comments
			const lastAuthor = new Map<string, string>();
			this.registerEvent(
				this.app.metadataCache.on("changed", (f, _d, cache) => {
					if (!xhsNoteId(this, f)) return;
					const a = authorOfNote(this, f);
					const before = lastAuthor.get(f.path);
					lastAuthor.set(f.path, a);
					if (before !== undefined && before !== a) void rerenderXhsNote(this, f);
				}),
			);
			for (const f of this.app.vault.getMarkdownFiles()) if (xhsNoteId(this, f)) lastAuthor.set(f.path, authorOfNote(this, f));
			const toSource = await authorToSource(this).catch(() => 0);
			if (toSource) new Notice(`FlowKit：${toSource} 篇小红书笔记的「作者」改成了「来源」链接`, 6000);
			if (xr) new Notice(`FlowKit：${xr} 篇小红书笔记的评论按新格式重排了（名字可点开主页）`, 7000);
			if (renamed) new Notice(`FlowKit：${renamed} 个文件名的日期改成了「12-03 早盘」这种写法`, 7000);
			if (leanM) new Notice(`FlowKit：${leanM} 篇去掉了重复的属性，只留 来源 · 日期 · 链接`, 7000);
			if (lean) new Notice(`FlowKit：${lean} 个来源页去掉了用不到的属性（文件夹已经说明它是来源、属于哪个领域）`, 7000);
			const done = (this.settings.done ??= []);
			const askArea = this.settings.dirs.area !== "" && !done.includes("area-root-prompt");
			const askProjects = !done.includes("drop-projects") && !done.includes("drop-projects-prompt");
			const askRepair = this.settings.layout === "area-folders" && !done.includes("repair-prompt") && planRepair(this).length > 0;
			if (askRepair) done.push("repair-prompt");
			const askSources = this.settings.layout === "area-folders" && !done.includes("source-folders") && !done.includes("source-folders-prompt") && planSourceFolders(this).length > 0;
			if (askSources) done.push("source-folders-prompt");
			if (askArea) done.push("area-root-prompt");
			if (askProjects) done.push("drop-projects-prompt");
			if (askArea || askProjects || askRepair || askSources) {
				await this.saveSettings();
				const sources = () => askSources && new SourceFoldersModal(this).open();
				const repair = () => (askRepair ? new RepairModal(this, sources).open() : sources());
				const projects = () => (askProjects ? new DropProjectsModal(this, repair).open() : repair());
				window.setTimeout(() => (askArea ? new AreaFoldersModal(this, () => projects()).open() : projects()), 1200);
			}
			const flat = await flattenHome(this).catch(() => "");
			if (flat) new Notice(`FlowKit：${flat}`, 6000);
			const up = await upgradeHomeBases(this);
			const dropped = await dropOverview(this).catch(() => "");
			if (dropped) new Notice(`FlowKit：${dropped}`, 6000);
			if (up) new Notice(`FlowKit：${up}`);
			const n = await setupVault(this, false, true);
			await ensureTemplateHealthFields(this);
			await this.todos.build();
			addExplorerButton(this);
			await migrateChatArchive(this).catch(() => 0);
			await renameTypeProperty(this).catch((e) => console.error("FlowKit rename type", e));
			if (!(this.settings.done ?? []).includes("attachments-by-source")) {
				const moved = await groupAttachments(this).catch(() => 0);
				(this.settings.done ??= []).push("attachments-by-source");
				await this.saveSettings();
				if (moved) new Notice(`FlowKit：${moved} 张图片按人归进了「工具/附件」下的文件夹`, 6000);
			}
			// one-time: imported chats get the new layout (rebuilt from the hidden archive; 摘要 / 我的想法 untouched)
			if (!(this.settings.done ?? []).includes("chat-name-time")) {
				await this.cacheReady();
				let n = 0;
				for (const f of this.app.vault.getMarkdownFiles()) {
					if (!chatPostId(this.app.metadataCache.getFileCache(f)?.frontmatter ?? {})) continue;
					if (await rerenderChat(this, f).catch(() => false)) n++;
				}
				(this.settings.done ??= []).push("chat-layout-2", "chat-images-local", "chat-no-sections", "chat-no-markers", "chat-no-gap", "chat-name-time");
				await this.saveSettings();
				if (n) new Notice(`FlowKit：${n} 篇聊天换成了新排版，图片已存到本地`, 6000);
			}
			startChatWatch(this);
			// area and source pages are just their tables: open them in reading view, so the cursor
			// does not land inside the ```base code and show it as source
			// a person's page in 博主/ is written in (我的评价), so it opens as usual
			const isTablePage = (f: TFile | null) =>
				!!f && f.extension === "md" && !isBloggerPage(f) && (fileKind(this.app, this.settings, f) === "Area" || isSourceByPlace(this.app, this.settings, f));
			const toReading = (view: MarkdownView) => {
				if (!isTablePage(view.file) || view.getMode() === "preview") return;
				const st = view.leaf.getViewState();
				void view.leaf.setViewState({ ...st, state: { ...(st.state ?? {}), mode: "preview" } });
			};
			this.registerEvent(
				this.app.workspace.on("file-open", (f) => {
					if (!(f instanceof TFile) || !isTablePage(f)) return;
					// the view gets its file a moment after the event
					window.setTimeout(() => {
						this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => {
							const v = leaf.view as MarkdownView;
							if (v.file === f && leaf === this.app.workspace.getMostRecentLeaf()) toReading(v);
						});
					}, 80);
				}),
			);
			// tabs restored from last time
			this.app.workspace.getLeavesOfType("markdown").forEach((leaf) => toReading(leaf.view as MarkdownView));
			this.registerEvent(this.app.workspace.on("layout-change", () => addExplorerButton(this)));
			if (this.settings.explorer.smartOnStartup) window.setTimeout(() => smartExpand(this), 600);
			if (n) new Notice(`FlowKit 补齐了 ${n} 个缺失的模板 / 总览文件`);
			if (this.settings.features.reminders) this.reminders.start();
			await this.startupOpen();
		});
	}

	onunload() {
		this.reminders.stop();
		this.focus.stop(true);
		document.body.removeClass(...[...document.body.classList].filter((c) => c.startsWith("fk-theme-") || c === "fk-pnl-us"));
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	runAction(id: string) {
		return actionById(id)?.run(this);
	}

	applyTheme() {
		const body = document.body;
		[...body.classList].filter((c) => c.startsWith("fk-theme-")).forEach((c) => body.removeClass(c));
		body.addClass(`fk-theme-${this.settings.theme.color}`);
		body.toggleClass("fk-pnl-us", this.settings.theme.pnl === "us");
	}

	private updateStatus() {
		if (!this.statusEl) return;
		const f = this.focus;
		if (f.phase === "idle" || !this.settings.features.focus) {
			this.statusEl.empty();
			this.statusEl.hide();
			return;
		}
		this.statusEl.show();
		const left = f.leftMs;
		const mm = String(Math.floor(left / 60000)).padStart(2, "0");
		const ss = String(Math.floor((left % 60000) / 1000)).padStart(2, "0");
		this.statusEl.setText(`${f.phase === "break" ? "☕" : f.phase === "paused" ? "⏸" : "🍅"} ${mm}:${ss}`);
	}

	/* ---------- views ---------- */
	async openPanel(tab: PanelTab = "dock") {
		let leaf: WorkspaceLeaf | null = this.app.workspace.getLeavesOfType(PANEL_VIEW)[0] ?? null;
		if (!leaf) {
			leaf = this.app.workspace.getRightLeaf(false);
			await leaf?.setViewState({ type: PANEL_VIEW, active: true });
		}
		if (!leaf) return;
		await this.app.workspace.revealLeaf(leaf);
		await (leaf as any).loadIfDeferred?.();
		let v = leaf.view;
		if (!(v instanceof FlowPanelView)) {
			// a stale tab left from an older plugin build: rebuild it
			await leaf.setViewState({ type: PANEL_VIEW, active: true });
			v = leaf.view;
		}
		if (v instanceof FlowPanelView) v.setTab(tab);
	}

	async openReport(home = false) {
		if (!this.settings.features.reports) return void new Notice("报表功能已关闭");
		const existing = this.app.workspace.getLeavesOfType(REPORT_VIEW)[0];
		if (existing) {
			await this.app.workspace.revealLeaf(existing);
			await (existing as any).loadIfDeferred?.();
			if (existing.view instanceof ReportView) {
				if (home) existing.view.showOverview();
				else existing.view.refresh();
				return;
			}
			// stale / half-loaded tab: rebuild it in place
			await existing.setViewState({ type: REPORT_VIEW, active: true });
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: REPORT_VIEW, active: true });
	}

	/** resolves once Obsidian has read every note's properties (startup) */
	cacheReady(): Promise<void> {
		const mc: any = this.app.metadataCache;
		if (mc.resolved) return Promise.resolve();
		return new Promise((res) => {
			const ref = this.app.metadataCache.on("resolved", () => {
				this.app.metadataCache.offref(ref);
				res();
			});
			window.setTimeout(res, 8000);
		});
	}

	refreshPanels() {
		for (const l of this.app.workspace.getLeavesOfType(PANEL_VIEW)) if (l.view instanceof FlowPanelView) l.view.render();
	}

	private async startupOpen() {
		const s = this.settings;
		if (s.startupOpen === "report") await this.openReport(libraryMode(s));
		else if (s.startupOpen === "daily") await openPeriodic(this, "day");
		else if (s.startupOpen === "custom" && s.startupPath) {
			const f = this.app.vault.getAbstractFileByPath(s.startupPath);
			if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
		}
	}

	/* ---------- commands ---------- */
	private registerCommands() {
		const cmd = (id: string, name: string, callback: () => unknown) => this.addCommand({ id, name: `${name}`, callback: () => void callback() });
		cmd("open-panel", "打开面板", () => this.openPanel("dock"));
		cmd("open-report", "打开报表", () => this.openReport());
		cmd("open-capture", "打开速记", () => this.openPanel("capture"));
		cmd("open-focus", "打开专注", () => this.openPanel("focus"));
		cmd("open-checkin", "打开打卡", () => this.openPanel("checkin"));
		cmd("open-scratch", "打开草稿", () => this.openPanel("scratch"));

		cmd("create-note", "创建笔记", () => new CreateObjectModal(this, "Note").open());
		cmd("create-area", "创建领域", () => new CreateObjectModal(this, "Area").open());
		cmd("create-info", libraryMode(this.settings) ? "创建资料" : "创建信息", () => new CreateObjectModal(this, "Info").open());

		cmd("top-design", "打开顶层设计", () => openTopDesign(this));
		cmd("today", "打开今日日笔记", () => openPeriodic(this, "day"));
		cmd("trade-review", "打开今日交易复盘", () => openTradeReview(this));
		cmd("this-week", "打开本周笔记", () => openPeriodic(this, "week"));
		cmd("this-month", "打开本月笔记", () => openPeriodic(this, "month"));
		cmd("this-quarter", "打开本季笔记", () => openPeriodic(this, "quarter"));
		cmd("this-year", "打开本年笔记", () => openPeriodic(this, "year"));

		cmd("complete", "标记当前对象完成 / 重新打开", () => completeObject(this, this.app.workspace.getActiveFile()));
		cmd("schedule", "排期 / 提醒", () => {
			const f = this.app.workspace.getActiveFile();
			f ? new ScheduleModal(this, f).open() : new Notice("没有打开的文件");
		});
		cmd("relate-area", "添加关联：领域", () => pickRelation(this, ["Area"]));
		cmd("relate-project", "添加关联：项目", () => pickRelation(this, ["Project"]));
		cmd("relate-task", "添加关联：任务", () => pickRelation(this, ["Task"]));
		cmd("relate-note", "添加关联：笔记", () => pickRelation(this, ["Note"]));
		cmd("relate-info", "添加关联：信息", () => pickRelation(this, ["Info"]));
		cmd("relate-recent", "添加关联：最近打开", () => pickRelation(this, "recent"));
		cmd("insert-projects-base", "插入关联项目 Base", () => insertRelatedBase(this, "Project"));
		cmd("insert-notes-base", "插入关联笔记 Base", () => insertRelatedBase(this, "Note"));
		cmd("insert-info-base", "插入关联信息 Base", () => insertRelatedBase(this, "Info"));
		cmd("insert-project-type", "插入项目类型模板", () => insertProjectType(this));
		cmd("area-health", "领域体检", () => new AreaHealthModal(this).open());
		cmd("cleanup", "清理出厂示例", () => new CleanupModal(this).open());
		cmd("convert-tasks", "把任务文件转成待办勾选框", () => new ConvertTasksModal(this).open());
		this.addCommand({ id: "pin-top-design", name: "把当前笔记加入顶层设计", callback: () => { const f = this.app.workspace.getActiveFile(); if (f) void pinToTopDesign(this, f); else new Notice("先打开一篇笔记"); } });
		if (!libraryMode(this.settings)) this.addCommand({ id: "source-folders", name: "按领域整理资料（保留独立博主页）", callback: () => new SourceFoldersModal(this).open() });
		this.addCommand({ id: "repair-layout", name: "收拾残留（模板副本、调试文件夹、Inbox）", callback: () => new RepairModal(this).open() });
		this.addCommand({ id: "drop-projects", name: "去掉「项目」（项目页挪进领域文件夹）", callback: () => new DropProjectsModal(this).open() });
		if (!libraryMode(this.settings)) this.addCommand({ id: "area-folders", name: "把领域放到主目录（取消「领域」「信息」文件夹）", callback: () => new AreaFoldersModal(this).open() });
		this.addCommand({
			id: "rerender-chat",
			name: "重新排版这篇聊天（按存档重建原文，图片存到本地）",
			callback: async () => {
				const f = this.app.workspace.getActiveFile();
				if (!f) return void new Notice("先打开一篇导入的聊天");
				new Notice((await rerenderChat(this, f)) ? "已重新排版" : "这篇没有聊天存档，或者已经是最新排版");
			},
		});
		this.addCommand({ id: "import-chat", name: "导入聊天记录（Substack JSON）", callback: () => new ChatImportModal(this).open() });
		this.addCommand({ id: "clean-paste", name: "整理粘贴的聊天/评论（去点赞数、换日期、回复变引用）", editorCallback: (e, v) => v instanceof MarkdownView && cleanCurrent(this, e, v) });
		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, view) => {
				if (!(view instanceof MarkdownView)) return;
				menu.addItem((i) => i.setTitle(editor.getSelection().trim() ? "FlowKit：整理选中的聊天/评论" : "FlowKit：整理这页的聊天/评论").setIcon("sparkles").onClick(() => cleanCurrent(this, editor, view)));
			}),
		);
		this.addCommand({ id: "set-due", name: "给当前行待办设置日期（📅）", editorCallback: () => setDueOnCurrentLine(this) });
		cmd("smart-expand", "文件列表：智能展开（第一层，大文件夹不展开）", () => smartExpand(this));
		cmd("collapse-all", "文件列表：全部收起", () => collapseAll(this));
		cmd("toggle-smart", "文件列表：智能展开 / 收起", () => toggleSmart(this));
		cmd("tidy", "清理杂项（面试资料、重复领域、空 Base）", () => new TidyModal(this).open());
		cmd("simplify", "简化文件夹结构（项目平铺、关闭自动路由）", () => new SimplifyModal(this).open());
		cmd("flatten-notes", "整理笔记结构（全部按时间放进笔记文件夹）", () => new FlattenModal(this).open());
		cmd("route-all", "整理全库路由", async () => new Notice(`已移动 ${await this.router.routeAll()} 个文件`));
		cmd("drop-snapshots", "删除网页快照（改用截图）", async () => {
			const n = await removeSnapshots(this);
			new Notice(n ? `已删除 ${n} 个网页快照` : "没有网页快照", 5000);
		});
		cmd("weekly-review", "打开每周回顾", async () => {
			await ensureReviewPage(this);
			const f = this.app.vault.getAbstractFileByPath(`${this.settings.dirs.note || "笔记"}/每周回顾.md`);
			if (f instanceof TFile) await this.app.workspace.getLeaf(false).openFile(f);
		});
		cmd("untitled-cleanup", "清理空的「未命名」笔记", () => void offerUntitledCleanup(this, false));
		cmd("follow-blogger", "为当前笔记的博主建档案", () => {
			const f = this.app.workspace.getActiveFile();
			if (f) askFollow(this, f);
		});
		cmd("setup", "初始化库结构", async () => new Notice(`完成，新建 ${await setupVault(this)} 个文件`));
		cmd("focus-start", "开始 / 暂停专注", () => {
			const f = this.focus;
			if (f.phase === "idle") f.start();
			else if (f.phase === "paused") f.resume();
			else f.pause();
		});
		cmd("focus-stop", "结束专注", () => this.focus.stop());

		this.addCommand({
			id: "copy-to-scratch", name: "复制选中内容到草稿",
			editorCallback: (editor) => void selectionToScratch(this, editor, false),
		});
		this.addCommand({
			id: "move-to-scratch", name: "移动选中内容到草稿",
			editorCallback: (editor) => void selectionToScratch(this, editor, true),
		});
		// every dock action is also a command
		for (const a of ACTIONS) {
			if (["create-task", "create-project", "create-note", "create-area", "create-info", "open-report", "trade-review", "cleanup-samples", "flatten-notes", "convert-tasks", "simplify", "tidy", "top-design"].includes(a.id)) continue;
			this.addCommand({ id: `action-${a.id}`, name: `动作：${a.label}`, callback: () => void a.run(this) });
		}
	}
}
