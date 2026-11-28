import { CODEX_CONTROLLER, parseMultiAgentSettings } from "./multi-agent.ts";
import { MULTI_EXECUTORS, type Model, type MultiAgentSettings, type MultiExecutorId, type ThinkingLevel } from "./shared.ts";

export type ModelAccess = "listed" | "confirmed" | "auth" | "subscription" | "quota" | "unsupported" | "failed";
export const ACCESS_LABELS: Record<ModelAccess, string> = {
	listed: "已发现 · 权限待验证", confirmed: "近期调用成功", auth: "未登录", subscription: "无模型权限", quota: "额度不足", unsupported: "当前 CLI 版本不可切换此模型", failed: "最近调用失败",
};
export interface NativeModel {
	id: string;
	efforts: string[];
	access: ModelAccess;
	observedAt?: number;
	current?: boolean;
	controller?: boolean;
	billing?: "subscription" | "api-key";
}
export interface NativeSource {
	id: MultiExecutorId;
	models: NativeModel[];
	readOnly: boolean;
	issue?: string;
}
export interface Observation { access: ModelAccess; at: number }
type Observations = Record<string, Observation>;
export interface MultiCatalog { controllers: Model[]; sources: NativeSource[]; observations?: Observations; scan?: {total:number; checked:number; running:boolean} }
export interface NamedProfile { name: string; config: MultiAgentSettings }
export interface ModelRating { quality?: "basic" | "balanced" | "premium"; cost?: "low" | "medium" | "high" }
export interface MultiLibrary {
	active?: string;
	saved: NamedProfile[];
	previous?: NamedProfile;
	ratings?: Record<string, ModelRating>;
	observations?: Observations;
}
export type ProfileAction =
	| { type: "apply" | "save"; name: string; config: MultiAgentSettings }
	| { type: "activate"; name: string }
	| { type: "saveAndApply"; name: string; config: MultiAgentSettings }
	| { type: "rename"; name: string; newName: string }
	| { type: "delete"; name: string }
	| { type: "undo" }
	| { type: "rate"; key: string; rating: ModelRating };
export const TIERS = ["极致", "性价比", "平民"] as const;
export type PlanTier = typeof TIERS[number];
export const ratingKey = (source: string, model: string, role: "native" | "pi" = "native") => JSON.stringify([role, source, model]);
export const canUse = (model: {access: ModelAccess}) => model.access === "listed" || model.access === "confirmed";

function profileName(value: unknown) {
	if (typeof value !== "string" || !value.trim() || value.trim().length > 60 || /[\u0000-\u001f]/.test(value)) throw new Error("方案名称需为 1–60 个可显示字符。");
	return value.trim();
}
function ratingValue(value: ModelRating): ModelRating {
	if (!value || typeof value !== "object" || (value.quality !== undefined && !["basic", "balanced", "premium"].includes(value.quality)) ||
		(value.cost !== undefined && !["low", "medium", "high"].includes(value.cost))) throw new Error("模型标记无效。");
	return { ...(value.quality ? { quality: value.quality } : {}), ...(value.cost ? { cost: value.cost } : {}) };
}
export function loadLibrary(value?: MultiLibrary): MultiLibrary {
	const result: MultiLibrary = { saved: [] };
	if (!value || !Array.isArray(value.saved)) return result;
	for (const entry of value.saved.slice(0, 100)) {
		try { result.saved.push({ name: profileName(entry.name), config: parseMultiAgentSettings(entry.config) }); } catch { /* Skip a corrupt entry. */ }
	}
	try {
		if (value.active) result.active = profileName(value.active);
		if (value.previous) result.previous = { name: profileName(value.previous.name), config: parseMultiAgentSettings(value.previous.config) };
	} catch { /* Other named profiles remain available. */ }
	for (const [key, row] of Object.entries(value.observations ?? {}).slice(-1500)) {
		if (key.length < 500 && row && Object.hasOwn(ACCESS_LABELS, row.access) && Number.isFinite(row.at) && row.at <= Date.now() && Date.now() - row.at < 86400000)
			(result.observations ??= {})[key] = {access:row.access, at:row.at};
	}
	for (const [key, rating] of Object.entries(value.ratings ?? {}).slice(0, 1500)) {
		try { if (key.startsWith("[") && key.length < 500) (result.ratings ??= {})[key] = ratingValue(rating); } catch { /* Skip invalid annotations. */ }
	}
	return result;
}
export function editProfile(current: MultiAgentSettings, library: MultiLibrary, action: ProfileAction): { library: MultiLibrary; config: MultiAgentSettings } {
	if (action.type === "activate") {
		const entry = library.saved.find(p => p.name === profileName(action.name));
		if (!entry) throw new Error("方案已不存在。");
		return editProfile(current, library, { type: "apply", ...entry });
	}
	if (action.type === "saveAndApply") {
		const saved = editProfile(current, library, { ...action, type: "save" });
		saved.library.active = library.active;
		const applied = editProfile(current, saved.library, { ...action, type: "apply" });
		return applied;
	}
	const next = structuredClone(library);
	let config = current;
	if (action.type === "rate") {
		if (typeof action.key !== "string" || !action.key.startsWith("[") || action.key.length >= 500) throw new Error("无效的模型标识。");
		(next.ratings ??= {})[action.key] = ratingValue(action.rating);
	} else if (action.type === "undo") {
		if (!next.previous) throw new Error("没有可撤销的切换。");
		config = next.previous.config;
		next.active = next.previous.name;
		delete next.previous;
	} else {
		const name = profileName(action.name);
		const index = next.saved.findIndex((entry) => entry.name === name);
		if (action.type === "apply") {
			config = parseMultiAgentSettings(action.config);
			next.previous = { name: next.active ?? "当前自定义", config: current };
			if (!next.active && Object.keys(current).length && !next.saved.some(item => item.name === "当前自定义"))
				next.saved.push(next.previous);
			next.active = name;
		} else if (action.type === "save") {
			if ((TIERS as readonly string[]).includes(name)) throw new Error("此名称已用于推荐方案。");
			const entry = { name, config: parseMultiAgentSettings(action.config) };
			if (index < 0) {
				if (next.saved.length >= 100) throw new Error("最多保存 100 个方案。");
				next.saved.push(entry);
			} else {
				next.saved[index] = entry;
				if (next.active === name && JSON.stringify(current) !== JSON.stringify(entry.config)) delete next.active;
			}
		} else if (action.type === "rename" || action.type === "delete") {
			if (index < 0) throw new Error("方案已不存在。");
			if (action.type === "delete") {
				next.saved.splice(index, 1);
				if (next.active === name) delete next.active;
				if (next.previous?.name === name) next.previous.name = "当前自定义";
			} else {
				const newName = profileName(action.newName);
				if ((TIERS as readonly string[]).includes(newName) || next.saved.some(item => item.name === newName && item.name !== name)) throw new Error("名称已被使用。");
				next.saved[index].name = newName;
				if (next.active === name) next.active = newName;
				if (next.previous?.name === name) next.previous.name = newName;
			}
		} else throw new Error("未知方案操作。");
	}
	return { library: next, config };
}

// Family hints rank known models only. Custom endpoints can override both dimensions.
function quality(id: string, rating?: ModelRating) {
	if (rating?.quality) return { basic: 1, balanced: 2, premium: 3 }[rating.quality];
	if (/haiku|flash|(?:^|[-/])(mini|nano|luna|lite)(?:$|[-.])/i.test(id)) return 1;
	if (/opus|astra|(?:^|[-/])pro(?:$|[-.])|reasoner/i.test(id)) return 3;
	return 2;
}
export interface MultiResource {
	key: string; id: string; channel: string; name: string; native?: MultiExecutorId;
	controller?: string; review: boolean; efforts: string[]; access: ModelAccess;
	observedAt?: number; price?: number; subscription?: boolean; current?: boolean; reasoning?: boolean;
}

export function multiResources(catalog: MultiCatalog): MultiResource[] {
	const pi: MultiResource[] = catalog.controllers.filter(m => m.provider !== CODEX_CONTROLLER).map(m => ({
		key: ratingKey(m.provider, m.id, "pi"), id: m.id, channel: m.provider, name: "Pi · " + m.provider,
		controller: m.provider, review: true, efforts: m.thinkingLevels ?? [], access: "listed" as const, reasoning: m.reasoning,
		price: m.cost && (m.cost.input > 0 || m.cost.output > 0) ? m.cost.input + m.cost.output / 4 : undefined,
	}));
	const native = catalog.sources.flatMap(s => s.models.map(m => ({
		key: ratingKey(s.id, m.id), id: m.id, channel: s.id, native: s.id,
		name: s.id === "kimi" ? "Kimi Code · " + (m.id.includes("/") ? m.id.split("/")[0] : "ACP") + (m.billing === "api-key" ? " · API Key" : m.billing === "subscription" ? " · 订阅" : "") :
			(s.id === "codex" ? "Codex" : "Claude Code") + (m.billing === "subscription" ? " · 订阅" : " · CLI"),
		controller: s.id === "codex" && m.controller ? CODEX_CONTROLLER : undefined, review: s.readOnly,
		efforts: m.efforts, access: m.access, observedAt: m.observedAt, subscription: m.billing === "subscription", current: m.current,
	})));
	return [...pi, ...native].map(row => {
		const probe = catalog.observations?.[row.key];
		const lifetime = probe?.access === "confirmed" ? 86400000 : 15 * 60000;
		if (!probe || Date.now() - probe.at >= lifetime || (row.observedAt ?? 0) > probe.at) return row;
		if (!row.observedAt && !canUse(row)) return row; // A live CLI login or version restriction wins.
		return { ...row, access: probe.access, observedAt: probe.at };
	});
}

export function workerRatingKey(executor: MultiExecutorId, model: string) {
	const split = model.indexOf("/");
	return executor === "pi-model" && split > 0 ? ratingKey(model.slice(0,split),model.slice(split+1),"pi") : ratingKey(executor,model);
}

const efforts = ["none", "off", "minimal", "low", "medium", "on", "high", "xhigh", "max", "ultra"];
function effort(row: MultiResource, tier: PlanTier, controller = false) {
	const levels = efforts.filter(v => row.efforts.includes(v));
	if (tier === "极致") return levels.at(-1);
	const target = efforts.indexOf(controller ? (tier === "平民" ? "medium" : "high") : (tier === "平民" ? "low" : "medium"));
	return levels.sort((a,b) => Math.abs(efforts.indexOf(a)-target) - Math.abs(efforts.indexOf(b)-target))[0];
}

function preferred(rows: MultiResource[], tier: PlanTier, library: MultiLibrary, controller = false) {
	const evaluated = rows.map(row => {
		const mark = library.ratings?.[row.key];
		const grade = quality(row.id, mark);
		const price = mark?.cost ? {low: 1, medium: 2, high: 4}[mark.cost] : row.subscription && (row.channel !== "kimi" || row.access === "confirmed") ? 0 :
			row.price !== undefined ? 1 + Math.log2(1 + row.price) : Infinity;
		const evidence = (row.access === "confirmed" ? 2 : 0) + (row.current ? 1 : 0);
		const depth = Math.max(-1, ...row.efforts.map(v => efforts.indexOf(v)));
		return {row, grade, price, evidence, depth};
	}).filter(x => !controller || x.grade >= 2 && (x.grade === 3 || x.row.reasoning || x.depth >= efforts.indexOf("medium") || library.ratings?.[x.row.key]?.quality));
	return evaluated.sort((a,b) => {
		const grade = b.grade-a.grade, cost = a.price === b.price ? 0 : a.price < b.price ? -1 : 1;
		const evidence = b.evidence-a.evidence, depth = b.depth-a.depth;
		if (tier === "极致" && (grade || (controller ? depth : evidence))) return grade || (controller ? depth : evidence);
		if (tier === "性价比" && (controller ? grade : evidence || grade)) return controller ? grade : evidence || grade;
		if (tier === "平民" && (cost || evidence)) return cost || evidence;
		return cost || grade || evidence || depth || b.row.id.localeCompare(a.row.id, "en", {numeric:true}) || a.row.key.localeCompare(b.row.key);
	}).map(x => x.row);
}
export function taskRoute(row: MultiResource): {executor: MultiExecutorId; model: string} {
	return row.native ? {executor: row.native, model: row.id} : {executor: "pi-model", model: row.channel + "/" + row.id};
}

export function recommend(catalog: MultiCatalog, tier: PlanTier, library: MultiLibrary): MultiAgentSettings | undefined {
	const rows = multiResources(catalog).filter(row => catalog.scan ? row.access === "confirmed" : canUse(row));
	const controller = preferred(rows.filter(row => row.controller), tier, library, true)[0];
	const natives = preferred(rows, tier, library);
	const writer = natives[0];
	if (!controller?.controller || !writer) return undefined;
	const allowed = MULTI_EXECUTORS.filter(id => natives.some(item => taskRoute(item).executor === id));
	const executors: MultiAgentSettings["executors"] = {};
	for (const id of allowed) {
		const choice = natives.find(row => taskRoute(row).executor === id)!;
		executors[id] = {model: taskRoute(choice).model, effort: effort(choice,tier)};
	}
	const reviewers = natives.filter(row => row.review);
	const reviewer = reviewers.find(row => taskRoute(row).executor !== taskRoute(writer).executor) ?? reviewers[0];
	const level = effort(controller, tier, true);
	return parseMultiAgentSettings({ controller: {model: {provider: controller.controller, id: controller.id},
		...(controller.native ? {nativeEffort: level} : {thinkingLevel: level as ThinkingLevel})},
		implementation: taskRoute(writer).executor, allowed, executors, parallelism: tier === "平民" ? "single" : "parallel",
		reviewPolicy: !reviewer || tier === "平民" ? "on-demand" : tier === "极致" ? "always" : "important",
		...(reviewer ? {reviewer: {...taskRoute(reviewer), effort: effort(reviewer,tier)}} : {}) });
}
export function validateProfileResources(config: MultiAgentSettings, catalog: MultiCatalog) {
	const ref = config.controller?.model;
	if (ref) {
		const model = multiResources(catalog).find(m => m.controller === ref.provider && m.id === ref.id && canUse(m));
		if (!model) throw new Error("主控模型当前不可用。");
		const level = config.controller?.nativeEffort ?? config.controller?.thinkingLevel;
		if (level && model.efforts.length && !model.efforts.includes(level)) throw new Error("主控模型不支持所选强度。");
	}
	function check(id: MultiExecutorId, model?: string, effort?: string) {
		if (id === "pi-model" && !model && (config.implementation === id || config.reviewer?.executor === id)) throw new Error("请选择 Pi 模型及服务商。");
		const source = catalog.sources.find(s => s.id === id);
		if (id !== "pi-model" && (!source || source.issue)) throw new Error(`${id}：${source?.issue ?? "执行器不可用"}`);
		const option = multiResources(catalog).find(m => taskRoute(m).executor === id && taskRoute(m).model === model);
		if (model && (!option || !canUse(option))) throw new Error(`${id} · ${model}：${option ? ACCESS_LABELS[option.access] : "模型未被当前 CLI 列出"}`);
		if (effort && option?.efforts.length && !option.efforts.includes(effort)) throw new Error(`${model} 不支持 ${effort}。`);
	}
	for (const id of new Set([...(config.allowed ?? []), ...Object.keys(config.executors ?? {}) as MultiExecutorId[], ...(config.fallbacks ?? []), ...(config.implementation ? [config.implementation] : [])])) {
		if (!config.allowed || config.allowed.includes(id)) check(id, config.executors?.[id]?.model, config.executors?.[id]?.effort);
	}
	if (config.reviewer) check(config.reviewer.executor, config.reviewer.model, config.reviewer.effort);
}
