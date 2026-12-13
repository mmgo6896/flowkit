import { Notice, TFile, TFolder } from "obsidian";
import type FlowKitPlugin from "./main";
import { ConfirmModal } from "./core";

/**
 * Web page snapshots were dropped (screenshots pasted into the note do the job): this removes the
 * ones already saved — the .html files in …/网页快照/ (to the trash) and the 「原网页快照：…」 lines.
 */

const SNAP_LINE = /^\*原网页快照：[^\n]*\*[ \t]*\n?/m;

function snapshotFiles(p: FlowKitPlugin): TFile[] {
	return p.app.vault.getFiles().filter((f) => /\.html?$/i.test(f.extension ? `.${f.extension}` : "") && f.path.split("/").includes("网页快照"));
}

export async function removeSnapshots(p: FlowKitPlugin): Promise<number> {
	const files = snapshotFiles(p);
	const folders = new Set(files.map((f) => f.parent).filter((x): x is TFolder => !!x));
	for (const f of p.app.vault.getMarkdownFiles()) {
		const t = await p.app.vault.cachedRead(f);
		if (SNAP_LINE.test(t)) await p.app.vault.process(f, (x) => x.replace(SNAP_LINE, ""));
	}
	for (const f of files) await p.app.fileManager.trashFile(f);
	for (const d of folders) if (d.children.length === 0) await p.app.fileManager.trashFile(d).catch(() => {});
	return files.length;
}

/** once: ask whether to remove the snapshots saved earlier */
export function offerSnapshotRemoval(p: FlowKitPlugin) {
	const s = p.settings;
	if ((s.done ?? []).includes("drop-snapshots")) return;
	const n = snapshotFiles(p).length;
	const finish = async () => {
		(s.done ??= []).push("drop-snapshots");
		await p.saveSettings();
	};
	if (!n) {
		void finish();
		return;
	}
	new ConfirmModal(
		p.app,
		"删除网页快照",
		`网页快照改用截图了。要删除已保存的 ${n} 个快照（移到回收站），并去掉笔记里「原网页快照」那一行吗？`,
		async () => {
			const k = await removeSnapshots(p);
			new Notice(`已删除 ${k} 个网页快照`, 6000);
			await finish();
		},
		true,
	).open();
	// asked once; the command 「删除网页快照」 does it later
	void finish();
}
