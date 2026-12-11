import { TFile } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { ensureFolder, fm, sanitizeFileName, uniquePath, writeFile } from "./utils";
import { renderThread, RMsg } from "./chatrender";
import { placeComments } from "./postimport";
import { readArchive, writeArchive } from "./chatimport";

/**
 * 小红书 comment exports as CSV (社媒助手 「…的评论数据-….csv」: 评论ID, 评论内容, 评论时间, IP地址, 用户名称,
 * 一级评论ID, 引用的评论ID, 引用的用户名称, 笔记ID, 笔记标题, 笔记内容, 笔记发布时间, …).
 * Each 小红书 note becomes one Obsidian note in 笔记/: the post text, then 「## 评论」 with replies nested
 * under their first-level comment. Importing again refreshes the comments; the raw rows are kept in
 * the hidden archive (merged by comment id, so comments deleted later stay there).
 */

export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	const t = text.replace(/^﻿/, "");
	for (let i = 0; i < t.length; i++) {
		const c = t[i];
		if (quoted) {
			if (c === '"') {
				if (t[i + 1] === '"') {
					cell += '"';
					i++;
				} else quoted = false;
			} else cell += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			row.push(cell);
			cell = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && t[i + 1] === "\n") i++;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
		} else cell += c;
	}
	if (cell || row.length) {
		row.push(cell);
		rows.push(row);
	}
	return rows.filter((r) => r.some((x) => x.trim()));
}

export interface XhsComment {
	id: string;
	text: string;
	likes: number;
	time: string;
	ip: string;
	user: string;
	userId: string;
	top: string; // 一级评论ID ("" = itself first-level)
	quoteId: string;
	quoteUser: string;
}

export interface XhsNote {
	id: string;
	title: string;
	body: string;
	link: string;
	time: string;
	comments: XhsComment[];
}

export function parseXhsCsv(text: string): XhsNote[] | null {
	const rows = parseCsv(text);
	if (rows.length < 1) return null;
	const head = rows[0].map((h) => h.trim());
	if (!head.includes("评论ID") || !head.includes("笔记ID") || !head.includes("评论内容")) return null;
	const col = (r: string[], name: string) => {
		const i = head.indexOf(name);
		return i >= 0 ? (r[i] ?? "").trim() : "";
	};
	const notes = new Map<string, XhsNote>();
	for (const r of rows.slice(1)) {
		const nid = col(r, "笔记ID");
		if (!nid) continue;
		let n = notes.get(nid);
		if (!n) {
			n = { id: nid, title: col(r, "笔记标题"), body: col(r, "笔记内容"), link: col(r, "笔记链接"), time: col(r, "笔记发布时间"), comments: [] };
			notes.set(nid, n);
		}
		const id = col(r, "评论ID");
		if (!id || n.comments.some((c) => c.id === id)) continue;
		n.comments.push({
			id,
			text: col(r, "评论内容"),
			likes: Number(col(r, "点赞量")) || 0,
			time: col(r, "评论时间"),
			ip: col(r, "IP地址"),
			user: col(r, "用户名称") || "匿名",
			userId: col(r, "用户ID"),
			top: col(r, "一级评论ID"),
			quoteId: col(r, "引用的评论ID"),
			quoteUser: col(r, "引用的用户名称"),
		});
	}
	return [...notes.values()];
}

/** the post text: 「#农业[话题]#」 → 「#农业」 */
function postBody(n: XhsNote): string {
	return n.body
		.replace(/#([^#\s[]+)\[话题\]#/g, "#$1")
		.replace(/\[([^\]\s]{1,6})R\]/g, "[$1]") // emoji codes like [玫瑰R]
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function commentText(c: XhsComment): string {
	const t = c.text.replace(/\[([^\]\s]{1,6})R\]/g, "[$1]");
	// a reply inside a thread that answers someone other than the thread starter
	return c.top && c.quoteId && c.quoteId !== c.top && c.quoteUser ? `回复 **${c.quoteUser}**：${t}` : t;
}

export function xhsCommentsMarkdown(n: XhsNote): { md: string; count: number } {
	const at = (s: string) => (s ? moment(s, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null);
	const msg = (c: XhsComment): RMsg => ({
		name: [c.user, c.ip].filter(Boolean).join(" · ") + (c.likes ? ` ♡${c.likes}` : ""),
		isAuthor: false,
		at: at(c.time),
		text: commentText(c),
		images: [],
		kids: [],
	});
	const byTime = (a: XhsComment, b: XhsComment) => a.time.localeCompare(b.time);
	const tops = n.comments.filter((c) => !c.top).sort(byTime);
	const topIds = new Set(tops.map((c) => c.id));
	const roots: RMsg[] = tops.map((t) => {
		const m = msg(t);
		m.kids = n.comments.filter((c) => c.top === t.id).sort(byTime).map(msg);
		return m;
	});
	// replies whose first-level comment is missing from the export: show them on their own
	for (const c of n.comments.filter((c) => c.top && !topIds.has(c.top)).sort(byTime)) roots.push(msg(c));
	if (!roots.length) return { md: "", count: 0 };
	const md = renderThread(roots, { days: false, burstMinutes: -1, timeInTitle: true, stamp: (t) => t.format("M/D HH:mm") });
	return { md, count: n.comments.length };
}

function findNote(p: FlowKitPlugin, n: XhsNote): TFile | null {
	for (const f of p.app.vault.getMarkdownFiles()) {
		const link = String(fm(p.app, f)["链接"] ?? "");
		if (link.includes(`/explore/${n.id}`) || link.includes(`/discovery/item/${n.id}`)) return f;
	}
	return null;
}

async function archive(p: FlowKitPlugin, n: XhsNote): Promise<XhsNote> {
	const key = `xhs-${n.id}`;
	const old = (await readArchive(p, key)) as XhsNote | null;
	const byId = new Map<string, XhsComment>();
	for (const c of old?.comments ?? []) byId.set(c.id, c);
	for (const c of n.comments) byId.set(c.id, c);
	const merged: XhsNote = { ...n, body: n.body || old?.body || "", comments: [...byId.values()] };
	await writeArchive(p, key, JSON.stringify(merged));
	return merged;
}

export interface XhsImportResult {
	created: TFile[];
	updated: TFile[];
	comments: number;
}

export async function importXhs(p: FlowKitPlugin, notes: XhsNote[]): Promise<XhsImportResult> {
	const res: XhsImportResult = { created: [], updated: [], comments: 0 };
	for (const n of notes) {
		await archive(p, n).catch(() => n);
		const c = xhsCommentsMarkdown(n);
		res.comments += n.comments.length;
		const existing = findNote(p, n);
		if (existing) {
			await p.app.vault.process(existing, (doc) => placeComments(doc, c.md, c.count));
			res.updated.push(existing);
			continue;
		}
		const date = n.time ? moment(n.time, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null;
		const yaml = [
			"---",
			...(date?.isValid() ? [`日期: "${date.format("YYYY-MM-DD")}"`] : []),
			...(n.link ? [`链接: "${n.link}"`] : []),
			"---",
		].join("\n");
		const doc = placeComments(`${yaml}\n${postBody(n)}`, c.md, c.count);
		const folder = p.settings.dirs.note || "笔记";
		await ensureFolder(p.app, folder);
		const title = sanitizeFileName(n.title || `小红书 ${n.id}`).slice(0, 80);
		res.created.push(await writeFile(p.app, await uniquePath(p.app, folder, title), doc));
	}
	return res;
}

export function xhsSummary(r: XhsImportResult): string {
	const parts: string[] = [];
	if (r.created.length) parts.push(`新增 ${r.created.length} 篇小红书笔记`);
	if (r.updated.length) parts.push(`更新 ${r.updated.length} 篇的评论`);
	parts.push(`共 ${r.comments} 条评论`);
	return parts.join("；");
}
