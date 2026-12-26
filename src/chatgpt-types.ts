import { isExternalModelId } from "./external-model-options.ts";

export const CHATGPT_PROVIDER = "desktop-chatgpt";
export type SubscriptionModel = { id: string; efforts: string[] };
export type SubscriptionSettings = { enabled: boolean; models: SubscriptionModel[]; retired?: string[] };
export type SubscriptionLimit = { remaining: number; minutes?: number; resetsAt?: number };
export type SubscriptionStatus = {
	checkedAt?: number;
	state: "missing" | "disabled" | "login" | "apiKey" | "incompatible" | "unavailable" | "ready";
	models: SubscriptionModel[];
	preferred?: string;
	limits?: SubscriptionLimit[];
	blocked?: boolean;
};

export function subscriptionModels(raw: unknown): SubscriptionModel[] {
	const rows: SubscriptionModel[] = [];
	for (const item of Array.isArray(raw) ? raw : []) {
		const id = item?.model ?? item?.id;
		if (!isExternalModelId(id, "codex") || item.hidden || rows.some(row => row.id === id)) continue;
		const source = item.supportedReasoningEfforts ?? item.efforts;
		const efforts = new Set<string>();
		if (Array.isArray(source)) for (const entry of source) {
			const level = typeof entry === "string" ? entry : entry?.reasoningEffort;
			if (typeof level === "string" && /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(level)) efforts.add(level);
		}
		rows.push({ id, efforts: [...efforts] });
		if (rows.length === 100) break;
	}
	return rows;
}

export function subscriptionSettings(raw: unknown): SubscriptionSettings | undefined {
	if (!raw || typeof raw !== "object" || !("models" in raw)) return;
	const models = subscriptionModels(raw.models);
	const retired = "retired" in raw && Array.isArray(raw.retired) ? raw.retired
		.filter((id): id is string => isExternalModelId(id, "codex") && !models.some(m => m.id === id)) : [];
	if (models.length) return { models, retired, enabled: "enabled" in raw && raw.enabled === true };
}
