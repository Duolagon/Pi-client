import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { subscriptionReceipts, validReceiptModel, type ReceiptMessage, type SubscriptionSummary } from "../model-budget.ts";
import { sessionDollars } from "../session-usage.ts";

export function subscriptionTokens(row: SubscriptionSummary, style: "count" | "full" | "compact" = "count") {
	if (row.unconfirmed && !row.tokens) return "用量未确认";
	const n = row.tokens;
	const count = style !== "compact" ? n.toLocaleString() :
		n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n);
	return (row.unconfirmed ? "已确认 " : "") + count + (style === "count" ? "" : " Token");
}

export function subscriptionAmount(row: SubscriptionSummary, compact = false) {
	if (row.unconfirmed && !row.tokens) return "—";
	if (row.tokens && row.unpriced === row.tokens) return "暂无报价";
	const value = compact && row.equivalent >= 0.01 ? "$" + row.equivalent.toFixed(2) : sessionDollars(row.equivalent);
	return (row.estimated ? "约 " : "") + value + (row.unpriced || row.unconfirmed ? "（部分）" : "");
}

export function subscriptionLabel(row: SubscriptionSummary) {
	if (row.unconfirmed && !row.tokens) return "用量未确认";
	return subscriptionTokens(row, "full") + " · API 折算 " + subscriptionAmount(row);
}

/** Only transport-reported metadata belongs here. A configured window is not a receipt. */
export function subscriptionReceiptDetails(messages: readonly ReceiptMessage[]) {
	const requested = new Set<string>(), actual = new Set<string>(), windows = new Set<number>();
	let routed = false;
	for (const m of messages) {
		if (m.role !== "assistant" || m.provider !== CHATGPT_PROVIDER || !validReceiptModel(m.model)) continue;
		const id = m.model;
		requested.add(id);
		const window = m.subscriptionContextWindow;
		if (typeof window === "number" && Number.isSafeInteger(window) && window > 0 && window <= 10_000_000) windows.add(window);
		const receipts = subscriptionReceipts(m);
		const reported = validReceiptModel(m.subscriptionActualModel) ? m.subscriptionActualModel : undefined;
		const models = receipts?.map(r => r.actualModel ?? id) ?? [reported ?? m.model];
		if (reported && m.subscriptionUsageUnconfirmed) models.push(reported);
		for (const model of models) {
			if (model !== m.model) routed = true;
			actual.add(model);
		}
	}
	if (!routed && !windows.size) return;
	const parts = [];
	if (routed) parts.push("请求模型 " + [...requested].join("、"), "实际模型 " + [...actual].join("、"));
	if (windows.size) parts.push("回执上下文窗口 " + [...windows].map(n => n.toLocaleString("en-US")).join("、") + " Token");
	return { text: parts.join(" · "), routed };
}
