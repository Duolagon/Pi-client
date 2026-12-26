import { REQUEST_SHAPE_KEY, summarizeRequest, type RequestShape } from "./request-shape.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Sent only over RPC's status channel. Never put requests, URLs or headers in session history. */
export const PROVIDER_METRICS_KEY = "pi-desktop.request.v1";
const MAX_STATUSES = 8;
const outcomes = ["stop", "length", "toolUse", "aborted", "error", "pending", "deferred"] as const;

export interface ProviderMetrics {
	shape?: RequestShape;
	elapsedMs: number;
	firstDeltaMs?: number;
	responseCount: number;
	statuses: number[];
	outcome: typeof outcomes[number];
	estimatedCostUsd?: number;
	miss?: { tokens: number; extraUsd?: number; modelChanged: boolean; gapSeconds: number };
	/** Missing usage is unknown, not a zero-cost receipt. */
	tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export function cacheHitPercent(tokens: ProviderMetrics["tokens"]): number | undefined {
	if (!tokens) return;
	const total = tokens.input + tokens.cacheRead + tokens.cacheWrite;
	return total > 0 ? tokens.cacheRead * 100 / total : undefined;
}

// Compare only overlapping input. New context after a tree move or compaction
// is not a cache miss. Never infer costs from a provider that omits pricing.
type CacheBaseline = { input: number; model: string; timestamp: number; reported: boolean };
export function estimateMiss(previous: CacheBaseline | undefined, model: string, timestamp: number,
	usage: NonNullable<ProviderMetrics["tokens"]> & { cost?: { input: number; cacheRead: number; cacheWrite: number } },
	readPerMillion?: number): { next?: CacheBaseline; miss?: ProviderMetrics["miss"] } {
	const { input, cacheWrite, cacheRead, cost } = usage;
	const total = input + cacheWrite + cacheRead;
	if (!total || !Number.isFinite(timestamp)) return {};
	const next = { model, timestamp, input: total, reported: Boolean(cacheRead || cacheWrite || previous?.reported) };
	if (!previous || !next.reported) return { next };
	const tokens = Math.min(previous.input, total) - cacheRead;
	if (tokens <= 1024) return { next };
	const paid = cost && (cost.input + cost.cacheWrite) / (input + cacheWrite);
	const read = cacheRead && cost ? cost.cacheRead / cacheRead : (readPerMillion ?? 0) / 1e6;
	const extraUsd = paid && read > 0 && paid > read ? tokens * (paid - read) : undefined;
	const gapSeconds = Math.max(0, Math.round((timestamp - previous.timestamp) / 1000));
	return { next, miss: { tokens, extraUsd, modelChanged: model !== previous.model, gapSeconds } };
}

export function registerProviderMetrics(pi: ExtensionAPI) {
	let previous: CacheBaseline | undefined;
	const reset = () => { previous = undefined; };
	pi.on("session_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_compact", reset);
	let run: { start: number; firstDeltaMs?: number; responseCount: number; statuses: number[] } | undefined;
	let turnStart: number | undefined;
	const elapsed = (start: number) => Math.max(0, Math.round(performance.now() - start));
	pi.on("turn_start", () => {
		turnStart = performance.now();
		run = undefined;
	});
	pi.on("before_provider_request", ({ payload }, ctx) => {
		if (ctx.signal?.aborted) return;
		run ??= { start: performance.now(), responseCount: 0, statuses: [] };
		const shape = summarizeRequest(payload);
		if (shape) ctx.ui.setStatus(REQUEST_SHAPE_KEY, JSON.stringify(shape));
	});
	pi.on("after_provider_response", ({ status }) => {
		// Custom providers may only expose onResponse. Include turn preparation in that case.
		if (!run && turnStart !== undefined) run = { start: turnStart, responseCount: 0, statuses: [] };
		if (!run || !validStatus(status)) return;
		run.responseCount++;
		run.statuses.push(status);
		if (run.statuses.length > MAX_STATUSES) run.statuses.shift();
	});
	pi.on("message_update", ({ assistantMessageEvent: part }) => {
		if (run && run.firstDeltaMs === undefined &&
			(part.type === "text_delta" || part.type === "thinking_delta" || part.type === "toolcall_delta") && part.delta)
			run.firstDeltaMs = elapsed(run.start);
	});
	pi.on("message_end", ({ message }, ctx) => {
		if (!run || message.role !== "assistant") return;
		const { start, firstDeltaMs, responseCount, statuses } = run;
		run = undefined;
		turnStart = undefined;
		const { input, output, cacheRead, cacheWrite } = message.usage;
		const model = message.responseModel ?? message.model;
		const price = ctx.model?.provider === message.provider && ctx.model?.id === model ? ctx.model?.cost?.cacheRead : undefined;
		const { next, miss } = estimateMiss(previous, JSON.stringify([message.provider, model]), message.timestamp, message.usage, price);
		previous = next;
		const record: ProviderMetrics = {
			elapsedMs: elapsed(start), firstDeltaMs, responseCount, statuses, outcome: message.stopReason, miss,
			estimatedCostUsd: message.usage.cost?.total || undefined,
			tokens: input || output || cacheRead || cacheWrite ? { input, output, cacheRead, cacheWrite } : undefined,
		};
		ctx.ui.setStatus(PROVIDER_METRICS_KEY, JSON.stringify(record));
	});
	pi.on("agent_end", () => { run = undefined; turnStart = undefined; });
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff;
const validStatus = (n: number) => Number.isInteger(n) && n >= 100 && n <= 599;

/** An extension can send arbitrary status text. Rebuild the allowlisted shape before forwarding to the window. */
export function parseProviderMetrics(text: string | undefined): ProviderMetrics | undefined {
	if (!text || text.length > 512) return;
	try {
		const { elapsedMs, firstDeltaMs, responseCount, statuses, outcome, tokens, estimatedCostUsd, miss } = JSON.parse(text) as ProviderMetrics;
		if (!count(elapsedMs) || (firstDeltaMs !== undefined && (!count(firstDeltaMs) || firstDeltaMs > elapsedMs)) ||
			!count(responseCount) || !Array.isArray(statuses) || statuses.length !== Math.min(responseCount, MAX_STATUSES) ||
			!statuses.every(validStatus) || !outcomes.includes(outcome)) return;
		const sample: ProviderMetrics = { elapsedMs, firstDeltaMs, responseCount, statuses, outcome };
		if (estimatedCostUsd !== undefined) {
			if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd <= 0) return;
			sample.estimatedCostUsd = estimatedCostUsd;
		}
		if (tokens !== undefined) {
			const { input, output, cacheRead, cacheWrite } = tokens;
			if (![input, output, cacheRead, cacheWrite].every(count)) return;
			sample.tokens = { input, output, cacheRead, cacheWrite };
		}
		if (miss !== undefined) {
			const { tokens: missed, extraUsd, modelChanged, gapSeconds } = miss;
			if (!sample.tokens || !count(missed) || missed <= 1024 || missed > sample.tokens.input + sample.tokens.cacheWrite ||
				typeof modelChanged !== "boolean" || !count(gapSeconds) ||
				(extraUsd !== undefined && (!Number.isFinite(extraUsd) || extraUsd <= 0))) return;
			sample.miss = { tokens: missed, extraUsd, modelChanged, gapSeconds };
		}
		return sample;
	} catch {
		return;
	}
}
