import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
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
	await send("two", "repeat");
	await send("two", "repeat");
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
