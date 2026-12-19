import { TFile, normalizePath } from "obsidian";
import { moment } from "./moment";
import type FlowKitPlugin from "./main";
import { ensureFolder, fm, sanitizeFileName, uniquePath, writeFile } from "./utils";
import { renderThread, RMsg } from "./chatrender";
import { placeComments } from "./postimport";
import { readArchive, writeArchive } from "./chatimport";
import { attachmentDir, mapLimit, saveImage } from "./localimages";
import { sourcePages } from "./sources";
import { libraryMode } from "./utils";
import { areaOfSource, folderForMaterial } from "./areafolders";
import { asArray, isBloggerPage } from "./utils";

/** who wrote a note: its 来源 link (or 作者, written by older versions) */
export function authorOfNote(p: FlowKitPlugin, f: TFile): string {
	const front = fm(p.app, f);
	const src = asArray(front["来源"]).map((v) => v.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim()).find(Boolean);
	return src || String(front["作者"] ?? "").trim();
}

/** Prefer the original author. Never use commenter names or commenter IDs. */
export async function resolveXhsSource(p: FlowKitPlugin, detail: XhsDetail | undefined, rows: XhsNote["rows"] = []): Promise<string> {
	const names = new Set<string>(), ids = new Set<string>(), accounts = new Set<string>();
	const add = (set: Set<string>, value?: string) => {
		if (value?.trim()) set.add(value.trim());
	};
	const profileId = (link?: string) => link?.match(/^https?:\/\/(?:www\.)?xiaohongshu\.com\/user\/profile\/([\w-]+)(?=[/?#)\s]|$)/i)?.[1];
	add(names, detail?.author);
	add(ids, detail?.authorId);
	add(ids, profileId(detail?.authorLink));
	add(accounts, detail?.redId);
	for (const row of rows) {
		add(names, row.博主昵称);
		add(names, row.笔记作者昵称);
		add(ids, row.博主ID);
		add(ids, row.笔记作者ID);
		add(ids, profileId(row.博主链接));
		add(ids, profileId(row.笔记作者链接));
		add(accounts, row.博主小红书号);
	}
	if ([names, ids, accounts].some(set => set.size > 1)) return "";
	if (names.size) {
		const name = [...names][0];
		return /[\x00-\x1f\\/"[\]#|^]/.test(name) || name === "." || name === ".." ? "" : name;
	}
	if (!ids.size && !accounts.size) return "";
	const hits = new Set<string>();
	for (const page of sourcePages(p).filter(isBloggerPage)) {
		const text = await p.app.vault.cachedRead(page).catch(() => "");
		const link = text.match(/^> \[!blogger\][+-]?[^\n]*?\((https?:\/\/[^\s)]+)/mi)?.[1];
		const account = text.match(/^> 小红书号[：: \t]+([\w-]+)/m)?.[1];
		if (ids.has(profileId(link) ?? "") || accounts.has(account ?? "")) hits.add(page.basename);
	}
	return hits.size === 1 ? [...hits][0] : "";
}

async function fillSource(p: FlowKitPlugin, file: TFile, name: string) {
	if (!name || authorOfNote(p, file)) return;
	await p.app.fileManager.processFrontMatter(file, front => {
		if (!asArray(front["来源"]).some(s => s.trim()) && !String(front["作者"] ?? "").trim())
			front["来源"] = ["[[" + name + "]]"];
	});
}

function folderFor(p: FlowKitPlugin, author: string, selected?: string): string {
	if (libraryMode(p.settings)) return folderForMaterial(p, selected ?? null);
	const page = author ? sourcePages(p).find((f) => f.basename === sanitizeFileName(author)) : null;
	if (page) {
		const area = areaOfSource(p, page.basename);
		if (area) return folderForMaterial(p, area, page.basename);
	}
	if (p.settings.layout === "area-folders" && p.app.vault.getFolderByPath("资源")) return "资源";
	return p.settings.dirs.note || "笔记";
}

const sourceYaml = (author: string) => (author ? ["来源:", `  - "[[${author.replace(/"/g, "")}]]"`] : []);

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
	/** the note's own details (社媒助手 笔记数据), when imported */
	detail?: XhsDetail;
}

/** 社媒助手's note details: who wrote it, its pictures and counts */
export interface XhsDetail {
	id: string;
	link: string;
	type: string;
	title: string;
	body: string;
	likes: number | null;
	collects: number | null;
	comments: number | null;
	shares: number | null;
	published: string;
	updated: string;
	ip: string;
	authorId: string;
	authorLink: string;
	author: string;
	redId: string;
	fans: number | null;
	liked: number | null;
	bio: string;
	cover: string;
	images: string[];
	video: string;
	/** every field as exported */
	raw: Record<string, string>;
}

const DETAIL_KEYS = ["笔记ID", "笔记链接", "笔记类型", "笔记标题", "笔记内容", "点赞量", "收藏量", "评论量", "分享量", "发布时间", "更新时间", "IP地址", "博主ID", "博主链接", "博主昵称", "图片数量", "笔记封面链接", "笔记图片链接", "视频链接", "笔记视频链接", "小红书号", "粉丝数", "获赞与收藏", "博主简介"];

function toDetail(r: Record<string, string>): XhsDetail | null {
	const g = (k: string) => (r[k] ?? "").trim();
	const num = (k: string) => (g(k) === "" || Number.isNaN(Number(g(k))) ? null : Number(g(k)));
	const id = g("笔记ID") || g("笔记链接").match(/\/(?:explore|discovery\/item)\/([0-9a-f]+)/)?.[1] || "";
	if (!id) return null;
	const urls = (s: string) => s.split(/[\s,，;；]+(?=https?:)|\n+/).map((x) => x.trim()).filter((x) => /^https?:/.test(x));
	return {
		id,
		link: g("笔记链接"),
		type: g("笔记类型"),
		title: g("笔记标题"),
		body: g("笔记内容"),
		likes: num("点赞量"),
		collects: num("收藏量"),
		comments: num("评论量"),
		shares: num("分享量"),
		published: g("发布时间"),
		updated: g("更新时间"),
		ip: g("IP地址"),
		authorId: g("博主ID"),
		authorLink: g("博主链接") || profile(g("博主ID")),
		author: g("博主昵称"),
		redId: g("小红书号"),
		fans: num("粉丝数"),
		liked: num("获赞与收藏"),
		bio: g("博主简介"),
		cover: g("笔记封面链接"),
		images: [...new Set(urls(g("笔记图片链接")))],
		video: g("视频链接") || g("笔记视频链接"),
		raw: r,
	};
}

/** a 笔记数据 CSV (one note per row), or the same fields pasted as 「键：值」 lines */
export function parseXhsDetails(text: string): XhsDetail[] | null {
	const t = text.replace(/^\uFEFF/, "");
	const firstLine = t.split(/\r?\n/, 1)[0];
	if (firstLine.includes(",") && firstLine.includes("笔记ID") && /(博主昵称|博主ID|博主链接|小红书号)/.test(firstLine) && !firstLine.includes("评论ID")) {
		const rows = parseCsv(t);
		const head = rows[0].map((h) => h.trim());
		return rows.slice(1).map((r) => toDetail(Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])))).filter((d): d is XhsDetail => !!d);
	}
	// 「笔记ID：…」 lines; a value may run over several lines (笔记内容, 博主简介)
	if (!/^\s*笔记ID[：:]/m.test(t) || !/(博主昵称|博主ID|博主链接|小红书号)[：:]/.test(t)) return null;
	const out: XhsDetail[] = [];
	let cur: Record<string, string> = {};
	let key = "";
	const flush = () => {
		const d = toDetail(cur);
		if (d) out.push(d);
		cur = {};
	};
	for (const line of t.split(/\r?\n/)) {
		const m = line.match(/^\s*([^：:\s]{2,8})[：:](.*)$/);
		if (m && DETAIL_KEYS.includes(m[1])) {
			if (m[1] === "笔记ID" && cur["笔记ID"]) flush();
			key = m[1];
			cur[key] = m[2].trim();
		} else if (key) cur[key] = cur[key] ? `${cur[key]}\n${line}` : line;
	}
	flush();
	return out;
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
/** the note's 话题: from the export's 笔记话题 column and the 「#…[话题]#」 marks in the text */
export function topicsOf(n: XhsNote): string[] {
	const fromText = [...(n.body || n.detail?.body || "").matchAll(/#([^#\s[]+)\[话题\]#/g)].map((m) => m[1]);
	const fromCol = [...(n.topics ?? []), ...String(n.detail?.raw?.["笔记话题"] ?? "").split(/[,，]/)].map((x) => x.trim());
	return [...new Set([...fromText, ...fromCol].filter(Boolean))];
}

/** 「话题　人脉 · 扩建人脉圈子」: plain grey text, not Obsidian tags (bloggers add them for reach, not meaning) */
export function topicsLine(topics: string[]): string {
	return topics.length ? `<span class="fk-meta">话题　${topics.join(" · ")}</span>` : "";
}

/** the post text without its 话题 marks, then the 话题 line */
function postBody(n: XhsNote): string {
	const text = xhsEmoji(n.body)
		.replace(/[ \t]*#[^#\s[]+\[话题\]#/g, "")
		.replace(/[ \t]+$/gm, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	const line = topicsLine(topicsOf(n));
	return [text, line].filter(Boolean).join("\n\n");
}

/**
 * Notes imported before: their 话题 had become Obsidian tags (#人脉). Take them out of the text and
 * put the grey 话题 line under it instead; tags you added yourself (not 话题 of this note) stay.
 */
export async function untagTopics(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("xhs-untag-topics")) return 0;
	let changed = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const id = xhsNoteId(p, f);
		if (!id) continue;
		const raw = (await readArchive(p, `xhs-${id}`).catch(() => null)) as XhsNote | null;
		if (!raw) continue;
		const ordered = topicsOf(upgrade(raw));
		if (!ordered.length) continue;
		const topics = [...ordered].sort((a, b) => b.length - a.length); // longest first: #人脉圈子 before #人脉
		await p.app.vault.process(f, (doc) => {
			if (/^<span class="fk-meta">话题/m.test(doc)) return doc;
			const cut = doc.search(/^## 评论/m);
			let head = cut >= 0 ? doc.slice(0, cut) : doc;
			const tail = cut >= 0 ? doc.slice(cut) : "";
			const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			for (const t of topics) head = head.replace(new RegExp(`[ \\t]*#${esc(t)}(?![^\\s#])`, "g"), "");
			head = head.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
			// the 话题 line goes right before the pictures (a line of ![[…]]) or before 「## 评论」
			const line = topicsLine(ordered);
			const pics = head.match(/^!\[\[[^\n]*$/m);
			if (pics) head = head.replace(pics[0], `${line}\n\n${pics[0]}`);
			else head = `${head.replace(/\s+$/, "")}\n\n${line}\n\n`;
			return `${head.replace(/\n{3,}/g, "\n\n")}${tail}`;
		});
		changed++;
	}
	(s.done ??= []).push("xhs-untag-topics");
	await p.saveSettings();
	return changed;
}

function commentText(c: XhsComment): string {
	const t = xhsEmoji(c.text);
	// a reply inside a thread that answers someone other than the thread starter
	const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
	return c.top && c.quoteId && c.quoteId !== c.top && c.quoteUser ? `<span class="fk-reply-to">回复 ${esc(c.quoteUser)}</span> ${t}` : t;
}

export function xhsCommentsMarkdown(n: XhsNote, author = ""): { md: string; count: number } {
	const at = (s: string) => (s ? moment(s, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null);
	const who = author.replace(/^\[\[|\]\]$/g, "").trim();
	const msg = (c: XhsComment): RMsg => ({
		name: c.userLink ? `[${c.user.replace(/[[\]]/g, "")}](${c.userLink})` : c.user,
		meta: c.ip,
		isAuthor: !!who && c.user === who,
		at: at(c.time),
		text: commentText(c),
		images: [],
		kids: [],
	});
	const byTime = (a: XhsComment, b: XhsComment) => a.time.localeCompare(b.time);
	// newest thread first; inside a thread the replies read in order
	const tops = n.comments.filter((c) => !c.top).sort((a, b) => byTime(b, a));
	const topIds = new Set(tops.map((c) => c.id));
	const roots: RMsg[] = tops.map((t) => {
		const m = msg(t);
		const kids = n.comments.filter((c) => c.top === t.id).sort(byTime);
		m.kids = kids.map(msg);
		// 小红书 says there are more replies than were exported (usually ones not expanded)
		if (t.subCount != null && t.subCount > kids.length) m.text += `\n\n<span class="fk-meta">还有 ${t.subCount - kids.length} 条回复没有导出</span>`;
		return m;
	});
	// replies whose first-level comment is missing from the export: show them on their own
	for (const c of n.comments.filter((c) => c.top && !topIds.has(c.top)).sort((a, b) => byTime(b, a))) roots.push(msg(c));
	if (!roots.length) return { md: "", count: 0 };
	const md = renderThread(roots, { days: false, burstMinutes: -1, timeInTitle: true, thread: true, stamp: (t) => t.format("M/D HH:mm") });
	return { md, count: n.comments.length };
}

/** 「发布于 11/20 07:57 · 点赞 1 · 评论 9（导出 9）」: the counts as they were at export time */
const FMT = ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"];

/** when the note went up (社媒助手 writes Beijing time in both exports) */
export function publishedAt(n: XhsNote, _tz = 480) {
	for (const s of [n.time, n.detail?.published]) {
		if (!s) continue;
		const t = moment(s, FMT);
		if (t.isValid()) return t;
	}
	return null;
}

export function infoLine(n: XhsNote, tz = 480): string {
	const d = n.detail;
	const parts: string[] = [];
	const t = publishedAt(n, tz);
	if (t) parts.push(`发布于 ${t.format("YYYY-MM-DD HH:mm")}`);
	if (d?.ip) parts.push(d.ip);
	const likes = d?.likes ?? n.likes;
	if (likes != null) parts.push(`点赞 ${likes}`);
	if (d?.collects != null) parts.push(`收藏 ${d.collects}`);
	const total = d?.comments ?? n.commentTotal;
	const got = n.comments.length;
	if (total != null) parts.push(`评论 ${total}${got && total !== got ? `（导出 ${got}）` : ""}`);
	// the moment these numbers were taken: 社媒助手's 采集时间 when there is one
	const taken = d?.raw?.["采集时间"] ? moment(d.raw["采集时间"], FMT) : null;
	parts.push(`导出于 ${(taken?.isValid() ? taken : moment()).format("YYYY-MM-DD HH:mm")}`);
	return `<span class="fk-meta">${parts.join(" · ")}</span>`;
}

/** the 博主 card: name (opens the profile), followers, likes, 小红书号 and bio; folded by default */
export function authorCard(d: XhsDetail): string {
	const name = d.authorLink ? `[${d.author.replace(/[[\]]/g, "")}](${d.authorLink})` : d.author;
	const stats = [d.fans != null ? `粉丝 ${d.fans}` : "", d.liked != null ? `获赞与收藏 ${d.liked}` : ""].filter(Boolean).join(" · ");
	const lines = [`> [!blogger]- **${name}**${stats ? ` *${stats}*` : ""}`];
	if (d.redId) lines.push(`> 小红书号 ${d.redId}`);
	if (d.bio) lines.push(...(d.redId ? [">"] : []), ...d.bio.split(/\n+/).map((l) => `> ${xhsEmoji(l.trim())}`));
	return lines.join("\n");
}

const CARD_RE = /^> \[!(?:blogger\][-+]?|quote\][-+]? 博主 · )[^\n]*(?:\n>[^\n]*)*\n?/m;

function placeCard(doc: string, card: string): string {
	if (CARD_RE.test(doc)) return doc.replace(CARD_RE, `${card}\n`);
	const info = doc.match(INFO_RE);
	if (info) return doc.replace(INFO_RE, `${info[0]}\n\n${card}`);
	const fmEnd = doc.match(/^---\n[\s\S]*?\n---\n?/)?.[0] ?? "";
	return `${fmEnd}${card}\n\n${doc.slice(fmEnd.length).replace(/^\n+/, "")}`;
}

/** the info line: 「<span class="fk-meta">发布于 … 导出于 …</span>」 (older versions wrote it in *italics*) */
const INFO_RE = /^(?:\*|<span class="fk-meta">)发布于[^\n]*导出于[^\n]*(?:\*|<\/span>)[ \t]*$/m;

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
	const merged: XhsNote = { ...n, body: n.body || old?.body || "", comments: [...byId.values()], rows: [...rows.values()], detail: n.detail ?? old?.detail };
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
	const c = xhsCommentsMarkdown(note, authorOfNote(p, f) || note.detail?.author || "");
	await p.app.vault.process(f, (doc) => {
		let d = placeComments(doc, c.md, c.count);
		if (note.detail?.author) d = placeCard(d, authorCard(note.detail));
		// the info line keeps its export time; older notes get one
		if (!INFO_RE.test(d)) d = placeInfo(d, infoLine(note));
		return d;
	});
	return true;
}

/**
 * Notes written before the page polish: the *italic* info line becomes a quiet meta line, the 博主
 * card its own callout, and pictures on separate lines one paragraph (a grid). Source pages too.
 */
export async function polishXhsPages(p: FlowKitPlugin): Promise<number> {
	const s = p.settings;
	if ((s.done ?? []).includes("xhs-polish-1")) return 0;
	let n = 0;
	for (const f of p.app.vault.getMarkdownFiles()) {
		const t = await p.app.vault.cachedRead(f);
		if (!/^\*发布于[^\n]*\*[ \t]*$|^> \[!quote\][-+]? 博主 · /m.test(t) && !(xhsNoteId(p, f) && /^!\[\[[^\]\n]+\]\][ \t]*\n!\[\[/m.test(t))) continue;
		await p.app.vault.process(f, (x) => {
			let y = x.replace(/^\*(发布于[^\n]*)\*[ \t]*$/gm, '<span class="fk-meta">$1</span>');
			y = y.replace(/^> \[!quote\]([-+]?) 博主 · ([^\n]*?)((?: · (?:粉丝|获赞与收藏) [^\n·]+)*)[ \t]*$/gm, (_m, fold, name, stats) => {
				const st = String(stats).replace(/^ · /, "");
				return `> [!blogger]${fold} **${name}**${st ? ` *${st}*` : ""}`;
			});
			if (xhsNoteId(p, f)) y = y.replace(/^(?:!\[\[[^\]\n]+\]\][ \t]*\n)+!\[\[[^\]\n]+\]\][ \t]*$/gm, (block) => block.split(/\n/).map((l) => l.trim()).join(" "));
			return y;
		});
		n++;
	}
	(s.done ??= []).push("xhs-polish-1");
	await p.saveSettings();
	return n;
}

export async function rerenderXhsNotes(p: FlowKitPlugin, flag = "xhs-threads-2"): Promise<number> {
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

export async function importXhs(p: FlowKitPlugin, notes: XhsNote[], selected?: string): Promise<XhsImportResult> {
	const res: XhsImportResult = { created: [], updated: [], comments: 0, short: 0 };
	for (const n0 of notes) {
		const n = await archive(p, n0).catch(() => n0);
		res.comments += n0.comments.length;
		if (n0.commentTotal != null && n0.commentTotal > n0.comments.length) res.short += n0.commentTotal - n0.comments.length;
		const existing = findNote(p, n);
		const author = (existing ? authorOfNote(p, existing) : "") || await resolveXhsSource(p, n.detail, n.rows);
		const c = xhsCommentsMarkdown(n, author);
		if (existing) {
			await fillSource(p, existing, author);
			await p.app.vault.process(existing, (doc) => placeInfo(placeComments(doc, c.md, c.count), infoLine(n)));
			res.updated.push(existing);
			continue;
		}
		const date = n.time ? moment(n.time, ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD HH:mm"]) : null;
		const yaml = [
			"---",
			...(date?.isValid() ? [`日期: "${date.format("YYYY-MM-DD")}"`] : []),
			...(n.link ? [`链接: "${n.link}"`] : []),
			...sourceYaml(author),
			"---",
		].join("\n");
		const doc = placeComments(`${yaml}\n${infoLine(n)}\n\n${n.detail?.author ? `${authorCard(n.detail)}\n\n` : ""}${postBody(n)}`, c.md, c.count);
		const folder = folderFor(p, author, selected);
		await ensureFolder(p.app, folder);
		const title = sanitizeFileName(n.title || `小红书 ${n.id}`).slice(0, 80);
		res.created.push(await writeFile(p.app, await uniquePath(p.app, folder, title), doc));
	}
	return res;
}

/** the note's pictures, downloaded next to its author's other attachments (达人MO-1120-0757-1.jpg) */
async function notePictures(p: FlowKitPlugin, n: XhsNote): Promise<{ embeds: string[]; failed: number }> {
	const d = n.detail;
	if (!d?.images.length) return { embeds: [], failed: 0 };
	const who = d.author || "小红书";
	const at = publishedAt(n, p.settings.chatTz ?? 480);
	const dir = attachmentDir(p, who);
	const embeds: string[] = [];
	let failed = 0;
	await mapLimit(d.images, 3, async (u, i) => {
		const name = `${who}-${at ? at.format("MMDD-HHmm") : n.id.slice(-6)}-${i + 1}`;
		const have = ["jpg", "png", "webp", "gif", "avif"].map((e) => normalizePath(`${dir}/${sanitizeFileName(name)}.${e}`)).find((x) => p.app.vault.getAbstractFileByPath(x));
		const path = have ?? (await saveImage(p, u, name, who));
		if (path) embeds[i] = `![[${path.split("/").pop()}]]`;
		else {
			embeds[i] = `![](${u})`;
			failed++;
		}
	});
	return { embeds: embeds.filter(Boolean), failed };
}

/** put the pictures right under the post text, before 「## 评论」, once */
function placePictures(doc: string, embeds: string[]): string {
	if (!embeds.length) return doc;
	const missing = embeds.filter((e) => !doc.includes(e));
	if (!missing.length) return doc;
	// one line: in reading view several pictures in one paragraph show as a grid
	const block = missing.join(" ");
	const m = doc.match(/^## 评论[^\n]*$/m);
	if (!m) return `${doc.replace(/\s+$/, "")}\n\n${block}\n`;
	const head = doc.slice(0, m.index!).replace(/\s+$/, "");
	return `${head}\n\n${block}\n\n${doc.slice(m.index!)}`;
}

export interface XhsDetailResult {
	created: TFile[];
	updated: TFile[];
	pictures: number;
	failed: number;
}

/** import 笔记数据: author, pictures, counts and the 博主 card, into the same note as the comments */
export async function importXhsDetails(p: FlowKitPlugin, details: XhsDetail[], selected?: string): Promise<XhsDetailResult> {
	const tz = p.settings.chatTz ?? 480;
	const res: XhsDetailResult = { created: [], updated: [], pictures: 0, failed: 0 };
	for (const input of details) {
		const d = { ...input };
		const old = (await readArchive(p, `xhs-${d.id}`).catch(() => null)) as XhsNote | null;
		const base: XhsNote = old
			? upgrade(old)
			: { id: d.id, title: d.title, body: d.body, link: d.link, time: "", likes: null, commentTotal: null, topics: [], comments: [], rows: [] };
		const originalName = d.author;
		d.author = await resolveXhsSource(p, d, base.rows);
		const n: XhsNote = { ...base, title: base.title || d.title, body: d.body || base.body, link: base.link || d.link, detail: d };
		await writeArchive(p, `xhs-${d.id}`, JSON.stringify(n)).catch(() => {});
		// a followed blogger's page shows their latest profile card
		const page = originalName && d.author ? sourcePages(p).find((f) => f.basename === sanitizeFileName(d.author)) : null;
		if (page) {
			const card = authorCard(d).replace(/^> \[!blogger\]- /, "> [!blogger]+ ");
			await p.app.vault.process(page, (doc) => (CARD_RE.test(doc) ? doc.replace(CARD_RE, `${card}\n`) : `${card}\n\n${doc.replace(/^\n+/, "")}`));
		}
		const pics = await notePictures(p, n);
		res.pictures += pics.embeds.length - pics.failed;
		res.failed += pics.failed;
		const existing = findNote(p, n);
		if (existing) {
			await fillSource(p, existing, d.author);
			const c = xhsCommentsMarkdown(n, authorOfNote(p, existing) || d.author);
			await p.app.vault.process(existing, (doc) => {
				let x = placeInfo(doc, infoLine(n, tz));
				if (d.author) x = placeCard(x, authorCard(d));
				x = placePictures(x, pics.embeds);
				return n.comments.length ? placeComments(x, c.md, c.count) : x;
			});
			res.updated.push(existing);
			continue;
		}
		const at = publishedAt(n, tz);
		const yaml = ["---", ...(at ? [`日期: "${at.format("YYYY-MM-DD")}"`] : []), ...(n.link ? [`链接: "${n.link}"`] : []), ...sourceYaml(d.author), "---"].join("\n");
		let doc = `${yaml}\n${infoLine(n, tz)}\n\n${d.author ? `${authorCard(d)}\n\n` : ""}${postBody(n)}\n`;
		doc = placePictures(doc, pics.embeds);
		if (n.comments.length) {
			const c = xhsCommentsMarkdown(n, d.author);
			doc = placeComments(doc, c.md, c.count);
		}
		const folder = folderFor(p, d.author, selected);
		await ensureFolder(p.app, folder);
		const title = sanitizeFileName(n.title || `小红书 ${n.id}`).slice(0, 80);
		res.created.push(await writeFile(p.app, await uniquePath(p.app, folder, title), doc));
	}
	return res;
}

export function xhsDetailSummary(r: XhsDetailResult): string {
	const parts: string[] = [];
	if (r.created.length) parts.push(`新增 ${r.created.length} 篇小红书笔记`);
	if (r.updated.length) parts.push(`补全 ${r.updated.length} 篇的作者、图片和数据`);
	if (r.pictures) parts.push(`下载 ${r.pictures} 张图片`);
	if (r.failed) parts.push(`${r.failed} 张没下载下来，下次导入再试`);
	return parts.join("；") || "没有新内容";
}

export function xhsSummary(r: XhsImportResult): string {
	const parts: string[] = [];
	if (r.created.length) parts.push(`新增 ${r.created.length} 篇小红书笔记`);
	if (r.updated.length) parts.push(`更新 ${r.updated.length} 篇的评论`);
	parts.push(`共 ${r.comments} 条评论`);
	parts.push(r.short ? `比小红书显示的少 ${r.short} 条，可能有回复没展开，或评论被删除` : "和小红书显示的评论数对得上");
	return parts.join("；");
}
