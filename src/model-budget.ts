import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";

export type ModelIdentity = { provider: string; id: string };
export type Rates = { input: number; cacheRead: number; output: number };
export type ModelBudget = ModelIdentity & { tokens?: number; usd?: number; rates?: Rates };
export type MeterUsage = Rates & { cacheWrite: number; cost: number };
export type MeterEvent = ModelIdentity & { usage?: MeterUsage };
export type ModelMeter = ModelIdentity & MeterUsage;
export type MeterView = ModelMeter & { tokens: number; equivalent?: number };

export function findModel<T extends ModelIdentity>(rows: T[] | undefined, model: ModelIdentity) {
	return rows?.find(row => row.provider === model.provider && row.id === model.id);
}

function validIdentity(raw: ModelIdentity) {
	return raw && [raw.id, raw.provider].every(v => typeof v === "string" && v.length > 0 && v.length <= 256 && !/[\x00-\x1f]/.test(v));
}
const validAmount = (n: number) => Number.isFinite(n) && n >= 0;
const validTokens = (n: number) => Number.isSafeInteger(n) && n >= 0;
export function validUsage(u: MeterUsage) {
	return !!u && [u.input, u.output, u.cacheRead, u.cacheWrite].every(validTokens) && validAmount(u.cost);
}

export function validMeterEvent(raw: MeterEvent) {
	return validIdentity(raw) && (raw.usage === undefined || validUsage(raw.usage));
}

export function loadMeters(raw: unknown): ModelMeter[] | undefined {
	if (Array.isArray(raw)) return raw.filter(m => validIdentity(m) && validUsage(m));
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
			![rates.input, rates.output, rates.cacheRead].every(n => validAmount(n) && n <= 1000000) ||
			!rates.input || !rates.output)) throw new Error(id + " 请填写完整的每百万 Token 报价，输入和输出价格须大于零。");
		if (tokens || usd || rates) result.push({ provider, id, tokens, usd,
			rates: rates && { input: rates.input, output: rates.output, cacheRead: rates.cacheRead } });
	}
	return result;
}

export function totalTokens(usage: Omit<MeterUsage, "cost">) {
	return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/** Codex reports cached tokens inside input. Receipts have already separated them. */
export function equivalentUsd(usage: Omit<MeterUsage, "cost">, rates: Rates) {
	return ((usage.input + usage.cacheWrite) * rates.input + usage.cacheRead * rates.cacheRead + usage.output * rates.output) / 1e6;
}

export function meterView(row: ModelMeter, rates?: Rates): MeterView {
	return { ...row, tokens: totalTokens(row), equivalent: row.provider === CHATGPT_PROVIDER && rates ? equivalentUsd(row, rates) : undefined };
}

export function budgetStop(policy: ModelBudget, usage: ModelMeter | undefined, rates?: Rates) {
	const hint = "。可在「预算与通知」调整模型限额。";
	if (policy.tokens && usage && totalTokens(usage) >= policy.tokens)
		return policy.id + " 已达到本会话的 " + policy.tokens.toLocaleString() + " Token 上限" + hint;
	if (!policy.usd) return;
	const subscription = policy.provider === CHATGPT_PROVIDER;
	if (subscription && !rates) return policy.id + " 缺少 API 报价，无法执行折算上限" + hint;
	const amount = usage ? (subscription ? equivalentUsd(usage, rates!) : usage.cost) : 0;
	if (amount + 1e-12 >= policy.usd) return policy.id + " 已达到本会话的 $" + policy.usd +
		(subscription ? " API 折算上限" : " 费用上限") + hint;
}

export function subscriptionSummary(rows?: MeterView[]) {
	let tokens = 0, equivalent = 0, unpriced = 0;
	for (const row of rows ?? []) {
		if (row.provider !== CHATGPT_PROVIDER) continue;
		tokens += row.tokens;
		if (row.equivalent === undefined) unpriced += row.tokens;
		else equivalent += row.equivalent;
	}
	return tokens ? { tokens, equivalent, unpriced } : undefined;
}
