import { Notice, Platform } from "obsidian";
import type FlowKitPlugin from "./main";
import { importSummary, importThreads, parseSubstackChat } from "./chatimport";
import { importPosts, parsePostExport, postSummary } from "./postimport";
import { attachSnapshot, noteForUrl, snapshotUrl } from "./snapshot";
import { importXhs, importXhsDetails, parseXhsCsv, parseXhsDetails, xhsDetailSummary, xhsSummary } from "./xhsimport";

/**
 * Desktop only: watch the Downloads folder for substack-chat-*.json written by the
 * "抓取聊天 → Obsidian" bookmark, import them, then remove the downloaded file
 * (every message is kept in the plugin's hidden chat-archive, so nothing is lost).
 */
const PATTERN = /^substack[-_].*\.json$|(评论数据|笔记数据|社媒助手).*\.csv$|\.html?$/i;

export function defaultWatchDir(): string {
	try {
		const os = (window as any).require("os");
		const path = (window as any).require("path");
		return path.join(os.homedir(), "Downloads");
	} catch {
		return "";
	}
}

/** imported files go to the system recycle bin (recoverable for a while), not deleted outright */
async function toRecycleBin(fs: any, full: string): Promise<void> {
	try {
		const shell = (window as any).require("electron")?.shell;
		if (shell?.trashItem) {
			await shell.trashItem(full);
			return;
		}
	} catch {
		/* fall through */
	}
	try {
		fs.unlinkSync(full);
	} catch {
		/* leave it; importing it again only refreshes what is already there */
	}
}

export function startChatWatch(p: FlowKitPlugin) {
	if (!Platform.isDesktopApp) return;
	let fs: any;
	let path: any;
	try {
		fs = (window as any).require("fs");
		path = (window as any).require("path");
	} catch {
		return;
	}
	let busy = false;
	// web pages saved for something else: told once, then left alone
	const unmatched = new Map<string, number>(); // name → last try
	const told = new Set<string>();
	// only pages saved after Obsidian started (minus a little): older saves in the folder are left alone
	const since = Date.now() - 10 * 60_000;
	const old = new Set<string>(); // older pages: not even looked at again
	/** the first part of a file, enough to find SingleFile's 「url:」 line — never the whole page */
	const head = (full: string, bytes = 256 * 1024): string => {
		const fd = fs.openSync(full, "r");
		try {
			const buf = new Uint8Array(bytes);
			const n = fs.readSync(fd, buf, 0, bytes, 0);
			return new TextDecoder("utf-8").decode(buf.subarray(0, n));
		} finally {
			fs.closeSync(fd);
		}
	};
	const tick = async () => {
		if (busy || p.settings.chatWatch === false) return;
		const dir = p.settings.chatWatchDir || defaultWatchDir();
		if (!dir) return;
		let names: string[];
		try {
			names = fs.readdirSync(dir).filter((n: string) => PATTERN.test(n));
		} catch {
			return;
		}
		if (!names.length) return;
		busy = true;
		try {
			for (const n of names) {
				if (old.has(n)) continue;
				const full = path.join(dir, n);
				let text: string;
				try {
					// still being written? wait for the next tick
					const st = fs.statSync(full);
					if (Date.now() - st.mtimeMs < 1500) continue;
					// a snapshot without its note yet: look again every minute (its data may be imported later)
					if (/\.html?$/i.test(n)) {
						if (st.mtimeMs < since) {
							old.add(n);
							continue;
						}
						if (Date.now() - (unmatched.get(n) ?? 0) < 60_000) continue;
						const url = snapshotUrl(head(full));
						const note = url ? noteForUrl(p, url) : null;
						if (!note) {
							unmatched.set(n, Date.now());
							if (!told.has(n) && url && /xiaohongshu\.com|substack\.com/.test(url)) told.add(n), new Notice(`FlowKit：网页快照「${n}」还没有对应的笔记，先导入这篇的数据（CSV / JSON），快照会自动挂上去`, 10000);
							continue;
						}
						const buf: Uint8Array = fs.readFileSync(full);
						const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
						await attachSnapshot(p, note, ab);
						await toRecycleBin(fs, full);
						new Notice(`FlowKit：网页快照已挂到「${note.basename}」`, 8000);
						continue;
					}
					const buf: Uint8Array = fs.readFileSync(full);
					text = new TextDecoder("utf-8").decode(buf);
					// some Chinese tools write CSV in GBK
					if (/\.csv$/i.test(n) && text.includes("\uFFFD")) text = new TextDecoder("gbk").decode(buf);
				} catch {
					continue;
				}
				const xhs = /\.csv$/i.test(n) ? parseXhsCsv(text) : null;
				if (xhs) {
					if (!xhs.length) continue;
					const r = await importXhs(p, xhs);
					await toRecycleBin(fs, full);
					new Notice(`FlowKit 已自动导入小红书评论\n${xhsSummary(r)}`, 10000);
					const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
					if (open) await p.app.workspace.getLeaf(false).openFile(open);
					continue;
				}
				const details = /\.csv$/i.test(n) ? parseXhsDetails(text) : null;
				if (details) {
					if (!details.length) continue;
					const r = await importXhsDetails(p, details);
					await toRecycleBin(fs, full);
					new Notice(`FlowKit 已自动导入小红书笔记详情\n${xhsDetailSummary(r)}`, 10000);
					const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
					if (open) await p.app.workspace.getLeaf(false).openFile(open);
					continue;
				}
				const posts = parsePostExport(text, p.settings.chatTz ?? 480);
				if (posts) {
					if (!posts.length) continue;
					const r = await importPosts(p, posts);
					await toRecycleBin(fs, full);
					new Notice(`FlowKit 已自动导入 Substack 文章\n${postSummary(r)}`, 10000);
					const open = r.created[r.created.length - 1] ?? r.updated[r.updated.length - 1];
					if (open) await p.app.workspace.getLeaf(false).openFile(open);
					continue;
				}
				const threads = parseSubstackChat(text, p.settings.chatTz ?? 480);
				if (!threads.some((t) => t.messages.length)) continue;
				const files = await importThreads(p, threads);
				await toRecycleBin(fs, full);
				new Notice(`FlowKit 已自动导入\n${importSummary(threads)}`, 10000);
				if (files[0]) await p.app.workspace.getLeaf(false).openFile(files[0]);
			}
		} finally {
			busy = false;
		}
	};
	p.registerInterval(window.setInterval(() => void tick(), 4000));
	void tick();
}
