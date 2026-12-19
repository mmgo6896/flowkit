import { Notice, TFile, normalizePath } from "obsidian";
import type FlowKitPlugin from "./main";
import { bloggerPageContent } from "./sources";
import { centralHome, BLOGGER_DIR, asArray, ensureFolder, fm, isBloggerPage, isExcluded, isSourceByPlace, sanitizeFileName } from "./utils";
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

/** 小红书 if any of their notes comes from there, Substack likewise */
function platformOf(p: FlowKitPlugin, notes: TFile[]): string {
	const links = notes.map((f) => String(fm(p.app, f)["链接"] ?? ""));
	if (links.some((l) => /xiaohongshu\.com/.test(l))) return "小红书";
	if (links.some((l) => /substack\.com/.test(l))) return "Substack";
	return "";
}

/**
 * Make a person's page in 博主/ (their card, 平台 · 可信度 · 定位, 我的评价, everything of theirs).
 * Their notes stay where they are; the 来源 links connect both ways.
 */
export async function followBlogger(p: FlowKitPlugin, name: string): Promise<TFile | null> {
	const clean = sanitizeFileName(name);
	if (!clean) return null;
	const path = normalizePath(`${BLOGGER_DIR}/${clean}.md`);
	const existing = p.app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) return existing;
	await ensureFolder(p.app, BLOGGER_DIR);
	await ensureBloggerIndex(p);
	const notes = p.app.vault.getMarkdownFiles().filter((f) => !isExcluded(p.settings, f.path) && f.path !== path && noteAuthor(p, f) === name);
	const card = await profileCard(p, name, notes);
	const page = await p.app.vault.create(path, bloggerPageContent(p, clean, card, platformOf(p, notes)));
	new Notice(`已为「${name}」建档案：${path}。他的 ${notes.length} 篇内容留在原处，档案页会自动列出。`, 8000);
	return page;
}

/** 博主/博主.md: everyone at a glance — 平台, 可信度, 定位, when you last touched their page */
export async function ensureBloggerIndex(p: FlowKitPlugin): Promise<void> {
	if (centralHome(p.settings)) return;
	const path = `${BLOGGER_DIR}/${BLOGGER_DIR}总览.md`;
	if (p.app.vault.getAbstractFileByPath(path) || p.app.vault.getAbstractFileByPath(`${BLOGGER_DIR}/${BLOGGER_DIR}.md`)) return;
	await ensureFolder(p.app, BLOGGER_DIR);
	await p.app.vault.create(
		path,
		[
			"",
			"```base",
			"filters:",
			"  and:",
			`    - file.inFolder("${BLOGGER_DIR}")`,
			"    - file.path != this.file.path",
			"views:",
			"  - type: table",
			"    name: 全部博主",
			"    order:",
			"      - file.name",
			"      - 平台",
			"      - 可信度",
			"      - 定位",
			'      - "file.mtime"',
			"    sort:",
			"      - property: 可信度",
			"        direction: ASC",
			"  - type: table",
			"    name: 按可信度",
			"    groupBy:",
			"      property: 可信度",
			"      direction: ASC",
			"    order:",
			"      - file.name",
			"      - 平台",
			"      - 定位",
			"```",
			"",
		].join("\n"),
	);
}

/**
 * Source pages kept in a folder of their own (投资/Mistery/Mistery.md, 生意/达人MO/达人MO.md) move to
 * 博主/ and get the person fields; links follow, their notes stay where they are.
 */
export async function moveSourcesToBloggers(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("bloggers-dir")) return 0;
	const pages = p.app.vault.getMarkdownFiles().filter((f) => !isBloggerPage(f) && isSourceByPlace(p.app, s, f));
	let n = 0;
	if (pages.length) {
		await ensureFolder(p.app, BLOGGER_DIR);
		await ensureBloggerIndex(p);
	}
	for (const f of pages) {
		let to = normalizePath(`${BLOGGER_DIR}/${f.name}`);
		if (p.app.vault.getAbstractFileByPath(to)) continue;
		const notes = p.app.vault.getMarkdownFiles().filter((x) => x !== f && noteAuthor(p, x) === f.basename);
		await p.app.fileManager.renameFile(f, to);
		const moved = p.app.vault.getAbstractFileByPath(to);
		if (!(moved instanceof TFile)) continue;
		await p.app.fileManager.processFrontMatter(moved, (x) => {
			for (const k of [s.typeProperty, "类型", "FLO.W"]) delete x[k];
			x["平台"] ??= platformOf(p, notes) || null;
			x["可信度"] ??= null;
			x["定位"] ??= null;
		});
		await p.app.vault.process(moved, (doc) => {
			if (/^## 我的评价/m.test(doc)) return doc;
			// 「## 我的评价」 and 「## 内容」 go before the table of their notes
			const at = doc.search(/^```base[\s\S]*?this\.file\.asLink\(\)/m);
			if (at < 0) return `${doc.replace(/\s+$/, "")}\n\n## 我的评价\n\n`;
			return `${doc.slice(0, at).replace(/\s+$/, "")}\n\n## 我的评价\n\n\n## 内容\n\n${doc.slice(at)}`.replace(/^---\n([\s\S]*?)\n---\n\n+/, "---\n$1\n---\n");
		});
		n++;
	}
	(s.done ??= []).push("bloggers-dir");
	await p.saveSettings();
	return n;
}

/** right-click a note → 关注这个博主: area = the note's area, or pick one */
export function askFollow(p: FlowKitPlugin, f: TFile) {
	const name = noteAuthor(p, f);
	if (!name) {
		new Notice("这篇笔记没有记录作者（属性「来源」是空的）");
		return;
	}
	void followBlogger(p, name).then((page) => page && p.app.workspace.getLeaf(false).openFile(page));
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
