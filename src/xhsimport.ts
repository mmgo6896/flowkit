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

const profile = (id: string) => (id ? `https://www.xiaohongshu.com/user/profile/${id}` : "");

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
	userLink: string;
	/** replies the comment has on 小红书 (子评论数), to tell whether all of them were exported */
	subCount: number | null;
}

export interface XhsNote {
	id: string;
	title: string;
	body: string;
	link: string;
	time: string;
	likes: number | null;
	commentTotal: number | null;
	topics: string[];
	comments: XhsComment[];
	/** every column of every row, as exported */
	rows: Record<string, string>[];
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
		const num = (s: string) => (s === "" || Number.isNaN(Number(s)) ? null : Number(s));
		if (!n) {
			n = {
				id: nid,
				title: col(r, "笔记标题"),
				body: col(r, "笔记内容"),
				link: col(r, "笔记链接"),
				time: col(r, "笔记发布时间"),
				likes: num(col(r, "笔记点赞量")),
				commentTotal: num(col(r, "笔记评论量")),
				topics: col(r, "笔记话题").split(/[,，]/).map((x) => x.trim()).filter(Boolean),
				comments: [],
				rows: [],
			};
			notes.set(nid, n);
		}
		n.rows.push(Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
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
			userLink: col(r, "用户链接") || profile(col(r, "用户ID")),
			subCount: num(col(r, "子评论数")),
		});
	}
	return [...notes.values()];
}

/** 小红书 emoji codes ([笑哭R]) → emoji; unknown ones stay as [名字] */
const XHS_EMOJI: Record<string, string> = {
	微笑: "🙂", 害羞: "😊", 失望: "😞", 汗颜: "😓", 哇: "😮", 喝奶茶: "🧋", 自拍: "🤳", 偷笑: "🤭", 飞吻: "😘",
	石化: "🗿", 笑哭: "😂", 赞: "👍", 暗中观察: "👀", 买爆: "🛍️", 大笑: "😄", 色色: "😍", 生气: "😠", 哭惹: "😭",
	萌萌哒: "🥰", 斜眼: "😒", 可怜: "🥺", 鄙视: "😏", 皱眉: "😣", 抓狂: "😫", 派对: "🥳", 吧唧: "😋", 惊恐: "😱",
	抠鼻: "🤏", 再见: "👋", 叹气: "😮‍💨", 睡觉: "😴", 得意: "😎", 吃瓜: "🍉", 扶墙: "🧱", 黑薯问号: "❓", 黄金薯: "🥔",
	吐舌头: "😛", 扯脸: "😬", 加油: "💪", 捂脸: "🤦", 鼓掌: "👏", 合十: "🙏", 拥抱: "🤗", OK: "👌", 胜利: "✌️",
	握手: "🤝", 拳头: "👊", 比心: "🫶", 玫瑰: "🌹", 爱心: "❤️", 心碎: "💔", 火: "🔥", 礼物: "🎁", 红包: "🧧",
	星星: "⭐", 钱袋: "💰", 庆祝: "🎉", 蛋糕: "🎂", 咖啡: "☕", 太阳: "☀️", 月亮: "🌙", 晚安: "🌙", 早上好: "🌞",
	哈哈: "😆", 酷: "😎", 疑问: "🤔", 思考: "🤔", 震惊: "😲", 委屈: "🥲", 打脸: "🤕", 哭: "😢", 开心: "😁",
};
export function xhsEmoji(t: string): string {
	return t.replace(/\[([^\]\s]{1,6}?)R?\]/g, (m, k) => XHS_EMOJI[k] ?? `[${k}]`);
}

/** the post text: 「#农业[话题]#」 → 「#农业」 */
function postBody(n: XhsNote): string {
	return xhsEmoji(n.body)
		.replace(/#([^#\s[]+)\[话题\]#/g, "#$1")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function commentText(c: XhsComment): string {
	const t = xhsEmoji(c.text);
	// a reply inside a thread that answers someone other than the thread starter
	return c.top && c.quoteId && c.quoteId !== c.top && c.quoteUser ? `回复 **${c.quoteUser}**：${t}` : t;
}

export function xhsCommentsMarkdown(n: XhsNote, author = ""): { md: string; count: number } {
	const at = (s: string) => (s ? moment(s, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null);
	const who = author.replace(/^\[\[|\]\]$/g, "").trim();
	const msg = (c: XhsComment): RMsg => ({
		name: c.userLink ? `[${c.user.replace(/[[\]]/g, "")}](${c.userLink})` : c.user,
		meta: [c.ip, c.likes ? `♡${c.likes}` : ""].filter(Boolean).join(" · "),
		isAuthor: !!who && c.user === who,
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
		const kids = n.comments.filter((c) => c.top === t.id).sort(byTime);
		m.kids = kids.map(msg);
		// 小红书 says there are more replies than were exported (usually ones not expanded)
		if (t.subCount != null && t.subCount > kids.length) m.text += `\n\n*还有 ${t.subCount - kids.length} 条回复没有导出*`;
		return m;
	});
	// replies whose first-level comment is missing from the export: show them on their own
	for (const c of n.comments.filter((c) => c.top && !topIds.has(c.top)).sort(byTime)) roots.push(msg(c));
	if (!roots.length) return { md: "", count: 0 };
	const md = renderThread(roots, { days: false, burstMinutes: -1, timeInTitle: true, stamp: (t) => t.format("M/D HH:mm") });
	return { md, count: n.comments.length };
}

/** 「发布于 11/20 07:57 · 点赞 1 · 评论 9（导出 9）」: the counts as they were at export time */
export function infoLine(n: XhsNote): string {
	const parts: string[] = [];
	const t = n.time ? moment(n.time, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null;
	if (t?.isValid()) parts.push(`发布于 ${t.format("YYYY-MM-DD HH:mm")}`);
	if (n.likes != null) parts.push(`点赞 ${n.likes}`);
	const got = n.comments.length;
	if (n.commentTotal != null) parts.push(`评论 ${n.commentTotal}${n.commentTotal !== got ? `（导出 ${got}）` : ""}`);
	parts.push(`导出于 ${moment().format("YYYY-MM-DD HH:mm")}`);
	return `*${parts.join(" · ")}*`;
}

const INFO_RE = /^\*发布于[^\n]*导出于[^\n]*\*[ \t]*$/m;

function placeInfo(doc: string, line: string): string {
	if (INFO_RE.test(doc)) return doc.replace(INFO_RE, line);
	const fmEnd = doc.match(/^---\n[\s\S]*?\n---\n?/)?.[0] ?? "";
	return `${fmEnd}${line}\n\n${doc.slice(fmEnd.length).replace(/^\n+/, "")}`;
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
	const rowKey = (r: Record<string, string>) => r["评论ID"] ?? JSON.stringify(r);
	const rows = new Map<string, Record<string, string>>();
	for (const r of old?.rows ?? []) rows.set(rowKey(r), r);
	for (const r of n.rows) rows.set(rowKey(r), r);
	const merged: XhsNote = { ...n, body: n.body || old?.body || "", comments: [...byId.values()], rows: [...rows.values()] };
	await writeArchive(p, key, JSON.stringify(merged));
	return merged;
}

/** an archive written by an older version: fill in what it did not keep yet */
function upgrade(n: XhsNote): XhsNote {
	return {
		...n,
		likes: n.likes ?? null,
		commentTotal: n.commentTotal ?? null,
		topics: n.topics ?? [],
		rows: n.rows ?? [],
		comments: (n.comments ?? []).map((c) => ({ ...c, userLink: c.userLink || profile(c.userId), subCount: c.subCount ?? null })),
	};
}

/**
 * Rebuild the comments and the info line of 小红书 notes from the hidden archive — after an update
 * changed the layout, without exporting again. Only the 「## 评论」 part and that one line change.
 */
export function xhsNoteId(p: FlowKitPlugin, f: TFile): string | null {
	return String(fm(p.app, f)["链接"] ?? "").match(/xiaohongshu\.com\/(?:explore|discovery\/item)\/([0-9a-f]+)/)?.[1] ?? null;
}

/** one note: comments (with 作者 marked) and, when missing, the info line */
export async function rerenderXhsNote(p: FlowKitPlugin, f: TFile): Promise<boolean> {
	const id = xhsNoteId(p, f);
	if (!id) return false;
	const raw = (await readArchive(p, `xhs-${id}`).catch(() => null)) as XhsNote | null;
	if (!raw?.comments) return false;
	const note = upgrade(raw);
	const c = xhsCommentsMarkdown(note, String(fm(p.app, f)["作者"] ?? ""));
	await p.app.vault.process(f, (doc) => {
		let d = placeComments(doc, c.md, c.count);
		// the info line keeps its export time; older notes get one
		if (!INFO_RE.test(d)) d = placeInfo(d, infoLine(note));
		return d;
	});
	return true;
}

export async function rerenderXhsNotes(p: FlowKitPlugin, flag = "xhs-style-2"): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes(flag)) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) if (await rerenderXhsNote(p, f).catch(() => false)) n++;
	(s.done ??= []).push(flag);
	await p.saveSettings();
	return n;
}

export interface XhsImportResult {
	created: TFile[];
	updated: TFile[];
	comments: number;
	/** 小红书 showed more comments than were exported */
	short: number;
}

export async function importXhs(p: FlowKitPlugin, notes: XhsNote[]): Promise<XhsImportResult> {
	const res: XhsImportResult = { created: [], updated: [], comments: 0, short: 0 };
	for (const n of notes) {
		await archive(p, n).catch(() => n);
		res.comments += n.comments.length;
		if (n.commentTotal != null && n.commentTotal > n.comments.length) res.short += n.commentTotal - n.comments.length;
		const existing = findNote(p, n);
		const c = xhsCommentsMarkdown(n, existing ? String(fm(p.app, existing)["作者"] ?? "") : "");
		if (existing) {
			await p.app.vault.process(existing, (doc) => placeInfo(placeComments(doc, c.md, c.count), infoLine(n)));
			res.updated.push(existing);
			continue;
		}
		const date = n.time ? moment(n.time, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null;
		const yaml = [
			"---",
			...(date?.isValid() ? [`日期: "${date.format("YYYY-MM-DD")}"`] : []),
			...(n.link ? [`链接: "${n.link}"`] : []),
			"作者:",
			"---",
		].join("\n");
		const doc = placeComments(`${yaml}\n${infoLine(n)}\n\n${postBody(n)}`, c.md, c.count);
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
	parts.push(r.short ? `比小红书显示的少 ${r.short} 条，可能有回复没展开，或评论被删除` : "和小红书显示的评论数对得上");
	return parts.join("；");
}
