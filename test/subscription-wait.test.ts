import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { subscriptionCountdown, subscriptionWait, subscriptionWaitStart } from "../src/renderer/run-status.ts";
import { applyEvent, transcript } from "../src/transcript.ts";

const start = 1_700_000_000_000;
const request = { ...fauxAssistantMessage(""), provider: CHATGPT_PROVIDER, content: [], timestamp: start };

test("subscription wait uses the live request time across reload, not the total task age", () => {
	const live = applyEvent(transcript([]), { type: "message_start", message: request });
	const restored = transcript([], { assistant: request, tools: {} });
	for (const state of [live, restored]) {
		const at = subscriptionWaitStart(state, "running");
		assert.equal(at, start);
		assert.deepEqual(subscriptionWait(at, start + 29_999), { label: "等待订阅回复", seconds: 29 });
		assert.deepEqual(subscriptionWait(at, start + 30_000), { label: "等待订阅回复，可停止", seconds: 30 });
		assert.equal(subscriptionWait(at, start + 603_000)?.seconds, 603);
		assert.equal(subscriptionWait(at, start - 1_000)?.seconds, 0);
	}
	const ended = applyEvent(live, { type: "message_end", message: { ...request, stopReason: "aborted" } });
	assert.equal(subscriptionWaitStart(ended, "running"), undefined);
	const next = applyEvent(ended, { type: "message_start", message: { ...request, timestamp: start + 604_000 } });
	assert.equal(subscriptionWait(subscriptionWaitStart(next, "running"), start + 605_000)?.seconds, 1);
});

test("a finished reply, ordinary API, tool use, approval or retry never claims to wait on the subscription", () => {
	const live = transcript([], { assistant: request, tools: {} });
	for (const phase of ["approval", "compacting", "editing", "testing", "retrying", "failed", "stopped", "completed"] as const)
		assert.equal(subscriptionWaitStart(live, phase), undefined);
	assert.equal(subscriptionWait(undefined, start), undefined);
	assert.equal(subscriptionWaitStart(transcript([request]), "running"), undefined);
	for (const assistant of [
		{ ...request, provider: "openai" },
		{ ...request, timestamp: NaN },
		{ ...request, content: [{ type: "text" as const, text: "reply" }] },
	]) assert.equal(subscriptionWaitStart(transcript([], { assistant, tools: {} }), "running"), undefined);
	const busy = applyEvent(live, { type: "tool_execution_start", toolCallId: "read", toolName: "read", args: {} });
	assert.equal(subscriptionWaitStart(busy, "running"), undefined);
});

test("a reloaded subscription continues the same elapsed clock through text and tools", () => {
	const state = transcript([], { assistant: { ...request, content: [{type:"text",text:"first"}] }, tools: {}, runStartedAt: start - 6_000 });
	assert.equal(state.runStartedAt, start - 6_000);
	assert.equal(subscriptionWaitStart(state, "running"), undefined);
	assert.equal(applyEvent(state, {type:"agent_settled",aborted:false}).runStartedAt, undefined);
});

test("visible text does not hide subsequent tool preparation, and empty blocks never count as a visible answer", () => {
	const state = transcript([], { assistant: { ...request, content: [{type:"text", text:"先检查文件"}] }, tools: {} });
	for (const stage of ["nativeTool", "directTool"] as const) {
		state.subscription = { id:"req", stage, attempt:1, elapsedMs:2000, items:1, lastItemMs:100, retries:0 };
		assert.equal(subscriptionWaitStart(state, "running"), start);
		assert.match(subscriptionWait(start, start + 3000, stage)!.label, /正在准备工具参数/);
	}
	assert.equal(subscriptionWaitStart(transcript([], {assistant:{...request, content:[{type:"text",text:"  "}]}, tools:{}}), "running"), start);
});

test("countdown follows the earliest execution deadline across reload, extension and fresh previews", () => {
	const progress = { start, packetAt:start, bodyAt:start, activeAt:start, toolAt:start, toolChars:0, bodyChars:0, extension:"available" as const };
	assert.equal(subscriptionCountdown(progress, start + 59999), undefined);
	assert.equal(subscriptionCountdown(progress, start + 60000), 60);
	assert.equal(subscriptionCountdown({ ...progress, extension:"active" }, start + 60000), 180);
	const tool = {...progress, packetAt:start+99000, activeAt:start+90000, toolAt:start+90000};
	assert.equal(subscriptionCountdown(tool, start + 100000), 80);
	assert.equal(subscriptionCountdown({ ...tool, extension:"active" }, start + 100000), 200);
	const resumed = {...tool, extension:"spent" as const, bodyAt:start+90000, bodyChars:13};
	assert.equal(subscriptionCountdown(resumed, start + 100000), undefined);
	assert.equal(subscriptionCountdown(resumed, start + 150000), 60);
	assert.equal(subscriptionCountdown(resumed, start + 211000), 0);
	assert.equal(subscriptionCountdown(undefined, start + 61000), undefined);
});
