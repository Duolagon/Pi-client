import { MODEL_ROUTING_ROLES, type ModelRouting } from "./agent-types.ts";
import type { DesktopEvent } from "./shared.ts";
import { visiblePromptText } from "./file-references.ts";
import type { ModelRoutingRole } from "./agent-types.ts";

export const FALLBACK_MESSAGE_TYPE = "desktop_model_fallback";
export const ESCALATION_MESSAGE_TYPE = "desktop_model_escalation";
export const ROUTER_PROVIDER = "pi-desktop-router";
export const ROUTER_MODEL = "auto";

/** Use just the user's instruction. Never classify hidden project context or hook output. */
export function promptRole(prompt: string): ModelRoutingRole | undefined {
	const text = visiblePromptText(prompt.split("\n\n[Hook Context]\n", 1)[0]).trim();
	if (!text || text.startsWith("/") || text.includes("```")) return;
	// An ambiguous or mixed request stays on the chosen coding model.
	if (/(?:修复|修改|改写|重构|实现|改造|开发|提交|部署|安装|合并|执行|运行|编写|创建|新增|删除|接入|优化|更新|构建|\b(?:fix|implement|change|write|refactor|deploy|commit|install|run|delete|create|build|update|edit)\b)/i.test(text)) return;
	if (/(?:代码审查|审查|审阅|代码评审|复核|检查.{0,12}(?:隐患|问题|风险)|\b(?:review|audit)\b)/i.test(text)) return "review";
	if (/(?:架构|设计|规划|方案|路线图|根因分析|\b(?:architecture|design|plan|proposal)\b)/i.test(text)) return "plan";
	if (text.length <= 300 && /(?:解释|查看|查找|列出|搜索|在哪|哪里|什么|为什么|怎么|如何|[?？]$|\b(?:explain|where|what|why|show|find|list|search|how)\b)/i.test(text)) return "explore";
	return undefined;
}

/** Keep an explicit Grail comparison choice; the local Werewolf check always runs first. */
export function reviewRoutes(
	settings: { modelRouting?: ModelRouting; autoRoute?: boolean; grailModel?: ModelRef },
	available: readonly ModelRef[],
	current?: ModelRef,
) {
	const configured = (role: ModelRoutingRole) => {
		const ref = settings.modelRouting?.[role];
		return ref && available.some(m => m.provider === ref.provider && m.id === ref.id) ? ref : undefined;
	};
	const review = configured("review");
	const plan = settings.autoRoute ? configured("plan") : undefined;
	const comparison = settings.grailModel ?? (settings.autoRoute ? review : undefined) ?? current;
	return { blind: plan ?? comparison, comparison, werewolf: review ?? plan ?? current };
}

type ModelRef = { provider: string; id: string };

export function temporaryModelNotice(event: DesktopEvent["event"]) {
	const customType = event.type === "entry_appended" && event.entry.type === "custom_message" ? event.entry.customType
		: event.type === "message_end" && event.message.role === "custom" ? event.message.customType
		: undefined;
	return customType === FALLBACK_MESSAGE_TYPE || customType === ESCALATION_MESSAGE_TYPE ? customType : undefined;
}

const MAX_FIELD = 200;

function modelRef(value: unknown): { provider: string; id: string } | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const { provider, id } = value as Record<string, unknown>;
	if (typeof provider !== "string" || typeof id !== "string") return undefined;
	const p = provider.trim();
	const m = id.trim();
	if (!p || !m || p.length > MAX_FIELD || m.length > MAX_FIELD) return undefined;
	return { provider: p, id: m };
}

/** Store-load sanitizer for settings.fallbackModel; malformed values are dropped. */
export function sanitizeFallbackModel(value: unknown): { provider: string; id: string } | undefined {
	return modelRef(value);
}

/** Strict IPC check for a fallbackModel update: null clears it, anything else must be { provider, id }. */
export function parseFallbackModelUpdate(value: unknown): { provider: string; id: string } | null {
	if (value === null) return null;
	const ref = modelRef(value);
	if (!ref) throw new Error("备用模型格式错误。");
	return ref;
}

/**
 * Keep only known roles with a well-formed { provider, id }. Used when loading the store,
 * so a malformed entry is dropped instead of rejecting the whole settings file.
 */
export function sanitizeModelRouting(value: unknown): ModelRouting | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const input = value as Record<string, unknown>;
	const result: ModelRouting = {};
	for (const role of MODEL_ROUTING_ROLES) {
		const ref = modelRef(input[role]);
		if (ref) result[role] = ref;
	}
	return Object.keys(result).length ? result : undefined;
}

/**
 * Strict check for a settings update coming over IPC: unknown roles, or a role whose value
 * is neither null (clear) nor a valid { provider, id }, throw.
 */
export function parseModelRoutingUpdate(value: unknown): ModelRouting {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("模型路由设置格式错误。");
	const input = value as Record<string, unknown>;
	const result: ModelRouting = {};
	for (const [key, entry] of Object.entries(input)) {
		if (!(MODEL_ROUTING_ROLES as readonly string[]).includes(key)) throw new Error(`未知的模型路由角色：${key}`);
		if (entry === null) continue;
		const ref = modelRef(entry);
		if (!ref) throw new Error(`模型路由 ${key} 的模型格式错误。`);
		result[key as keyof ModelRouting] = ref;
	}
	return result;
}
