import { buildGoalInitialPrompt, buildGoalContinuePrompt } from "../src/goal-mode.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { wrapDesktopWorkspaceContext } from "../src/file-references.ts";
import {
	isExecutionStep, outputLimitNotice, presentGoals, promptText, stepDuration, summarizeSteps, summarizeTurn, toolOutcome,
	type ExecutionStep,
} from "../src/renderer/transcript-presentation.ts";

test("the active step follows execution order, prioritizes approvals and never claims queued work has run", () => {
	const pending: ExecutionStep = { name: "read", outcome: "running" };
	assert.equal(summarizeSteps([pending]).summary, "准备读取文件");
	const steps: ExecutionStep[] = [
		{ name: "write", outcome: "running", startedAt: 500 },
		{ name: "bash", outcome: "running", startedAt: 200 },
		pending,
	];
	assert.deepEqual(summarizeSteps(steps), {
		running: true, failed: false, incomplete: false, summary: "正在写入文件", metrics: "第 1 步",
	});
	steps[1].waiting = true;
	assert.equal(summarizeSteps(steps).summary, "待确认运行命令");
	assert.equal(summarizeSteps(steps).metrics, "第 2 步");
	steps[1].outcome = "error";
	assert.equal(summarizeSteps(steps).failed, true);
	assert.equal(summarizeSteps(steps).summary, "正在写入文件");
	assert.equal(isExecutionStep("Agent"), false);
	assert.equal(isExecutionStep("WorkflowRun"), false);
	assert.equal(isExecutionStep("constructor"), false);
});

test("tool-group time covers parallel calls and gaps without counting overlapping work twice", () => {
	const steps: ExecutionStep[] = [
		{ name: "read", outcome: "done", result: { timestamp: 5200, durationMs: 1200 } },
		{ name: "grep", outcome: "done", result: { timestamp: 4800, durationMs: 300 } },
		{ name: "bash", outcome: "done", result: { timestamp: 7900, durationMs: 100 } },
	];
	const summary = summarizeSteps(steps);
	assert.equal(summary.metrics, "3 步 · 3.9 秒");
	assert.equal(summary.summary, "运行 1 条命令，读取 1 个文件，搜索 1 次");
	assert.equal(summarizeSteps(steps.slice(0, 2)).metrics, "2 步 · 1.2 秒");
	assert.equal(stepDuration(0), "<1 毫秒");
	assert.equal(stepDuration(15.8), "15 毫秒");
	assert.equal(stepDuration(61500), "1 分 1 秒");
});

test("legacy and incomplete tool results show step counts without fabricated durations", () => {
	const step: ExecutionStep = { name: "bash", description: "  项目测试  ", outcome: "done", result: { timestamp: 500 } };
	assert.equal(summarizeSteps([step]).summary, "项目测试");
	assert.equal(summarizeSteps([step]).metrics, "");
	const completed: ExecutionStep = { name: "edit", outcome: "done", result: { timestamp: 100, durationMs: 90 } };
	for (const durationMs of [undefined, -1, NaN, Infinity]) {
		assert.equal(stepDuration(durationMs), undefined);
		assert.equal(summarizeSteps([completed, { ...step, result: { timestamp: 500, durationMs } }]).metrics, "2 步");
	}
	const interrupted = summarizeSteps([completed, { name: "write", outcome: "unknown" }]);
	assert.equal(interrupted.incomplete, true);
	assert.equal(interrupted.running, false);
	assert.equal(interrupted.metrics, "2 步");
});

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

test("goal display keeps the real objective and hides only the protocol on goal replies", () => {
	const goal = { active: true, status: "running" as const, objective: "修复计数\n并验证", maxTurns: 2, maxCostUsd: 0.01, turnsUsed: 1, startedAt: 1 };
	const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
	const done = fauxAssistantMessage("已完成\n\n<goal-achieved/>", { stopReason: "stop" });
	const native = [user(buildGoalInitialPrompt(goal)), user(buildGoalContinuePrompt(goal)), done, user("展示控制标记"), done];
	const shown = presentGoals(native);
	assert.equal(shown[0].content, "目标 · 修复计数\n并验证");
	assert.equal(shown[1].content, "继续目标 · 修复计数\n并验证");
	assert.doesNotMatch(JSON.stringify(shown[2]), /goal-achieved/);
	assert.equal(shown[4], done);
	assert.match(JSON.stringify(native[2]), /goal-achieved/);
});
