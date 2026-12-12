import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { wrapDesktopWorkspaceContext } from "../src/file-references.ts";
import { outputLimitNotice, promptText, summarizeTurn, toolOutcome } from "../src/renderer/transcript-presentation.ts";

test("the output limit explains reasoning-only and partial replies without reusing private content in the draft", () => {
	const reasoning = fauxThinking("PRIVATE_REASONING");
	const partial = fauxText("PARTIAL_ANSWER");
	const unfinished = fauxToolCall("bash", { command: "PRIVATE_COMMAND" });
	for (const content of [[reasoning], [reasoning, fauxText("  ")], [unfinished], []]) {
		const message = fauxAssistantMessage(content, { stopReason: "length" });
		const notice = outputLimitNotice(message);
		assert.match(notice!.text, /达到输出上限.*尚未生成正文/);
		assert.doesNotMatch(notice!.prompt, /PRIVATE/);
		assert.match(notice!.prompt, /简明/);
	}
	const notice = outputLimitNotice(fauxAssistantMessage([reasoning, partial], { stopReason: "length" }));
	assert.match(notice!.text, /达到输出上限.*不完整/);
	assert.doesNotMatch(notice!.prompt, /PRIVATE|PARTIAL/);
	assert.match(notice!.prompt, /继续/);
	for (const stopReason of ["stop", "aborted", "error", "toolUse", "pending"] as const)
		assert.equal(outputLimitNotice(fauxAssistantMessage(partial, { stopReason })), undefined);
});

test("hidden retry charges follow their visible step without changing terminal state", () => {
	const usage = (input: number) => ({ input, output: 4, cacheRead: 7, cacheWrite: 3, cost: { total: 0.25 } });
	const visible = [{ index: 1, usage: usage(1), stopReason: "toolUse" }, { index: 5, usage: usage(2), stopReason: "stop" }];
	const hidden = new Map([[1, [{ usage: usage(3) }]], [5, [{ usage: usage(4), stopReason: "error", errorMessage: "503" }]], [9, [{ usage: usage(99) }]]]);
	const summary = summarizeTurn(visible, m => hidden.get(m.index));
	assert.deepEqual(summary, { calls: 4, input: 10, output: 16, cached: 40, cost: 1, aborted: false, error: undefined });
});

test("copying an attachment-only message never exposes its hidden workspace appendix", () => {
	const image = { type: "image" } as const;
	const appendix = { type: "text", text: wrapDesktopWorkspaceContext("private working directory") } as const;
	assert.equal(promptText({ role: "user", content: [image, appendix] }), "");
	assert.equal(promptText({ role: "user", content: [
		image, { type: "text", text: "第一段" }, image, { type: "text", text: "第二段" }, appendix,
	] }), "第一段\n第二段");
	assert.equal(promptText({ role: "user", content: "正文\n" + appendix.text }), "正文");
});

test("copy keeps explicit first text, custom messages and Markdown whitespace intact", () => {
	const example = wrapDesktopWorkspaceContext("visible example");
	assert.equal(promptText({ role: "user", content: [{ type: "text", text: example }] }), example);
	assert.equal(promptText({ role: "custom", content: [{ type: "image" }, { type: "text", text: example }] }), example);
	assert.equal(promptText({ role: "user", content: "a  \n  b  " }), "a  \n  b  ");
});

test("unfinished history does not spin forever, while an active tool outlives message streaming", () => {
	assert.equal(toolOutcome(undefined, undefined, false), "unknown");
	assert.equal(toolOutcome(undefined, undefined, true), "running");
	for (const status of ["running", "done", "error"] as const) {
		assert.equal(toolOutcome(undefined, { status }, false), status);
	}
});

test("final results overrule stale progress, including rejected writes", () => {
	assert.equal(toolOutcome({ isError: true }, { status: "done" }, false), "error");
	assert.equal(toolOutcome({ isError: true }, { status: "running" }, true), "error");
	assert.equal(toolOutcome({ isError: false }, { status: "error" }, false), "done");
});
