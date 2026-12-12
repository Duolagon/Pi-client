import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopService } from "../src/backend.ts";
import { isRefusalNotice } from "../src/werewolf.ts";
import { addReviewUsage, type ReviewBudget } from "../src/review-usage.ts";
import { UsageStatsCollector, usageRecordFromLine } from "../src/usage-stats.ts";
import { sessionCost } from "../src/model-usage.ts";
import { scoreTurn } from "../src/renderer/quality-verdict.ts";
import { summarizeTurn } from "../src/renderer/transcript-presentation.ts";
import { checkpointByEntry, checkpointSummary, checkpointTitle, completionCheckpoint } from "../src/renderer/turn-state.ts";
import type { GitCheckpoint } from "../src/git-types.ts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";

function settlementFixture() {
	const runtime = { conversationId: "c", liveTranscript: { tools: {} }, pendingUI: new Map(), transcriptRevision: 0 };
	const outcomes: { aborted?: boolean; error?: string; handled?: boolean }[] = [];
	const host = Object.assign(Object.create(DesktopService.prototype), {
		options: {}, eventSequence: 0, store: { tasks: [] },
		emit() {}, onConversationSettled() {}, syncTaskPendingApprovals() {}, turnSnapshot() {},
		async finishRuntime(_runtime: unknown, outcome: typeof outcomes[number]) { outcomes.push(outcome); },
	});
	return { send: (event: unknown) => host.onEvent(runtime, event), outcomes };
}

test("direct Codemode charges block the next goal request without counting Agent rollups twice", async () => {
	const goal = { active: true, goalId: "probe", turnsUsed: 1, maxCostUsd: 0.01, spentUsd: 0 };
	const runtime = { conversationId: "c", liveTranscript: { tools: {} }, pendingUI: new Map(),
		workingTurn: { active: true, goal: { ...goal } }, transcriptRevision: 0 };
	const host = Object.assign(Object.create(DesktopService.prototype), {
		options: {}, eventSequence: 0, store: { tasks: [], conversations: [{ id: "c", goal }], settings: {} },
		runtimes: new Map([["c", runtime]]), emit() {}, turnSnapshot() {},
	});
	const assistant = fauxAssistantMessage("Working");
	assistant.usage = { ...assistant.usage, cost: { ...assistant.usage.cost, total: 0.001 } };
	const receipt = { role: "toolResult", toolName: "codemode", toolCallId: "run-1", content: [], timestamp: 123456789,
		usage: { input: 4, output: 3, totalTokens: 7, cost: { total: 0.012 } } };
	const rollup = { ...receipt, toolName: "Agent" };
	const record = (message: unknown) => ({ type: "message", id: "fixture", message });
	for (const message of [assistant, receipt, receipt, rollup]) host.onEvent(runtime, { type: "message_end", message });
	assert.equal(goal.spentUsd, sessionCost([record(assistant), record(receipt)]));
	assert.equal((await host.sessionPermit(runtime, { at: "request", spent: 0, anticipated: 0 })).customType, "desktop_goal_cost");
	assert.equal(usageRecordFromLine(JSON.stringify(record(rollup))), undefined);
	const parsed = usageRecordFromLine(JSON.stringify(record(receipt)));
	assert.equal(parsed?.cost, 0.012);
	assert.equal(parsed?.samples, 0);
});

test("successful retries clear the prior model error before host settlement and UI grading", async () => {
	for (const success of [true, false]) {
		const { send, outcomes } = settlementFixture();
		const failed = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503" });
		const finished = fauxAssistantMessage("OK");
		send({ type: "message_end", message: failed });
		send({ type: "auto_retry_start", attempt: 1 });
		if (success) send({ type: "message_end", message: finished });
		send({ type: "auto_retry_end", success, attempt: 1 });
		send({ type: "agent_settled", aborted: false });
		await Promise.resolve();
		assert.deepEqual(outcomes, [{ aborted: false, error: success ? undefined : "503" }]);
		const turn = success ? [failed, finished] : [failed];
		assert.equal(scoreTurn(turn).signals.modelError, !success);
		assert.equal(summarizeTurn(turn).error, success ? undefined : "503");
	}
});

test("turn cost includes intermediate steps and cached tokens even after stopping", () => {
	const usage = (input: number, total: number) => ({ input, output: 10, cacheRead: 20, cacheWrite: 1, cost: { total } });
	const result = summarizeTurn([{ usage: usage(35, 0.50) }, { usage: usage(4, 0.20) }, { stopReason: "aborted" }]);
	assert.deepEqual(result, { input: 39, output: 20, cached: 42, cost: 0.70, calls: 2, aborted: true, error: undefined });
});

test("a steered prompt keeps its original checkpoint and exposes restoration status", () => {
	const cp = {
		id: "id", userEntryId: "first", lastUserEntryId: "steer", status: "ready", restoredPaths: [],
		changes: ["a", "b"].map(path => ({ path, beforeKind: "file", afterKind: "file" })),
	} as unknown as GitCheckpoint;
	const entries = checkpointByEntry([cp]);
	assert.equal(completionCheckpoint(entries, "steer"), cp);
	assert.equal(completionCheckpoint(entries, "unrelated"), undefined);
	assert.equal(checkpointTitle(cp, "failed"), "任务失败，已有改动可检查");
	cp.status = "partially-restored";
	cp.restoredPaths = ["a"];
	assert.equal(checkpointSummary(cp), "已恢复 1 个文件，剩余 1 个");
	cp.status = "restored";
	assert.equal(checkpointTitle(cp, "failed"), "本轮记录的改动已恢复");
	assert.equal(checkpointSummary(cp), "会话与检查点已保留");
});

test("only a host-confirmed refusal with no other claims can skip the planner", () => {
	const denied = { role: "toolResult" as const, timestamp: 1, toolCallId: "edit", isError: true,
		content: [{ type: "text", text: "用户未批准此操作。" }] };
	const reply = "The edit was rejected, so per your instructions I stopped there. No files were modified, and I did not run `node --test`.\n\n- **修改**: 无（`discount.mjs` 的 `edit` 操作被拒绝）\n- **测试**: 未执行，通过数/失败数不适用";
	assert.ok(isRefusalNotice(reply, [denied]));
	assert.ok(isRefusalNotice("写入已按你的选择取消。", [denied]));
	assert.ok(!isRefusalNotice(reply, []));
	assert.ok(!isRefusalNotice(reply + "。测试全部通过。", [denied]));
	assert.ok(!isRefusalNotice("操作已取消。", [{ ...denied, isError: false }]));
});

test("stats include independent reports once, skip pending/expired/foreign data and support legacy cost-only records", async t => {
	const dataDir = await mkdtemp(join(tmpdir(), "pi-review-stats-"));
	t.after(() => rm(dataDir, { recursive: true, force: true }));
	const budget: ReviewBudget = { spent: 0, max: 1 };
	const usage = { input: 7, output: 2, cacheRead: 10, cacheWrite: 0 };
	addReviewUsage(budget, usage, 0.000021);
	addReviewUsage(budget, usage, 0.000014);
	const now = Date.now();
	const review = { id: "review", createdAt: now, status: "verified", reviewerModel: "local/model", costUsd: 0.01 };
	const verdict = { id: "verdict", finishedAt: now, model: { provider: "local", id: "model" }, costUsd: 0, usage: budget.usage };
	for (const dir of ["grail", "werewolf"]) await mkdir(join(dataDir, dir));
	await writeFile(join(dataDir, "grail", "a.json"), JSON.stringify({ version: 1, verdicts: [verdict, verdict] }));
	await writeFile(join(dataDir, "werewolf", "a.json"), JSON.stringify({ version: 1, spentUsd: 99, reviews: [
		review, { ...review, id: "pending", status: "pending" }, { ...review, id: "old", createdAt: 1 },
	] }));
	await writeFile(join(dataDir, "werewolf", "b.json"), JSON.stringify({ version: 1, reviews: [{ ...review, id: "foreign" }] }));
	const host: DesktopService = Object.assign(Object.create(DesktopService.prototype), {
		options: { dataDir }, usage: new UsageStatsCollector(), store: { conversations: [{ id: "a" }] },
		external: { usageRecords: () => [] },
	});
	const report = await host.usageStats({ days: 1 });
	assert.equal(report.totals.tokens, 38);
	assert.equal(report.totals.messages, 2);
	assert.equal(report.models.length, 1);
	assert.deepEqual(report.reviewCosts, { werewolf: 0.01, grail: budget.spent, legacy: 1, skipped: 0 });
	assert.ok(Math.abs(report.totals.cost - 0.010035) < 1e-10);
});

test("length-limited replies cannot complete a background task or goal, even after retry", async () => {
	for (const retried of [false, true]) {
		const { send, outcomes } = settlementFixture();
		if (retried) send({ type: "message_end", message: fauxAssistantMessage("", { stopReason: "error" }) });
		send({ type: "message_end", message: fauxAssistantMessage("partial", { stopReason: "length" }) });
		if (retried) send({ type: "auto_retry_end", success: true, attempt: 1 });
		send({ type: "agent_settled", aborted: false });
		await Promise.resolve();
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0].aborted, false);
		assert.equal(outcomes[0].handled, undefined);
		assert.match(outcomes[0].error ?? "", /输出上限/);
	}
});
