// Run from repository root with node harness/area-sources.mjs
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
const load = createRequire(import.meta.url);
const { outputFiles } = buildSync({
	stdin: { contents: 'export * from "./src/xhsimport";export * from "./src/areafolders";', resolveDir: process.cwd() },
	bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const api = {};
const obsidian = new Proxy({ normalizePath: x => x, moment: load("moment") }, { get: (o, k) => o[k] ?? class {} });
new Function("module", "require", outputFiles[0].text)(api, name => name === "obsidian" ? obsidian : load(name));
const { folderForMaterial, resolveXhsSource, parseXhsDetails, importXhsDetails } = api.exports;
const profile = name => ({ basename: name, path: "博主/" + name + ".md", extension: "md" });
const files = [profile("甲")];
const vault = {
	getMarkdownFiles: () => files,
	cachedRead: async () => "> [!blogger]+ **[甲](https://www.xiaohongshu.com/user/profile/abc?t=1)**\n> 小红书号 123",
	process: async (file, edit) => { file.text = edit(file.text || ""); },
};
const p = {
	settings: { layout: "area-folders", dirs: { area: "", note: "笔记" }, excludedFolders: [] },
	app: { vault, metadataCache: { getFileCache: f => ({ frontmatter: f.meta }) },
		fileManager: { processFrontMatter: async (f, edit) => edit(f.meta) } },
};
for (const area of ["投资", "资源", "生活"]) assert.equal(folderForMaterial(p, area, "甲"), area);
assert.equal(folderForMaterial(p, null, "甲"), "笔记");
const [detail] = parseXhsDetails("笔记ID,博主ID,笔记标题\nabcd,abc,示例");
assert.equal(await resolveXhsSource(p, detail), "甲");
assert.equal(await resolveXhsSource(p, { redId: "123" }), "甲");
assert.equal(await resolveXhsSource(p, { author: "乙" }), "乙");
assert.equal(await resolveXhsSource(p, undefined, [{ 用户ID: "abc", 用户名称: "乙" }]), "");
assert.equal(await resolveXhsSource(p, undefined, [{ 博主链接: "https://www.xiaohongshu.com/user/profile/abc" }]), "甲");
assert.equal(await resolveXhsSource(p, { authorId: "unknown" }), "");
const article = { path: "资源/示例.md", extension: "md", meta: { 链接: "https://www.xiaohongshu.com/explore/abcd" } };
files.push(article);
await importXhsDetails(p, [detail]);
assert.deepEqual(article.meta.来源, ["[[甲]]"]);
article.meta.来源 = ["[[手动来源]]"];
await importXhsDetails(p, [detail]);
assert.deepEqual(article.meta.来源, ["[[手动来源]]"]);
files.push(profile("乙"));
assert.equal(await resolveXhsSource(p, detail), "");
console.log("Area routing and source attribution checks passed.");
