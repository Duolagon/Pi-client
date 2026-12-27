import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { applyEvent, applyLiveEvent, transcript, type LiveTranscript, type Transcript } from "../src/transcript.ts";
import { approvalToolId, toolOutcome } from "../src/renderer/transcript-presentation.ts";
import { agentGroupTitle, agentRowState } from "../src/renderer/agent-row.ts";
import type { DesktopEvent } from "../src/shared.ts";

function launchStatus(view: Transcript, approval?: string) {
	const waiting = approvalToolId(view, approval);
	const outcome = toolOutcome(undefined, view.tools.child, false, view.batch?.child,
		waiting !== undefined && view.batch?.[waiting] === "preparing");
	return agentRowState({ outcome, waitingForApproval: waiting === "child" });
}

test("the Agent in a mixed batch waits for a preceding write, then its own permission and receipt", () => {
	const message = fauxAssistantMessage([
		fauxToolCall("write", { path: "one.txt" }, { id: "file" }),
		fauxToolCall("Agent", { description: "inspect" }, { id: "child" }),
	], { stopReason: "toolUse" });
	let live: LiveTranscript = { tools: {} };
	let view = transcript([]);
	function send(event: DesktopEvent["event"]) {
		live = applyLiveEvent(live, event);
		view = applyEvent(view, event);
	}
	function check(approval: string | undefined, expected: string) {
		assert.equal(launchStatus(view, approval), expected);
		assert.equal(launchStatus(transcript([message], live), approval), expected);
	}
	send({ type: "message_end", message });
	send({ type: "tool_execution_start", toolCallId: "file", toolName: "write", args: {} });
	check("write", "queued");
	send({ type: "tool_execution_start", toolCallId: "child", toolName: "Agent", args: {} });
	check("Agent", "waiting");
	check(undefined, "run");
	send({ type: "tool_execution_end", toolCallId: "child", toolName: "Agent", isError: true, result: { content: [] } });
	check(undefined, "err");
	assert.equal(launchStatus(transcript([message])), "err", "a finished history without a receipt is not queued");
});

test("a prepared Agent stays queued until later decisions and gives a real child priority over the launch receipt", () => {
	const outcome = toolOutcome(undefined, { status: "running" }, false, "queued", true);
	assert.equal(agentRowState({ outcome }), "queued");
	assert.equal(agentRowState({ outcome, task: { status: "running" } }), "run");
	assert.equal(agentRowState({ outcome: "done", task: { status: "waiting_for_input" } }), "waiting");
	assert.equal(agentRowState({ outcome: "done", task: { status: "failed" } }), "err");
	assert.equal(agentRowState({ outcome: "done", task: { status: "completed" } }), "ok");
	assert.equal(agentRowState({ outcome: "done", waitingForApproval: true }), "ok");
});

test("a group with pending decisions cannot claim every child launched or ended", () => {
	assert.equal(agentGroupTitle(["waiting", "queued"]), "2 个 Agent · 1 个待确认 · 1 个待执行");
	assert.equal(agentGroupTitle(["err", "queued", "run"]), "3 个 Agent · 1 个待执行 · 1 个运行中 · 1 个失败");
});
