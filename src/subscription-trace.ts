export const SUBSCRIPTION_TRACE = "pi-desktop.subscription.v1";
export const planStages = [
	"directExtended",
	"directText",
	"directStream",
	"directReasoning",
	"directTool",
	"directSocket",
	"directReuse",
	"directFallback",
] as const;
export type PlanStage = (typeof planStages)[number];
export const isPlanStage = (value: unknown): value is PlanStage => planStages.some((stage) => value === stage);
const stages = [
	...planStages,
	"spawn",
	"started",
	"item",
	"retry",
	"completed",
	"file",
	"parsed",
	"cleanup",
	"exit",
	"close",
	"direct",
	"directLimited",
	"directIncomplete",
	"legacyUnsupported",
	"legacyMethod",
	"confirming",
	"partial",
	"rerouted",
	"buffering",
	"buffered",
	"verification",
	"interruptConfirmed",
	"interruptUnconfirmed",
	"unconfirmed",
	"graceful",
	"terminate",
	"kill",
	"native",
	"nativeExtended",
	"nativeTool",
	"nativeText",
	"nativeOutput",
	"nativeReasoning",
	"reuse",
	"legacy",
	"firstText",
	"cancel",
	"timeout",
	"protocol",
	"failed",
	"metered",
	"deliver",
	"rejected",
] as const;
export type SubscriptionStage = (typeof stages)[number];
// Only built-in tool categories may cross the diagnostics boundary.
const tools = ["read", "write", "edit", "bash", "grep", "find", "ls", "multiedit", "todowrite", "agent", "workflow"];
export function publicTool(value: unknown) {
	if (typeof value !== "string") return undefined;
	const name = value.toLowerCase().replace(/^pi\./, "");
	return tools.includes(name) ? name : undefined;
}

export type SubscriptionProgress = {
	start: number;
	packetAt: number;
	activeAt: number;
	bodyAt: number;
	toolAt: number;
	bodyChars: number;
	toolChars: number;
	extension: "available" | "active" | "spent";
	tool?: string;
};
export const extensionDelay = 60_000;
export function subscriptionDeadlines(s: SubscriptionProgress) {
	const extra = s.extension === "active" ? 120_000 : 0;
	return { idle: s.activeAt + 120_000 + extra, silent: s.bodyAt + 180_000 + extra };
}

export type SubscriptionReport = (stage: SubscriptionStage, progress?: SubscriptionProgress) => void;
export function parseProgress(value: unknown): SubscriptionProgress | undefined {
	if (!value || typeof value !== "object") return;
	const { start, packetAt, activeAt, bodyAt, toolAt, bodyChars, toolChars, extension, tool } =
		value as SubscriptionProgress;
	if (
		![start, packetAt, activeAt, bodyAt, toolAt, bodyChars, toolChars].every(
			(n) => Number.isSafeInteger(n) && n >= 0
		) ||
		!["available", "active", "spent"].includes(extension) ||
		Math.min(activeAt, bodyAt, toolAt) < start ||
		Math.max(bodyAt, toolAt) > activeAt ||
		activeAt > packetAt ||
		packetAt > Date.now() + 5000
	)
		return;
	return { start, packetAt, activeAt, bodyAt, toolAt, bodyChars, toolChars, extension, tool: publicTool(tool) };
}

export type SubscriptionTrace = {
	id: string;
	attempt: number;
	stage: SubscriptionStage;
	elapsedMs: number;
	items: number;
	lastItemMs: number;
	retries: number;
	progress?: SubscriptionProgress;
};
export const subscriptionId = (id: unknown): id is string =>
	typeof id === "string" && /^sub:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

// Only counters, local correlation IDs and enum values may cross into the log.
export function parseSubscriptionTrace(text?: string): SubscriptionTrace | undefined {
	if (!text || text.length > 512) return;
	try {
		const { id, attempt, stage, elapsedMs, items, lastItemMs, retries, progress } = JSON.parse(text);
		if (
			!subscriptionId(id) ||
			!stages.includes(stage) ||
			(attempt !== 1 && attempt !== 2) ||
			![elapsedMs, items, lastItemMs, retries].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 0x7fffffff) ||
			lastItemMs > elapsedMs
		)
			return;
		const safe = parseProgress(progress);
		if (progress !== undefined && !safe) return;
		return { id, attempt, stage, elapsedMs, items, lastItemMs, retries, ...(safe ? { progress: safe } : {}) };
	} catch {
		return;
	}
}

export function subscriptionReporter(id: string, attempt: number, send: (sample: SubscriptionTrace) => void) {
	const start = performance.now();
	let items = 0,
		retries = 0,
		lastItemMs = 0,
		lastSent = -5000;
	let lastProgress: SubscriptionStage | undefined,
		progressAt = -5000;
	let progress: SubscriptionProgress | undefined;
	return (stage: SubscriptionStage, update?: SubscriptionProgress) => {
		const newTool = update && (update.tool !== progress?.tool || (!!update.toolChars && !progress?.toolChars));
		if (update) progress = update;
		const elapsedMs = Math.round(performance.now() - start);
		if (
			stage === "directTool" ||
			stage === "directText" ||
			stage === "directReasoning" ||
			stage === "nativeTool" ||
			stage === "nativeText" ||
			stage === "nativeOutput" ||
			stage === "nativeReasoning"
		) {
			if (!newTool && lastProgress === stage && elapsedMs - progressAt < 3000) return;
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
		try {
			send({ id, attempt, stage, elapsedMs, items, lastItemMs, retries, ...(progress ? { progress } : {}) });
		} catch {
			/* No effect on delivery. */
		}
	};
}
