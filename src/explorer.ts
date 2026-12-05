import { Notice, TFolder, setIcon } from "obsidian";
import type FlowKitPlugin from "./main";

/** Obsidian's file explorer internals we touch (guarded – they are not public API) */
interface FolderItem {
	collapsed?: boolean;
	setCollapsed?: (collapsed: boolean, animate?: boolean) => unknown;
	file?: TFolder;
}

function explorerView(p: FlowKitPlugin): any | null {
	return p.app.workspace.getLeavesOfType("file-explorer")[0]?.view ?? null;
}

function folderItems(p: FlowKitPlugin): Map<string, FolderItem> {
	const v = explorerView(p);
	const out = new Map<string, FolderItem>();
	const items = v?.fileItems ?? {};
	for (const [path, item] of Object.entries(items)) if ((item as FolderItem).file instanceof TFolder) out.set(path, item as FolderItem);
	return out;
}

function setCollapsed(item: FolderItem, collapsed: boolean) {
	if (item.collapsed === collapsed) return;
	if (item.setCollapsed) void item.setCollapsed(collapsed, false);
}

function fileCount(f: TFolder): number {
	return f.children.length;
}

/** top-level folders open (unless huge), everything deeper closed */
export function smartExpand(p: FlowKitPlugin) {
	const items = folderItems(p);
	if (!items.size) return void new Notice("没有找到文件列表，请先打开左侧「文件」面板");
	const limit = p.settings.explorer.bigFolder;
	let skipped: string[] = [];
	for (const [path, item] of items) {
		if (!path || path === "/") continue;
		const depth = path.split("/").length;
		const folder = item.file!;
		if (depth === 1) {
			const big = fileCount(folder) > limit;
			if (big) skipped.push(folder.name);
			setCollapsed(item, big);
		} else setCollapsed(item, true);
	}
	if (skipped.length) new Notice(`已展开第一层；${skipped.join("、")} 文件较多，保持折叠`, 3500);
}

export function collapseAll(p: FlowKitPlugin) {
	for (const [path, item] of folderItems(p)) if (path && path !== "/") setCollapsed(item, true);
}

/** one button: if any top folder is open → close all, else smart-expand */
export function toggleSmart(p: FlowKitPlugin) {
	const anyOpen = [...folderItems(p)].some(([path, it]) => path && path !== "/" && !path.includes("/") && it.collapsed === false);
	anyOpen ? collapseAll(p) : smartExpand(p);
}

/** put the button into the explorer's header bar */
export function addExplorerButton(p: FlowKitPlugin) {
	const v = explorerView(p);
	const nav: HTMLElement | undefined = v?.headerDom?.navButtonsEl ?? v?.containerEl?.querySelector?.(".nav-buttons-container");
	if (!nav || nav.querySelector(".fk-smart-expand")) return;
	const btn = nav.createDiv({ cls: "clickable-icon nav-action-button fk-smart-expand", attr: { "aria-label": "智能展开 / 收起（FlowKit）" } });
	setIcon(btn, "list-tree");
	btn.onclick = () => toggleSmart(p);
	p.register(() => btn.remove());
}
