import { attachmentDir } from "./localimages";
import { kindFromValue, kindValue } from "./settings";
import { areaOfSource, folderForMaterial } from "./areafolders";
import { FuzzySuggestModal, TFile, TFolder, normalizePath } from "obsidian";
import type FlowKitPlugin from "./main";
import { asArray, fm, isExcluded, sanitizeFileName, uniquePath, writeFile, ensureFolder, isSourceByPlace, BLOGGER_DIR } from "./utils";

/** a "source" = who/where information comes from (a person, a site, a book…) */
export const SOURCE_KIND = "Source";

export function isSourcePage(p: FlowKitPlugin, f: TFile): boolean {
	if (isSourceByPlace(p.app, p.settings, f)) return true;
	const front = fm(p.app, f);
	return asArray(front[p.settings.typeProperty] ?? front["类型"] ?? front["FLO.W"]).some((v) => kindFromValue(v) === SOURCE_KIND);
}

export function sourcePages(p: FlowKitPlugin): TFile[] {
	return p.app.vault.getMarkdownFiles().filter((f) => !isExcluded(p.settings, f.path) && isSourcePage(p, f));
}

/** plain name of the source(s) an info file points to */
export function sourceNames(p: FlowKitPlugin, f: TFile): string[] {
	return asArray(fm(p.app, f)["来源"])
		.map((v) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim())
		.filter((v) => v && !/^https?:\/\//.test(v));
}

export function sourceBlock(): string {
	return [
		"```base",
		"filters:",
		"  or:",
		"    - note[\"来源\"].contains(this.file.asLink())",
		"    - note[\"来源\"] == this.file.asLink()",
		"    - note[\"来源\"] == this.file.name",
		"views:",
		"  - type: table",
		"    name: 全部内容",
		"    order:",
		"      - file.name",
		"      - 日期",
		"    sort:",
		"      - property: 日期",
		"        direction: DESC",
		"```",
		"",
	].join("\n");
}

/**
 * A source page in its own folder (投资/Mistery/Mistery.md) needs no properties: the folder says it
 * is a source and which area it belongs to. Elsewhere it keeps just 类型 so it can be found.
 */
export function sourcePageContent(p: FlowKitPlugin, name: string, body = "", path = ""): string {
	const parts = path.split("/");
	const placed = parts.length === 3 && parts[1] === name;
	return [
		...(placed ? [""] : ["---", `${p.settings.typeProperty}:`, `  - ${kindValue(p.settings, SOURCE_KIND)}`, "---", ""]),
		sourceBlock(),
		body ? `### 原始目录\n\n${body.trim()}\n` : "",
	].join("\n");
}

/** find or create the page for a source; returns the file */
export async function ensureSource(p: FlowKitPlugin, name: string, body = ""): Promise<TFile> {
	const clean = sanitizeFileName(name);
	const existing = sourcePages(p).find((f) => f.basename === clean);
	if (existing) return existing;
	// a person's page lives in 博主/; what they wrote stays in the areas
	const dir = p.settings.layout === "area-folders" ? BLOGGER_DIR : p.settings.dirs.info;
	await ensureFolder(p.app, dir);
	const path = normalizePath(`${dir}/${clean}.md`);
	const at = p.app.vault.getAbstractFileByPath(path);
	if (at instanceof TFile) {
		// a page with that name exists but is not marked as a source: mark it
		await p.app.fileManager.processFrontMatter(at, (f) => (f[p.settings.typeProperty] = [kindValue(p.settings, SOURCE_KIND)]));
		return at;
	}
	return writeFile(p.app, path, dir === BLOGGER_DIR ? bloggerPageContent(p, clean, "") : sourcePageContent(p, clean, body, path));
}

/**
 * A person's page in 博主/: a few fields to compare people in the 博主 table (平台 · 可信度 · 定位),
 * their profile card when known, room for your own view, then everything of theirs in the vault.
 */
export function bloggerPageContent(p: FlowKitPlugin, name: string, card: string, platform = ""): string {
	return [
		"---",
		`平台: ${platform ? `"${platform}"` : ""}`.trimEnd(),
		"可信度:",
		"定位:",
		"---",
		...(card ? [card, ""] : []),
		"## 我的评价",
		"",
		"",
		"## 被我采用过的观点",
		"",
		"```flowkit-adopted",
		"```",
		"",
		"## 内容",
		"",
		sourceBlock(),
	].join("\n");
}

export class SourcePicker extends FuzzySuggestModal<string> {
	constructor(private p: FlowKitPlugin, private onPick: (name: string) => void) {
		super(p.app);
		this.setPlaceholder("选择来源，或输入新的来源名后回车");
	}
	getItems() {
		const q = this.inputEl.value.trim();
		const names = sourcePages(this.p).map((f) => f.basename).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
		return q && !names.includes(q) ? [`＋ 新来源：${q}`, ...names] : names;
	}
	getItemText(i: string) {
		return i;
	}
	onChooseItem(i: string) {
		this.onPick(i.replace(/^＋ 新来源：/, ""));
	}
}

/* ---------- flatten 信息/ and introduce source prefixes ---------- */

export interface InfoFlattenPlan {
	moves: { file: TFile; to: string }[];
	assets: { file: TFile; to: string }[];
	sources: string[];
	relink: TFile[];
	setSource: { file: TFile; name: string }[];
	folders: TFolder[];
}

/** folders the first Notion import used as a per-person container */
const SOURCE_CONTAINERS = new Set(["交易复盘资料"]);

const DATEISH = /^(\d{8}\s*-|\d{1,2}月\d{1,2}日)/;

export function planInfoFlatten(p: FlowKitPlugin): InfoFlattenPlan {
	const s = p.settings;
	const root = p.app.vault.getAbstractFileByPath(normalizePath(s.dirs.info));
	const plan: InfoFlattenPlan = { moves: [], assets: [], sources: [], relink: [], setSource: [], folders: [] };
	if (!(root instanceof TFolder)) return plan;
	const srcSet = new Set<string>();
	const taken = new Set(root.children.filter((c) => c instanceof TFile).map((c) => c.name));
	const handle = (c: TFile, nested: boolean) => {
		if (c.extension !== "md") {
			if (nested) plan.assets.push({ file: c, to: attachmentDir(p) });
			return;
		}
		let src = sourceNames(p, c)[0];
		if (!src && nested && c.parent && c.parent.parent && SOURCE_CONTAINERS.has(c.parent.parent.name)) {
			src = c.parent.name; // e.g. 交易复盘资料/Mistery/… → source "Mistery"
			plan.setSource.push({ file: c, name: src });
		}
		if (src) srcSet.add(src);
		if (asArray(fm(p.app, c)["来源"]).some((v) => v && !v.startsWith("[[") && !/^https?:/.test(v))) plan.relink.push(c);
		let base = c.basename;
		if (src && base !== src && !base.startsWith(src)) base = `${src} · ${base}`;
		if (!nested && base === c.basename) return; // already flat and correctly named
		if (!nested) taken.delete(c.name);
		let name = `${base}.md`;
		let n = 2;
		while (taken.has(name)) name = `${base} ${n++}.md`;
		taken.add(name);
		plan.moves.push({ file: c, to: `${root.path}/${name}` });
	};
	const visit = (f: TFolder) => {
		plan.folders.push(f);
		for (const c of f.children) {
			if (c instanceof TFolder) visit(c);
			else if (c instanceof TFile) handle(c, true);
		}
	};
	for (const c of [...root.children]) {
		if (c instanceof TFolder) visit(c);
		else if (c instanceof TFile) handle(c, false);
	}
	plan.sources = [...srcSet].filter((x) => !DATEISH.test(x));
	plan.folders.reverse();
	return plan;
}

export async function runInfoFlatten(p: FlowKitPlugin, plan: InfoFlattenPlan) {
	let moved = 0;
	for (const m of plan.moves) {
		try {
			if (m.file.path !== m.to) await p.app.fileManager.renameFile(m.file, m.to);
			moved++;
		} catch (e) {
			console.error("FlowKit info flatten", m.file.path, e);
		}
	}
	for (const a of plan.assets) {
		try {
			await p.app.fileManager.renameFile(a.file, await uniquePath(p.app, a.to, a.file.basename, a.file.extension));
		} catch (e) {
			console.error("FlowKit info asset", a.file.path, e);
		}
	}
	for (const name of plan.sources) {
		const page = p.app.vault.getAbstractFileByPath(normalizePath(`${p.settings.dirs.info}/${name}.md`));
		if (page instanceof TFile && !isSourcePage(p, page)) {
			// hub page with the source's name (e.g. the old Notion "Mistery" index) → turn it into the source page
			const old = await p.app.vault.read(page);
			const body = old.replace(/^---[\s\S]*?\n---\s*\n?/, "");
			await p.app.vault.modify(page, sourcePageContent(p, name, body, page.path));
		} else await ensureSource(p, name);
	}
	for (const { file, name } of plan.setSource) {
		await p.app.fileManager.processFrontMatter(file, (x) => (x["来源"] = [`[[${name}]]`]));
	}
	for (const f of plan.relink) {
		await p.app.fileManager.processFrontMatter(f, (x) => {
			x["来源"] = asArray(x["来源"]).map((v) => (v.startsWith("[[") || /^https?:/.test(v) ? v : `[[${v}]]`));
		});
	}
	for (const d of plan.folders) {
		const cur = p.app.vault.getAbstractFileByPath(d.path);
		if (cur instanceof TFolder && cur.children.length === 0) await p.app.fileManager.trashFile(cur).catch(() => undefined);
	}
	return moved;
}
