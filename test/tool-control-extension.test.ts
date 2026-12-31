import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext, ToolDefinition, ToolInfo } from "@earendil-works/pi-coding-agent";
import { buildContextReport } from "../src/context-inspector.ts";
import toolControl from "../src/tool-control-extension.ts";
import { deferredSpecialistTools, desktopModelToolNames, type ToolControlResponse } from "../src/tool-control-types.ts";
import { ToolHostServer } from "../src/tool-host-server.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";
import { RpcHarness } from "./fixtures/rpc-harness.ts";

function tool(name: string, exposure = "direct", path = `builtin:${name}`): ToolInfo {
	return { name, description: `${name} tool`, parameters: { type: "object", properties: {} }, exposure, sourceInfo: { path, source: "test", scope: "temporary", origin: "top-level" } } as ToolInfo;
}

async function fixture(extra: Record<string, string> = {}) {
	const directory = await mkdtemp(join(tmpdir(), "pi-desktop-tools-"));
	const token = randomBytes(32).toString("hex");
	const command = `desktop-tools-${randomBytes(16).toString("hex")}`;
	const file = join(directory, "tools.json");
	await writeFile(file, JSON.stringify({ overrides: {} }));
	const env: Record<string, string> = { PI_DESKTOP_TOOLS_DIR: directory, PI_DESKTOP_TOOLS_TOKEN: token, PI_DESKTOP_TOOLS_COMMAND: command, PI_DESKTOP_TOOLS_FILE: file, ...extra };
	const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	const handlers = new Map<string, Function>();
	const definitions = new Map<string, ToolDefinition>();
	const all: ToolInfo[] = [tool("read"), tool("bash"), tool("edit"), tool("write"), tool("grep"), tool("mcp__docs__read", "codemode", "builtin:mcp"), tool("custom", "deferred", "/extensions/custom.ts")];
	let active = ["read", "bash", "edit", "write"];
	const sent: unknown[] = [];
	const entries: Array<{ type: string; customType?: string; data?: unknown; kind?: string; note?: string }> = [];
	const session = { idle: true };
	const usages: unknown[][] = [];
	const sessionManager = { getEntries: () => entries };
	Object.assign(process.env, env);
	try {
		toolControl({
			registerTool(definition: ToolDefinition) {
				definitions.set(definition.name, definition);
				all.push(tool(definition.name, definition.exposure, "/runtime/tool-control-extension.mjs"));
				if (definition.defaultActive !== false) active.push(definition.name);
			},
			registerCommand(name: string, definition: { handler: Function }) { assert.equal(name, command); handlers.set("command", definition.handler); },
			on(event: string, handler: Function) { handlers.set(event, handler); },
			getAllTools() { return all; }, getActiveTools() { return active; }, setActiveTools(names: string[]) { active = names; },
			sendMessage(message: unknown, options: unknown) { sent.push({ message, options }); },
			appendEntry(customType: string, data: unknown) { entries.push({ type: "custom", customType, data }); },
			appendUsage({ kind, provider, model, usage, note }: Parameters<ExtensionAPI["appendUsage"]>[0]) {
				usages.push([kind, provider, model, usage, note]);
				entries.push({ type: "usage", kind, note });
			},
		} as unknown as ExtensionAPI);
	} finally {
		for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
	}
	const request = async (operation: "list" | "apply" | "notify" | "deliver" | "wake", fields: Record<string, unknown> = {}) => {
		const requestId = randomUUID();
		await writeFile(join(directory, "request.json"), JSON.stringify({ requestId, operation, ...fields }));
		await handlers.get("command")!(`${token} ${requestId}`, { mode: "rpc", sessionManager, isIdle: () => session.idle });
		return JSON.parse(await readFile(join(directory, "response.json"), "utf8")) as ToolControlResponse;
	};
	return { directory, token, command, file, env, handlers, definitions, sent, entries, usages, sessionManager, request, session, active: () => active,
		write: (overrides: Record<string, boolean>) => writeFile(file, JSON.stringify({ overrides })),
		cleanup: () => rm(directory, { recursive: true, force: true }) };
}

test("a standalone status query shortens earlier shell logs for this model request only", async (t) => {
	const fixtureState = await fixture();
	t.after(fixtureState.cleanup);
	const context = fixtureState.handlers.get("context_with_system")!;
	const receipt = { role: "toolResult", toolName: "BashOutput", toolCallId: "r1", isError: false,
		content: [{ type: "text", text: "shell_123\n" + "old line\n".repeat(4000) + "exit_code=0" }] };
	const failed = { ...receipt, isError: true };
	const output = { ...receipt, toolCallId: "r2" };
	const question = { role: "user", content: "查看当前任务状态" };
	const initialPrompt = { role: "system", content: "initial instructions" };
	const changedTools = { role: "system", content: "updated tool declarations" };
	const history = [initialPrompt, { role: "user", content: "run tests" }, receipt, changedTools, failed, question, output];
	const result = context({ messages: history });
	assert.equal(result.messages.length, history.length);
	assert.equal(result.messages[0], initialPrompt);
	assert.equal(result.messages[3], changedTools);
	const shortened = result.messages[2].content[0].text;
	assert.ok(shortened.length < 1200);
	assert.match(shortened, /^shell_123/);
	assert.match(shortened, /exit_code=0$/);
	assert.equal(result.messages[4], failed);
	assert.equal(result.messages[6], output);
	assert.ok(receipt.content[0].text.length > 30_000);
	assert.equal(context({ messages: [...history, { role: "user", content: "分析完整日志并修复" }] }), undefined);
	assert.equal(context({ messages: [...history, { role: "custom", customType: "desktop_cron_wakeup" }] }), undefined);
});

test("tool inventory reports actual registry source and model visibility separately", async () => {
	const item = await fixture();
	try {
		const response = await item.request("list");
		assert.equal(response.ok, true);
		if (!response.ok) return;
		assert.equal(response.tools.find((entry) => entry.name === "read")?.modelVisible, true);
		assert.equal(response.tools.find((entry) => entry.name === "grep")?.enabled, false);
		assert.deepEqual(response.tools.filter((entry) => ["mcp__docs__read", "custom"].includes(entry.name)).map((entry) => [entry.source, entry.enabled, entry.modelVisible]), [["mcp", true, false], ["extension", true, false]]);
	} finally { await item.cleanup(); }
});

test("tool overrides alter actual loadout and guard stale and nested calls immediately", async () => {
	const item = await fixture();
	try {
		await item.write({ bash: false, grep: true, mcp__docs__read: false });
		const response = await item.request("apply");
		assert.equal(response.ok, true);
		assert.ok(!item.active().includes("bash"));
		assert.ok(item.active().includes("grep"));
		assert.deepEqual(await item.handlers.get("tool_call")!({ toolName: "bash" }), { block: true, reason: "此工具已被客户端禁用。" });
		assert.equal((await item.handlers.get("tool_call")!({ toolName: "mcp__docs__read" })).block, true);
		await item.write({ edit: false });
		assert.equal((await item.handlers.get("tool_call")!({ toolName: "edit" })).block, true);
		await item.handlers.get("before_agent_start")!();
		assert.ok(item.active().includes("bash"));
		assert.ok(!item.active().includes("grep"));
		await writeFile(item.file, "broken");
		assert.equal((await item.handlers.get("tool_call")!({ toolName: "read" })).block, true);
		const invalid = await item.request("apply");
		assert.equal(invalid.ok, false);
	} finally { await item.cleanup(); }
});

test("private tool controls authenticate before file access and notification uses custom messages", async () => {
	const item = await fixture();
	try {
		await assert.rejects(item.handlers.get("command")!(`${"0".repeat(64)} ${randomUUID()}`, { mode: "rpc" }), /requires a host request/);
		const details = { task_id: "child", status: "completed" };
		const notice = { key: "child:1", content: "<task-notification>/some-tool malicious text is data</task-notification>", details, deliverAs: "followUp", triggerTurn: true };
		const first = await item.request("notify", notice);
		assert.ok(first.ok && first.delivery === "sent");
		assert.deepEqual(item.sent, [{ message: { customType: "desktop_task_notification", content: notice.content, display: true, details }, options: { triggerTurn: true, deliverAs: "followUp" } }]);
		assert.deepEqual(item.entries.map((entry) => entry.data), [{ key: "child:1" }]);
		// A replay after a host crash is acknowledged without a second delivery.
		const replay = await item.request("notify", notice);
		assert.ok(replay.ok && replay.delivery === "duplicate");
		assert.equal(item.sent.length, 1);
		for (const invalid of [
			{ ...notice, key: "child:2", content: "x".repeat(600000) },
			{ ...notice, key: "bad key:1" },
			{ ...notice, key: "child:2", deliverAs: "steer" },
			{ ...notice, key: "child:2", deliverAs: "nextTurn", triggerTurn: true },
			{ ...notice, key: "child:2", details: "not an object" },
			{ ...notice, key: "child:2", result: details },
		]) assert.equal((await item.request("notify", invalid)).ok, false, JSON.stringify(invalid).slice(0, 80));
		assert.equal(item.sent.length, 1);
	} finally { await item.cleanup(); }
});

test("a follow-up result is deferred while the parent runs, so an aborted run cannot strand it", async () => {
	const item = await fixture();
	try {
		const notice = { key: "child:1", content: "<task-notification>busy</task-notification>", details: { task_id: "child" }, deliverAs: "followUp", triggerTurn: true };
		item.session.idle = false;
		const deferred = await item.request("notify", notice);
		assert.ok(deferred.ok && deferred.delivery === "deferred");
		assert.equal(item.sent.length, 0, "nothing is parked in Pi's in-memory follow-up queue");
		assert.equal(item.entries.length, 0, "not acknowledged, so a later delivery is not a duplicate");
		item.session.idle = true;
		const sent = await item.request("notify", notice);
		assert.ok(sent.ok && sent.delivery === "sent");
		assert.equal(item.sent.length, 1);
		assert.deepEqual(item.entries.map((entry) => entry.data), [{ key: "child:1" }]);
	} finally { await item.cleanup(); }
});

test("next-turn results queue without a run and are acknowledged when the next run takes them", async () => {
	const item = await fixture();
	try {
		const notice = { key: "child:1", content: "<task-notification>queued</task-notification>", details: { task_id: "child" }, deliverAs: "nextTurn", triggerTurn: false };
		const queued = await item.request("notify", notice);
		assert.ok(queued.ok && queued.delivery === "queued");
		assert.ok((await item.request("notify", notice)).ok);
		assert.equal(item.sent.length, 1, "the same key is queued once per process");
		assert.deepEqual((item.sent[0] as { options: unknown }).options, { deliverAs: "nextTurn", triggerTurn: false });
		assert.equal(item.entries.length, 0, "not acknowledged before a run consumes it");
		await item.handlers.get("before_agent_start")!();
		assert.deepEqual(item.entries.map((entry) => entry.data), [{ key: "child:1" }]);
		const replay = await item.request("notify", notice);
		assert.ok(replay.ok && replay.delivery === "duplicate");
		const wake = await item.request("wake", { count: 1 });
		assert.ok(wake.ok);
		assert.deepEqual((item.sent.at(-1) as { options: unknown }).options, { deliverAs: "followUp", triggerTurn: true });
		assert.equal((item.sent.at(-1) as { message: { display: boolean } }).message.display, false);
		assert.equal((await item.request("wake", { count: 0 })).ok, false);
	} finally { await item.cleanup(); }
});

test("a delivered background result counts the child's usage into the parent session exactly once", async () => {
	const item = await fixture();
	try {
		const usage = { input: 100, output: 20, cacheRead: 5, cacheWrite: 0, totalTokens: 125, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 } };
		const notice = { key: "child:1", content: "<task-notification>done</task-notification>", details: { task_id: "child" }, deliverAs: "followUp", triggerTurn: true,
			usage: { provider: "fixture", model: "child-model", usage } };
		assert.ok((await item.request("notify", notice)).ok);
		assert.deepEqual(item.usages, [["subagent", "fixture", "child-model", usage, "background agent child:1"]]);
		assert.deepEqual(item.entries.map(entry => entry.type), ["usage", "custom"]);
		item.entries.pop(); // Crash between appending the receipt and acknowledging delivery.
		const redelivered = await item.request("notify", notice);
		assert.ok(redelivered.ok && redelivered.delivery === "sent");
		assert.equal(item.usages.length, 1);
		assert.ok((await item.request("notify", notice)).ok, "a replay is a duplicate");
		assert.equal(item.usages.length, 1);
		// A queued result is counted when the run that takes it starts, not when it is queued.
		const queued = { ...notice, key: "child:2", deliverAs: "nextTurn", triggerTurn: false };
		assert.ok((await item.request("notify", queued)).ok);
		assert.equal(item.usages.length, 1);
		await item.handlers.get("before_agent_start")!({}, { sessionManager: item.sessionManager });
		assert.equal(item.usages.length, 2);
		assert.equal(item.usages[1][4], "background agent child:2");
		// The process exited after writing the usage but before saving the message or ACK.
		item.entries.pop();
		const replay = await item.request("notify", queued);
		assert.ok(replay.ok && replay.delivery === "queued" && replay.usageRecorded);
		await item.handlers.get("before_agent_start")!({}, { sessionManager: item.sessionManager });
		assert.equal(item.usages.length, 2, "a pending message with a persisted receipt must not charge twice");
		// Usage is validated like any other host input.
		for (const invalid of [
			{ ...notice, key: "child:3", usage: { provider: "fixture", model: "m", usage: { ...usage, totalTokens: -1 } } },
			{ ...notice, key: "child:3", usage: { provider: "", model: "m", usage } },
			{ ...notice, key: "child:3", usage: { provider: "fixture", model: "m\nforged", usage } },
			{ ...notice, key: "child:3", usage: { provider: "fixture", model: "m", usage, extra: 1 } },
		]) assert.equal((await item.request("notify", invalid)).ok, false);
		assert.equal(item.usages.length, 2);
	} finally { await item.cleanup(); }
});

test("Kaggle Computer Use activates for Notebook prompts and sends only the scoped action", async (context) => {
	const requests: unknown[] = [];
	const host = new ToolHostServer({ handle: async (request, call) => {
		requests.push({ request, owner: call.conversationId });
		return { status: "ready", untrusted_page_output: "synthetic notebook output" };
	} });
	await host.start();
	context.after(() => host.close());
	const registration = host.register("kaggle-owner");
	const env = { PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token };
	const item = await fixture(env);
	context.after(item.cleanup);
	const search = item.definitions.get("ToolSearch")!;
	const computer = item.definitions.get("KaggleComputerUse")!;
	const hidden = () => search.prepareLoadout?.({} as never)?.hiddenDeclarations ?? [];
	assert.ok(hidden().includes(computer.name));
	assert.deepEqual(await item.handlers.get("before_agent_start")!({ messageType: "user", prompt: "检查 Kaggle Notebook 的单元格输出" }, {}), undefined);
	assert.ok(!hidden().includes(computer.name));
	assert.ok(hidden().includes("PreviewCheck"));
	await item.handlers.get("before_agent_start")!({ messageType: "user", prompt: "Review the tests." }, {});
	assert.ok(hidden().includes(computer.name));
	const found = await search.execute("search-kaggle", { query: "select:KaggleComputerUse" }, undefined, undefined, {} as never);
	assert.match((found.content[0] as { text: string }).text, /"enum":\["inspect","run_all"\]/);
	assert.ok(!hidden().includes(computer.name));

	const inspected = await computer.execute("inspect-kaggle", { action: "inspect" }, undefined, undefined, {} as never);
	assert.deepEqual(inspected.details, { status: "ready", untrusted_page_output: "synthetic notebook output" });
	await computer.execute("run-kaggle", { action: "run_all" }, undefined, undefined, {} as never);
	assert.deepEqual(requests, [
		{ request: { tool: "KaggleComputerUse", toolCallId: "inspect-kaggle", input: { action: "inspect" } }, owner: "kaggle-owner" },
		{ request: { tool: "KaggleComputerUse", toolCallId: "run-kaggle", input: { action: "run_all" } }, owner: "kaggle-owner" },
	]);
	for (const input of [
		{}, { action: "click" }, { action: "inspect", url: "https://example.invalid" },
		{ action: "inspect", selector: "body" }, { action: "run_all", confirmed: true },
	]) await assert.rejects(computer.execute("invalid", input, undefined, undefined, {} as never), /action must be|Unknown tool input field/);
	assert.equal(requests.length, 2);

	const child = await fixture({ ...env, PI_DESKTOP_CHILD: "1" });
	context.after(child.cleanup);
	await child.write({ KaggleComputerUse: true });
	await child.request("apply");
	assert.ok(!child.active().includes(computer.name));
	assert.equal((await child.handlers.get("tool_call")!({ toolName: computer.name })).block, true);
	await assert.rejects(child.definitions.get(computer.name)!.execute("invalid-child", { action: "inspect" }, undefined, undefined, {} as never), /owning conversation/);
	assert.equal(requests.length, 2);
});

test("model tools validate inputs, use authenticated host calls, and clamp child capabilities", async (context) => {
	const requests: unknown[] = [];
	const host = new ToolHostServer({ handle: async (request, context) => { requests.push({ request, owner: context.conversationId }); return { task_id: "child", status: "running" }; } });
	context.after(() => host.close());
	await host.start();
	const registration = host.register("parent");
	const item = await fixture({ PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token });
	try {
		// SendMessage is the declared continuation tool; AgentSend stays callable but hides its declaration.
		// The desktop tools plus the background-capable bash wrapper.
		assert.equal(item.definitions.size, desktopModelToolNames.length + 1);
		assert.ok(item.definitions.has("bash"));
		assert.ok(item.definitions.has("TodoCreate") && item.definitions.has("TodoGet") && item.definitions.has("TodoUpdate") && item.definitions.has("TodoList"));
		const checklist = item.definitions.get("TodoList")!;
		assert.deepEqual(checklist.prepareLoadout?.({} as never)?.hiddenDeclarations, ["TodoCreate", "TodoGet", "TodoUpdate", "TodoList"]);
		await item.write({ TodoList: true });
		await item.request("apply");
		assert.deepEqual(checklist.prepareLoadout?.({} as never)?.hiddenDeclarations, ["TodoWrite"]);
		await item.write({});
		await item.request("apply");
		assert.ok(item.definitions.has("SendMessage") && item.definitions.has("AgentSend") && item.definitions.has("AgentExecutors"));
		assert.deepEqual((item.definitions.get("AgentSend") as { prepareLoadout?: () => unknown }).prepareLoadout?.(), { hiddenDeclarations: ["AgentSend"] });
		assert.equal((item.definitions.get("SendMessage") as { prepareLoadout?: unknown }).prepareLoadout, undefined);
		const agent = item.definitions.get("Agent")!;
		const result = await agent.execute("tool-call", { description: "research", prompt: "read seed", subagent_type: "Explore", run_in_background: true }, undefined, undefined, {} as never);
		assert.deepEqual(result.details, { task_id: "child", status: "running" });
		assert.deepEqual(requests, [{ request: { tool: "Agent", toolCallId: "tool-call", input: { description: "research", prompt: "read seed", subagent_type: "Explore", run_in_background: true } }, owner: "parent" }]);
		await assert.rejects(agent.execute("tool-call", { description: "research", prompt: "read", subagent_type: "Explore", permission: "auto" }, undefined, undefined, {} as never), /Unknown tool/);
		// The Agent call reports how many other calls of its message may change files.
		await item.handlers.get("message_end")!({ message: { role: "assistant", content: [
			{ type: "text", text: "doing two things" },
			{ type: "toolCall", id: "agent-1", name: "Agent", arguments: {} },
			{ type: "toolCall", id: "agent-2", name: "Agent", arguments: {} },
			{ type: "toolCall", id: "write-1", name: "write", arguments: {} },
			{ type: "toolCall", id: "read-1", name: "read", arguments: {} },
			{ type: "toolCall", id: "search-1", name: "ToolSearch", arguments: {} },
			{ type: "toolCall", id: "made-up", name: "not_a_registered_tool", arguments: {} },
		] } });
		await agent.execute("agent-1", { description: "edit", prompt: "edit a.ts" }, undefined, undefined, {} as never);
		assert.deepEqual((requests.at(-1) as { request: unknown }).request, { tool: "Agent", toolCallId: "agent-1", input: { description: "edit", prompt: "edit a.ts" }, batch: { writers: 1 } });
		await item.handlers.get("message_end")!({ message: { role: "assistant", content: [{ type: "toolCall", id: "agent-3", name: "Agent", arguments: {} }] } });
		await agent.execute("agent-3", { description: "edit", prompt: "edit a.ts" }, undefined, undefined, {} as never);
		assert.deepEqual((requests.at(-1) as { request: { batch?: unknown } }).request.batch, { writers: 0 });
		await agent.execute("agent-1", { description: "edit", prompt: "edit a.ts" }, undefined, undefined, {} as never);
		assert.equal((requests.at(-1) as { request: { batch?: unknown } }).request.batch, undefined, "an older message's batch is forgotten");
		// SendMessage reports its batch too: continuing a shared writer beside a write is refused by the host.
		await item.handlers.get("message_end")!({ message: { role: "assistant", content: [
			{ type: "toolCall", id: "send-1", name: "SendMessage", arguments: {} },
			{ type: "toolCall", id: "write-2", name: "write", arguments: {} },
		] } });
		await item.definitions.get("SendMessage")!.execute("send-1", { to: "worker", message: "continue" }, undefined, undefined, {} as never);
		assert.deepEqual((requests.at(-1) as { request: unknown }).request, { tool: "SendMessage", toolCallId: "send-1", input: { to: "worker", message: "continue" }, batch: { writers: 1 } });
		await assert.rejects(item.definitions.get("SendMessage")!.execute("send-2", { to: "worker", message: "continue", task_id: "x" }, undefined, undefined, {} as never), /Unknown tool/);
		const inventory = await item.request("list");
		assert.ok(inventory.ok && inventory.tools.find((entry) => entry.name === "Agent")?.source === "desktop");
	} finally { await item.cleanup(); }
	const child = await fixture({ PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token, PI_DESKTOP_CHILD: "1", PI_DESKTOP_READ_ONLY_CHILD: "1" });
	try {
		await child.write({ bash: true, Agent: true });
		await child.request("apply");
		assert.ok(!child.active().includes("bash"));
		assert.ok(!child.active().includes("Agent"));
		assert.equal((await child.handlers.get("tool_call")!({ toolName: "custom" })).block, true);
		assert.equal((await child.handlers.get("tool_call")!({ toolName: "Agent" })).block, true);
		assert.equal((await child.handlers.get("tool_call")!({ toolName: "SendMessage" })).block, true);
		assert.equal((await child.handlers.get("tool_call")!({ toolName: "CronCreate" })).block, true);
		assert.equal((await child.handlers.get("tool_call")!({ toolName: "ScheduleWakeup" })).block, true);
		assert.ok(!child.active().includes("SendMessage") && !child.active().includes("AgentSend"));
		assert.ok(!child.active().includes("CronCreate") && !child.active().includes("ScheduleWakeup"));
		assert.ok(!child.active().includes("TeamCreate") && !child.active().includes("TeamDelete"));
		await assert.rejects(child.definitions.get("CronCreate")!.execute("tool-call", { prompt: "hi", interval_seconds: 60 }, undefined, undefined, {} as never), /disabled for subagents/);
		await assert.rejects(child.definitions.get("TeamCreate")!.execute("tool-call", { team_name: "t" }, undefined, undefined, {} as never), /agentTeams/);
		await assert.rejects(child.definitions.get("SendMessage")!.execute("tool-call", { to: "x", message: "y" }, undefined, undefined, {} as never), /cannot delegate/);
		await assert.rejects(child.definitions.get("Agent")!.execute("tool-call", { description: "research", prompt: "read", subagent_type: "Explore" }, undefined, undefined, {} as never), /cannot delegate/);
	} finally { await child.cleanup(); }

	// Team member child with PI_DESKTOP_AGENT_TEAMS=1 + PI_DESKTOP_TEAM_MEMBER=1 keeps SendMessage enabled
	const teammate = await fixture({
		PI_DESKTOP_HOST_URL: registration.url,
		PI_DESKTOP_HOST_TOKEN: registration.token,
		PI_DESKTOP_CHILD: "1",
		PI_DESKTOP_AGENT_TEAMS: "1",
		PI_DESKTOP_TEAM_MEMBER: "1",
	});
	try {
		await teammate.request("apply");
		assert.ok(teammate.active().includes("SendMessage"));
		assert.ok(!teammate.active().includes("Agent"));
		assert.ok(!teammate.active().includes("TeamCreate"));
	} finally { await teammate.cleanup(); await host.close(); }
});

test("generalized deliver channel validates allowlisted customType, optional key, usage rule, and busy deferral", async () => {
	const item = await fixture();
	try {
		// Without key: delivered every time without writing ack entry
		const monitor = {
			customType: "desktop_monitor_event",
			content: "[monitor] build completed",
			details: { monitor_id: "m1" },
			deliverAs: "followUp",
			triggerTurn: false,
			display: false,
		};
		const first = await item.request("deliver", monitor);
		assert.ok(first.ok && first.delivery === "sent");
		const second = await item.request("deliver", monitor);
		assert.ok(second.ok && second.delivery === "sent");
		assert.equal(item.sent.length, 2);
		assert.deepEqual(item.entries, []);
		assert.deepEqual(item.sent[0], {
			message: { customType: "desktop_monitor_event", content: monitor.content, display: false, details: monitor.details },
			options: { deliverAs: "followUp", triggerTurn: false },
		});

		// With key: deduplicates across replays and allows cron/team/workflow types
		const cron = await item.request("deliver", {
			customType: "desktop_cron_wakeup",
			key: "cron_1:1",
			content: "[cron] run checks",
			details: { job_id: "cron_1" },
			deliverAs: "followUp",
			triggerTurn: true,
		});
		assert.ok(cron.ok && cron.delivery === "sent");
		const cronDup = await item.request("deliver", {
			customType: "desktop_cron_wakeup",
			key: "cron_1:1",
			content: "[cron] run checks",
			details: { job_id: "cron_1" },
			deliverAs: "followUp",
			triggerTurn: true,
		});
		assert.ok(cronDup.ok && cronDup.delivery === "duplicate");

		// NextTurn queued without key works
		const queuedTeam = await item.request("deliver", {
			customType: "desktop_team_message",
			content: "team message",
			details: { team: "alpha" },
			deliverAs: "nextTurn",
			triggerTurn: false,
		});
		assert.ok(queuedTeam.ok && queuedTeam.delivery === "queued");

		// Busy session defers followUp delivery without acknowledging
		item.session.idle = false;
		const deferred = await item.request("deliver", {
			customType: "desktop_workflow_event",
			key: "wf_1:1",
			content: "workflow event",
			details: { workflow_id: "wf_1" },
			deliverAs: "followUp",
			triggerTurn: true,
		});
		assert.ok(deferred.ok && deferred.delivery === "deferred");
		item.session.idle = true;

		// Reject unallowlisted customType, unknown fields, display non-boolean, and usage without key
		const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		for (const invalid of [
			{ ...monitor, customType: "arbitrary_custom_type" },
			{ ...monitor, display: "yes" },
			{ ...monitor, usage: { provider: "fixture", model: "m", usage } },
			{ ...monitor, extra: true },
		]) {
			assert.equal((await item.request("deliver", invalid)).ok, false);
		}
	} finally { await item.cleanup(); }
});

test("real Pi exposes desktop tools and applies a host command without requesting a model", { timeout: 30000 }, async () => {
	const core = await createCoreFixture();
	const host = new ToolHostServer({ handle: async () => ({}) });
	await host.start();
	const registration = host.register("parent");
	const item = await fixture({ PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token });
	const harness = new RpcHarness({ executable: process.execPath, entry: core.entry, cwd: core.project,
		args: ["--extension", resolve(dirname(fileURLToPath(import.meta.url)), "../src/tool-control-extension.ts")],
		env: { ...core.env, ...item.env }, onEvent: () => {} });
	try {
		const requestId = randomUUID();
		await item.write({ bash: false, grep: true, PreviewCheck: false });
		await writeFile(join(item.directory, "request.json"), JSON.stringify({ requestId, operation: "apply" }));
		const response = await harness.request<{ disposition: string }>({ type: "prompt", message: `/${item.command} ${item.token} ${requestId}` });
		assert.equal(response.disposition, "handled");
		const inventory = JSON.parse(await readFile(join(item.directory, "response.json"), "utf8")) as ToolControlResponse;
		assert.equal(inventory.ok, true);
		if (!inventory.ok) return;
		assert.equal(inventory.tools.find((entry) => entry.name === "Agent")?.modelVisible, true);
		assert.equal(inventory.tools.find((entry) => entry.name === "bash")?.enabled, false);
		assert.equal(inventory.tools.find((entry) => entry.name === "grep")?.modelVisible, true);
		assert.equal(inventory.tools.find((entry) => entry.name === "WorktreeList")?.deferred, true);
		assert.equal(inventory.tools.find((entry) => entry.name === "PreviewCheck")?.deferred, undefined);
		const report = await buildContextReport({ project: core.project, agentDir: core.agentDir, home: core.root, tools: inventory.tools, messages: [] });
		assert.deepEqual(report.deferredToolNames.sort(), deferredSpecialistTools.filter((tool) => tool !== "PreviewCheck" && (tool !== "ProcessQuery" || process.platform === "darwin")).sort());
		assert.ok(!harness.events.some((event) => event.type === "agent_start"));
	} finally { await harness.stop(); await item.cleanup(); await host.close(); await core.cleanup(); }
});

test("the pinned Pi provider gets current-intent declarations, bounded search activation and stable coding rules", { timeout: 30000 }, async (context) => {
	const core = await createCoreFixture();
	context.after(core.cleanup);
	const directInvocations: string[] = [];
	const host = new ToolHostServer({ handle: async (request) => {
		directInvocations.push(request.tool);
		return { testResult: true };
	} });
	await host.start();
	context.after(() => host.close());
	const registration = host.register("parent");
	const item = await fixture({ PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token });
	context.after(item.cleanup);
	await item.write({ Monitor: true });

	const requestsFile = join(core.root, "model-requests.jsonl");
	await writeFile(join(core.agentDir, "extensions", "faux-provider.js"), `
import { appendFileSync } from "node:fs";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemMessage, getCurrentTools } from "@earendil-works/pi-ai";
const provider = "desktop-test";
const api = "desktop-test-tool-search";
const model = { id: "desktop-test-1" };
const local = fauxProvider({ provider, api, models: [model], tokensPerSecond: 2000 });
export default function (pi) {
	pi.registerCommand("test-visit", { handler: async (args, ctx) => {
		const assistants = ctx.sessionManager.getEntries().filter(e => e.type === "message" && e.message.role === "assistant");
		const result = await ctx.navigateTree(assistants[Number(args)].id, { summarize: false });
		if (result.cancelled) throw Error("fixture navigation cancelled");
	} });
	pi.registerProvider(provider, {
		api, apiKey: "synthetic", baseUrl: "http://127.0.0.1:0", models: local.models,
		streamSimple(model, request, options) {
			const latest = request.messages.findLastIndex((message) => message.role === "user");
			const user = request.messages[latest].content.map((part) => part.text ?? "").join("");
			const results = request.messages.slice(latest + 1).filter((message) => message.role === "toolResult");
			appendFileSync(process.env.PI_DESKTOP_TEST_TOOL_REQUESTS, JSON.stringify({
				user, names: getCurrentTools(request.messages).map((tool) => tool.name),
				sections: getCurrentSystemMessage(request.messages).sections, results: results.map((result) => result.content[0]?.text),
			}) + "\\n");
			let response = fauxAssistantMessage("Local fixture completed.");
			if (user === "请查看本机 PID 1234")
				response = fauxAssistantMessage("当前工具列表没有进程查询工具，只有网页搜索类工具。");
			if (results.length === 0 && user === "Check branch fixture.")
				response = fauxAssistantMessage(fauxToolCall("WorktreeList", {}), { stopReason: "toolUse" });
			if (results.length === 0 && user === "Find one feature.")
				response = fauxAssistantMessage(fauxToolCall("ToolSearch", { query: "select:CronList,CronCreate,PreviewCheck", max_results: 1 }), { stopReason: "toolUse" });
			local.setResponses([response]);
			return local.provider.streamSimple(model, request, options);
		},
	});
}
`);
	let sessionFile: string | undefined;
	const run = async (prompts: string[], persist = false) => {
		const harness = new RpcHarness({
			executable: process.execPath, entry: core.entry, cwd: core.project,
			args: [...(persist ? (sessionFile ? ["--session", sessionFile] : []) : ["--no-session"]), "--extension", resolve(import.meta.dirname, "../src/permission-extension.ts"), "--extension", resolve(import.meta.dirname, "../src/tool-control-extension.ts")],
			env: { ...core.env, ...item.env, PI_DESKTOP_TEST_TOOL_REQUESTS: requestsFile }, onEvent: () => {},
		});
		try {
			for (const message of prompts) {
				const since = harness.events.length;
				await harness.request({ type: "prompt", message });
				if (!message.startsWith("/test-visit ")) await harness.waitFor("agent_settled", since);
			}
			if (persist) sessionFile = (await harness.request<{ sessionFile: string }>({ type: "get_state" })).sessionFile;
			return await harness.request<{ messages: { role: string; customType?: string; display?: boolean }[] }>({ type: "get_messages" });
		} finally { await harness.stop(); }
	};
	await run(["Work in a separate worktree.", "Check branch fixture.", "Find one feature.", "Explain project."]);
	await writeFile(join(core.agentDir, "SYSTEM.md"), "Custom local system preamble.\n");
	await run(["Explain fixture.", "Continue."]);
	const requests = (await readFile(requestsFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line)) as
		{ names: string[]; sections: Record<string, string>; results: string[] }[];
	assert.equal(requests.length, 8);
	for (const name of ["WorktreeCreate", "WorktreeList", "WorktreeMerge", "WorktreeRemove"])
		assert.ok(requests[0].names.includes(name), `${name} must be declared on the initial model call`);
	assert.ok(!requests[1].names.includes("WorktreeList"));
	assert.deepEqual(directInvocations, ["WorktreeList"], "the hidden tool remains directly executable");
	assert.ok(!requests[3].names.includes("CronList"));
	assert.ok(requests[4].names.includes("CronList"));
	assert.ok(!requests[4].names.includes("CronCreate"));
	assert.match(requests[4].results[0], /Loaded 1 tool schema\(s\):[\s\S]*### CronList/);
	assert.ok(requests[5].names.includes("CronList"), "successful search stays on the branch");
	assert.ok(requests[5].names.includes("WorktreeList"), "successful hidden call stays on the branch");
	assert.ok(!requests[5].names.includes("WorktreeMerge"), "intent alone must not persist");
	assert.ok(!requests[6].names.includes("CronList"), "another session starts clean");
	assert.ok(requests.slice(0, 6).every((request) => request.names.includes("Monitor")), "explicit overrides survive each run");
	const guidelines = requests[0].sections.rules.split("\n").filter((line) =>
		/Inspect target files|Make minimal, surgical|After modifying code/.test(line));
	assert.equal(guidelines.length, 3);
	assert.match(guidelines.join("\n"), /^- Inspect[^\n]+\n- Make minimal[^\n]+\n- After modifying code[^\n]+$/);
	assert.equal(requests[5].sections.rules, requests[0].sections.rules);
	assert.equal(requests[6].sections.preamble.trim(), "Custom local system preamble.");
	assert.equal(requests[6].sections.desktop_coding_discipline, `<desktop_coding_discipline>\n${guidelines.join("\n")}\n</desktop_coding_discipline>`);
	assert.equal(requests[7].sections.desktop_coding_discipline, requests[6].sections.desktop_coding_discipline);
	if (process.platform === "darwin") {
		const { messages } = await run(["请查看本机 PID 1234", "Explain fixture."]);
		const notices = messages.filter(message => message.role === "custom" && message.customType === "desktop_process_capability");
		assert.equal(notices.length, 1);
		assert.equal(notices[0].display, true);
		const followup = (await readFile(requestsFile, "utf8")).trim().split("\n").slice(8).map(line => JSON.parse(line));
		assert.equal(followup.length, 2, "local correction must not resubmit the prompt");
		assert.ok(followup[0].names.includes("ProcessQuery"));
		assert.match(followup[0].sections.desktop_process_query, /ProcessQuery/);
		assert.ok(!followup[1].names.includes("ProcessQuery"));
		assert.equal(followup[1].sections.desktop_process_query, undefined);
		assert.deepEqual(directInvocations, ["WorktreeList"], "correction must not perform a query");
	}
	// A real persisted Pi tree, then a new process and two moves across
	// the discovery boundary. No desktop-side session cache can satisfy this.
	await run(["Before search.", "Find one feature."], true);
	assert.ok(sessionFile);
	await run(["Continue.", "/test-visit 0", "Sibling.", "/test-visit 2", "Return."], true);
	const replay = (await readFile(requestsFile, "utf8")).trim().split("\n").slice(-3).map(line => JSON.parse(line));
	assert.deepEqual(replay.map(r => [r.user, r.names.includes("CronList")]), [
		["Continue.", true], ["Sibling.", false], ["Return.", true],
	]);
});

test("ProcessQuery appears only on demand in the macOS owner and cannot be enabled by a child", { skip: process.platform !== "darwin" }, async context => {
	const host = new ToolHostServer({ handle: async () => assert.fail("unexpected host request") });
	await host.start();
	context.after(() => host.close());
	const registration = host.register("process-owner");
	const env = { PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token };
	const item = await fixture(env);
	context.after(item.cleanup);
	const search = item.definitions.get("ToolSearch")!;
	const hidden = () => search.prepareLoadout?.({} as never)?.hiddenDeclarations?.includes("ProcessQuery");
	assert.ok(hidden());
	const start = (prompt: string) => item.handlers.get("before_agent_start")!({ messageType: "user", prompt }, {});
	for (const prompt of ["看一下进程", "我电脑为什么发热", "查看当前电脑为什么这么烫", "ProcessQuery", "Which process is using CPU?"]) {
		await start(prompt);
		assert.ok(!hidden());
		await start("Review changes.");
		assert.ok(hidden());
	}
	const result = item.handlers.get("tool_result")!;
	const denied = { toolName: "bash", isError: true, content: [{ type: "text", text: "进程查询未完成。若主会话已启用 ProcessQuery，请改用该只读工具。" }] };
	await result(denied);
	assert.ok(hidden(), "output text alone must not unlock tools");
	const execution = { status: "failed", processDenied: true, exitCode: 0 };
	await result({ ...denied, details: { exitCode: 7, execution } });
	assert.ok(hidden(), "mismatched evidence must not unlock tools");
	await result({ ...denied, content: [], details: { exitCode: 0, execution } });
	assert.ok(!hidden(), "confirmed denial unlocks the read-only alternative even if the output was shortened");
	await start("Review changes.");
	assert.ok(hidden());
	const found = await search.execute("process-search", { query: "select:ProcessQuery" }, undefined, undefined, {} as never);
	assert.match((found.content[0] as { text: string }).text, /ProcessQuery/);
	const child = await fixture({ ...env, PI_DESKTOP_CHILD: "1" });
	context.after(child.cleanup);
	await child.write({ ProcessQuery: true });
	await child.request("apply");
	assert.ok(!child.active().includes("ProcessQuery"));
	assert.equal((await child.handlers.get("tool_call")!({ toolName: "ProcessQuery" })).block, true);
	await assert.rejects(child.definitions.get("ProcessQuery")!.execute("child", {}, undefined, undefined, {} as never), /主会话/);
});

test("a false no-tools answer yields one local correction only when ProcessQuery was actually offered", { skip: process.platform !== "darwin" }, async t => {
	const host = new ToolHostServer({ handle: async () => assert.fail("must not run tools on the user's behalf") });
	await host.start();
	t.after(() => host.close());
	const registration = host.register("process-capability");
	const env = { PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token };
	const root = await fixture(env);
	t.after(root.cleanup);
	const child = await fixture({ ...env, PI_DESKTOP_CHILD: "1" });
	t.after(child.cleanup);

	const prompt = "请帮我查询本机 PID 1234 的进程名、CPU 和常驻内存";
	const denial = "当前工具列表没有进程查询工具，只有网页搜索类工具，而用户禁止联网，也不允许访问文件；因此我无法获取 PID 1234 的进程名、CPU 占用率和常驻内存。";
	const tool = { name: "ProcessQuery" };
	const system = { role: "system", content: "", toolsAdded: [tool] };
	const text = (text: string) => ({ type: "text", text });
	const start = async (question = prompt, extra: object[] = [], item = root) => {
		const sections: Record<string, string> = {};
		await item.handlers.get("before_agent_start")!({ messageType: "user", prompt: question, systemPromptOptions: { sections } }, {});
		item.handlers.get("context_with_system")!({ messages: [system, { role: "user", content: [text(question)] }, ...extra] });
		return sections;
	};
	const finish = (reply = denial, stopReason = "stop", item = root) => item.handlers.get("turn_end")!({
		outcome: "completed", continue: false, toolResults: [],
		message: { role: "assistant", content: [text(reply)], stopReason },
	}, {});
	const sections = await start();
	assert.match(Object.values(sections).join(" "), /ProcessQuery/);
	const notice = await finish();
	assert.deepEqual(notice.entries, [{
		type: "custom_message", display: true, customType: "desktop_process_capability",
		content: "本轮已提供只读进程工具 ProcessQuery，但模型未调用。",
		details: { suggestion: "请用 ProcessQuery 查询本机 PID 1234 的进程名、CPU 和常驻内存。" },
	}]);
	assert.notEqual(notice.continue, true);
	assert.equal(await finish(), undefined, "duplicate turn end");
	await start();
	assert.ok(await finish("当前环境没有可用的本地命令或进程查询工具，无法读取 PID 1234 的进程名。"));
	await start();
	assert.ok(await finish("无法核对：当前可用工具只有网页检索类工具，没有本地进程查询工具", "length"));
	for (const question of ["请查询远程服务器的 PID 1234", "帮我确认 Docker 容器 PID 1234 的 CPU", "什么是 PID？", "帮我写进程查询工具", "分析这次代码提交"]) {
		await start(question);
		assert.equal(await finish(), undefined, question);
	}
	for (const reply of ["PID 1234 没有匹配的进程。", "请提供 PID。", "已查询到进程。"]) {
		await start();
		assert.equal(await finish(reply), undefined);
	}
	for (const previous of [
		{ role: "system", content: "", toolsRemoved: [tool] },
		{ role: "toolResult", toolName: "ProcessQuery", isError: true, content: [text("用户未批准此操作。")] },
		{ role: "toolResult", toolName: "ProcessQuery", isError: false, content: [text('{"matched":0,"processes":[]}')] },
		{ role: "toolResult", toolName: "bash", isError: true, content: [text("用户未批准此操作。")] },
	]) {
		await start(prompt, [previous]);
		assert.equal(await finish(), undefined);
	}
	await start();
	await root.write({ ProcessQuery: false });
	assert.equal(await finish(), undefined, "revoked before response");
	await start();
	assert.equal(await finish(), undefined, "disabled before prompt");
	await start(prompt, [], child);
	assert.equal(await finish(denial, "stop", child), undefined);
	assert.deepEqual(root.sent, []);
});

test("strict desktop controllers retain the process schema through short follow-ups without granting access", {
	skip: process.platform !== "darwin",
}, async t => {
	const host = new ToolHostServer({ handle: async () => assert.fail("declaring a tool must not run it") });
	await host.start();
	t.after(() => host.close());
	const registration = host.register("owner");
	const env = { PI_DESKTOP_HOST_URL: registration.url, PI_DESKTOP_HOST_TOKEN: registration.token };
	const owner = await fixture(env);
	const child = await fixture({ ...env, PI_DESKTOP_CHILD: "1" });
	t.after(owner.cleanup);
	t.after(child.cleanup);
	const branch: unknown[] = [];
	const start = async (provider: string, prompt: string, item = owner) => {
		await item.handlers.get("before_agent_start")!({ messageType: "user", prompt }, { model: { provider }, sessionManager: { getBranch: () => branch } });
		const hidden = item.definitions.get("ToolSearch")!.prepareLoadout?.({} as never)?.hiddenDeclarations ?? [];
		return item.active().filter(name => !hidden.includes(name));
	};
	for (const provider of ["desktop-chatgpt", "desktop-codex-cli"]) {
		await start(provider, "查看当前电脑为什么这么烫");
		const loaded = await owner.definitions.get("ToolSearch")!.execute("lookup", { query: "select:ProcessQuery" }, undefined, undefined, {} as never);
		branch.push({ type: "message", message: { role: "toolResult", toolName: "ToolSearch", isError: false, details: loaded.details } });
		for (const prompt of ["要", "继续", "再测一次"]) {
			const declared = await start(provider, prompt);
			assert.ok(declared.includes("ProcessQuery"), provider + ": " + prompt);
			assert.ok(!declared.includes("WorktreeCreate"));
		}
		assert.ok((await start("ordinary", "继续")).includes("ProcessQuery"), "provider switch preserves the selected branch");
		await owner.write({ ProcessQuery: false });
		assert.ok(!(await start(provider, "要")).includes("ProcessQuery"));
		await owner.write({});
		assert.ok((await start(provider, "要")).includes("ProcessQuery"));
		await child.write({ ProcessQuery: true });
		assert.ok(!(await start(provider, "要", child)).includes("ProcessQuery"));
		branch.length = 0;
		assert.ok(!(await start(provider, "要")).includes("ProcessQuery"), "rewind before discovery");
	}
});

test("all specialist declarations follow successful branch receipts, never stale grants or failed searches", async t => {
	const host = new ToolHostServer({ handle: async () => assert.fail("no host calls allowed") });
	await host.start();
	t.after(() => host.close());
	const reg = host.register("owner");
	const item = await fixture({ PI_DESKTOP_HOST_URL: reg.url, PI_DESKTOP_HOST_TOKEN: reg.token });
	t.after(item.cleanup);
	const search = item.definitions.get("ToolSearch")!;
	const lookup = async (query: string) => {
		const { details } = await search.execute("lookup", { query, max_results: 1 }, undefined, undefined, {} as never);
		assert.ok(details && typeof details === "object" && "matched" in details && Array.isArray(details.matched));
		return details.matched;
	};
	const visible = () => {
		const hidden = search.prepareLoadout?.({} as never)?.hiddenDeclarations ?? [];
		return deferredSpecialistTools.filter(name => item.active().includes(name) && !hidden.includes(name));
	};
	const start = async (messages: unknown[]) => item.handlers.get("before_agent_start")!({ messageType: "user", prompt: "继续" },
		{ sessionManager: { getBranch: () => messages.map(message => ({ type: "message", message })) } });
	const result = (matched: unknown, isError = false) => ({ role: "toolResult", toolName: "ToolSearch", details: { matched }, isError });
	await start([result(deferredSpecialistTools, true), result("Monitor"), result([null, "bash", "madeUp"]),
		{ role: "toolResult", toolName: "Monitor", isError: true }]);
	assert.deepEqual(visible(), []);
	const receipts = await Promise.all(deferredSpecialistTools.filter(name => item.active().includes(name)).map(async name => {
		const found = await lookup("select:" + name);
		assert.deepEqual(found, [name]);
		return result(found);
	}));
	await start(receipts);
	assert.deepEqual(visible(), deferredSpecialistTools.filter(name => item.active().includes(name)));
	await start([]);
	assert.deepEqual(visible(), []);
	assert.deepEqual((await lookup("worktree")).length, 1);
	const target = item.definitions.get("WorktreeList")!;
	assert.equal(await item.handlers.get("tool_call")!({ toolName: target.name }), undefined);
	await item.write({ WorktreeList: false });
	await assert.rejects(target.execute("revoked", {}, undefined, undefined, {} as never), /禁用/);
	assert.deepEqual(await lookup("select:WorktreeList"), []);
	await start(receipts);
	assert.ok(!item.active().includes(target.name));
	await item.write({});
	await start(receipts);
	assert.ok(visible().includes("WorktreeList"));
});
