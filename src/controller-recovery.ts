import { isDeepStrictEqual } from "node:util";
import type { ControllerBlock, ControllerMessage } from "./multi-controller-input.ts";

type Call = Extract<ControllerBlock, { type: "toolCall" }>;
type Exchange = { failed: Call[]; succeeded: Call[] };

// Trust only Pi's structured results for the matching assistant batch. Never
// infer a failure from tool text, or carry a retry count across user messages.
function recentFailures(messages: ControllerMessage[]) {
	const batches: Exchange[] = [];
	let i = messages.length - 1;
	while (i >= 0) {
		const results = new Map<string, ControllerMessage>();
		while (messages[i]?.role === "toolResult") {
			const result = messages[i--];
			if (result.toolCallId) results.set(result.toolCallId, result);
		}
		const assistant = messages[i--];
		if (!results.size || assistant?.role !== "assistant" || !Array.isArray(assistant.content)) break;
		const batch: Exchange = { failed: [], succeeded: [] };
		for (const block of assistant.content) {
			if (block.type !== "toolCall") continue;
			const receipt = results.get(block.id);
			if (receipt?.toolName !== block.name) continue;
			(receipt.isError ? batch.failed : batch.succeeded).push(block);
		}
		if (!batch.failed.length) break;
		batches.push(batch);
	}
	return batches;
}

const sameCall = (a: Call, b: Call) => a.name === b.name && isDeepStrictEqual(a.arguments, b.arguments);

export function controllerRecovery(messages: ControllerMessage[]) {
	const batches = recentFailures(messages);
	const [latest, previous, earlier] = batches;
	// Give Pi the first failure and the model one chance to repair it. A
	// changed argument can be a real correction, but cannot spin indefinitely.
	const repeated = previous && latest.failed.every(call =>
		previous.failed.some(other => sameCall(call, other)) ||
		(earlier && [previous, earlier].every(batch => batch.failed.some(other => other.name === call.name)))
	);
	// An alternating sequence of unavailable tools must also terminate.
	const noProgress = batches.length >= 6 && batches.slice(0, 6).every(batch => !batch.succeeded.length);
	if (noProgress || (repeated && !latest.succeeded.length))
		throw Error("工具调用连续失败，已暂停自动重试。请检查工具是否可用或调整请求。");

	return (calls: Call[]) => {
		if (!latest) return;
		// Never replay a successful member of a failed batch as part of
		// automatic recovery. A fresh user request starts a new boundary.
		if (calls.some(call => batches.some(batch => batch.succeeded.some(done => sameCall(done, call)))))
			throw Error("检测到重复调用，已暂停执行。请核对上一批已完成的操作后再试。");
	};
}
