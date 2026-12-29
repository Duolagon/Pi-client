import { isExternalModelId } from "./external-model-options.ts";

export const SUBSCRIPTION_LIMITS = "pi-desktop.subscription-limits.v1";
export const CHATGPT_PROVIDER = "desktop-chatgpt";
export type SubscriptionModel = {
	id: string;
	displayName?: string;
	efforts: string[];
	/** Default window advertised for this model, before the CLI's usable percentage. */
	contextWindow?: number;
	effectiveContextWindowPercent?: number;
	maxContextWindow?: number;
	/** Pi preference, scoped to this exact model. Never accepted from the CLI catalog. */
	windowOverride?: number;
	contextSource?: "catalog" | "cache";
};

export const unknownSubscriptionWindow = 128_000;

const presets = [272_000, 500_000, 872_000];

export function subscriptionWindowOptions(model: SubscriptionModel) {
	if (!model.contextWindow || !model.maxContextWindow) return [];
	return [...new Set([model.contextWindow, ...presets.filter(n => n <= model.maxContextWindow!)])].sort((a, b) => a - b);
}

export function withWindowPreference(model: SubscriptionModel, value: unknown): SubscriptionModel {
	const { windowOverride: _, ...base } = model;
	if (typeof value !== "number" || value === model.contextWindow || !subscriptionWindowOptions(model).includes(value)) return base;
	return { ...base, windowOverride: value };
}

// Revalidate saved choices on catalog refresh, model retirement and restart.
export function restoreSubscriptionWindows(models: SubscriptionModel[], saved?: SubscriptionModel[]) {
	return models.map(m => withWindowPreference(m, saved?.find(s => s.id === m.id)?.windowOverride));
}

export function subscriptionWindow(model?: SubscriptionModel) {
	if (!model?.contextWindow) return unknownSubscriptionWindow;
	return Math.floor((model.windowOverride ?? model.contextWindow) * (model.effectiveContextWindowPercent ?? 100) / 100);
}

// Never label a live session with a preference that its engine hasn't applied yet.
export function activeSubscriptionWindow(saved: SubscriptionModel | undefined, usable: number | null | undefined) {
	if (!saved?.contextWindow || !usable || subscriptionWindow(saved) !== usable) return;
	return saved.windowOverride ?? saved.contextWindow;
}

function tokenLimit(value: unknown) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 32768 && value <= 10000000 ? value : undefined;
}

// Optional maxima are not entitlements. Ignore them unless a valid default is present.
export function subscriptionCapabilities(row: Record<string, unknown>, source: "catalog" | "cache"): Partial<Omit<SubscriptionModel, "id" | "efforts">> {
	const contextWindow = tokenLimit(row.contextWindow ?? row.context_window);
	if (!contextWindow) return {};
	const max = tokenLimit(row.maxContextWindow ?? row.max_context_window);
	const percent = row.effectiveContextWindowPercent ?? row.effective_context_window_percent;
	return {
		contextWindow, contextSource: source,
		...(max && max >= contextWindow ? { maxContextWindow: max } : {}),
		...(typeof percent === "number" && Number.isInteger(percent) && percent >= 60 && percent <= 100
			? { effectiveContextWindowPercent: percent } : {}),
	};
}
export type SubscriptionTransport = "direct" | "codex";
export type SubscriptionSettings = { transport?: SubscriptionTransport; enabled: boolean; models: SubscriptionModel[]; retired?: string[] };
export type SubscriptionLimit = { bucket?: string; remaining: number; minutes?: number; resetsAt?: number };
export type SubscriptionStatus = {
	transport?: SubscriptionTransport;
	label?: string;
	profiles?: { id: string; label: string }[];
	pendingGrant?: boolean;
	notice?: string;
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
		rows.push({ id, ...(typeof item.displayName === "string" && item.displayName.length <= 120 ? { displayName: item.displayName } : {}), efforts: [...efforts], ...subscriptionCapabilities(item, item.contextSource === "cache" ? "cache" : "catalog") });
		if (rows.length === 100) break;
	}
	return rows;
}

export function subscriptionSettings(raw: unknown): SubscriptionSettings | undefined {
	if (!raw || typeof raw !== "object" || !("models" in raw)) return;
	const models = restoreSubscriptionWindows(subscriptionModels(raw.models),
		Array.isArray(raw.models) ? raw.models.filter(m => typeof m?.id === "string") : []);
	const retired = "retired" in raw && Array.isArray(raw.retired) ? raw.retired
		.filter((id): id is string => isExternalModelId(id, "codex") && !models.some(m => m.id === id)) : [];
	if (models.length) return { models, retired, ...("transport" in raw && raw.transport === "direct" ? { transport: "direct" as const } : {}), enabled: "enabled" in raw && raw.enabled === true };
}
