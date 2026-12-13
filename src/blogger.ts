import { Notice, TFile, normalizePath } from "obsidian";
import type FlowKitPlugin from "./main";
import { areaNames, ChoiceModal } from "./core";
import { sourcePageContent } from "./sources";
import { asArray, ensureFolder, fm, isExcluded, sanitizeFileName } from "./utils";
import { readArchive } from "./chatimport";
import { authorCard, authorOfNote, rerenderXhsNote, xhsNoteId, type XhsNote } from "./xhsimport";

/**
 * Following a 博主: like Mistery — 投资/Mistery/Mistery.md plus everything they wrote — a 小红书
 * blogger gets <领域>/<名字>/<名字>.md (their profile card on top, then the table of their notes),
 * their notes move in, and later imports of theirs land there by themselves.
 */

const noteAuthor = authorOfNote;

/** the profile card for a blogger, from any of their notes in the archive */
async function profileCard(p: FlowKitPlugin, name: string, notes: TFile[]): Promise<string> {
	for (const f of notes) {
		const id = xhsNoteId(p, f);
		if (!id) continue;
		const n = (await readArchive(p, `xhs-${id}`).catch(() => null)) as XhsNote | null;
		if (n?.detail?.author === name) return authorCard(n.detail).replace(/^> \[!blogger\]- /, "> [!blogger]+ ");
	}
	return "";
}

export async function followBlogger(p: FlowKitPlugin, name: string, area: string): Promise<TFile | null> {
	const clean = sanitizeFileName(name);
	if (!clean) return null;
	const dir = normalizePath(`${area}/${clean}`);
	const pagePath = `${dir}/${clean}.md`;
	await ensureFolder(p.app, dir);
	const notes = p.app.vault.getMarkdownFiles().filter((f) => !isExcluded(p.settings, f.path) && f.path !== pagePath && noteAuthor(p, f) === name);
	let page = p.app.vault.getAbstractFileByPath(pagePath);
	if (!(page instanceof TFile)) {
		const card = await profileCard(p, name, notes);
		page = await p.app.vault.create(pagePath, `${card ? `${card}\n\n` : ""}${sourcePageContent(p, clean, "", pagePath).replace(/^\n/, "")}`);
	}
	let moved = 0;
	for (const f of notes) {
		if (f.parent?.path === dir) continue;
		let to = normalizePath(`${dir}/${f.name}`);
		for (let i = 2; p.app.vault.getAbstractFileByPath(to); i++) to = normalizePath(`${dir}/${f.basename} ${i}.${f.extension}`);
		await p.app.fileManager.renameFile(f, to);
		moved++;
	}
	new Notice(`已关注「${name}」：博主页建在 ${dir}，挪进去 ${moved} 篇。以后导入他的笔记会自动放进这里。`, 8000);
	return page as TFile;
}

/** right-click a note → 关注这个博主: area = the note's area, or pick one */
export function askFollow(p: FlowKitPlugin, f: TFile) {
	const name = noteAuthor(p, f);
	if (!name) {
		new Notice("这篇笔记没有记录作者（属性「来源」是空的）");
		return;
	}
	const areas = areaNames(p);
	const here = f.path.split("/")[0];
	const go = async (area: string) => {
		const page = await followBlogger(p, name, area);
		if (page) await p.app.workspace.getLeaf(false).openFile(page);
	};
	if (areas.includes(here)) void go(here);
	else new ChoiceModal(p.app, `把「${name}」放进哪个领域？`, areas, (a) => void go(a)).open();
}

/** 作者: X (older 小红书 imports) → 来源: [[X]] — one property for who wrote it, as with Substack */
export async function authorToSource(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("author-to-source")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const front = fm(p.app, f);
		if (!("作者" in front)) continue;
		const who = String(front["作者"] ?? "").trim();
		await p.app.fileManager.processFrontMatter(f, (x) => {
			delete x["作者"];
			if (who && !asArray(x["来源"]).length) x["来源"] = [`[[${who}]]`];
		});
		if (xhsNoteId(p, f)) await rerenderXhsNote(p, f).catch(() => false);
		n++;
	}
	(s.done ??= []).push("author-to-source");
	await p.saveSettings();
	return n;
}
