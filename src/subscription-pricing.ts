import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";
import { providerModels } from "./provider-presets.ts";
import { equivalentUsd, findModel, type ModelBudget, type Rates } from "./model-budget.ts";
import type { UsageStatsReport } from "./shared.ts";

/** Only exact IDs from the pinned catalog. Never substitute a similarly named model. */
export function catalogRates(id: string): Rates | undefined {
	const cost = providerModels.openai.find(model => model.id === id)?.cost;
	if (!cost?.input || !cost.output || !Number.isFinite(cost.cacheRead)) return;
	return { input: cost.input, cacheRead: cost.cacheRead, output: cost.output };
}

export function subscriptionRates(id: string, budgets?: ModelBudget[]) {
	return findModel(budgets, { provider: CHATGPT_PROVIDER, id })?.rates ?? catalogRates(id);
}

export function priceSubscriptions(report: UsageStatsReport, budgets?: ModelBudget[]) {
	const prefix = CHATGPT_PROVIDER + "/";
	for (const row of report.models) {
		if (!row.key.startsWith(prefix)) continue;
		const rates = subscriptionRates(row.key.slice(prefix.length), budgets);
		const summary = report.subscription ??= { tokens: 0, equivalent: 0, unpriced: 0 };
		summary.tokens += row.tokens;
		if (!rates) summary.unpriced += row.tokens;
		else {
			row.equivalent = equivalentUsd(row, rates);
			summary.equivalent += row.equivalent;
		}
	}
}
