import { kindValue } from "./settings";
import { Modal, Notice, TFile, TFolder, normalizePath, setIcon } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { PERIOD_LABEL, Period, ensurePeriodic, periodicTemplatePath } from "./core";
import { dailyNotesByDate } from "./services";
import { asArray, ensureFolder, fileKind, fm, parseDate, uniquePath, wikiLink } from "./utils";

/* ======================= health data ======================= */

export function num(v: unknown): number | null {
	if (v == null || v === "") return null;
	const n = parseFloat(String(Array.isArray(v) ? v[0] : v).replace(/[,，\s]/g, ""));
	return Number.isFinite(n) ? n : null;
}

/** date (YYYY-MM-DD) → metric → value, read from daily notes */
export function healthData(p: FlowKitPlugin): Map<string, Record<string, number>> {
	const out = new Map<string, Record<string, number>>();
	for (const [date, file] of dailyNotesByDate(p)) {
		const front = fm(p.app, file);
		const row: Record<string, number> = {};
		for (const m of p.settings.health) {
			const v = num(front[m.key]);
			if (v != null) row[m.key] = v;
		}
		if (Object.keys(row).length) out.set(date, row);
	}
	return out;
}

export async function writeHealth(p: FlowKitPlugin, key: string, value: number | null, date = moment()) {
	const file = await ensurePeriodic(p, "day", date);
	await p.app.fileManager.processFrontMatter(file, (f) => {
		f[key] = value;
	});
}

/** sidebar card: type today's numbers without opening the daily note */
export function renderHealthCard(p: FlowKitPlugin, parent: HTMLElement) {
	const card = parent.createDiv("fk-health-card");
	const head = card.createDiv("fk-row-between");
	head.createDiv({ cls: "fk-section-title", text: "今日身体" });
	head.createDiv({ cls: "fk-muted fk-small", text: "写进今天的日笔记" });
	const today = dailyNotesByDate(p).get(moment().format("YYYY-MM-DD"));
	const front = today ? fm(p.app, today) : {};
	const grid = card.createDiv("fk-health-grid");
	for (const m of p.settings.health) {
		const cell = grid.createDiv("fk-health-cell");
		const label = cell.createDiv("fk-health-label");
		label.createSpan({ text: m.icon });
		label.createSpan({ text: m.key });
		const wrap = cell.createDiv("fk-health-input");
		const input = wrap.createEl("input", { type: "number" });
		input.step = String(m.step ?? 1);
		input.min = "0";
		if (m.max) input.max = String(m.max);
		const cur = num(front[m.key]);
		if (cur != null) input.value = String(cur);
		input.placeholder = m.goal ? `目标 ${m.goal}` : "—";
		wrap.createSpan({ cls: "fk-health-unit", text: m.unit });
		const bar = cell.createDiv("fk-health-bar");
		const fill = bar.createDiv("fk-health-fill");
		const paint = () => {
			const v = num(input.value);
			fill.style.width = m.goal && v != null ? `${Math.min(100, (v / m.goal) * 100)}%` : "0";
			cell.toggleClass("is-met", !!(m.goal && v != null && v >= m.goal));
		};
		paint();
		let t: number | undefined;
		input.oninput = () => {
			paint();
			window.clearTimeout(t);
			t = window.setTimeout(() => void writeHealth(p, m.key, num(input.value)), 600);
		};
	}
	return card;
}

/* ======================= template upgrade ======================= */

/** add the health keys to the day template, drop the old 笔记类型 from periodic templates */
export async function ensureTemplateHealthFields(p: FlowKitPlugin) {
	for (const per of Object.keys(PERIOD_LABEL) as Period[]) {
		const f = p.app.vault.getAbstractFileByPath(periodicTemplatePath(p, per));
		if (!(f instanceof TFile)) continue;
		const front = fm(p.app, f);
		const missing = per === "day" ? p.settings.health.filter((m) => !(m.key in front)) : [];
		if (!missing.length && !("笔记类型" in front)) continue;
		await p.app.fileManager.processFrontMatter(f, (x) => {
			delete x["笔记类型"];
			for (const m of missing) x[m.key] = null;
		});
	}
}

/* ======================= tasks → checkboxes ======================= */

interface TaskPlan {
	file: TFile;
	line: string;
	target: TFile | null; // project page, or null = today's daily note
	keepAsNote: boolean;
}

const TEMPLATE_NOISE = /^(#+\s.*|[-*+]\s*(\[.\]\s*)?|[-*+]\s*[^：:\n]{0,12}[：:]\s*|>.*)$/;

async function planTasks(p: FlowKitPlugin): Promise<TaskPlan[]> {
	const out: TaskPlan[] = [];
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (fileKind(p.app, p.settings, f) !== "Task") continue;
		const front = fm(p.app, f);
		const done = asArray(front[p.settings.statusProperty])[0] === "Done";
		const dueRaw = front["计划结束"] ?? front["计划开始"];
		const due = parseDate(dueRaw);
		const hasTime = /\d{1,2}:\d{2}/.test(String(dueRaw ?? ""));
		const title = f.basename.replace(/^\d{8,12}\s*-\s*/, "");
		let target: TFile | null = null;
		for (const raw of asArray(front["关联项目"])) {
			const d = p.app.metadataCache.getFirstLinkpathDest(raw.replace(/^\[\[|\]\]$/g, "").split("|")[0], f.path);
			if (d) {
				target = d;
				break;
			}
		}
		const body = (await p.app.vault.cachedRead(f)).replace(/^---[\s\S]*?\n---\s*\n?/, "");
		const meaningful = body.split("\n").map((l) => l.trim()).filter((l) => l && !TEMPLATE_NOISE.test(l)).join("");
		const keepAsNote = meaningful.length > 20;
		const due$ = due ? ` 📅 ${moment(due).format(hasTime ? "YYYY-MM-DD HH:mm" : "YYYY-MM-DD")}` : "";
		const line = `- [${done ? "x" : " "}] ${title}${keepAsNote ? ` （详见 ${wikiLink(f)}）` : ""}${due$}`;
		out.push({ file: f, line, target, keepAsNote });
	}
	return out;
}

async function appendUnder(p: FlowKitPlugin, file: TFile, heading: string, lines: string[]) {
	await p.app.vault.process(file, (data) => {
		const arr = data.split("\n");
		const idx = arr.findIndex((l) => l.trim() === heading);
		if (idx < 0) return `${data.replace(/\s*$/, "")}\n\n${heading}\n\n${lines.join("\n")}\n`;
		let end = arr.length;
		for (let i = idx + 1; i < arr.length; i++) if (/^#{1,3}\s/.test(arr[i])) { end = i; break; }
		let at = end;
		while (at - 1 > idx && arr[at - 1].trim() === "") at--;
		arr.splice(at, 0, ...lines);
		return arr.join("\n");
	});
}

export class ConvertTasksModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	async onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		contentEl.createDiv({ cls: "fk-modal-title", text: "把任务文件转成待办勾选框" });
		const plan = await planTasks(this.p);
		if (!plan.length) {
			contentEl.createEl("p", { cls: "fk-muted", text: "库里没有任务文件，不需要转换。" });
			const off = contentEl.createEl("button", { text: "关闭任务路由并清理任务文件夹", cls: "mod-cta" });
			off.onclick = async () => {
				await finishTasks(this.p);
				new Notice("已关闭任务");
				this.close();
			};
			return;
		}
		const toProject = plan.filter((x) => x.target).length;
		const ul = contentEl.createEl("ul", { cls: "fk-small" });
		ul.createEl("li", { text: `共 ${plan.length} 个任务：${toProject} 个写进所属项目页的「### 待办」，${plan.length - toProject} 个写进今天日笔记的「### 待办」` });
		ul.createEl("li", { text: "计划结束（没有就用计划开始）变成 📅 日期，到期照常提醒；已完成的写成 [x]" });
		ul.createEl("li", { text: `${plan.filter((x) => x.keepAsNote).length} 个任务里有你写的内容，会保留为笔记移到「${this.p.settings.dirs.note}/」，勾选框里附上链接；其余任务文件移到回收站` });
		ul.createEl("li", { text: "最后关闭任务路由，删除清空后的「任务」文件夹" });
		const list = contentEl.createDiv("fk-cleanup-list");
		for (const x of plan) list.createDiv({ cls: "fk-cleanup-row", text: `${x.line}   →  ${x.target ? x.target.basename : "今日日笔记"}` });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "开始转换", cls: "mod-cta" });
		ok.onclick = async () => {
			ok.disabled = true;
			ok.setText("转换中…");
			await convertTasks(this.p, plan);
			new Notice(`已转换 ${plan.length} 个任务`);
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

async function convertTasks(p: FlowKitPlugin, plan: TaskPlan[]) {
	const s = p.settings;
	// stop the router from moving things while we work
	for (const g of s.routing.groups) if (g.kind === "Task") g.enabled = false;
	await p.saveSettings();
	const daily = await ensurePeriodic(p, "day");
	const groups = new Map<TFile, string[]>();
	for (const x of plan) {
		const t = x.target ?? daily;
		groups.set(t, [...(groups.get(t) ?? []), x.line]);
	}
	for (const [file, lines] of groups) await appendUnder(p, file, "### 待办", lines);
	for (const x of plan) {
		try {
			if (x.keepAsNote) {
				await p.app.fileManager.processFrontMatter(x.file, (f) => {
					f[s.typeProperty] = [kindValue(s, "Note")];
					delete f[s.statusProperty];
				});
				await ensureFolder(p.app, s.dirs.note);
				await p.app.fileManager.renameFile(x.file, await uniquePath(p.app, s.dirs.note, x.file.basename));
			} else await p.app.fileManager.trashFile(x.file);
		} catch (e) {
			console.error("FlowKit convert task", x.file.path, e);
		}
	}
	await finishTasks(p);
}

async function finishTasks(p: FlowKitPlugin) {
	const s = p.settings;
	for (const g of s.routing.groups) if (g.kind === "Task") g.enabled = false;
	await p.saveSettings();
	const root = p.app.vault.getAbstractFileByPath(normalizePath(s.dirs.task));
	if (!(root instanceof TFolder)) return;
	const sweep = async (f: TFolder): Promise<boolean> => {
		let empty = true;
		for (const c of [...f.children]) {
			if (c instanceof TFolder) empty = (await sweep(c)) && empty;
			else if (c instanceof TFile && /^全部 .+\.base$/.test(c.name)) await p.app.fileManager.trashFile(c);
			else empty = false;
		}
		if (empty && f.children.length === 0) await p.app.fileManager.trashFile(f);
		return empty;
	};
	await sweep(root);
}

export function healthIcon(el: HTMLElement) {
	setIcon(el, "heart-pulse");
}
