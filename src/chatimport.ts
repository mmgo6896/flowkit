import { isRemote, mapLimit, saveImage } from "./localimages";
import { kindValue } from "./settings";
import { libraryMode } from "./utils";
import { selectCategory, areaOfSource, folderForMaterial } from "./areafolders";
import { areaNames, datedName } from "./core";
import { App, Modal, Notice, Setting, TFile, TFolder } from "obsidian";
import { moment, Moment } from "./moment";
import type FlowKitPlugin from "./main";
import { ensureSource } from "./sources";
import { asArray, ensureFolder, fm, sanitizeFileName, uniquePath, writeFile } from "./utils";
import { renderThread, RMsg } from "./chatrender";
import { importPosts, parsePostExport, postSummary } from "./postimport";
import { importXhs, importXhsDetails, parseXhsCsv, parseXhsDetails, xhsDetailSummary, xhsSummary } from "./xhsimport";

/**
 * Import a Substack chat thread from the JSON the page itself loads
 * (DevTools → Network → the request with "post" + "replies" → Copy response).
 * Several pages of the same thread can be given at once; they are merged and de-duplicated.
 * Re-importing the same thread only rewrites its 原文 section — 摘要 / 我的想法 stay.
 */

export interface ChatMsg {
	id: string;
	parent: string | null;
	at: Moment;
	name: string;
	isAuthor: boolean;
	text: string;
	images: string[];
}

export interface ChatThread {
	postId: string;
	channelId: string;
	author: string;
	title: string;
	at: Moment;
	link: string;
	messages: ChatMsg[];
	/** ids of messages the author deleted (seen in the data, not shown) */
	deleted: string[];
	/** reply count Substack shows for the post (deleted ones included) */
	reported: number | null;
	/** how many messages this import added that were not in the vault yet */
	added?: number;
}

/** pull every JSON object out of a pasted blob (one or several responses back to back) */
function jsonChunks(text: string): any[] {
	const out: any[] = [];
	let depth = 0;
	let start = -1;
	let inStr = false;
	let esc = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (inStr) {
			if (esc) esc = false;
			else if (c === "\\") esc = true;
			else if (c === '"') inStr = false;
			continue;
		}
		if (c === '"') inStr = true;
		else if (c === "{") {
			if (depth === 0) start = i;
			depth++;
		} else if (c === "}") {
			depth--;
			if (depth === 0 && start >= 0) {
				try {
					out.push(JSON.parse(text.slice(start, i + 1)));
				} catch {
					/* not JSON — skip */
				}
				start = -1;
			}
		}
	}
	return out;
}

/** Substack image urls → a format every device can show (their originals can be .heic) */
function viewable(url: string): string {
	if (!/substack-post-media|substackcdn/.test(url) || /\/image\/fetch\//.test(url)) return url;
	return `https://substackcdn.com/image/fetch/f_auto,q_auto:good,w_1456/${encodeURIComponent(url)}`;
}

/** "11/28付费订阅禁言群（以后每周开一个新群，方便查阅）" → "11-28付费订阅禁言群" */
function shortTitle(body: unknown): string {
	return String(body ?? "")
		.split("\n")[0]
		.replace(/[（(][^）)]*[）)]/g, "")
		.replace(/\//g, "-")
		.trim()
		.slice(0, 40);
}

export function parseSubstackChat(text: string, tz = 480): ChatThread[] {
	const T = (v: unknown) => moment(v as string).utcOffset(tz);
	const threads = new Map<string, ChatThread>();
	for (const j of jsonChunks(text)) {
		const cp = j?.post?.communityPost;
		const replies: any[] = Array.isArray(j?.replies) ? j.replies : Array.isArray(j?.comments) ? j.comments : [];
		const postId: string | undefined = cp?.id ?? replies[0]?.comment?.post_id;
		if (!postId) continue;
		let t = threads.get(postId);
		if (!t) {
			const author = cp?.user?.name ?? j?.post?.user?.name ?? "";
			const channel = cp?.channel_id ?? replies[0]?.trackingParameters?.item_community_channel_id ?? "";
			t = {
				postId,
				channelId: channel,
				author,
				title: shortTitle(cp?.body),
				at: T(cp?.created_at ?? replies[replies.length - 1]?.comment?.created_at),
				link: channel ? `https://substack.com/chat/group/${channel}/post/${postId}` : "",
				messages: [],
				deleted: [],
				reported: null,
			};
			threads.set(postId, t);
		} else {
			if (!t.author && cp?.user?.name) t.author = cp.user.name;
			if (!t.title && cp?.body) t.title = shortTitle(cp.body);
		}
		if (typeof cp?.comment_count === "number") t.reported = Math.max(t.reported ?? 0, cp.comment_count);
		const authorId = cp?.user_id ?? cp?.user?.id;
		for (const r of replies) {
			const c = r?.comment;
			if (c?.id && c.status === "deleted") {
				if (!t.deleted.includes(c.id)) t.deleted.push(c.id);
				continue;
			}
			if (!c?.id || t.messages.some((x) => x.id === c.id)) continue;
			const imgs = new Set<string>();
			for (const a of [...(c.mediaAttachments ?? []), ...(c.media_uploads ?? []), ...(c.threadMediaUploads ?? [])]) {
				if (a?.url && (a.type ?? "image") === "image") imgs.add(a.url);
			}
			const text = String(c.body ?? c.raw_body ?? "").trim();
			if (!text && !imgs.size) continue;
			t.messages.push({
				id: c.id,
				parent: c.parent_id ?? null,
				at: T(c.created_at),
				name: r?.user?.name ?? "匿名",
				isAuthor: (authorId != null && c.user_id === authorId) || c.user_pub_role === "admin",
				text,
				images: [...imgs].map(viewable),
			});
		}
	}
	for (const t of threads.values()) t.messages.sort((a, b) => a.at.valueOf() - b.at.valueOf());
	return [...threads.values()];
}

/* ---------- markdown ---------- */

export function threadMarkdown(t: ChatThread, level = 4): string {
	const ids = new Set(t.messages.map((m) => m.id));
	const node = new Map<string, RMsg>();
	for (const m of t.messages) node.set(m.id, { name: m.name, isAuthor: m.isAuthor, at: m.at, text: m.text, images: m.images, kids: [] });
	const roots: RMsg[] = [];
	for (const m of t.messages) {
		const n = node.get(m.id)!;
		if (m.parent && ids.has(m.parent)) node.get(m.parent)!.kids.push(n);
		else roots.push(n);
	}
	return renderThread(roots, { level });
}

/** rebuild the 原文 of an imported chat from the archive (after a layout change) */
/** the chat a note holds: its 帖子ID, or the id at the end of its 链接 (…/post/<id>) */
export function chatPostId(front: Record<string, any>): string {
	const id = String(front?.["帖子ID"] ?? "").trim();
	if (id) return id;
	return String(front?.["链接"] ?? "").match(/substack\.com\/chat\/[^\s"]*\/post\/([\w-]+)/)?.[1] ?? "";
}

export async function rerenderChat(p: FlowKitPlugin, f: TFile): Promise<boolean> {
	const postId = chatPostId(fm(p.app, f));
	if (!postId) return false;
	const d = await readArchive(p, postId);
	if (!d?.messages?.length) return false;
	const tz = p.settings.chatTz ?? 480;
	const t: ChatThread = {
		postId,
		channelId: "",
		author: d.author ?? "",
		title: d.title ?? "",
		at: moment(d.messages[0].at).utcOffset(tz),
		link: d.link ?? "",
		messages: d.messages.map((m: any) => ({ ...m, at: moment(m.at).utcOffset(tz) })),
		deleted: d.deleted ?? [],
		reported: d.reported ?? null,
	};
	await localizeThread(p, t);
	const body = threadMarkdown(t);
	let changed = false;
	await p.app.vault.process(f, (doc) => {
		const next = placeChat(doc, body);
		changed = !!next && next !== doc;
		return next ?? doc;
	});
	return changed;
}

/* ---------- writing notes ---------- */

function findExisting(app: App, postId: string): TFile | null {
	for (const f of app.vault.getMarkdownFiles()) {
		if (chatPostId(fm(app, f)) === postId) return f;
	}
	return null;
}

/** 关联 used by earlier notes from the same source, so the new note lands in the same area */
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


/* markers written by 2.12.0; no longer used, removed when a note is updated */
const OLD_START = "%% 聊天记录开始 · 重新导入只更新这两行之间 %%";
const OLD_END = "%% 聊天记录结束 %%";
const DAY_LINE = /^#{1,6}[ \t]+\d{1,2}月\d{1,2}日[ \t]+周[日一二三四五六][ \t]*$/;

/** an empty "### 标题\n\n- " section (摘要 / 我的想法 never filled in) */
function dropEmptySection(doc: string, heading: string): string {
	return doc.replace(new RegExp(`^#{1,6}[ \\t]*${heading}[ \\t]*\\n+(?:[-*][ \\t]*\\n*)?(?=^#{1,6}\\s|$(?![\\s\\S]))`, "m"), "");
}

/**
 * Put the chat into a note. The chat is recognised by its shape: from the first day line
 * ("#### 12月6日 周日") or chat card to the last chat card. Only that part is replaced, so
 * anything written above or below it stays. Older notes: the 原文 section, or the 2.12 markers.
 */
export function placeChat(doc: string, body: string): string {
	const chat = body.trim();
	// no empty line right after the properties: in edit mode it shows as a gap
	const tidy = (d: string) => d.replace(/\n{3,}/g, "\n\n").replace(/^(---\n[\s\S]*?\n---\n)\n+/, "$1").replace(/\s*$/, "\n");
	// 2.12 markers
	const a = doc.indexOf(OLD_START);
	const b = doc.indexOf(OLD_END);
	if (a >= 0 && b > a) return tidy(doc.slice(0, a) + chat + doc.slice(b + OLD_END.length));
	let d = dropEmptySection(dropEmptySection(doc, "摘要"), "我的想法");
	// old 原文 section
	const m = d.match(/^(#{1,6})[ \t]*原文[ \t]*$/m);
	if (m && m.index !== undefined) {
		const start = m.index;
		const rest = d.slice(start + m[0].length);
		const next = rest.match(new RegExp(`^#{1,${m[1].length}}[ \\t]+\\S`, "m"));
		const end = next && next.index !== undefined ? start + m[0].length + next.index : d.length;
		return tidy(`${d.slice(0, start)}${chat}\n\n${d.slice(end).replace(/^\n+/, "")}`);
	}
	// the chat itself: first day line / card … last card
	const lines = d.split("\n");
	const fmEnd = (() => {
		if (lines[0] !== "---") return 0;
		const i = lines.indexOf("---", 1);
		return i > 0 ? i + 1 : 0;
	})();
	let first = -1;
	let last = -1;
	for (let i = fmEnd; i < lines.length; i++) {
		const l = lines[i];
		const isChat = DAY_LINE.test(l) || /^>/.test(l);
		if (first < 0 && (DAY_LINE.test(l) || /^> ?\[!chat/.test(l))) first = i;
		if (first >= 0 && isChat) last = i;
	}
	if (first >= 0) return tidy([...lines.slice(0, first), chat, ...lines.slice(last + 1)].join("\n"));
	// new note: right after the properties
	return tidy([...lines.slice(0, fmEnd), "", chat, "", ...lines.slice(fmEnd)].join("\n"));
}

/** every message ever imported for a thread is kept here, so importing one more page never loses older ones */
/** hidden archive inside the plugin's own folder: not shown in the file list, kept across plugin updates */
export const archiveDir = (p: FlowKitPlugin) => `${p.app.vault.configDir}/plugins/${p.manifest.id}/chat-archive`;
const legacyArchiveDir = (p: FlowKitPlugin) => `${p.settings.dirs.tool}/附件/聊天记录`;

export async function readArchive(p: FlowKitPlugin, postId: string): Promise<any | null> {
	const ad = p.app.vault.adapter;
	const path = `${archiveDir(p)}/${postId}.json`;
	try {
		if (await ad.exists(path)) return JSON.parse(await ad.read(path));
	} catch {
		/* unreadable: start over */
	}
	const old = p.app.vault.getAbstractFileByPath(`${legacyArchiveDir(p)}/${postId}.json`);
	if (old instanceof TFile) {
		try {
			return JSON.parse(await p.app.vault.read(old));
		} catch {
			return null;
		}
	}
	return null;
}

export async function writeArchive(p: FlowKitPlugin, postId: string, data: string): Promise<void> {
	const ad = p.app.vault.adapter;
	const dir = archiveDir(p);
	if (!(await ad.exists(dir))) await ad.mkdir(dir);
	await ad.write(`${dir}/${postId}.json`, data);
}

/** move archives written by older versions (工具/附件/聊天记录) into the hidden folder */
export async function migrateChatArchive(p: FlowKitPlugin): Promise<number> {
	const old = p.app.vault.getAbstractFileByPath(legacyArchiveDir(p));
	if (!(old instanceof TFolder)) return 0;
	let n = 0;
	for (const f of [...old.children]) {
		if (!(f instanceof TFile) || f.extension !== "json") continue;
		const id = f.basename;
		const ad = p.app.vault.adapter;
		const target = `${archiveDir(p)}/${id}.json`;
		if (!(await ad.exists(target))) await writeArchive(p, id, await p.app.vault.read(f));
		await p.app.fileManager.trashFile(f);
		n++;
	}
	if (!old.children.length) await p.app.fileManager.trashFile(old);
	return n;
}

function archiveData(t: ChatThread): string {
	return JSON.stringify(
		{ postId: t.postId, author: t.author, title: t.title, link: t.link, reported: t.reported, deleted: t.deleted, messages: t.messages.map((m) => ({ ...m, at: m.at.toISOString() })) },
		null,
		1,
	);
}

/**
 * Download every picture of the thread that is still a link into 工具/附件 (Mistery-1128-1211.jpg),
 * then save the archive so the same picture is never fetched twice. Returns how many were saved / failed.
 */
export async function localizeThread(p: FlowKitPlugin, t: ChatThread): Promise<{ saved: number; failed: number }> {
	const jobs: { m: ChatMsg; i: number; name: string }[] = [];
	const who = t.author || "聊天";
	for (const m of t.messages) {
		const remote = m.images.map((u, i) => ({ u, i })).filter((x) => isRemote(x.u));
		remote.forEach((x, k) => jobs.push({ m, i: x.i, name: `${who}-${m.at.format("MMDD-HHmm")}${m.images.length > 1 ? `-${k + 1}` : ""}` }));
	}
	if (!jobs.length) return { saved: 0, failed: 0 };
	const note = jobs.length > 8 ? new Notice(`正在把 ${jobs.length} 张图片存到本地…`, 0) : null;
	let saved = 0;
	let failed = 0;
	await mapLimit(jobs, 4, async (j) => {
		const path = await saveImage(p, j.m.images[j.i], j.name, who);
		if (path) {
			j.m.images[j.i] = path;
			saved++;
		} else failed++;
	});
	note?.hide();
	await writeArchive(p, t.postId, archiveData(t));
	return { saved, failed };
}

async function mergeArchive(p: FlowKitPlugin, t: ChatThread): Promise<void> {
	const tz = t.at.utcOffset();
	const d = await readArchive(p, t.postId);
	const saved: any[] = d?.messages ?? [];
	const savedDeleted: string[] = d?.deleted ?? [];
	const savedReported: number | null = d?.reported ?? null;
	const byId = new Map<string, ChatMsg>();
	for (const m of saved) byId.set(m.id, { ...m, at: moment(m.at).utcOffset(tz) });
	const before = byId.size;
	for (const m of t.messages) {
		const prev = byId.get(m.id);
		// pictures already downloaded stay local; a new import only brings links again
		if (prev && prev.images.some((u) => !isRemote(u))) byId.set(m.id, { ...m, images: prev.images });
		else byId.set(m.id, m);
	}
	t.added = byId.size - before;
	t.deleted = [...new Set([...savedDeleted, ...t.deleted])].filter((id) => !byId.has(id));
	t.reported = Math.max(t.reported ?? 0, savedReported ?? 0) || null;
	t.messages = [...byId.values()].sort((a, b) => a.at.valueOf() - b.at.valueOf());
	await writeArchive(p, t.postId, archiveData(t));
	const legacy = p.app.vault.getAbstractFileByPath(`${legacyArchiveDir(p)}/${t.postId}.json`);
	if (legacy instanceof TFile) await p.app.fileManager.trashFile(legacy);
}

export async function importThreads(p: FlowKitPlugin, threads: ChatThread[], selected?: string): Promise<TFile[]> {
	const files: TFile[] = [];
	for (const t of threads) {
		await mergeArchive(p, t);
		const pics = await localizeThread(p, t);
		if (pics.failed) new Notice(`有 ${pics.failed} 张图片没下载下来，先保留为链接，下次导入会再试`, 8000);
		const author = t.author || "Substack";
		await ensureSource(p, author);
		const body = threadMarkdown(t);
		const existing = findExisting(p.app, t.postId);
		if (existing) {
			await p.app.vault.process(existing, (doc) => placeChat(doc, body));
			await p.app.fileManager.processFrontMatter(existing, (f) => {
				// counts are in the import notice; the id is in the link
				for (const k of ["条数", "已删除", "帖子显示"]) delete f[k];
				if (t.link.includes(t.postId)) delete f["帖子ID"];
			});
			files.push(existing);
			continue;
		}
		const rel = libraryMode(p.settings) ? [] : relatedFor(p, author);
		const area = libraryMode(p.settings) ? (selected ?? null) : rel.map((r) => r.replace(/^\[\[|\]\]$/g, "").split("|")[0]).find((n) => areaNames(p).includes(n)) ?? areaOfSource(p, author);
		const folder = p.settings.layout === "area-folders" ? folderForMaterial(p, area, author) : p.settings.dirs.info;
		// inside an area folder the place says what it is and where it belongs: no 类型 / 关联
		const placed = p.settings.layout === "area-folders" && (!!area || libraryMode(p.settings));
		const yaml = [
			"---",
			...(placed ? [] : [`${p.settings.typeProperty}:`, `  - ${kindValue(p.settings, "Info")}`]),
			"来源:",
			`  - "[[${author}]]"`,
			...(placed ? [] : rel.length ? ["关联:", ...rel.map((r) => `  - "${r}"`)] : []),
			`日期: "${t.at.format("YYYY-MM-DD")}"`,
			...(t.link ? [`链接: "${t.link}"`] : []),
			...(t.link.includes(t.postId) ? [] : [`帖子ID: "${t.postId}"`]),
			"---",
		];
		const doc = placeChat([...yaml, ""].join("\n"), body);
		await ensureFolder(p.app, folder);
		const short = (t.title && (datedName(t.title) ?? t.title)) || t.at.format("M月D日");
		const title = sanitizeFileName(p.settings.layout === "area-folders" ? short : `${author} · ${short}`).slice(0, 80);
		const path = await uniquePath(p.app, folder, title);
		files.push(await writeFile(p.app, path, doc));
	}
	return files;
}

/** "新增 12 条，共 334 条；另有 23 条作者删掉的；帖子显示 366，差 9 条" */
export function importSummary(threads: ChatThread[]): string {
	return threads
		.map((t) => {
			const parts = [`新增 ${t.added ?? t.messages.length} 条，共 ${t.messages.length} 条`];
			if (t.deleted.length) parts.push(`另有 ${t.deleted.length} 条已被删除`);
			if (t.reported) {
				const gap = t.reported - t.messages.length - t.deleted.length;
				parts.push(gap > 0 ? `帖子显示 ${t.reported}，还差 ${gap} 条` : `和帖子显示的 ${t.reported} 条对得上`);
			}
			return `${t.author || "聊天"}：${parts.join("；")}`;
		})
		.join("\n");
}

/* ---------- modal ---------- */

export class ChatImportModal extends Modal {
	private text = "";
	constructor(private plugin: FlowKitPlugin) {
		super(plugin.app);
	}
	onOpen() {
		const { contentEl } = this;
		this.titleEl.setText("导入 Substack 聊天 / 文章，或小红书评论 CSV");
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: "把开发者工具里复制的响应粘贴进来，或选择保存好的 .json 文件。可以一次放多段（同一个帖子的多页），会自动合并去重；同一个帖子再次导入只更新「原文」。",
		});
		let selected: string | undefined;
		selectCategory(this.plugin, contentEl, undefined, value => selected = value);
		const ta = contentEl.createEl("textarea", { cls: "fk-import-text", attr: { rows: "8", placeholder: '{ "post": …, "replies": [ … ] }' } });
		ta.addEventListener("input", () => (this.text = ta.value));
		const file = contentEl.createEl("input", { attr: { type: "file", accept: ".json,.txt,.csv,application/json,text/csv", multiple: "" } });
		file.addClass("fk-import-file");
		file.addEventListener("change", async () => {
			const parts: string[] = [];
			for (const f of Array.from(file.files ?? [])) parts.push(await f.text());
			this.text = [ta.value, ...parts].filter(Boolean).join("\n");
			ta.value = this.text.length > 20000 ? `${this.text.slice(0, 2000)}\n…（已读入 ${file.files?.length ?? 0} 个文件，共 ${Math.round(this.text.length / 1024)} KB）` : this.text;
		});
		new Setting(contentEl)
			.setName("按哪个时区显示时间")
			.setDesc("A 股相关建议用北京时间，盘中消息的时间才对得上")
			.addDropdown((d) =>
				d
					.addOptions({ "480": "北京时间", local: "本机时间" })
					.setValue(this.plugin.settings.chatTz === undefined || this.plugin.settings.chatTz === 480 ? "480" : "local")
					.onChange(async (v) => {
						this.plugin.settings.chatTz = v === "local" ? moment().utcOffset() : 480;
						await this.plugin.saveSettings();
					}),
			);
		new Setting(contentEl).addButton((b) =>
			b
				.setButtonText("导入")
				.setCta()
				.onClick(async () => {
					const xhs = parseXhsCsv(this.text);
					if (xhs?.length) {
						const r = await importXhs(this.plugin, xhs, selected);
						new Notice(xhsSummary(r), 10000);
						this.close();
						const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
						if (open) await this.app.workspace.getLeaf(false).openFile(open);
						return;
					}
					const details = parseXhsDetails(this.text);
					if (details?.length) {
						const r = await importXhsDetails(this.plugin, details, selected);
						new Notice(xhsDetailSummary(r), 10000);
						this.close();
						const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
						if (open) await this.app.workspace.getLeaf(false).openFile(open);
						return;
					}
					const posts = parsePostExport(this.text, this.plugin.settings.chatTz ?? 480);
					if (posts?.length) {
						const r = await importPosts(this.plugin, posts, selected);
						new Notice(postSummary(r), 10000);
						this.close();
						const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
						if (open) await this.app.workspace.getLeaf(false).openFile(open);
						return;
					}
					const threads = parseSubstackChat(this.text, this.plugin.settings.chatTz ?? 480);
					if (!threads.length || !threads.some((t) => t.messages.length)) {
						new Notice("没认出聊天内容：请确认复制的是含有 post 和 replies 的那个响应");
						return;
					}
					const files = await importThreads(this.plugin, threads, selected);
					new Notice(importSummary(threads), 10000);
					this.close();
					if (files[0]) await this.app.workspace.getLeaf(false).openFile(files[0]);
				}),
		);
	}
	onClose() {
		this.contentEl.empty();
	}
}
