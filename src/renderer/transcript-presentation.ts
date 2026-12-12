import { isDesktopWorkspaceContext, visiblePromptText } from "../file-references.ts";
import type { Message } from "../shared.ts";
import type { ToolProgress } from "./messages.ts";

/** Keep attachment positions when excluding the model-only workspace appendix. */
export function promptText(message: {
	role: "user" | "custom";
	content: string | readonly ({ type: "text"; text: string } | { type: "image" })[];
}): string {
	if (typeof message.content === "string") return message.role === "user" ? visiblePromptText(message.content) : message.content;
	return message.content.flatMap((block, index) =>
		block.type === "text" && !(message.role === "user" && index > 0 && isDesktopWorkspaceContext(block.text)) ? [block.text] : [],
	).join("\n");
}

export type ToolOutcome = ToolProgress["status"] | "unknown";

/** A finished assistant message may contain incomplete calls after cancellation or a restart. */
export function toolOutcome(
	result: { isError: boolean } | undefined,
	progress: Pick<ToolProgress, "status"> | undefined,
	isStreaming: boolean,
): ToolOutcome {
	if (result) return result.isError ? "error" : "done";
	return progress?.status ?? (isStreaming ? "running" : "unknown");
}

interface TurnMessage {
	stopReason?: string;
	errorMessage?: string;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total?: number } };
}

/** Never include previous content or tool arguments in a suggested follow-up. */
export function outputLimitNotice(last: Extract<Message, { role: "assistant" }>) {
	if (last.stopReason !== "length") return;
	return last.content.some(block => block.type === "text" && block.text.trim())
		? { text: "已达到输出上限，回复不完整。", prompt: "请从上次中断处继续，优先给出剩余结论，不要重复已完成的操作。" }
		: { text: "已达到输出上限，尚未生成正文。", prompt: "请根据已有进度，先给出简明答复，不要重复已完成的操作。" };
}

/** Every assistant step in a displayed turn can incur cost, including failed attempts. */
export function summarizeTurn<T extends TurnMessage>(
	messages: readonly T[],
	hiddenAttempts?: (message: T) => readonly Pick<TurnMessage, "usage">[] | undefined,
) {
	const last = messages.at(-1);
	const result = {
		input: 0, output: 0, cached: 0, cost: 0, calls: 0,
		aborted: last?.stopReason === "aborted",
		error: last?.stopReason === "error" ? last.errorMessage : undefined,
	};
	const add = ({ usage }: Pick<TurnMessage, "usage">) => {
		if (!usage) return;
		const cost = usage.cost?.total ?? 0;
		if (!(usage.input || usage.output || usage.cacheRead || usage.cacheWrite || cost)) return;
		result.input += usage.input;
		result.output += usage.output;
		result.cached += usage.cacheRead + usage.cacheWrite;
		result.cost += cost;
		result.calls++;
	};
	for (const message of messages) {
		hiddenAttempts?.(message)?.forEach(add);
		add(message);
	}
	return result;
}
