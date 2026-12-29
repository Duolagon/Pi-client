import type { SubscriptionTrace } from "./subscription-trace.ts";
import type { DesktopEvent, Message } from "./shared.ts";

type Assistant = Extract<Message, { role: "assistant" }>;
type ResultContent = Extract<Message, { role: "toolResult" }>["content"];
export interface ToolProgress {
	id: string;
	name: string;
	args: unknown;
	output: string;
	status: "running" | "done" | "error";
	startedAt?: number;
}
export interface Transcript {
	messages: Message[];
	streamingIndex: number | null;
	tools: Record<string, ToolProgress>;
	batch?: ToolBatch;
	subscription?: SubscriptionTrace;
	runStartedAt?: number;
}
/** Only the current assistant, live tools and transient batch statuses are retained by the host. */
export interface LiveTranscript {
	assistant?: Assistant;
	tools: Record<string, ToolProgress>;
	batch?: ToolBatch;
	subscription?: SubscriptionTrace;
	runStartedAt?: number;
}
type ToolBatch = Record<string, "queued" | "preparing" | "running" | "done" | "error">;

// Pi prepares parallel calls in order and may hold all receipts until the last
// approval. Keep only top-level IDs and outcomes, separate from live tools used
// by permission checks. A settled or reopened transcript has no queued calls.
function nextBatch(batch: ToolBatch | undefined, event: DesktopEvent["event"]): ToolBatch | undefined {
	if (event.type === "message_end" && event.message.role === "assistant") {
		if (event.message.stopReason !== "toolUse") return;
		const calls = event.message.content.filter(block => block.type === "toolCall");
		return calls.length > 1 ? Object.fromEntries(calls.map(call => [call.id, "queued"])) : undefined;
	}
	if (!batch || (event.type === "message_start" && event.message.role === "assistant")) return;
	// Each start precedes permission checks. While the next call needs a
	// decision, earlier prepared calls are still queued for the parallel run.
	if (event.type === "tool_execution_start" && Object.hasOwn(batch, event.toolCallId)) {
		const next = { ...batch };
		for (const id of Object.keys(next)) if (next[id] === "preparing") next[id] = "queued";
		next[event.toolCallId] = "preparing";
		return next;
	}
	if (event.type === "tool_execution_update" && (batch[event.toolCallId] === "queued" || batch[event.toolCallId] === "preparing"))
		return { ...batch, [event.toolCallId]: "running" };
	if (event.type === "tool_execution_end" && Object.hasOwn(batch, event.toolCallId))
		return { ...batch, [event.toolCallId]: event.isError ? "error" : "done" };
	if (event.type === "message_end" && event.message.role === "toolResult") {
		const next = { ...batch };
		delete next[event.message.toolCallId];
		return Object.keys(next).length ? next : undefined;
	}
	return batch;
}
export function transcript(messages: Message[], live?: LiveTranscript): Transcript {
	const current = live?.assistant;
	const tail = messages.at(-1);
	// Pi appends the final response before awaiting extension hooks and publishing
	// message_end. A concurrent get_messages can therefore include the live reply.
	// Reuse its slot so the pending message_end can still apply hook replacements.
	const overlaps = current && tail?.role === "assistant" &&
		Number.isFinite(current.timestamp) && current.timestamp === tail.timestamp &&
		current.provider === tail.provider && current.api === tail.api && current.model === tail.model &&
		(!current.responseId || !tail.responseId || current.responseId === tail.responseId);
	return {
		messages: current && !overlaps ? [...messages, current] : messages,
		streamingIndex: current ? (overlaps ? messages.length - 1 : messages.length) : null,
		tools: live?.tools ?? {},
		batch: live?.batch,
		...(live?.runStartedAt ? { runStartedAt: live.runStartedAt } : {}),
		...(live?.subscription ? { subscription: live.subscription } : {}),
	};
}

/** Project active output without caching finalized conversation history or raw events. */
export function applyLiveEvent(state: LiveTranscript, event: DesktopEvent["event"]): LiveTranscript {
	if (event.type === "agent_settled" || event.type === "desktop_error") return { tools: {} };
	if (event.type === "agent_start") return { ...state, runStartedAt: Date.now() };
	const batch = nextBatch(state.batch, event);
	if (batch !== state.batch) state = { ...state, batch };
	if (event.type === "message_start" && event.message.role === "assistant")
		return { ...state, assistant: event.message, subscription: undefined };
	if (event.type === "subscription_progress" && state.assistant?.responseId === event.sample.id)
		return { ...state, subscription: event.sample };
	if (event.type === "message_update" && state.assistant) {
		const updated = applyEvent({ messages: [state.assistant], streamingIndex: 0, tools: {} }, event);
		return { ...state, assistant: updated.messages[0] as Assistant };
	}
	if (event.type === "message_end") {
		if (event.message.role === "assistant") return { ...state, assistant: undefined, subscription: undefined };
		if (event.message.role === "toolResult") {
			const tools = { ...state.tools };
			delete tools[event.message.toolCallId];
			return { ...state, tools };
		}
	}
	if (event.type === "tool_execution_end") {
		// Nested tools have no transcript message_end, so completed progress must be released here.
		const tools = { ...state.tools };
		delete tools[event.toolCallId];
		return { ...state, tools };
	}
	if (event.type === "tool_execution_start" || event.type === "tool_execution_update")
		return { ...state, tools: applyEvent({ messages: [], streamingIndex: null, tools: state.tools }, event).tools };
	return state;
}

/** A lost engine cannot finish pending calls. Keep text and confirmed outcomes
 * (including a batch decision awaiting its receipt), but never imply a write succeeded. */
export function settleTranscript(state: Transcript): Transcript {
	const tools = Object.fromEntries(Object.entries(state.tools).filter(([, tool]) => tool.status !== "running"));
	const completed = Object.entries(state.batch ?? {}).filter(([, status]) => status === "done" || status === "error");
	return { ...state, streamingIndex: null, subscription: undefined, runStartedAt: undefined, tools, batch: completed.length ? Object.fromEntries(completed) : undefined };
}

/** Reconstruct delta-only RPC messages; message_end is authoritative. */
export function applyEvent(state: Transcript, event: DesktopEvent["event"]): Transcript {
	if (event.type === "desktop_error" || event.type === "agent_settled") return settleTranscript(state);
	if (event.type === "agent_start") return { ...state, runStartedAt: Date.now() };
	const batch = nextBatch(state.batch, event);
	if (batch !== state.batch) state = { ...state, batch };
	if (event.type === "message_start" && event.message.role === "assistant") {
		return { ...state, messages: [...state.messages, event.message], streamingIndex: state.messages.length, subscription: undefined };
	}
	if (event.type === "subscription_progress" && state.streamingIndex !== null) {
		const current = state.messages[state.streamingIndex];
		if (current.role === "assistant" && current.responseId === event.sample.id) return { ...state, subscription: event.sample };
		return state;
	}
	if (event.type === "message_end") {
		const index = event.message.role === "assistant" ? state.streamingIndex : null;
		const messages = [...state.messages];
		if (index !== null) messages[index] = event.message;
		else messages.push(event.message);
		return { ...state, messages, subscription: event.message.role === "assistant" ? undefined : state.subscription, streamingIndex: event.message.role === "assistant" ? null : state.streamingIndex };
	}
	if (event.type === "message_update" && state.streamingIndex !== null) {
		const index = state.streamingIndex;
		const current = state.messages[index];
		if (current.role !== "assistant") return state;
		const update = event.assistantMessageEvent;
		const content = [...current.content];
		if ("contentIndex" in update) {
			const at = update.contentIndex;
			const block = content[at];
			switch (update.type) {
				case "text_start":
					content[at] = { type: "text", text: "" };
					break;
				case "text_delta":
					content[at] = { type: "text", text: (block?.type === "text" ? block.text : "") + update.delta };
					break;
				case "text_end":
					content[at] = { type: "text", text: update.content };
					break;
				case "thinking_start":
					content[at] = { type: "thinking", thinking: "" };
					break;
				case "thinking_delta":
					content[at] = {
						type: "thinking",
						thinking: (block?.type === "thinking" ? block.thinking : "") + update.delta,
					};
					break;
				case "thinking_end":
					content[at] = { type: "thinking", thinking: update.content };
					break;
				case "toolcall_start":
					content[at] = { type: "toolCall", id: update.id, name: update.toolName, arguments: {} };
					break;
				case "toolcall_end":
					content[at] = update.toolCall;
					break;
			}
		}
		const messages = [...state.messages];
		messages[index] = { ...current, content, usage: event.usage };
		return { ...state, messages };
	}
	if (event.type === "tool_execution_start") {
		return {
			...state,
			tools: {
				...state.tools,
				[event.toolCallId]: {
					id: event.toolCallId,
					name: event.toolName,
					args: event.args,
					output: "",
					status: "running",
					startedAt: Date.now(),
				},
			},
		};
	}
	if (event.type === "tool_execution_update") {
		const previous = state.tools[event.toolCallId];
		return {
			...state,
			tools: {
				...state.tools,
				[event.toolCallId]: {
					id: event.toolCallId,
					name: event.toolName,
					args: event.args,
					// Upstream tool results allow arbitrary detail types; content uses the message contract.
					output: (event.partialResult.content as ResultContent)
						.filter((block) => block.type === "text")
						.map((block) => block.text)
						.join("\n"),
					status: "running",
					startedAt: previous?.startedAt ?? Date.now(),
				},
			},
		};
	}
	if (event.type === "tool_execution_end") {
		const previous = state.tools[event.toolCallId];
		return {
			...state,
			tools: {
				...state.tools,
				[event.toolCallId]: {
					id: event.toolCallId,
					name: event.toolName,
					args: previous?.args ?? {},
					output: (event.result.content as ResultContent)
						.filter((block) => block.type === "text")
						.map((block) => block.text)
						.join("\n"),
					status: event.isError ? "error" : "done",
				},
			},
		};
	}
	return state;
}
export type { Assistant };
