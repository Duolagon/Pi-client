import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { PromptReceipts } from "../src/prompt-receipts.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const source = fileURLToPath(new URL("../src", import.meta.url));
const draft = (text: string) => ({ text, attachments: [] });

test("submission receipts coalesce retries, survive restarts and reject ambiguous replays", async t => {
	const fixture = await createCoreFixture();
	t.after(() => fixture.cleanup());
	const open = () => new PromptReceipts(fixture.dataDir, "primary");
	const receipts = open();
	let calls = 0;
	const send = async () => { calls++; return { disposition: "started" as const }; };
	const message = draft("sensitive-prompt-content");
	await Promise.all([receipts.submit("first", message, undefined, send), receipts.submit("first", message, undefined, send)]);
	assert.equal(await open().status("first"), "started");
	assert.equal((await open().submit("first", message, undefined, send)).disposition, "started");
	assert.equal(calls, 1);
	await assert.rejects(open().submit("first", draft("new"), undefined, send), /另一条/);
	await open().submit("intentional", message, undefined, send);
	assert.equal(calls, 2);
	await assert.rejects(receipts.submit("ambiguous", message, undefined, async () => {
		throw Object.assign(new Error("lost"), { name: "PiTransportError" });
	}), /尚未确认/);
	assert.equal(await open().status("ambiguous"), "unknown");
	await assert.rejects(receipts.submit("timeout", message, undefined, async () => {
		throw new Error("Pi 请求超时：prompt");
	}), /尚未确认/);
	assert.equal(await open().status("timeout"), "unknown");
	await assert.rejects(open().submit("timeout", message, undefined, send), /尚未确认/);
	await assert.rejects(open().submit("ambiguous", message, undefined, send), /尚未确认/);
	assert.equal(calls, 2);
	const file = (await readdir(fixture.dataDir)).find(name => name.startsWith("prompt-receipts-"))!;
	assert.doesNotMatch(await readFile(join(fixture.dataDir, file), "utf8"), /sensitive-prompt-content/);
});

test("a real Pi boundary delivers only reordered and edited drafts, exactly once", { timeout: 30000 }, async t => {
	const fixture = await createCoreFixture();
	await writeFile(join(fixture.agentDir, "extensions", "probe.js"),
		'export default pi => { pi.registerCommand("probe", { handler: async () => {} }); };');
	const options = { dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: join(source, "permission-extension.ts"), navigationExtension: join(source, "session-navigation-extension.ts"),
		toolControlExtension: join(source, "tool-control-extension.ts"), env: fixture.env, initialProject: fixture.project };
	let service = new DesktopService(options);
	t.after(async () => { await service.close(); await fixture.cleanup(); });
	const id = (await service.initialize()).active!.id;
	const waitFor = async (type: "approval" | "idle") => {
		for (let n = 0; n < 250; n++) {
			const snapshot = await service.snapshot();
			// Streaming can pause between queued prompts before the turn settles.
			if (type === "approval" ? snapshot.pendingUI.length :
				!snapshot.state?.isStreaming && !snapshot.activity?.[id] && !snapshot.turn?.active && snapshot.snapshotWarning !== "messages")
				return snapshot;
			await delay(25);
		}
		assert.fail("timed out waiting for " + type);
	};
	const send = (request: string, text: string, lane: "followUp" | "steer" = "followUp") =>
		service.sendComposerPrompt(id, draft(text), lane, request);
	await Promise.all([send("start", "deny-write"), send("start", "deny-write")]);
	const approval = (await waitFor("approval")).pendingUI[0];
	// A renderer still showing "send" omits a lane even when Pi is already
	// busy. Keep this draft editable like an explicit follow-up. A real slash
	// command must still execute immediately and never enter the draft queue.
	const fromIdle = () => service.sendComposerPrompt(id, draft("repeat"), undefined, "two");
	assert.equal((await fromIdle()).disposition, "queued");
	assert.equal((await fromIdle()).disposition, "queued");
	assert.equal((await service.sendComposerPrompt(id, draft(" /probe"), undefined, "slash")).disposition, "handled");
	await send("three", "repeat");
	await send("four", "remove");
	await send("five", "steer", "steer");
	const items = (await service.snapshot()).queuedPromptGroups!.items!;
	assert.equal(items.followUp.length, 3);
	const [first, second, removed] = items.followUp.map(item => item!.id);
	assert.notEqual(first, second);
	await service.actOnQueue(id, { action: "up", id: second });
	await service.actOnQueue(id, { action: "edit", id: second, text: "edited" });
	assert.deepEqual((await service.actOnQueue(id, { action: "withdraw", id: removed })).drafts, [draft("remove")]);
	assert.deepEqual((await service.snapshot()).queuedMessages, ["steer", "edited", "repeat"]);
	await service.respond({ type: "extension_ui_response", id: approval.id, confirmed: false }, id);
	const settled = await waitFor("idle");
	assert.deepEqual(settled.queuedMessages, []);
	const inputs = settled.messages.filter(message => message.role === "user").map(message =>
		typeof message.content === "string" ? message.content : message.content[0].type === "text" && message.content[0].text);
	assert.deepEqual(inputs, ["deny-write", "steer", "edited", "repeat"]);
	await assert.rejects(service.actOnQueue(id, { action: "withdraw", id: first }), /已交给引擎/);
	await send("next", "deny-write");
	await waitFor("approval");
	await send("pause", "recovered");
	await service.close();
	service = new DesktopService(options);
	const restored = await service.initialize();
	assert.equal(restored.queuedPromptGroups?.items?.followUp[0]?.paused, true);
	assert.equal(restored.state?.pendingMessageCount, 1);
	await assert.rejects(service.actOnQueue(id, "send"), /撤回核对/);
	assert.equal((await send("pause", "recovered")).disposition, "queued");
	assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, [draft("recovered")]);
});

for (const scenario of ["normal", "stopped", "path", "restart", "clear-timeout"] as const)
test(`a background wakeup winning the idle-to-send race receives the composer draft exactly once (${scenario})`, { timeout: 20000 }, async t => {
	const fixture = await createCoreFixture();
	const options = {
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: join(source, "permission-extension.ts"),
		navigationExtension: join(source, "session-navigation-extension.ts"),
		toolControlExtension: join(source, "tool-control-extension.ts"),
		env: fixture.env, initialProject: fixture.project,
	};
	let service = new DesktopService(options);
	t.after(async () => { await service.close(); await fixture.cleanup(); });
	const id = (await service.initialize()).active!.id;
	const { agent, controls } = (service as unknown as { runtimes: Map<string, {
		agent: { request(command: { type: string; message?: string }, signal?: AbortSignal): Promise<unknown> };
		controls: { command: string };
	}> }).runtimes.get(id)!;
	const wakeReady = Promise.withResolvers<void>();
	const draftReady = Promise.withResolvers<void>();
	const approval = Promise.withResolvers<string>();
	const settled = Promise.withResolvers<void>();
	service.subscribe(({ conversationId, event }) => {
		if (conversationId !== id) return;
		if (event.type === "extension_ui_request" && event.method === "confirm") approval.resolve(event.id);
		if (event.type === "agent_settled") settled.resolve();
	});
	const request = agent.request.bind(agent);
	const message = scenario === "path" ? "/tmp/project/README.md 请检查文档" : "sent from an idle composer";
	const payload = scenario === "stopped" || scenario === "restart" || scenario === "clear-timeout"
		? { text: message, attachments: [{ name: "note.txt", text: "file contents" }] } : draft(message);
	let requests = 0;
	let failedClear = false;
	// Both calls pass the host idle check. Let the notification start a real Pi
	// turn, parked on its approval, just before the user's RPC reaches Pi.
	t.mock.method(agent, "request", async (command: Parameters<typeof request>[0], signal?: AbortSignal) => {
		if (command.type === "clear_queue" && scenario === "clear-timeout" && !failedClear) {
			failedClear = true;
			throw new Error("Pi 请求超时：clear_queue");
		}
		if (command.type === "prompt" && command.message?.startsWith("/" + controls.command + " ")) {
			wakeReady.resolve();
			await draftReady.promise;
		} else if (command.type === "prompt" && command.message?.startsWith(message)) {
			requests++;
			draftReady.resolve();
			await approval.promise;
		}
		return request(command, signal);
	});
	const wake = service.deliverToConversation(id, {
		customType: "desktop_task_notification", content: "deny-write", details: {},
	});
	await wakeReady.promise;
	const send = () => service.sendComposerPrompt(id, payload, undefined, "idle-race");
	const [delivery, first, repeated] = await Promise.all([wake, send(), send()]);
	assert.equal(delivery, "sent");
	assert.equal(first.disposition, "queued");
	assert.equal(repeated.disposition, "queued");
	assert.equal(requests, 1);
	assert.deepEqual((await service.snapshot()).queuedPromptGroups?.followUp, [message]);
	if (scenario === "clear-timeout") {
		const held = draft("held while active");
		await service.sendComposerPrompt(id, held, "followUp", "held");
		await service.stopCurrentTurn(id, (await service.snapshot()).turn!.id);
		await settled.promise;
		assert.equal(failedClear, true);
		assert.deepEqual((await service.snapshot()).queuedMessages, [message, held.text]);
		await assert.rejects(service.sendComposerPrompt(id, draft("unrelated"), undefined, "blocked"), /撤回/);
		assert.equal(await service.deliverToConversation(id, {
			customType: "desktop_task_notification", content: "unrelated", details: {},
		}), "deferred");
		await assert.rejects(service.actOnQueue(id, "send"), /撤回/);
		assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, [payload, held]);
		const empty = await service.snapshot();
		assert.deepEqual(empty.queuedMessages, []);
		assert.equal(empty.messages.filter(m => m.role === "user").length, 0);
		return;
	}
	if (scenario === "stopped" || scenario === "restart") {
		if (scenario === "stopped") {
			await service.stopCurrentTurn(id, (await service.snapshot()).turn!.id);
			await settled.promise;
			const stopped = await service.snapshot();
			assert.deepEqual(stopped.queuedMessages, [message]);
			assert.equal(stopped.queuedPromptGroups?.items?.followUp[0]?.paused, true);
			await assert.rejects(service.actOnQueue(id, "send"), /撤回核对/);
			const nextTurn = Promise.withResolvers<void>();
			service.subscribe(({ conversationId, event }) => {
				if (conversationId === id && event.type === "agent_settled") nextTurn.resolve();
			});
			await service.sendComposerPrompt(id, draft("unrelated next turn"), undefined, "unrelated");
			await nextTurn.promise;
			const after = await service.snapshot();
			assert.deepEqual(after.queuedMessages, [message]);
			const users = after.messages.filter(m => m.role === "user");
			assert.equal(users.length, 1);
			assert.match(JSON.stringify(users[0].content), /unrelated next turn/);
		}
		await service.close();
		service = new DesktopService(options);
		const restored = await service.initialize();
		assert.deepEqual(restored.queuedMessages, [message]);
		assert.equal(restored.queuedPromptGroups?.items?.followUp[0]?.paused, true);
		assert.equal((await send()).disposition, "queued");
		await assert.rejects(service.actOnQueue(id, "send"), /撤回核对/);
		assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, [payload]);
		assert.equal((await service.snapshot()).messages.filter(m => m.role === "user").length, scenario === "stopped" ? 1 : 0);
		return;
	}
	await service.respond({ type: "extension_ui_response", id: await approval.promise, confirmed: false }, id);
	await settled.promise;
	const result = await service.snapshot();
	assert.deepEqual(result.queuedMessages, []);
	assert.equal(result.messages.filter(m => m.role === "user").length, 1);
	assert.equal(await service.promptStatus(id, "idle-race"), "queued");
	await service.close();
	service = new DesktopService(options);
	assert.deepEqual((await service.initialize()).queuedMessages, []);
	assert.equal((await send()).disposition, "queued");
	assert.equal((await service.snapshot()).messages.filter(m => m.role === "user").length, 1);
});
