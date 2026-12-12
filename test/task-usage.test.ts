import assert from "node:assert/strict";
import { test } from "node:test";
import { DesktopService } from "../src/backend.ts";
import type { DesktopTask } from "../src/task-types.ts";

// Exercise the two host accounting boundaries without starting a process or opening the user's sessions.
const accounting = DesktopService.prototype as unknown as {
	prepareTaskUsage(runtime: unknown, task: Partial<DesktopTask>): Promise<void>;
	recordRunStats(runtime: unknown, task: Partial<DesktopTask>): Promise<void>;
};
const prior = { tokens: { input: 200, output: 100, cacheRead: 0, cacheWrite: 0, total: 300 }, cost: 3, toolCalls: 4 };
const after = { tokens: { ...prior.tokens, input: 210, output: 120, total: 330 }, cost: 3.5, toolCalls: 5 };
function setup(first: unknown, last: unknown) {
	const snapshots = [first, last];
	const task: Partial<DesktopTask> = { id: "child", parentConversationId: "parent", turn: 2,
		statsAtTurnStart: { ...prior, startedAt: 1 },
		stats: { tokens: prior.tokens, cost: 3, toolUses: 4, startedAt: 1, durationMs: 1 } };
	const runtime = {
		engineStatus: "ready",
		agent: { async request() {
			const next = snapshots.shift();
			if (next instanceof Error) throw next;
			return next;
		} },
		progress: {
			taskId: task.id, turn: 2, startedAt: Date.now(), toolUses: 1,
			tokens: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, total: 30 }, cost: 0.5,
		},
	};
	return { runtime, task };
}

test("failed child snapshots never turn inherited history into this run's spend", async () => {
	const failed = new Error("fixture RPC failure");
	for (const [first, last] of [[failed, after], [{ ...prior, cost: NaN }, after], [prior, failed], [prior, { ...after, tokens: undefined }]]) {
		const { runtime, task } = setup(first, last);
		await accounting.prepareTaskUsage(runtime, task);
		assert.ok(!("stats" in task));
		await accounting.recordRunStats(runtime, task);
		assert.deepEqual(task.stats?.tokens, runtime.progress.tokens);
		assert.equal(task.stats?.cost, 0.5);
		assert.equal(task.stats?.toolUses, 1);
	}
});

test("a missing child baseline cannot reuse stale progress or start a budgeted run", async () => {
	const { runtime, task } = setup(new Error("missing"), after);
	runtime.progress.turn = 1;
	await accounting.prepareTaskUsage(runtime, task);
	await accounting.recordRunStats(runtime, task);
	assert.equal(task.statsAtTurnStart, undefined);
	assert.equal(task.stats, undefined);
	const capped = setup(new Error("missing"), after);
	await assert.rejects(accounting.prepareTaskUsage({ ...capped.runtime, costLimitFile: "unused" }, capped.task), /无法读取子任务费用基线/);
	assert.equal(capped.task.stats, undefined);
});

test("a complete pair of session snapshots takes precedence over partial live events", async () => {
	const { runtime, task } = setup(prior, after);
	runtime.progress.cost = 0.1;
	runtime.progress.tokens.total = 12;
	await accounting.prepareTaskUsage(runtime, task);
	await accounting.recordRunStats(runtime, task);
	assert.equal(task.stats?.cost, 0.5);
	assert.equal(task.stats?.tokens.total, 30);
	assert.equal(task.stats?.toolUses, 1);
});
