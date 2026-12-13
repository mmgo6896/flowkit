import { TFile, normalizePath } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { attachmentDir } from "./localimages";
import { ensureFolder, fm, sanitizeFileName } from "./utils";

/**
 * Web page snapshots (SingleFile .html): the page as it looked, avatars and pictures included.
 * A snapshot whose address matches a note's 链接 goes into 附件/网页快照/, and the note gets a line
 * 「原网页快照：12-13」 under its info line; clicking it opens the page in the browser.
 */

/** the address SingleFile wrote into the page (or its canonical / og:url) */
export function snapshotUrl(html: string): string | null {
	const head = html.slice(0, 200_000);
	return (
		head.match(/<!--[\s\S]{0,400}?\burl:\s*(https?:\/\/\S+)/i)?.[1] ??
		head.match(/<link[^>]+rel=["']?canonical["']?[^>]+href=["']([^"']+)/i)?.[1] ??
		head.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)/i)?.[1] ??
		null
	);
}

/** what identifies a page: the 小红书 note id, the Substack chat post id, or the address without query */
function pageKey(url: string): string {
	const xhs = url.match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([0-9a-f]+)/)?.[1];
	if (xhs) return `xhs:${xhs}`;
	const chat = url.match(/substack\.com\/chat\/[^\s"]*\/post\/([\w-]+)/)?.[1];
	if (chat) return `chat:${chat}`;
	return url.replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "").toLowerCase();
}

export function noteForUrl(p: FlowKitPlugin, url: string): TFile | null {
	const key = pageKey(url);
	for (const f of p.app.vault.getMarkdownFiles()) {
		const link = String(fm(p.app, f)["链接"] ?? "");
		if (link && pageKey(link) === key) return f;
	}
	return null;
}

const SNAP_RE = /^\*原网页快照：[^\n]*\*[ \t]*$/m;

function placeSnapshotLink(doc: string, link: string): string {
	if (SNAP_RE.test(doc)) {
		return doc.replace(SNAP_RE, (line) => (line.includes(link) ? line : line.replace(/\*[ \t]*$/, ` · ${link}*`)));
	}
	const line = `*原网页快照：${link}*`;
	// under the info line (「*发布于 … 导出于 …*」), else right after the properties
	const info = doc.match(/^\*发布于[^\n]*\*[ \t]*$/m);
	if (info) return doc.replace(info[0], `${info[0]}\n${line}`);
	const fmEnd = doc.match(/^---\n[\s\S]*?\n---\n?/)?.[0] ?? "";
	return `${fmEnd}${line}\n\n${doc.slice(fmEnd.length).replace(/^\n+/, "")}`;
}

/** store the snapshot next to the other attachments and link it from the note */
export async function attachSnapshot(p: FlowKitPlugin, note: TFile, bytes: ArrayBuffer): Promise<TFile> {
	const dir = attachmentDir(p, "网页快照");
	await ensureFolder(p.app, dir);
	const day = moment().format("YYYY-MM-DD");
	const base = sanitizeFileName(`${note.basename} ${day}`).slice(0, 90);
	let path = normalizePath(`${dir}/${base}.html`);
	for (let i = 2; p.app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${dir}/${base} ${i}.html`);
	const file = await p.app.vault.createBinary(path, bytes);
	const link = `[[${file.name}|${moment().format("M-D HH:mm")}]]`;
	await p.app.vault.process(note, (doc) => placeSnapshotLink(doc, link));
	return file;
}
