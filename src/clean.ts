import { localizeMarkdown } from "./localimages";
import { nestReplies, renderThread, RMsg } from "./chatrender";
import { Editor, MarkdownView, Notice } from "obsidian";
import { moment, Moment } from "./moment";
import type FlowKitPlugin from "./main";
import { asArray, fm, parseDate } from "./utils";

/**
 * Turn text pasted from social / chat pages (Substack chat, 小红书, 微博, X, Telegram…)
 * into a readable note: drop reaction counters and UI words, resolve relative times,
 * turn "name + time" lines into headings and show other people's replies as quotes.
 */

export const IMG_WIDTH = 360;
const cnWeek = (d: Moment) => `周${"日一二三四五六"[d.day()]}`;
const EMOJI = /\p{Extended_Pictographic}|️|‍|\p{Emoji_Modifier}/u;
const ONLY_REACTIONS = /^[\s\d.,万kK+]*$/;
const UI_WORDS = new Set([
	"作者", "回复", "赞", "点赞", "收藏", "分享", "转发", "评论", "举报", "展开", "收起", "关注", "已关注", "置顶", "翻译",
	"查看更多回复", "展开更多回复", "展开回复", "加载更多", "Reply", "Like", "Share", "Repost", "Author", "Show more", "Follow",
	"Drop file here to upload", "说点什么...", "说点什么…", "写评论", "发送", "复制链接",
]);

const TIME_PATTERNS: [RegExp, (m: RegExpMatchArray, base: Moment) => Moment][] = [
	[/^(?:今天|Today)\s*(\d{1,2}:\d{2})$/i, (m, b) => at(b.clone(), m[1])],
	[/^(?:昨天|Yesterday)\s*(\d{1,2}:\d{2})$/i, (m, b) => at(b.clone().subtract(1, "d"), m[1])],
	[/^前天\s*(\d{1,2}:\d{2})$/, (m, b) => at(b.clone().subtract(2, "d"), m[1])],
	[/^(\d+)\s*(?:分钟|min|m)\S*前$|^(\d+)\s*minutes? ago$/i, (m, b) => b.clone().subtract(Number(m[1] ?? m[2]), "m")],
	[/^(\d+)\s*(?:小时|h)\S*前$|^(\d+)\s*hours? ago$/i, (m, b) => b.clone().subtract(Number(m[1] ?? m[2]), "h")],
	[/^(\d+)\s*天前$|^(\d+)\s*days? ago$/i, (m, b) => b.clone().subtract(Number(m[1] ?? m[2]), "d")],
	[/^(\d{1,2})[-/](\d{1,2})\s+(\d{1,2}:\d{2})$/, (m, b) => at(b.clone().month(Number(m[1]) - 1).date(Number(m[2])), m[3])],
	[/^(\d{1,2})-(\d{1,2})$/, (m, b) => at(b.clone().month(Number(m[1]) - 1).date(Number(m[2])), "00:00")],
	[/^(\d{1,2})月(\d{1,2})日\s*(\d{1,2}:\d{2})?$/, (m, b) => at(b.clone().month(Number(m[1]) - 1).date(Number(m[2])), m[3] ?? "00:00")],
	[/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\s+(\d{1,2}:\d{2}))?$/, (m, b) => at(moment(`${m[1]}-${m[2]}-${m[3]}`, "YYYY-M-D"), m[4] ?? "00:00")],
	[/^(\d{1,2}:\d{2})$/, (m, b) => at(b.clone(), m[1])],
	[/^(?:星期|周)[一二三四五六日天]\s*(\d{1,2}:\d{2})?$/, (m, b) => at(b.clone(), m[1] ?? "00:00")],
];

function at(d: Moment, hm: string): Moment {
	const [h, mi] = hm.split(":").map(Number);
	return d.hour(h).minute(mi).second(0);
}

/** strip "编辑于" prefixes and "IP属地 广东" / " 浙江" style suffixes some platforms put around the time */
function stripPlace(s: string): string {
	return s
		.replace(/^(?:作者|Author|博主|楼主)\s*/i, "")
		.replace(/^(?:编辑于|发布于|发表于|更新于)\s*/, "")
		.replace(/\s*(?:·|IP属地[:：]?|来自)?\s*[\u4e00-\u9fa5]{2,6}$/, (m, off, str) => (/\d/.test(str.slice(0, off)) ? "" : m))
		.trim();
}

export function parseTime(line: string, base: Moment): Moment | null {
	const s = stripPlace(line.trim());
	for (const [re, fn] of TIME_PATTERNS) {
		const m = s.match(re);
		if (m) {
			const d = fn(m, base);
			return d.isValid() ? d : null;
		}
	}
	return null;
}

/** small square pictures next to names: avatars / profile pics */
function isAvatarUrl(url: string): boolean {
	if (/avatar|profile|headimg|\/user\/|userpic|sns-avatar/i.test(url)) return true;
	const w = url.match(/[?,_/&]w[_=](\d+)/i);
	const h = url.match(/[?,_/&]h[_=](\d+)/i);
	return !!w && Number(w[1]) <= 160 && (!h || Number(h[1]) <= 160);
}

/** work on the whole text before splitting into lines: links that wrap pictures / span several lines */
function preClean(t: string): string {
	return (
		t
			// [ ![](avatar) ](/@user)  — a link whose only content is a picture (also across lines)
			.replace(/\[\s*(?:!\[[^\]]*\]\([^)]*\)\s*)+\]\([^)]*\)/g, "")
			// [\n\nMistery\n\n](/@user)  → [Mistery](/@user)
			.replace(/\[\s*\n\s*([^\[\]\n]{1,60}?)\s*\n\s*\]\(([^)]*)\)/g, "[$1]($2)")
			// standalone avatar pictures
			.replace(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g, (m, url) => (isAvatarUrl(url) ? "" : m))
			// leftovers of broken link wrappers
			.replace(/^\s*\[\s*$/gm, "")
			.replace(/^\s*\]\([^)]*\)\s*$/gm, "")
	);
}

/** already formatted as [!chat] cards: only drop avatar leftovers inside them */
function recleanCards(t: string): string {
	const out = t
		.split("\n")
		.filter((l) => {
			const m = l.match(/^>\s?(.*)$/);
			if (!m) return true;
			const c = m[1].trim();
			if (c === "[" || /^\]\([^)]*\)$/.test(c)) return false;
			const img = c.match(/^!\[[^\]]*\]\(([^)\s]+)[^)]*\)$/);
			return !(img && isAvatarUrl(img[1]));
		})
		.join("\n");
	// collapse runs of empty quote lines, and empty lines right after a card title
	return out
		.replace(/(\n>[ \t]*)+(?=\n>[ \t]*\S)/g, "\n>") // runs of empty quote lines → one
		.replace(/(> \[!chat\][^\n]*)(\n>[ \t]*)+(?=\n)/g, "$1") // empty line right after a title
		.replace(/(\n>[ \t]*)+(?=\n(?!>)|$)/g, ""); // empty quote lines at the end of a card
}

function linkText(line: string): string | null {
	const m = line.trim().match(/^\[([^\]]{1,40})\]\([^)]*\)$/);
	return m ? m[1].trim() : null;
}

function isReactionLine(line: string): boolean {
	const t = line.trim();
	if (!t || !EMOJI.test(t)) return false;
	return ONLY_REACTIONS.test(t.replace(new RegExp(EMOJI.source, "gu"), ""));
}

function isNoise(line: string): boolean {
	const t = line.trim();
	if (!t) return false;
	if (/^\[\s*\]\([^)]*\)$/.test(t) || t === "[]") return true; // empty links
	if (/^!\[[^\]]*\]\([^)]*(?:avatar|emoji|profile|icon)[^)]*\)$/i.test(t)) return true; // avatars
	if (UI_WORDS.has(t)) return true;
	if (/^(?:共\s*)?\d+\s*(?:条回复|条评论|replies|回复|赞|likes?|评论)$/i.test(t)) return true;
	if (/^[\d.,万kK]+$/.test(t)) return true; // a bare counter left from a reaction
	return isReactionLine(t);
}

/** a short line that looks like a person's name (no sentence punctuation) */
function looksLikeName(line: string): string | null {
	const lt = linkText(line);
	if (lt) return lt;
	const t = line.trim().replace(/^@/, "");
	if (!t || t.length > 24) return null;
	if (/[，。！？,.!?：:；;、（）()“”"'《》#]/.test(t) || /\s{2,}/.test(t)) return null;
	if (/^\d/.test(t)) return null;
	return t;
}

export interface CleanOptions {
	/** the main author (their posts become headings, others become quoted replies) */
	author?: string;
	/** "now" for relative times (defaults to the note's creation time) */
	base: Moment;
	/** heading level for each post (default 3) */
	level?: number;
}

interface Block {
	name: string | null;
	time: Moment | null;
	lines: string[];
}

export function cleanSocialText(input: string, opts: CleanOptions): string {
	return cleanSocial(input, opts).text;
}

export function cleanSocial(input: string, opts: CleanOptions): { text: string; first: Moment | null } {
	if (/^>\s*\[!chat\]/m.test(input)) return { text: recleanCards(input), first: null };
	const raw = preClean(input.replace(/\r\n?/g, "\n")).split("\n");
	// names marked as the author ("作者" / "Author" label right after the name)
	const marked = new Set<string>();
	for (let i = 0; i < raw.length; i++) {
		if (/^(作者|Author|博主|楼主)(?:$|\s*\S)/i.test(raw[i].trim()) && (/^(作者|Author|博主|楼主)$/i.test(raw[i].trim()) || parseTime(raw[i], opts.base))) {
			for (let k = i - 1; k >= 0; k--) {
				if (!raw[k].trim()) continue;
				const n = looksLikeName(raw[k]);
				if (n) marked.add(n);
				break;
			}
		}
	}
	// pasted pictures show at full size; give them a reading width (keeps any size already set)
	const lines = raw
		.filter((l) => !isNoise(l))
		.map((l) =>
			l
				.replace(/!\[([^\]|]*)\]\(/g, (_m, alt) => `![${alt}|${IMG_WIDTH}](`)
				.replace(/!\[\[([^\]|]+)\]\]/g, (_m, f) => (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(f) ? `![[${f}|${IMG_WIDTH}]]` : _m)),
		);
	const nextNonEmpty = (i: number) => {
		let j = i + 1;
		while (j < lines.length && !lines[j].trim()) j++;
		return j;
	};

	// mode A (chat): name → time → content.  mode B (comments): name → content → time
	let aScore = 0;
	let bScore = 0;
	for (let i = 0; i < lines.length; i++) {
		if (!looksLikeName(lines[i])) continue;
		const j = nextNonEmpty(i);
		const k = j < lines.length ? nextNonEmpty(j) : lines.length;
		if (j < lines.length && parseTime(lines[j], opts.base)) aScore += linkText(lines[i]) ? 2 : 1;
		else if (k < lines.length && !linkText(lines[j]) && parseTime(lines[k], opts.base)) bScore++;
	}
	const chat = aScore > 0 && aScore >= bScore;
	const aHits = chat ? 1 : 0;
	const blocks: Block[] = chat ? parseChat(lines, opts, nextNonEmpty) : parseComments(lines, opts);

	const tidy = (ls: string[]) => ls.join("\n").replace(/\n{3,}/g, "\n\n").trim();
	const when = (t: Moment | null) => (!t ? "" : t.hour() === 0 && t.minute() === 0 ? t.format("MM-DD") : t.format("MM-DD HH:mm"));
	const out: string[] = [];
	const H = "#".repeat(Math.min(6, opts.level ?? 3));

	let author = opts.author ?? [...marked][0];
	if (!author && aHits > 0) {
		const count = new Map<string, number>();
		for (const bl of blocks) if (bl.name) count.set(bl.name, (count.get(bl.name) ?? 0) + 1);
		author = [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
	}
	const isAuthor = (n: string | null) => !!n && (n === author || marked.has(n));

	/** split a block body into text and the pictures in it */
	const toMsg = (bl: Block, fallbackName: string): RMsg => {
		const images: string[] = [];
		const text: string[] = [];
		for (const l of bl.lines) {
			const only = l.trim().match(/^(!\[[^\]]*\]\([^)]+\)\s*)+$/);
			if (only) for (const m of l.matchAll(/!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) images.push(m[1]);
			else text.push(l);
		}
		const name = bl.name ?? fallbackName;
		return { name, isAuthor: isAuthor(name), at: bl.time, text: tidy(text), images, kids: [] };
	};
	const stamp = (t: Moment) => (t.hour() === 0 && t.minute() === 0 ? t.format("M/D") : t.format("HH:mm"));

	if (aHits > 0) {
		// chat: bursts become cards, a small day line whenever the day changes
		const roots: RMsg[] = [];
		for (const bl of blocks) {
			const body = tidy(bl.lines);
			if (!body && !bl.name) continue;
			if (!bl.name && !bl.time) {
				if (body) out.push(body, "");
				continue;
			}
			roots.push(toMsg(bl, author ?? ""));
		}
		out.push(renderThread(nestReplies(roots), { level: opts.level ?? 3, stamp }));
	} else {
		// first block is the post itself; the rest are comments, replies nested under what they answer
		const comments: RMsg[] = [];
		blocks.forEach((bl, idx) => {
			const body = tidy(bl.lines);
			if (!body) return;
			if (idx === 0) {
				out.push(body, "");
				if (bl.time) out.push(`<span class="fk-meta">发布于 ${when(bl.time)}</span>`, "");
				return;
			}
			comments.push(toMsg(bl, "匿名"));
		});
		if (comments.length) {
			out.push(`${H} 评论`, "");
			out.push(renderThread(nestReplies(comments), { days: false, burstMinutes: -1, timeInTitle: true, stamp: (t) => (t.hour() === 0 && t.minute() === 0 ? t.format("M/D") : t.format("M/D HH:mm")) }));
		}
	}
	const first = blocks.map((b) => b.time).filter((t): t is Moment => !!t).sort((a, b) => a.valueOf() - b.valueOf())[0] ?? null;
	return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n", first };

}

function parseChat(lines: string[], opts: CleanOptions, nextNonEmpty: (i: number) => number): Block[] {
	const blocks: Block[] = [];
	let cur: Block = { name: null, time: null, lines: [] };
	const hasText = (b: Block) => b.lines.some((x) => x.trim());
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i];
		if (!l.trim()) {
			cur.lines.push("");
			continue;
		}
		const name = looksLikeName(l);
		const j = nextNonEmpty(i);
		const t = j < lines.length ? parseTime(lines[j], opts.base) : null;
		if (name && t) {
			if (hasText(cur) || cur.name) blocks.push(cur);
			cur = { name, time: t, lines: [] };
			i = j;
			continue;
		}
		const lone = parseTime(l, opts.base);
		if (lone && !cur.time && !hasText(cur)) {
			cur.time = lone;
			continue;
		}
		if (lone && hasText(cur)) {
			blocks.push(cur);
			cur = { name: cur.name, time: lone, lines: [] };
			continue;
		}
		cur.lines.push(l);
	}
	if (hasText(cur) || cur.name) blocks.push(cur);
	return blocks;
}

function parseComments(lines: string[], opts: CleanOptions): Block[] {
	const blocks: Block[] = [];
	let cur: Block = { name: null, time: null, lines: [] };
	for (const l of lines) {
		const t = l.trim() ? parseTime(l, opts.base) : null;
		if (!t) {
			cur.lines.push(l);
			continue;
		}
		// a time closes the current block; for comments the first line is the commenter
		cur.time = t;
		if (blocks.length > 0) {
			const first = cur.lines.findIndex((x) => x.trim());
			const rest = cur.lines.slice(first + 1).some((x) => x.trim());
			const n = first >= 0 ? looksLikeName(cur.lines[first]) : null;
			if (n && rest) {
				cur.name = n;
				cur.lines = cur.lines.slice(first + 1);
			}
		}
		blocks.push(cur);
		cur = { name: null, time: null, lines: [] };
	}
	if (cur.lines.some((x) => x.trim())) blocks.push(cur);
	return blocks;
}

/* ---------- command ---------- */

function noteBase(p: FlowKitPlugin, view: MarkdownView): Moment {
	const f = view.file;
	if (!f) return moment();
	const front = fm(p.app, f);
	const d = parseDate(front["日期"]) ?? parseDate(front["创建日期"]);
	if (d) {
		// date-only properties: keep the clock of "now" so 今天/昨天 still work
		const m = moment(d);
		return front["创建日期"] && !front["日期"] ? moment(f.stat.ctime) : m.hour(23).minute(59);
	}
	return moment(f.stat.ctime);
}

/** the markdown note the user is working in, even if a side panel has focus */
export function targetMarkdown(p: FlowKitPlugin): MarkdownView | null {
	const ws = p.app.workspace;
	const active = ws.getActiveViewOfType(MarkdownView);
	if (active) return active;
	const leaf = ws.getMostRecentLeaf(ws.rootSplit);
	if (leaf?.view instanceof MarkdownView) return leaf.view;
	let found: MarkdownView | null = null;
	ws.iterateRootLeaves((l) => {
		if (!found && l.view instanceof MarkdownView) found = l.view;
	});
	return found;
}

export function cleanCurrent(p: FlowKitPlugin, editor: Editor, view: MarkdownView) {
	const f = view.file;
	const front = f ? fm(p.app, f) : {};
	const author = asArray(front["来源"])[0]?.replace(/^\[\[|\]\]$/g, "").split("|")[0];
	const base = noteBase(p, view);
	let first: Moment | null = null;
	const sel = editor.getSelection();
	if (sel.trim()) {
		const r = cleanSocial(sel, { author, base });
		first = r.first;
		editor.replaceSelection(r.text);
	} else {
		const all = editor.getValue();
		// only the 原文 section when the note has one (clipper template), else the whole body
		const h = all.match(/^(#{1,6})[ \t]*原文[ \t]*$/m);
		let start: number;
		let end: number;
		if (h && h.index !== undefined) {
			start = h.index + h[0].length;
			const rest = all.slice(start);
			const next = rest.match(new RegExp(`^#{1,${h[1].length}}[ \\t]+\\S`, "m"));
			end = next && next.index !== undefined ? start + next.index : all.length;
		} else {
			const m = all.match(/^---\n[\s\S]*?\n---\n?/);
			start = m ? m[0].length : 0;
			end = all.length;
		}
		const r = cleanSocial(all.slice(start, end), { author, base, level: h ? h[1].length + 1 : 3 });
		first = r.first;
		const tail = all.slice(end);
		editor.setValue(`${all.slice(0, start)}\n\n${r.text}${tail ? "\n" + tail : ""}`.replace(/\n{3,}/g, "\n\n"));
	}
	if (f && first && !front["日期"]) {
		const d = first.format("YYYY-MM-DD");
		window.setTimeout(() => void p.app.fileManager.processFrontMatter(f, (fmx) => {
			if (!fmx["日期"]) fmx["日期"] = d;
		}), 300);
	}
	new Notice("已整理：去掉点赞数和按钮文字，时间换成日期，回复排成引用块");
	// pictures: keep a local copy so they survive deleted posts / no network
	if (f) {
		const prefix = author || f.basename.split(/\s*[·・]\s*/)[0] || "图片";
		window.setTimeout(async () => {
			const doc = editor.getValue();
			if (!/!\[[^\]]*\]\(https?:\/\//.test(doc)) return;
			const r = await localizeMarkdown(p, doc, prefix);
			if (r.saved && editor.getValue() === doc) editor.setValue(r.text);
			if (r.saved || r.failed) new Notice(`图片：${r.saved} 张存到本地${r.failed ? `，${r.failed} 张没下载下来` : ""}`);
		}, 400);
	}
}
