import assert from "node:assert/strict";
import { test } from "node:test";
import { matchAssistantEntries, matchUserEntries, submittedPlan } from "../src/renderer/turn-state.ts";
import type { SessionEntriesResult } from "../src/session-types.ts";
import type { Message } from "../src/shared.ts";

const repeated: Message = { role: "user", content: [{ type: "text", text: "same prompt" }], timestamp: 1 };
function entry(id: string, parentId: string | null): Extract<SessionEntriesResult["entries"][number], { type: "message" }> {
	return { type: "message", id, parentId, timestamp: "2026-11-23T00:00:00Z", message: repeated };
}

test("repeated prompts are linked to their own entries on the active branch", () => {
	const entries = [entry("first", null), entry("left", "first"), entry("right", "first")];
	assert.deepEqual(matchUserEntries([repeated, repeated], { entries, leafId: "right" }), { 0: "first", 1: "right" });
	assert.deepEqual(matchUserEntries([repeated], { entries, leafId: "left" }), { 0: "left" });
	assert.deepEqual(matchUserEntries([{ ...repeated, timestamp: 2 }], { entries, leafId: "right" }), {});
});

test("assistant review anchors only link to the active native branch even for identical replies", () => {
	const reply: Message = {
		role: "assistant", content: [{ type: "text", text: "相同回复" }], timestamp: 2,
		api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "stop",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
	const first = entry("question", null);
	const entries: SessionEntriesResult["entries"] = [first,
		{ ...first, id: "left", parentId: "question", message: reply },
		{ ...first, id: "right", parentId: "question", message: reply },
	];
	assert.deepEqual(matchAssistantEntries([repeated, reply], { entries, leafId: "right" }), { 1: "right" });
	assert.deepEqual(matchAssistantEntries([repeated, reply], { entries, leafId: "left" }), { 1: "left" });
	assert.deepEqual(matchAssistantEntries([repeated, reply], { entries, leafId: "question" }), {});
});

test("a failed or unsaved latest submission cannot approve an older plan", () => {
	const success: Message = {
		role: "toolResult", toolName: "ExitPlanMode", toolCallId: "planned", content: [],
		details: { saved: true, content: "# Plan" }, isError: false, timestamp: 2,
	};
	assert.deepEqual(submittedPlan([repeated, success]), { id: "planned", content: "# Plan" });
	assert.equal(submittedPlan([repeated, success, { ...success, isError: true }]), undefined);
	assert.equal(submittedPlan([repeated, success, { ...success, details: { saved: false } }]), undefined);
	assert.equal(submittedPlan([repeated, success, repeated]), undefined);
});

test("Pi's hidden failed attempts stay billable once, on the successful reply of the same branch", async () => {
	const { SessionManager } = await import("@earendil-works/pi-coding-agent");
	const { fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { assistantHistory } = await import("../src/renderer/turn-state.ts");
	const { summarizeTurn } = await import("../src/renderer/transcript-presentation.ts");
	const manager = SessionManager.inMemory();
	const first = manager.appendMessage(repeated);
	const retry = () => {
		const failed = fauxAssistantMessage("do not display", { stopReason: "error" });
		failed.usage = { ...failed.usage, input: 2, cost: { ...failed.usage.cost, total: 0.01 } };
		const id = manager.appendMessage(failed);
		manager.appendContextEdit(id, null);
		return failed;
	};
	const other = retry();
	manager.branch(first);
	const prior = fauxAssistantMessage("prior");
	const previousId = manager.appendMessage(prior);
	const hidden = retry();
	retry();
	const success = fauxAssistantMessage("OK");
	success.usage = { ...success.usage, input: 3, cost: { ...success.usage.cost, total: 0.02 } };
	const id = manager.appendMessage(success);
	const session = () => ({ entries: manager.getEntries(), leafId: manager.getLeafId() });
	const visible = manager.buildSessionContext().messages;
	const { ids, retryUsage } = assistantHistory(visible, session());
	assert.deepEqual(ids, { 1: previousId, 2: id });
	assert.deepEqual(retryUsage.get(2), [{ usage: hidden.usage }, { usage: hidden.usage }]);
	assert.equal(retryUsage.size, 1);
	assert.equal(summarizeTurn([success], () => retryUsage.get(2)).cost, 0.04);
	// Until the renderer refreshes it may still show the failed attempts.
	assert.equal(assistantHistory([repeated, prior, other, hidden, success], session()).retryUsage.size, 0);
	retry();
	manager.appendMessage(repeated);
	manager.appendMessage(fauxAssistantMessage("new turn"));
	const after = assistantHistory(manager.buildSessionContext().messages, session());
	assert.equal(after.retryUsage.size, 1);
	assert.equal(after.retryUsage.has(4), false);
});
