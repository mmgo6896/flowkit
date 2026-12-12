import { moment } from "./moment";
import { normalizePath, requestUrl, TAbstractFile, TFile, TFolder } from "obsidian";
import type FlowKitPlugin from "./main";
import { ensureFolder, sanitizeFileName } from "./utils";

/**
 * Pictures in chats and pasted posts are links to someone else's server: they break when the author
 * deletes a post, the site changes its addresses, or there is no network. This downloads them into
 * 工具/附件 (named after the source and the time, e.g. Mistery-1128-1211.jpg) and points the note at
 * the local copy instead.
 */

export const isRemote = (u: string) => /^https?:\/\//i.test(u);

/** 工具/附件, or 工具/附件/<who> so each source keeps its pictures together */
/** Obsidian's own 「附件默认存放路径」 when it names a fixed folder (not the vault root, not "next to the note") */
export function attachmentFolderSetting(p: FlowKitPlugin): string | null {
	const v = String((p.app.vault as any).getConfig?.("attachmentFolderPath") ?? "").trim();
	if (!v || v === "/" || v.startsWith(".")) return null;
	return normalizePath(v);
}

/**
 * When Obsidian has its own attachment folder, move what FlowKit put in 工具/附件 there (links in
 * notes follow), and remove the emptied folders.
 */
export async function moveToAttachmentFolder(p: FlowKitPlugin): Promise<number> {
	const target = attachmentFolderSetting(p);
	const old = normalizePath(`${p.settings.dirs.tool}/附件`);
	if (!target || target === old) return 0;
	const root = p.app.vault.getAbstractFileByPath(old);
	if (!(root instanceof TFolder)) return 0;
	let n = 0;
	const files = p.app.vault.getFiles().filter((f) => f.path.startsWith(`${old}/`));
	for (const f of files) {
		const dest = normalizePath(`${target}/${f.path.slice(old.length + 1)}`);
		if (p.app.vault.getAbstractFileByPath(dest)) continue;
		const dir = dest.split("/").slice(0, -1).join("/");
		if (dir && !p.app.vault.getAbstractFileByPath(dir)) await p.app.vault.createFolder(dir).catch(() => {});
		await p.app.fileManager.renameFile(f, dest);
		n++;
	}
	// remove folders left empty (deepest first); 工具 itself too if nothing else is in it
	const empty = (fo: TAbstractFile | null): fo is TFolder => fo instanceof TFolder && fo.children.length === 0;
	const dirs = [...new Set(files.map((f) => f.path.split("/").slice(0, -1).join("/")))].sort((a, b) => b.length - a.length);
	for (const d of [...dirs, old, p.settings.dirs.tool]) {
		const fo = p.app.vault.getAbstractFileByPath(d);
		if (empty(fo)) await p.app.vault.delete(fo, true).catch(() => {});
	}
	return n;
}

export function attachmentDir(p: FlowKitPlugin, who?: string): string {
	const base = attachmentFolderSetting(p) ?? `${p.settings.dirs.tool}/附件`;
	const sub = who ? sanitizeFileName(who) : "";
	return normalizePath(sub ? `${base}/${sub}` : base);
}

/** ask image CDNs for a jpeg (Substack serves .heic originals, which desktops cannot show) */
export function downloadUrl(u: string): string {
	const fetch = u.match(/substackcdn\.com\/image\/fetch\/[^/]+\/(.+)$/);
	if (fetch) return `https://substackcdn.com/image/fetch/f_jpg,q_auto:good,w_1456/${fetch[1]}`;
	if (/substack-post-media\.s3\.amazonaws\.com/.test(u)) return `https://substackcdn.com/image/fetch/f_jpg,q_auto:good,w_1456/${encodeURIComponent(u)}`;
	return u;
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };

/**
 * Download one picture; returns the vault path, or null when it cannot be fetched (it stays a link
 * and the next import tries again). `name` is the file name without extension.
 */
export async function saveImage(p: FlowKitPlugin, url: string, name: string, who?: string): Promise<string | null> {
	const dir = attachmentDir(p, who);
	try {
		const res = await requestUrl({ url: downloadUrl(url), method: "GET", throw: false });
		if (res.status >= 400 || !res.arrayBuffer?.byteLength) return null;
		const type = String(res.headers?.["content-type"] ?? res.headers?.["Content-Type"] ?? "").split(";")[0].trim().toLowerCase();
		if (type && !type.startsWith("image/")) return null;
		const ext = EXT[type] ?? (url.match(/\.(jpe?g|png|webp|gif)(?:$|[?%])/i)?.[1].toLowerCase().replace("jpeg", "jpg") ?? "jpg");
		await ensureFolder(p.app, dir);
		const base = sanitizeFileName(name) || "图片";
		let path = normalizePath(`${dir}/${base}.${ext}`);
		for (let i = 2; p.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${dir}/${base}-${i}.${ext}`);
		await p.app.vault.createBinary(path, res.arrayBuffer);
		return path;
	} catch {
		return null;
	}
}

/** run downloads a few at a time */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i], i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

/** markdown for a picture: local files as ![[…|360]], links as ![|360](…) */
export function imageMd(u: string): string {
	if (isRemote(u)) return `![|360](${u})`;
	const f = u.split("/").pop()!;
	return `![[${f}|360]]`;
}

/** replace every remote ![…](http…) in a markdown text with a downloaded local copy */
export async function localizeMarkdown(p: FlowKitPlugin, text: string, prefix: string): Promise<{ text: string; saved: number; failed: number }> {
	const found = [...text.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)[^)]*\)/g)];
	if (!found.length) return { text, saved: 0, failed: 0 };
	const urls = [...new Set(found.map((m) => m[2]))];
	const stamp = moment().format("MMDD-HHmm");
	const local = new Map<string, string>();
	let failed = 0;
	await mapLimit(urls, 4, async (u, i) => {
		const path = await saveImage(p, u, `${prefix}-${stamp}-${i + 1}`, prefix);
		if (path) local.set(u, path);
		else failed++;
	});
	const out = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)[^)]*\)/g, (m, _alt, u) => (local.has(u) ? imageMd(local.get(u)!) : m));
	return { text: out, saved: local.size, failed };
}

export function fileExists(p: FlowKitPlugin, path: string): boolean {
	return p.app.vault.getAbstractFileByPath(path) instanceof TFile;
}

/** one-time: pictures saved as 工具/附件/Mistery-1128-1211.jpg move into 工具/附件/Mistery/ (embeds follow) */
export async function groupAttachments(p: FlowKitPlugin): Promise<number> {
	const root = p.app.vault.getAbstractFileByPath(attachmentDir(p));
	if (!root || !("children" in root)) return 0;
	let n = 0;
	for (const f of [...(root as any).children]) {
		if (!(f instanceof TFile)) continue;
		const m = f.name.match(/^(.+?)-\d{4}-\d{4}(?:-\d+)?\.(jpe?g|png|webp|gif|avif)$/i);
		if (!m) continue;
		const dir = attachmentDir(p, m[1]);
		await ensureFolder(p.app, dir);
		const target = normalizePath(`${dir}/${f.name}`);
		if (p.app.vault.getAbstractFileByPath(target)) continue;
		await p.app.fileManager.renameFile(f, target);
		n++;
	}
	return n;
}
