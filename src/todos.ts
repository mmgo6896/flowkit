import { Modal, Notice, Setting, TFile } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { isExcluded } from "./utils";

/** `- [ ] text 📅 2026-12-08` or `📅 2026-12-08 14:30` */
export const DUE_RE = /📅\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/;
const TODO_RE = /^(\s*)[-*+] \[(.)\] (.*)$/;

export interface Todo {
	file: TFile;
	line: number;
	text: string; // without the date token
	raw: string;
	done: boolean;
	due: Date | null;
	hasTime: boolean;
}

export class TodoIndex {
	private byPath = new Map<string, Todo[]>();
	private listeners = new Set<() => void>();
	ready = false;

	constructor(private p: FlowKitPlugin) {}

	onChange(fn: () => void) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	async build() {
		this.byPath.clear();
		for (const f of this.p.app.vault.getMarkdownFiles()) await this.update(f, false);
		this.ready = true;
		this.listeners.forEach((f) => f());
	}

	async update(file: TFile, notify = true) {
		if (file.extension !== "md" || isExcluded(this.p.settings, file.path)) {
			this.byPath.delete(file.path);
			return;
		}
		const items = this.p.app.metadataCache.getFileCache(file)?.listItems ?? [];
		if (!items.some((li) => li.task != null)) {
			if (this.byPath.delete(file.path) && notify) this.listeners.forEach((f) => f());
			return;
		}
		const text = await this.p.app.vault.cachedRead(file);
		const lines = text.split("\n");
		const out: Todo[] = [];
		for (const li of items) {
			if (li.task == null) continue;
			const ln = li.position.start.line;
			const raw = lines[ln] ?? "";
			const m = raw.match(TODO_RE);
			if (!m) continue;
			const d = m[3].match(DUE_RE);
			let due: Date | null = null;
			if (d) {
				const mm = moment(`${d[1]} ${d[2] ?? "00:00"}`, "YYYY-MM-DD HH:mm", true);
				due = mm.isValid() ? mm.toDate() : null;
			}
			out.push({
				file, line: ln, raw,
				text: m[3].replace(DUE_RE, "").replace(/\s*✅\s*\d{4}-\d{2}-\d{2}/, "").replace(/^\d{2}:\d{2}[：:]\s?/, "").trim(),
				done: m[2] !== " ",
				due, hasTime: !!d?.[2],
			});
		}
		this.byPath.set(file.path, out);
		if (notify) this.listeners.forEach((f) => f());
	}

	remove(path: string) {
		this.byPath.delete(path);
	}

	rename(oldPath: string, file: TFile) {
		const v = this.byPath.get(oldPath);
		if (v) {
			this.byPath.delete(oldPath);
			this.byPath.set(file.path, v);
		}
	}

	all(): Todo[] {
		return [...this.byPath.values()].flat();
	}

	open(): Todo[] {
		return this.all().filter((t) => !t.done);
	}
}

export async function toggleTodo(p: FlowKitPlugin, t: Todo) {
	await p.app.vault.process(t.file, (data) => {
		const arr = data.split("\n");
		const cur = arr[t.line];
		if (cur == null || !TODO_RE.test(cur)) return data;
		arr[t.line] = cur.replace(/\[(.)\]/, (_, c) => (c === " " ? "[x]" : "[ ]"));
		return arr.join("\n");
	});
}

/** add / replace the 📅 date on the editor's current line (turns plain list lines into todos) */
export function setDueOnCurrentLine(p: FlowKitPlugin) {
	const editor = p.app.workspace.activeEditor?.editor;
	if (!editor) return void new Notice("请先把光标放在一行待办上");
	const ln = editor.getCursor().line;
	const line = editor.getLine(ln);
	new DueModal(p, (date, time) => {
		let next = line.replace(/\s*📅\s*\d{4}-\d{2}-\d{2}(\s+\d{1,2}:\d{2})?/, "");
		if (!/^\s*[-*+] \[.\] /.test(next)) {
			next = /^\s*[-*+] /.test(next) ? next.replace(/^(\s*[-*+]) /, "$1 [ ] ") : `- [ ] ${next.trim()}`;
		}
		if (date) next = `${next.trimEnd()} 📅 ${date}${time ? ` ${time}` : ""}`;
		editor.setLine(ln, next);
	}).open();
}

export class DueModal extends Modal {
	private date = "";
	private time = "";
	constructor(private p: FlowKitPlugin, private onPick: (date: string, time: string) => void) {
		super(p.app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal");
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createDiv({ cls: "fk-modal-title", text: "设置日期" });
		const row = contentEl.createDiv("fk-chip-row");
		const quick: [string, () => string][] = [
			["今天", () => moment().format("YYYY-MM-DD")],
			["明天", () => moment().add(1, "d").format("YYYY-MM-DD")],
			["后天", () => moment().add(2, "d").format("YYYY-MM-DD")],
			["本周五", () => moment().isoWeekday(5).format("YYYY-MM-DD")],
			["下周一", () => moment().add(1, "w").isoWeekday(1).format("YYYY-MM-DD")],
			["清除日期", () => ""],
		];
		for (const [label, fn] of quick) {
			const b = row.createEl("button", { cls: "fk-chip", text: label });
			b.onclick = () => {
				this.onPick(fn(), this.time);
				this.close();
			};
		}
		new Setting(contentEl).setName("指定日期").addText((t) => {
			t.inputEl.type = "date";
			t.onChange((v) => (this.date = v));
		});
		new Setting(contentEl).setName("时间（可选）").setDesc(`不填则在 ${this.p.settings.reminders.defaultTime} 提醒`).addText((t) => {
			t.inputEl.type = "time";
			t.onChange((v) => (this.time = v));
		});
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		foot.createEl("button", { text: "确定", cls: "mod-cta" }).onclick = () => {
			if (!this.date) return void new Notice("请选择日期");
			this.onPick(this.date, this.time);
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}
