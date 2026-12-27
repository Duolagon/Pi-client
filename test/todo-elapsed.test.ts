import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Message, TodoRecord } from "../src/shared.ts";
import { TodoService } from "../src/todo-service.ts";
import { pinnedChecklist, sharedTodoRows, watchTodoBoard } from "../src/renderer/todo-list.ts";
import { computeChecklistEta, computeTodoTiming } from "../src/task-eta.ts";

const t = 1_800_000_000_000;
const user = (offset: number): Message => ({ role: "user", timestamp: t + offset, content: "continue" });
const base = { subject: "check", description: "", blockedBy: [], blocks: [], createdAt: t };
const completed: TodoRecord = {
	...base, id: "1", status: "completed", startedAt: t, lastInProgressAt: t + 3_600_000,
	completedAt: t + 3_604_000, updatedAt: t + 3_604_000,
};
const current: TodoRecord = { ...base, id: "2", status: "in_progress", startedAt: t + 3_610_000, updatedAt: t + 3_610_000 };
const now = t + 3_616_000;

test("a completed shared step never regains idle time on later turns or partial replay", () => {
	for (const task of [completed, { ...completed, lastInProgressAt: undefined }]) {
		for (const messages of [
			[user(-1000), user(3_599_000)],
			[user(-1000), user(3_599_000), user(3_609_000)],
			[user(3_609_000)],
			[],
		]) {
			const pin = pinnedChecklist(messages, undefined, [task, current], true, undefined, now);
			assert.equal(pin.live, true);
			assert.equal(computeTodoTiming(pin.items[0], now, pin.live).actualMs, undefined);
			const summary = computeChecklistEta(pin.items, now, pin.live);
			assert.equal(summary.activeElapsedMs, 6000);
			assert.equal(summary.remainingMs, undefined);
			assert.equal(summary.summaryLabel, "当前已跑 00:06");
		}
	}
});

test("only proven same-turn durations contribute to shared checklist estimates", () => {
	const same = { ...completed, id: "3", startedAt: t + 3_599_500, completedAt: t + 3_611_500 };
	const messages = [user(-1000), user(3_599_000), user(3_612_000)];
	const next = { ...current, startedAt: t + 3_613_000, updatedAt: t + 3_613_000 };
	const pin = pinnedChecklist(messages, undefined, [completed, same, next], true, undefined, now);
	assert.equal(computeTodoTiming(pin.items[1], now, pin.live).actualMs, 12_000);
	assert.equal(computeChecklistEta(pin.items, now, pin.live).remainingMs, 9000);
});

test("manual completion after the final answer cannot time idle work", () => {
	const messages = [user(-1000), fauxAssistantMessage("done", { timestamp: t + 5000, stopReason: "stop" }), user(3_609_000)];
	const late = { ...completed, lastInProgressAt: t };
	const pin = pinnedChecklist(messages, undefined, [late, current], true, undefined, now);
	assert.equal(computeTodoTiming(pin.items[0], now, pin.live).actualMs, undefined);
	assert.equal(computeChecklistEta(pin.items, now, pin.live).remainingMs, undefined);
});

test("the drawer and pin exclude a resumed task after a real board reload", async context => {
	const dir = await mkdtemp(join(tmpdir(), "pi-elapsed-"));
	context.after(() => rm(dir, { recursive: true, force: true }));
	let clock = t;
	context.mock.method(Date, "now", () => clock);
	const service = () => new TodoService({ dataDir: () => dir });
	const board = service();
	const task = { subject: "check", description: "time regression" };
	const { id } = await board.create("root", task);
	await board.update("root", { id, status: "in_progress" });
	clock += 3_600_000;
	await board.update("root", { id, status: "in_progress" });
	clock += 4000;
	await board.update("root", { id, status: "completed" });
	clock += 6000;
	const next = await board.create("root", task);
	await board.update("root", { id: next.id, status: "in_progress" });

	const saved = await service().list("root");
	const messages = [user(-1000), user(3_599_000), user(3_609_000)];
	const drawer = sharedTodoRows(messages, saved, null);
	const pin = pinnedChecklist(messages, undefined, saved, true, undefined, now);
	assert.equal(saved[0].startedAt, t, "projection must not rewrite source timestamps");
	assert.equal(saved[0].lastInProgressAt, t + 3_600_000);
	assert.equal(computeTodoTiming(drawer[0], now).actualMs, undefined);
	assert.equal(computeChecklistEta(drawer, now).remainingMs, undefined);
	assert.deepEqual(computeChecklistEta(drawer, now), computeChecklistEta(pin.items, now, pin.live));
});

test("a missing or backward user clock cannot resume a stale task in either view", () => {
	for (const timestamp of [0, t - 1000, NaN]) {
		const messages = [user(-10), fauxAssistantMessage("done", { timestamp: t + 1000, stopReason: "stop" }),
			{ ...user(0), timestamp }];
		const board = [{ ...current, startedAt: t, updatedAt: t }];
		assert.equal(sharedTodoRows(messages, board, null)[0].paused, true);
		assert.equal(pinnedChecklist(messages, undefined, board, true, undefined, t + 3600000).live, false);
	}
});

test("a late read cannot overwrite the drawer and pin after completion or a conversation change", async () => {
	const reads = Array.from({ length: 4 }, () => Promise.withResolvers<TodoRecord[]>());
	const applied: string[] = [];
	let reload!: () => void;
	let index = 0;
	const close = watchTodoBoard({
		list: () => reads[index++].promise,
		onEvent: callback => { reload = () => callback({ type: "todos_updated", rootConversationId: "root", todos: [] }); return () => {}; },
	}, "root", items => applied.push(items[0].status), () => applied.push("error"));
	reload();
	reads[1].resolve([completed]);
	await reads[1].promise;
	reads[0].resolve([current]);
	await reads[0].promise;
	reload();
	reload();
	reads[2].reject(new Error("stale"));
	close();
	reads[3].resolve([current]);
	await reads[3].promise;
	assert.deepEqual(applied, ["completed"]);
});
