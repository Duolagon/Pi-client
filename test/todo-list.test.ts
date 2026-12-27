import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Message } from "../src/shared.ts";
import { applyEvent, transcript } from "../src/transcript.ts";
import { parseTodoWrite } from "../src/todo-write.ts";
import { computeChecklistEta, computeTodoTiming } from "../src/task-eta.ts";
import {
	completeSharedChecklist, confirmedTodoHistory, hideChecklist, pinnedChecklist, readHiddenChecklist, todoDelta,
	todoLabel, visibleTodos, type TodoLike,
} from "../src/renderer/todo-list.ts";

const item = (id: string, status: TodoLike["status"], activeForm?: string) => ({ id, content: `做 ${id}`, status, ...(activeForm ? { activeForm } : {}) });

test("the item in progress reads in its present-continuous form", () => {
	assert.equal(todoLabel(item("a", "in_progress", "正在做 a")), "正在做 a");
	assert.equal(todoLabel(item("a", "in_progress", "正在做 a"), false), "做 a");
	assert.equal(todoLabel(item("a", "pending", "正在做 a")), "做 a");
	assert.equal(todoLabel(item("a", "in_progress", "  ")), "做 a", "a blank activeForm falls back to the content");
});

test("a long list keeps the current item in view and counts what it hides", () => {
	const short = [item("a", "completed"), item("b", "in_progress")];
	assert.deepEqual(visibleTodos(short, 8), { rows: short, hiddenBefore: 0, hiddenBeforeDone: true, hiddenAfter: 0 });
	const long = Array.from({ length: 12 }, (_, index) => item(String(index), index < 6 ? "completed" : index === 6 ? "in_progress" : "pending"));
	const view = visibleTodos(long, 5);
	assert.deepEqual(view.rows.map((row) => row.id), ["5", "6", "7", "8", "9"], "one finished item stays above the current one");
	assert.equal(view.hiddenBefore, 5);
	assert.equal(view.hiddenAfter, 2);
	assert.equal(view.hiddenBeforeDone, true);
	// Out-of-order work: rows hidden above may still be pending, and the label must not call them done.
	const outOfOrder = Array.from({ length: 10 }, (_, index) => item(String(index), index === 9 ? "in_progress" : "pending"));
	assert.equal(visibleTodos(outOfOrder, 8).hiddenBeforeDone, false);
	const nearEnd = visibleTodos(long.map((row, index) => ({ ...row, status: index < 11 ? "completed" : "in_progress" } as TodoLike)), 5);
	assert.deepEqual([nearEnd.hiddenBefore, nearEnd.hiddenAfter, nearEnd.rows.length], [7, 0, 5], "the window never runs past the end");
	const allDone = visibleTodos(long.map((row) => ({ ...row, status: "completed" } as TodoLike)), 5);
	assert.equal(allDone.rows.at(-1)?.id, "11");
});

test("each TodoWrite call reports what it changed against the list before it", () => {
	const first = [item("a", "in_progress"), item("b", "pending")];
	assert.equal(todoDelta(undefined, first), "创建了 2 项任务 · 0/2");
	const second = [item("a", "completed"), item("b", "in_progress")];
	assert.equal(todoDelta(first, second), "完成「做 a」，开始「做 b」 · 1/2");
	assert.equal(todoDelta(second, [...second, item("c", "pending")]), "新增 1 项 · 1/3");
	assert.equal(todoDelta(second, [item("b", "in_progress")]), "移除 1 项 · 0/1");
	assert.equal(todoDelta(second, second), "更新了任务清单 · 1/2");
	assert.equal(todoDelta(second, []), "清空了任务清单");
	assert.match(todoDelta(first, [item("a", "completed"), item("b", "completed")]), /^完成 2 项/);
});

const now = 1_800_000_000_000;
const proposal = (id: string, todos: Array<ReturnType<typeof item> | null>) => fauxAssistantMessage(
	fauxToolCall("TodoWrite", { todos }, { id }), { stopReason: "toolUse", timestamp: now - 30_000 },
);
const receipt = (id: string, timestamp = now, isError = false, details?: Extract<Message, { role: "toolResult" }>["details"]): Message => ({
	role: "toolResult", toolName: "TodoWrite", toolCallId: id, timestamp, isError, details, content: [],
});
const user: Message = { role: "user", content: "下一轮", timestamp: now + 5000 };

test("invalid, partial and duplicate rows cannot replace a list or masquerade as a clear", () => {
	const good = item("a", "in_progress");
	assert.deepEqual(parseTodoWrite({ todos: [] }), []);
	assert.deepEqual(parseTodoWrite({ todos: [{ ...good, startedAt: 1, completedAt: 1 }] }), [good]);
	for (const row of [
		null, 3, [], "x", {}, good, { ...good, id: "" }, { ...good, id: "b", content: " " },
		{ ...good, id: "b", status: "running" }, { ...good, id: "b", activeForm: {} },
		{ ...good, id: "b", estimatedSeconds: Infinity }, { ...good, id: "b", estimatedSeconds: 0 },
	]) {
		assert.equal(parseTodoWrite({ todos: [good, row] }), undefined);
	}
	const history = confirmedTodoHistory([
		proposal("ok", [good]), receipt("ok"), proposal("invalid", [null]), receipt("invalid"),
		proposal("invalid-body", []), receipt("invalid-body", now + 1000, false, { todos: [null] }),
	]);
	assert.deepEqual([...history.updates.keys()].map(call => call.id), ["ok"]);
	assert.equal(history.latest?.todos[0].id, "a");
});

test("approvals, tool start, pre-receipt events, engine loss and replay never publish a proposed checklist", () => {
	const message = fauxAssistantMessage([
		fauxToolCall("write", { path: "pending.txt" }, { id: "write" }),
		fauxToolCall("TodoWrite", { todos: [item("a", "in_progress")] }, { id: "new" }),
	], { stopReason: "toolUse" });
	const waiting = applyEvent(transcript([message]), {
		type: "tool_execution_start", toolCallId: "write", toolName: "write", args: { path: "pending.txt" },
	});
	const started = applyEvent(waiting, { type: "tool_execution_start", toolCallId: "new", toolName: "TodoWrite", args: {} });
	const ended = applyEvent(started, { type: "tool_execution_end", toolCallId: "new", toolName: "TodoWrite", isError: false, result: { content: [] } });
	const exited = applyEvent(waiting, { type: "desktop_error", message: "exit" });
	for (const state of [waiting, started, ended, exited, transcript(exited.messages)]) {
		const { latest, updates } = confirmedTodoHistory(state.messages);
		assert.equal(updates.size, 0);
		assert.deepEqual(pinnedChecklist(state.messages, latest, [], true).items, []);
	}
	const committed = applyEvent(ended, { type: "message_end", message: receipt("new") });
	assert.equal(confirmedTodoHistory(committed.messages).latest?.todos[0].startedAt, now);
});

test("receipt controls content, timing and deltas across failed proposals, clearing and reused task IDs", () => {
	const messages = [
		proposal("first", [item("a", "pending")]), receipt("first", now, false, { todos: [item("a", "in_progress")] }),
		proposal("denied", [item("b", "pending")]), receipt("denied", now + 1, true),
		proposal("never", [item("a", "completed")]),
	];
	const first = confirmedTodoHistory(messages);
	assert.equal(first.latest?.todos[0].status, "in_progress");
	assert.equal(first.latest?.todos[0].startedAt, now);
	assert.deepEqual([...first.updates.keys()].map(call => call.id), ["first"]);
	messages.push(proposal("second", [item("a", "completed"), item("b", "in_progress")]), receipt("second", now + 2000));
	const second = confirmedTodoHistory(messages);
	assert.equal([...second.updates.values()].at(-1)?.delta, "完成「做 a」，开始「做 b」，新增 1 项 · 1/2");
	assert.equal(second.latest?.todos[0].startedAt, now);
	assert.equal(second.latest?.todos[0].completedAt, now + 2000);
	messages.push(proposal("clear", []), receipt("clear", now + 3000));
	assert.deepEqual(confirmedTodoHistory(messages).latest?.todos, []);
	messages.push(proposal("again", [item("a", "in_progress")]), receipt("again", now + 4000));
	assert.equal(confirmedTodoHistory(messages).latest?.todos[0].startedAt, now + 4000);
});

test("dismissed or stale checklists stay hidden across proposals and shared work retains precedence", () => {
	const messages = [proposal("a", [item("a", "in_progress")]), receipt("a"), proposal("b", [item("b", "pending")])];
	const { latest } = confirmedTodoHistory(messages);
	const state = pinnedChecklist(messages, latest, [], true);
	assert.equal(state.items[0].id, "a");
	assert.deepEqual(pinnedChecklist(messages, latest, [], false, state.sig).items, []);
	assert.deepEqual(pinnedChecklist([...messages, user], latest, [], false).items, []);
	assert.equal(pinnedChecklist([...messages, user], latest, [], true, undefined, now + 5010).items.length, 1);
	assert.deepEqual(pinnedChecklist([...messages, user], latest, [], true, undefined, now + 7_300_000).items, []);
	const shared = {
		id: "3", subject: "检查", activeForm: "正在检查", description: "", owner: "tester", blockedBy: ["2"], blocks: [],
		status: "in_progress" as const, createdAt: now - 1000, updatedAt: now,
	};
	const pinned = pinnedChecklist(messages, latest, [shared], true);
	assert.equal(pinned.useShared, true);
	assert.equal(todoLabel(pinned.items[0]), "正在检查 (@tester) [阻塞于 #2]");
	assert.equal(pinnedChecklist(messages, latest, [{ ...shared, updatedAt: now - 500 }], true).useShared, false);
});

test("a fresh approval cannot restart a paused step until this turn confirms it", () => {
	const old = [proposal("first", [item("a", "in_progress")]), receipt("first")];
	const wait = fauxAssistantMessage(fauxToolCall("write", { path: "a" }, { id: "write" }), { stopReason: "toolUse" });
	const pin = (messages: Message[], running = true) =>
		pinnedChecklist(messages, confirmedTodoHistory(messages).latest, [], running, undefined, now + 60_000);
	assert.equal(pin(old).live, true);
	assert.equal(pin(old, false).live, false);
	const later = [...old, user, wait, proposal("second", [item("a", "in_progress")])];
	assert.equal(pin(later).live, false);
	assert.equal(pin([...later, receipt("second", now + 10_000, true)]).live, false);
	const confirmed = [...later, receipt("second", now + 40_000)];
	assert.equal(pin(confirmed).live, true);
	assert.equal(pin(confirmed).items[0].startedAt, now + 40_000);
	const next = [...confirmed, proposal("third", [item("a", "in_progress")]), receipt("third", now + 42_000)];
	assert.equal(pin(next).items[0].startedAt, now + 40_000, "same-turn updates do not restart elapsed time");
});

test("completing a paused step later never counts idle time toward future estimates", () => {
	const messages = [
		proposal("first", [item("a", "in_progress")]), receipt("first"), user,
		proposal("second", [item("a", "completed"), item("b", "pending")]), receipt("second", now + 90_000),
	];
	assert.equal(confirmedTodoHistory(messages).latest?.todos[0].startedAt, undefined);
});

test("local hiding survives replay, is scoped to the conversation and expires only on a new receipt", () => {
	const data = new Map<string, string>();
	const storage = {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
	};
	const items = [item("a", "in_progress")];
	const old = [proposal("a", items), receipt("a")];
	const replay = (messages: Message[], convId = "one") =>
		pinnedChecklist(messages, confirmedTodoHistory(messages).latest, [], false, readHiddenChecklist(storage, convId));
	hideChecklist(storage, "one", replay(old).sig);
	assert.equal(replay(structuredClone(old)).items.length, 0);
	assert.equal(replay(old, "two").items[0].status, "in_progress");
	const waiting = [...old, proposal("b", items)];
	assert.equal(replay(waiting).items.length, 0);
	assert.equal(replay([...waiting, receipt("b", now, true)]).items.length, 0);
	assert.equal(replay([...waiting, receipt("b", now, false, { todos: [null] })]).items.length, 0);
	assert.equal(replay([...waiting, receipt("b", now)]).items.length, 1, "same timestamp, distinct successful receipt");
	assert.equal(replay([...old, proposal("a", items), receipt("a", now)]).items.length, 1, "same timestamp and reused ID");
	assert.equal([...data.values()].join("").includes("做 a"), false);
});

test("optimistic running before the next user message cannot revive a finished assistant turn", () => {
	const messages = [proposal("a", [item("a", "in_progress")]), receipt("a"),
		fauxAssistantMessage("done", { stopReason: "stop", timestamp: now + 1 })];
	const { latest } = confirmedTodoHistory(messages);
	assert.equal(pinnedChecklist(messages, latest, [], true).live, false);
	assert.equal(pinnedChecklist(messages, latest, [], true, undefined, now + 2, 2).live, true, "streaming placeholder is not a final reply");
});

test("shared completion failures leave unconfirmed tasks visible with no local dismissal", async () => {
	const board = ["a", "b", "c"].map(id => ({
		id, subject: "检查", description: "", blockedBy: [], blocks: [],
		status: id === "c" ? "completed" as const : "pending" as const, createdAt: now, updatedAt: now,
	}));
	const calls: string[] = [];
	await assert.rejects(completeSharedChecklist({
		update: async (conversationId, input) => {
			assert.equal(conversationId, "one");
			assert.equal(input.status, "completed");
			calls.push(input.id);
			if (input.id === "b") throw new Error("denied");
			board[0].status = "completed";
			return board[0];
		},
	}, "one", board), /denied/);
	assert.deepEqual(calls, ["a", "b"]);
	const pinned = pinnedChecklist([], undefined, board, false);
	assert.equal(pinned.useShared, true);
	assert.equal(pinned.items[1].status, "pending");
});

test("a new shared task cannot reactivate an older sibling or inflate elapsed time", () => {
	const old = {
		id: "old", subject: "检查", description: "", blockedBy: [], blocks: [], status: "in_progress" as const,
		createdAt: now, updatedAt: now, startedAt: now, estimatedSeconds: 15,
	};
	const fresh = { ...old, id: "new", startedAt: now + 59_000, updatedAt: now + 59_000 };
	const clock = now + 60_000;
	const pin = pinnedChecklist([user], undefined, [old, fresh], true, undefined, clock);
	assert.equal(computeTodoTiming(pin.items[0], clock, pin.live).label, "已暂停 · 预计 ~15s");
	assert.equal(pin.activeTodo?.id, "new");
	assert.equal(computeTodoTiming(pin.items[1], clock, pin.live).elapsedMs, 1000);
	const eta = computeChecklistEta(pin.items, clock, pin.live);
	assert.equal(eta.activeElapsedMs, 1000);
	assert.equal(eta.anyOverdue, false);
	const resumed = pinnedChecklist([user], undefined, [{ ...old, lastInProgressAt: now + 55_000, updatedAt: now + 56_000 }], true, undefined, clock);
	assert.equal(computeTodoTiming(resumed.items[0], clock, resumed.live).elapsedMs, 5000);
});

test("reused tool call IDs keep each proposal paired with its own confirmation and error", () => {
	const first = proposal("same", [item("a", "in_progress")]);
	const second = proposal("same", [item("b", "in_progress")]);
	const a = first.content[0];
	const b = second.content[0];
	assert.ok(a.type === "toolCall" && b.type === "toolCall");
	const waiting = [first, receipt("same"), user, second];
	for (const messages of [waiting, [...waiting, receipt("same", now + 6_000, true)]]) {
		const history = confirmedTodoHistory(messages);
		assert.equal(history.updates.get(a)?.todos[0].id, "a");
		assert.equal(history.updates.has(b), false);
		assert.equal(history.receipts.get(b)?.isError, messages === waiting ? undefined : true);
	}
	const confirmed = confirmedTodoHistory([...waiting, receipt("same", now + 6_000)]);
	assert.equal(confirmed.updates.size, 2);
	assert.equal(confirmed.updates.get(a)?.todos[0].id, "a");
	assert.equal(confirmed.updates.get(b)?.todos[0].id, "b");
	assert.equal(confirmed.latest?.todos[0].id, "b");
});

test("changing owner or description cannot resume a paused shared task", () => {
	const old = {
		id: "1", subject: "检查", description: "新描述", owner: "new-owner", blockedBy: [], blocks: [],
		status: "in_progress" as const, createdAt: now, updatedAt: now + 59_000, startedAt: now,
	};
	for (const task of [old, { ...old, lastInProgressAt: now }]) {
		const pin = pinnedChecklist([user], undefined, [task], true, undefined, now + 60_000);
		assert.equal(pin.live, false);
		assert.equal(computeTodoTiming(pin.items[0], now + 60_000, pin.live).label, "已暂停");
	}
});
