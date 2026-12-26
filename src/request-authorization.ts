import { validMeterEvent, type MeterEvent } from "./model-budget.ts";
/** The host binds the caller to a runtime/reservation. No IDs supplied by a model can select a budget. */
export type Boundary = "input" | "goal_tool" | "request" | "settle" | "summary" | "cache" | "summary_receipt";
export interface PermitCheck {
	at: Boundary | "model";
	meter?: MeterEvent;
	spent: number;
	anticipated: number;
	/** Native appendUsage entry ID. Only summaries bypass the RPC message stream. */
	entryId?: string;
}
export interface SpendingStop {
	customType: "desktop_max_cost" | "desktop_min_balance" | "desktop_goal_cost" | "desktop_cancelled";
	content: string;
}
export type Permit = (check: PermitCheck) => Promise<SpendingStop | undefined>;

const boundaries = new Set<Boundary>(["input", "goal_tool", "request", "settle", "summary", "cache", "summary_receipt"]);
export function parsePermit(value: unknown): PermitCheck | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return;
	const { at, spent, anticipated, entryId, meter } = value as PermitCheck;
	if (at === "model") {
		if (spent !== 0 || anticipated !== 0 || !meter || !validMeterEvent(meter) || Object.keys(value).length !== 4) return;
		return { at, spent, anticipated, meter };
	}
	if (meter !== undefined && (!["request", "summary", "cache"].includes(at) || !validMeterEvent(meter) || meter.usage !== undefined)) return;
	const receipt = at === "summary_receipt";
	if (at === "goal_tool" && (spent !== 0 || anticipated !== 0)) return;
	if (receipt && (typeof entryId !== "string" || !entryId || entryId.length > 200 || anticipated !== 0)) return;
	if (!boundaries.has(at) || !Number.isFinite(spent) || spent < 0 ||
		!Number.isFinite(anticipated) || anticipated < 0 || Object.keys(value).length !== (receipt || meter ? 4 : 3)) return;
	return { at, spent, anticipated, ...(receipt ? { entryId } : {}), ...(meter ? { meter } : {}) };
}

/** A request already sent may overshoot. Its receipt must block the next one. */
export function canSpend(limit: number, spent: number, anticipated = 0): boolean {
	return Number.isFinite(limit) && Number.isFinite(spent) && spent >= 0 && anticipated >= 0 &&
		limit - spent > 1e-12 && anticipated <= limit - spent + 1e-12;
}

export const cancelledStop: SpendingStop = { customType: "desktop_cancelled", content: "任务正在停止，已取消后续模型请求。" };
export const goalStop: SpendingStop = { customType: "desktop_goal_cost", content: "已达到目标费用上限，已停止后续请求。" };
export const sessionStop: SpendingStop = { customType: "desktop_max_cost", content: "会话的费用额度已用完或被运行中的任务预留。" };
