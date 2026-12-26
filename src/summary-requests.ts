import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	compact, generateBranchSummary, SettingsManager,
	type ExtensionAPI, type ExtensionContext, type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import type { SpendingGuard } from "./model-spending.ts";
import { BRANCH_USAGE, SUMMARY_USAGE } from "./model-usage.ts";

class SummaryStop extends Error {}

function summaryRequests(pi: ExtensionAPI, ctx: ExtensionContext, guard: SpendingGuard, signal: AbortSignal, kind: typeof SUMMARY_USAGE | typeof BRANCH_USAGE) {
	const manager = ctx.sessionManager;
	if (typeof pi.appendUsage !== "function" || typeof manager.getLeafEntry !== "function")
		throw new SummaryStop("当前引擎无法记录摘要用量，已暂停生成摘要。");
	const model = ctx.model;
	if (!model) throw new SummaryStop("请先选择用于生成摘要的模型。");
	const settings = SettingsManager.create(ctx.cwd, process.env.PI_CODING_AGENT_DIR, { projectTrusted: ctx.isProjectTrusted() });
	const provider = settings.getProviderRetrySettings();
	const idle = settings.getHttpIdleTimeoutMs();
	const streamFn: StreamFn = async (target, context, options) => {
		signal.throwIfAborted();
		const stop = await guard(ctx, "summary");
		if (stop) throw new SummaryStop(stop.content);
		signal.throwIfAborted();
		// Keep the configured runtime's provider, routing and request-time auth.
		const stream = ctx.modelRegistry.streamSimple(target, context, {
			timeoutMs: provider.timeoutMs ?? (idle || 2147483647),
			websocketConnectTimeoutMs: settings.getWebSocketConnectTimeoutMs(),
			maxRetries: provider.maxRetries,
			maxRetryDelayMs: provider.maxRetryDelayMs,
			...options,
		});
		// The SDK reads the same settled promise. Write before validation,
		// retry or the next half of a split-turn summary can start.
		const message = await stream.result();
		const usage = message.usage;
		if (usage && (usage.input || usage.output || usage.cacheRead || usage.cacheWrite || usage.cost?.total)) {
			try {
				// appendUsage is synchronous but returns void. Use the actual native ID for
				// both the permit receipt and entry_appended, whichever arrives first.
				const previous = manager.getLeafId();
				const modelId = message.responseModel ?? message.model;
				pi.appendUsage({ kind, provider: message.provider, model: modelId, usage });
				const entry = manager.getLeafEntry();
				if (entry?.type !== "usage" || entry.id === previous || entry.kind !== kind ||
					entry.provider !== message.provider || entry.model !== modelId) throw new SummaryStop();
				await guard.recordModel?.(message);
				if (usage.cost?.total) await guard.recordSummary?.(entry.id, usage.cost.total);
			} catch {
				throw new SummaryStop("摘要用量未能保存，已停止后续请求。请检查会话目录。");
			}
		}
		if (message.stopReason === "length") throw new SummaryStop("摘要达到输出上限，原有上下文已保留。");
		if (message.stopReason === "aborted") throw new SummaryStop("摘要已取消。");
		return stream;
	};
	return { model, streamFn, settings, retry: settings.getRetrySettings(), signal, thinkingLevel: ctx.thinkingLevel };
}

// Pi ignores thrown extension errors and falls back to the unguarded default
// summarizer. An explicit cancellation is required on every failure path.
function cancel(ctx: ExtensionContext, error: unknown, signal: AbortSignal) {
	if (!signal.aborted) {
		const notice = error instanceof SummaryStop ? error.message : "摘要生成失败，原有上下文已保留。请检查模型连接后重试。";
		try { ctx.ui.notify(notice, "warning"); } catch { /* Still cancel if the UI has disconnected. */ }
	}
	return { cancel: true };
}

function restoreFileLists(event: SessionBeforeCompactEvent) {
	// Pi skips previous file lists for extension-generated summaries.
	const prior = event.branchEntries.findLast(entry => entry.type === "compaction");
	const data = prior?.details as { desktopSummary?: boolean; readFiles?: unknown; modifiedFiles?: unknown } | undefined;
	if (!prior?.fromHook || !data?.desktopSummary) return;
	if (Array.isArray(data.readFiles))
		for (const path of data.readFiles) if (typeof path === "string") event.preparation.fileOps.read.add(path);
	if (Array.isArray(data.modifiedFiles))
		for (const path of data.modifiedFiles) if (typeof path === "string") event.preparation.fileOps.edited.add(path);
}

export function registerSummaryRequests(
	pi: ExtensionAPI,
	guard: SpendingGuard,
	ephemeral: boolean,
	allowCompaction: (event: SessionBeforeCompactEvent) => Promise<boolean>,
) {
	pi.on("session_before_compact", async (event, ctx) => {
		// Reviewers and side questions use --no-session and have no persistent
		// context to compress. Never send a hidden second type of request.
		if (ephemeral) return { cancel: true };
		try {
			if (!await allowCompaction(event)) return { cancel: true };
			const { model, thinkingLevel, streamFn, retry } = summaryRequests(pi, ctx, guard, event.signal, SUMMARY_USAGE);
			restoreFileLists(event);
			const result = await compact(event.preparation, model, undefined, undefined, event.customInstructions,
				event.signal, thinkingLevel, streamFn, undefined, retry);
			// Every part already has an individual receipt. Persisting the
			// aggregate again would double bill successful compactions.
			return { compaction: { ...result, usage: undefined, details: { ...(result.details ?? {}), desktopSummary: true } } };
		} catch (error) {
			return cancel(ctx, error, event.signal);
		}
	});
	pi.on("session_before_tree", async ({ preparation, signal }, ctx) => {
		if (!preparation.userWantsSummary || !preparation.entriesToSummarize.length) return;
		if (ephemeral) return { cancel: true };
		try {
			const { settings, ...request } = summaryRequests(pi, ctx, guard, signal, BRANCH_USAGE);
			const result = await generateBranchSummary(preparation.entriesToSummarize, {
				...request,
				reserveTokens: settings.getBranchSummarySettings().reserveTokens,
				customInstructions: preparation.customInstructions,
				replaceInstructions: preparation.replaceInstructions,
			});
			if (!result.summary || result.aborted || result.error) return cancel(ctx, result.error, signal);
			return { summary: { summary: result.summary, details: { readFiles: result.readFiles ?? [], modifiedFiles: result.modifiedFiles ?? [] } } };
		} catch (error) {
			return cancel(ctx, error, signal);
		}
	});
}
