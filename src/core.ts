import { homeFile } from "./utils";
import { libraryMode, centralHome, libraryFiles, overviewPath } from "./utils";
import { selectCategory, areaDir, areaOfSource, folderForMaterial, inAreaFolder } from "./areafolders";
import { App, FuzzySuggestModal, Modal, Notice, Setting, TFile, TFolder, normalizePath } from "obsidian";
import type { TAbstractFile } from "obsidian";
import { moment, Moment, MomentInput } from "./moment";
import type FlowKitPlugin from "./main";
import { KIND_LABEL, kindValue, kindFromValue, ObjectKind, OBJECT_KINDS, RouteGroup, VISIBLE_KINDS } from "./settings";
import { attachmentFolderSetting } from "./localimages";
import { PROJECT_TYPE_TEMPLATES, SKIP_SOURCE_PAGES, SPLIT_VIEWS, areaBase, overviewBase, tradeTableBlock, areaInfoBase, legacyTopDesignContent, topDesignContent, defaultObjectTemplate, defaultPeriodicTemplate, homeBases, infoOverviewBase, notesOverviewBase, projectsOverviewBase, relatedBase } from "./templates";
import { SourcePicker, ensureSource, planInfoFlatten, runInfoFlatten } from "./sources";
import {
	asArray, ensureFolder, fileKind, fm, isExcluded, isFolderPageName, isSourceByPlace, sourceFolderOf, BLOGGER_DIR, parentPath, sanitizeFileName, statusOf, uniquePath, wikiLink, writeFile,
} from "./utils";

export type Period = "day" | "week" | "month" | "quarter" | "year";
export const PERIOD_LABEL: Record<Period, string> = { day: "日笔记", week: "周笔记", month: "月笔记", quarter: "季笔记", year: "年笔记" };

/* ================= paths ================= */

export function objectTemplatePath(p: FlowKitPlugin, kind: ObjectKind): string {
	return normalizePath(`${p.settings.templateFolder}/${KIND_LABEL[kind]}模板.md`);
}
export function periodicTemplatePath(p: FlowKitPlugin, period: Period): string {
	return normalizePath(`${p.settings.templateFolder}/${PERIOD_LABEL[period]}模板.md`);
}
/** status values are stored as a one-item list, matching `propertyFormat: list` vaults */
export function statusValue(v: string): string[] {
	return [v];
}

/* ================= vault setup ================= */

/**
 * Create FlowKit's folders and template files. At startup this happens only the first time: a
 * folder or template you deleted afterwards stays deleted (FlowKit falls back to its built-in
 * templates). The 「初始化库结构」 command always runs it.
 */
export async function setupVault(p: FlowKitPlugin, overwriteTemplates = false, startup = false): Promise<number> {
	const s = p.settings;
	if (startup && (s.done ?? []).includes("vault-seeded")) return 0;
	// at startup: never write template files (built-in ones are used when a file is missing)
	if (startup) {
		for (const f of [s.dirs.home, s.dirs.area, s.capture.dailyFolder, s.dirs.note]) if (f) await ensureFolder(p.app, f);
		(s.done ??= []).push("vault-seeded");
		await p.saveSettings();
		return 0;
	}
	const folders = new Set<string>([
		s.dirs.home, s.dirs.area, s.capture.dailyFolder,
		...(attachmentFolderSetting(p) ? [] : [s.dirs.tool]),
		s.templateFolder,
	]);
	folders.add(s.dirs.note);
	if (s.layout !== "area-folders") folders.add(s.dirs.info);
	for (const g of s.routing.groups) {
		if (!g.enabled || !s.routing.enabled) continue;
		folders.add(g.defaultFolder);
		Object.values(g.routes).forEach((f) => folders.add(f));
	}
	for (const f of folders) if (f) await ensureFolder(p.app, f);

	let written = 0;
	const put = async (path: string, content: string) => {
		const exists = p.app.vault.getAbstractFileByPath(path);
		if (exists && !overwriteTemplates) return;
		await writeFile(p.app, path, content, true);
		written++;
	};
	for (const k of VISIBLE_KINDS) await put(objectTemplatePath(p, k), defaultObjectTemplate(s, k));
	for (const per of Object.keys(PERIOD_LABEL) as Period[]) await put(periodicTemplatePath(p, per), defaultPeriodicTemplate(s, per));
	await put(tradeReviewTemplatePath(p), defaultTradeReviewTemplate(p));
	const top = topDesignPath(p);
	if (!p.app.vault.getAbstractFileByPath(top)) {
		await writeFile(p.app, top, topDesignContent(areaNames(p)));
		written++;
	}
	const bases: Record<string, string> = centralHome(s) ? {} : homeBases(s);
	for (const [name, content] of Object.entries(bases)) {
		if (name === "项目总览.base") continue; // projects are gone: things with an end date are notes in their area
		const path = homeFile(s, `${name}`);
		if (!p.app.vault.getAbstractFileByPath(path)) {
			await writeFile(p.app, path, content);
			written++;
		}
	}
	if (startup) {
		(s.done ??= []).push("vault-seeded");
		await p.saveSettings();
	}
	return written;
}

/* ================= templates ================= */

export function renderTemplate(tpl: string, vars: Record<string, string>): string {
	return tpl
		.replace(/\{\{date:([^}]+)\}\}/g, (_, f) => moment().format(f))
		.replace(/\{\{time:([^}]+)\}\}/g, (_, f) => moment().format(f))
		.replace(/\{\{(\w+)\}\}/g, (all, k) => (k in vars ? vars[k] : all));
}

async function readTemplate(p: FlowKitPlugin, path: string, fallback: () => string): Promise<string> {
	const f = p.app.vault.getAbstractFileByPath(path);
	if (f instanceof TFile) return p.app.vault.read(f);
	return fallback();
}

/**
 * A blank note made with Obsidian's own "new note" (Ctrl+N, the pencil above the file list, right-click
 * → 新建笔记) gets the same properties as FlowKit's 新建笔记, depending on where it was made:
 *   笔记/ or anywhere else   → 类型: 笔记, 关联领域 (empty)
 *   投资/                    → 类型: 笔记, 关联领域: [[投资]]
 *   投资/Mistery/            → 类型: 资料, 来源: [[Mistery]], 关联: [[投资]]
 */
export async function templateBlankNote(p: FlowKitPlugin, file: TFile): Promise<void> {
	const s = p.settings;
	if (file.extension !== "md" || isExcluded(s, file.path)) return;
	const tool = normalizePath(s.dirs.tool);
	if (file.path.startsWith(`${tool}/`)) return;
	if ((await p.app.vault.read(file)).trim()) return; // made by a plugin / sync / template: leave it
	const areas = areaNames(p);
	const parts = file.path.split("/");
	const area = parts.length > 1 && areas.includes(parts[0]) ? parts[0] : null;
	// only in a source's folder (投资/Mistery/); a topic folder (生意/营业执照/) holds plain notes
	const source = area ? sourceFolderOf(p.app, s, file) : null;
	if (libraryMode(s) && area && parts.length === 2 && !isFolderPageName(area, file.basename)) {
		await p.app.vault.process(file, text => text.trim() ? text : "---\n来源:\n  - 我\n日期: " + moment().format("YYYY-MM-DD") + "\n---\n");
		return;
	}
	if (!source) return; // notes are plain pages: nothing to add
	// the folder already says the area and that it is collected material: only who wrote it
	if ((await p.app.vault.read(file)).trim()) return;
	await p.app.vault.modify(file, `---\n来源:\n  - "[[${source}]]"\n日期: "${moment().format("YYYY-MM-DD")}"\n链接:\n---\n`);
}

/**
 * Notes become plain pages: drop 类型 = 笔记 (the place says it), 笔记类型 (notes have no types),
 * and an empty 关联领域 (put the note in the area's folder instead). Also in the templates.
 */
/**
 * Source pages inside their own folder lose what the folder already says (类型, 关联) and the empty
 * 简介 / 链接 and the "一句话写下…" placeholder. Filled-in values are kept.
 */
export async function sourceDateColumns(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("source-date-columns")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path) || !isSourceByPlace(p.app, s, f)) continue;
		const t = await p.app.vault.read(f);
		const next = dateColumns(t);
		if (next !== t) {
			await p.app.vault.modify(f, next);
			n++;
		}
	}
	(s.done ??= []).push("source-date-columns");
	await p.saveSettings();
	return n;
}

export async function leanSources(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("lean-sources")) return 0;
	const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.every((x) => x == null || x === ""));
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path) || !isSourceByPlace(p.app, s, f)) continue;
		const front = p.app.metadataCache.getFileCache(f)?.frontmatter ?? {};
		const area = f.path.split("/")[0];
		const drop = [s.typeProperty, "类型", "FLO.W"].filter((k) => k in front);
		for (const k of ["简介", "链接"]) if (k in front && blank(front[k])) drop.push(k);
		if ("关联" in front) {
			const rel = asArray(front["关联"]).map((v) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim()).filter(Boolean);
			if (rel.every((r) => r === area)) drop.push("关联");
		}
		const t = await p.app.vault.cachedRead(f);
		const placeholder = /\n?> \[!quote\][^\n]*\n> 一句话写下这个来源是谁、为什么值得看。[ \t]*\n?/;
		if (!drop.length && !placeholder.test(t)) continue;
		if (drop.length) await p.app.fileManager.processFrontMatter(f, (x) => [...new Set(drop)].forEach((k) => delete x[k]));
		await p.app.vault.process(f, (x) => x.replace(placeholder, "\n").replace(/^---\n---\n?/, "").replace(/^\s+/, ""));
		n++;
	}
	(s.done ??= []).push("lean-sources");
	await p.saveSettings();
	return n;
}

/**
 * Area pages (投资/投资.md) and collected material inside area folders drop what the place already
 * says or nobody reads: 类型, 关联 to its own area, 创建日期, 帖子ID (the link has it), 评论 / 条数 /
 * 已删除 / 帖子显示. Left: 来源 · 日期 · 链接.
 */
export async function leanMaterial(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("lean-material")) return 0;
	if (s.layout !== "area-folders" || s.dirs.area !== "") return 0;
	const areas = new Set(areaNames(p));
	const linkName = (v: string) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path)) continue;
		const front = p.app.metadataCache.getFileCache(f)?.frontmatter;
		if (!front) continue;
		const parts = f.path.split("/");
		const area = parts.length > 1 && areas.has(parts[0]) ? parts[0] : null;
		if (!area) continue;
		const typeKeys = [s.typeProperty, "类型", "FLO.W"].filter((k) => k in front);
		const kinds = typeKeys.flatMap((k) => asArray(front[k]).map((v) => kindFromValue(v)));
		const drop: string[] = [];
		if (parts.length === 2 && isFolderPageName(area, f.basename)) {
			if (kinds.every((k) => !k || k === "Area")) drop.push(...typeKeys);
		} else if (!isSourceByPlace(p.app, s, f)) {
			if (kinds.every((k) => !k || k === "Info")) drop.push(...typeKeys);
			if ("关联" in front && asArray(front["关联"]).map(linkName).filter(Boolean).every((r) => r === area)) drop.push("关联");
			for (const k of ["创建日期", "评论", "条数", "已删除", "帖子显示"]) if (k in front) drop.push(k);
			const link = String(front["链接"] ?? "");
			if ("帖子ID" in front && link && (!/substack\.com\/chat\//.test(link) || link.includes(String(front["帖子ID"])))) drop.push("帖子ID");
		}
		if (!drop.length) continue;
		await p.app.fileManager.processFrontMatter(f, (x) => [...new Set(drop)].forEach((k) => delete x[k]));
		await p.app.vault.process(f, (x) => x.replace(/^---\n---\n?/, "").replace(/^\n+/, ""));
		n++;
	}
	(s.done ??= []).push("lean-material");
	await p.saveSettings();
	return n;
}

/**
 * "12 3早盘" / "11 30 午盘" / "11 29，18 00" (the dot or colon got lost) → "12-03 早盘" / "11-30 午盘" /
 * "11-29 18-00". Only collected material whose 日期 matches (or, without 日期, a 盘 / time name).
 */
export function datedName(base: string, date?: string): string | null {
	const m = base.match(/^(\d{1,2})[ .\-](\d{1,2})(?!\d)\s*[，,、]?\s*(.*)$/);
	if (!m) return null;
	const mo = Number(m[1]);
	const d = Number(m[2]);
	if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
	const rest = m[3].replace(/(\d{1,2})[ .](\d{2})(?!\d)/g, "$1-$2").trim();
	const dm = String(date ?? "").match(/^\d{4}-(\d{2})-(\d{2})/);
	const sameDay = !!dm && Number(dm[1]) === mo && Number(dm[2]) === d;
	if (!sameDay && rest && !/^(\d{1,2}-\d{2}|[早午晚收]?盘|复盘)/.test(rest)) return null;
	const out = `${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}${rest ? ` ${rest}` : ""}`;
	return out === base ? null : out;
}

export async function tidyDateNames(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("date-names")) return 0;
	const areas = new Set(areaNames(p));
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const parts = f.path.split("/");
		if (isExcluded(s, f.path) || parts.length < 2 || !areas.has(parts[0])) continue;
		const front = fm(p.app, f);
		const next = datedName(f.basename, typeof front["日期"] === "string" ? front["日期"] : undefined);
		if (!next) continue;
		const path = normalizePath(`${f.parent?.path ?? parentPath(f.path)}/${next}.md`);
		if (p.app.vault.getAbstractFileByPath(path)) continue;
		await p.app.fileManager.renameFile(f, path);
		n++;
	}
	(s.done ??= []).push("date-names");
	await p.saveSettings();
	return n;
}

/**
 * A page inside an area folder (食品、日用品/微波炉.md): drop what the folder already says —
 * 类型, 关联 / 关联领域 pointing only at this area — and empty 来源 / 日期 / 链接 / 创建日期.
 * Pages in a source folder keep an empty 链接 (it is there to be filled in).
 */
export async function tidyAreaPage(p: FlowKitPlugin, f: TFile, areas = new Set(areaNames(p))): Promise<boolean> {
	const s = p.settings;
	if (s.layout !== "area-folders" || s.dirs.area !== "" || f.extension !== "md" || isExcluded(s, f.path)) return false;
	const parts = f.path.split("/");
	const area = parts.length > 1 && areas.has(parts[0]) ? parts[0] : null;
	if (!area || (parts.length === 2 && isFolderPageName(area, f.basename)) || isSourceByPlace(p.app, s, f)) return false;
	const front = p.app.metadataCache.getFileCache(f)?.frontmatter;
	if (!front) return false;
	const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.every((x) => x == null || x === ""));
	const linkName = (v: string) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
	const drop: string[] = [];
	for (const k of [s.typeProperty, "类型", "FLO.W"]) {
		if (k in front && asArray(front[k]).every((v) => ["Note", "Info", null].includes(kindFromValue(v)))) drop.push(k);
	}
	for (const k of ["关联", "关联领域"]) {
		if (k in front && asArray(front[k]).map(linkName).filter(Boolean).every((r) => r === area)) drop.push(k);
	}
	const inSource = !!sourceFolderOf(p.app, s, f);
	for (const k of ["来源", "日期", "创建日期", ...(inSource ? [] : ["链接"])]) if (k in front && blank(front[k])) drop.push(k);
	if (!drop.length) return false;
	await p.app.fileManager.processFrontMatter(f, (x) => [...new Set(drop)].forEach((k) => delete x[k]));
	await p.app.vault.process(f, (x) => x.replace(/^---\n---\n?/, "").replace(/^\n+/, ""));
	return true;
}

/**
 * Area and source pages that begin with a ```code``` block get an empty first line: Obsidian puts
 * the cursor on line 1, and a cursor inside the block shows it as code instead of the table.
 */
export async function leadingLine(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("leading-line")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path)) continue;
		if (fileKind(p.app, s, f) !== "Area" && !isSourceByPlace(p.app, s, f)) continue;
		const t = await p.app.vault.read(f);
		if (!t.startsWith("```")) continue;
		await p.app.vault.modify(f, `\n${t}`);
		n++;
	}
	(s.done ??= []).push("leading-line");
	await p.saveSettings();
	return n;
}

/** 「## 评论 9」 written by older versions → 「## 评论 · 9」 (styled as a quiet divider) */
export async function commentHeadings(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("comment-headings")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (!fm(p.app, f)["链接"]) continue;
		const t = await p.app.vault.cachedRead(f);
		if (!/^## 评论 \d+[ \t]*$/m.test(t)) continue;
		await p.app.vault.process(f, (x) => x.replace(/^## 评论 (\d+)[ \t]*$/m, "## 评论 · $1"));
		n++;
	}
	(s.done ??= []).push("comment-headings");
	await p.saveSettings();
	return n;
}

/** every folder's own page is called 「X总览」 (投资/投资.md → 投资/投资总览.md, 博主/博主.md → 博主/博主总览.md) */
export async function overviewNames(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("overview-names")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const parts = f.path.split("/");
		if (parts.length !== 2 || parts[0] !== f.basename) continue;
		if (fileKind(p.app, s, f) !== "Area" && parts[0] !== BLOGGER_DIR) continue;
		const to = normalizePath(`${parts[0]}/${parts[0]}总览.md`);
		if (p.app.vault.getAbstractFileByPath(to)) continue;
		await p.app.fileManager.renameFile(f, to);
		n++;
	}
	(s.done ??= []).push("overview-names");
	await p.saveSettings();
	return n;
}

/** 笔记/日记/: daily, weekly … notes and 交易复盘 — 笔记/ itself keeps what you write */
export const DIARY_DIR = "日记";

export async function diaryFolder(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("diary-folder")) return 0;
	const note = s.dirs.note || "笔记";
	let n = 0;
	if (s.capture.dailyFolder === note && !libraryMode(s)) {
		const to = normalizePath(`${note}/${DIARY_DIR}`);
		await ensureFolder(p.app, to);
		const periodic = [s.capture.dailyPattern, s.periodic.weekPattern, s.periodic.monthPattern, s.periodic.quarterPattern, s.periodic.yearPattern].map((x) => moment().format(x).replace(/^[\d\-WQ]+/, ""));
		for (const f of p.app.vault.getMarkdownFiles()) {
			if (f.parent?.path !== note) continue;
			const isDiary = periodic.some((suffix) => suffix && f.basename.endsWith(suffix)) || /交易复盘$/.test(f.basename);
			if (!isDiary) continue;
			const dest = normalizePath(`${to}/${f.name}`);
			if (p.app.vault.getAbstractFileByPath(dest)) continue;
			await p.app.fileManager.renameFile(f, dest);
			n++;
		}
		s.capture.dailyFolder = to;
	}
	(s.done ??= []).push("diary-folder");
	await p.saveSettings();
	return n;
}

/**
 * 笔记/笔记总览.md: 待整理 (collected things still waiting in 笔记/ for an area), 我的笔记, 日记.
 * Sorting one out (moving it into an area) takes it off the 待整理 list by itself.
 */
export async function ensureNotesOverview(p: FlowKitPlugin): Promise<void> {
	const s = p.settings;
	if (centralHome(s) || (s.done ?? []).includes("notes-overview")) return;
	const note = s.dirs.note || "笔记";
	const path = normalizePath(`${note}/${note}总览.md`);
	if (!p.app.vault.getAbstractFileByPath(path)) {
		const diary = s.capture.dailyFolder;
		await ensureFolder(p.app, note);
		await p.app.vault.create(
			path,
			[
				"",
				"```base",
				"filters:",
				"  and:",
				`    - file.inFolder("${note}")`,
				"    - file.path != this.file.path",
				"views:",
				"  - type: table",
				"    name: 待整理",
				"    filters:",
				"      and:",
				`        - '!file.inFolder("${diary}")'`,
				"        - or:",
				'            - file.hasProperty("链接")',
				'            - file.hasProperty("来源")',
				"    order:",
				"      - file.name",
				"      - 来源",
				"      - 日期",
				"    sort:",
				'      - property: "file.ctime"',
				"        direction: DESC",
				"  - type: table",
				"    name: 我的笔记",
				"    filters:",
				"      and:",
				`        - '!file.inFolder("${diary}")'`,
				"        - '!file.hasProperty(\"链接\")'",
				"        - '!file.hasProperty(\"来源\")'",
				"    order:",
				"      - file.name",
				'      - "file.mtime"',
				"    sort:",
				'      - property: "file.mtime"',
				"        direction: DESC",
				"  - type: table",
				"    name: 日记",
				"    filters:",
				"      and:",
				`        - file.inFolder("${diary}")`,
				"    order:",
				"      - file.name",
				"    sort:",
				"      - property: file.name",
				"        direction: DESC",
				"```",
				"",
			].join("\n"),
		);
	}
	(s.done ??= []).push("notes-overview");
	await p.saveSettings();
}

/** 「未命名」 notes that stayed empty for a day: listed, and trashed once you confirm */
export async function emptyUntitled(p: FlowKitPlugin): Promise<TFile[]> {
	const day = 24 * 3600 * 1000;
	const out: TFile[] = [];
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (!/^(未命名|Untitled)( \d+)?$/.test(f.basename) || Date.now() - f.stat.mtime < day || isExcluded(p.settings, f.path)) continue;
		const t = (await p.app.vault.cachedRead(f)).replace(/^---\n(?:[\s\S]*?\n)?---\n?/, "").trim();
		if (!t) out.push(f);
	}
	return out;
}

export async function offerUntitledCleanup(p: FlowKitPlugin, quietIfNone = true) {
	const files = await emptyUntitled(p);
	if (!files.length) {
		if (!quietIfNone) new Notice("没有空的「未命名」笔记");
		return;
	}
	const list = files.map((f) => f.path).join("、");
	new ConfirmModal(p.app, "清理空的「未命名」笔记", `这 ${files.length} 篇是空的，而且一天没动过：${list}。移到回收站？`, async () => {
		for (const f of files) await p.app.fileManager.trashFile(f);
		new Notice(`已移到回收站：${files.length} 篇`, 5000);
	}, true).open();
}

export async function tidyAreaPages(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("tidy-area-pages")) return 0;
	const areas = new Set(areaNames(p));
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) if (await tidyAreaPage(p, f, areas).catch(() => false)) n++;
	(s.done ??= []).push("tidy-area-pages");
	await p.saveSettings();
	return n;
}

export async function plainNotes(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("plain-notes")) return 0;
	const isNoteValue = (v: unknown) => asArray(v).every((x) => ["笔记", "Note"].includes(String(x).trim()));
	const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.every((x) => x == null || x === ""));
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path)) continue;
		const front = p.app.metadataCache.getFileCache(f)?.frontmatter;
		if (!front) continue;
		const typeKey = s.typeProperty in front ? s.typeProperty : "类型" in front ? "类型" : "FLO.W" in front ? "FLO.W" : null;
		const drop: string[] = [];
		if (typeKey && isNoteValue(front[typeKey])) drop.push(typeKey);
		if ("笔记类型" in front) drop.push("笔记类型");
		if ("关联领域" in front && blank(front["关联领域"])) drop.push("关联领域");
		if ("关联项目" in front && blank(front["关联项目"])) drop.push("关联项目");
		if (!drop.length) continue;
		// only plain notes: never strip the type of 领域 / 资料 / 来源 pages
		if (typeKey && !isNoteValue(front[typeKey]) && drop.includes(typeKey)) continue;
		await p.app.fileManager.processFrontMatter(f, (x) => drop.forEach((k) => delete x[k]));
		n++;
	}
	// a note left with an empty "---\n---" block: remove it
	for (const f of p.app.vault.getMarkdownFiles()) {
		const t = await p.app.vault.cachedRead(f);
		if (/^---\n---\n?/.test(t)) await p.app.vault.process(f, (x) => x.replace(/^---\n---\n?/, ""));
	}
	(s.done ??= []).push("plain-notes");
	await p.saveSettings();
	return n;
}

/* ================= routing ================= */


export function groupFor(p: FlowKitPlugin, kind: string | null): RouteGroup | undefined {
	if (!kind || !p.settings.routing.enabled || !p.settings.features.routing) return undefined;
	return p.settings.routing.groups.find((g) => g.enabled && g.kind === kind);
}

export function folderFor(p: FlowKitPlugin, kind: ObjectKind, value: string | undefined): string {
	if (libraryMode(p.settings) && kind === "Info") return p.settings.dirs.info;
	if (kind === "Area") return p.settings.dirs.area;
	const g = groupFor(p, kind);
	if (!g) {
		// no active routing rule for this kind: use the kind's home folder, never the inbox
		const d = p.settings.dirs;
		return { Task: d.task, Project: d.project, Note: d.note, Info: d.info }[kind] || d.note;
	}
	if (value && g.routes[value] != null) return g.routes[value];
	return g.defaultFolder;
}

export class Router {
	private moving = new Set<string>();
	constructor(private p: FlowKitPlugin) {}

	async handle(file: TFile): Promise<void> {
		const p = this.p;
		if (file.extension !== "md" || isExcluded(p.settings, file.path)) return;
		if (this.moving.has(file.path)) return;
		const kind = fileKind(p.app, p.settings, file);
		if (!kind) return;
		const front = fm(p.app, file);
		const st = p.settings.statusProperty;

		// done stamp — works even when folder routing is off
		if (p.settings.routing.stampDoneTime && (kind === "Project" || kind === "Task" || kind === "Info") && st in front) {
			const status = asArray(front[st])[0];
			const doneAt = front["完成时间"];
			if (status === "Done" && !doneAt) {
				await p.app.fileManager.processFrontMatter(file, (f) => (f["完成时间"] = moment().format("YYYY-MM-DD HH:mm")));
			} else if (status && status !== "Done" && doneAt && "完成时间" in front) {
				await p.app.fileManager.processFrontMatter(file, (f) => (f["完成时间"] = null));
			}
		}

		const g = groupFor(p, kind);
		if (!g) return; // routing off, or no rule for this kind
		let value = asArray(front[g.propertyName])[0];
		if (!value && g.defaultValueOnClear && g.propertyName in front) {
			value = g.defaultValueOnClear;
			await p.app.fileManager.processFrontMatter(file, (f) => (f[g.propertyName] = [value]));
		}

		const target = value && g.routes[value] != null ? g.routes[value] : g.defaultFolder;
		if (!target || parentPath(file.path) === target) return;
		// only move objects that live in this group's managed folders, the inbox, or the vault root
		const managed = new Set([g.defaultFolder, ...Object.values(g.routes), p.settings.dirs.inbox, ""]);
		if (!managed.has(parentPath(file.path))) return;

		await ensureFolder(p.app, target);
		const dest = await uniquePath(p.app, target, file.basename, file.extension);
		this.moving.add(dest);
		try {
			await p.app.fileManager.renameFile(file, dest);
		} finally {
			window.setTimeout(() => this.moving.delete(dest), 1500);
		}
	}

	async routeAll(): Promise<number> {
		let n = 0;
		for (const f of this.p.app.vault.getMarkdownFiles()) {
			const before = f.path;
			await this.handle(f);
			if (f.path !== before) n++;
		}
		return n;
	}
}

/* ================= objects ================= */

export interface CreateOptions {
	category?: string;
	kind: ObjectKind;
	title: string;
	status?: string;
	relation?: TFile | null;
	planEnd?: string;
	source?: string;
	open?: boolean;
}

export async function createObject(p: FlowKitPlugin, o: CreateOptions): Promise<TFile> {
	const s = p.settings;
	let title = sanitizeFileName(o.title) || "未命名";
	if (centralHome(s) && o.kind === "Area") {
		const folder = title.replace(/总览$/, "");
		if (!folder || ["主页","博主","工作台","附件","工具",".",".."].includes(folder)) throw new Error("请使用其他分类名");
		const path = overviewPath(folder);
		await ensureFolder(p.app, folder);
		await ensureFolder(p.app, "主页");
		const current = p.app.vault.getAbstractFileByPath(path);
		const base = JSON.stringify({filters:{and:['file.ext == "md"', 'file.inFolder(' + JSON.stringify(folder) + ')']},
			views:[{type:"table",name:"全部内容",order:["file.name","来源","日期"],sort:[{property:"日期",direction:"DESC"}]}]},null,2);
		const text = folder === "健康" ? "```flowkit-health\n```\n\n```base\n"+base+"\n```\n" : base;
		const page = current instanceof TFile ? current : await p.app.vault.create(path,text);
		if (!(current instanceof TFile)) await addAreaToTopDesign(p,folder);
		if (o.open !== false) await p.app.workspace.getLeaf("tab").openFile(page);
		return page;
	}
	if (s.title.includeTimestamp && o.kind !== "Area") title = `${moment().format(s.title.dateFormat)} - ${title}`;
	if (o.kind === "Info" && o.source && s.layout !== "area-folders") title = `${sanitizeFileName(o.source)} · ${title}`;
	const tpl = await readTemplate(p, objectTemplatePath(p, o.kind), () => defaultObjectTemplate(s, o.kind));
	const content = renderTemplate(tpl, {
		title: o.title,
		date: moment().format("YYYY-MM-DD"),
		time: moment().format("HH:mm"),
	});
	const routeValue = o.kind === "Note" ? undefined : o.status;
	let folder = folderFor(p, o.kind, routeValue);
	if (s.layout === "area-folders") {
		if (o.kind === "Area") {
			folder = areaDir(p, title);
			if (s.dirs.area === "" || libraryMode(s)) title = `${title}总览`; // 生意/生意总览.md
		} else if (libraryMode(s) && (o.kind === "Info" || o.kind === "Note")) {
			const area = o.relation && fileKind(p.app, s, o.relation) === "Area" ? o.relation.basename.replace(/总览$/, "") : null;
			folder = folderForMaterial(p, o.category ?? area);
		} else if (o.kind === "Info") {
			const relArea = o.relation && fileKind(p.app, s, o.relation) === "Area" ? o.relation.basename.replace(/总览$/, "") : null;
			const src = o.source ? sanitizeFileName(o.source) : null;
			folder = folderForMaterial(p, relArea ?? (src ? areaOfSource(p, src) : null), src);
		}
	}
	await ensureFolder(p.app, folder);
	const path = await uniquePath(p.app, folder, title);
	if (o.kind === "Info" && o.source && o.source !== "我") await ensureSource(p, o.source);
	const file = await p.app.vault.create(path, content);
	await p.app.fileManager.processFrontMatter(file, (f) => {
		if (o.kind !== "Note" && o.kind !== "Area") {
			if (groupFor(p, o.kind)?.propertyName === s.statusProperty) {
				if (o.status) f[s.statusProperty] = statusValue(o.status);
			} else if (o.kind === "Info") {
				delete f[s.statusProperty]; // status is switched off for Info
			} else if (o.status) f[s.statusProperty] = statusValue(o.status);
		}
		if (o.planEnd) f["计划结束"] = o.planEnd;
		if (o.kind === "Info" && o.source) f["来源"] = o.source === "我" ? ["我"] : [`[[${sanitizeFileName(o.source)}]]`];
		if (libraryMode(s) && (o.kind === "Info" || o.kind === "Note")) {
			if (o.kind === "Note" && !asArray(f["来源"]).length) f["来源"] = ["我"];
			if (!f["日期"]) f["日期"] = moment().format("YYYY-MM-DD");
			if (o.relation && fileKind(p.app,s,o.relation) === "Area") return;
		}
		if (o.relation) {
			const rk = fileKind(p.app, s, o.relation);
			const field = relationField(o.kind, rk);
			if (field) f[field] = [...asArray(f[field]), wikiLink(o.relation)];
		}
	});
	if (o.kind === "Area") await addAreaToTopDesign(p, file.basename.replace(/总览$/, ""));
	else window.setTimeout(() => void tidyAreaPage(p, file).catch(() => {}), 600);
	if (o.open !== false) await p.app.workspace.getLeaf("tab").openFile(file);
	return file;
}

export function relationField(kind: ObjectKind | null, target: ObjectKind | null): string | null {
	if (!target) return null;
	if (kind === "Info") return "关联";
	if (target === "Area") return "关联领域";
	if (target === "Project") return "关联项目";
	if (target === "Task") return "关联任务";
	if (target === "Note") return "关联笔记";
	if (target === "Info") return "关联信息";
	return null;
}

export function filesOfKind(p: FlowKitPlugin, kinds: ObjectKind[], openOnly = false): TFile[] {
	return libraryFiles(p.app,p.settings)
		.filter((f) => !isExcluded(p.settings, f.path))
		.filter((f) => {
			const k = fileKind(p.app, p.settings, f);
			if (!k || !kinds.includes(k)) return false;
			return !openOnly || statusOf(p.app, p.settings, f) !== "Done";
		})
		.sort((a, b) => b.stat.mtime - a.stat.mtime);
}

export async function completeObject(p: FlowKitPlugin, file: TFile | null): Promise<void> {
	if (!file) return void new Notice("没有打开的文件");
	const kind = fileKind(p.app, p.settings, file);
	if (!kind || kind === "Note" || kind === "Area") return void new Notice("当前页面不是任务、项目或信息");
	const cur = statusOf(p.app, p.settings, file);
	await p.app.fileManager.processFrontMatter(file, (f) => {
		f[p.settings.statusProperty] = statusValue(cur === "Done" ? "Doing" : "Done");
	});
	new Notice(cur === "Done" ? `已重新打开：${file.basename}` : `✓ 已完成：${file.basename}`);
}

export async function setStatus(p: FlowKitPlugin, file: TFile, status: string): Promise<void> {
	await p.app.fileManager.processFrontMatter(file, (f) => (f[p.settings.statusProperty] = statusValue(status)));
}

export async function addRelation(p: FlowKitPlugin, file: TFile, target: TFile): Promise<void> {
	const kind = fileKind(p.app, p.settings, file);
	const tk = fileKind(p.app, p.settings, target);
	const field = relationField(kind, tk) ?? "关联";
	const link = wikiLink(target);
	await p.app.fileManager.processFrontMatter(file, (f) => {
		const cur = asArray(f[field]);
		if (!cur.includes(link)) f[field] = [...cur, link];
	});
	new Notice(`已关联 ${target.basename} → ${field}`);
}

/* ================= insert blocks ================= */

export function insertAtCursor(p: FlowKitPlugin, text: string): boolean {
	const editor = p.app.workspace.activeEditor?.editor;
	if (!editor) {
		new Notice("请先在编辑模式下打开一个笔记");
		return false;
	}
	editor.replaceSelection(text);
	return true;
}

export function insertRelatedBase(p: FlowKitPlugin, kind: "Task" | "Project" | "Note" | "Info") {
	const file = p.app.workspace.getActiveFile();
	const k = file ? fileKind(p.app, p.settings, file) : null;
	const field = kind === "Info" ? "关联" : k === "Area" ? "关联领域" : "关联项目";
	insertAtCursor(p, "\n" + relatedBase(p.settings, kind, `关联${KIND_LABEL[kind]}`, field).join("\n"));
}

export function insertProjectType(p: FlowKitPlugin) {
	new ChoiceModal(p.app, "选择项目类型", Object.keys(PROJECT_TYPE_TEMPLATES), async (type) => {
		const file = p.app.workspace.getActiveFile();
		if (file) await p.app.fileManager.processFrontMatter(file, (f) => (f["项目类型"] = type));
		insertAtCursor(p, PROJECT_TYPE_TEMPLATES[type].join("\n") + "\n");
	}).open();
}

/* ================= periodic notes ================= */

export function periodicPath(p: FlowKitPlugin, period: Period, date: Moment = moment()): string {
	const s = p.settings;
	const pattern = {
		day: s.capture.dailyPattern,
		week: s.periodic.weekPattern,
		month: s.periodic.monthPattern,
		quarter: s.periodic.quarterPattern,
		year: s.periodic.yearPattern,
	}[period];
	return normalizePath(`${s.capture.dailyFolder}/${date.format(pattern)}.md`);
}

export function personalText(p: FlowKitPlugin, content: string) {
	if (!libraryMode(p.settings)) return content;
	const header = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (header && /^来源:/m.test(header[1])) return content;
	const source = "来源:\n  - 我\n";
	return header ? content.replace(/^---\r?\n/, "---\n" + source) : "---\n" + source + "---\n" + content;
}

export async function ensurePeriodic(p: FlowKitPlugin, period: Period, date: Moment = moment()): Promise<TFile> {
	const path = periodicPath(p, period, date);
	const existing = p.app.vault.getAbstractFileByPath(path);
	if (existing instanceof TFile) return existing;
	const tpl = await readTemplate(p, periodicTemplatePath(p, period), () => defaultPeriodicTemplate(p.settings, period));
	const content = renderTemplate(tpl, { title: date.format("YYYY-MM-DD"), date: date.format("YYYY-MM-DD"), time: moment().format("HH:mm") });
	return writeFile(p.app, path, personalText(p, content));
}

export async function openPeriodic(p: FlowKitPlugin, period: Period) {
	const f = await ensurePeriodic(p, period);
	await p.app.workspace.getLeaf(false).openFile(f);
}

/* ================= modals ================= */

export class ChoiceModal extends FuzzySuggestModal<string> {
	constructor(app: App, placeholder: string, private items: string[], private onPick: (v: string) => void) {
		super(app);
		this.setPlaceholder(placeholder);
	}
	getItems() {
		return this.items;
	}
	getItemText(i: string) {
		return i;
	}
	onChooseItem(i: string) {
		this.onPick(i);
	}
}

export class FilePickerModal extends FuzzySuggestModal<TFile> {
	constructor(private p: FlowKitPlugin, private files: TFile[], placeholder: string, private onPick: (f: TFile) => void, private label?: (f: TFile) => string) {
		super(p.app);
		this.setPlaceholder(placeholder);
	}
	getItems() {
		return this.files;
	}
	getItemText(f: TFile) {
		if (this.label) return this.label(f);
		const k = fileKind(this.p.app, this.p.settings, f);
		return `${k ? `[${KIND_LABEL[k]}] ` : ""}${f.basename}`;
	}
	onChooseItem(f: TFile) {
		this.onPick(f);
	}
}

export function pickRelation(p: FlowKitPlugin, kinds: ObjectKind[] | "recent") {
	const file = p.app.workspace.getActiveFile();
	if (!file) return void new Notice("没有打开的文件");
	let files: TFile[];
	if (kinds === "recent") {
		files = p.app.workspace
			.getLastOpenFiles()
			.map((x) => p.app.vault.getAbstractFileByPath(x))
			.filter((x): x is TFile => x instanceof TFile && x.extension === "md" && x.path !== file.path);
	} else files = filesOfKind(p, kinds).filter((f) => f.path !== file.path);
	new FilePickerModal(p, files, "选择要关联的对象…", (t) => addRelation(p, file, t)).open();
}

export class CreateObjectModal extends Modal {
	private category?: string;
	private kind: ObjectKind;
	private title = "";
	private status = "Doing";
	private relation: TFile | null = null;
	private planEnd = "";
	private source = "";

	constructor(private p: FlowKitPlugin, kind: ObjectKind, initialTitle = "") {
		super(p.app);
		this.kind = kind;
		this.title = initialTitle;
		if (kind === "Info") this.status = "Todo";
	}

	onOpen() {
		this.modalEl.addClass("fk-modal");
		this.render();
	}

	private render() {
		const { contentEl } = this;
		contentEl.empty();
		const head = contentEl.createDiv("fk-modal-head");
		const label = (k: ObjectKind) => libraryMode(this.p.settings) && k === "Info" ? "资料" : KIND_LABEL[k];
		head.createDiv({ cls: "fk-modal-title", text: "新建" + label(this.kind) });
		const seg = head.createDiv("fk-seg");
		for (const k of VISIBLE_KINDS) {
			const b = seg.createEl("button", { text: label(k), cls: k === this.kind ? "is-active" : "" });
			b.onclick = () => {
				this.kind = k;
				this.status = k === "Info" ? "Todo" : "Doing";
				this.render();
			};
		}

		const input = contentEl.createEl("input", { cls: "fk-big-input", type: "text", placeholder: "标题…" });
		input.value = this.title;
		input.oninput = () => (this.title = input.value);
		input.onkeydown = (e) => {
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				void this.submit();
			}
		};
		window.setTimeout(() => input.focus(), 10);

		const showStatus = this.kind === "Task" || this.kind === "Project" || (this.kind === "Info" && !!groupFor(this.p, "Info"));
		if (showStatus) {
			const row = contentEl.createDiv("fk-chip-row");
			row.createSpan({ cls: "fk-label", text: "状态" });
			const opts = this.kind === "Info" ? [["Todo", "未读"], ["Doing", "在读"], ["Done", "已读"]] : [["Doing", "进行中"], ["Todo", "待处理"], ["Done", "已完成"]];
			for (const [v, l] of opts) {
				const c = row.createEl("button", { cls: `fk-chip ${this.status === v ? "is-active" : ""}`, text: l });
				c.onclick = () => {
					this.status = v;
					this.render();
				};
			}
		}
		const libraryItem = libraryMode(this.p.settings) && (this.kind === "Note" || this.kind === "Info");
		if (libraryItem) selectCategory(this.p, contentEl, this.category, v => { this.category = v; this.render(); });
		if (this.kind !== "Area") {
			new Setting(contentEl)
				.setName(this.kind === "Project" ? "所属领域" : "关联")
				.setDesc(this.relation ? this.relation.basename : this.kind === "Project" ? (this.warnedNoArea ? "⚠️ 还没选领域。选一个，或者再点一次「创建」跳过" : "建议选一个，方便在领域页和报表里看到") : libraryItem ? "可选：项目" : "可选：领域 / 项目")
				.addButton((b) =>
					b.setButtonText(this.relation ? "更换" : "选择").onClick(() => {
						const kinds: ObjectKind[] = this.kind === "Project" ? ["Area"] : libraryItem ? ["Project"] : ["Project", "Area"];
						new FilePickerModal(this.p, filesOfKind(this.p, kinds, true), "选择关联对象", (f) => {
							this.relation = f;
							this.render();
						}).open();
					}),
				);
		}
		if (this.kind === "Info") {
			new Setting(contentEl)
				.setName("来源")
				.setDesc(this.source || "可选：谁写的 / 从哪来，比如 Mistery")
				.addButton((b) =>
					b.setButtonText(this.source ? "更换" : "选择").onClick(() =>
						new SourcePicker(this.p, (name) => {
							this.source = name;
							this.render();
						}).open(),
					),
				);
		}
		if (this.kind === "Task" || this.kind === "Project") {
			new Setting(contentEl).setName("计划结束").addText((t) => {
				t.inputEl.type = "date";
				t.setValue(this.planEnd).onChange((v) => (this.planEnd = v));
			});
		}
		const foot = contentEl.createDiv("fk-modal-foot");
		const folder = libraryItem ? (this.category || "其他") : folderFor(this.p, this.kind, this.kind === "Note" ? undefined : this.status);
		foot.createSpan({ cls: "fk-muted", text: `→ ${folder || "/"}` });
		const btn = foot.createEl("button", { cls: "mod-cta", text: "创建" });
		btn.onclick = () => void this.submit();
	}

	private warnedNoArea = false;

	private async submit() {
		if (!this.title.trim()) {
			new Notice("请输入标题");
			return;
		}
		if (this.kind === "Project" && !this.relation && !this.warnedNoArea) {
			this.warnedNoArea = true;
			this.render();
			return;
		}
		this.close();
		await createObject(this.p, {
			kind: this.kind,
			title: this.title,
			status: this.status,
			relation: this.relation,
			category: this.category,
			planEnd: this.planEnd || undefined,
			source: this.source || undefined,
		});
	}

	onClose() {
		this.contentEl.empty();
	}
}

export class ConfirmModal extends Modal {
	constructor(app: App, private titleText: string, private message: string, private onOk: () => void, private danger = false) {
		super(app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal");
		this.contentEl.createDiv({ cls: "fk-modal-title", text: this.titleText });
		this.contentEl.createEl("p", { text: this.message, cls: "fk-muted" });
		const foot = this.contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "确认", cls: this.danger ? "mod-warning" : "mod-cta" });
		ok.onclick = () => {
			this.close();
			this.onOk();
		};
	}
}

/* ================= area health ================= */

export interface AreaStat {
	file: TFile;
	projects: number;
	openProjects: number;
	tasks: number;
	openTasks: number;
	notes: number;
	infos: number;
	lastActivity: number;
}

export function areaStats(p: FlowKitPlugin): AreaStat[] {
	const areas = filesOfKind(p, ["Area"]);
	const map = new Map<string, AreaStat>();
	for (const a of areas)
		map.set(a.path, { file: a, projects: 0, openProjects: 0, tasks: 0, openTasks: 0, notes: 0, infos: 0, lastActivity: a.stat.mtime });
	const projectArea = new Map<string, string[]>();
	const all = p.app.vault.getMarkdownFiles().filter((f) => !isExcluded(p.settings, f.path));
	const resolve = (f: TFile, v: unknown) => {
		const out: string[] = [];
		for (const raw of asArray(v)) {
			const inner = raw.replace(/^\[\[|\]\]$/g, "").split("|")[0];
			const d = p.app.metadataCache.getFirstLinkpathDest(inner, f.path);
			if (d) out.push(d.path);
		}
		return out;
	};
	for (const f of all) {
		if (fileKind(p.app, p.settings, f) === "Project") projectArea.set(f.path, resolve(f, fm(p.app, f)["关联领域"]));
	}
	for (const f of all) {
		const k = fileKind(p.app, p.settings, f);
		if (!k || k === "Area") continue;
		const front = fm(p.app, f);
		let areasOf = resolve(f, front["关联领域"]).concat(resolve(f, front["关联"]));
		if (libraryMode(p.settings) && (k === "Info" || k === "Note")) {
			const dir = f.path.split("/")[0];
			areasOf.push(centralHome(p.settings) ? overviewPath(dir) : dir + "/" + dir + "总览.md");
		}
		if (k === "Task") for (const pr of resolve(f, front["关联项目"])) areasOf = areasOf.concat(projectArea.get(pr) ?? []);
		const done = statusOf(p.app, p.settings, f) === "Done";
		for (const ap of new Set(areasOf)) {
			const st = map.get(ap);
			if (!st) continue;
			if (k === "Project") (st.projects++, done || st.openProjects++);
			else if (k === "Task") (st.tasks++, done || st.openTasks++);
			else if (k === "Note") st.notes++;
			else if (k === "Info") st.infos++;
			st.lastActivity = Math.max(st.lastActivity, f.stat.mtime);
		}
	}
	return [...map.values()];
}

export class AreaHealthModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		contentEl.createDiv({ cls: "fk-modal-title", text: "领域体检" });
		const stats = areaStats(this.p).sort((a, b) => a.lastActivity - b.lastActivity);
		if (!stats.length) {
			contentEl.createEl("p", { cls: "fk-muted", text: "还没有领域。用「创建领域」建立第一个吧。" });
			return;
		}
		const dormant = this.p.settings.report.dormantDays;
		const list = contentEl.createDiv("fk-health-list");
		for (const s of stats) {
			const days = Math.floor((Date.now() - s.lastActivity) / 86400000);
			const issues: string[] = [];
			if (days >= dormant) issues.push(`${days} 天没有动静`);
			if (!s.openProjects && !s.openTasks) issues.push("没有进行中的项目或任务");
			if (s.openTasks > 15) issues.push("未完成任务偏多");
			const row = list.createDiv(`fk-health-row ${issues.length ? "is-warn" : "is-ok"}`);
			row.createDiv({ cls: "fk-health-dot" });
			const main = row.createDiv("fk-health-main");
			const name = main.createEl("a", { text: s.file.basename, cls: "fk-link" });
			name.onclick = () => {
				this.close();
				void this.p.app.workspace.getLeaf("tab").openFile(s.file);
			};
			main.createDiv({ cls: "fk-muted", text: `项目 ${s.openProjects}/${s.projects} · 任务 ${s.openTasks}/${s.tasks} · 笔记 ${s.notes} · 资料 ${s.infos}` });
			row.createDiv({ cls: "fk-health-issue", text: issues.length ? issues.join("；") : "健康" });
		}
	}
	onClose() {
		this.contentEl.empty();
	}
}

/* ================= trade review ================= */

export function tradeReviewTemplatePath(p: FlowKitPlugin): string {
	return normalizePath(`${p.settings.templateFolder}/交易复盘模板.md`);
}

export function defaultTradeReviewTemplate(p: FlowKitPlugin): string {
	return [
		"---",
		"复盘类型: 交易",
		'日期: "{{date}}"',
		"盈亏:",
		"仓位:",
		"情绪:",
		"犯错:",
		"参考:",
		"---",
		"",
		"### 盘前计划",
		"",
		"- 大盘判断：",
		"- 关注标的：",
		"- 计划与止损：",
		"",
		"### 盘中记录",
		"",
		"- ",
		"",
		"### 盘后总结",
		"",
		"- 做对了什么：",
		"- 做错了什么：",
		"- 明天要注意：",
		"",
	].join("\n");
}

export function tradeReviewBase(p: FlowKitPlugin): string {
	return [
		"filters:",
		"  and:",
		'    - note["复盘类型"] == "交易"',
		"views:",
		"  - type: table",
		"    name: 交易复盘",
		"    order:",
		"      - file.name",
		"      - 日期",
		"      - 盈亏",
		"      - 仓位",
		"      - 情绪",
		"      - 犯错",
		"    sort:",
		"      - property: 日期",
		"        direction: DESC",
		"",
	].join("\n");
}

export async function openTradeReview(p: FlowKitPlugin, date: Moment = moment()): Promise<void> {
	const path = normalizePath(`${libraryMode(p.settings) ? "投资" : p.settings.capture.dailyFolder}/${date.format("YYYYMMDD")} - 交易复盘.md`);
	let file = p.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) {
		const tpl = await readTemplate(p, tradeReviewTemplatePath(p), () => defaultTradeReviewTemplate(p));
		file = await writeFile(p.app, path, personalText(p, renderTemplate(tpl, { title: date.format("YYYY-MM-DD"), date: date.format("YYYY-MM-DD"), time: moment().format("HH:mm") })));
	}
	await p.app.workspace.getLeaf(false).openFile(file as TFile);
}

/* ================= cleanup of factory samples ================= */

export interface CleanupPlan {
	files: TFile[];
	folders: TFolder[];
	dropRoutes: string[];
}

const SAMPLE_FILE = /^(什么是 .+\.md|全部 .+\.base|全部笔记\.base|README\.md)$/;

export function planCleanup(p: FlowKitPlugin): CleanupPlan {
	const s = p.settings;
	const roots = new Set<string>();
	for (const g of s.routing.groups) {
		roots.add(g.defaultFolder);
		Object.values(g.routes).forEach((f) => roots.add(f));
	}
	const inRoots = (path: string) => [...roots].some((r) => r && (path === r || path.startsWith(r + "/")));
	const files = p.app.vault.getFiles().filter((f) => {
		if (!inRoots(f.path) || (!!s.dirs.home && f.path.startsWith(s.dirs.home + "/"))) return false;
		if (!SAMPLE_FILE.test(f.name)) return false;
		// README only when it is the FLO.W sample one at the top of a routed folder
		if (f.name === "README.md") return roots.has(parentPath(f.path));
		return true;
	});
	const doomed = new Set(files.map((f) => f.path));

	// note-type folders the user no longer routes to, when nothing of their own is inside
	const noteGroup = s.routing.groups.find((g) => g.kind === "Note");
	const keep = new Set(["Idea", "Log", "Ref"]);
	const folders: TFolder[] = [];
	const dropRoutes: string[] = [];
	if (noteGroup) {
		const base = noteGroup.defaultFolder;
		const parent = p.app.vault.getAbstractFileByPath(base);
		if (parent instanceof TFolder) {
			for (const child of parent.children) {
				if (!(child instanceof TFolder) || keep.has(child.name)) continue;
				const own = allFiles(child).filter((f) => !doomed.has(f.path));
				if (own.length) continue; // user has real notes there — leave it alone
				folders.push(child);
				if (noteGroup.routes[child.name] != null) dropRoutes.push(child.name);
			}
		}
		for (const [value, folder] of Object.entries(noteGroup.routes)) {
			if (keep.has(value) || dropRoutes.includes(value)) continue;
			if (!p.app.vault.getAbstractFileByPath(folder)) dropRoutes.push(value);
		}
	}
	const inDoomedFolder = (f: TFile) => folders.some((d) => f.path.startsWith(d.path + "/"));
	return { files: files.filter((f) => !inDoomedFolder(f)), folders, dropRoutes };
}

function allFiles(folder: TFolder): TFile[] {
	const out: TFile[] = [];
	for (const c of folder.children) {
		if (c instanceof TFile) out.push(c);
		else if (c instanceof TFolder) out.push(...allFiles(c));
	}
	return out;
}

export class CleanupModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		const plan = planCleanup(this.p);
		contentEl.createDiv({ cls: "fk-modal-title", text: "清理出厂示例" });
		const total = plan.files.length + plan.folders.length;
		if (!total && !plan.dropRoutes.length) {
			contentEl.createEl("p", { cls: "fk-muted", text: "没有需要清理的示例文件，已经很干净了 ✨" });
			return;
		}
		contentEl.createEl("p", { cls: "fk-muted", text: "以下内容会移到回收站（可以恢复）。你自己写的笔记不会被动到：含有你自己文件的文件夹会自动跳过。" });
		const list = contentEl.createDiv("fk-cleanup-list");
		for (const f of plan.folders) list.createDiv({ cls: "fk-cleanup-row", text: `📁 ${f.path}/（整个文件夹）` });
		for (const f of plan.files) list.createDiv({ cls: "fk-cleanup-row", text: `📄 ${f.path}` });
		if (plan.dropRoutes.length)
			contentEl.createEl("p", { cls: "fk-small fk-muted", text: `同时从「笔记类型」路由里移除：${plan.dropRoutes.join("、")}，避免文件夹被重新创建。` });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createSpan({ cls: "fk-muted", text: `共 ${total} 项` });
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "移到回收站", cls: "mod-warning" });
		ok.onclick = async () => {
			ok.disabled = true;
			let n = 0;
			for (const f of [...plan.files, ...plan.folders]) {
				try {
					await this.p.app.fileManager.trashFile(f);
					n++;
				} catch (e) {
					console.error("FlowKit cleanup", f.path, e);
				}
			}
			const g = this.p.settings.routing.groups.find((x) => x.kind === "Note");
			if (g) for (const v of plan.dropRoutes) delete g.routes[v];
			await this.p.saveSettings();
			new Notice(`已清理 ${n} 项`);
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

/* ================= flatten notes (one folder, by time) ================= */

export interface FlattenPlan {
	toNotes: TFile[];
	toInfo: TFile[];
	trash: TFile[];
	stripType: TFile[];
	folders: TFolder[];
}

export function planFlatten(p: FlowKitPlugin): FlattenPlan {
	const root = p.settings.dirs.note;
	const plan: FlattenPlan = { toNotes: [], toInfo: [], trash: [], stripType: [], folders: [] };
	const top = p.app.vault.getAbstractFileByPath(root);
	if (!(top instanceof TFolder)) return plan;
	const walk = (f: TFolder) => {
		for (const c of f.children) {
			if (c instanceof TFolder) {
				plan.folders.push(c);
				walk(c);
				continue;
			}
			if (!(c instanceof TFile)) continue;
			const nested = c.parent?.path !== root;
			if (SAMPLE_FILE.test(c.name)) {
				plan.trash.push(c);
				continue;
			}
			if (c.extension !== "md") {
				if (nested) plan.toNotes.push(c);
				continue;
			}
			const front = fm(p.app, c);
			const legacy = asArray(front["笔记类型"]);
			if (fileKind(p.app, p.settings, c) === "Note" && legacy.includes("Ref")) plan.toInfo.push(c);
			else if (nested) plan.toNotes.push(c);
			else if ("笔记类型" in front) plan.stripType.push(c);
		}
	};
	walk(top);
	plan.folders.reverse(); // deepest first
	return plan;
}

export class FlattenModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		const plan = planFlatten(this.p);
		const s = this.p.settings;
		contentEl.createDiv({ cls: "fk-modal-title", text: "整理笔记：全部按时间放进一个文件夹" });
		const ul = contentEl.createEl("ul", { cls: "fk-small" });
		ul.createEl("li", { text: `${plan.toNotes.length} 篇笔记从子文件夹移到「${s.dirs.note}/」` });
		ul.createEl("li", { text: `${plan.toInfo.length} 篇 Ref 笔记转为「信息」，移到「${s.dirs.info}/」，关联领域保留` });
		ul.createEl("li", { text: `去掉所有笔记的「笔记类型」属性；${plan.trash.length} 个示例文件移到回收站` });
		ul.createEl("li", { text: `日笔记、交易复盘、周月笔记以后直接建在「${s.dirs.note}/」` });
		ul.createEl("li", { text: `重写「${s.dirs.home}/笔记总览.base」：全部 / 想法 / 日记 / 交易复盘 四个视图` });
		ul.createEl("li", { text: `删除清空后的子文件夹（还有别的文件的不删）` });
		contentEl.createEl("p", { cls: "fk-muted fk-small", text: "文件移动时 Obsidian 会自动更新所有链接。建议先确认库已备份或是测试库。" });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "开始整理", cls: "mod-cta" });
		ok.onclick = async () => {
			ok.disabled = true;
			ok.setText("整理中…");
			const done = await flattenNotes(this.p, plan);
			new Notice(`整理完成：移动 ${done.moved} 篇，转为信息 ${done.info} 篇`);
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

export async function flattenNotes(p: FlowKitPlugin, plan: FlattenPlan) {
	const s = p.settings;
	const root = s.dirs.note;
	// 1. settings first so the router does not fight the moves
	s.routing.groups = s.routing.groups.filter((g) => g.kind !== "Note");
	s.capture.dailyFolder = root;
	await p.saveSettings();

	const strip = async (f: TFile) => p.app.fileManager.processFrontMatter(f, (x) => delete x["笔记类型"]);
	let moved = 0, info = 0;
	for (const f of plan.toInfo) {
		try {
			await p.app.fileManager.processFrontMatter(f, (x) => {
				x[s.typeProperty] = [kindValue(s, "Info")];
				const rel = [...asArray(x["关联"]), ...asArray(x["关联领域"])];
				if (rel.length) x["关联"] = [...new Set(rel)];
				delete x["关联领域"];
				delete x["笔记类型"];
			});
			await ensureFolder(p.app, s.dirs.info);
			await p.app.fileManager.renameFile(f, await uniquePath(p.app, s.dirs.info, f.basename));
			info++;
		} catch (e) {
			console.error("FlowKit flatten → info", f.path, e);
		}
	}
	for (const f of plan.toNotes) {
		try {
			if (f.extension === "md") await strip(f);
			await p.app.fileManager.renameFile(f, await uniquePath(p.app, root, f.basename, f.extension));
			moved++;
		} catch (e) {
			console.error("FlowKit flatten", f.path, e);
		}
	}
	for (const f of plan.stripType) await strip(f).catch(() => undefined);
	for (const f of plan.trash) await p.app.fileManager.trashFile(f).catch(() => undefined);
	for (const d of plan.folders) {
		const cur = p.app.vault.getAbstractFileByPath(d.path);
		if (cur instanceof TFolder && cur.children.length === 0) await p.app.fileManager.trashFile(cur).catch(() => undefined);
	}
	await writeFile(p.app, homeFile(s, `笔记总览.base`), notesOverviewBase(s), true);
	return { moved, info };
}

/* ================= simplify: flat projects & info, routing off ================= */

const STATUS_DIRS = ["待处理", "已完成"];

export function planSimplify(p: FlowKitPlugin) {
	const s = p.settings;
	const moves: { file: TFile; to: string }[] = [];
	const trash: TFile[] = [];
	const folders: TFolder[] = [];
	for (const root of [s.dirs.project, s.dirs.info, s.dirs.task]) {
		for (const sub of STATUS_DIRS) {
			const f = p.app.vault.getAbstractFileByPath(normalizePath(`${root}/${sub}`));
			if (!(f instanceof TFolder)) continue;
			folders.push(f);
			for (const c of allFiles(f)) {
				if (SAMPLE_FILE.test(c.name)) trash.push(c);
				else if (root !== s.dirs.task) moves.push({ file: c, to: root });
			}
		}
		const top = p.app.vault.getAbstractFileByPath(root);
		if (top instanceof TFolder)
			for (const c of top.children) if (c instanceof TFile && /^全部 .+\.base$/.test(c.name)) trash.push(c);
	}
	const taskBase = p.app.vault.getAbstractFileByPath(homeFile(s, `任务总览.base`));
	if (taskBase instanceof TFile) trash.push(taskBase);
	return { moves, trash, folders };
}

export class SimplifyModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		const s = this.p.settings;
		const plan = planSimplify(this.p);
		contentEl.createDiv({ cls: "fk-modal-title", text: "简化文件夹结构" });
		const ul = contentEl.createEl("ul", { cls: "fk-small" });
		const proj = plan.moves.filter((m) => m.to === s.dirs.project).length;
		const info = plan.moves.length - proj;
		ul.createEl("li", { text: `${proj} 个项目从「待处理 / 已完成」移回「${s.dirs.project}/」平铺；${info} 条信息移回「${s.dirs.info}/」` });
		ul.createEl("li", { text: "关闭自动路由：以后改 Status 不再挪文件；「完成时间」照常自动记录" });
		ul.createEl("li", { text: `删除「${s.dirs.home}/任务总览.base」和各文件夹里重复的「全部 XX.base」（${plan.trash.length} 个）` });
		ul.createEl("li", { text: `重写「${s.dirs.home}/项目总览.base」：进行中 / 按领域分组 / 已完成 / 全部` });
		ul.createEl("li", { text: "删除清空后的「待处理」「已完成」文件夹" });
		contentEl.createEl("p", { cls: "fk-muted fk-small", text: "文件移动时 Obsidian 会自动更新链接；删除的文件进回收站。" });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: "开始", cls: "mod-cta" });
		ok.onclick = async () => {
			ok.disabled = true;
			ok.setText("处理中…");
			s.routing.enabled = false;
			await this.p.saveSettings();
			let n = 0;
			for (const m of plan.moves) {
				try {
					await this.p.app.fileManager.renameFile(m.file, await uniquePath(this.p.app, m.to, m.file.basename, m.file.extension));
					n++;
				} catch (e) {
					console.error("FlowKit simplify", m.file.path, e);
				}
			}
			for (const f of plan.trash) await this.p.app.fileManager.trashFile(f).catch(() => undefined);
			for (const d of plan.folders) {
				const cur = this.p.app.vault.getAbstractFileByPath(d.path);
				if (cur instanceof TFolder && allFiles(cur).length === 0) await this.p.app.fileManager.trashFile(cur).catch(() => undefined);
			}
			const tdir = this.p.app.vault.getAbstractFileByPath(s.dirs.task);
			if (tdir instanceof TFolder && allFiles(tdir).length === 0) await this.p.app.fileManager.trashFile(tdir).catch(() => undefined);
			await writeFile(this.p.app, homeFile(s, `项目总览.base`), projectsOverviewBase(s), true);
			new Notice(`完成：移动 ${n} 个文件，自动路由已关闭`);
			this.close();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

/* ================= one-off tidy: interview material, duplicate area, empty bases ================= */

interface TidyItem {
	target: TFile | TFolder;
	why: string;
}

async function isBlankArea(p: FlowKitPlugin, folder: TFolder): Promise<boolean> {
	const files = allFiles(folder);
	if (files.length !== 1 || files[0].extension !== "md") return false;
	return isBlankFile(p, files[0]);
}

/** only frontmatter, headings, callouts, empty bullets / numbers and base blocks — nothing the user wrote */
export async function isBlankFile(p: FlowKitPlugin, file: TFile): Promise<boolean> {
	const body = (await p.app.vault.cachedRead(file))
		.replace(/^---[\s\S]*?\n---\s*\n?/, "")
		.replace(/```[\s\S]*?```/g, "")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !/^#{1,6}\s/.test(l) && !l.startsWith(">") && !/^(\d+\.|[-*+])\s*(\[.\]\s*)?$/.test(l) && !/^[-*+]\s*[^：:\s]{1,10}[：:]\s*$/.test(l))
		.join("");
	return body.length === 0;
}

export function planAreaFlatten(p: FlowKitPlugin): TFile[] {
	if (p.settings.layout === "area-folders") return [];
	const root = p.app.vault.getAbstractFileByPath(normalizePath(p.settings.dirs.area));
	if (!(root instanceof TFolder)) return [];
	const out: TFile[] = [];
	for (const c of root.children) {
		if (!(c instanceof TFolder) || c.children.length !== 1) continue;
		const only = c.children[0];
		if (only instanceof TFile && only.extension === "md" && only.basename === c.name && !p.app.vault.getAbstractFileByPath(`${root.path}/${only.name}`)) out.push(only);
	}
	return out;
}

export async function planTidy(p: FlowKitPlugin): Promise<{ items: TidyItem[]; kept: string[] }> {
	const s = p.settings;
	const items: TidyItem[] = [];
	const kept: string[] = [];
	const get = (path: string) => p.app.vault.getAbstractFileByPath(normalizePath(path));
	for (const [path, why] of [
		[`${s.dirs.info}/面试准备`, "面试资料，留在 Notion"],
		[`${s.dirs.tool}/附件/notion`, "面试题附件，留在 Notion"],
	] as const) {
		const f = get(path);
		if (f instanceof TFolder) items.push({ target: f, why: `${why}（${allFiles(f).length} 个文件）` });
	}
	for (const f of p.app.vault.getMarkdownFiles())
		if (/^Notion 迁移报告/.test(f.basename)) items.push({ target: f, why: "迁移报告，看过即可删" });

	// leftovers of the original FLO.W plugin
	const ai = get(`${s.dirs.tool}/插件/AI`);
	if (ai instanceof TFolder) items.push({ target: ai, why: "原版给 AI 助手的旧规则说明，已经和现在的结构不符" });
	const core = get(`${s.dirs.tool}/插件/FLO.W Core`);
	if (core instanceof TFolder) {
		const enabled: Set<string> | undefined = (p.app as any).plugins?.enabledPlugins;
		if (s.templateFolder === core.path || s.templateFolder.startsWith(core.path + "/"))
			kept.push(`${core.path}（FlowKit 当前正在用它里面的模板，先在设置 → 基础里把模板文件夹改成 工具/FlowKit/模板）`);
		else if (enabled?.has("flow-core")) kept.push(`${core.path}（原版插件还开着，关掉后再清理）`);
		else items.push({ target: core, why: "原版插件的模板和配置，FlowKit 不用" });
	}
	const plugDir = get(`${s.dirs.tool}/插件`);
	const willEmpty = plugDir instanceof TFolder && plugDir.children.every((c) => items.some((i) => i.target === c));
	if (plugDir instanceof TFolder && willEmpty) items.push({ target: plugDir, why: "清空后的空文件夹" });
	const taskTpl = get(`${s.templateFolder}/对象默认模板/任务.md`);
	if (taskTpl instanceof TFile) items.push({ target: taskTpl, why: "已经不用任务" });

	// duplicate area: 投资 next to 投资交易
	const dup = s.dirs.area ? get(`${s.dirs.area}/投资`) : null;
	if (dup instanceof TFolder && get(`${s.dirs.area}/投资交易`)) {
		if (await isBlankArea(p, dup)) items.push({ target: dup, why: "和「投资交易」重复，里面没写内容" });
		else kept.push(`${dup.path}（里面有你写的内容，没删；需要的话手动合并到「投资交易」）`);
	}
	const dupFile = get(`${s.dirs.area}/投资.md`);
	if (dupFile instanceof TFile && get(`${s.dirs.area}/投资交易`)) kept.push(`${dupFile.path}（请手动确认后删除）`);

	// test notes: short or "测试" names with nothing written inside
	for (const f of p.app.vault.getMarkdownFiles()) {
		if (isExcluded(s, f.path) || inAreaFolder(p, f.path) || (s.dirs.area && f.path.startsWith(s.dirs.area + "/"))) continue;
		const short = /^\d{8}\s*-\s*\S{1,3}$/.test(f.basename);
		if ((short || /测试|test/i.test(f.basename)) && (await isBlankFile(p, f))) items.push({ target: f, why: "测试时建的，里面没内容" });
	}

	// inbox leftovers
	const inbox = get(s.dirs.inbox);
	if (inbox instanceof TFolder) {
		for (const c of inbox.children) {
			if (!(c instanceof TFile)) continue;
			if (c.extension === "base" && /^未命名( \d+)?$/.test(c.basename) && c.stat.size < 600) items.push({ target: c, why: "空的 Base" });
			else if (c.extension === "md" && /信息测试/.test(c.basename) && !items.some((i) => i.target === c)) items.push({ target: c, why: "测试时建的" });
		}
	}
	return { items, kept };
}

export class TidyModal extends Modal {
	constructor(private p: FlowKitPlugin) {
		super(p.app);
	}
	async onOpen() {
		this.modalEl.addClass("fk-modal", "fk-modal-wide");
		const { contentEl } = this;
		contentEl.createDiv({ cls: "fk-modal-title", text: "清理杂项" });
		const { items, kept } = await planTidy(this.p);
		const doomed = new Set(items.map((i) => i.target.path));
		const areas = planAreaFlatten(this.p).filter((f) => !doomed.has(f.parent?.path ?? ""));
		const infoPlan = planInfoFlatten(this.p);
		infoPlan.moves = infoPlan.moves.filter((m) => ![...doomed].some((d) => m.file.path === d || m.file.path.startsWith(d + "/")));
		const infoWork = infoPlan.moves.length + infoPlan.relink.length + infoPlan.sources.length > 0;
		const needSimplify = [`${this.p.settings.dirs.project}/待处理`, `${this.p.settings.dirs.project}/已完成`].some((x) => this.p.app.vault.getAbstractFileByPath(x));
		if (!items.length && !needSimplify && !areas.length && !infoWork) {
			contentEl.createEl("p", { cls: "fk-muted", text: "没有需要清理的东西了 ✨" });
			for (const k of kept) contentEl.createEl("p", { cls: "fk-small fk-muted", text: `保留：${k}` });
			return;
		}
		contentEl.createEl("p", { cls: "fk-muted fk-small", text: "以下内容会移到回收站（可以恢复）：" });
		const list = contentEl.createDiv("fk-cleanup-list");
		for (const it of items) list.createDiv({ cls: "fk-cleanup-row", text: `${it.target instanceof TFolder ? "📁" : "📄"} ${it.target.path}  —  ${it.why}` });
		for (const k of kept) contentEl.createEl("p", { cls: "fk-small fk-muted", text: `保留：${k}` });
		if (infoWork)
			contentEl.createEl("p", { cls: "fk-small", text: `信息平铺：${infoPlan.moves.length} 条从子文件夹移到「${this.p.settings.dirs.info}/」，有来源的文件名前加上来源；建好来源页：${infoPlan.sources.join("、") || "无"}；信息总览加上「按来源分组」` });
		if (areas.length) contentEl.createEl("p", { cls: "fk-small", text: `领域去掉一层文件夹：${areas.map((a) => a.basename).join("、")} 移到「${this.p.settings.dirs.area}/」下（链接不受影响）` });
		if (needSimplify) contentEl.createEl("p", { cls: "fk-small", text: "清理完会接着打开「简化文件夹结构」，把项目的「待处理 / 已完成」也收拾掉。" });
		const foot = contentEl.createDiv("fk-modal-foot");
		foot.createSpan({ cls: "fk-muted", text: `共 ${items.length} 项` });
		foot.createEl("button", { text: "取消" }).onclick = () => this.close();
		const ok = foot.createEl("button", { text: items.length || areas.length || infoWork ? "开始清理" : "下一步", cls: "mod-warning" });
		ok.onclick = async () => {
			ok.disabled = true;
			ok.setText("处理中…");
			let n = 0;
			for (const it of items) {
				try {
					await this.p.app.fileManager.trashFile(it.target);
					n++;
				} catch (e) {
					console.error("FlowKit tidy", it.target.path, e);
				}
			}
			for (const a of areas) {
				try {
					const folderPath = a.parent?.path;
					await this.p.app.fileManager.renameFile(a, normalizePath(`${this.p.settings.dirs.area}/${a.name}`));
					const old = folderPath ? this.p.app.vault.getAbstractFileByPath(folderPath) : null;
					if (old instanceof TFolder && old.children.length === 0) await this.p.app.fileManager.trashFile(old);
					n++;
				} catch (e) {
					console.error("FlowKit area flatten", a.path, e);
				}
			}
			if (infoWork) {
				n += await runInfoFlatten(this.p, infoPlan);
				await writeFile(this.p.app, homeFile(this.p.settings, `信息总览.base`), infoOverviewBase(this.p.settings), true);
			}
			if (n) new Notice(`已处理 ${n} 项`);
			this.close();
			if (needSimplify) new SimplifyModal(this.p).open();
		};
	}
	onClose() {
		this.contentEl.empty();
	}
}

/* ================= move templates into one flat folder ================= */

const NEW_TEMPLATE_DIR = "工具/模板";
const OLD_TEMPLATE_NAMES: Record<string, string | null> = {
	"对象默认模板/笔记.md": "笔记模板.md",
	"对象默认模板/项目.md": "项目模板.md",
	"对象默认模板/信息.md": "信息模板.md",
	"对象默认模板/任务.md": null, // tasks are gone
	"领域/领域本体.md": "领域模板.md",
	"周期笔记模板/日笔记模板.md": "日笔记模板.md",
	"周期笔记模板/周笔记模板.md": "周笔记模板.md",
	"周期笔记模板/月笔记模板.md": "月笔记模板.md",
	"周期笔记模板/季笔记模板.md": "季笔记模板.md",
	"周期笔记模板/年笔记模板.md": "年笔记模板.md",
	"周期笔记模板/交易复盘模板.md": "交易复盘模板.md",
};

/** one-time: 工具/FlowKit/模板/对象默认模板/笔记.md … → 工具/模板/笔记模板.md …  Returns files moved. */
/**
 * Follow the template folder when you moved it (工具/模板 → 附件/模板): find 日笔记模板.md and use its
 * folder. When there is none, the built-in templates are used and nothing is created.
 */
export async function findTemplateFolder(p: FlowKitPlugin): Promise<string | null> {
	const s = p.settings;
	if (p.app.vault.getAbstractFileByPath(normalizePath(s.templateFolder)) instanceof TFolder) return null;
	const marker = p.app.vault.getMarkdownFiles().find((f) => f.basename === "日笔记模板" && !f.path.startsWith(".trash/"));
	const dir = marker?.parent?.path;
	if (!dir || dir === "/" || dir === s.templateFolder) return null;
	s.templateFolder = dir;
	await p.saveSettings();
	return dir;
}

export async function flattenTemplates(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	const oldRoot = s.templateFolder;
	if (oldRoot === NEW_TEMPLATE_DIR) return 0;
	const root = p.app.vault.getAbstractFileByPath(normalizePath(oldRoot));
	// a folder you moved or deleted: leave it (findTemplateFolder follows a move)
	if (!(root instanceof TFolder)) return 0;
	if (!/(^|\/)FLO\.W|模板\/(对象|周期)/.test(oldRoot) && !Object.keys(OLD_TEMPLATE_NAMES).some((rel) => p.app.vault.getAbstractFileByPath(normalizePath(`${oldRoot}/${rel}`)))) return 0;
	await ensureFolder(p.app, NEW_TEMPLATE_DIR);
	let n = 0;
	for (const [rel, name] of Object.entries(OLD_TEMPLATE_NAMES)) {
		const f = p.app.vault.getAbstractFileByPath(normalizePath(`${oldRoot}/${rel}`));
		if (!(f instanceof TFile)) continue;
		try {
			if (!name) await p.app.fileManager.trashFile(f);
			else if (!p.app.vault.getAbstractFileByPath(`${NEW_TEMPLATE_DIR}/${name}`)) {
				await p.app.fileManager.renameFile(f, `${NEW_TEMPLATE_DIR}/${name}`);
				n++;
			}
		} catch (e) {
			console.error("FlowKit template move", f.path, e);
		}
	}
	// any other template the user added: keep it, flat, with its own name
	for (const f of allFiles(root)) {
		try {
			await p.app.fileManager.renameFile(f, await uniquePath(p.app, NEW_TEMPLATE_DIR, f.basename, f.extension));
			n++;
		} catch (e) {
			console.error("FlowKit template move", f.path, e);
		}
	}
	s.templateFolder = NEW_TEMPLATE_DIR;
	await p.saveSettings();
	// remove the emptied folders (…/模板 and its parent like 工具/FlowKit if empty)
	const sweep = async (path: string) => {
		const d = p.app.vault.getAbstractFileByPath(path);
		if (d instanceof TFolder && allFiles(d).length === 0) await p.app.fileManager.trashFile(d).catch(() => undefined);
	};
	await sweep(normalizePath(oldRoot));
	const parent = parentPath(normalizePath(oldRoot));
	if (parent && parent !== s.dirs.tool) await sweep(parent);
	return n;
}

/* ================= one-time upgrade of generated home bases ================= */

/** rewrite 笔记总览 if it is our older generated version; drop the separate 交易复盘.base. Returns a message or "". */
/**
 * Replace every generated table on an area page (base blocks that look at this.file, with or
 * without a heading) by the single combined one. Text the user wrote is left alone.
 */
/** 主页/ held only 顶层设计 and 总览: put them at the vault root and drop the folder */
export async function flattenHome(p: FlowKitPlugin): Promise<string> {
	if (centralHome(p.settings)) return "";
	const s = p.settings;
	if (!s.dirs.home) return "";
	const dir = p.app.vault.getAbstractFileByPath(normalizePath(s.dirs.home));
	const old = s.dirs.home;
	let moved = 0;
	if (dir instanceof TFolder) {
		for (const c of [...dir.children]) {
			if (!(c instanceof TFile)) continue;
			if (p.app.vault.getAbstractFileByPath(c.name)) continue; // name taken at the root: leave it
			await p.app.fileManager.renameFile(c, c.name);
			moved++;
		}
		if (!dir.children.length) await p.app.fileManager.trashFile(dir);
	}
	s.dirs.home = "";
	if (s.startupPath?.startsWith(`${old}/`)) s.startupPath = s.startupPath.slice(old.length + 1);
	await p.saveSettings();
	return moved ? `「${old}」里的 ${moved} 个文件挪到了最外层` : "";
}

/** the area page trade reviews belong to: 投资, or the first area whose name mentions 投资 / 交易 */
export function tradeArea(p: FlowKitPlugin): TFile | null {
	const areas = filesOfKind(p, ["Area"]);
	return areas.find((f) => f.basename === "投资") ?? areas.find((f) => /投资|交易/.test(f.basename)) ?? null;
}

/** 总览 is gone: its only unique part, the trade-review table, moves to the 投资 page */
export async function dropOverview(p: FlowKitPlugin): Promise<string> {
	if (centralHome(p.settings)) return "";
	const s = p.settings;
	if ((s.done ?? []).includes("drop-overview")) return "";
	const msgs: string[] = [];
	const area = tradeArea(p);
	if (area) {
		const t = await p.app.vault.read(area);
		if (!t.includes("name: 交易复盘")) {
			await p.app.vault.modify(area, `${t.replace(/\s*$/, "")}\n\n${tradeTableBlock().join("\n")}`);
			msgs.push(`「${area.basename}」页加上了交易复盘汇总表`);
		}
	}
	const base = p.app.vault.getAbstractFileByPath(homeFile(s, "总览.base"));
	if (base instanceof TFile && /name: 交易复盘/.test(await p.app.vault.read(base))) {
		await p.app.fileManager.trashFile(base);
		msgs.push("「总览」已删除");
	}
	(s.done ??= []).push("drop-overview");
	await p.saveSettings();
	return msgs.join("；");
}

/**
 * FlowKit's tables on area and source pages: show and sort by 日期 (when it was posted) instead of
 * the modified time (changes whenever anything touches the file) and the old 关联 column.
 */
export function dateColumns(t: string): string {
	return t.replace(/```base\n(?:(?!```)[\s\S])*?this\.file(?:(?!```)[\s\S])*?```/g, (b) => {
		if (!/name: (全部内容|按来源)/.test(b)) return b;
		return b
			.replace(/^(      - )file\.[mc]time$/gm, "$1日期")
			.replace(/^      - 关联\n/gm, "")
			.replace(/^(      - property: )(file\.[mc]time|file\.name)$/gm, "$1日期");
	});
}

export function mergeAreaTables(t: string, block: string): string {
	if (t.includes("name: 全部内容") && t.includes("file.inFolder(this.file.folder)")) {
		// 2.5.5 put a "### 这个领域的内容" heading above the table; the page title already says it
		let out = dateColumns(t.replace(/^### 这个领域的内容[ \t]*\n+(?=```base)/m, ""));
		if (!out.includes(SKIP_SOURCE_PAGES.trim())) out = out.replace(/^(    - '!file\.inFolder\("[^"]*"\)'\n)(    - or:\n        - file\.inFolder\(this\.file\.folder\))/m, `$1${SKIP_SOURCE_PAGES}\n$2`);
		// 资料 / 笔记 views, before 按来源
		if (!/^    name: 资料$/m.test(out)) out = out.replace(/^(  - type: table\n    name: 按来源)$/m, `${SPLIT_VIEWS.join("\n")}\n$1`);
		return out;
	}
	const GEN = /(?:^###[^\n]*\n+)?```base\n(?:(?!```)[\s\S])*?this\.file(?:(?!```)[\s\S])*?```[ \t]*\n?/gm;
	let first = true;
	const out = t.replace(GEN, () => {
		if (!first) return "";
		first = false;
		return `${block.trimEnd()}\n`;
	});
	if (first) return `${t.replace(/\s*$/, "")}\n\n${block.trimEnd()}\n`;
	return out.replace(/\n{3,}/g, "\n\n");
}

export async function upgradeHomeBases(p: FlowKitPlugin): Promise<string> {
	if (centralHome(p.settings)) return "";
	const s = p.settings;
	const msgs: string[] = [];
	// 笔记总览 + 信息总览 → one 总览 (renamed in place so links keep working)
	const oldNotes = p.app.vault.getAbstractFileByPath(homeFile(s, `笔记总览.base`));
	const oldInfo = p.app.vault.getAbstractFileByPath(homeFile(s, `信息总览.base`));
	const total = homeFile(s, `总览.base`);
	if ((oldNotes instanceof TFile || oldInfo instanceof TFile) && !p.app.vault.getAbstractFileByPath(total) && !(s.done ?? []).includes("drop-overview")) {
		const keep = oldNotes instanceof TFile ? oldNotes : (oldInfo as TFile);
		await p.app.fileManager.renameFile(keep, total);
		await p.app.vault.modify(keep, overviewBase(s));
		const other = oldNotes instanceof TFile && oldInfo instanceof TFile ? oldInfo : null;
		if (other && /name: (最近收藏|按来源分组)/.test(await p.app.vault.read(other))) await p.app.fileManager.trashFile(other);
		msgs.push("笔记总览和信息总览合成了一个「总览」");
	}
	const notes = p.app.vault.getAbstractFileByPath(homeFile(s, `笔记总览.base`));
	if (notes instanceof TFile) {
		const t = await p.app.vault.read(notes);
		if (t.includes("name: 交易复盘") && !t.includes("- 盈亏")) {
			await p.app.vault.modify(notes, notesOverviewBase(s));
			msgs.push("笔记总览的「交易复盘」视图加上了盈亏 / 仓位 / 情绪 / 犯错");
		}
	}
	const trade = p.app.vault.getAbstractFileByPath(homeFile(s, `交易复盘.base`));
	if (trade instanceof TFile) {
		const t = await p.app.vault.read(trade);
		if (t.includes('note["复盘类型"] == "交易"') && (t.match(/- type:/g) ?? []).length === 1) {
			await p.app.fileManager.trashFile(trade);
			msgs.push("删掉了重复的「交易复盘」表");
		}
	}
	const areas = p.app.vault.getAbstractFileByPath(homeFile(s, `领域总览.base`));
	if (areas instanceof TFile) {
		const t = await p.app.vault.read(areas);
		if (/"Area"/.test(t) && (t.match(/- type:/g) ?? []).length <= 3) {
			await p.app.fileManager.trashFile(areas);
			msgs.push("删掉了用不上的「领域总览」");
		}
	}
	// 顶层设计: back to one hand-written page with a section per area
	const topF = p.app.vault.getAbstractFileByPath(topDesignPath(p));
	if (topF instanceof TFile) {
		const t = await p.app.vault.read(topF);
		if (t.includes("name: 领域与愿景")) {
			let next: string;
			if (t.trim() === legacyTopDesignContent(s).trim()) next = topDesignContent(areaNames(p));
			else {
				// keep whatever was written, drop the two generated sections, add the area headings
				next = t
					.replace(/## 各领域的方向[\s\S]*?```base[\s\S]*?```\s*/, "")
					.replace(/## 正在推进[\s\S]*?```base[\s\S]*?```\s*/, "")
					.replace(/\s*$/, "\n");
				for (const n of areaNames(p)) if (!new RegExp(`^##\\s+${n}\\s*$`, "m").test(next)) next += `\n## ${n}\n\n- \n`;
			}
			await p.app.vault.modify(topF, next);
			msgs.push("顶层设计改成按领域手写的页面");
		}
	}
	// empty 愿景 property is no longer used
	for (const f of filesOfKind(p, ["Area"])) {
		const front = fm(p.app, f);
		if ("愿景" in front && (front["愿景"] == null || front["愿景"] === "")) await p.app.fileManager.processFrontMatter(f, (x) => delete x["愿景"]);
	}

	// area pages: one combined table instead of 项目 / 领域笔记 / 领域资料 (which repeated each other)
	let merged = 0;
	const areaTplFile = p.app.vault.getAbstractFileByPath(objectTemplatePath(p, "Area"));
	for (const f of [...filesOfKind(p, ["Area"]), ...(areaTplFile instanceof TFile ? [areaTplFile] : [])]) {
		const t = await p.app.vault.read(f);
		const next = mergeAreaTables(t, areaBase(s).join("\n"));
		if (next === t) continue;
		await p.app.vault.modify(f, next);
		if (f !== areaTplFile) merged++;
	}
	const noteTpl = p.app.vault.getAbstractFileByPath(objectTemplatePath(p, "Note"));
	if (noteTpl instanceof TFile) {
		const t = await p.app.vault.read(noteTpl);
		if (/^关联项目:[ \t]*$/m.test(t)) await p.app.vault.modify(noteTpl, t.replace(/^关联项目:[ \t]*\n/m, ""));
	}
	if (merged) msgs.push(`${merged} 个领域页的表格已更新`);

	// properties nobody fills in: 备注 (empty), Status / 创建日期 on area pages, Status on collected material
	if (!(s.done ?? []).includes("trim-properties")) {
		let trimmed = 0;
		const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.every((x) => x == null || x === ""));
		for (const f of p.app.vault.getMarkdownFiles()) {
			if (isExcluded(s, f.path)) continue;
			const kind = fileKind(p.app, s, f);
			if (!kind) continue;
			const front = fm(p.app, f);
			const drop: string[] = [];
			if ("备注" in front && blank(front["备注"])) drop.push("备注");
			if (kind === "Area") drop.push(...[s.statusProperty, "创建日期", "愿景"].filter((k) => k in front));
			if (kind === "Info" && s.statusProperty in front) drop.push(s.statusProperty);
			if (!drop.length) continue;
			await p.app.fileManager.processFrontMatter(f, (x) => drop.forEach((k) => delete x[k]));
			trimmed++;
		}
		for (const k of ["Area", "Note", "Info"] as ObjectKind[]) {
			const tf = p.app.vault.getAbstractFileByPath(objectTemplatePath(p, k));
			if (!(tf instanceof TFile)) continue;
			const t = await p.app.vault.read(tf);
			let next = t.replace(/^备注:[ \t]*\n/m, "");
			if (k === "Area") next = next.replace(new RegExp(`^${s.statusProperty}:\\n(?:  - .*\\n)*`, "m"), "").replace(/^创建日期:.*\n/m, "");
			if (k === "Info") next = next.replace(new RegExp(`^${s.statusProperty}:\\n(?:  - .*\\n)*`, "m"), "");
			if (next !== t) await p.app.vault.modify(tf, next);
		}
		(s.done ??= []).push("trim-properties");
		await p.saveSettings();
		if (trimmed) msgs.push(`${trimmed} 篇笔记去掉了用不到的属性（空的备注、领域页的 Status）`);
	}

	// area pages: drop the untouched "长期标准" prompt
	let cleaned = 0;
	for (const f of filesOfKind(p, ["Area"])) {
		const t = await p.app.vault.read(f);
		if (STANDARD_CALLOUT.test(t)) {
			await p.app.vault.modify(f, t.replace(STANDARD_CALLOUT, "\n").replace(/\n{3,}/g, "\n\n"));
			cleaned++;
		}
	}
	const areaTpl = p.app.vault.getAbstractFileByPath(objectTemplatePath(p, "Area"));
	if (areaTpl instanceof TFile) {
		const t = await p.app.vault.read(areaTpl);
		if (STANDARD_CALLOUT.test(t)) await p.app.vault.modify(areaTpl, t.replace(STANDARD_CALLOUT, "\n"));
	}
	if (cleaned) msgs.push(`${cleaned} 个领域页去掉了「长期标准」提示`);

	const tpl = p.app.vault.getAbstractFileByPath(objectTemplatePath(p, "Area"));
	if (tpl instanceof TFile) {
		const t = await p.app.vault.read(tpl);
		if (/"Info"/.test(t) && !t.includes("name: 按来源")) {
			await p.app.vault.modify(tpl, t.replace(/```base\n(?:(?!```)[\s\S])*?"Info"(?:(?!```)[\s\S])*?```/, areaInfoBase(s).join("\n")));
		}
	}
	return msgs.join("；");
}

export function areaNames(p: FlowKitPlugin): string[] {
	// an area is named by its folder (生意/生意总览.md → 生意)
	return filesOfKind(p, ["Area"])
		.map((f) => {
			const parts = f.path.split("/");
			if (libraryMode(p.settings)) return f.basename.replace(/总览$/, "");
			return parts.length === 2 && isFolderPageName(parts[0], f.basename) ? parts[0] : f.basename;
		})
		.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

/** add a "## 领域名" section to 顶层设计 when a new area appears */
/** which 顶层设计 section a file belongs to: its area folder, else its 关联 area, else 其他 */
function topSectionFor(p: FlowKitPlugin, file: TAbstractFile): string {
	const names = areaNames(p);
	const top = file.path.split("/")[0];
	if (names.includes(top) && file.path.includes("/")) return top;
	if (file instanceof TFile && file.extension === "md") {
		const front = fm(p.app, file);
		for (const v of [...asArray(front["领域"]), ...asArray(front["关联"]), ...asArray(front["关联领域"])]) {
			const n = String(v).replace(/^\[\[|\]\]$/g, "").split("|")[0].split("/").pop()!.trim();
			if (names.includes(n)) return n;
			if (names.includes(n.replace(/总览$/, ""))) return n.replace(/总览$/, "");
		}
	}
	return "其他";
}

/** put a link (notes) or an embed (images / pdf) to this file under its area in 顶层设计 */
export async function pinToTopDesign(p: FlowKitPlugin, file: TFile): Promise<void> {
	let page = p.app.vault.getAbstractFileByPath(topDesignPath(p));
	if (!(page instanceof TFile)) page = await writeFile(p.app, topDesignPath(p), topDesignContent(areaNames(p)));
	if (!(page instanceof TFile) || page.path === file.path) return;
	const section = topSectionFor(p, file);
	const link = p.app.fileManager.generateMarkdownLink(file, page.path);
	const line = file.extension === "md" ? `- ${link}` : link.startsWith("!") ? link : `!${link}`;
	let dup = false;
	await p.app.vault.process(page, (t) => {
		const lines = t.split("\n");
		let h = lines.findIndex((l) => new RegExp(`^##\\s+${section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`).test(l));
		if (h < 0) {
			while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
			lines.push("", `## ${section}`, "", "");
			h = lines.length - 3;
		}
		let end = lines.findIndex((l, i) => i > h && /^#{1,2}\s/.test(l));
		if (end < 0) end = lines.length;
		const body = lines.slice(h + 1, end);
		if (body.some((l) => l.includes(`[[${file.basename}`) || l.includes(file.name))) {
			dup = true;
			return t;
		}
		const blank = body.findIndex((l) => /^\s*-\s*$/.test(l));
		if (blank >= 0) lines[h + 1 + blank] = line;
		else {
			let at = end;
			while (at > h + 2 && !lines[at - 1].trim()) at--;
			lines.splice(at, 0, line);
		}
		return lines.join("\n");
	});
	new Notice(dup ? `「${file.basename}」已经在顶层设计的「${section}」里了` : `已加入顶层设计 ·「${section}」`);
}

export async function addAreaToTopDesign(p: FlowKitPlugin, name: string) {
	const f = p.app.vault.getAbstractFileByPath(topDesignPath(p));
	if (!(f instanceof TFile)) return;
	await p.app.vault.process(f, (t) => (new RegExp(`^##\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "m").test(t) ? t : `${t.replace(/\s*$/, "")}\n\n## ${name}\n\n- \n`));
}

export function topDesignPath(p: FlowKitPlugin): string {
	if (centralHome(p.settings)) return "顶层设计.md";
	return homeFile(p.settings, `顶层设计.md`);
}

export async function openTopDesign(p: FlowKitPlugin) {
	const path = topDesignPath(p);
	let f = p.app.vault.getAbstractFileByPath(path);
	if (!(f instanceof TFile)) f = await writeFile(p.app, path, topDesignContent(areaNames(p)));
	await p.app.workspace.getLeaf(false).openFile(f as TFile);
}

/** the old "长期标准" placeholder callout — removed only while it still holds the untouched prompt */
const STANDARD_CALLOUT = /\n?> \[!abstract\][^\n]*(?:长期标准|这个领域关心什么)[^\n]*\n> 一句话写下你希望在这里长期维持的(?:状态|标准)。[ \t]*\n?/;

/** one-off: rename the area 投资交易 → 投资 (links follow via fileManager), plus its 顶层设计 heading */
export async function renameInvestArea(p: FlowKitPlugin): Promise<string> {
	if (p.settings.done?.includes("rename-invest")) return "";
	const dir = p.settings.dirs.area;
	const v = p.app.vault;
	const from = v.getAbstractFileByPath(`${dir}/投资交易.md`);
	const to = v.getAbstractFileByPath(`${dir}/投资.md`);
	let msg = "";
	if (from instanceof TFile && !to) {
		await p.app.fileManager.renameFile(from, `${dir}/投资.md`);
		msg = "领域「投资交易」已改名为「投资」，相关链接已同步";
	}
	const top = v.getAbstractFileByPath(topDesignPath(p));
	if (top instanceof TFile) await v.process(top, (s) => s.replace(/^##[ \t]+投资交易[ \t]*$/m, "## 投资"));
	if (from instanceof TFile && to) msg = "「投资」和「投资交易」两个领域页都在，没自动改名，请手动合并";
	(p.settings.done ??= []).push("rename-invest");
	await p.saveSettings();
	return msg;
}
