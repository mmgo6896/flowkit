import { imageMd } from "./localimages";
import { Moment } from "./moment";

/**
 * One renderer for every chat-like source (Substack chat, 小红书 / X comments, pasted threads).
 * Output is plain markdown callouts (readable anywhere); FlowKit's CSS turns them into a clean feed:
 *  - one card per burst: the same person posting several times within a few minutes is one card
 *  - in a one-person channel the name is left out (it would repeat on every card)
 *  - pictures of one message sit side by side as a strip; click one to see it full size
 *  - replies nest under the message they answer
 */

export interface RMsg {
	name: string;
	isAuthor: boolean;
	at: Moment | null;
	text: string;
	images: string[];
	kids: RMsg[];
	/** shown quietly before the time, e.g. the IP location 「广西」 */
	meta?: string;
}

export interface RenderOptions {
	/** heading level for the day lines (4 → ####) */
	level?: number;
	/** messages from the same person within this many minutes share a card */
	burstMinutes?: number;
	/** put a day line whenever the day changes */
	days?: boolean;
	/** put the time in the card title (comment threads) instead of in front of each message */
	timeInTitle?: boolean;
	/** how a time is written on a card (default HH:mm) */
	stamp?: (t: Moment) => string;
	/** comment threads (小红书 / Substack post comments): styled as threads, not as a chat */
	thread?: boolean;
}

let threadFlag = false;

let stampFn = (t: Moment) => t.format("HH:mm");

const WEEK = "日一二三四五六";
const hm = (t: Moment | null) => (t ? stampFn(t) : "");
const dayOf = (t: Moment | null) => (t ? `${t.format("M月D日")} 周${WEEK[t.day()]}` : "");

function names(msgs: RMsg[], into = new Set<string>()): Set<string> {
	for (const m of msgs) {
		if (m.name) into.add(m.name);
		names(m.kids, into);
	}
	return into;
}

function quote(lines: string[], depth: number): string[] {
	const q = "> ".repeat(depth);
	return lines.flatMap((block) => block.split("\n")).map((l) => (l ? `${q}${l}` : q.trimEnd()));
}

const img = (u: string) => imageMd(u);

/**
 * One card: a burst from one person. Each message starts with its time (*12:13*), which the CSS puts
 * in a narrow column on the left; a time equal to the previous one is left out, and pictures sent in
 * the same minute go on one line so they show as a strip.
 * timeInTitle: comment threads put the (longer) date+time in the card title instead.
 */
function card(burst: RMsg[], depth: number, showName: boolean, timeInTitle: boolean): string[] {
	const first = burst[0];
	const title: string[] = [];
	if (showName) {
		title.push(`**${first.name}**`);
		if (first.isAuthor) title.push("`作者`");
	}
	const when = [first.meta, timeInTitle && first.at ? hm(first.at) : ""].filter(Boolean).join(" · ");
	if (when) title.push(`*${when}*`);
	const kind = !showName && !timeInTitle ? "[!chat|solo]" : threadFlag ? "[!chat|thread]" : "[!chat]";
	const out = [`${"> ".repeat(depth)}${kind} ${title.join(" ")}`.trimEnd()];

	const paras: string[] = [];
	let lastStamp = "";
	let lastImageOnly = -1; // index in paras of the previous picture-only line
	for (const m of burst) {
		const stamp = !timeInTitle && m.at ? hm(m.at) : "";
		const show = stamp && stamp !== lastStamp ? `*${stamp}* ` : "";
		if (stamp) lastStamp = stamp;
		const text = m.text.replace(/\n{3,}/g, "\n\n").trim();
		if (!text && m.images.length && !show && lastImageOnly >= 0) {
			paras[lastImageOnly] += " " + m.images.map(img).join(" ");
			continue;
		}
		if (text) {
			const blocks = text.split(/\n\n+/);
			blocks.forEach((t, i) => paras.push(i === 0 ? `${show}${t}` : t));
			lastImageOnly = -1;
		}
		if (m.images.length) {
			paras.push(`${text ? "" : show}${m.images.map(img).join(" ")}`);
			lastImageOnly = text ? -1 : paras.length - 1;
		}
		for (const k of m.kids) {
			paras.push(card([k], 1, true, true).join("\n"));
			lastImageOnly = -1;
		}
	}
	const body: string[] = [];
	paras.forEach((x, i) => body.push(...(i ? ["", x] : [x])));
	out.push(...quote(body, depth));
	return out;
}

function bursts(msgs: RMsg[], minutes: number): RMsg[][] {
	const out: RMsg[][] = [];
	for (const m of msgs) {
		const cur = out[out.length - 1];
		const last = cur?.[cur.length - 1];
		const close =
			last &&
			last.name === m.name &&
			last.at &&
			m.at &&
			dayOf(last.at) === dayOf(m.at) &&
			Math.abs(m.at.diff(last.at, "minutes")) <= minutes &&
			!last.kids.length;
		if (close) cur.push(m);
		else out.push([m]);
	}
	return out;
}

export function renderThread(roots: RMsg[], opts: RenderOptions = {}): string {
	const H = "#".repeat(Math.min(6, opts.level ?? 4));
	stampFn = opts.stamp ?? ((t: Moment) => t.format("HH:mm"));
	threadFlag = !!opts.thread;
	const solo = names(roots).size <= 1;
	const out: string[] = [];
	let day = "";
	for (const b of bursts(roots, opts.burstMinutes ?? 15)) {
		const d = dayOf(b[0].at);
		if (opts.days !== false && d && d !== day) {
			out.push(`${H} ${d}`, "");
			day = d;
		}
		out.push(...card(b, 1, !solo, opts.timeInTitle ?? !solo), "");
	}
	return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/** "回复 小鱼：…" / "Replying to @jack …" → the name being answered, and the text without that prefix */
export function replyTarget(text: string): { to: string; rest: string } | null {
	const m =
		text.match(/^回复\s*@?([^：:\s]{1,24})\s*[：:]\s*([\s\S]*)$/) ??
		text.match(/^Replying to\s+@(\S+)\s*([\s\S]*)$/i) ??
		text.match(/^@(\S{1,24})\s+([\s\S]*)$/);
	return m ? { to: m[1].replace(/[：:]$/, ""), rest: m[2].trim() } : null;
}

/** flat comments → tree, using "回复 X：" style prefixes */
export function nestReplies(flat: RMsg[]): RMsg[] {
	const roots: RMsg[] = [];
	const seen: RMsg[] = [];
	for (const m of flat) {
		const r = replyTarget(m.text);
		if (r) {
			const parent = [...seen].reverse().find((x) => x.name === r.to);
			if (parent) {
				m.text = r.rest;
				parent.kids.push(m);
				seen.push(m);
				continue;
			}
		}
		roots.push(m);
		seen.push(m);
	}
	return roots;
}
