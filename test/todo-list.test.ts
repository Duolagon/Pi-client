import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { Message } from "../src/shared.ts";
import { applyEvent, transcript } from "../src/transcript.ts";
import { parseTodoWrite } from "../src/todo-write.ts";
import { confirmedTodoHistory, pinnedChecklist, todoDelta, todoLabel, visibleTodos, type TodoLike } from "../src/renderer/todo-list.ts";

const item = (id: string, status: TodoLike["status"], activeForm?: string): TodoLike => ({ id, content: `做 ${id}`, status, ...(activeForm ? { activeForm } : {}) });

test("the item in progress reads in its present-continuous form", () => {
	assert.equal(todoLabel(item("a", "in_progress", "正在做 a")), "正在做 a");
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
const proposal = (id: string, todos: unknown[]) => fauxAssistantMessage(
	fauxToolCall("TodoWrite", { todos }, { id }), { stopReason: "toolUse", timestamp: now - 30_000 },
);
const receipt = (id: string, timestamp = now, isError = false, details?: unknown): Message => ({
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
	assert.deepEqual([...history.updates.keys()], ["ok"]);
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
	assert.deepEqual([...first.updates.keys()], ["first"]);
	messages.push(proposal("second", [item("a", "completed"), item("b", "in_progress")]), receipt("second", now + 2000));
	const second = confirmedTodoHistory(messages);
	assert.equal(second.updates.get("second")?.delta, "完成「做 a」，开始「做 b」，新增 1 项 · 1/2");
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
