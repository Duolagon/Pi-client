export const SUBSCRIPTION_TRACE = "pi-desktop.subscription.v1";
export const planStages = ["directExtended", "directStream", "directReasoning", "directTool", "directSocket", "directReuse", "directFallback"] as const;
export type PlanStage = typeof planStages[number];
export const isPlanStage = (value: unknown): value is PlanStage => planStages.some(stage => value === stage);
const stages = [...planStages, "spawn", "started", "item", "retry", "completed", "file", "parsed", "cleanup", "exit", "close",
	"direct", "directLimited", "directIncomplete", "legacyUnsupported", "legacyMethod", "confirming", "partial",
	"rerouted", "buffering", "buffered", "verification", "interruptConfirmed", "interruptUnconfirmed", "unconfirmed",
	"graceful", "terminate", "kill", "native", "nativeTool", "nativeText", "nativeOutput", "nativeReasoning", "reuse", "legacy", "firstText", "cancel", "timeout", "protocol", "failed", "metered", "deliver", "rejected"] as const;
export type SubscriptionStage = typeof stages[number];
export type SubscriptionTrace = {
	id: string;
	attempt: number;
	stage: SubscriptionStage;
	elapsedMs: number;
	items: number;
	lastItemMs: number;
	retries: number;
};
export const subscriptionId = (id: unknown): id is string =>
	typeof id === "string" && /^sub:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

// Only counters, local correlation IDs and enum values may cross into the log.
export function parseSubscriptionTrace(text?: string): SubscriptionTrace | undefined {
	if (!text || text.length > 512) return;
	try {
		const { id, attempt, stage, elapsedMs, items, lastItemMs, retries } = JSON.parse(text);
		if (!subscriptionId(id) || !stages.includes(stage) || (attempt !== 1 && attempt !== 2) ||
			![elapsedMs, items, lastItemMs, retries].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff) ||
			lastItemMs > elapsedMs) return;
		return { id, attempt, stage, elapsedMs, items, lastItemMs, retries };
	} catch { return; }
}

export function subscriptionReporter(id: string, attempt: number, send: (sample: SubscriptionTrace) => void) {
	const start = performance.now();
	let items = 0, retries = 0, lastItemMs = 0, lastSent = -5000;
	let lastProgress: SubscriptionStage | undefined, progressAt = -5000;
	return (stage: SubscriptionStage) => {
		const elapsedMs = Math.round(performance.now() - start);
		if (stage === "nativeTool" || stage === "nativeText" || stage === "nativeOutput" || stage === "nativeReasoning") {
			if (lastProgress === stage && elapsedMs - progressAt < 5000) return;
			lastProgress = stage;
			progressAt = elapsedMs;
		}
		if (stage === "item") {
			items++;
			lastItemMs = elapsedMs;
		} else if (stage === "retry") retries++;
		if (stage === "item" || stage === "retry") {
			if (elapsedMs - lastSent < 5000 && (stage === "item" ? items : retries) > 1) return;
			lastSent = elapsedMs;
		}
		try { send({ id, attempt, stage, elapsedMs, items, lastItemMs, retries }); } catch { /* No effect on delivery. */ }
	};
}
