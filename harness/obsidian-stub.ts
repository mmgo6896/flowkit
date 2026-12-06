// Minimal browser stand-in for the obsidian API, only for visual/runtime checks.
import momentLib from "moment";
import { icons, createElement } from "lucide";

export const moment = momentLib;
(window as any).moment = momentLib;

// ---- DOM helpers Obsidian adds to HTMLElement ----
const P = HTMLElement.prototype as any;
function applyOpts(el: HTMLElement, o: any) {
	if (typeof o === "string") { el.className = o; return; }
	if (!o) return;
	if (o.cls) el.className = Array.isArray(o.cls) ? o.cls.join(" ") : o.cls;
	if (o.text != null) el.textContent = String(o.text);
	if (o.attr) for (const [k, v] of Object.entries(o.attr)) el.setAttribute(k, String(v));
	if (o.type) (el as any).type = o.type;
	if (o.value != null) (el as any).value = o.value;
	if (o.placeholder) (el as any).placeholder = o.placeholder;
}
P.createEl = function (tag: string, o?: any) { const e = document.createElement(tag); applyOpts(e, o); this.appendChild(e); return e; };
P.createDiv = function (o?: any) { return this.createEl("div", o); };
P.createSpan = function (o?: any) { return this.createEl("span", o); };
P.empty = function () { while (this.firstChild) this.removeChild(this.firstChild); };
P.setText = function (t: string) { this.textContent = t; };
P.addClass = function (...c: string[]) { this.classList.add(...c.flatMap((x) => x.split(" ").filter(Boolean))); };
P.removeClass = function (...c: string[]) { this.classList.remove(...c); };
P.toggleClass = function (c: string, v: boolean) { this.classList.toggle(c, v); };
P.hasClass = function (c: string) { return this.classList.contains(c); };
P.setAttr = function (k: string, v: string) { this.setAttribute(k, v); };
P.show = function () { this.style.display = ""; };
P.hide = function () { this.style.display = "none"; };

const kebab = (n: string) => n.replace(/-./g, (x) => x[1].toUpperCase()).replace(/^./, (x) => x.toUpperCase());
export function setIcon(el: HTMLElement, name: string) {
	el.innerHTML = "";
	const ic = (icons as any)[kebab(name)] ?? (icons as any).Circle;
	const svg = createElement(ic) as unknown as SVGElement;
	svg.setAttribute("class", "svg-icon");
	svg.setAttribute("width", "18");
	svg.setAttribute("height", "18");
	el.appendChild(svg);
}

export class Notice { noticeEl = document.createElement("div"); constructor(m: string) { console.log("[Notice]", m); } hide() {} setMessage(_m: string) { return this; } }
export function normalizePath(p: string) { return p.replace(/\/+/g, "/").replace(/^\/|\/$/g, ""); }

export class TAbstractFile { path = ""; name = ""; }
export class TFolder extends TAbstractFile { children: TAbstractFile[] = []; }
export class TFile extends TAbstractFile {
	basename: string; extension: string; stat: { ctime: number; mtime: number; size: number };
	constructor(path: string, ctime: number, mtime: number) {
		super();
		this.path = path; this.name = path.split("/").pop()!;
		this.extension = this.name.split(".").pop()!;
		this.basename = this.name.replace(/\.[^.]+$/, "");
		this.stat = { ctime, mtime, size: 100 };
	}
}

export class Component { registerEvent() {} registerInterval(n: number) { return n; } register() {} }
export class ItemView extends Component {
	containerEl = document.createElement("div");
	contentEl: HTMLElement;
	app: any;
	constructor(public leaf: any) {
		super();
		this.app = leaf.app;
		this.contentEl = (this.containerEl as any).createDiv("view-content");
	}
	addAction() {}
	/** Obsidian calls view.open(containerEl) when a leaf shows the view; subclasses must not shadow it */
	async open(_el?: HTMLElement) {
		return (this as any).onOpen?.();
	}
}
export class Modal {
	contentEl = document.createElement("div"); modalEl = document.createElement("div");
	constructor(public app: any) { this.modalEl.appendChild(this.contentEl); this.modalEl.className = "modal"; }
	open() { document.body.appendChild(this.modalEl); (this as any).onOpen?.(); }
	close() { this.modalEl.remove(); }
}
export class FuzzySuggestModal<T> extends Modal { setPlaceholder() {} }
export class MarkdownView {}
export class Plugin extends Component {}
export class PluginSettingTab { containerEl = document.createElement("div"); constructor(public app: any, public plugin: any) {} }

export class Setting {
	settingEl: HTMLElement; controlEl: HTMLElement; infoEl: HTMLElement;
	constructor(parent: HTMLElement) {
		this.settingEl = (parent as any).createDiv("setting-item");
		this.infoEl = (this.settingEl as any).createDiv("setting-item-info");
		this.controlEl = (this.settingEl as any).createDiv("setting-item-control");
	}
	setName(n: string) { (this.infoEl as any).createDiv({ cls: "setting-item-name", text: n }); return this; }
	setDesc(d: string) { (this.infoEl as any).createDiv({ cls: "setting-item-description", text: d }); return this; }
	setHeading() { this.settingEl.classList.add("setting-item-heading"); return this; }
	private comp(tag: string) {
		const e = (this.controlEl as any).createEl(tag);
		const api: any = {
			inputEl: e, buttonEl: e,
			setValue(v: any) { e.value = v; if (tag === "input" && e.type === "checkbox") e.checked = v; return api; },
			onChange() { return api; }, onClick() { return api; }, setButtonText(t: string) { e.textContent = t; return api; },
			setCta() { e.classList.add("mod-cta"); return api; }, setWarning() { return api; }, setIcon() { return api; }, setTooltip() { return api; },
			addOption(k: string, v: string) { const o = document.createElement("option"); o.value = k; o.textContent = v; e.appendChild(o); return api; },
			addOptions(o: Record<string, string>) { Object.entries(o).forEach(([k, v]) => api.addOption(k, v)); return api; },
			setLimits() { return api; }, setDynamicTooltip() { return api; },
		};
		return api;
	}
	addText(cb: any) { cb(this.comp("input")); return this; }
	addTextArea(cb: any) { cb(this.comp("textarea")); return this; }
	addToggle(cb: any) { const c = this.comp("input"); c.inputEl.type = "checkbox"; cb(c); return this; }
	addDropdown(cb: any) { cb(this.comp("select")); return this; }
	addButton(cb: any) { cb(this.comp("button")); return this; }
	addExtraButton(cb: any) { cb(this.comp("button")); return this; }
	addSlider(cb: any) { const c = this.comp("input"); c.inputEl.type = "range"; cb(c); return this; }
}

export const editorInfoField = {} as any;
export class WorkspaceLeaf {}
export type CachedMetadata = any;
export type Editor = any;
export const Platform = { isDesktopApp: true, isMobile: false };
export let requestUrlImpl: (o: any) => Promise<any> = async () => ({ status: 404, headers: {}, arrayBuffer: new ArrayBuffer(0) });
export function setRequestUrl(fn: (o: any) => Promise<any>) { requestUrlImpl = fn; }
export async function requestUrl(o: any) { return requestUrlImpl(o); }
export class MarkdownRenderChild extends Component { constructor(public containerEl: HTMLElement) { super(); } }
