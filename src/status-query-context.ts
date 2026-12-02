import type { ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";
import { visiblePromptText } from "./file-references.ts";
import { isStatusOnlyRequest } from "./remote-operation.ts";

/** Shorten old successful shell logs in the provider request for a standalone status question. */
export function statusQueryContext(messages: ContextWithSystemEvent["messages"]): ContextWithSystemEvent["messages"] | undefined {
	// A host notification can start a different run after the most recent user question.
	const boundary = messages.findLastIndex(message => message.role === "user" || message.role === "custom");
	const request = messages[boundary];
	if (request?.role !== "user") return;
	if (Array.isArray(request.content) && request.content.some(part => part.type !== "text")) return;
	const text = typeof request.content === "string" ? visiblePromptText(request.content) :
		request.content.map(part => part.type === "text" ? visiblePromptText(part.text) : "").join("\n");
	if (!isStatusOnlyRequest(text)) return;

	let projected: ContextWithSystemEvent["messages"] | undefined;
	for (let i = 0; i < boundary; i++) {
		const message = messages[i];
		if (message.role !== "toolResult" || message.isError || (message.toolName !== "bash" && message.toolName !== "BashOutput")) continue;
		if (message.content.length !== 1 || message.content[0].type !== "text") continue;
		const output = message.content[0].text;
		if (output.length <= 4096) continue;
		// Preserve handles at the start and the most recent status at the end. The stored transcript stays complete.
		const head = output.slice(0, 512).replace(/[\uD800-\uDBFF]$/, "");
		const tail = output.slice(-512).replace(/^[\uDC00-\uDFFF]/, "");
		projected ??= messages.slice();
		projected[i] = { ...message, content: [{ type: "text", text: head + "\n[… earlier shell output shortened for this status query …]\n" + tail }] };
	}
	return projected;
}
