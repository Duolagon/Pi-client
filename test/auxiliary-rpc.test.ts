import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { DesktopService } from "../src/backend.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

/** Exercise the real Pi RPC worker and desktop permission extension against loopback only. */
async function setup(t: TestContext, promptTokens = 11) {
	const fixture = await createCoreFixture();
	const requests: { messages: unknown[]; max_tokens?: number; max_completion_tokens?: number; tools?: unknown[] }[] = [];
	const pending = Promise.withResolvers<void>();
	let checks = 0;
	const server = createServer(async (request, response) => {
		if (request.url === "/user/balance") {
			checks++;
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
				is_available: true, balance_infos: [{ currency: "CNY", total_balance: "5.00" }],
			}));
			return;
		}
		let body = "";
		for await (const chunk of request) body += String(chunk);
		requests.push(JSON.parse(body));
		if (body.includes("TEST_PAUSE")) {
			pending.resolve();
			return;
		}
		const cut = body.includes("TEST_LENGTH") || body.includes("Conventional Commit");
		const delta = body.includes("TEST_BLANK") ? { reasoning_content: "private" } : { content: cut ? "partial" : "complete" };
		response.writeHead(200, { "content-type": "text/event-stream" });
		for (const chunk of [
			{ choices: [{ index: 0, delta }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: cut ? "length" : "stop" }],
				usage: { prompt_tokens: promptTokens, completion_tokens: 7 } },
		]) response.write(`data: ${JSON.stringify({ id: "local-" + requests.length, ...chunk })}\n\n`);
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((done, fail) => {
		server.once("error", error => { void fixture.cleanup().finally(() => fail(error)); });
		server.listen(0, "127.0.0.1", done);
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const origin = "http://127.0.0.1:" + address.port;
	const service = new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		historyEntry: resolve(import.meta.dirname, "../src/session-history-entry.ts"),
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root }, initialProject: fixture.project,
		providerBaseUrls: { deepseek: origin }, balanceOrigin: origin,
		encrypt: value => Buffer.from(value).toString("base64"), decrypt: value => Buffer.from(value, "base64").toString(),
	});
	let closing: Promise<void> | undefined;
	const close = () => closing ??= service.close();
	t.after(async () => {
		try {
			await close();
		} finally {
			server.closeAllConnections();
			server.close();
			await fixture.cleanup();
		}
	});
	const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: fixture.project,
		env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
	await git("init", "-q");
	await git("add", "--", "seed.txt");
	await service.initialize();
	const { active } = await service.saveSettings({ permission: "ask", theme: "light", provider: "deepseek", apiKey: "fixture-only" });
	assert.ok(active);
	await service.setWerewolfEnabled(active.id, false);
	return { service, requests, id: active.id, checks: () => checks, pending: pending.promise, close, dataDir: fixture.dataDir };
}

test("a side question submitted during a switch stays with the original session", { timeout: 30000 }, async t => {
	const { service, requests, id } = await setup(t);
	const settled = Promise.withResolvers<void>();
	const unsubscribe = service.subscribe(({ event }) => { if (event.type === "agent_settled") settled.resolve(); });
	await service.command({ type: "prompt", message: "original history" }, id);
	await settled.promise;
	unsubscribe();
	const switching = service.newConversation();
	const answer = service.askBtw("question from original");
	const next = await switching;
	assert.notEqual(next.active?.id, id);
	assert.equal((await answer).answer, "complete");
	assert.match(JSON.stringify(requests.at(-1)?.messages), /original history/);
	const snapshot = await service.snapshot();
	assert.equal(snapshot.messages.length, 0);
	assert.equal(snapshot.auxiliaryCosts?.btw ?? 0, 0);
	assert.ok(((await service.usageStats()).auxiliaryCosts?.btw ?? 0) > 0);
});

test("cutoff, empty and fallback answers retain their usage without exposing hidden text", { timeout: 30000 }, async t => {
	const { service, requests, id } = await setup(t);
	const blank = await service.askBtw("TEST_BLANK TEST_LENGTH", id);
	assert.equal(blank.truncated, true);
	assert.equal(blank.answer, "");
	const partial = await service.askBtw("TEST_LENGTH", id);
	assert.equal(partial.answer, "partial");
	assert.equal(partial.truncated, true);
	await assert.rejects(service.askBtw("TEST_BLANK", id), /有效回复|正文/);
	const draft = await service.draftCommitMessage(id);
	assert.equal(draft.source, "fallback");
	assert.doesNotMatch(draft.message, /partial/);
	assert.equal(requests.length, 4);
	for (const body of requests) {
		assert.equal(body.max_tokens ?? body.max_completion_tokens, 4096);
		assert.equal(body.tools?.length ?? 0, 0);
	}
	const stats = await service.usageStats();
	assert.equal(stats.totals.messages, 4);
	assert.equal(stats.totals.tokens, 72);
	assert.ok(stats.totals.cost > 0);
	assert.ok(stats.auxiliaryCosts);
	assert.ok(stats.auxiliaryCosts.btw > 0 && stats.auxiliaryCosts.commit > 0);
	assert.ok(Math.abs(stats.auxiliaryCosts.btw + stats.auxiliaryCosts.commit - stats.totals.cost) < 1e-12);
	const snapshot = await service.snapshot();
	assert.equal(snapshot.messages.length, 0);
	assert.deepEqual(snapshot.auxiliaryCosts, stats.auxiliaryCosts);
});

test("a low balance rejects both auxiliary inputs without waiting for settlement or calling the model", { timeout: 20000 }, async t => {
	const { service, requests, id, checks } = await setup(t);
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: 5 });
	await assert.rejects(service.askBtw("blocked", id), /已到底线/);
	await assert.rejects(service.draftCommitMessage(id), /已到底线/);
	assert.equal(checks(), 2);
	assert.equal(requests.length, 0);
	assert.equal((await service.usageStats()).totals.tokens, 0);
});

test("closing the desktop interrupts a pending side question", { timeout: 20000 }, async t => {
	const { service, id, pending, close } = await setup(t);
	const question = service.askBtw("TEST_PAUSE", id);
	await Promise.race([pending, question]);
	await assert.rejects(service.removeConversation(id), /侧问/);
	const interrupted = assert.rejects(question);
	await close();
	await interrupted;
});

test("previous side and commit usage together prevent further requests above a session cap", { timeout: 20000 }, async t => {
	const { service, requests, id } = await setup(t, 20000);
	await service.askBtw("first", id);
	await service.draftCommitMessage(id);
	const costs = (await service.snapshot()).auxiliaryCosts;
	assert.ok(costs && costs.btw > 0 && costs.commit > 0);
	assert.ok(Math.max(costs.btw, costs.commit) < 0.01 && costs.btw + costs.commit > 0.01);
	await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
	await assert.rejects(service.askBtw("blocked", id), /费用额度/);
	await assert.rejects(service.draftCommitMessage(id), /费用额度/);
	assert.equal(requests.length, 2);
});

test("a charge write failure is surfaced even on a fallback commit draft", { timeout: 20000 }, async t => {
	const { service, requests, id, dataDir } = await setup(t);
	await writeFile(resolve(dataDir, "commit"), "unwritable ledger directory");
	await assert.rejects(service.draftCommitMessage(id), /用量记录失败/);
	assert.equal(requests.length, 1);
});
