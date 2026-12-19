import { App, TFile, TFolder, normalizePath, CachedMetadata } from "obsidian";
import { moment, Moment, MomentInput } from "./moment";
import type { FlowKitSettings, ObjectKind } from "./settings";
import { OBJECT_KINDS , kindFromValue } from "./settings";

export const DAY = 86_400_000;

export function m(d?: MomentInput) {
	return moment(d);
}

export function ymd(d: Date | number = new Date()): string {
	return moment(d).format("YYYY-MM-DD");
}

export function hm(d: Date | number = new Date()): string {
	return moment(d).format("HH:mm");
}

export function uid(prefix = "id"): string {
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function sanitizeFileName(name: string): string {
	return name
		.replace(/(\d)\s*[/:]\s*(\d)/g, (_m, a, b) => `${a}-${b}`) // 12/3 → 12-3, 18:00 → 18-00
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export function parentPath(path: string): string {
	const i = path.lastIndexOf("/");
	return i < 0 ? "" : path.slice(0, i);
}

export async function ensureFolder(app: App, path: string): Promise<void> {
	const p = normalizePath(path);
	if (!p || p === "/") return;
	const existing = app.vault.getAbstractFileByPath(p);
	if (existing instanceof TFolder) return;
	const parent = parentPath(p);
	if (parent) await ensureFolder(app, parent);
	try {
		await app.vault.createFolder(p);
	} catch {
		/* race: created meanwhile */
	}
}

export async function uniquePath(app: App, folder: string, base: string, ext = "md"): Promise<string> {
	const clean = sanitizeFileName(base) || "未命名";
	let candidate = normalizePath(folder ? `${folder}/${clean}.${ext}` : `${clean}.${ext}`);
	let n = 2;
	while (app.vault.getAbstractFileByPath(candidate)) {
		candidate = normalizePath(folder ? `${folder}/${clean} ${n}.${ext}` : `${clean} ${n}.${ext}`);
		n++;
	}
	return candidate;
}

export async function writeFile(app: App, path: string, content: string, overwrite = false): Promise<TFile> {
	const p = normalizePath(path);
	await ensureFolder(app, parentPath(p));
	const existing = app.vault.getAbstractFileByPath(p);
	if (existing instanceof TFile) {
		if (overwrite) await app.vault.modify(existing, content);
		return existing;
	}
	return app.vault.create(p, content);
}

export function asArray(v: unknown): string[] {
	if (v == null || v === "") return [];
	if (Array.isArray(v)) return v.filter((x) => x != null && x !== "").map((x) => String(x).trim());
	return [String(v).trim()];
}

export function fm(app: App, file: TFile): Record<string, any> {
	return app.metadataCache.getFileCache(file)?.frontmatter ?? {};
}

export function kindOf(settings: FlowKitSettings, cache: CachedMetadata | null | undefined): ObjectKind | null {
	const front = cache?.frontmatter;
	const raw = asArray(front?.[settings.typeProperty] ?? front?.["类型"] ?? front?.["FLO.W"]);
	for (let i = raw.length - 1; i >= 0; i--) {
		const k = kindFromValue(raw[i]) as ObjectKind | null;
		if (k && OBJECT_KINDS.includes(k)) return k;
	}
	return null;
}

/**
 * An area page by its place: 投资/投资.md — a root folder with a page of the same name
 * (not FlowKit's own folders such as 笔记 / 工具).
 */
/** 博主/: one page per person (达人MO.md, Mistery.md) — who they are and what you make of them */
export const BLOGGER_DIR = "博主";

/** a person's page in 博主/ (not the folder's own overview 博主.md / 博主总览.md) */
export function isBloggerPage(file: TFile): boolean {
	const parts = file.path.split("/");
	return file.extension === "md" && parts.length === 2 && parts[0] === BLOGGER_DIR && !isFolderPageName(BLOGGER_DIR, file.basename);
}

/** the page that stands for a folder: 投资/投资.md, or 生意/生意总览.md */
export function isFolderPageName(folder: string, basename: string): boolean {
	return basename === folder || basename === `${folder}总览`;
}

/** an area's page inside its root folder, whichever of the two names it uses */
export function areaPageIn(app: App, folder: string): TFile | null {
	const central = app.vault.getAbstractFileByPath(overviewPath(folder));
	if (central instanceof TFile) return central;
	for (const name of [folder, `${folder}总览`]) {
		const f = app.vault.getAbstractFileByPath(`${folder}/${name}.md`);
		if (f instanceof TFile) return f;
	}
	return null;
}

/** Single category is represented by the file's root folder. */
export function libraryMode(s: FlowKitSettings) {
	return s.layout === "area-folders" && s.dirs.area === "" && s.dirs.note === "其他" && s.dirs.info === "其他";
}

export function centralHome(s: FlowKitSettings) {
	return libraryMode(s) && s.dirs.home === "主页";
}

export function overviewPath(folder: string) {
	return "主页/" + folder + "总览." + (folder === "健康" ? "md" : "base");
}

export function libraryFiles(app: App, s: FlowKitSettings): TFile[] {
	return centralHome(s) ? app.vault.getFiles().filter(f => f.extension === "md" || isAreaByPlace(s,f)) : app.vault.getMarkdownFiles();
}

export function isAreaByPlace(settings: FlowKitSettings, file: TFile): boolean {
	if (settings.layout !== "area-folders" || settings.dirs.area !== "") return false;
	const parts = file.path.split("/");
	if (centralHome(settings)) {
		const folder = file.basename.replace(/总览$/, "");
		return !!folder && folder !== BLOGGER_DIR && folder !== "主页" && file.path === overviewPath(folder);
	}
	if (file.extension !== "md" || parts.length !== 2 || !isFolderPageName(parts[0], file.basename)) return false;
	const own = new Set([...Object.values(settings.dirs), ...settings.excludedFolders, settings.templateFolder.split("/")[0], BLOGGER_DIR].filter(Boolean));
	return (libraryMode(settings) && parts[0] === "其他") || !own.has(parts[0]);
}

function isAreaPage(app: App, settings: FlowKitSettings, page: TFile): boolean {
	return kindOf(settings, app.metadataCache.getFileCache(page)) === "Area" || (!kindOf(settings, app.metadataCache.getFileCache(page)) && isAreaByPlace(settings, page));
}

/**
 * A source page by its place: <area>/<name>/<name>.md — the folder note of a folder holding what
 * that source wrote (投资/Mistery/Mistery.md). A folder note whose folder is just a topic with
 * sub-notes (生意/营业执照/营业执照.md) is not a source: it is one only when it is marked 来源, or
 * something in its folder names it as 来源.
 */
export function isSourceByPlace(app: App, settings: FlowKitSettings, file: TFile): boolean {
	if (isBloggerPage(file)) return true;
	const parts = file.path.split("/");
	if (file.extension !== "md" || parts.length !== 3 || parts[1] !== file.basename) return false;
	const page = areaPageIn(app, parts[0]);
	if (!page || !isAreaPage(app, settings, page)) return false;
	const own = app.metadataCache.getFileCache(file)?.frontmatter;
	if (asArray(own?.[settings.typeProperty] ?? own?.["类型"]).some((v) => /^(来源|Source)$/i.test(String(v).trim()))) return true;
	const folder = app.vault.getAbstractFileByPath(`${parts[0]}/${parts[1]}`) as any;
	const name = file.basename;
	const files: TFile[] = Array.isArray(folder?.children) ? folder.children : app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(`${parts[0]}/${parts[1]}/`));
	return files.some((f) => {
		if (!(f instanceof TFile) || f === file || f.extension !== "md") return false;
		return asArray(app.metadataCache.getFileCache(f)?.frontmatter?.["来源"]).some((v) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim() === name);
	});
}

/** the source a page belongs to by its folder (投资/Mistery/x.md → Mistery), only for real source folders */
export function sourceFolderOf(app: App, settings: FlowKitSettings, file: TFile): string | null {
	const parts = file.path.split("/");
	if (parts.length < 3) return null;
	const page = app.vault.getAbstractFileByPath(`${parts[0]}/${parts[1]}/${parts[1]}.md`);
	if (page instanceof TFile && page !== file && isSourceByPlace(app, settings, page)) return parts[1];
	// a folder named after someone with a page in 博主/ (投资/Mistery/ ↔ 博主/Mistery.md)
	return parts[0] !== BLOGGER_DIR && app.vault.getAbstractFileByPath(`${BLOGGER_DIR}/${parts[1]}.md`) instanceof TFile ? parts[1] : null;
}

export function fileKind(app: App, settings: FlowKitSettings, file: TFile): ObjectKind | null {
	const cache = app.metadataCache.getFileCache(file);
	const k = kindOf(settings, cache);
	if (k) return k;
	if (file.extension !== "md") return isAreaByPlace(settings,file) ? "Area" : null;
	if (isAreaByPlace(settings, file)) return "Area";
	// plain notes carry no 类型: a note is any untyped page in 笔记/ or inside an area folder
	const parts = file.path.split("/");
	if (parts.length < 2) return null;
	if (libraryMode(settings)) {
		if (parts.length !== 2 || parts[0] === BLOGGER_DIR) return null;
		const index = areaPageIn(app, parts[0]);
		if (!index || index === file || !isAreaByPlace(settings, index)) return null;
		const front = cache?.frontmatter;
		const sources = asArray(front?.["来源"]);
		if (sources.includes("我")) return "Note";
		return sources.length || front?.["链接"] ? "Info" : "Note";
	}
	const note = settings.dirs.note;
	if (note && file.path.startsWith(`${note}/`)) return "Note";
	if (isSourceByPlace(app, settings, file)) return null;
	const page = areaPageIn(app, parts[0]);
	// collected material (it names who wrote it) vs. your own notes
	if (page instanceof TFile && page !== file && isAreaPage(app, settings, page)) return asArray(cache?.frontmatter?.["来源"]).length ? "Info" : "Note";
	return null;
}

export function isExcluded(settings: FlowKitSettings, path: string, extra: string[] = []): boolean {
	const folders = [...settings.excludedFolders, ...extra, ".trash"];
	return folders.some((f) => f && (path === f || path.startsWith(f + "/")));
}

export function statusOf(app: App, settings: FlowKitSettings, file: TFile): string {
	return asArray(fm(app, file)[settings.statusProperty])[0] ?? "";
}

/** Resolve [[links]] or plain strings in a frontmatter field to files */
export function linkedFiles(app: App, file: TFile, value: unknown): TFile[] {
	const out: TFile[] = [];
	for (const raw of asArray(value)) {
		const inner = raw.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
		if (!inner) continue;
		const dest = app.metadataCache.getFirstLinkpathDest(inner, file.path);
		if (dest) out.push(dest);
	}
	return out;
}

export function linkTo(app: App, target: TFile, from: string): string {
	return app.fileManager.generateMarkdownLink(target, from).replace(/^!/, "");
}

export function wikiLink(target: TFile): string {
	return `[[${target.extension === "base" ? target.name : target.basename}]]`;
}

export function parseDate(v: unknown): Date | null {
	if (v == null || v === "") return null;
	const s = String(Array.isArray(v) ? v[0] : v).trim();
	if (!s) return null;
	const mm = moment(s, ["YYYY-MM-DDTHH:mm:ss", "YYYY-MM-DDTHH:mm", "YYYY-MM-DD HH:mm", "YYYY-MM-DD", "YYYYMMDD"], true);
	if (mm.isValid()) return mm.toDate();
	const loose = moment(s);
	return loose.isValid() ? loose.toDate() : null;
}

export function hasTime(v: unknown): boolean {
	return /\d{1,2}:\d{2}/.test(String(v ?? ""));
}

export function startOfDay(d: Date | number = new Date()): Date {
	const x = new Date(d);
	x.setHours(0, 0, 0, 0);
	return x;
}

export function relativeDay(d: Date): string {
	const diff = Math.round((startOfDay(d).getTime() - startOfDay().getTime()) / DAY);
	if (diff === 0) return "今天";
	if (diff === 1) return "明天";
	if (diff === 2) return "后天";
	if (diff === -1) return "昨天";
	if (diff < 0) return `${-diff} 天前`;
	if (diff < 7) return `${diff} 天后`;
	return moment(d).format("M月D日");
}

export function countWords(text: string): number {
	const body = text.replace(/^---[\s\S]*?\n---\s*\n?/, "").replace(/```[\s\S]*?```/g, "");
	const cjk = (body.match(/[㐀-鿿豈-﫿]/g) ?? []).length;
	const latin = (body.replace(/[㐀-鿿豈-﫿]/g, " ").match(/[A-Za-z0-9_'’-]+/g) ?? []).length;
	return cjk + latin;
}

export function el<K extends keyof HTMLElementTagNameMap>(
	parent: HTMLElement,
	tag: K,
	cls?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const e = parent.createEl(tag, { cls });
	if (text != null) e.setText(text);
	return e;
}

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T {
	let t: number | undefined;
	return ((...args: any[]) => {
		window.clearTimeout(t);
		t = window.setTimeout(() => fn(...args), ms);
	}) as T;
}

const CN_DOW = ["日", "一", "二", "三", "四", "五", "六"];
export function cnDow(d: Date | number | { day(): number }): string {
	const n = typeof d === "object" && "day" in d ? d.day() : new Date(d as any).getDay();
	return CN_DOW[n];
}

/** MM-DD, plus HH:mm when the time is not midnight */
export function shortWhen(d: Date): string {
	const t = d.getHours() || d.getMinutes() ? ` ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` : "";
	return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}${t}`;
}

/** a file in the home folder, or at the vault root when the home folder is "" */
export function homeFile(s: { dirs: { home: string } }, name: string): string {
	return normalizePath(s.dirs.home ? `${s.dirs.home}/${name}` : name);
}
