import { secretEnv } from "./env-secrets.ts";
import { postLoopbackNdjson } from "./loopback-request.ts";
import type { SubscriptionHooks } from "./multi-controller-provider.ts";
import type { PlanOutcome } from "./siwc-responses.ts";
import { isPlanStage, type SubscriptionStage } from "./subscription-trace.ts";

export async function runPlanRequest(body: Record<string, unknown>, hooks: SubscriptionHooks,
	signal?: AbortSignal, report?: (stage: SubscriptionStage) => void) {
	const url = secretEnv("PI_DESKTOP_PERMIT_URL");
	const token = secretEnv("PI_DESKTOP_PERMIT_TOKEN");
	if (!url || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !token || !/^[a-f0-9]{64}$/.test(token))
		throw new Error("订阅请求缺少本机授权，已暂停。");
	report?.("direct");
	let first = true;
	const result = await postLoopbackNdjson(url, "/plan-response", token, { ...body, localId: hooks.id, priorId: hooks.previousId }, progress => {
		if (progress && typeof progress === "object" && "stage" in progress && isPlanStage(progress.stage) && !signal?.aborted)
			report?.(progress.stage);
		if (typeof progress === "string" && progress && !signal?.aborted) {
			if (first) report?.("firstText");
			first = false;
			hooks.text(progress);
		}
	}, signal).catch(() => undefined);
	signal?.throwIfAborted();
	const packet = result?.body as { ok?: boolean; data?: PlanOutcome } | undefined;
	if (result?.status !== 200 || !packet?.ok || !packet.data) throw new Error("订阅传输中断，未切换至 API。");
	const data = packet.data;
	hooks.unconfirmed = !data.usage && !data.notSent;
	if (data.actualModel) { hooks.actualModel = data.actualModel; report?.("rerouted"); }
	if (data.usage) { hooks.usage(data.usage); report?.("metered"); }
	if (data.error || !data.reply) {
		report?.(data.limited ? "directLimited" : "directIncomplete");
		throw new Error((data.error || "订阅回复未完成。") + "未切换至 API。");
	}
	report?.("completed");
	return { reply: data.reply };
}
