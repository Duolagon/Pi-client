import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { applyEvent, applyLiveEvent, transcript, type LiveTranscript, type Transcript } from "../src/transcript.ts";
import { approvalToolId, summarizeSteps, toolOutcome } from "../src/renderer/transcript-presentation.ts";
import type { DesktopEvent } from "../src/shared.ts";

const ids = ["first", "second"];
const message = fauxAssistantMessage(ids.map(id => fauxToolCall("write", { path: id }, { id })), { stopReason: "toolUse" });
const proposed = { type: "message_end", message } as const;
const start = (id: string) => ({ type: "tool_execution_start", toolCallId: id, toolName: "write", args: { path: id } }) as const;
const denied = {
	type: "tool_execution_end", toolCallId: "first", toolName: "write", isError: true,
	result: { content: [{ type: "text", text: "PRIVATE_DENIAL" }] },
} as const;
function steps(state: Transcript, waiting?: string) {
	return ids.map(id => ({
		name: "write" as const,
		outcome: toolOutcome(undefined, state.tools[id], false, state.batch?.[id], waiting !== undefined && state.batch?.[waiting] === "preparing"),
		waiting: id === waiting,
	}));
}

test("approval, queued call and rejected predecessor survive snapshot refresh before the batch receipts", () => {
	let live: LiveTranscript = { tools: {} };
	let rendered = transcript([]);
	function send(event: DesktopEvent["event"]) {
		live = applyLiveEvent(live, event);
		rendered = applyEvent(rendered, event);
	}
	send(proposed);
	send(start("first"));
	for (const view of [rendered, transcript([message], live)]) {
		const calls = steps(view, "first");
		assert.deepEqual(calls.map(c => c.outcome), ["running", "queued"]);
		assert.equal(summarizeSteps(calls).incomplete, false);
		assert.equal(summarizeSteps(calls.slice(1)).summary, "待执行");
	}
	send(denied);
	send(start("second"));
	assert.deepEqual(Object.keys(live.tools), ["second"]);
	assert.doesNotMatch(JSON.stringify(live), /PRIVATE_DENIAL/);
	for (const view of [rendered, transcript([message], live)]) {
		const calls = steps(view, "second");
		assert.deepEqual(calls.map(c => c.outcome), ["error", "running"]);
		const summary = summarizeSteps(calls);
		assert.ok(summary.waiting && summary.failed && !summary.incomplete);
	}
	for (const id of ids) send({ type: "message_end", message: {
		role: "toolResult", toolCallId: id, toolName: "write", timestamp: 1, content: [], isError: true,
	} });
	assert.equal(live.batch, undefined);
	assert.equal(rendered.batch, undefined);
	assert.equal(toolOutcome({ isError: false }, undefined, false, "error"), "done");
});

test("an approved write remains queued while a second write of the same batch needs a decision", () => {
	let live: LiveTranscript = { tools: {} };
	let rendered = transcript([]);
	for (const event of [proposed, start("first"), start("second")]) {
		live = applyLiveEvent(live, event);
		rendered = applyEvent(rendered, event);
	}
	assert.deepEqual(Object.keys(live.tools), ids);
	for (const view of [rendered, transcript([message], live)]) {
		const waiting = approvalToolId(view, "write");
		assert.equal(waiting, "second");
		const calls = steps(view, waiting);
		assert.deepEqual(calls.map(c => c.outcome), ["queued", "running"]);
		assert.equal(calls[1].waiting, true);
		assert.ok(summarizeSteps(calls).waiting && !summarizeSteps(calls).incomplete);
		assert.deepEqual(steps(view).map(c => c.outcome), ["running", "running"]);
		const updated = applyEvent(view, { type: "tool_execution_update", toolCallId: "first", toolName: "write",
			args: {}, partialResult: { content: [{ type: "text", text: "progress" }] } });
		assert.equal(steps(updated, waiting)[0].outcome, "running");
		assert.equal(steps(applyEvent(view, denied), waiting)[0].outcome, "error");
	}
});

test("aborted and restored history never inherits queued state without a live batch", () => {
	const live = applyLiveEvent({ tools: {} }, proposed);
	const error = { type: "desktop_error", message: "connection lost" } as const;
	for (const view of [transcript([message]), transcript([message], applyLiveEvent(live, error)),
		applyEvent(applyEvent(transcript([]), proposed), error)]) {
		const calls = steps(view);
		assert.deepEqual(calls.map(c => c.outcome), ["unknown", "unknown"]);
		assert.equal(summarizeSteps(calls).incomplete, true);
	}
});

test("losing Pi while the first write awaits approval ends the timer and all queued steps", () => {
	const waiting = applyEvent(applyEvent(transcript([]), proposed), start("first"));
	const warning = { type: "extension_ui_request", method: "notify", notifyType: "error", id: "note", message: "warning" } as const;
	assert.equal(applyEvent(waiting, warning).tools.first.status, "running");
	for (const terminal of [{ type: "desktop_error", message: "Pi exited" }, { type: "agent_settled", aborted: true }] as const) {
		const ended = applyEvent(waiting, terminal);
		assert.equal(approvalToolId(ended, "write"), undefined);
		assert.equal(ended.batch, undefined);
		assert.deepEqual(steps(ended).map(call => call.outcome), ["unknown", "unknown"]);
		assert.equal(summarizeSteps(steps(ended)).running, false);
		assert.equal(summarizeSteps(steps(ended)).incomplete, true);
		assert.deepEqual(ended.messages, [message]);
	}
	const partial = applyEvent(transcript([]), { type: "message_start", message });
	const interrupted = applyEvent(partial, { type: "desktop_error", message: "Pi exited" });
	assert.equal(interrupted.streamingIndex, null);
	assert.deepEqual(interrupted.messages, [message]);
});

test("an interrupted second write preserves the first decision before the final receipts arrive", () => {
	let rendered = transcript([]);
	let live: LiveTranscript = { tools: {} };
	for (const event of [proposed, start("first"), denied, start("second")]) {
		rendered = applyEvent(rendered, event);
		live = applyLiveEvent(live, event);
	}
	for (const before of [rendered, transcript([message], live)]) {
		const ended = applyEvent(before, { type: "desktop_error", message: "Pi exited" });
		assert.deepEqual(steps(ended).map(call => call.outcome), ["error", "unknown"]);
		assert.equal(ended.tools.second, undefined);
	}
});
