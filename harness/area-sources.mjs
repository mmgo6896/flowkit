// Run from repository root with node harness/area-sources.mjs
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
const load = createRequire(import.meta.url);
const { outputFiles } = buildSync({
	stdin: { contents: 'export * from "./src/core";export * from "./src/settings";export * from "./src/main";export {default as PluginClass} from "./src/main";export * from "./src/report";export * from "./src/utils";export * from "./src/templates";export * from "./src/xhsimport";export * from "./src/areafolders";', resolveDir: process.cwd() },
	bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const api = {};
const obsidian = new Proxy({ TFile:class {}, TFolder:class {}, normalizePath: x => x, moment: load("moment") }, { get: (o, k) => o[k] ?? class {} });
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


const {areaNames,areaBase,fileKind,personalText,restoreLibrary,PluginClass,ReportView}=api.exports;
const yaml=load('js-yaml');
Object.assign(p.settings,{templateFolder:'工具/模板',typeProperty:'类型',capture:{dailyFolder:'思考'},routing:{groups:[]},features:{},report:{tabs:['overview']}});
Object.assign(p.settings.dirs,{note:'思考',info:'资料',area:'领域'});
assert.equal(await restoreLibrary(p.settings, async name=>['其他/其他总览.md','投资/投资总览.md','资源/资源总览.md'].includes(name)),true);
assert.equal(p.settings.startupOpen,'report');
const note=(path,meta={})=>Object.assign(new obsidian.TFile(),{path,meta,basename:path.split('/').pop().slice(0,-3),extension:'md',stat:{mtime:1}});
vault.getAbstractFileByPath=path=>files.find(f=>f.path===path)??null;
p.app.metadataCache.getFirstLinkpathDest=()=>null;
files.push(...['投资','健康','资源','其他'].map(k=>note(k+'/'+k+'总览.md')));
assert.deepEqual(areaNames(p).sort(),['健康','其他','投资','资源']);
assert.equal(fileKind(p.app,p.settings,note('投资/测试.md',{来源:['我']})),'Note');
assert.equal(fileKind(p.app,p.settings,note('投资/文章.md',{来源:['[[甲]]']})),'Info');
assert.equal(fileKind(p.app,p.settings,note('其他/记录.md',{链接:'https://example.org'})),'Info');
assert.equal(folderForMaterial(p,null),'其他');
assert.equal(folderForMaterial(p,'未知'),'其他');
assert.equal(folderForMaterial(p,'健康'),'健康');
assert.equal(yaml.load(areaBase(p.settings).slice(1,-1).join(String.fromCharCode(10))).views.length,3);
assert.deepEqual(yaml.load(personalText(p,'测试').split('---')[1]).来源,['我']);
vault.createFolder=async()=>{};
vault.create=async(path,text)=>{let f=note(path,yaml.load(text.split('---')[1]));f.text=text;files.push(f);return f};
const [sample]=parseXhsDetails('笔记ID,博主ID,笔记标题'+String.fromCharCode(10)+'t123,other,测试文章');
sample.link='https://www.xiaohongshu.com/explore/t123';
const added=await importXhsDetails(p,[sample],'投资');
assert.equal(added.created.length,1);
assert.ok(added.created[0].path.startsWith('投资/'));
assert.ok(!('领域' in added.created[0].meta));
const repeated=await importXhsDetails(p,[sample],'资源');
assert.equal(repeated.created.length,0);
assert.equal(repeated.updated[0].path,added.created[0].path);
const more=await importXhsDetails(p,[{...sample,id:'t456',link:sample.link.replace('t123','t456')}]);
assert.ok(more.created[0].path.startsWith('其他/'));
const fake=Object.create(PluginClass.prototype);
fake.settings=p.settings;
let active=false,opened=false;
const view=Object.create(ReportView.prototype);
view.tab='health';view.refresh=()=>{};
fake.app={workspace:{getLeavesOfType:()=>[{view}],revealLeaf:async()=>{active=true}}};
await fake.startupOpen();
assert.ok(active);
assert.equal(view.tab,'overview');
fake.app.workspace.getLeavesOfType=()=>[];
fake.app.workspace.getLeaf=()=>({setViewState:async state=>opened=state.active});
await fake.startupOpen();assert.ok(opened);
console.log('Category routing, duplicate handling and startup checks passed.');

// Central home indexes include standalone Bases and a health Markdown page.
const { overviewPath, areaStats, tradeArea, flattenHome, upgradeHomeBases, dropOverview } = api.exports;
const indexes = ['投资','资源','健康','其他','博主'].map(folder => {
	const path = overviewPath(folder);
	const name = path.split('/').pop();
	return Object.assign(note(path), {name, basename: name.split('.')[0], extension: name.split('.')[1]});
});
const centralFiles = [...indexes, note('投资/文章.md',{来源:['[[甲]]']}),note('投资/复盘.md',{来源:['我']})];
vault.getFiles = () => centralFiles;
vault.getMarkdownFiles = () => centralFiles.filter(f=>f.extension==='md');
vault.getAbstractFileByPath = path => centralFiles.find(f=>f.path===path) ?? null;
assert.equal(await restoreLibrary(p.settings, async path=>!!vault.getAbstractFileByPath(path)),true);
assert.equal(p.settings.dirs.home,'主页');
assert.deepEqual(areaNames(p).sort(),['健康','其他','投资','资源']);
assert.equal(folderForMaterial(p,'投资'),'投资');
assert.equal(tradeArea(p).path,'主页/投资总览.base');
const investment = areaStats(p).find(a=>a.file===indexes[0]);
assert.equal(investment.infos,1);
assert.equal(investment.notes,1);
for (const migrate of [flattenHome,upgradeHomeBases,dropOverview]) assert.equal(await migrate(p),'');
console.log('Central home routing and report checks passed.');
