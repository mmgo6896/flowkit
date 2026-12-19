import { App, TFile, normalizePath } from "obsidian";
import { moment, Moment } from "./moment";
import type FlowKitPlugin from "./main";
import { kindValue } from "./settings";
import { libraryMode } from "./utils";
import { areaOfSource, folderForMaterial } from "./areafolders";
import { ensureSource } from "./sources";
import { asArray, ensureFolder, fm, sanitizeFileName, uniquePath, writeFile } from "./utils";
import { attachmentDir, mapLimit, saveImage } from "./localimages";
import { archiveDir, readArchive, writeArchive } from "./chatimport";
import { areaNames } from "./core";
import { renderThread, RMsg } from "./chatrender";

/**
 * Substack post exports ({ source: "substack", posts: [{ title, body_html, comments, … }] }):
 * each post becomes one note in the author's folder (投资/Mistery/<标题>.md) — the article as
 * markdown with its pictures saved locally, then the comments as a chat feed under 「## 评论」.
 * Importing a newer export of the same post only refreshes the comments (and the article when the
 * earlier copy was cut off at the paywall); anything written in the note is kept.
 */

export interface PostExport {
	id: string;
	title: string;
	author: string;
	at: Moment;
	link: string;
	html: string;
	complete: boolean;
	comments: any[];
	commentTotal: number;
	/** the post exactly as exported, kept in the hidden archive */
	raw: any;
}

export function parsePostExport(text: string, tz = 480): PostExport[] | null {
	let data: any;
	try {
		data = JSON.parse(text);
	} catch {
		return null;
	}
	if (!data || !Array.isArray(data.posts) || !data.posts.some((x: any) => x && "body_html" in x)) return null;
	return data.posts
		.filter((x: any) => x && x.id != null)
		.map((x: any) => ({
			id: String(x.id),
			title: String(x.title ?? "").trim(),
			author: String(x.author?.name ?? "Substack").trim(),
			at: moment(x.post_date).utcOffset(tz),
			link: String(x.canonical_url ?? ""),
			html: String(x.body_html ?? ""),
			complete: x.body_complete !== false,
			comments: Array.isArray(x.comments) ? x.comments : [],
			commentTotal: Number(x.comments_total ?? x.comment_count ?? 0),
			raw: x,
		}));
}

/* ---------- article html → markdown ---------- */

const SKIP = new Set(["svg", "button", "source", "script", "style", "noscript"]);

function inline(n: Node): string {
	if (n.nodeType === 3) return (n.textContent ?? "").replace(/\s+/g, " ");
	if (n.nodeType !== 1) return "";
	const el = n as Element;
	const tag = el.tagName.toLowerCase();
	if (SKIP.has(tag)) return "";
	const kids = () => Array.from(el.childNodes).map(inline).join("");
	switch (tag) {
		case "br":
			return "\n";
		case "strong":
		case "b": {
			const t = kids();
			return t.trim() ? `**${t.trim()}**` : t;
		}
		case "em":
		case "i": {
			const t = kids();
			return t.trim() ? `*${t.trim()}*` : t;
		}
		case "code":
			return `\`${el.textContent ?? ""}\``;
		case "a": {
			const t = kids().trim();
			const href = el.getAttribute("href") ?? "";
			return href && t && !el.querySelector("img") ? `[${t}](${href})` : t;
		}
		case "img":
			return imgMd(el);
		default:
			return kids();
	}
}

function imgMd(el: Element): string {
	const src = el.getAttribute("src") ?? "";
	return src ? `![](${src})` : "";
}

function blocks(el: Element, out: string[], listDepth = 0) {
	for (const n of Array.from(el.childNodes)) {
		if (n.nodeType === 3) {
			const t = (n.textContent ?? "").trim();
			if (t) out.push(t);
			continue;
		}
		if (n.nodeType !== 1) continue;
		const c = n as Element;
		const tag = c.tagName.toLowerCase();
		if (SKIP.has(tag) || c.classList.contains("paywall-jump")) continue;
		if (/^h[1-6]$/.test(tag)) {
			const t = inline(c).trim();
			if (t) out.push(`${"#".repeat(Math.max(2, Number(tag[1])))} ${t.replace(/^\*\*(.*)\*\*$/, "$1")}`);
		} else if (tag === "p") {
			const t = inline(c).trim();
			if (t) out.push(t);
		} else if (tag === "figure" || c.classList.contains("captioned-image-container")) {
			const img = c.querySelector("img");
			if (img) out.push(imgMd(img));
			const cap = c.querySelector("figcaption")?.textContent?.trim();
			if (cap) out.push(`*${cap}*`);
		} else if (tag === "ul" || tag === "ol") {
			const items: string[] = [];
			let k = 1;
			for (const li of Array.from(c.children)) {
				if (li.tagName.toLowerCase() !== "li") continue;
				const sub: string[] = [];
				const nested: string[] = [];
				for (const x of Array.from(li.childNodes)) {
					const xt = x.nodeType === 1 ? (x as Element).tagName.toLowerCase() : "";
					if (xt === "ul" || xt === "ol") {
						const w = document.createElement("div");
						w.appendChild(x.cloneNode(true));
						blocks(w, nested, listDepth + 1);
					} else sub.push(inline(x));
				}
				const text = sub.join(" ").replace(/\s*\n\s*/g, " ").trim();
				items.push(`${"  ".repeat(listDepth)}${tag === "ol" ? `${k++}.` : "-"} ${text}`);
				items.push(...nested);
			}
			if (items.length) out.push(items.join("\n"));
		} else if (tag === "blockquote") {
			const inner: string[] = [];
			blocks(c, inner);
			if (inner.length) out.push(inner.join("\n\n").split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n"));
		} else if (tag === "hr") {
			out.push("---");
		} else if (tag === "pre") {
			out.push("```\n" + (c.textContent ?? "").replace(/\n$/, "") + "\n```");
		} else if (tag === "img") {
			out.push(imgMd(c));
		} else {
			blocks(c, out, listDepth);
		}
	}
}

export function articleMarkdown(html: string): string {
	const doc = new DOMParser().parseFromString(`<div id="fk-root">${html}</div>`, "text/html");
	const out: string[] = [];
	blocks(doc.getElementById("fk-root")!, out);
	// Substack's "01 / 涨停家数" style: a lone number paragraph followed by its label
	const merged: string[] = [];
	for (let i = 0; i < out.length; i++) {
		if (/^\d{2}$/.test(out[i]) && out[i + 1] && out[i + 1].length <= 20 && !out[i + 1].startsWith("!")) {
			merged.push(`**${out[i]} ${out[i + 1]}**`);
			i++;
		} else merged.push(out[i]);
	}
	return merged.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** download the article's pictures; links that fail stay links (the next import tries again) */
async function localizeArticle(p: FlowKitPlugin, md: string, post: PostExport): Promise<{ text: string; failed: number }> {
	const urls = [...new Set([...md.matchAll(/!\[\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]))];
	const local = new Map<string, string>();
	let failed = 0;
	const dir = attachmentDir(p, post.author);
	await mapLimit(urls, 4, async (u, i) => {
		const name = `${post.author}-${post.at.format("MMDD-HHmm")}-${i + 1}`;
		// already downloaded by an earlier import of this post (same name): reuse it
		const have = ["jpg", "png", "webp", "gif", "avif"].map((e) => normalizePath(`${dir}/${sanitizeFileName(name)}.${e}`)).find((x) => p.app.vault.getAbstractFileByPath(x));
		const path = have ?? (await saveImage(p, u, name, post.author));
		if (path) local.set(u, path);
		else failed++;
	});
	const text = md.replace(/!\[\]\((https?:\/\/[^)\s]+)\)/g, (m, u) => (local.has(u) ? `![[${local.get(u)!.split("/").pop()}]]` : m));
	return { text, failed };
}

/* ---------- comments ---------- */

function commentTree(list: any[], tz: number): RMsg[] {
	const conv = (c: any): RMsg => ({
		name: String(c.name ?? "").trim() || "匿名",
		isAuthor: !!c.is_author,
		at: c.date ? moment(c.date).utcOffset(tz) : null,
		text: String(c.body ?? ""),
		images: [],
		kids: (Array.isArray(c.children) ? c.children : []).filter((k: any) => !k.deleted && k.body).map(conv),
	});
	return list.filter((c) => !c.deleted && c.body).map(conv);
}

function countAll(list: RMsg[]): number {
	return list.reduce((n, m) => n + 1 + countAll(m.kids), 0);
}

export function commentsMarkdown(list: any[], tz = 480): { md: string; count: number } {
	const roots = commentTree(list, tz);
	if (!roots.length) return { md: "", count: 0 };
	// newest thread first, as with 小红书
	roots.sort((a, b) => (b.at?.valueOf() ?? 0) - (a.at?.valueOf() ?? 0));
	const md = renderThread(roots, {
		days: false,
		burstMinutes: -1,
		timeInTitle: true,
		thread: true,
		stamp: (t) => t.format("M/D HH:mm"),
	});
	return { md, count: countAll(roots) };
}

const COMMENTS_HEAD = /^## 评论[^\n]*$/m;

/** put the comments section at the end of a note, replacing an earlier one */
export function placeComments(doc: string, md: string, count: number): string {
	const m = doc.match(COMMENTS_HEAD);
	const head = doc.slice(0, m ? m.index! : doc.length).replace(/\s+$/, "");
	if (!md) return `${head}\n`;
	return `${head}\n\n## 评论 · ${count}\n\n${md.trim()}\n`;
}

/* ---------- notes ---------- */

function findPost(app: App, post: PostExport): TFile | null {
	for (const f of app.vault.getMarkdownFiles()) {
		const front = fm(app, f);
		if (String(front["帖子ID"] ?? "") === post.id) return f;
		if (post.link && String(front["链接"] ?? "") === post.link) return f;
	}
	return null;
}

function relatedFor(p: FlowKitPlugin, source: string): string[] {
	let best: { t: number; rel: string[] } | null = null;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const front = fm(p.app, f);
		if (!asArray(front["来源"]).some((s) => s.includes(`[[${source}`))) continue;
		const rel = asArray(front["关联"]);
		if (rel.length && (!best || f.stat.mtime > best.t)) best = { t: f.stat.mtime, rel };
	}
	return best?.rel ?? [];
}

export interface PostImportResult {
	created: TFile[];
	updated: TFile[];
	failedImages: number;
}

/**
 * Keep the exported post in the plugin's hidden archive (next to the chats), as the raw material
 * to fall back on. A later export adds comments it did not have before; a full article is never
 * replaced by a paywall-cut one; comments deleted on Substack stay in the archive.
 */
function mergeComments(old: any[], now: any[]): any[] {
	const byId = new Map<string, any>();
	for (const c of old ?? []) byId.set(String(c.id), c);
	for (const c of now ?? []) {
		const prev = byId.get(String(c.id));
		byId.set(String(c.id), prev ? { ...c, children: mergeComments(prev.children ?? [], c.children ?? []) } : c);
	}
	return [...byId.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

async function archivePost(p: FlowKitPlugin, post: PostExport): Promise<void> {
	const key = `post-${post.id}`;
	const old = await readArchive(p, key);
	let data = post.raw;
	if (old) {
		const cut = post.raw.body_complete === false;
		const keepBody = cut && (old.body_complete !== false || String(old.body_html ?? "").length > String(post.raw.body_html ?? "").length);
		data = {
			...post.raw,
			...(keepBody ? { body_html: old.body_html, body_complete: old.body_complete } : {}),
			comments: mergeComments(old.comments ?? [], post.raw.comments ?? []),
		};
	}
	await writeArchive(p, key, JSON.stringify(data));
}

export async function importPosts(p: FlowKitPlugin, posts: PostExport[], selected?: string): Promise<PostImportResult> {
	const tz = p.settings.chatTz ?? 480;
	const res: PostImportResult = { created: [], updated: [], failedImages: 0 };
	// oldest first, so the newest note is the one opened afterwards
	for (const post of [...posts].sort((a, b) => a.at.valueOf() - b.at.valueOf())) {
		await archivePost(p, post).catch(() => {});
		const c = commentsMarkdown(post.comments, tz);
		const existing = findPost(p.app, post);
		if (existing) {
			const front = fm(p.app, existing);
			const fillBody = front["全文"] === false && post.complete;
			let article = "";
			if (fillBody) {
				const a = await localizeArticle(p, articleMarkdown(post.html), post);
				article = a.text;
				res.failedImages += a.failed;
			}
			await p.app.vault.process(existing, (doc) => {
				let d = doc;
				if (fillBody) {
					const fmEnd = d.match(/^---\n[\s\S]*?\n---\n?/)?.[0] ?? "";
					d = `${fmEnd}${article}\n`;
				}
				return placeComments(d, c.md, c.count);
			});
			await p.app.fileManager.processFrontMatter(existing, (f) => {
				// the link identifies the post; the count is in the 「## 评论」 heading
				if (post.link) f["链接"] ??= post.link;
				for (const k of ["帖子ID", "评论", "创建日期"]) delete f[k];
				if (fillBody || post.complete) delete f["全文"];
			});
			res.updated.push(existing);
			continue;
		}
		const a = await localizeArticle(p, articleMarkdown(post.html), post);
		res.failedImages += a.failed;
		const author = post.author;
		await ensureSource(p, author);
		const rel = libraryMode(p.settings) ? [] : relatedFor(p, author);
		const area = libraryMode(p.settings) ? (selected ?? null) : rel.map((r) => r.replace(/^\[\[|\]\]$/g, "").split("|")[0]).find((n) => areaNames(p).includes(n)) ?? areaOfSource(p, author);
		const folder = p.settings.layout === "area-folders" ? folderForMaterial(p, area, author) : p.settings.dirs.info;
		const placed = p.settings.layout === "area-folders" && (!!area || libraryMode(p.settings));
		const yaml = [
			"---",
			...(placed ? [] : [`${p.settings.typeProperty}:`, `  - ${kindValue(p.settings, "Info")}`]),
			"来源:",
			`  - "[[${author}]]"`,
			...(placed ? [] : rel.length ? ["关联:", ...rel.map((r) => `  - "${r}"`)] : []),
			`日期: "${post.at.format("YYYY-MM-DD")}"`,
			...(post.link ? [`链接: "${post.link}"`] : [`帖子ID: "${post.id}"`]),
			...(post.complete ? [] : ["全文: false"]),
			"---",
		].join("\n");
		const doc = placeComments(`${yaml}\n${a.text}`, c.md, c.count);
		await ensureFolder(p.app, folder);
		const title = sanitizeFileName(post.title || post.at.format("M月D日")).slice(0, 80);
		const path = await uniquePath(p.app, folder, title);
		res.created.push(await writeFile(p.app, path, doc));
	}
	return res;
}

export function postSummary(r: PostImportResult): string {
	const parts: string[] = [];
	if (r.created.length) parts.push(`新增 ${r.created.length} 篇文章`);
	if (r.updated.length) parts.push(`更新 ${r.updated.length} 篇的评论`);
	if (r.failedImages) parts.push(`${r.failedImages} 张图片没下载下来，下次导入再试`);
	return parts.join("；") || "没有新内容";
}


/** re-render the comments of imported Substack posts from the archive, after a layout change */
export async function rerenderPostComments(p: FlowKitPlugin, flag = "post-threads-1"): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes(flag)) return 0;
	const byLink = new Map<string, any>();
	try {
		const list = await p.app.vault.adapter.list(archiveDir(p));
		for (const f of list.files.filter((x) => /\/post-[^/]+\.json$/.test(x))) {
			const raw = JSON.parse(await p.app.vault.adapter.read(f));
			if (raw?.canonical_url) byLink.set(String(raw.canonical_url), raw);
		}
	} catch {
		/* no archive yet */
	}
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const raw = byLink.get(String(fm(p.app, f)["链接"] ?? ""));
		if (!raw) continue;
		const c = commentsMarkdown(Array.isArray(raw.comments) ? raw.comments : [], s.chatTz ?? 480);
		await p.app.vault.process(f, (doc) => placeComments(doc, c.md, c.count));
		n++;
	}
	(s.done ??= []).push(flag);
	await p.saveSettings();
	return n;
}
