import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";
import { catalogRates } from "./subscription-catalog.ts";
import {
	totalTokens, equivalentUsd, findModel, priceGroups, subscriptionReceipts, unconfirmedSubscriptionUsage,
	type SubscriptionSummary, type ModelBudget,
} from "./model-budget.ts";
import { localDay, splitRequests, type UsageRecord } from "./usage-stats.ts";
import type { Message, UsageStatsReport } from "./shared.ts";

export { catalogRates };

export function subscriptionRates(id: string, budgets?: ModelBudget[]) {
	return findModel(budgets, { provider: CHATGPT_PROVIDER, id })?.rates ?? catalogRates(id);
}

export function priceSubscriptions(report: UsageStatsReport, budgets?: ModelBudget[]) {
	const prefix = CHATGPT_PROVIDER + "/";
	delete report.subscription;
	for (const row of report.models) {
		if (!row.key.startsWith(prefix)) continue;
		const rates = subscriptionRates(row.key.slice(prefix.length), budgets);
		delete row.equivalent;
		const summary: SubscriptionSummary = report.subscription ??= { tokens: 0, equivalent: 0, unpriced: 0 };
		if (row.unconfirmed) summary.unconfirmed = true;
		summary.tokens += row.tokens;
		if (!rates) summary.unpriced += row.tokens;
		else {
			row.equivalent = row.priceGroups ? priceGroups(row.priceGroups, () => rates).equivalent : equivalentUsd(row, rates);
			summary.equivalent += row.equivalent;
		}
	}
}

export type UsageScope = SubscriptionSummary & { fees: number };
const emptyScope = (): UsageScope => ({ tokens: 0, equivalent: 0, unpriced: 0, fees: 0 });

function addUsage(scope: UsageScope, row: Pick<UsageRecord, "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite12h" | "cost" | "unconfirmed">,
	id: string | undefined, budgets?: ModelBudget[]) {
	if (!id) {
		scope.fees += row.cost;
		return;
	}
	if (row.unconfirmed) scope.unconfirmed = true;
	const n = totalTokens(row);
	scope.tokens += n;
	const rates = subscriptionRates(id, budgets);
	if (rates) scope.equivalent += equivalentUsd(row, rates);
	else scope.unpriced += n;
}

/** Only direct assistant calls in the latest prompt on this branch. Ignore tool-result rollups. */
export function latestTaskUsage(messages: readonly Message[], budgets?: ModelBudget[]) {
	const scope = emptyScope();
	const start = messages.findLastIndex(message => message.role === "user");
	if (start < 0) return;
	for (let i = start + 1; i < messages.length; i++) {
		const m = messages[i];
		if (m.role !== "assistant") continue;
		if (unconfirmedSubscriptionUsage(m)) scope.unconfirmed = true;
		const receipts = subscriptionReceipts(m);
		if (receipts) {
			for (const r of receipts) addUsage(scope, r, r.actualModel ?? m.model, budgets);
			continue;
		}
		if (!m.usage) continue;
		const { input, output, cacheRead, cacheWrite, cost } = m.usage;
		addUsage(scope, { input: input ?? 0, output: output ?? 0, cacheRead: cacheRead ?? 0, cacheWrite: cacheWrite ?? 0, cost: cost?.total ?? 0 },
			m.provider === CHATGPT_PROVIDER ? m.model : undefined, budgets);
	}
	return scope;
}

/** Use local calendar boundaries. Weekly account resets are independent of this Monday. */
export function calendarUsage(now: number, budgets?: ModelBudget[]) {
	const today = new Date(now);
	const monday = new Date(now);
	monday.setDate(today.getDate() - (today.getDay() + 6) % 7);
	const date = localDay(now);
	const week = localDay(monday.getTime());
	const month = date.slice(0, 8) + "01";
	const periods = { today: emptyScope(), week: emptyScope(), month: emptyScope() };
	const prefix = CHATGPT_PROVIDER + "/";
	return {
		periods,
		add(record: UsageRecord) {
			if (record.day > date || (record.day < week && record.day < month)) return;
			for (const request of splitRequests(record)) {
				const id = request.model.startsWith(prefix) ? request.model.slice(prefix.length) : undefined;
				if (record.day === date) addUsage(periods.today, request, id, budgets);
				if (record.day >= week) addUsage(periods.week, request, id, budgets);
				if (record.day >= month) addUsage(periods.month, request, id, budgets);
			}
		},
	};
}
