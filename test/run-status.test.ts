import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxThinking } from "@earendil-works/pi-ai";
import { desktopErrorMessage, phaseFromEvent, phaseFromSnapshot } from "../src/renderer/run-status.ts";

test("an output limit is not a completed reply during settlement or after reload", () => {
	for (const content of [fauxThinking("still thinking"), "partial"]) {
		const message = fauxAssistantMessage(content, { stopReason: "length" });
		const ended = phaseFromEvent("running", { type: "message_end", message });
		assert.equal(ended, "failed");
		const retried = phaseFromEvent(ended, { type: "auto_retry_end", success: true, attempt: 1 });
		assert.equal(phaseFromEvent(retried, { type: "agent_settled", aborted: false }), "failed");
		assert.equal(phaseFromEvent("retrying", { type: "auto_retry_end", success: true, attempt: 1 }), "running");
		const settled = phaseFromEvent(ended, { type: "agent_settled", aborted: false });
		assert.equal(settled, "failed");
		assert.equal(phaseFromSnapshot([message], {}, false), settled);
		assert.equal(phaseFromSnapshot([message], {}, true), "running");
		assert.equal(phaseFromSnapshot([message, fauxAssistantMessage("done")], {}, false), "completed");
	}
});

test("composer errors retain actionable detail without exposing the IPC envelope", () => {
	const ipc = "Error invoking remote method 'pi:send-prompt': Error: ";
	assert.equal(desktopErrorMessage(new Error(ipc + "该目录正忙。")), "该目录正忙。");
	assert.equal(desktopErrorMessage(ipc + "Agent is already processing. Specify streamingBehavior ..."),
		"上一轮仍在处理，本次指令未发送。请稍后重试。");
	assert.equal(desktopErrorMessage("上次发送尚未确认。"), "上次发送尚未确认。");
});
