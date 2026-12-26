import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";
import type { MeterEvent } from "./model-budget.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { readFile } from "node:fs/promises";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BALANCE_PROVIDER_NAMES, balanceFor, fetchBalance, formatBalance, validBalanceTarget } from "./provider-balance.ts";
import { secretEnv } from "./env-secrets.ts";
import { postLoopbackJson } from "./loopback-request.ts";
import { canSpend, type Boundary, type PermitCheck, type SpendingStop } from "./request-authorization.ts";
import { sessionCost } from "./model-usage.ts";

interface GuardOptions {
	child: boolean;
	connectionTest: boolean;
	ephemeral: boolean;
	target(provider: string): unknown;
	physicalModel?(model: ExtensionContext["model"]): ExtensionContext["model"];
}

export interface SpendingGuard {
	(ctx: ExtensionContext, at: Exclude<Boundary, "summary_receipt">, anticipated?: number): Promise<SpendingStop | undefined>;
	recordModel?(message: AssistantMessage): Promise<void>;
	recordSummary?(entryId: string, amount: number): Promise<void>;
}

/** One dedicated credential per worker, with no authority to call tools. Fail closed on transport errors. */
function hostPermit() {
	const url = secretEnv("PI_DESKTOP_PERMIT_URL");
	const token = secretEnv("PI_DESKTOP_PERMIT_TOKEN");
	if (!url && !token) return;
	return async (check: PermitCheck): Promise<SpendingStop | undefined> => {
		if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token || !/^[a-f0-9]{64}$/.test(token))
			throw new Error("模型请求授权配置异常。");
		const { status, body } = await postLoopbackJson(url, "/permit", token, check, AbortSignal.timeout(8000));
		const result = body as { ok?: boolean; stop?: SpendingStop | null };
		if (status !== 200 || result?.ok !== true) throw new Error("模型请求授权失败。");
		if (result.stop === null) return;
		if (!result.stop || typeof result.stop.content !== "string" || !result.stop.content) throw new Error("模型请求授权响应异常。");
		return result.stop;
	};
}

/** The Codex adapter can issue a corrective call within a single assistant message. */
export async function subscriptionPermit(meter: MeterEvent) {
	const permit = hostPermit();
	if (!permit) throw new Error("订阅请求缺少额度检查，已暂停。");
	const stop = await permit({ at: "model", spent: 0, anticipated: 0, meter });
	if (stop) throw new Error(stop.content);
}

/**
 * All desktop RPC roles share this decision, including the SDK paths that
 * bypass input / before_provider_request. Read the live reservation file
 * on every check. Only the next provider call may reuse its preflight.
 */
export function registerSpendingGuard(pi: ExtensionAPI, options: GuardOptions): SpendingGuard {
	const costFile = process.env.PI_DESKTOP_MAX_COST_FILE;
	const fixed = Number(process.env.PI_DESKTOP_MAX_COST);
	const floor = options.connectionTest ? 0 : Number(process.env.PI_DESKTOP_MIN_BALANCE);
	const hasFloor = Number.isFinite(floor) && floor > 0;
	const hasCap = Boolean(costFile) || process.env.PI_DESKTOP_MAX_COST !== undefined;
	const permit = options.connectionTest ? undefined : hostPermit();
	if (!hasCap && !hasFloor && !permit) {
		if (options.ephemeral) pi.on("cache_warming_decision", () => ({ action: "stop" }));
		return async () => undefined;
	}

	const checkCost = async (spent: number, anticipated: number) => {
		if (!hasCap) return;
		const limit = costFile ? Number(await readFile(costFile, "utf8").catch(() => "NaN")) : fixed;
		if (!Number.isFinite(limit) || limit < 0) return "无法确认当前会话的费用额度，本次请求已暂停。";
		if (canSpend(limit, spent, anticipated)) return;
		if (anticipated > 0 && canSpend(limit, spent))
			return `本轮单次请求最高费用为 $${anticipated.toFixed(6)}，剩余额度 $${(limit - spent).toFixed(6)} 可能不足，已暂停下一次请求。`;
		return options.child
			? `子 Agent 已用完会话剩余的费用额度（$${spent.toFixed(2)}），已自动停止。`
			: `会话费用额度已用完或已预留，已自动停止。当前对话已用 $${spent.toFixed(4)}，分配上限 $${limit.toFixed(4)}。子任务、压缩、独立评审、侧问和提交说明共用会话额度。`;
	};

	const pending = new Map<string, Promise<string | undefined>>();
	let preflight: { provider: string; at: number; notice?: string } | undefined;
	const checkBalance = async (ctx: ExtensionContext, at: Boundary) => {
		const model = options.physicalModel?.(ctx.model) ?? ctx.model;
		if (!hasFloor || !model?.provider.startsWith("desktop-")) return;
		const provider = model.provider.slice(8);
		const target = validBalanceTarget(options.target(provider));
		if (!target) return;
		const previous = preflight;
		preflight = undefined;
		if (at === "request" && previous?.provider === provider && Date.now() - previous.at < 30_000)
			return previous.notice;
		const name = BALANCE_PROVIDER_NAMES[target.kind];
		const unavailable = `无法确认 ${name} 账户余额，已按余额底线暂停。请检查连接后重试。`;
		const lookup = async () => {
			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
			if (!auth.ok || !auth.apiKey) return unavailable;
			const result = await fetchBalance(target, auth.apiKey, { signal: AbortSignal.timeout(5000) });
			if (!result.available) return `${name} 账户余额已不足以调用模型，已自动停止。充值后再继续。`;
			const item = balanceFor(result, target.currency);
			if (!item) return result.note ? `${result.note} 无法确认余额底线，已暂停请求。` : unavailable;
			if (item.amount <= floor) {
				const minimum = formatBalance({ currency: item.currency, amount: floor });
				return `${name} 账户余额 ${formatBalance(item)} 已到底线 ${minimum}，已自动停止。可充值，或在设置中调低余额底线。`;
			}
		};
		let task = pending.get(provider);
		if (!task) {
			task = lookup().catch(() => unavailable).finally(() => pending.delete(provider));
			pending.set(provider, task);
		}
		const notice = await task;
		if (at === "input" || at === "settle") preflight = { provider, at: Date.now(), notice };
		return notice;
	};

	const check: SpendingGuard = async (ctx, at, anticipated = 0) => {
		try {
			// A session ceiling limits model dispatches. Its existing manual approvals
			// must stay available for cancellation and receipt reconciliation.
			if (at === "goal_tool") return await permit?.({ at, spent: 0, anticipated: 0 });
			const spent = hasCap ? sessionCost(ctx.sessionManager.getEntries()) : 0;
			let cost = await checkCost(spent, anticipated);
			if (cost && permit && at === "settle") {
				// Let the host classify the final receipt. A foreground tool result can
				// reach native stats just before the host publishes the updated cap.
				const stop = await permit({ at, spent, anticipated });
				if (stop?.customType === "desktop_goal_cost" || stop?.customType === "desktop_cancelled") return stop;
				// Both checks must pass, including the original limit file after the handoff.
				if (!stop && costFile && !options.child && !options.ephemeral) cost = await checkCost(spent, anticipated);
			}
			if (cost) return { customType: "desktop_max_cost", content: cost };
			const balance = await checkBalance(ctx, at);
			if (balance) return { customType: "desktop_min_balance", content: balance };
			// Never reuse permission to spend. A previous balance lookup can be shared,
			// but the host checks the current goal, cancellation and sibling reservations again.
			const current = hasFloor && hasCap ? sessionCost(ctx.sessionManager.getEntries()) : spent;
			if (permit) {
				const model = options.physicalModel?.(ctx.model) ?? ctx.model;
				const meter = model?.id && model.provider && (at === "request" || at === "summary" || at === "cache")
					? { provider: model.provider, id: model.id } : undefined;
				return await permit({ at, spent: current, anticipated, ...(meter ? { meter } : {}) });
			}
			if (hasFloor && costFile) {
				const updated = await checkCost(current, anticipated);
				if (updated) return { customType: "desktop_max_cost", content: updated };
			}
		} catch {
			// Pi treats a thrown extension error as an absent hook.
			return { customType: "desktop_max_cost", content: "费用检查失败，已暂停请求。请重试。" };
		}
	};
	if (permit) check.recordSummary = async (entryId, spent) => {
		const stop = await permit({ at: "summary_receipt", entryId, spent, anticipated: 0 });
		if (stop) throw new Error(stop.content);
	};
	if (permit) check.recordModel = async message => {
		if (message.provider === CHATGPT_PROVIDER || !message.usage || !message.provider || !message.model) return;
		const { input, output, cacheRead, cacheWrite, cost } = message.usage;
		if (!(input || output || cacheRead || cacheWrite || cost?.total)) return;
		const stop = await permit({ at: "model", spent: 0, anticipated: 0, meter: {
			provider: message.provider, id: message.model, usage: { input, output, cacheRead, cacheWrite, cost: cost?.total ?? 0 },
		} });
		if (stop) throw new Error(stop.content);
	};
	let stopped = false;
	pi.on("input", async (_event, ctx) => {
		const stop = await check(ctx, "input");
		if (!stop) return { action: "continue" };
		if (stop.customType === "desktop_cancelled") return { action: "handled" };
		try { ctx.ui.notify(stop.content, "warning"); } catch { /* A disconnected UI must not let the request through. */ }
		return { action: "handled" };
	});
	// A tool loop repeats a growing context. Use the largest settled request in
	// this run as headroom, without charging estimates or leaking them into a new prompt.
	let peak = 0;
	pi.on("before_agent_start", () => { stopped = false; peak = 0; });
	pi.on("message_end", async (event, ctx) => {
		if (event.message.role !== "assistant") return;
		const cost = event.message.usage?.cost?.total;
		if (Number.isFinite(cost) && cost > peak) peak = cost;
		try { await check.recordModel?.(event.message); }
		catch {
			stopped = true;
			ctx.abort();
			ctx.ui.notify("未能保存模型用量，已暂停后续请求。", "warning");
		}
	});
	pi.on("tool_call", async (_event, ctx) => {
		// A tool proposed by a response that exhausted the budget must not
		// run before turn_end. No additional provider balance lookup here.
		if (!permit || options.ephemeral) return;
		const stop = await check(ctx, "goal_tool");
		if (!stop) return;
		return { block: true, terminate: true, reason: stop.content };
	});
	pi.on("before_provider_request", async (_event, ctx) => {
		const stop = await check(ctx, "request", peak);
		if (!stop) return;
		ctx.abort();
		if (!stopped && stop.customType !== "desktop_cancelled") ctx.ui.notify(stop.content, "warning");
		stopped = true;
	});
	pi.on("turn_end", async (event, ctx) => {
		if (stopped) return;
		const stop = await check(ctx, "settle");
		if (!stop) return;
		// A complete answer can meet the goal on the last paid request.
		if (stop.customType === "desktop_goal_cost" && event.message?.role === "assistant" && event.message.stopReason === "stop")
			return { continue: false, entries: [{ type: "custom_message", ...stop, display: true }] };
		stopped = true;
		ctx.abort();
		// The native aborted assistant entry already records the cancellation in the transcript.
		if (stop.customType === "desktop_cancelled") return { continue: false };
		return { continue: false, entries: [{ type: "custom_message", ...stop, display: true }] };
	});
	pi.on("cache_warming_decision", async (event, ctx) => {
		if (options.ephemeral || (event.action === "warm" && await check(ctx, "cache", event.warmCost))) return { action: "stop" };
	});
	return check;
}
