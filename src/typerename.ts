import { Notice } from "obsidian";
import type FlowKitPlugin from "./main";
import { KIND_VALUE_CN, kindFromValue } from "./settings";
import { asArray } from "./utils";

/**
 * One-time: the type property "FLO.W" (values Area / Info / Note …) becomes "类型" (领域 / 资料 / 笔记 …),
 * in every note's properties and in every table filter (.base files and ```base blocks in notes).
 */
const OLD = "FLO.W";
const NEW = "类型";

function fixBaseText(t: string): string {
	return t
		.replace(/note\["FLO\.W"\]/g, `note["${NEW}"]`)
		.replace(new RegExp(`(note\\["${NEW}"\\]\\.contains\\(")(${Object.keys(KIND_VALUE_CN).join("|")})("\\))`, "g"), (_m, a, k, b) => `${a}${KIND_VALUE_CN[k]}${b}`);
}

export async function renameTypeProperty(p: FlowKitPlugin): Promise<void> {
	if (p.settings.typeProperty !== OLD) return;
	const v = p.app.vault;
	let notes = 0;
	let tables = 0;
	for (const f of v.getFiles()) {
		if (f.extension === "base") {
			const t = await v.read(f);
			const next = fixBaseText(t);
			if (next !== t) {
				await v.modify(f, next);
				tables++;
			}
			continue;
		}
		if (f.extension !== "md") continue;
		const raw = await v.read(f);
		if (raw.includes("```base") && raw.includes(OLD)) {
			const next = raw.replace(/```base\n[\s\S]*?```/g, (block) => fixBaseText(block));
			if (next !== raw) {
				await v.modify(f, next);
				tables++;
			}
		}
		const front = p.app.metadataCache.getFileCache(f)?.frontmatter;
		const hasOld = front ? OLD in front : /^---\n[\s\S]*?^FLO\.W:/m.test(raw);
		if (!hasOld) continue;
		await p.app.fileManager.processFrontMatter(f, (x) => {
			const values = asArray(x[OLD]).map((val) => {
				const k = kindFromValue(val);
				return k ? KIND_VALUE_CN[k] ?? val : val;
			});
			const rest = Object.entries(x).filter(([k]) => k !== OLD);
			for (const k of Object.keys(x)) delete x[k];
			x[NEW] = values; // first, where FLO.W used to be
			for (const [k, val] of rest) x[k] = val;
		});
		notes++;
	}
	p.settings.typeProperty = NEW;
	(p.settings.done ??= []).push("rename-type");
	await p.saveSettings();
	if (notes || tables) new Notice(`属性「FLO.W」已改成「类型」：${notes} 篇笔记，${tables} 张表格`, 8000);
}
