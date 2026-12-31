import type { JsonObject } from "@earendil-works/pi-ai";
import { exceedsLength, truncateText } from "./delegation-limits.ts";

export const controllerMaxChars = 1_048_576;
export const controllerInstructions = "Act as the main Pi Desktop controller. Use the system instructions and tool declarations in the supplied transcript. Return the next assistant turn. To use Pi tools, return calls with exact tool names and JSON object arguments encoded as strings. Pi will execute and return their results. Use no local Codex tools. Return an empty calls array for a final response.\n";
const transcriptLimit = controllerMaxChars - controllerInstructions.length;

export type ControllerBlock = { type: "text"; text: string } | { type: "toolCall"; id: string; name: string; arguments: unknown };
export interface ControllerMessage {
	role: "user" | "assistant" | "toolResult";
	content: string | ControllerBlock[];
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
}

function characters(text: string) {
	// Codex counts Unicode scalar values. Each surrogate pair occupies one extra UTF-16 unit.
	if (!/[\uD800-\uDBFF]/.test(text)) return text.length;
	let count = 0;
	for (const _ of text) count++;
	return count;
}

function previewResult(message: ControllerMessage) {
	const text = typeof message.content === "string" ? message.content :
		message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");
	const side = 4096;
	if (text.length <= 2 * side) return message;
	const tail = text.slice(-side).replace(/^[\uDC00-\uDFFF]/, "");
	return { ...message, content: [{ type: "text", text: truncateText(text, side) + "\n[… tool output omitted …]\n" + tail }] };
}

/** Build a bounded projection for this call only. Never change the stored Pi conversation. */
export function controllerTranscript(system: string, tools: unknown[], messages: ControllerMessage[]) {
	const fields = JSON.stringify({ system, tools }).slice(0, -1);
	const envelope = fields + ',"messages":[';
	const entries = messages.map(message => JSON.stringify(message));
	const sizes = entries.map(entry => characters(entry) + 1); // includes the separator
	let size = characters(envelope) + 2 + sizes.reduce((sum, n) => sum + n, 0) - (entries.length ? 1 : 0);
	if (size <= transcriptLimit) return envelope + entries.join(",") + "]}";

	const notice = ',"historyNotice":"Earlier messages or tool output were omitted to fit the Codex input limit."';
	// Reserve space for the notice even when a retained turn is exactly at the limit.
	size += notice.length;

	// Keep instructions from earlier turns when large tool logs can make room first.
	for (let i = 0; i < messages.length && size > transcriptLimit; i++) {
		if (messages[i].role !== "toolResult" || sizes[i] <= 8192) continue;
		const preview = JSON.stringify(previewResult(messages[i]));
		const cost = characters(preview) + 1;
		if (cost >= sizes[i]) continue;
		size -= sizes[i] - cost;
		sizes[i] = cost;
		entries[i] = preview;
	}

	const latestUser = messages.findLastIndex(message => message.role === "user");
	let start = 0;
	// Drop complete old user turns, so their calls and results leave together.
	while (size > transcriptLimit && start < latestUser) {
		do { size -= sizes[start++]; } while (start < latestUser && messages[start].role !== "user");
	}
	// For a long-running single turn retain the user's request and latest tool exchange.
	let recent = Math.max(start, latestUser + 1);
	const lastAssistant = messages.findLastIndex(message => message.role === "assistant");
	while (size > transcriptLimit && recent < lastAssistant) {
		do { size -= sizes[recent++]; } while (recent < lastAssistant && messages[recent].role !== "assistant");
	}

	const retained = [...entries.slice(start, Math.max(start, latestUser + 1)), ...entries.slice(recent)];
	if (size > transcriptLimit) {
		throw new Error("Codex 主控单次输入上限为 1,048,576 个字符。保留系统提示、工具声明和当前请求后仍然超限。请拆分当前请求、缩短工具参数或减少启用的工具。");
	}
	// A short opening request can still carry the objective of a later “continue”.
	if (start > 0 && messages[0].role === "user" && size + sizes[0] <= transcriptLimit) {
		retained.unshift(entries[0]);
		size += sizes[0];
	}
	return fields + notice + ',"messages":[' + retained.join(",") + "]}";
}

export function controllerPrompt(transcript: string) {
	if (exceedsLength(transcript, transcriptLimit)) throw new Error("Codex 主控输入超过 1,048,576 个字符。");
	return controllerInstructions + transcript;
}

/**
 * Parse the JSON object arguments of one controller tool call. Codex sometimes leaves a lone
 * backslash from a regex or Windows path unescaped, which only breaks the outer JSON string.
 */
export function parseControllerArguments(text: string): JsonObject | undefined {
	const parse = (value: string) => {
		try {
			const parsed: unknown = JSON.parse(value);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonObject : undefined;
		} catch {
			return undefined;
		}
	};
	// Valid escapes are consumed whole, so a valid "\\d" stays an escaped backslash followed by d.
	return parse(text) ?? parse(text.replace(/\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])|\\/g, (escape) => escape.length > 1 ? escape : "\\\\"));
}

export const controllerArgumentsRetry = (names: string[]) =>
	`Pi Desktop could not parse the arguments of your previous tool calls (${names.join(", ")}) as JSON objects. ` +
	"Return the whole turn again. Encode each arguments value as a valid JSON object string and escape every backslash.";

// Local Pi names are not Responses function identifiers. Keep the original
// spelling for dispatch, permission checks and history, including extensions.
export function controllerToolName(name: unknown): name is string {
	return typeof name === "string" && !!name.trim() && !/\p{Cc}/u.test(name);
}
