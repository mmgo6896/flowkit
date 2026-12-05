import { ItemView, MarkdownView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { moment, Moment, MomentInput } from "./moment";
import type FlowKitPlugin from "./main";
import { ACTIONS, GROUP_LABEL, actionById } from "./actions";
import { ConfirmModal, CreateObjectModal, FilePickerModal, ensurePeriodic, filesOfKind } from "./core";
import { vbars } from "./charts";
import {
	CaptureItem, agenda, appendCapture, dailyNotesByDate, deleteCapture, isChecked, newHabit, readCaptures, streak,
	toggleCaptureTask, toggleCheck,
} from "./services";
import { cnDow, relativeDay, shortWhen, uid, ymd } from "./utils";
import { DueModal } from "./todos";
import { sourceNames, sourcePages } from "./sources";
import { renderHealthCard } from "./health";

export const PANEL_VIEW = "flowkit-panel";
export type PanelTab = "dock" | "capture" | "focus" | "checkin" | "scratch";

const TABS: { id: PanelTab; label: string; icon: string; feature?: keyof FlowKitPlugin["settings"]["features"] }[] = [
	{ id: "dock", label: "动作", icon: "layout-grid", feature: "dock" },
	{ id: "capture", label: "速记", icon: "zap", feature: "capture" },
	{ id: "focus", label: "专注", icon: "timer", feature: "focus" },
	{ id: "checkin", label: "身体", icon: "heart-pulse", feature: "checkin" },
	{ id: "scratch", label: "草稿", icon: "notebook-pen", feature: "scratch" },
];

export class FlowPanelView extends ItemView {
	tab: PanelTab = "dock";
	private body!: HTMLElement;
	private tabBar!: HTMLElement;
	private captureDate = ymd();
	private captureDraft = "";
	private captureAsTask = false;
	private captureDue = "";
	private openGroups = new Set<string>();
	private unsubFocus: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, private p: FlowKitPlugin) {
		super(leaf);
	}
	getViewType() {
		return PANEL_VIEW;
	}
	getDisplayText() {
		return "FlowKit 面板";
	}
	getIcon() {
		return "waves";
	}

	async onOpen() {
		this.containerEl.addClass("fk-root");
		const root = this.contentEl;
		root.empty();
		root.addClass("fk-panel");
		this.tabBar = root.createDiv("fk-tabs");
		this.body = root.createDiv("fk-panel-body");
		this.unsubFocus = this.p.focus.onChange(() => this.tab === "focus" && this.renderFocusTick());
		this.registerEvent(this.p.app.vault.on("modify", (f) => {
			if (this.tab === "capture" && f instanceof TFile && f.path.startsWith(this.p.settings.capture.dailyFolder + "/")) this.debouncedRender();
		}));
		this.registerEvent(this.p.app.metadataCache.on("resolved", () => this.tab === "dock" && this.debouncedRender()));
		this.render();
	}

	async onClose() {
		this.unsubFocus?.();
	}

	private renderTimer: number | null = null;
	debouncedRender() {
		if (this.renderTimer) window.clearTimeout(this.renderTimer);
		this.renderTimer = window.setTimeout(() => this.render(), 300);
	}

	setTab(t: PanelTab) {
		this.tab = t;
		this.render();
	}

	render() {
		this.tabBar.empty();
		for (const t of TABS) {
			if (t.feature && !this.p.settings.features[t.feature]) continue;
			const b = this.tabBar.createDiv({ cls: `fk-tab ${this.tab === t.id ? "is-active" : ""}` });
			setIcon(b.createSpan("fk-tab-icon"), t.icon);
			b.createSpan({ cls: "fk-tab-label", text: t.label });
			b.onclick = () => this.setTab(t.id);
		}
		this.body.empty();
		const fn = { dock: this.renderDock, capture: this.renderCapture, focus: this.renderFocus, checkin: this.renderCheckin, scratch: this.renderScratch }[this.tab];
		void fn.call(this);
	}

	/* ---------------- dock ---------------- */
	private renderDock() {
		const b = this.body;
		const hello = b.createDiv("fk-hello");
		const h = new Date().getHours();
		hello.createDiv({ cls: "fk-hello-title", text: h < 6 ? "夜深了" : h < 11 ? "早上好" : h < 14 ? "中午好" : h < 18 ? "下午好" : "晚上好" });
		hello.createDiv({ cls: "fk-muted", text: `${moment().format("M月D日")} 星期${cnDow(new Date())}` });

		const section = (title: string) => {
			const s = b.createDiv("fk-section");
			s.createDiv({ cls: "fk-section-title", text: title });
			return s;
		};
		const grid = (parent: HTMLElement, ids: string[]) => {
			const g = parent.createDiv("fk-action-grid");
			for (const id of ids) {
				const a = actionById(id);
				if (!a) continue;
				const btn = g.createDiv({ cls: "fk-action", attr: { "aria-label": a.label } });
				setIcon(btn.createDiv("fk-action-icon"), a.icon);
				btn.createDiv({ cls: "fk-action-label", text: a.label });
				btn.onclick = () => void a.run(this.p);
			}
		};
		grid(section("常用"), this.p.settings.dock.common);

		const areas = filesOfKind(this.p, ["Area"]).sort((a, b) => a.basename.localeCompare(b.basename, "zh-Hans-CN"));
		if (areas.length) {
			const sec = section("领域");
			const row = sec.createDiv("fk-area-chips");
			for (const a of areas) {
				const chip = row.createDiv({ cls: "fk-area-chip" });
				setIcon(chip.createSpan("fk-area-chip-icon"), "compass");
				chip.createSpan({ text: a.basename });
				chip.onclick = (e) => void this.p.app.workspace.getLeaf(e.metaKey || e.ctrlKey ? "tab" : false).openFile(a);
			}
		}

		const srcs = sourcePages(this.p);
		if (srcs.length) {
			const count = new Map<string, number>();
			const latest = new Map<string, number>();
			for (const f of filesOfKind(this.p, ["Info"]))
				for (const n of sourceNames(this.p, f)) {
					count.set(n, (count.get(n) ?? 0) + 1);
					latest.set(n, Math.max(latest.get(n) ?? 0, f.stat.ctime));
				}
			// most recently fed sources first: who you are reading now
			srcs.sort((a, b) => (latest.get(b.basename) ?? 0) - (latest.get(a.basename) ?? 0) || (count.get(b.basename) ?? 0) - (count.get(a.basename) ?? 0));
			const sec = section("来源");
			const row = sec.createDiv("fk-area-chips");
			const SHOW = 6;
			for (const f of srcs.slice(0, SHOW)) {
				const chip = row.createDiv({ cls: "fk-area-chip is-source" });
				setIcon(chip.createSpan("fk-area-chip-icon"), "user-round");
				chip.createSpan({ text: f.basename });
				const c = count.get(f.basename);
				if (c) chip.createSpan({ cls: "fk-chip-count", text: String(c) });
				chip.onclick = (e) => void this.p.app.workspace.getLeaf(e.metaKey || e.ctrlKey ? "tab" : false).openFile(f);
			}
			if (srcs.length > SHOW) {
				const more = row.createDiv({ cls: "fk-area-chip is-more" });
				setIcon(more.createSpan("fk-area-chip-icon"), "search");
				more.createSpan({ text: `全部 ${srcs.length} 个` });
				more.onclick = () =>
					new FilePickerModal(this.p, srcs, "搜索来源…", (f) => void this.p.app.workspace.getLeaf(false).openFile(f), (f) => {
						const c = count.get(f.basename);
						return c ? `${f.basename}  ·  ${c} 条` : f.basename;
					}).open();
			}
		}

		const ag = agenda(this.p, 7).slice(0, 8);
		const s2 = section("近期安排");
		if (!ag.length) s2.createDiv({ cls: "fk-empty", text: "未来 7 天没有排期。给待办加上 📅 日期，它就会出现在这里。" });
		for (const it of ag) {
			const row = s2.createDiv(`fk-agenda-row ${it.overdue ? "is-overdue" : ""}`);
			row.createDiv({ cls: "fk-agenda-date", text: it.overdue ? "逾期" : relativeDay(it.date) });
			const main = row.createDiv("fk-agenda-main");
			main.createDiv({ cls: "fk-agenda-name", text: it.label ?? it.file.basename });
			main.createDiv({ cls: "fk-muted fk-small", text: it.field === "待办" ? `${shortWhen(it.date)}，来自 ${it.file.basename}` : `${it.kind}${it.field} ${shortWhen(it.date)}` });
			row.onclick = () => void this.p.app.workspace.getLeaf(false).openFile(it.file, it.line != null ? { eState: { line: it.line } } : undefined);
		}

		for (const g of ["create", "page", "general"] as const) {
			const ids = ACTIONS.filter((a) => a.group === g && !this.p.settings.dock.common.includes(a.id)).map((a) => a.id);
			if (!ids.length) continue;
			const open = this.openGroups.has(g);
			const s = b.createDiv("fk-section");
			const head = s.createDiv({ cls: "fk-section-title fk-collapse" });
			setIcon(head.createSpan("fk-collapse-icon"), open ? "chevron-down" : "chevron-right");
			head.createSpan({ text: `${GROUP_LABEL[g]} · ${ids.length}` });
			head.onclick = () => {
				open ? this.openGroups.delete(g) : this.openGroups.add(g);
				this.render();
			};
			if (open) grid(s, ids);
		}
	}

	/* ---------------- capture ---------------- */
	private async renderCapture() {
		const b = this.body;
		const box = b.createDiv("fk-capture-box");
		const ta = box.createEl("textarea", { cls: "fk-capture-input", attr: { placeholder: "此刻在想什么？Enter 记录，Shift+Enter 换行", rows: "3" } });
		ta.value = this.captureDraft;
		ta.oninput = () => (this.captureDraft = ta.value);
		const submit = async () => {
			if (!ta.value.trim()) return;
			await appendCapture(this.p, ta.value, this.captureAsTask, this.captureDue);
			this.captureDue = "";
			this.captureDraft = "";
			this.captureDate = ymd();
			this.render();
		};
		ta.onkeydown = (e) => {
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				void submit();
			}
		};
		const bar = box.createDiv("fk-capture-bar");
		const todo = bar.createDiv({ cls: `fk-toggle ${this.captureAsTask ? "is-on" : ""}` });
		setIcon(todo.createSpan(), "square-check");
		todo.createSpan({ text: "待办" });
		todo.onclick = () => {
			this.captureAsTask = !this.captureAsTask;
			if (!this.captureAsTask) this.captureDue = "";
			this.render();
		};
		const dueBtn = bar.createDiv({ cls: `fk-toggle ${this.captureDue ? "is-on" : ""}` });
		setIcon(dueBtn.createSpan(), "calendar-plus");
		dueBtn.createSpan({ text: this.captureDue ? moment(this.captureDue).format("M月D日") : "日期" });
		dueBtn.onclick = () =>
			new DueModal(this.p, (date, time) => {
				this.captureDue = date ? `${date}${time ? ` ${time}` : ""}` : "";
				if (date) this.captureAsTask = true;
				this.render();
			}).open();
		bar.createDiv("fk-spacer");
		const send = bar.createEl("button", { cls: "mod-cta fk-send", text: "记录" });
		send.onclick = () => void submit();
		window.setTimeout(() => ta.focus(), 30);

		// date strip
		const notes = dailyNotesByDate(this.p);
		const strip = b.createDiv("fk-date-strip");
		const prev = strip.createDiv("fk-date-nav");
		setIcon(prev, "chevron-left");
		prev.onclick = () => {
			this.captureDate = moment(this.captureDate).subtract(7, "d").format("YYYY-MM-DD");
			this.render();
		};
		const anchor = moment(this.captureDate);
		const startDay = anchor.clone().subtract(3, "d");
		for (let i = 0; i < 7; i++) {
			const d = startDay.clone().add(i, "d");
			const key = d.format("YYYY-MM-DD");
			const c = strip.createDiv({ cls: `fk-date ${key === this.captureDate ? "is-active" : ""} ${key === ymd() ? "is-today" : ""}` });
			c.createDiv({ cls: "fk-date-dow", text: cnDow(d) });
			c.createDiv({ cls: "fk-date-num", text: d.format("D") });
			if (notes.has(key)) c.createDiv("fk-date-dot");
			c.onclick = () => {
				this.captureDate = key;
				this.render();
			};
		}
		const next = strip.createDiv("fk-date-nav");
		setIcon(next, "chevron-right");
		next.onclick = () => {
			this.captureDate = moment(this.captureDate).add(7, "d").format("YYYY-MM-DD");
			this.render();
		};

		const file = notes.get(this.captureDate);
		const head = b.createDiv("fk-row-between");
		head.createDiv({ cls: "fk-section-title", text: `${moment(this.captureDate).format("M月D日")} · 速记` });
		const open = head.createEl("a", { cls: "fk-link fk-small", text: file ? "打开日笔记" : "创建日笔记" });
		open.onclick = async () => {
			const f = file ?? (await ensurePeriodic(this.p, "day", moment(this.captureDate)));
			await this.p.app.workspace.getLeaf(false).openFile(f);
		};
		const list = b.createDiv("fk-capture-list");
		if (!file) return void list.createDiv({ cls: "fk-empty", text: "这一天还没有记录" });
		const items = await readCaptures(this.p, file);
		if (!items.length) return void list.createDiv({ cls: "fk-empty", text: "这一天还没有速记" });
		for (const it of items.reverse()) this.captureRow(list, it);
	}

	private captureRow(list: HTMLElement, it: CaptureItem) {
		const row = list.createDiv(`fk-capture-item ${it.done ? "is-done" : ""}`);
		row.createDiv({ cls: "fk-capture-time", text: it.time });
		if (it.done != null) {
			const cb = row.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox" });
			cb.checked = it.done;
			cb.onclick = async () => {
				await toggleCaptureTask(this.p, it);
			};
		}
		const text = row.createDiv({ cls: "fk-capture-text", text: it.text });
		text.onclick = async () => {
			const leaf = this.p.app.workspace.getLeaf(false);
			await leaf.openFile(it.file, { eState: { line: it.line } });
			const v = leaf.view;
			if (v instanceof MarkdownView) v.editor.setCursor({ line: it.line, ch: 0 });
		};
		const ops = row.createDiv("fk-capture-ops");
		const up = ops.createDiv({ cls: "clickable-icon", attr: { "aria-label": "设为待办并加日期" } });
		setIcon(up, "calendar-plus");
		up.onclick = () =>
			new DueModal(this.p, async (date, time) => {
				await this.p.app.vault.process(it.file, (data) => {
					const arr = data.split("\n");
					let l = arr[it.line] ?? "";
					l = l.replace(/\s*📅\s*\d{4}-\d{2}-\d{2}(\s+\d{1,2}:\d{2})?/, "");
					if (!/^- \[.\] /.test(l)) l = l.replace(/^- /, "- [ ] ");
					if (date) l = `${l.trimEnd()} 📅 ${date}${time ? ` ${time}` : ""}`;
					arr[it.line] = l;
					return arr.join("\n");
				});
			}).open();
		const del = ops.createDiv({ cls: "clickable-icon", attr: { "aria-label": "删除" } });
		setIcon(del, "trash-2");
		del.onclick = async () => {
			await deleteCapture(this.p, it);
		};
	}

	/* ---------------- focus ---------------- */
	private focusEls: { ring?: SVGCircleElement; time?: HTMLElement; state?: HTMLElement; btns?: HTMLElement } = {};

	private renderFocus() {
		const b = this.body;
		const f = this.p.focus;
		const wrap = b.createDiv("fk-focus");
		const size = 200, r = 88, c = 2 * Math.PI * r;
		const NS = "http://www.w3.org/2000/svg";
		const s = document.createElementNS(NS, "svg");
		s.setAttribute("viewBox", `0 0 ${size} ${size}`);
		s.setAttribute("class", "fk-svg fk-focus-svg");
		const track = document.createElementNS(NS, "circle");
		Object.entries({ cx: 100, cy: 100, r, fill: "none", "stroke-width": 10, class: "fk-ring-track" }).forEach(([k, v]) => track.setAttribute(k, String(v)));
		const bar = document.createElementNS(NS, "circle");
		Object.entries({ cx: 100, cy: 100, r, fill: "none", "stroke-width": 10, class: "fk-ring-bar", "stroke-linecap": "round", transform: "rotate(-90 100 100)", "stroke-dasharray": `0 ${c}` }).forEach(([k, v]) => bar.setAttribute(k, String(v)));
		s.append(track, bar);
		const dial = wrap.createDiv("fk-focus-dial");
		dial.appendChild(s);
		const center = dial.createDiv("fk-ring-center");
		this.focusEls.time = center.createDiv("fk-focus-time");
		this.focusEls.state = center.createDiv("fk-ring-label");
		this.focusEls.ring = bar;
		this.focusEls.btns = wrap.createDiv("fk-focus-btns");
		const label = wrap.createDiv({ cls: "fk-muted fk-small fk-center", text: f.phase === "idle" ? `将以当前页面为专注对象 · ${this.p.settings.focus.minutes} 分钟` : `正在专注：${f.label}` });
		label.addClass("fk-focus-label");

		const today = f.todayMinutes();
		const stats = b.createDiv("fk-kpis");
		const kpi = (v: string, l: string) => {
			const k = stats.createDiv("fk-kpi");
			k.createDiv({ cls: "fk-kpi-value", text: v });
			k.createDiv({ cls: "fk-kpi-label", text: l });
		};
		const recs = this.p.settings.focus.records;
		kpi(`${today}`, "今日分钟");
		kpi(`${recs.filter((r) => ymd(r.start) === ymd()).length}`, "今日番茄");
		kpi(`${Math.round(recs.reduce((a, r) => a + r.minutes, 0) / 60)}`, "累计小时");

		const days = [...Array(7)].map((_, i) => moment().subtract(6 - i, "d"));
		const sec = b.createDiv("fk-section");
		sec.createDiv({ cls: "fk-section-title", text: "近 7 天" });
		vbars(sec, days.map((d) => ({ label: cnDow(d), value: recs.filter((r) => ymd(r.start) === d.format("YYYY-MM-DD")).reduce((a, r) => a + r.minutes, 0) })), 90);

		const sec2 = b.createDiv("fk-section");
		sec2.createDiv({ cls: "fk-section-title", text: "最近记录" });
		const list = sec2.createDiv("fk-list");
		for (const r of [...recs].sort((a, b) => b.start - a.start).slice(0, 8)) {
			const row = list.createDiv("fk-list-row");
			row.createDiv({ cls: "fk-list-main", text: r.label });
			row.createDiv({ cls: "fk-muted fk-small", text: `${moment(r.start).format("MM-DD HH:mm")} · ${r.minutes} 分钟` });
			if (r.path) row.onclick = () => {
				const file = this.p.app.vault.getAbstractFileByPath(r.path!);
				if (file instanceof TFile) void this.p.app.workspace.getLeaf(false).openFile(file);
			};
		}
		if (!recs.length) list.createDiv({ cls: "fk-empty", text: "还没有专注记录" });
		this.renderFocusTick(true);
	}

	private lastPhase = "";
	private renderFocusTick(force = false) {
		const f = this.p.focus;
		const els = this.focusEls;
		if (!els.ring || !els.time || !els.btns || !els.state) return;
		const left = f.leftMs;
		const total = f.phase === "idle" ? left : f.totalMs;
		const c = 2 * Math.PI * 88;
		els.ring.setAttribute("stroke-dasharray", `${c * (f.phase === "idle" ? 1 : left / total)} ${c}`);
		els.ring.classList.toggle("is-break", f.phase === "break");
		const mm = Math.floor(left / 60000), ss = Math.floor((left % 60000) / 1000);
		els.time.setText(`${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`);
		els.state.setText({ idle: "准备开始", focus: "专注中", break: "休息中", paused: "已暂停" }[f.phase]);
		if (!force) {
			if (this.lastPhase !== f.phase) {
				this.lastPhase = f.phase;
				this.render();
			}
			return;
		}
		this.lastPhase = f.phase;
		els.btns.empty();
		const btn = (icon: string, text: string, fn: () => void, cta = false) => {
			const e = els.btns!.createEl("button", { cls: cta ? "mod-cta" : "" });
			setIcon(e.createSpan(), icon);
			e.createSpan({ text });
			e.onclick = fn;
		};
		if (f.phase === "idle") btn("play", "开始专注", () => f.start(), true);
		else if (f.phase === "paused") {
			btn("play", "继续", () => f.resume(), true);
			btn("square", "结束", () => f.stop());
		} else {
			btn("pause", "暂停", () => f.pause(), true);
			btn("square", f.phase === "break" ? "跳过休息" : "结束", () => f.stop());
		}
	}

	/* ---------------- check-in ---------------- */
	private renderCheckin() {
		const b = this.body;
		const habits = this.p.settings.checkin.habits.filter((h) => !h.archived);
		const doneToday = habits.filter((h) => isChecked(this.p, h.id)).length;
		renderHealthCard(this.p, b);
		const top = b.createDiv("fk-checkin-top");
		top.createDiv({ cls: "fk-checkin-big", text: `${doneToday}/${habits.length}` });
		top.createDiv({ cls: "fk-muted", text: doneToday === habits.length && habits.length ? "今天全部完成 🎉" : "今日打卡" });

		const days = [...Array(7)].map((_, i) => moment().subtract(6 - i, "d"));
		const list = b.createDiv("fk-habits");
		for (const h of habits) {
			const card = list.createDiv(`fk-habit ${isChecked(this.p, h.id) ? "is-done" : ""}`);
			const main = card.createDiv("fk-habit-main");
			main.createDiv({ cls: "fk-habit-icon", text: h.icon });
			const info = main.createDiv("fk-habit-info");
			info.createDiv({ cls: "fk-habit-name", text: h.name });
			const st = streak(this.p, h.id);
			info.createDiv({ cls: "fk-muted fk-small", text: st ? `连续 ${st} 天` : "今天开始吧" });
			const check = main.createDiv("fk-habit-check");
			setIcon(check, isChecked(this.p, h.id) ? "check-circle-2" : "circle");
			check.onclick = async () => {
				await toggleCheck(this.p, h.id);
				this.render();
			};
			const week = card.createDiv("fk-habit-week");
			for (const d of days) {
				const key = d.format("YYYY-MM-DD");
				const dot = week.createDiv({ cls: `fk-habit-day ${isChecked(this.p, h.id, key) ? "is-on" : ""}`, attr: { "aria-label": key } });
				dot.setText(cnDow(d));
				dot.onclick = async () => {
					await toggleCheck(this.p, h.id, key);
					this.render();
				};
			}
			const more = main.createDiv({ cls: "clickable-icon fk-habit-more", attr: { "aria-label": "归档" } });
			setIcon(more, "archive");
			more.onclick = () =>
				new ConfirmModal(this.p.app, "归档习惯", `归档「${h.name}」？历史记录会保留。`, async () => {
					h.archived = true;
					await this.p.saveSettings();
					this.render();
				}).open();
		}
		if (!habits.length) list.createDiv({ cls: "fk-empty", text: "添加一个想坚持的小习惯" });

		const add = b.createDiv("fk-habit-add");
		const icon = add.createEl("input", { type: "text", cls: "fk-habit-add-icon", value: "✅" });
		const name = add.createEl("input", { type: "text", placeholder: "新习惯，例如：喝 8 杯水" });
		const btn = add.createEl("button", { text: "添加" });
		const go = async () => {
			if (!name.value.trim()) return;
			this.p.settings.checkin.habits.push(newHabit(name.value.trim(), icon.value.trim() || "✅"));
			await this.p.saveSettings();
			this.render();
		};
		btn.onclick = go;
		name.onkeydown = (e) => e.key === "Enter" && !e.isComposing && void go();
	}

	/* ---------------- scratch ---------------- */
	private renderScratch() {
		const b = this.body;
		const st = this.p.settings.scratch;
		if (!st.drafts.length) st.drafts.push({ id: uid("d"), title: "新草稿", content: "", updatedAt: Date.now() });
		let cur = st.drafts.find((d) => d.id === st.activeId) ?? st.drafts[0];
		st.activeId = cur.id;

		const tools = b.createDiv("fk-scratch-tools");
		const sel = tools.createEl("select", { cls: "dropdown" });
		for (const d of st.drafts) sel.createEl("option", { value: d.id, text: d.title || "未命名" }).selected = d.id === cur.id;
		sel.onchange = () => {
			st.activeId = sel.value;
			void this.p.saveSettings();
			this.render();
		};
		const ib = (icon: string, label: string, fn: () => void) => {
			const e = tools.createDiv({ cls: "clickable-icon", attr: { "aria-label": label } });
			setIcon(e, icon);
			e.onclick = fn;
		};
		ib("plus", "新草稿", async () => {
			const d = { id: uid("d"), title: "新草稿", content: "", updatedAt: Date.now() };
			st.drafts.unshift(d);
			st.activeId = d.id;
			await this.p.saveSettings();
			this.render();
		});
		ib("file-output", "存为笔记", async () => {
			if (!cur.content.trim()) return void new Notice("草稿是空的");
			new CreateObjectModal(this.p, "Note", cur.title).open();
			await navigator.clipboard.writeText(cur.content);
			new Notice("草稿内容已复制，可直接粘贴到新笔记");
		});
		ib("corner-down-left", "插入到上次编辑处", () => {
			const leaf = this.p.app.workspace.getMostRecentLeaf();
			const view = leaf?.view;
			if (view instanceof MarkdownView) {
				view.editor.replaceSelection(cur.content);
				new Notice("已插入");
			} else new Notice("没有可插入的编辑器");
		});
		ib("trash-2", "删除草稿", () => {
			const del = async () => {
				st.drafts = st.drafts.filter((d) => d.id !== cur.id);
				st.activeId = st.drafts[0]?.id ?? null;
				await this.p.saveSettings();
				this.render();
			};
			st.confirmDelete ? new ConfirmModal(this.p.app, "删除草稿", `删除「${cur.title}」？`, del, true).open() : void del();
		});

		const titleIn = b.createEl("input", { type: "text", cls: "fk-scratch-title", value: cur.title });
		const ta = b.createEl("textarea", { cls: "fk-scratch-editor", attr: { placeholder: "随手写，自动保存…" } });
		ta.value = cur.content;
		const count = b.createDiv("fk-muted fk-small fk-right");
		const upd = () => count.setText(`${ta.value.replace(/\s/g, "").length} 字 · ${moment(cur.updatedAt).fromNow()}`);
		upd();
		let t: number | undefined;
		const save = () => {
			window.clearTimeout(t);
			t = window.setTimeout(async () => {
				cur.content = ta.value;
				cur.title = titleIn.value.trim() || "未命名";
				cur.updatedAt = Date.now();
				await this.p.saveSettings();
				upd();
			}, 400);
		};
		ta.oninput = save;
		titleIn.oninput = save;
		titleIn.onblur = () => this.render();
	}
}
