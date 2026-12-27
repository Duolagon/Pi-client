import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { draftPrompt, restoreComposerDraft } from "../src/composer-draft.ts";
import { tagComposerPrompt } from "../src/composer-envelope.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";
import { RpcHarness } from "./fixtures/rpc-harness.ts";

test("Pi persists delivery identities through transformed, identical and nested inputs without exposing them to hooks or the model", { timeout: 30000 }, async t => {
	const f = await createCoreFixture();
	const token = randomBytes(32).toString("hex");
	const hooks = join(f.root, "hooks");
	const calls = join(f.root, "model");
	const payload = { text: "same", attachments: [] };
	const direct = { text: "start", attachments: [{ name: "data.txt", text: "body" }] };
	const [start, one, two, three] = Array.from({ length: 4 }, () => randomUUID());
	await writeFile(join(f.agentDir, "extensions", "hooks.js"), `
		import { appendFileSync } from "node:fs";
		const record = (value) => appendFileSync(${JSON.stringify(hooks)}, JSON.stringify(value) + "\\n");
		export default function(pi) {
			pi.on("input", e => {
				record(["input", e.text]);
				if (e.text === "same") return { action: "transform", text: "rewritten" };
			});
			pi.on("before_agent_start", async (e, ctx) => {
				record(["before", e.prompt]);
				if (!e.prompt?.startsWith("start")) return;
				pi.sendUserMessage("internal", { deliverAs: "followUp" });
				await ctx.ui.confirm("wait", "queue now");
			});
			pi.on("message_end", ({message}) => {
				if (message.role !== "user") return;
				record(["end", message]);
				return { message: { role: "user", content: message.content, timestamp: message.timestamp } };
			});
			pi.on("context", e => record(["context", e.messages.filter(m => m.role === "user")]));
		}`);
	const options = {
		executable: process.execPath, entry: f.entry, cwd: f.project,
		args: ["--extension", fileURLToPath(new URL("../src/session-navigation-extension.ts", import.meta.url))],
		env: { ...f.env, PI_DESKTOP_TEST_LLM_LOG: calls, PI_DESKTOP_NAVIGATION_DIR: f.root, PI_DESKTOP_NAVIGATION_TOKEN: token,
			PI_DESKTOP_NAVIGATION_COMMAND: "desktop-navigate-" + randomBytes(16).toString("hex") },
		onEvent: () => {},
	};
	const harness = new RpcHarness(options);
	t.after(async () => { await harness.stop(); await f.cleanup(); });
	const message = tagComposerPrompt(draftPrompt(direct).message, direct, token, start);
	const pending = harness.request({ type: "prompt", message });
	const approval = await harness.waitFor("extension_ui_request");
	assert.equal(approval.method, "confirm");
	assert.equal(await readFile(join(f.root, "delivery-ready"), "utf8"), "v1");
	for (const [type, id] of [["follow_up", one], ["steer", two], ["prompt", three]] as const) {
		const text = tagComposerPrompt(payload.text, payload, token, id);
		const result = await harness.request<{ disposition: string }>(type === "prompt"
			? { type, message: text, streamingBehavior: "followUp" } : { type, message: text });
		assert.equal(result.disposition, "queued");
	}
	await assert.rejects(harness.request({ type: "follow_up", message: tagComposerPrompt(payload.text, payload, token, one) }), /已接收/);
	await harness.process.respond({ type: "extension_ui_response", id: approval.id, confirmed: true });
	await pending;
	await harness.waitFor("agent_settled");
	const { sessionFile } = await harness.request<{ sessionFile: string }>({ type: "get_state" });
	const users = (await readFile(sessionFile, "utf8")).trim().split("\n").map(line => JSON.parse(line))
		.filter(entry => entry.type === "message" && entry.message.role === "user").map(entry => entry.message);
	assert.deepEqual(users.map(m => m.desktopDeliveryId), [start, two, undefined, one, three]);
	assert.deepEqual(restoreComposerDraft(users[0]), direct);
	assert.ok(users.slice(1).every(m => !("desktopDraft" in m)));
	assert.deepEqual(users.slice(1).map(m => m.content[0].text), ["rewritten", "internal", "rewritten", "rewritten"]);
	// A new engine sees persisted private fields in history. Context projection
	// must remove those fields before any downstream provider or extension.
	await harness.stop();
	const reopened = new RpcHarness({ ...options, args: [...options.args, "--session", sessionFile] });
	try {
		await assert.rejects(reopened.request({ type: "prompt", message: tagComposerPrompt(payload.text, payload, token, two) }), /已接收/);
		const replay = tagComposerPrompt("retry", { text: "retry", attachments: [] }, token, randomUUID());
		await assert.rejects(reopened.request({ type: "prompt", message: "changed " + replay }), /Invalid desktop delivery/);
		await reopened.request({ type: "prompt", message: "after restart" });
		await reopened.waitFor("agent_settled");
	} finally { await reopened.stop(); }
	const observed = (await readFile(hooks, "utf8")) + (await readFile(calls, "utf8"));
	assert.match(observed, /context/);
	assert.match(observed, /call "rewritten"/);
	assert.match(observed, /call "after restart"/);
	assert.doesNotMatch(observed, /pi-desktop-|desktopDraft|desktopDeliveryId/);
	for (const id of [start, one, two, three]) assert.ok(!observed.includes(id));
});
