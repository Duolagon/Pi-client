import assert from "node:assert/strict";
import { test } from "node:test";
import { DesktopService } from "../src/backend.ts";
import type { DesktopTask } from "../src/task-types.ts";

// Exercise the two host accounting boundaries without starting a process or opening the user's sessions.
const accounting = DesktopService.prototype as unknown as {
	prepareTaskUsage(runtime: unknown, task: Partial<DesktopTask>): Promise<void>;
	recordRunStats(runtime: unknown, task: Partial<DesktopTask>): Promise<void>;
	rootCostLimit(owner: string, exclude?: string): Promise<number>;
	availableModelCost(owner: string, exclude?: string): Promise<number>;
	pendingTaskUsage(owner: string, exclude?: string): { cost: number; tokens: typeof prior.tokens; reserved: number };
	silentUsageThroughTurn(task: Partial<DesktopTask>): Partial<DesktopTask>;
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

test("a lagging settlement snapshot cannot erase observed charges from the same run", async () => {
	const { runtime, task } = setup(prior, prior);
	await accounting.prepareTaskUsage(runtime, task);
	await accounting.recordRunStats(runtime, task);
	assert.equal(task.stats?.cost, 0.5);
	assert.deepEqual(task.stats?.tokens, runtime.progress.tokens);
});

test("root allowance counts a delegated turn once across reservation, settlement and delivery", async () => {
	const { runtime, task } = setup(prior, after);
	Object.assign(task, { conversationId: "child-session", status: "running", runInBackground: true, priorSilentCostUsd: 0.25 });
	await accounting.prepareTaskUsage(runtime, task);
	const host = Object.assign(Object.create(DesktopService.prototype), {
		store: { settings: { maxCostUsd: 2 }, tasks: [task] },
		costReservations: new Map([["child", { owner: "parent", amount: 0.125 }]]),
		runtimes: new Map([[task.conversationId, runtime]]),
		independentUsage: async () => ({ cost: 0 }),
		external: { measuredCostUsd: () => 0 },
	});
	const limit = (exclude?: string) => accounting.rootCostLimit.call(host, "parent", exclude);
	assert.equal(await limit(), 1.25);
	assert.equal(accounting.pendingTaskUsage.call(host, "parent").cost, 0.75);
	assert.equal(accounting.pendingTaskUsage.call(host, "parent").reserved, 0);
	assert.equal(await limit("child"), 1.75, "caller checks its own spend separately");
	runtime.progress.turn = 1;
	assert.equal(await limit(), 1.625, "ignore stale progress and keep the reservation");
	assert.equal(accounting.pendingTaskUsage.call(host, "parent").cost, 0.25, "reservations are not billed usage");
	assert.equal(accounting.pendingTaskUsage.call(host, "parent").reserved, 0.125);
	runtime.progress.turn = 2;
	await accounting.recordRunStats(runtime, task);
	task.status = "cancelled";
	assert.equal(await limit(), 1.25);
	host.costReservations.clear();
	host.runtimes.clear();
	assert.equal(await limit(), 1.25);
	task.notifiedTurn = task.turn;
	assert.equal(await limit(), 1.75, "the root now includes this turn in its own stats");
});

test("legacy foreground receipts, silent turns and outbox results have disjoint ownership", () => {
	const { task } = setup(prior, after);
	Object.assign(task, { conversationId: "child-session", status: "completed", runInBackground: false });
	const host = Object.assign(Object.create(DesktopService.prototype), {
		store: { tasks: [task] }, runtimes: new Map(), costReservations: new Map(),
	});
	const usage = () => accounting.pendingTaskUsage.call(host, "parent");
	assert.equal(usage().cost, 0, "a legacy foreground result is already in the parent's native stats");
	task.status = "cancelled";
	task.stopReason = "user_stop";
	assert.equal(usage().cost, 0);
	task.stopReason = "parent_abort";
	task.notifySuppressed = true;
	assert.equal(usage().cost, 3);
	assert.deepEqual(usage().tokens, prior.tokens);
	assert.equal(accounting.pendingTaskUsage.call(host, "unrelated").cost, 0);
	task.status = "interrupted";
	task.stopReason = "restart";
	assert.equal(usage().cost, 3);
	const silent = accounting.silentUsageThroughTurn(task);
	Object.assign(task, silent, { turn: 3, stats: undefined, status: "queued", stopReason: undefined, runInBackground: true });
	assert.equal(accounting.pendingTaskUsage.call(host, "parent", "child").cost, 3);
	assert.deepEqual(usage().tokens, prior.tokens);
	task.turn = 4;
	task.undelivered = [{ turn: 3, status: "completed", updatedAt: 1, stats: setup(prior, after).task.stats }];
	task.notifySuppressed = false;
	task.status = "completed";
	task.stats = setup(prior, after).task.stats;
	assert.equal(usage().cost, 9);
	const posted = new Set(["child:3", "child:4"]);
	host.runtimes.set("parent", { backgroundReceipts: posted });
	assert.equal(usage().cost, 3, "native receipts precede the outbox delivery acknowledgement");
	posted.clear();
	assert.deepEqual(accounting.silentUsageThroughTurn(task), {}, "turns with a future delivery stay out of silent counters");
	task.notifiedTurn = task.turn;
	assert.equal(usage().cost, 6);
	delete task.undelivered;
	assert.equal(usage().cost, 3);
});

test("a concurrent handoff cannot authorize a side request with pre-delivery native stats", async () => {
	const runtime = { taskReceiptRevision: 0 };
	let reads = 0;
	const host = {
		runtimes: new Map([["parent", runtime]]),
		requireAgent: () => ({ request: async () => ({ cost: reads++ ? 1 : 0 }) }),
		rootCostLimit: async () => {
			// The task charge has moved into native stats after the first read.
			runtime.taskReceiptRevision = 1;
			return 1;
		},
	};
	await assert.rejects(accounting.availableModelCost.call(host, "parent"), /费用额度/);
	assert.equal(reads, 2);
});
