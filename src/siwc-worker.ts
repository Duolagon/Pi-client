import { visibleDelta } from "./subscription-watch.ts";
import { secretEnv } from "./env-secrets.ts";
import { postLoopbackNdjson, postLoopbackJson } from "./loopback-request.ts";
import type { SubscriptionHooks } from "./multi-controller-provider.ts";
import type { PlanOutcome } from "./siwc-responses.ts";
import { isPlanStage, parseProgress, subscriptionId, type SubscriptionReport } from "./subscription-trace.ts";

export async function runPlanRequest(
	body: Record<string, unknown>,
	hooks: SubscriptionHooks,
	signal?: AbortSignal,
	report?: SubscriptionReport
) {
	const url = secretEnv("PI_DESKTOP_PERMIT_URL");
	const token = secretEnv("PI_DESKTOP_PERMIT_TOKEN");
	if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token || !/^[a-f0-9]{64}$/.test(token))
		throw new Error("订阅请求缺少本机授权，已暂停。");
	report?.("direct");
	let first = true;
	const result = await postLoopbackNdjson(
		url,
		"/plan-response",
		token,
		{ ...body, localId: hooks.id, priorId: hooks.previousId },
		(progress) => {
			if (
				progress &&
				typeof progress === "object" &&
				"stage" in progress &&
				isPlanStage(progress.stage) &&
				!signal?.aborted
			)
				report?.(progress.stage, "progress" in progress ? parseProgress(progress.progress) : undefined);
			if (typeof progress === "string" && progress && !signal?.aborted) {
				if (first && visibleDelta(progress)) {
					report?.("firstText");
					first = false;
				}
				hooks.text(progress);
			}
		},
		signal
	).catch(() => undefined);
	signal?.throwIfAborted();
	const packet = result?.body as { ok?: boolean; data?: PlanOutcome } | undefined;
	if (result?.status !== 200 || !packet?.ok || !packet.data) throw new Error("订阅传输中断，未切换至 API。");
	const data = packet.data;
	hooks.unconfirmed = !data.usage && !data.notSent && !data.replayed;
	if (data.actualModel) {
		hooks.actualModel = data.actualModel;
		report?.("rerouted");
	}
	if (data.usage) {
		hooks.usage(data.usage);
		report?.("metered");
	}
	if (data.error || !data.reply) {
		if (data.timeout) report?.("timeout", parseProgress(data.timeout));
		else report?.(data.limited ? "directLimited" : "directIncomplete");
		throw new Error((data.error || "订阅回复未完成。") + "未切换至 API。");
	}
	report?.("completed");
	return { reply: data.reply };
}

// Codex runs in the engine process. Keep extension control on the authenticated
// permit channel and detach when this invocation stops accepting extensions.
export function bindNativeWait(id: string, extend: () => boolean) {
	const url = secretEnv("PI_DESKTOP_PERMIT_URL");
	const token = secretEnv("PI_DESKTOP_PERMIT_TOKEN");
	if (
		!subscriptionId(id) ||
		!url ||
		!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) ||
		!token ||
		!/^[a-f0-9]{64}$/.test(token)
	)
		return () => {};
	const control = new AbortController();
	async function wait(origin: string, permit: string) {
		while (!control.signal.aborted) {
			const response = await postLoopbackJson(origin, "/subscription-wait", permit, { id }, control.signal);
			if (control.signal.aborted || response.status !== 200 || (response.body as { ok?: unknown })?.ok !== true) return;
			// A fresh preview may have overtaken the click. Only acknowledge an accepted extension.
			if (extend()) return;
		}
	}
	void wait(url, token).catch(() => {
		/* Optional control channel, deadlines remain in force. */
	});
	return () => control.abort();
}
