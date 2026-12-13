import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { DesktopService } from "../src/backend.ts";
import { outputLimitNotice, summarizeTurn } from "../src/renderer/transcript-presentation.ts";
import * as turns from "../src/renderer/turn-state.ts";
import { transcript } from "../src/transcript.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const prompt = { role: "user" as const, content: "same prompt", timestamp: 1 };
function cut(manager: SessionManager, text?: string) {
	const reply = fauxAssistantMessage([fauxThinking("private"), fauxToolCall("write", { path: "hidden" }),
		...(text ? [{ type: "text" as const, text }] : [])], { stopReason: "length" });
	reply.usage = { ...reply.usage, output: 300, cost: { ...reply.usage.cost, total: 0.012 } };
	const id = manager.appendMessage(reply);
	manager.appendContextEdit(id, null);
	return { id, reply };
}

function session(manager: SessionManager) {
	return { entries: manager.getEntries(), leafId: manager.getLeafId() };
}

test("terminal length omission restores only public text on the selected branch and keeps native context intact", () => {
	const manager = SessionManager.inMemory();
	const first = manager.appendMessage(prompt);
	cut(manager, "wrong branch");
	manager.branch(first);
	const write = fauxAssistantMessage(fauxToolCall("write", { path: "file" }), { stopReason: "toolUse" });
	write.usage = { ...write.usage, output: 40, cost: { ...write.usage.cost, total: 0.001 } };
	const writeId = manager.appendMessage(write);
	manager.appendMessage({ role: "toolResult", toolName: "write", toolCallId: "1", content: [], isError: false, timestamp: 2 });
	const { id, reply } = cut(manager, "partial");
	const visible = manager.buildSessionContext().messages;
	assert.equal(visible.length, 3);
	const view = turns.displayTurnHistory(transcript(visible), session(manager));
	assert.deepEqual(view.ids, { 1: writeId, 3: id });
	const last = view.transcript.messages.at(-1);
	assert.ok(last?.role === "assistant");
	assert.deepEqual(last.content, [{ type: "text", text: "partial" }]);
	assert.match(outputLimitNotice(last)!.text, /回复不完整/);
	const usage = summarizeTurn([write, last]);
	assert.equal(usage.output, 340);
	assert.equal(usage.cost, 0.001 + 0.012);
	assert.deepEqual(visible, manager.buildSessionContext().messages);
	assert.equal(turns.displayTurnHistory(transcript([...visible, reply]), session(manager)).transcript.messages.length, 4);
	const liveReply = fauxAssistantMessage("new text");
	const live = transcript([...visible, { ...prompt, timestamp: 2 }], { assistant: liveReply, tools: {} });
	const during = turns.displayTurnHistory(live, session(manager), { running: true });
	assert.equal(during.transcript.streamingIndex, 5);
	assert.deepEqual(during.transcript.messages.slice(-3), [last, { ...prompt, timestamp: 2 }, liveReply]);
	assert.equal(during.ids[3], id);
	const next = manager.appendMessage(prompt);
	const blank = cut(manager);
	const later = turns.displayTurnHistory(transcript(manager.buildSessionContext().messages), session(manager));
	assert.deepEqual(later.entryIds, { 0: first, 4: next });
	assert.deepEqual(later.ids, { 1: writeId, 3: id, 5: blank.id });
	const empty = later.transcript.messages.at(-1);
	assert.ok(empty?.role === "assistant");
	assert.deepEqual(empty.content, []);
	assert.match(outputLimitNotice(empty)!.text, /尚未生成正文/);
});

test("compaction followed by a retry keeps the earlier length charge without repeating the body", () => {
	const manager = SessionManager.inMemory();
	const first = manager.appendMessage(prompt);
	cut(manager, "omit");
	manager.appendCompaction("summary", first, 600);
	const success = fauxAssistantMessage("replacement");
	manager.appendMessage(success);
	const visible = manager.buildSessionContext().messages;
	const view = turns.displayTurnHistory(transcript(visible), session(manager));
	assert.deepEqual(view.transcript.messages, visible);
	assert.equal(view.retryUsage.get(2)?.[0].usage.output, 300);
});

test("an explicitly replaced length message stays replaced, including its review anchor", () => {
	const manager = SessionManager.inMemory();
	manager.appendMessage(prompt);
	const { id } = cut(manager, "original");
	manager.appendContextEdit(id, { content: "visible replacement" });
	const visible = manager.buildSessionContext().messages;
	const view = turns.displayTurnHistory(transcript(visible), session(manager));
	assert.deepEqual(view.transcript.messages, visible);
	assert.equal(view.ids[1], id);
	assert.equal(view.retryUsage.size, 0);
	manager.appendContextEdit(id, null);
	const removed = manager.buildSessionContext().messages;
	assert.deepEqual(turns.displayTurnHistory(transcript(removed), session(manager)).transcript.messages, [prompt]);
});

test("a later turn deleting a previous fragment cannot restore it or move its charge to a new user", () => {
	const manager = SessionManager.inMemory();
	manager.appendMessage(prompt);
	const old = manager.appendMessage(fauxAssistantMessage("removed", { stopReason: "length" }));
	manager.appendMessage(prompt);
	manager.appendContextEdit(old, null);
	const success = fauxAssistantMessage("latest");
	manager.appendMessage(success);
	const visible = manager.buildSessionContext().messages;
	const view = turns.displayTurnHistory(transcript(visible), session(manager));
	assert.deepEqual(view.transcript.messages, [prompt, prompt, success]);
	assert.equal(view.retryUsage.size, 0);
});

test("a replacement reply suppresses all truncated bodies and is charged once for each attempt", () => {
	const manager = SessionManager.inMemory();
	manager.appendMessage(prompt);
	cut(manager, "partial");
	cut(manager, "partial two");
	const success = fauxAssistantMessage("done");
	const id = manager.appendMessage(success);
	const visible = manager.buildSessionContext().messages;
	const view = turns.assistantHistory(visible, session(manager));
	assert.deepEqual(view.ids, { 1: id });
	assert.equal(summarizeTurn([success], () => view.retryUsage.get(1)).output, 600 + success.usage.output);
	assert.deepEqual(turns.displayTurnHistory(transcript(visible), session(manager)).transcript.messages, [prompt, success]);
});

test("Pi RPC writes a file, omits the length reply without retry, and records why review was skipped", { timeout: 25000 }, async t => {
	const fixture = await createCoreFixture();
	let active: DesktopService | undefined;
	t.after(async () => { await active?.close(); await fixture.cleanup(); });
	await promisify(execFile)("git", ["init", "-q", fixture.project], {
		env: { ...fixture.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
	});
	const extensions = join(fixture.agentDir, "extensions");
	await cp(join(import.meta.dirname, "fixtures/helpers"), join(extensions, "helpers"), { recursive: true });
	await cp(join(import.meta.dirname, "fixtures/ui-provider.js"), join(extensions, "faux-provider.js"));
	await writeFile(join(fixture.agentDir, "settings.json"), JSON.stringify({
		defaultProvider: "desktop-demo", defaultModel: "desktop-demo-1", thinkingLevel: "off",
		retry: { enabled: false }, compaction: { enabled: true, keepRecentTokens: 1 },
	}));
	const options = { dataDir: fixture.dataDir, initialProject: fixture.project, executable: process.execPath,
		entry: fixture.entry, permissionExtension: join(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root } };
	const service = new DesktopService(options);
	active = service;
	const initial = await service.initialize();
	assert.equal(initial.engineStatus, "ready", initial.engineError);
	const id = initial.active!.id;
	await service.setProjectTrust({ project: fixture.project, decision: "trusted" });
	await service.setConversationPermission(id, "acceptEdits");
	await service.saveSettings({ permission: "ask", theme: "light", werewolfEnabled: true });
	await service.setWerewolfEnabled(id, true);
	const settled = Promise.withResolvers<void>();
	const unsubscribe = service.subscribe(({ event }) => {
		if (event.type === "agent_settled") settled.resolve();
		if (event.type === "desktop_error") settled.reject(new Error(event.message));
	});
	await service.command({ type: "prompt", message: "写入后恢复截断验证" }, id);
	await settled.promise;
	unsubscribe();
	assert.equal(await readFile(join(fixture.project, "truncated.txt"), "utf8"), "partial\n");
	const entries = await service.sessionEntries({ conversationId: id });
	const last = entries.entries.findLast(e => e.type === "message" && e.message.role === "assistant");
	assert.ok(last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "length");
	assert.ok(entries.entries.some(e => e.type === "context_edit" && e.targetId === last.id && e.replacement === null));
	const [checkpoint] = await service.listCheckpoints(id);
	assert.ok(checkpoint.userEntryId && checkpoint.changes.some(file => file.path === "truncated.txt"));
	const reviews = (await service.werewolfState(id)).reviews;
	assert.equal(reviews.length, 1);
	assert.equal(reviews[0].replyEntryId, last.id);
	assert.equal(reviews[0].status, "unverified");
	assert.match(reviews[0].error ?? "", /输出上限/);
	assert.equal(reviews[0].costUsd ?? 0, 0);
	const snapshot = await service.snapshot();
	const view = turns.displayTurnHistory(transcript(snapshot.messages), entries);
	assert.equal(view.ids[view.transcript.messages.length - 1], last.id);
	await service.close();
	const restarted = new DesktopService(options);
	active = restarted;
	const after = await restarted.initialize();
	const reopened = turns.displayTurnHistory(transcript(after.messages), await restarted.sessionEntries({ conversationId: id }));
	assert.deepEqual(reopened.transcript.messages, view.transcript.messages);
	assert.equal((await restarted.werewolfState(id)).reviews.length, 1);
	const settings = { permission: after.settings.permission, theme: after.settings.theme };
	await restarted.saveSettings({ ...settings, werewolfEnabled: false });
	assert.equal((await restarted.werewolfState(id)).reviews.length, 0);
	await restarted.saveSettings({ ...settings, werewolfEnabled: true });
	assert.equal((await restarted.werewolfState(id)).reviews[0].id, reviews[0].id);
});
