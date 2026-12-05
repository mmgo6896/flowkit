import { Editor, Modal, Notice, Setting, TFile, editorInfoField } from "obsidian";
import { moment, Moment, MomentInput } from "./moment";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type FlowKitPlugin from "./main";
import { ensurePeriodic, filesOfKind } from "./core";
import { KIND_LABEL } from "./settings";
import { asArray, fileKind, fm, hasTime, hm, isExcluded, parseDate, statusOf, uid, ymd } from "./utils";

/* ======================= quick capture ======================= */

export const CAPTURE_RE = /^(\s*)- (?:\[(.)\] )?(\d{2}:\d{2})[：:]\s?(.*)$/;

export interface CaptureItem {
	time: string;
	text: string;
	done: boolean | null;
	line: number;
	file: TFile;
}

export async function appendCapture(p: FlowKitPlugin, text: string, asTask = false, due = ""): Promise<void> {
	let clean = text.trim();
	if (asTask && due) clean = clean.replace(/\n|$/, ` 📅 ${due}$&`);
	if (!clean) return;
	const file = await ensurePeriodic(p, "day");
	const heading = p.settings.capture.sectionHeading.trim();
	const lines = clean.split(/\r?\n/);
	const first = `- ${asTask ? "[ ] " : ""}${hm()}：${lines[0]}`;
	const rest = lines.slice(1).map((l) => `  ${l}`);
	const block = [first, ...rest].join("\n");
	await p.app.vault.process(file, (data) => {
		const arr = data.split("\n");
		let idx = arr.findIndex((l) => l.trim() === heading);
		if (idx < 0) {
			const sep = data.endsWith("\n") ? "" : "\n";
			return `${data}${sep}\n${heading}\n\n${block}\n`;
		}
		// find end of section (next heading of same or higher level)
		const level = (heading.match(/^#+/) ?? ["###"])[0].length;
		let end = arr.length;
		for (let i = idx + 1; i < arr.length; i++) {
			const h = arr[i].match(/^(#+)\s/);
			if (h && h[1].length <= level) {
				end = i;
				break;
			}
		}
		// insert after last non-empty line in section
		let insertAt = end;
		while (insertAt - 1 > idx && arr[insertAt - 1].trim() === "") insertAt--;
		arr.splice(insertAt, 0, block);
		if (insertAt === idx + 1) arr.splice(insertAt, 0, "");
		return arr.join("\n");
	});
}

export async function readCaptures(p: FlowKitPlugin, file: TFile): Promise<CaptureItem[]> {
	const text = await p.app.vault.cachedRead(file);
	const out: CaptureItem[] = [];
	text.split("\n").forEach((l, i) => {
		const mm = l.match(CAPTURE_RE);
		if (!mm || mm[1].length > 0) return;
		out.push({ time: mm[3], text: mm[4], done: mm[2] == null ? null : mm[2] !== " ", line: i, file });
	});
	return out;
}

export async function toggleCaptureTask(p: FlowKitPlugin, item: CaptureItem) {
	await p.app.vault.process(item.file, (data) => {
		const arr = data.split("\n");
		const l = arr[item.line];
		if (l == null) return data;
		arr[item.line] = l.replace(/^- \[(.)\] /, (_, c) => `- [${c === " " ? "x" : " "}] `);
		return arr.join("\n");
	});
}

export async function deleteCapture(p: FlowKitPlugin, item: CaptureItem) {
	await p.app.vault.process(item.file, (data) => {
		const arr = data.split("\n");
		let n = 1;
		while (arr[item.line + n] != null && /^\s{2,}\S/.test(arr[item.line + n])) n++;
		arr.splice(item.line, n);
		return arr.join("\n");
	});
}

export function dailyNotesByDate(p: FlowKitPlugin): Map<string, TFile> {
	const map = new Map<string, TFile>();
	const folder = p.settings.capture.dailyFolder;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (!f.path.startsWith(folder + "/")) continue;
		const d = moment(f.basename, p.settings.capture.dailyPattern, true);
		if (d.isValid()) map.set(d.format("YYYY-MM-DD"), f);
	}
	return map;
}

/** Enter on a timestamped list line → new timestamped line */
export function timestampExtension(p: FlowKitPlugin) {
	return Prec.highest(
		keymap.of([
			{
				key: "Enter",
				run: (view: EditorView) => {
					if (!p.settings.features.editorTimestamps || !p.settings.capture.autoTimestampOnEnter) return false;
					const info = view.state.field(editorInfoField, false);
					const path = info?.file?.path ?? "";
					if (!path.startsWith(p.settings.capture.dailyFolder + "/")) return false;
					const sel = view.state.selection.main;
					if (!sel.empty) return false;
					const line = view.state.doc.lineAt(sel.head);
					if (sel.head !== line.to) return false;
					const mm = line.text.match(/^(\s*)- (\[.\] )?\d{2}:\d{2}[：:]\s?(.*)$/);
					if (!mm) return false;
					if (!mm[3].trim()) {
						// empty entry → end list
						view.dispatch({ changes: { from: line.from, to: line.to, insert: "" } });
						return true;
					}
					const insert = `\n${mm[1]}- ${mm[2] ? "[ ] " : ""}${hm()}：`;
					view.dispatch({ changes: { from: sel.head, insert }, selection: { anchor: sel.head + insert.length } });
					return true;
				},
			},
		]),
	);
}

/* ======================= reminders / schedule ======================= */

export interface ReminderItem {
	key: string;
	file: TFile;
	field: "计划开始" | "计划结束" | "待办";
	at: Date;
	trigger: Date;
	kind: string;
	label?: string;
}

export function collectReminders(p: FlowKitPlugin): ReminderItem[] {
	const out: ReminderItem[] = [];
	const [hh, mi] = p.settings.reminders.defaultTime.split(":").map(Number);
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(p.settings, f.path)) continue;
		const front = fm(p.app, f);
		if (!("计划开始" in front) && !("计划结束" in front)) continue;
		if (statusOf(p.app, p.settings, f) === "Done") continue;
		const kind = fileKind(p.app, p.settings, f);
		for (const field of ["计划开始", "计划结束"] as const) {
			const raw = front[field];
			const at = parseDate(raw);
			if (!at) continue;
			if (!hasTime(raw)) at.setHours(hh || 9, mi || 0, 0, 0);
			const trigger = new Date(at.getTime() - p.settings.reminders.advanceMinutes * 60000);
			out.push({ key: `${f.path}|${field}|${String(raw)}`, file: f, field, at, trigger, kind: kind ? KIND_LABEL[kind] : "页面" });
		}
	}
	for (const t of p.todos?.open() ?? []) {
		if (!t.due) continue;
		const at = new Date(t.due);
		if (!t.hasTime) at.setHours(hh || 9, mi || 0, 0, 0);
		const trigger = new Date(at.getTime() - p.settings.reminders.advanceMinutes * 60000);
		out.push({ key: `${t.file.path}|待办|${t.text}|${moment(t.due).format("YYYY-MM-DD HH:mm")}`, file: t.file, field: "待办", at, trigger, kind: "待办", label: t.text });
	}
	return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export class ReminderService {
	private timer: number | null = null;
	constructor(private p: FlowKitPlugin) {}

	start() {
		this.stop();
		// first pass: silently mark anything older than 12h as notified
		const now = Date.now();
		let dirty = false;
		for (const r of collectReminders(this.p)) {
			if (r.trigger.getTime() < now - 12 * 3600_000 && !this.p.settings.reminders.notified[r.key]) {
				this.p.settings.reminders.notified[r.key] = now;
				dirty = true;
			}
		}
		if (dirty) void this.p.saveSettings();
		this.timer = window.setInterval(() => this.tick(), 30_000);
		this.p.registerInterval(this.timer);
		window.setTimeout(() => this.tick(), 4000);
	}

	stop() {
		if (this.timer != null) window.clearInterval(this.timer);
		this.timer = null;
	}

	tick() {
		if (!this.p.settings.features.reminders) return;
		const now = Date.now();
		let dirty = false;
		for (const r of collectReminders(this.p)) {
			if (r.trigger.getTime() > now || this.p.settings.reminders.notified[r.key]) continue;
			this.p.settings.reminders.notified[r.key] = now;
			dirty = true;
			this.fire(r);
		}
		// prune
		const keys = Object.keys(this.p.settings.reminders.notified);
		if (keys.length > 500) {
			keys.sort((a, b) => this.p.settings.reminders.notified[a] - this.p.settings.reminders.notified[b]);
			for (const k of keys.slice(0, keys.length - 400)) delete this.p.settings.reminders.notified[k];
		}
		if (dirty) void this.p.saveSettings();
	}

	private fire(r: ReminderItem) {
		const label = r.field === "计划开始" ? "该开始了" : "到截止时间了";
		const msg = r.field === "待办"
			? `⏰ 待办：${r.label}（${moment(r.at).format("MM-DD HH:mm")}）`
			: `⏰ ${r.kind}「${r.file.basename}」${label}（${moment(r.at).format("MM-DD HH:mm")}）`;
		const n = new Notice(msg, 0);
		n.noticeEl.addClass("fk-notice");
		n.noticeEl.onclick = () => void this.p.app.workspace.getLeaf("tab").openFile(r.file);
		if (this.p.settings.reminders.systemNotification && typeof Notification !== "undefined") {
			try {
				if (Notification.permission === "granted") new Notification("FlowKit 提醒", { body: msg });
				else if (Notification.permission !== "denied") void Notification.requestPermission();
			} catch {
				/* mobile */
			}
		}
	}
}

export class ScheduleModal extends Modal {
	private start = "";
	private end = "";
	constructor(private p: FlowKitPlugin, private file: TFile) {
		super(p.app);
		const front = fm(p.app, file);
		this.start = toInput(front["计划开始"]);
		this.end = toInput(front["计划结束"]);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal");
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createDiv({ cls: "fk-modal-title", text: `排期 · ${this.file.basename}` });
		const quick = contentEl.createDiv("fk-chip-row");
		const today = moment().format("YYYY-MM-DD");
		const add = (label: string, fn: () => void) => {
			const b = quick.createEl("button", { cls: "fk-chip", text: label });
			b.onclick = () => {
				fn();
				this.onClose();
				this.onOpen();
			};
		};
		add("今天开始", () => (this.start = `${today}T${this.p.settings.reminders.defaultTime}`));
		add("今天截止", () => (this.end = `${today}T18:00`));
		add("明天截止", () => (this.end = `${moment().add(1, "d").format("YYYY-MM-DD")}T18:00`));
		add("本周五", () => (this.end = `${moment().isoWeekday(5).format("YYYY-MM-DD")}T18:00`));
		add("下周一", () => (this.start = `${moment().add(1, "w").isoWeekday(1).format("YYYY-MM-DD")}T09:00`));

		new Setting(contentEl).setName("计划开始").addText((t) => {
			t.inputEl.type = "datetime-local";
			t.setValue(this.start).onChange((v) => (this.start = v));
		}).addExtraButton((b) => b.setIcon("x").setTooltip("清除").onClick(() => { this.start = ""; this.onClose(); this.onOpen(); }));
		new Setting(contentEl).setName("计划结束").addText((t) => {
			t.inputEl.type = "datetime-local";
			t.setValue(this.end).onChange((v) => (this.end = v));
		}).addExtraButton((b) => b.setIcon("x").setTooltip("清除").onClick(() => { this.end = ""; this.onClose(); this.onOpen(); }));
		contentEl.createDiv({ cls: "fk-muted fk-small", text: `到点会提醒${this.p.settings.reminders.advanceMinutes ? `（提前 ${this.p.settings.reminders.advanceMinutes} 分钟）` : ""}；只填日期时默认 ${this.p.settings.reminders.defaultTime}。` });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "保存", cls: "mod-cta" });
		ok.onclick = async () => {
			await this.p.app.fileManager.processFrontMatter(this.file, (f) => {
				f["计划开始"] = fromInput(this.start);
				f["计划结束"] = fromInput(this.end);
			});
			new Notice("已更新排期");
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

function toInput(v: unknown): string {
	const d = parseDate(v);
	if (!d) return "";
	return moment(d).format(hasTime(v) ? "YYYY-MM-DDTHH:mm" : "YYYY-MM-DD[T]HH:mm");
}
function fromInput(v: string): string | null {
	if (!v) return null;
	return v.replace("T", " ");
}

/* ======================= focus ======================= */

export type FocusPhase = "idle" | "focus" | "break" | "paused";

export class FocusService {
	phase: FocusPhase = "idle";
	private pausedFrom: FocusPhase = "focus";
	endsAt = 0;
	remainingMs = 0;
	startedAt = 0;
	label = "";
	path: string | undefined;
	private timer: number | null = null;
	private listeners = new Set<() => void>();

	constructor(private p: FlowKitPlugin) {}

	onChange(fn: () => void) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}
	private emit() {
		this.listeners.forEach((f) => f());
	}

	get totalMs() {
		return (this.phase === "break" || (this.phase === "paused" && this.pausedFrom === "break") ? this.p.settings.focus.breakMinutes : this.p.settings.focus.minutes) * 60000;
	}

	get leftMs() {
		if (this.phase === "focus" || this.phase === "break") return Math.max(0, this.endsAt - Date.now());
		if (this.phase === "paused") return this.remainingMs;
		return this.p.settings.focus.minutes * 60000;
	}

	start(label?: string) {
		const file = this.p.app.workspace.getActiveFile();
		this.label = label ?? (file ? file.basename : "专注");
		this.path = file?.path;
		this.phase = "focus";
		this.startedAt = Date.now();
		this.endsAt = Date.now() + this.p.settings.focus.minutes * 60000;
		this.loop();
		this.emit();
	}

	pause() {
		if (this.phase !== "focus" && this.phase !== "break") return;
		this.pausedFrom = this.phase;
		this.remainingMs = this.endsAt - Date.now();
		this.phase = "paused";
		this.emit();
	}

	resume() {
		if (this.phase !== "paused") return;
		this.phase = this.pausedFrom;
		this.endsAt = Date.now() + this.remainingMs;
		this.loop();
		this.emit();
	}

	stop(save = true) {
		if (save && (this.phase === "focus" || (this.phase === "paused" && this.pausedFrom === "focus"))) {
			const spent = this.p.settings.focus.minutes * 60000 - this.leftMs;
			if (spent >= 60000) void this.record(spent);
		}
		this.phase = "idle";
		if (this.timer) window.clearInterval(this.timer);
		this.timer = null;
		this.emit();
	}

	private loop() {
		if (this.timer) window.clearInterval(this.timer);
		this.timer = window.setInterval(() => {
			if (this.phase !== "focus" && this.phase !== "break") return;
			if (Date.now() >= this.endsAt) this.complete();
			else this.emit();
		}, 1000);
		this.p.registerInterval(this.timer);
	}

	private complete() {
		if (this.phase === "focus") {
			void this.record(this.p.settings.focus.minutes * 60000);
			new Notice(`🍅 专注完成：${this.label}。休息 ${this.p.settings.focus.breakMinutes} 分钟吧`, 8000);
			this.phase = "break";
			this.endsAt = Date.now() + this.p.settings.focus.breakMinutes * 60000;
		} else {
			new Notice("☕ 休息结束，准备下一轮", 6000);
			this.phase = "idle";
			if (this.timer) window.clearInterval(this.timer);
		}
		this.emit();
	}

	private async record(ms: number) {
		const minutes = Math.round(ms / 60000);
		this.p.settings.focus.records.push({ start: this.startedAt, end: Date.now(), minutes, label: this.label, path: this.path });
		if (this.p.settings.focus.records.length > 3000) this.p.settings.focus.records.splice(0, 500);
		await this.p.saveSettings();
	}

	todayMinutes(): number {
		const t = ymd();
		return this.p.settings.focus.records.filter((r) => ymd(r.start) === t).reduce((a, r) => a + r.minutes, 0);
	}
}

/* ======================= check-in ======================= */

export function isChecked(p: FlowKitPlugin, habitId: string, date = ymd()): boolean {
	return (p.settings.checkin.log[date] ?? []).includes(habitId);
}

export async function toggleCheck(p: FlowKitPlugin, habitId: string, date = ymd()) {
	const log = p.settings.checkin.log;
	const arr = new Set(log[date] ?? []);
	const was = arr.has(habitId);
	was ? arr.delete(habitId) : arr.add(habitId);
	if (arr.size) log[date] = [...arr];
	else delete log[date];
	await p.saveSettings();
	if (!was && p.settings.checkin.writeToDaily && date === ymd()) {
		const h = p.settings.checkin.habits.find((x) => x.id === habitId);
		if (h) await appendCapture(p, `${h.icon} 打卡：${h.name}`);
	}
}

export function streak(p: FlowKitPlugin, habitId: string): number {
	let n = 0;
	const d = moment();
	if (!isChecked(p, habitId, d.format("YYYY-MM-DD"))) d.subtract(1, "d");
	while (isChecked(p, habitId, d.format("YYYY-MM-DD"))) {
		n++;
		d.subtract(1, "d");
	}
	return n;
}

export function newHabit(name: string, icon = "✅") {
	return { id: uid("h"), name, icon, createdAt: ymd() };
}

/* ======================= scratch ======================= */

export async function selectionToScratch(p: FlowKitPlugin, editor: Editor, move: boolean) {
	const text = editor.getSelection();
	if (!text.trim()) return void new Notice("请先选中内容");
	const file = p.app.workspace.getActiveFile();
	const draft = { id: uid("d"), title: (text.split("\n")[0] || "草稿").slice(0, 30), content: text + (file ? `\n\n— 来自 [[${file.basename}]]` : ""), updatedAt: Date.now() };
	p.settings.scratch.drafts.unshift(draft);
	p.settings.scratch.activeId = draft.id;
	await p.saveSettings();
	if (move) editor.replaceSelection("");
	new Notice(move ? "已移动到草稿" : "已复制到草稿");
	p.refreshPanels();
}

/* ======================= agenda helpers ======================= */

export interface AgendaItem {
	file: TFile;
	kind: string;
	date: Date;
	field: string;
	overdue: boolean;
	label?: string;
	line?: number;
}

export function agenda(p: FlowKitPlugin, days = 14): AgendaItem[] {
	const out: AgendaItem[] = [];
	const limit = Date.now() + days * 86400000;
	const today0 = new Date();
	today0.setHours(0, 0, 0, 0);
	for (const f of filesOfKind(p, ["Project", ...(p.settings.routing.groups.some((g) => g.kind === "Task" && g.enabled) ? ["Task" as const] : [])], true)) {
		const front = fm(p.app, f);
		for (const field of ["计划结束", "计划开始"]) {
			const d = parseDate(front[field]);
			if (!d) continue;
			if (d.getTime() > limit) continue;
			if (field === "计划开始" && d.getTime() < today0.getTime()) continue;
			out.push({ file: f, kind: KIND_LABEL[fileKind(p.app, p.settings, f)!], date: d, field, overdue: field === "计划结束" && d.getTime() < today0.getTime() });
			break;
		}
	}
	for (const t of p.todos?.open() ?? []) {
		if (!t.due || t.due.getTime() > limit) continue;
		out.push({ file: t.file, kind: "待办", date: t.due, field: "待办", overdue: t.due.getTime() < today0.getTime(), label: t.text, line: t.line });
	}
	return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

export function openCheckboxes(p: FlowKitPlugin): { total: number; done: number } {
	let total = 0, done = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(p.settings, f.path)) continue;
		for (const li of p.app.metadataCache.getFileCache(f)?.listItems ?? []) {
			if (li.task == null) continue;
			total++;
			if (li.task !== " ") done++;
		}
	}
	return { total, done };
}

export function arr(v: unknown) {
	return asArray(v);
}
