import { isExternalModelId } from "./external-model-options.ts";
import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";

export type ModelIdentity = { provider: string; id: string };
type UnitRates = { input: number; cacheRead: number; output: number; cacheWrite?: number; cacheWrite12h?: number };
export type Rates = UnitRates & { tiers?: (UnitRates & { inputTokensAbove: number })[] };
export type ModelBudget = ModelIdentity & { tokens?: number; usd?: number; rates?: Rates };
/** cacheWrite12h is a subset of cacheWrite, never an extra token bucket. */
type Counts = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite12h?: number };
export type MeterUsage = Counts & { cost: number; actualModel?: string; unconfirmed?: true };
/** One bounded accumulator per actual model and request price tier. No prompts or request IDs. */
export type PriceGroup = Counts & { model: string; threshold?: number };
export type MeterEvent = ModelIdentity & { usage?: MeterUsage };
export type ModelMeter = ModelIdentity & MeterUsage & { priceGroups?: PriceGroup[] };
export type MeterView = ModelMeter & { tokens: number; equivalent?: number; unpriced?: number; estimated?: true };

export function findModel<T extends ModelIdentity>(rows: T[] | undefined, model: ModelIdentity) {
	return rows?.find(row => row.provider === model.provider && row.id === model.id);
}

const validId = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 256 && !/[\x00-\x1f]/.test(v);
export function validReceiptModel(id: unknown): id is string {
	return isExternalModelId(id, "codex") && !id.includes("@");
}
function validIdentity(raw: ModelIdentity) {
	return raw && validId(raw.id) && validId(raw.provider);
}
const validAmount = (n: number) => Number.isFinite(n) && n >= 0;
const validTokens = (n: number) => Number.isSafeInteger(n) && n >= 0;
const fields = ["input", "output", "cacheRead", "cacheWrite"] as const;
const validCounts = (u: Counts) => !!u && fields.every(k => validTokens(u[k])) &&
	(u.cacheWrite12h === undefined || (validTokens(u.cacheWrite12h) && u.cacheWrite12h <= u.cacheWrite));
const matches = (items: Counts[], total: Counts) => fields.every(k => items.reduce((n, item) => n + item[k], 0) === total[k]);

export function validUsage(u: MeterUsage) {
	return validCounts(u) && validAmount(u.cost) && (u.actualModel === undefined || validReceiptModel(u.actualModel)) &&
		(u.unconfirmed === undefined || u.unconfirmed === true);
}

export function validMeterEvent(raw: MeterEvent) {
	return validIdentity(raw) && (raw.usage === undefined || validUsage(raw.usage));
}

export function loadMeters(raw: unknown): ModelMeter[] | undefined {
	if (!Array.isArray(raw)) return;
	return raw.filter(m => validIdentity(m) && validUsage(m)).map((m: ModelMeter) => {
		if (m.provider !== CHATGPT_PROVIDER) return m;
		const groups = m.priceGroups;
		if (Array.isArray(groups) && groups.every(g => validCounts(g) && (g.model === m.id || validReceiptModel(g.model)) &&
			(g.threshold === undefined || validTokens(g.threshold))) && matches(groups, m) &&
			groups.reduce((n, g) => n + (g.cacheWrite12h ?? 0), 0) === (m.cacheWrite12h ?? 0)) return m;
		// Legacy meters only have cumulative totals. Never treat them as one long request.
		return { ...m, priceGroups: legacyGroups(m) };
	});
}

export function parseBudgets(raw: unknown): ModelBudget[] {
	if (!Array.isArray(raw) || raw.length > 1000) throw new Error("模型限额列表无效。");
	const result: ModelBudget[] = [];
	for (const item of raw) {
		if (!validIdentity(item) || findModel(result, item)) throw new Error("限额模型无效或重复。");
		const { provider, id, tokens, usd, rates } = item;
		if (tokens !== undefined && (!validTokens(tokens) || !tokens)) throw new Error(id + " 的 Token 上限需为正整数。");
		if (usd !== undefined && (!validAmount(usd) || usd < 0.000001 || usd > 1000000))
			throw new Error(id + " 的金额上限需在 0.000001 至 1000000 美元之间。");
		if (rates !== undefined && (provider !== CHATGPT_PROVIDER || !rates ||
			![rates.input, rates.output, rates.cacheRead, rates.cacheWrite === undefined ? rates.input : rates.cacheWrite].every(n => validAmount(n) && n <= 1000000) ||
			!rates.input || !rates.output)) throw new Error(id + " 请填写完整的每百万 Token 报价，输入和输出价格须大于零。");
		if (tokens || usd || rates) result.push({ provider, id, tokens, usd,
			rates: rates && { input: rates.input, output: rates.output, cacheRead: rates.cacheRead,
				...(rates.cacheWrite !== undefined && { cacheWrite: rates.cacheWrite }) } });
	}
	return result;
}

export function totalTokens(usage: Counts) {
	return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function tierFor(usage: Counts, rates?: Rates) {
	const input = usage.input + usage.cacheRead + usage.cacheWrite;
	let tier: NonNullable<Rates["tiers"]>[number] | undefined;
	for (const t of rates?.tiers ?? []) {
		if (input > t.inputTokensAbove && (!tier || t.inputTokensAbove > tier.inputTokensAbove)) tier = t;
	}
	return tier;
}

function usd(usage: Counts, rates: UnitRates) {
	const extended = usage.cacheWrite12h ?? 0;
	const write = rates.cacheWrite ?? rates.input;
	return (usage.input * rates.input + (usage.cacheWrite - extended) * write + extended * (rates.cacheWrite12h ?? write) +
		usage.cacheRead * rates.cacheRead + usage.output * rates.output) / 1e6;
}

/** One physical request. Input already excludes cache reads and writes. */
export function equivalentUsd(usage: Counts, rates: Rates) {
	return usd(usage, tierFor(usage, rates) ?? rates);
}

function legacyGroups(row: ModelMeter): PriceGroup[] {
	const { id: model, input, output, cacheRead, cacheWrite, cacheWrite12h } = row;
	return totalTokens(row) ? [{ model, input, output, cacheRead, cacheWrite, cacheWrite12h }] : [];
}

function addCounts(target: Counts, usage: Counts) {
	for (const field of fields) target[field] += usage[field];
	if (usage.cacheWrite12h) target.cacheWrite12h = (target.cacheWrite12h ?? 0) + usage.cacheWrite12h;
}

export function addPriceGroup(groups: PriceGroup[], model: string, usage: Counts, catalog?: Rates) {
	const threshold = tierFor(usage, catalog)?.inputTokensAbove ?? 0;
	let group = groups.find(g => g.model === model && g.threshold === threshold);
	if (!group) {
		group = { model, threshold, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
		groups.push(group);
	}
	addCounts(group, usage);
}

export function addModelUsage(row: ModelMeter, usage: MeterUsage, catalog?: Rates) {
	if (row.provider === CHATGPT_PROVIDER) {
		if (usage.unconfirmed) row.unconfirmed = true;
		if (totalTokens(usage)) addPriceGroup(row.priceGroups ??= legacyGroups(row), usage.actualModel ?? row.id, usage, catalog);
	}
	addCounts(row, usage);
	row.cost += usage.cost;
}

type RateLookup = (id: string) => Rates | undefined;
export function priceGroups(groups: PriceGroup[], lookup: RateLookup) {
	let equivalent = 0, unpriced = 0, incomplete = false;
	for (const g of groups) {
		const base = lookup(g.model);
		if (!base) { unpriced += totalTokens(g); continue; }
		// A custom flat quote supersedes all built-in tiers. Unrecoverable legacy splits
		// are estimated at the base rate and flagged explicitly.
		if (g.threshold === undefined && tierFor(g, base)) incomplete = true;
		const tier = g.threshold && base.tiers?.find(t => t.inputTokensAbove === g.threshold);
		equivalent += usd(g, tier || base);
	}
	return { equivalent, unpriced, incomplete };
}

export function meterView(row: ModelMeter, rates?: Rates, lookup?: RateLookup): MeterView {
	const tokens = totalTokens(row);
	if (row.provider !== CHATGPT_PROVIDER) return { ...row, tokens, equivalent: undefined };
	const groups = row.priceGroups ?? [];
	if (!row.priceGroups && tokens) addPriceGroup(groups, row.id, row, rates);
	const priced = priceGroups(groups, id => id === row.id ? rates : lookup?.(id));
	return { ...row, tokens, equivalent: tokens && priced.unpriced < tokens ? priced.equivalent : undefined,
		...(priced.unpriced ? { unpriced: priced.unpriced } : {}), ...(priced.incomplete ? { estimated: true } : {}) };
}

export function budgetStop(policy: ModelBudget, usage: ModelMeter | undefined, rates?: Rates, lookup?: RateLookup) {
	const hint = "。可在「预算与通知」调整模型限额。";
	if (policy.tokens && usage && totalTokens(usage) >= policy.tokens)
		return policy.id + " 已达到本会话的 " + policy.tokens.toLocaleString() + " Token 上限" + hint;
	if (!policy.usd) return;
	const subscription = policy.provider === CHATGPT_PROVIDER;
	const priced = subscription && usage ? meterView(usage, rates, lookup) : undefined;
	if (subscription && (!rates || priced?.unpriced)) return policy.id + " 缺少 API 报价，无法执行折算上限" + hint;
	const amount = subscription ? priced?.equivalent ?? 0 : usage?.cost ?? 0;
	if (amount + 1e-12 >= policy.usd) return policy.id + " 已达到本会话的 $" + policy.usd +
		(subscription ? " API 折算上限" : " 费用上限") + hint;
}

export type ReceiptMessage = {
	role?: unknown; provider?: unknown; model?: unknown; stopReason?: unknown;
	subscriptionActualModel?: unknown; subscriptionContextWindow?: unknown;
	subscriptionUsageUnconfirmed?: unknown; subscriptionReceipts?: unknown; usage?: unknown;
};

/** The native message carries the sum. Use the split only if all four buckets reconcile. */
export function subscriptionReceipts(message: ReceiptMessage): MeterUsage[] | undefined {
	const items = message.subscriptionReceipts;
	if (message.role !== "assistant" || message.provider !== CHATGPT_PROVIDER || !Array.isArray(items) || !items.length ||
		!items.every(r => validUsage(r) && !r.unconfirmed && !r.cost)) return;
	if (!message.usage || !matches(items, message.usage as Counts)) return;
	if (items.length === 1 && !items[0].actualModel && !message.subscriptionUsageUnconfirmed &&
		validReceiptModel(message.subscriptionActualModel)) return [{ ...items[0], actualModel: message.subscriptionActualModel }];
	return items;
}

/** Missing receipts can occur on normal completion, failure, and cancellation alike. */
export function unconfirmedSubscriptionUsage(message: ReceiptMessage) {
	if (message.role !== "assistant" || message.provider !== CHATGPT_PROVIDER) return false;
	if (message.subscriptionUsageUnconfirmed === true) return true;
	if (message.subscriptionReceipts !== undefined) return !subscriptionReceipts(message);
	if (message.subscriptionUsageUnconfirmed === false) return false;
	if (!["stop", "toolUse", "error", "aborted", "length"].includes(String(message.stopReason))) return false;
	const u = message.usage as Partial<Counts> | undefined;
	return !fields.some(key => validTokens(u?.[key] ?? 0) && (u?.[key] ?? 0) > 0);
}

export type SubscriptionSummary = { tokens: number; equivalent: number; unpriced: number; unconfirmed?: true; estimated?: true };

export function subscriptionSummary(rows?: MeterView[], messages?: readonly ReceiptMessage[]): SubscriptionSummary | undefined {
	const summary: SubscriptionSummary = { tokens: 0, equivalent: 0, unpriced: 0 };
	for (const row of rows ?? []) {
		if (row.provider !== CHATGPT_PROVIDER) continue;
		summary.tokens += row.tokens;
		summary.unpriced += row.unpriced ?? (row.equivalent === undefined ? row.tokens : 0);
		summary.equivalent += row.equivalent ?? 0;
		if (row.unconfirmed) summary.unconfirmed = true;
		if (row.estimated) summary.estimated = true;
	}
	if (messages?.some(unconfirmedSubscriptionUsage)) summary.unconfirmed = true;
	return summary.tokens || summary.unconfirmed ? summary : undefined;
}
