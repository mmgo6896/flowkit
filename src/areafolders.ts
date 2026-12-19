import { attachmentDir } from "./localimages";
import { Modal, Notice, normalizePath, Setting, TFile, TFolder } from "obsidian";
import type FlowKitPlugin from "./main";
import { areaNames, filesOfKind } from "./core";
import { isSourcePage, ensureSource } from "./sources";
import { libraryMode, BLOGGER_DIR, asArray, ensureFolder, fileKind, fm, isExcluded, uniquePath } from "./utils";

/**
 * Layout: every area is a folder holding its page and everything collected about it.
 *   投资/投资总览.md · 投资/11-28….md · 博主/Mistery.md
 * Material that has no area yet goes to 笔记/ (write first, sort later).
 */

/** area folders live at the vault root ("投资/") once dirs.area is "", else under it ("领域/投资/") */
export const areaDirIn = (root: string, area: string) => normalizePath(root ? `${root}/${area}` : area);
export const areaDir = (p: FlowKitPlugin, area: string) => areaDirIn(p.settings.dirs.area, area);

/** is this path inside one of the area folders? */
export function inAreaFolder(p: FlowKitPlugin, path: string, areas: string[] = areaNames(p)): boolean {
	return areas.some((a) => path.startsWith(`${areaDir(p, a)}/`));
}

const linkName = (v: string) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].split("/").pop()!.trim();

/** the area a set of links points at (first one that is an area) */
function areaIn(p: FlowKitPlugin, links: unknown, areas: Set<string>): string | null {
	for (const l of asArray(links)) {
		const n = linkName(String(l));
		if (areas.has(n)) return n;
		const base = n.replace(/总览$/, ""); // [[健康总览]] is the 健康 area's page
		if (base !== n && areas.has(base)) return base;
	}
	return null;
}

/** the area folder a path sits in (投资/… → 投资), if any */
export function areaOfPath(p: FlowKitPlugin, path: string, areas = new Set(areaNames(p))): string | null {
	for (const a of areas) if (path.startsWith(`${areaDir(p, a)}/`)) return a;
	return null;
}

/** area of a source page: the area folder it sits in, its own 关联, else the area most of its material points at */
export function areaOfSource(p: FlowKitPlugin, name: string, areas = new Set(areaNames(p))): string | null {
	const page = p.app.metadataCache.getFirstLinkpathDest(name, "");
	if (page) {
		const inFolder = areaOfPath(p, page.path, areas);
		if (inFolder) return inFolder;
		const own = areaIn(p, fm(p.app, page)["关联"], areas);
		if (own) return own;
	}
	const count = new Map<string, number>();
	for (const f of p.app.vault.getMarkdownFiles()) {
		const front = fm(p.app, f);
		if (!asArray(front["来源"]).some((s) => linkName(String(s)) === name)) continue;
		const a = areaOfPath(p, f.path, areas) ?? areaIn(p, front["关联"], areas);
		if (a) count.set(a, (count.get(a) ?? 0) + 1);
	}
	if (libraryMode(p.settings) && count.size !== 1) return null;
	return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** where a piece of collected material belongs */
export function areaOfFile(p: FlowKitPlugin, f: TFile, areas = new Set(areaNames(p))): string | null {
	const front = fm(p.app, f);
	if (isSourcePage(p, f)) return areaOfSource(p, f.basename, areas);
	const here = areaOfPath(p, f.path, areas);
	if (here) return here;
	const own = areaIn(p, front["领域"], areas) ?? areaIn(p, front["关联"], areas) ?? areaIn(p, front["关联领域"], areas);
	if (own) return own;
	for (const s of asArray(front["来源"])) {
		const a = areaOfSource(p, linkName(String(s)), areas);
		if (a) return a;
	}
	return null;
}

/** 来源 is metadata. A blogger may publish in multiple areas. */
export function folderForMaterial(p: FlowKitPlugin, area: string | null, _source?: string | null): string {
	if (libraryMode(p.settings)) return area && areaNames(p).includes(area) ? area : "其他";
	return area ? areaDir(p, area) : p.settings.dirs.note;
}

/** "Mistery · 11-28付费订阅禁言群" → "11-28付费订阅禁言群" once it sits in the Mistery folder */
export function stripSourcePrefix(base: string, source: string): string {
	const esc = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const out = base.replace(new RegExp(`^${esc}\\s*[·・\\-—:：]\\s*`), "").trim();
	return out || base;
}

/** first 来源 of a material note */
export function sourceOf(p: FlowKitPlugin, f: TFile): string | null {
	const v = asArray(fm(p.app, f)["来源"])[0];
	return v ? linkName(String(v)) : null;
}

/* ---------- organize articles by area ---------- */

export interface SourceMove {
	file: TFile;
	to: string;
	name: string;
	why: string;
}

export function planSourceFolders(p: FlowKitPlugin): SourceMove[] {
	const s = p.settings;
	const areas = new Set(areaNames(p));
	const tool = normalizePath(s.dirs.tool);
	const moves: SourceMove[] = [];
	const add = (f: TFile, to: string, name: string, why: string) => {
		if (f.parent?.path === to && f.basename === name) return;
		moves.push({ file: f, to, name, why });
	};
	const sourceArea = new Map<string, string | null>();
	const areaFor = (name: string) => {
		if (!sourceArea.has(name)) sourceArea.set(name, areaOfSource(p, name, areas));
		return sourceArea.get(name)!;
	};
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (f.path.startsWith(`${tool}/`) || isExcluded(s, f.path)) continue;
		if (isSourcePage(p, f)) continue;
		if (fileKind(p.app, s, f) !== "Info") continue;
		const src = sourceOf(p, f);
		if (!src) continue;
		const area = areaOfPath(p, f.path, areas) ?? areaIn(p, fm(p.app, f)["关联"], areas) ?? areaIn(p, fm(p.app, f)["关联领域"], areas) ?? areaFor(src);
		if (!area) continue;
		add(f, folderForMaterial(p, area, src), stripSourcePrefix(f.basename, src), `${src} 的资料`);
	}
	return moves;
}

/** sources whose material is being sorted but whose page does not exist (deleted, or never made) */
export function missingSources(p: FlowKitPlugin, moves: SourceMove[]): string[] {
	const names = new Set<string>();
	for (const m of moves) {
		if (isSourcePage(p, m.file)) continue;
		const src = sourceOf(p, m.file);
		if (src && !p.app.metadataCache.getFirstLinkpathDest(src, "")) names.add(src);
	}
	return [...names];
}

export async function runSourceFolders(p: FlowKitPlugin, moves: SourceMove[]): Promise<number> {
	for (const name of missingSources(p, moves)) await ensureSource(p, name);
	for (const m of moves) {
		await ensureFolder(p.app, m.to);
		const target = normalizePath(`${m.to}/${m.name}.${m.file.extension}`);
		const path = p.app.vault.getAbstractFileByPath(target) ? await uniquePath(p.app, m.to, m.name, m.file.extension) : target;
		await p.app.fileManager.renameFile(m.file, path);
	}
	(p.settings.done ??= []).push("source-folders");
	await p.saveSettings();
	return moves.length;
}

export class SourceFoldersModal extends Modal {
	constructor(private p: FlowKitPlugin, private after?: () => void) {
		super(p.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("按领域整理资料");
		const moves = planSourceFolders(this.p);
		if (!moves.length) {
			contentEl.createEl("p", { text: "没有要移动的文件。" });
			return;
		}
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "资料放在各自领域的根目录，博主页单独保留。整理时去掉文件名开头的来源前缀，预览如下。",
		});
		const ul = contentEl.createEl("ul");
		for (const name of missingSources(this.p, moves)) {
			ul.createEl("li", { text: `新建来源页：${this.p.settings.layout === "area-folders" ? BLOGGER_DIR : this.p.settings.dirs.info}/${name}.md` });
		}
		for (const m of moves) ul.createEl("li", { text: `${m.file.path} → ${m.to}/${m.name}.${m.file.extension}` });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText("取消").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(`移动 ${moves.length} 个文件`)
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						const n = await runSourceFolders(this.p, moves);
						new Notice(`已移动 ${n} 个文件`);
						this.close();
					}),
			);
	}
	onClose() {
		this.contentEl.empty();
		this.after?.();
	}
}

/* ---------- one-time move ---------- */

export interface AreaMove {
	file: TFile;
	to: string; // folder
	why: string;
}

/** the area folders go here (vault root) */
const TARGET_ROOT = "";

export function planAreaFolders(p: FlowKitPlugin): { moves: AreaMove[]; leftovers: string[] } {
	const s = p.settings;
	const names = areaNames(p);
	const areas = new Set(names);
	const moves: AreaMove[] = [];
	const leftovers: string[] = [];
	const to = (a: string) => areaDirIn(TARGET_ROOT, a);
	const oldRoot = s.dirs.area ? normalizePath(s.dirs.area) : "";
	const planned = new Set<string>();
	const push = (m: AreaMove) => {
		if (planned.has(m.file.path) || m.file.parent?.path === m.to) return;
		planned.add(m.file.path);
		moves.push(m);
	};

	for (const a of names) {
		if (p.app.vault.getAbstractFileByPath(to(a)) && !names.includes(a)) leftovers.push(`根目录已有「${a}」文件夹，里面的东西会和领域资料放在一起`);
	}

	// 1. area pages → 投资/投资.md
	for (const a of filesOfKind(p, ["Area"])) push({ file: a, to: to(a.basename), why: "领域页" });

	// 2. everything already inside the old 领域/ folder keeps its place inside the area
	if (oldRoot) {
		for (const f of p.app.vault.getFiles()) {
			if (!f.path.startsWith(`${oldRoot}/`) || planned.has(f.path)) continue;
			const rest = f.path.slice(oldRoot.length + 1).split("/");
			if (rest.length > 1 && areas.has(rest[0])) {
				const sub = rest.slice(1, -1).join("/");
				push({ file: f, to: normalizePath(sub ? `${to(rest[0])}/${sub}` : to(rest[0])), why: "领域里的资料" });
			} else if (f.extension === "md") {
				const area = areaOfFile(p, f, areas);
				push({ file: f, to: area ? to(area) : s.dirs.note, why: area ? "资料" : "还没归领域，先放笔记" });
			} else push({ file: f, to: attachmentDir(p), why: "附件" });
		}
	}

	// 3. 信息/ and any material outside the area folders (never templates or anything under 工具)
	const infoRoot = normalizePath(s.dirs.info);
	const toolRoot = normalizePath(s.dirs.tool);
	for (const f of p.app.vault.getFiles()) {
		if (planned.has(f.path) || f.path.startsWith(`${toolRoot}/`) || f.path.startsWith(`${normalizePath(s.templateFolder)}/`) || isExcluded(s, f.path)) continue;
		if (names.some((a) => f.path.startsWith(`${to(a)}/`))) continue;
		const inInfo = f.path.startsWith(`${infoRoot}/`);
		const kind = f.extension === "md" ? fileKind(p.app, s, f) : null;
		const material = kind === "Info" || (f.extension === "md" && isSourcePage(p, f));
		if (!inInfo && !material) continue;
		if (f.extension !== "md") {
			push({ file: f, to: attachmentDir(p), why: "附件" });
			continue;
		}
		const area = areaOfFile(p, f, areas);
		push({ file: f, to: isSourcePage(p, f) ? BLOGGER_DIR : area ? to(area) : s.dirs.note, why: isSourcePage(p, f) ? "来源页" : area ? "资料" : "还没归领域，先放笔记" });
	}
	if (!areas.size) leftovers.push("库里还没有领域页，资料都会先放进「笔记」");
	return { moves, leftovers };
}

export async function runAreaFolders(p: FlowKitPlugin, moves: AreaMove[]): Promise<number> {
	let n = 0;
	for (const m of moves) {
		await ensureFolder(p.app, m.to);
		const target = normalizePath(`${m.to}/${m.file.name}`);
		const path = p.app.vault.getAbstractFileByPath(target) ? await uniquePath(p.app, m.to, m.file.basename, m.file.extension) : target;
		await p.app.fileManager.renameFile(m.file, path);
		n++;
	}
	// remove the now-empty 信息 / 领域 folder trees
	for (const dir of [p.settings.dirs.info, p.settings.dirs.area]) {
		if (!dir) continue;
		const f = p.app.vault.getAbstractFileByPath(normalizePath(dir));
		if (f instanceof TFolder) await removeEmpty(p, f);
	}
	p.settings.layout = "area-folders";
	p.settings.dirs.area = TARGET_ROOT;
	await p.saveSettings();
	return n;
}

async function removeEmpty(p: FlowKitPlugin, folder: TFolder): Promise<boolean> {
	for (const c of [...folder.children]) if (c instanceof TFolder) await removeEmpty(p, c);
	if (folder.children.length) return false;
	await p.app.fileManager.trashFile(folder);
	return true;
}

export class AreaFoldersModal extends Modal {
	constructor(private p: FlowKitPlugin, private after?: () => void) {
		super(p.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("把领域放到主目录");
		const { moves, leftovers } = planAreaFolders(this.p);
		if (!moves.length) {
			contentEl.createEl("p", { text: "领域已经在主目录了，没有要移动的文件。" });
			return;
		}
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: `要移动 ${moves.length} 个文件：每个领域变成主目录下的一个文件夹（如「投资/」），领域页和它的资料都放在里面。只是换位置，内容不变，所有链接会自动更新。清空后的「信息」「领域」文件夹放进回收站。`,
		});
		const byTo = new Map<string, AreaMove[]>();
		for (const m of moves) (byTo.get(m.to) ?? byTo.set(m.to, []).get(m.to)!).push(m);
		const list = contentEl.createDiv({ cls: "fk-plan-list" });
		for (const [to, ms] of [...byTo.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh-Hans-CN"))) {
			const d = list.createEl("details", { attr: ms.length <= 8 ? { open: "" } : {} });
			d.createEl("summary", { text: `→ ${to}/（${ms.length}）` });
			const ul = d.createEl("ul");
			for (const m of ms) ul.createEl("li", { text: `${m.file.path}　· ${m.why}` });
		}
		for (const l of leftovers) contentEl.createEl("p", { cls: "fk-small", text: l });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText("取消").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(`移动 ${moves.length} 个文件`)
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						const n = await runAreaFolders(this.p, moves);
						new Notice(`已移动 ${n} 个文件，领域都在主目录了`);
						this.close();
					}),
			);
	}
	onClose() {
		this.contentEl.empty();
		this.after?.();
	}
}

/* ---------- one-off repair after the 2.3/2.4 moves ---------- */

interface RepairItem {
	file: TFile | TFolder;
	action: "trash" | "move";
	to?: string;
	why: string;
}

export function planRepair(p: FlowKitPlugin): RepairItem[] {
	const s = p.settings;
	const out: RepairItem[] = [];
	const areas = new Set(areaNames(p));
	const tf = normalizePath(s.templateFolder);
	// copies of the info template that an earlier move dragged into 笔记
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (f.parent?.path !== normalizePath(s.dirs.note) || !/^信息模板( \d+)?$/.test(f.basename)) continue;
		if (p.app.vault.getAbstractFileByPath(`${tf}/信息模板.md`)) out.push({ file: f, action: "trash", why: "模板的多余副本（工具/模板 里还有原件）" });
	}
	// source / info pages left in the inbox or the vault root
	for (const f of p.app.vault.getMarkdownFiles()) {
		const dir = f.parent?.path ?? "";
		if (dir !== normalizePath(s.dirs.inbox) && dir !== "/" && dir !== "") continue;
		const kind = fileKind(p.app, s, f);
		if (kind !== "Info" && !isSourcePage(p, f)) continue;
		const area = areaOfFile(p, f, areas);
		const src = isSourcePage(p, f) ? f.basename : sourceOf(p, f);
		out.push({ file: f, action: "move", to: isSourcePage(p, f) ? BLOGGER_DIR : folderForMaterial(p, area, src), why: isSourcePage(p, f) ? "来源页" : "资料" });
	}
	// Remotely Save debug export and an empty inbox
	const dbg = p.app.vault.getAbstractFileByPath("_debug_remotely_save");
	if (dbg instanceof TFolder) out.push({ file: dbg, action: "trash", why: "Remotely Save 的调试导出，用不到" });
	return out;
}

export async function runRepair(p: FlowKitPlugin, items: RepairItem[]): Promise<void> {
	for (const it of items) {
		if (!p.app.vault.getAbstractFileByPath(it.file.path)) continue;
		if (it.action === "trash") await p.app.fileManager.trashFile(it.file);
		else if (it.file instanceof TFile && it.to) {
			await ensureFolder(p.app, it.to);
			const target = normalizePath(`${it.to}/${it.file.name}`);
			const path = p.app.vault.getAbstractFileByPath(target) ? await uniquePath(p.app, it.to, it.file.basename) : target;
			await p.app.fileManager.renameFile(it.file, path);
		}
	}
	const inbox = p.app.vault.getAbstractFileByPath(normalizePath(p.settings.dirs.inbox));
	if (inbox instanceof TFolder && !inbox.children.length) await p.app.fileManager.trashFile(inbox);
}

export class RepairModal extends Modal {
	constructor(private p: FlowKitPlugin, private after?: () => void) {
		super(p.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("收拾几处残留");
		const items = planRepair(this.p);
		if (!items.length) {
			contentEl.createEl("p", { text: "没有要收拾的。" });
			return;
		}
		const ul = contentEl.createEl("ul");
		for (const it of items) ul.createEl("li", { text: it.action === "trash" ? `放进回收站：${it.file.path}（${it.why}）` : `移动 ${it.file.path} → ${it.to}/（${it.why}）` });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText("取消").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText("确认")
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						await runRepair(this.p, items);
						new Notice("已收拾好");
						this.close();
					}),
			);
	}
	onClose() {
		this.contentEl.empty();
		this.after?.();
	}
}

export function selectCategory(p: FlowKitPlugin, el: HTMLElement, current: string | undefined, change: (name: string) => void) {
	if (!libraryMode(p.settings)) return;
	new Setting(el).setName("分类").setDesc("新内容直接存入选中的一级文件夹，未选时放入其他。已有文章更新时保留原位置。")
		.addDropdown(drop => {
			drop.addOption("其他","其他");
			for (const name of areaNames(p)) if (name !== "其他") drop.addOption(name,name);
			drop.setValue(current || "其他").onChange(change);
		});
}
