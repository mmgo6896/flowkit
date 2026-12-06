import { homeFile } from "./utils";
import { Modal, Notice, normalizePath, Setting, TAbstractFile, TFile, TFolder } from "obsidian";
import type FlowKitPlugin from "./main";
import { areaDir } from "./areafolders";
import { areaNames, filesOfKind } from "./core";
import { asArray, ensureFolder, fm, uniquePath } from "./utils";

/**
 * No more "project" type: things with an end date are ordinary notes inside their area folder,
 * with dated todos. This moves any project pages there and removes the project scaffolding.
 */

interface Plan {
	moves: { file: TFile; to: string; why: string }[];
	trash: { target: TAbstractFile; why: string }[];
}

const linkName = (v: unknown) => String(v).replace(/^\[\[|\]\]$/g, "").split("|")[0].split("/").pop()!.trim();

export function planDropProjects(p: FlowKitPlugin): Plan {
	const s = p.settings;
	const areas = new Set(areaNames(p));
	const moves: Plan["moves"] = [];
	const trash: Plan["trash"] = [];
	const projDir = normalizePath(s.dirs.project);
	const planned = new Set<string>();

	for (const f of filesOfKind(p, ["Project"])) {
		const front = fm(p.app, f);
		const area = [...asArray(front["关联领域"]), ...asArray(front["关联"])].map(linkName).find((n) => areas.has(n)) ?? null;
		const to = area ? areaDir(p, area) : s.dirs.note;
		planned.add(f.path);
		if (f.parent?.path !== to) moves.push({ file: f, to, why: area ? `关联「${area}」` : "没有关联领域，放进笔记" });
	}
	for (const f of p.app.vault.getFiles()) {
		if (planned.has(f.path) || !f.path.startsWith(`${projDir}/`)) continue;
		moves.push({ file: f, to: f.extension === "md" ? s.dirs.note : `${s.dirs.tool}/附件`, why: "项目文件夹里的其他文件" });
	}

	const base = p.app.vault.getAbstractFileByPath(homeFile(s, `项目总览.base`));
	if (base instanceof TFile) trash.push({ target: base, why: "项目总览，不再需要" });
	const tpl = p.app.vault.getAbstractFileByPath(normalizePath(`${s.templateFolder}/项目模板.md`));
	if (tpl instanceof TFile) trash.push({ target: tpl, why: "新建项目用的模板" });
	const dir = p.app.vault.getAbstractFileByPath(projDir);
	if (dir instanceof TFolder) trash.push({ target: dir, why: "移空后的项目文件夹" });
	return { moves, trash };
}

async function runDropProjects(p: FlowKitPlugin, plan: Plan): Promise<void> {
	for (const m of plan.moves) {
		await ensureFolder(p.app, m.to);
		const target = normalizePath(`${m.to}/${m.file.name}`);
		const path = p.app.vault.getAbstractFileByPath(target) ? await uniquePath(p.app, m.to, m.file.basename, m.file.extension) : target;
		await p.app.fileManager.renameFile(m.file, path);
	}
	for (const t of plan.trash) {
		if (t.target instanceof TFolder && t.target.children.length) continue; // never trash a folder that still holds something
		if (p.app.vault.getAbstractFileByPath(t.target.path)) await p.app.fileManager.trashFile(t.target);
	}
	p.settings.dock.common = p.settings.dock.common.filter((a) => a !== "create-project");
	p.settings.report.tabs = p.settings.report.tabs.filter((t) => t !== "projects");
	(p.settings.done ??= []).push("drop-projects");
	await p.saveSettings();
}

export class DropProjectsModal extends Modal {
	constructor(private p: FlowKitPlugin, private after?: () => void) {
		super(p.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("去掉「项目」");
		const plan = planDropProjects(this.p);
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "以后有终点的事，就在对应领域文件夹里建一篇普通笔记，写带 📅 日期的待办，近期安排里照样会出现。",
		});
		const ul = contentEl.createEl("ul");
		if (!plan.moves.length) ul.createEl("li", { text: "没有项目页要移动" });
		for (const m of plan.moves) ul.createEl("li", { text: `移动 ${m.file.path} → ${m.to}/（${m.why}）` });
		for (const t of plan.trash) ul.createEl("li", { text: `放进回收站：${t.target.path}（${t.why}）` });
		ul.createEl("li", { text: "面板的「新建项目」按钮、报表的「项目」页签一并去掉" });
		new Setting(contentEl)
			.addButton((b) => b.setButtonText("取消").onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText("确认")
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						await runDropProjects(this.p, plan);
						new Notice("「项目」已去掉");
						this.close();
					}),
			);
	}
	onClose() {
		this.contentEl.empty();
		this.after?.();
	}
}
