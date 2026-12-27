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
async function setup(t: TestContext, promptTokens = 11, options: {
	auto?: boolean;
	respond?: (request: number) => { length?: boolean; tokens?: number; output?: number };
	balance?: (checks: number) => string;
	waitForBalance?: (checks: number) => Promise<void>;
	readFirst?: boolean;
	readCount?: number;
	retryFirst?: boolean;
	agentRetry?: boolean;
	finalText?: string;
} = {}) {
	const fixture = await createCoreFixture();
	await writeFile(resolve(fixture.agentDir, "settings.json"), JSON.stringify({
		defaultProvider: "desktop-test", defaultModel: "desktop-test-1",
		retry: options.agentRetry ? { enabled: true, baseDelayMs: 10000, maxRetries: 2, provider: { maxRetries: 0 } }
			: { enabled: false, ...(options.retryFirst ? { provider: { maxRetries: 1 } } : {}) },
		compaction: { enabled: !!options.auto, keepRecentTokens: 1, ...(options.auto ? { reserveTokens: 999700 } : {}) },
	}));
	const requests: { messages: unknown[]; max_tokens?: number; max_completion_tokens?: number; tools?: unknown[] }[] = [];
	const pending = Promise.withResolvers<void>();
	let checks = 0;
	const server = createServer(async (request, response) => {
		if (request.url === "/user/balance") {
			const attempt = ++checks;
			await options.waitForBalance?.(attempt);
			response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
				is_available: true, balance_infos: [{ currency: "CNY", total_balance: options.balance?.(checks) ?? "5.00" }],
			}));
			return;
		}
		let body = "";
		for await (const chunk of request) body += String(chunk);
		requests.push(JSON.parse(body));
		if (options.agentRetry && requests.length === 1) {
			response.writeHead(503, { "content-type": "application/json" });
			response.end(JSON.stringify({ error: { message: "503 Service Unavailable", type: "server_error" } }));
			return;
		}
		if (options.retryFirst && requests.length === 1) {
			response.writeHead(429, { "content-type": "application/json", "retry-after": "0.1", "x-private": "hidden-header" });
			response.end(JSON.stringify({ error: { message: "rate limited", type: "rate_limit_error" } }));
			return;
		}
		if (body.includes("TEST_PAUSE")) {
			pending.resolve();
			return;
		}
		const reply = options.respond?.(requests.length);
		const cut = reply?.length || body.includes("TEST_LENGTH") || body.includes("Conventional Commit");
		const read = requests.length <= (options.readCount ?? (options.readFirst ? 1 : 0));
		const delta = read ? { tool_calls: [{ index: 0, id: "read" + requests.length, type: "function",
			function: { name: "read", arguments: JSON.stringify({ path: "seed.txt" }) } }] } : body.includes("TEST_BLANK") ? { reasoning_content: "private" } : { content: cut ? "partial" : options.finalText ?? "complete" };
		response.writeHead(200, { "content-type": "text/event-stream" });
		for (const chunk of [
			{ choices: [{ index: 0, delta }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: read ? "tool_calls" : cut ? "length" : "stop" }],
				usage: { prompt_tokens: reply?.tokens ?? promptTokens, completion_tokens: reply?.output ?? 7 } },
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
	const serviceOptions = {
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		historyEntry: resolve(import.meta.dirname, "../src/session-history-entry.ts"),
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root }, initialProject: fixture.project,
		providerBaseUrls: { deepseek: origin }, balanceOrigin: origin,
		encrypt: (value: string) => Buffer.from(value).toString("base64"), decrypt: (value: string) => Buffer.from(value, "base64").toString(),
	};
	let service = new DesktopService(serviceOptions);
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
	return {
		service, requests, git, project: fixture.project, id: active.id, checks: () => checks, pending: pending.promise, close, dataDir: fixture.dataDir,
		async restart() {
			await close();
			closing = undefined;
			service = new DesktopService({ ...serviceOptions, initialProject: undefined });
			assert.equal((await service.initialize()).active?.id, active.id);
			return service;
		},
	};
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

test("a side-only conversation exposes its own /cost tokens and fee after restart", { timeout: 30000 }, async t => {
	const { service, requests, id, restart } = await setup(t, 443);
	await service.askBtw("standalone question", id);
	const expected = (await service.usageStats()).totals;
	assert.equal(expected.tokens, 450);
	assert.ok(expected.cost > 0);
	for (const snapshot of [await service.snapshot(), await (await restart()).snapshot()]) {
		assert.equal(snapshot.messages.length, 0);
		assert.equal(snapshot.auxiliaryCosts?.btw, expected.cost);
		assert.deepEqual(snapshot.auxiliaryCosts?.tokens, { input: 443, output: 7, cacheRead: 0, cacheWrite: 0, total: 450 });
	}
	assert.equal(requests.length, 1);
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
	const batch = await service.removeConversations([id]);
	assert.deepEqual(batch.removed, []);
	assert.match(batch.skipped[0].reason, /侧问/);
	assert.equal(batch.snapshot.active?.id, id);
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

async function prompt(service: DesktopService, id: string, message: string) {
	const settled = Promise.withResolvers<void>();
	const off = service.subscribe(({ conversationId, event }) => {
		if (conversationId === id && event.type === "agent_settled") settled.resolve();
	});
	try {
		const result = await service.command({ type: "prompt", message }, id);
		assert.notEqual((result as { disposition?: string })?.disposition, "handled");
		await settled.promise;
	} finally {
		off();
	}
}

test("a retry countdown survives refresh, rejects stale clicks and cancels just this wait", { timeout: 30000 }, async t => {
	const { service, id, requests } = await setup(t, 11, { agentRetry: true });
	const started = Promise.withResolvers<string>();
	const off = service.subscribe(({ conversationId, event, retryWait }) => {
		if (conversationId === id && event.type === "auto_retry_start" && retryWait) started.resolve(retryWait.id);
	});
	try {
		const run = prompt(service, id, "simulate a transient server error");
		const waitId = await Promise.race([started.promise, run.then(() => { throw new Error("retry did not start"); })]);
		const snapshot = await service.snapshot();
		assert.equal(snapshot.retryWait?.id, waitId);
		assert.ok(snapshot.retryWait!.until > Date.now());
		await assert.rejects(service.command({ type: "abort_retry", waitId: "stale" }, id), /已经结束/);
		await service.command({ type: "abort_retry", waitId }, id);
		await run;
		assert.equal(requests.length, 1);
		assert.equal((await service.snapshot()).retryWait, undefined);
		await prompt(service, id, "new input");
		assert.equal(requests.length, 2);
	} finally { off(); }
});

test("RPC observes provider retries without forwarding headers, prompts or charging twice", { timeout: 30000 }, async t => {
	const { service, id, requests, restart } = await setup(t, 11, { retryFirst: true });
	const leaked: unknown[] = [];
	const off = service.subscribe(({ event }) => {
		if (event.type === "extension_ui_request" && event.method === "setStatus") leaked.push(event);
	});
	await prompt(service, id, "private test input");
	off();
	const snapshot = await service.snapshot();
	assert.equal(requests.length, 2);
	assert.deepEqual(leaked, []);
	assert.equal(snapshot.recentRequests?.length, 1);
	const sample = snapshot.recentRequests![0];
	assert.deepEqual(sample.statuses, [429, 200]);
	assert.equal(sample.responseCount, 2);
	assert.equal(sample.outcome, "stop");
	assert.ok(sample.firstDeltaMs !== undefined && sample.elapsedMs >= sample.firstDeltaMs);
	assert.equal(sample.tokens?.input, 11);
	assert.equal(sample.tokens?.output, 7);
	assert.ok(sample.estimatedCostUsd && sample.estimatedCostUsd > 0);
	assert.equal(sample.estimatedCostUsd, snapshot.stats?.cost);
	assert.equal(snapshot.stats?.tokens.total, 18);
	assert.doesNotMatch(JSON.stringify(sample), /hidden-header|private test input|fixture-only|complete/);
	assert.equal((await (await restart()).snapshot()).recentRequests, undefined);
});

test("virtual routes enforce the physical provider's floor and do not touch the next direct summary", { timeout: 45000 }, async t => {
	const { service, requests, id, checks } = await setup(t, 40_000);
	const modelRouting = { explore: { provider: "desktop-deepseek", id: "deepseek-flash" } };
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: 5, modelRouting, autoRoute: true });
	await service.command({ type: "set_model", provider: "desktop-test", modelId: "desktop-test-1" }, id);
	await prompt(service, id, "查找项目入口");
	assert.ok(checks() > 0);
	assert.equal(requests.length, 0, "the selected router may not bypass the dispatched provider's balance check");
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: null });
	await prompt(service, id, "查找项目入口");
	assert.equal(requests.length, 1);
	assert.equal((await service.snapshot()).state?.model?.id, "desktop-test-1");
	await service.command({ type: "compact" }, id);
	assert.equal(requests.length, 1, "a manual summary must use the selected main model");
});

test("manual compaction cannot bypass a balance floor or a lowered session limit", { timeout: 45000 }, async t => {
	const { service, requests, id, checks } = await setup(t, 40_000);
	await prompt(service, id, "seed");
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: 5 });
	await assert.rejects(service.command({ type: "compact" }, id), /底线/);
	assert.ok(checks() > 0);
	assert.equal(requests.length, 1);
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: null, maxCostUsd: 0.01 });
	await assert.rejects(service.command({ type: "compact" }, id), /费用/);
	assert.equal(requests.length, 1);
});

// Reproduce both truncated summary shapes using only token counts, with
// synthetic prompts and a loopback provider. Neither run may append a summary.
for (const scenario of [
	{ name: "single", turns: 1, receipts: [[245, 1]], expected: 246 },
	{ name: "split", turns: 2, receipts: [[329, 215], [241, 1]], expected: 786 },
]) {
	test(`a failed ${scenario.name} summary keeps every receipt once through restart and retry`, { timeout: 45000 }, async t => {
		const { service, requests, id, restart } = await setup(t, 11, { respond: n => {
			const index = n - scenario.turns - 1;
			const [tokens, output] = scenario.receipts[index] ?? [];
			return { tokens, output, length: index === scenario.receipts.length - 1 };
		} });
		for (let i = 0; i < scenario.turns; i++) await prompt(service, id, "seed " + i);
		const before = (await service.usageStats()).totals.tokens;
		await assert.rejects(service.command({ type: "compact" }, id), /摘要达到输出上限/);
		assert.equal(requests.length, scenario.turns + scenario.receipts.length);
		const verify = async (host: DesktopService, retried = false) => {
			const stats = await host.command({ type: "get_session_stats" }, id) as { tokens: { total: number }; cost: number };
			const totals = (await host.usageStats()).totals;
			assert.equal(stats.tokens.total - before, scenario.expected + (retried ? 18 * scenario.receipts.length : 0));
			assert.equal(totals.tokens, stats.tokens.total);
			assert.ok(stats.cost > 0 && Math.abs(stats.cost - totals.cost) < 1e-12);
			assert.equal(totals.messages, scenario.turns);
			const { entries } = await host.command({ type: "get_entries" }, id) as { entries: { type: string; kind?: string }[] };
			assert.equal(entries.filter(e => e.type === "compaction").length, retried ? 1 : 0);
			assert.equal(entries.filter(e => e.type === "usage" && e.kind === "desktop_summary").length,
				scenario.receipts.length * (retried ? 2 : 1));
		};
		await verify(service);
		const next = await restart();
		await verify(next);
		await next.command({ type: "compact" }, id);
		assert.equal(requests.length, scenario.turns + 2 * scenario.receipts.length);
		await verify(next, true);
	});
}

test("a first summary that consumes the budget blocks the second request", { timeout: 45000 }, async t => {
	const { service, requests, id } = await setup(t, 11, { respond: n => ({ tokens: n === 3 ? 40_000 : 11 }) });
	await prompt(service, id, "first");
	await prompt(service, id, "second");
	await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
	await assert.rejects(service.command({ type: "compact" }, id), /费用/);
	assert.equal(requests.length, 3);
	assert.equal((await service.usageStats()).totals.tokens, 40_043);
	await assert.rejects(service.askBtw("blocked", id), /费用额度/);
});

test("automatic compaction checks balance again at the threshold", { timeout: 45000 }, async t => {
	const { service, requests, id, checks } = await setup(t, 500, {
		auto: true, balance: n => n <= 2 ? "10.00" : "4.00",
	});
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: 5 });
	await prompt(service, id, "threshold");
	assert.equal(requests.length, 1);
	assert.ok(checks() >= 3);
	assert.equal((await service.usageStats()).totals.tokens, 507);
});

test("a balance change between summary requests stops the split and keeps its first receipt", { timeout: 45000 }, async t => {
	const { service, requests, id, checks } = await setup(t, 11, { balance: n => n === 1 ? "6.00" : "4.00" });
	await prompt(service, id, "first");
	await prompt(service, id, "second");
	await service.saveSettings({ permission: "ask", theme: "light", minBalance: 5 });
	await assert.rejects(service.command({ type: "compact" }, id), /已到底线/);
	assert.equal(checks(), 2);
	assert.equal(requests.length, 3);
	assert.equal((await service.usageStats()).totals.tokens, 54);
});

test("successful automatic compaction records one separate receipt and no extra reply", { timeout: 45000 }, async t => {
	const { service, requests, id } = await setup(t, 500, { auto: true });
	await prompt(service, id, "threshold");
	assert.equal(requests.length, 2);
	const totals = (await service.usageStats()).totals;
	assert.equal(totals.tokens, 1014);
	assert.equal(totals.messages, 1);
});

for (const second of ["main", "side"] as const) {
	test("a waiting side question cannot spend after settlement of " + second, { timeout: 30000 }, async t => {
		const pending = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const { service, requests, id } = await setup(t, 40_000, {
			waitForBalance: async n => {
				if (n !== 1) return;
				pending.resolve();
				await release.promise;
			},
		});
		await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01, minBalance: 1 });
		const waiting = service.askBtw("waiting", id);
		try {
			await Promise.race([pending.promise, waiting]);
			if (second === "main") await prompt(service, id, "fast");
			else await service.askBtw("fast", id);
			assert.equal(requests.length, 1);
			assert.ok((await service.usageStats()).totals.cost > 0.01);
		} finally {
			release.resolve();
		}
		await assert.rejects(waiting, /费用额度/);
		assert.equal(requests.length, 1, "already over budget when the delayed balance lookup finished");
		assert.equal((await service.usageStats()).totals.tokens, 40007);
	});
}

test("goal-only cap stops between two requests of a single tool loop", { timeout: 30000 }, async t => {
	const { service, requests, id } = await setup(t, 40_000, { readFirst: true });
	const done = Promise.withResolvers<void>();
	const off = service.subscribe(({ event }) => { if (event.type === "agent_settled") done.resolve(); });
	t.after(off);
	await service.startGoal(id, { objective: "read seed", maxTurns: 1, maxCostUsd: 0.01 });
	await done.promise;
	const result = await service.snapshot();
	assert.equal(requests.length, 1);
	assert.equal(result.active?.goal?.status, "max_cost");
	assert.ok((result.stats?.cost ?? 0) > 0.01);
	assert.ok(!result.messages.some(m => m.role === "toolResult" && !m.isError), "the overshooting response cannot execute its read");
	await prompt(service, id, "ordinary prompt");
	assert.equal(requests.length, 2, "goal-only cap must not leak into later ordinary prompts");
});

for (const shared of [false, true]) {
	test("a final goal reply discloses an overshoot with " + (shared ? "both caps" : "a goal-only cap"), { timeout: 30000 }, async t => {
		const { service, requests, id } = await setup(t, 40_000, { finalText: "Done.\n<goal-achieved/>" });
		if (shared) await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
		const done = Promise.withResolvers<void>();
		const notices: string[] = [];
		t.after(service.subscribe(({ event }) => {
			if (event.type === "agent_settled") done.resolve();
			if (event.type === "goal_stopped") notices.push(event.notice ?? "");
		}));
		await service.startGoal(id, { objective: "finish", maxTurns: 2, maxCostUsd: 0.01 });
		await done.promise;
		const result = await service.snapshot();
		assert.equal(requests.length, 1);
		assert.equal(result.active?.goal?.status, "achieved");
		assert.equal(result.active?.goal?.costLimitReached, true);
		assert.equal(result.active?.goal?.spentUsd, result.stats?.cost);
		assert.ok((result.stats?.cost ?? 0) > 0.01);
		assert.equal(notices.length, 1);
		assert.match(notices[0], /完成.*超过.*目标费用上限/);
	});
}

test("a growing tool loop stops before the next estimated charge and never bills the estimate", { timeout: 30000 }, async t => {
	const { service, requests, id } = await setup(t, 11, {
		readCount: 4, respond: n => ({ tokens: n === 1 ? 1000 : 12000 }),
	});
	const done = Promise.withResolvers<void>();
	t.after(service.subscribe(({ event }) => { if (event.type === "agent_settled") done.resolve(); }));
	await service.startGoal(id, { objective: "read in order", maxTurns: 1, maxCostUsd: 0.01 });
	await done.promise;
	const result = await service.snapshot();
	assert.equal(requests.length, 3);
	assert.equal(result.active?.title, "read in order");
	assert.equal(result.active?.goal?.status, "max_cost");
	assert.match(result.active?.goal?.stopReason ?? "", /预计/);
	assert.ok(result.stats!.cost < 0.01);
	assert.equal(result.active?.goal?.spentUsd, result.stats!.cost);
});

test("sandbox blocks staged credential drafts before clipping or rename detection", { skip: process.platform !== "darwin", timeout: 30000 }, async t => {
	const { service, requests, id, git, project } = await setup(t);
	await service.saveSettings({ permission: "ask", theme: "light", sandbox: true });
	const blocked = async () => {
		await assert.rejects(service.draftCommitMessage(id), /敏感凭据/);
		assert.equal(requests.length, 0);
	};
	await writeFile(resolve(project, ".env.local"), "SYNTHETIC_CREDENTIAL\n");
	await git("add", "-f", "--", ".env.local");
	await blocked();
	await git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");
	await git("mv", ".env.local", "renamed.txt");
	await blocked();
	await git("mv", "renamed.txt", ".env.local");
	await writeFile(resolve(project, ".env.example"), "template\n".repeat(2500));
	await writeFile(resolve(project, ".env.production"), "SECOND_SYNTHETIC_CREDENTIAL\n");
	await git("add", "-f", "--", ".env.example", ".env.production");
	await blocked();
	await git("reset", "-q", "HEAD", "--", ".env.production");
	await service.draftCommitMessage(id);
	assert.equal(requests.length, 1);
	assert.doesNotMatch(JSON.stringify(requests), /SYNTHETIC_CREDENTIAL/);
});
