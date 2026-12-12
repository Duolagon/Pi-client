import { externalExecutorDefinition } from "./external-registry.ts";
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
export type CapabilityCheck = Partial<Record<"plan" | "code" | "review", boolean>>;
export interface Observation { access: ModelAccess; at: number; check?: CapabilityCheck }

export function readCapabilityCheck(value: unknown): CapabilityCheck | undefined {
	if (!value || typeof value !== "object") return;
	const check: CapabilityCheck = {};
	for (const role of ["plan","code","review"] as const) {
		const result = (value as CapabilityCheck)[role];
		if (typeof result === "boolean") check[role] = result;
	}
	return Object.keys(check).length ? check : undefined;
}
type Observations = Record<string, Observation>;
export interface MultiCatalog { controllers: Model[]; sources: NativeSource[]; observations?: Observations; scan?: {total:number; checked:number; running:boolean} }
export interface NamedProfile { name: string; config: MultiAgentSettings }
export interface ModelRating { quality?: "basic" | "balanced" | "premium"; cost?: "low" | "medium" | "high" }
export interface MultiLibrary {
	autoDetect?: boolean;
	active?: string;
	saved: NamedProfile[];
	previous?: NamedProfile;
	ratings?: Record<string, ModelRating>;
	observations?: Observations;
}
export type ProfileAction =
	| { type: "detection"; enabled: boolean }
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
	if (value.autoDetect === true) result.autoDetect = true;
	for (const entry of value.saved.slice(0, 100)) {
		try { result.saved.push({ name: profileName(entry.name), config: parseMultiAgentSettings(entry.config) }); } catch { /* Skip a corrupt entry. */ }
	}
	try {
		if (value.active) result.active = profileName(value.active);
		if (value.previous) result.previous = { name: profileName(value.previous.name), config: parseMultiAgentSettings(value.previous.config) };
	} catch { /* Other named profiles remain available. */ }
	for (const [key, row] of Object.entries(value.observations ?? {}).slice(-1500)) {
		// Earlier probes accepted any nonempty reply. Recheck those cached successes once.
		const check = readCapabilityCheck(row?.check);
		if (row?.access === "confirmed" && !check) continue;
		if (key.length < 500 && row && Object.hasOwn(ACCESS_LABELS, row.access) && Number.isFinite(row.at) && row.at <= Date.now() && Date.now() - row.at < 86400000)
			(result.observations ??= {})[key] = {access:row.access, at:row.at, ...(check && {check})};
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
	if (action.type === "detection") {
		if (typeof action.enabled !== "boolean") throw new Error("自动识别设置无效。");
		next.autoDetect = action.enabled;
	} else if (action.type === "rate") {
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

export interface MultiResource {
	key: string; id: string; channel: string; name: string; native?: MultiExecutorId;
	controller?: string; review: boolean; efforts: string[]; access: ModelAccess;
	observedAt?: number; price?: number; subscription?: boolean; current?: boolean; reasoning?: boolean; contextWindow?: number; check?: CapabilityCheck;
}

export function multiResources(catalog: MultiCatalog): MultiResource[] {
	const pi: MultiResource[] = catalog.controllers.filter(m => m.provider !== CODEX_CONTROLLER).map(m => ({
		key: ratingKey(m.provider, m.id, "pi"), id: m.id, channel: m.provider, name: "Pi · " + m.provider,
		controller: m.provider, review: true, efforts: m.thinkingLevels ?? [], access: "listed" as const, reasoning: m.reasoning, contextWindow: m.contextWindow,
		price: m.cost && (m.cost.input > 0 || m.cost.output > 0) ? m.cost.input + m.cost.output / 4 : undefined,
	}));
	const native = catalog.sources.flatMap(s => s.models.map(m => ({
		key: ratingKey(s.id, m.id), id: m.id, channel: s.id, native: s.id,
		name: s.id === "kimi" ? "Kimi Code · " + (m.id.includes("/") ? m.id.split("/")[0] : "ACP") + (m.billing === "api-key" ? " · API Key" : m.billing === "subscription" ? " · 订阅" : "") :
			(externalExecutorDefinition(s.id)?.label ?? s.id) + (m.billing === "subscription" ? " · 订阅" : " · CLI"),
		controller: s.id === "codex" && m.controller ? CODEX_CONTROLLER : undefined, review: s.readOnly,
		efforts: m.efforts, access: m.access, observedAt: m.observedAt, subscription: m.billing === "subscription", current: m.current,
	})));
	return [...pi, ...native].map(row => {
		const probe = catalog.observations?.[row.key];
		const lifetime = probe?.access === "confirmed" ? 86400000 : 15 * 60000;
		if (!probe || Date.now() - probe.at >= lifetime || (row.observedAt ?? 0) > probe.at) return row;
		if (!row.observedAt && !canUse(row)) return row; // A live CLI login or version restriction wins.
		return { ...row, access: probe.access, observedAt: probe.at, check: probe.check };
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

type Role = "主控" | "实现" | "审查";

function assess(row: MultiResource, role: Role, library: MultiLibrary) {
	const mark = library.ratings?.[row.key];
	const depth = Math.max(-1, ...row.efforts.map(v => efforts.indexOf(v)));
	const reasoning = row.reasoning || depth >= efforts.indexOf("medium");
	const family = row.id.split("/").at(-1)!;
	const small = /(?:^|[-.])(mini|nano|lite|flash|haiku|luna)(?:[-.]|$)/i.test(family);
	const large = /(?:^|[-.])(astra|opus|pro|reasoner)(?:[-.]|$)/i.test(family);
	const grade = mark?.quality ? {basic: 1, balanced: 2, premium: 3}[mark.quality] :
		small ? 1 : large ? 3 : reasoning ? 2 : 1.5;
	const ability = mark?.quality ? "用户能力标记" : small || large ? "模型家族估计" : reasoning ? "通道声明推理能力" : "模型能力资料有限";
	const context = row.contextWindow ? Math.min(1, Math.log2(1 + row.contextWindow / 32000) / 4) : 0;
	const sample = row.check?.[role === "主控" ? "plan" : role === "实现" ? "code" : "review"];
	const measured = mark?.quality || sample === undefined ? 0 : sample ? 2 : -3;
	const strength = measured + grade * 4 + (reasoning ? 1 : 0) + Math.max(0, depth) / (role === "实现" ? 12 : 4) + context;
	const cost = mark?.cost ? {low: 1, medium: 3, high: 6}[mark.cost] : row.subscription ? 0 :
		row.price === undefined ? undefined : 1 + Math.log2(1 + row.price);
	const price = mark?.cost ? "成本按用户标记为" + {low:"低",medium:"中",high:"高"}[mark.cost] :
		row.subscription ? "使用订阅额度" : row.price === undefined ? "价格未知" :
		`按目录价，每百万输入加 25 万输出约 $${Number(row.price.toFixed(3))}`;
	return {row, grade, strength, cost, sample, facts: [sample === undefined ? "该角色尚未抽查" : (role === "主控" ? "依赖排序" : role === "实现" ? "代码推演" : "边界审查") + (sample ? "抽查通过" : "抽查未通过"), ability + (mark?.quality || small || large ? "（" + (grade === 3 ? "较强" : grade === 2 ? "均衡" : "基础") + "）" : ""), reasoning && ability !== "通道声明推理能力" ? "支持推理" : undefined,
		row.contextWindow ? `上下文 ${Math.round(row.contextWindow / 1000)}k` : undefined, price].filter(Boolean).join("，")};
}

function ranked(rows: MultiResource[], tier: PlanTier, role: Role, library: MultiLibrary) {
	const candidates = rows.map(row => assess(row,role,library));
	// Rank evidence for this role before comparing cost, family or preferred executor.
	const evidence = (sample?: boolean) => sample === true ? 2 : sample === false ? 0 : 1;
	const qualified = (grade: number) => Number(role === "主控" && grade >= 2);
	// Unknown cost is never a bargain, but remains eligible when all prices are unknown.
	const unknown = Math.max(6, ...candidates.map(c => c.cost ?? 0)) + 1;
	const score = (c: typeof candidates[number]) => c.strength - (c.cost ?? unknown) * (role === "主控" ? 0.65 : 1.25);
	return candidates.sort((a,b) => {
		const priority = evidence(b.sample) - evidence(a.sample) || qualified(b.grade) - qualified(a.grade);
		if (priority) return priority;
		const cost = (a.cost ?? unknown) - (b.cost ?? unknown);
		const ability = b.strength - a.strength;
		const primary = tier === "极致" ? ability : tier === "平民" ? cost : score(b) - score(a);
		return primary || ability || cost || Number(!!b.row.current) - Number(!!a.row.current) ||
			a.row.key.localeCompare(b.row.key, "en", {numeric:true});
	});
}
export function taskRoute(row: MultiResource): {executor: MultiExecutorId; model: string} {
	return row.native ? {executor: row.native, model: row.id} : {executor: "pi-model", model: row.channel + "/" + row.id};
}

export interface RoleRecommendation { role: Role; passed?: boolean; row?: MultiResource; effort?: string; reason: string }
export function recommendRoles(catalog: MultiCatalog, tier: PlanTier, library: MultiLibrary) {
	const rows = multiResources(catalog).filter(row => row.access === "confirmed");
	const implementers = ranked(rows, tier, "实现", library);
	const writer = implementers[0]?.row;
	const controllers = ranked(rows.filter(row => row.controller), tier, "主控", library);
	const reviewers = ranked(rows.filter(row => row.review), tier, "审查", library);
	const bestReview = reviewers[0];
	const reviewer = reviewers.find(item => writer && item.sample === bestReview.sample && taskRoute(item.row).executor !== taskRoute(writer).executor &&
		item.grade >= bestReview.grade && (tier === "极致" || (item.cost ?? Infinity) <= (bestReview.cost ?? Infinity))) ?? bestReview;
	const policy = tier === "极致" ? "优先模型能力" : tier === "平民" ? "优先已知低成本" : "综合能力与调用成本";
	function choice(role: Role, item: typeof reviewer, missing: string): RoleRecommendation {
		if (!item) return {role, reason: missing};
		const level = effort(item.row, tier, role === "主控");
		const eligible = role === "审查" ? "可强制只读，" + (writer && taskRoute(item.row).executor !== taskRoute(writer).executor ? "与实现使用不同执行器，" : "与实现共用执行器，") :
			role === "主控" ? "支持主会话工具调度，" : "可执行工作树任务，";
		const candidates = role === "审查" ? reviewers : role === "实现" ? implementers : controllers;
		const other = candidates.find(candidate => candidate.row.key !== item.row.key);
		let comparison = "这是该角色唯一的候选。";
		if (other) {
			const advantages = [];
			if (item.sample !== other.sample) advantages.push(item.sample ? "该角色抽查通过" : "避开了抽查未通过的模型");
			if (item.strength > other.strength) advantages.push("能力估计较高");
			if (item.cost !== undefined && other.cost === undefined) advantages.push("有可比较的成本资料");
			else if (item.cost !== undefined && other.cost !== undefined && item.cost < other.cost) advantages.push("预计调用成本较低");
			comparison = advantages.length ? "与 " + other.row.id + " 相比，" + advantages.join("、") + "。" :
				role === "审查" && writer && taskRoute(item.row).executor !== taskRoute(writer).executor ? "优先使用可独立核查的执行器。" :
				"候选条件接近，依次参考本机默认模型与通道标识。";
		}
		return {role, passed:item.sample, row:item.row, effort:level, reason: eligible + "优先选择通过角色抽查的模型，同等条件下" + policy + "。" + item.facts + "。" + comparison};
	}
	const roles = [
		choice("主控",controllers[0],"缺少主控：需要可调用的 Pi 模型或支持主控协议的 Codex 订阅通道。"),
		choice("实现",implementers[0],"缺少实现：没有已验证可执行编码任务的模型。"),
		choice("审查",reviewer,"缺少审查：需要可强制只读的 Pi、Codex 或 Claude Code 通道。"),
	];
	const allowed = MULTI_EXECUTORS.filter(id => implementers.some(({row}) => taskRoute(row).executor === id));
	const executors: MultiAgentSettings["executors"] = {};
	for (const id of allowed) {
		const {row} = implementers.find(({row}) => taskRoute(row).executor === id)!;
		executors[id] = {model: taskRoute(row).model, effort: effort(row,tier)};
	}
	const controller = controllers[0]?.row;
	const config = parseMultiAgentSettings({
		...(controller && { controller: {model: {provider: controller.controller, id: controller.id},
			...(controller.native ? {nativeEffort: roles[0].effort} : {thinkingLevel: roles[0].effort as ThinkingLevel})} }),
		...(writer && { implementation: taskRoute(writer).executor }), allowed, executors,
		parallelism: tier === "平民" ? "single" : "parallel",
		reviewPolicy: !reviewer || tier === "平民" ? "on-demand" : tier === "极致" ? "always" : "important",
		...(reviewer && {reviewer: {...taskRoute(reviewer.row), effort: roles[2].effort}}) });
	return { roles, config, complete: roles.every(r => !!r.row) };
}
export function recommend(catalog: MultiCatalog, tier: PlanTier, library: MultiLibrary) {
	const plan = recommendRoles(catalog,tier,library);
	return plan.complete ? plan.config : undefined;
}
export function validateProfileResources(config: MultiAgentSettings, catalog: MultiCatalog) {
	const ref = config.controller?.model;
	if (ref) {
		const model = multiResources(catalog).find(m => m.controller === ref.provider && m.id === ref.id && canUse(m));
		if (!model) throw new Error("主控模型当前不可用。");
		const level = config.controller?.nativeEffort ?? config.controller?.thinkingLevel;
		if (level && model.efforts.length && !model.efforts.includes(level)) throw new Error("主控模型不支持所选强度。");
	}
	const piWriter = config.implementation === "pi-model" || config.fallbacks?.includes("pi-model");
	if ((piWriter && !config.executors?.["pi-model"]?.model) || (config.reviewer?.executor === "pi-model" && !config.reviewer.model))
		throw new Error("请选择 Pi 模型及服务商。");
	function check(id: MultiExecutorId, model?: string, effort?: string) {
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
