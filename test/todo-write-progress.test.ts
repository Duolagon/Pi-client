import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import permissions from "../src/permission-extension.ts";
import { toolBodyFallback } from "../src/renderer/transcript-presentation.ts";
import { confirmedTodoHistory, pinnedChecklist } from "../src/renderer/todo-list.ts";
import type { Message } from "../src/shared.ts";
import { computeTodoTiming } from "../src/task-eta.ts";
import { parseTodoWrite, type TodoWriteItem } from "../src/todo-write.ts";

const row = (id: string, status: TodoWriteItem["status"]) => ({ id, content: id, status });
const valid = [row("working", "in_progress"), row("later", "pending")];
const invalid = [row("first", "in_progress"), row("done", "completed"), row("second", "in_progress")];

test("TodoWrite permits zero or one current step and rejects a second even across non-active rows", () => {
	for (const todos of [[], [row("next", "pending")], [row("done", "completed")], valid]) {
		assert.deepEqual(parseTodoWrite({ todos }), todos);
	}
	assert.equal(parseTodoWrite({ todos: [invalid[0], invalid[2]] }), undefined);
	assert.equal(parseTodoWrite({ todos: invalid }), undefined);
});

test("the registered TodoWrite rejects concurrent steps without replacing its last reminder or restricting shared tasks", async t => {
	for (const key of ["PI_DESKTOP_HOST_URL", "PI_DESKTOP_HOST_TOKEN"]) {
		const previous = process.env[key];
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
	process.env.PI_DESKTOP_HOST_URL = "http://127.0.0.1:0";
	delete process.env.PI_DESKTOP_HOST_TOKEN;
	let write: ((id: string, input: unknown) => Promise<unknown>) | undefined;
	let result: ((event: unknown) => Promise<unknown>) | undefined;
	permissions({
		registerProvider() {},
		registerTool(tool: { name: string; execute: typeof write }) {
			if (tool.name === "TodoWrite") write = tool.execute;
		},
		on(event: string, handler: typeof result) {
			if (event === "tool_result") result = handler;
		},
	} as unknown as ExtensionAPI);
	assert.ok(write && result);
	await write("ok", { todos: valid });
	await assert.rejects(write("bad", { todos: invalid }), /in_progress/);
	const reminder = async () => {
		let response;
		for (let i = 0; i < 4; i++) response = await result!({ toolName: "read", input: {}, content: [], isError: false });
		return JSON.stringify(response);
	};
	const simple = await reminder();
	assert.match(simple, /TodoWrite.*working.*later/);
	assert.doesNotMatch(simple, /first|second/);
	await result({ toolName: "TodoList", input: {}, isError: false, content: [], details: {
		todos: ["alpha", "beta"].map(id => ({ id, subject: id, status: "in_progress" })),
	} });
	assert.match(await reminder(), /TodoUpdate.*alpha.*beta/);
});

test("replaying an invalid multi-active receipt or legacy call cannot publish a second timer or replace the last valid checklist", () => {
	const now = 1_800_000_000_000;
	const call = (id: string, todos: ReturnType<typeof row>[]) => fauxAssistantMessage(
		fauxToolCall("TodoWrite", { todos }, { id }), { timestamp: now, stopReason: "toolUse" });
	const receipt = (id: string, todos?: ReturnType<typeof row>[]): Message => ({
		role: "toolResult", toolName: "TodoWrite", toolCallId: id, timestamp: now, isError: false,
		content: [], ...(todos && { details: { todos } }),
	});
	const messages: Message[] = [call("ok", valid), receipt("ok", valid),
		call("legacy", invalid), receipt("legacy"), call("bad-result", []), receipt("bad-result", invalid)];
	const history = confirmedTodoHistory(messages);
	assert.deepEqual([...history.updates.keys()].map(item => item.id), ["ok"]);
	const view = pinnedChecklist(messages, history.latest, [], true, undefined, now + 5000);
	assert.equal(view.activeTodo?.id, "working");
	assert.deepEqual(view.items.map(item => computeTodoTiming(item, now + 5000, view.live).elapsedMs), [5000, undefined]);
	messages.push(call("clear", []), receipt("clear", []));
	assert.deepEqual(confirmedTodoHistory(messages).latest?.todos, []);
});

test("expanding an unconfirmed checklist must not expose proposed active progress", () => {
	const proposal = { todos: [{ ...valid[0], activeForm: "正在核对结果" }] };
	assert.equal(toolBodyFallback("TodoWrite", "queued", proposal), "等待前序操作完成，清单尚未更新。");
	assert.equal(toolBodyFallback("TodoWrite", "unknown", proposal), "未收到结果");
	assert.equal(toolBodyFallback("TodoWrite", "running", proposal), undefined);
	assert.equal(toolBodyFallback("TodoWrite", "done", proposal), "清单尚未确认。");
	assert.equal(toolBodyFallback("read", "queued", { path: "file.txt" }), JSON.stringify({ path: "file.txt" }, null, 2));
});
