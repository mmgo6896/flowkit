import { Modal, Notice, normalizePath, Setting, TFile, TFolder } from "obsidian";
import type FlowKitPlugin from "./main";
import { areaNames, filesOfKind } from "./core";
import { isSourcePage } from "./sources";
import { asArray, ensureFolder, fileKind, fm, uniquePath } from "./utils";

/**
 * Layout: every area is a folder holding its page and everything collected about it.
 *   领域/投资/投资.md · 领域/投资/Mistery.md · 领域/投资/Mistery · 11-28….md
 * Material that has no area yet goes to 笔记/ (write first, sort later).
 */

export const areaDir = (p: FlowKitPlugin, area: string) => normalizePath(`${p.settings.dirs.area}/${area}`);

const linkName = (v: string) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].split("/").pop()!.trim();

/** the area a set of links points at (first one that is an area) */
function areaIn(p: FlowKitPlugin, links: unknown, areas: Set<string>): string | null {
	for (const l of asArray(links)) {
		const n = linkName(String(l));
		if (areas.has(n)) return n;
	}
	return null;
}

/** area of a source page: its own 关联, else the area most of its material points at */
export function areaOfSource(p: FlowKitPlugin, name: string, areas = new Set(areaNames(p))): string | null {
	const page = p.app.metadataCache.getFirstLinkpathDest(name, "");
	if (page) {
		const own = areaIn(p, fm(p.app, page)["关联"], areas);
		if (own) return own;
	}
	const count = new Map<string, number>();
	for (const f of p.app.vault.getMarkdownFiles()) {
		const front = fm(p.app, f);
		if (!asArray(front["来源"]).some((s) => linkName(String(s)) === name)) continue;
		const a = areaIn(p, front["关联"], areas);
		if (a) count.set(a, (count.get(a) ?? 0) + 1);
	}
	return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** where a piece of collected material belongs */
export function areaOfFile(p: FlowKitPlugin, f: TFile, areas = new Set(areaNames(p))): string | null {
	const front = fm(p.app, f);
	if (isSourcePage(p, f)) return areaOfSource(p, f.basename, areas);
	const own = areaIn(p, front["关联"], areas) ?? areaIn(p, front["关联领域"], areas);
	if (own) return own;
	for (const s of asArray(front["来源"])) {
		const a = areaOfSource(p, linkName(String(s)), areas);
		if (a) return a;
	}
	return null;
}

/** folder for new material: the area's folder, or 笔记 when there is no area yet */
export function folderForMaterial(p: FlowKitPlugin, area: string | null): string {
	return area ? areaDir(p, area) : p.settings.dirs.note;
}

/* ---------- one-time move ---------- */

export interface AreaMove {
	file: TFile;
	to: string; // folder
	why: string;
}

export function planAreaFolders(p: FlowKitPlugin): { moves: AreaMove[]; leftovers: string[] } {
	const s = p.settings;
	const areas = new Set(areaNames(p));
	const moves: AreaMove[] = [];
	const leftovers: string[] = [];
	const inArea = (f: TFile) => f.path.startsWith(`${s.dirs.area}/`);

	// 1. area pages: 领域/投资.md → 领域/投资/投资.md
	for (const a of filesOfKind(p, ["Area"])) {
		const dir = areaDir(p, a.basename);
		if (a.parent?.path !== dir) moves.push({ file: a, to: dir, why: "领域页" });
	}

	// 2. everything in 信息/, plus source/info pages living elsewhere outside the area folders
	const infoRoot = normalizePath(s.dirs.info);
	const seen = new Set(moves.map((m) => m.file.path));
	for (const f of p.app.vault.getFiles()) {
		if (seen.has(f.path) || inArea(f)) continue;
		const inInfo = f.path.startsWith(`${infoRoot}/`);
		const kind = f.extension === "md" ? fileKind(p.app, s, f) : null;
		const material = kind === "Info" || (f.extension === "md" && isSourcePage(p, f));
		if (!inInfo && !material) continue;
		if (f.extension !== "md") {
			moves.push({ file: f, to: `${s.dirs.tool}/附件`, why: "附件" });
			continue;
		}
		const area = areaOfFile(p, f, areas);
		const to = folderForMaterial(p, area);
		if (f.parent?.path === to) continue;
		moves.push({ file: f, to, why: area ? (isSourcePage(p, f) ? "来源页" : "资料") : "还没归领域，先放笔记" });
	}
	if (!areas.size) leftovers.push("库里还没有领域页，资料都会先放进「笔记」");
	return { moves, leftovers };
}

export async function runAreaFolders(p: FlowKitPlugin, moves: AreaMove[]): Promise<number> {
	let n = 0;
	for (const m of moves) {
		await ensureFolder(p.app, m.to);
		const base = m.file.basename;
		const target = normalizePath(`${m.to}/${m.file.name}`);
		const path = p.app.vault.getAbstractFileByPath(target) ? await uniquePath(p.app, m.to, base, m.file.extension) : target;
		await p.app.fileManager.renameFile(m.file, path);
		n++;
	}
	// remove the now-empty 信息 folder tree
	const info = p.app.vault.getAbstractFileByPath(normalizePath(p.settings.dirs.info));
	if (info instanceof TFolder) await removeEmpty(p, info);
	p.settings.layout = "area-folders";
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
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("资料归到领域文件夹");
		const { moves, leftovers } = planAreaFolders(this.p);
		if (!moves.length) {
			contentEl.createEl("p", { text: "已经是领域文件夹的结构了，没有要移动的文件。" });
			return;
		}
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: `要移动 ${moves.length} 个文件。只是换位置，内容不变，所有链接会自动更新。「信息」文件夹清空后放进回收站。`,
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
						new Notice(`已移动 ${n} 个文件，资料都在各自的领域文件夹里了`);
						this.close();
					}),
			);
	}
	onClose() {
		this.contentEl.empty();
	}
}
