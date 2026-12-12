import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sessionCost } from "../src/model-usage.ts";
import { registerSpendingGuard } from "../src/model-spending.ts";
import { registerSummaryRequests } from "../src/summary-requests.ts";
import { usageRecordFromLine } from "../src/usage-stats.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

async function setup(t: TestContext, cap: number) {
	const fixture = await createCoreFixture();
	const original = process.env;
	process.env = { ...fixture.env, PI_DESKTOP_MAX_COST: String(cap) };
	delete process.env.PI_DESKTOP_MAX_COST_FILE;
	t.after(async () => {
		process.env = original;
		await fixture.cleanup();
	});
	await writeFile(join(fixture.agentDir, "settings.json"), JSON.stringify({
		retry: { enabled: true, maxRetries: 1, baseDelayMs: 1, maxDelayMs: 2 },
	}));
	type Handler = (event: unknown, ctx: unknown) => Promise<{ cancel?: boolean; summary?: { summary: string; usage?: unknown } } | undefined>;
	const handlers = new Map<string, Handler>();
	const api = { on: (name: string, fn: Handler) => handlers.set(name, fn) } as unknown as ExtensionAPI;
	const spending = registerSpendingGuard(api, { child: false, connectionTest: false, ephemeral: false, target: () => undefined });
	registerSummaryRequests(api, spending, false, async () => true);
	const manager = SessionManager.inMemory(fixture.project);
	const warnings: string[] = [];
	let calls = 0;
	const ctx = {
		model: { id: "local", provider: "local", contextWindow: 64000 },
		cwd: fixture.project, sessionManager: manager, isProjectTrusted: () => false, thinkingLevel: "off",
		ui: { notify(message: string) { warnings.push(message); } },
		modelRegistry: {
			streamSimple() {
				calls++;
				const response = calls === 1
					? fauxAssistantMessage("", { stopReason: "error", errorMessage: "HTTP 503" })
					: fauxAssistantMessage("Successful summary");
				response.usage = { ...response.usage, input: 10, totalTokens: 10, cost: { ...response.usage.cost, input: 0.01, total: 0.01 } };
				return { result: async () => response };
			},
		},
	};
	const event = {
		signal: new AbortController().signal,
		preparation: {
			userWantsSummary: true,
			entriesToSummarize: [{ type: "message", id: "u1", parentId: null, timestamp: new Date().toISOString(),
				message: { role: "user", content: "a local task", timestamp: Date.now() } }],
		},
	};
	const summarize = () => handlers.get("session_before_tree")!(event, ctx);
	return { ctx, manager, summarize, warnings, calls: () => calls };
}

test("the next branch summary attempt sees the first failed request's cost", async t => {
	const { calls, manager, summarize, warnings } = await setup(t, 0.01);
	assert.deepEqual(await summarize(), { cancel: true });
	assert.equal(calls(), 1);
	assert.match(warnings[0], /费用额度/);
	assert.equal(sessionCost(manager.getEntries()), 0.01);
});

test("a retried branch summary keeps individual usage records without an aggregate", async t => {
	const { calls, manager, summarize } = await setup(t, 0.03);
	const result = await summarize();
	assert.match(result?.summary?.summary ?? "", /Successful summary/);
	assert.equal(result?.summary?.usage, undefined);
	assert.equal(calls(), 2);
	assert.equal(sessionCost(manager.getEntries()), 0.02);
	const records = manager.getEntries().map(entry => usageRecordFromLine(JSON.stringify(entry)));
	assert.deepEqual(records.map(record => [record?.input, record?.cost, record?.samples]), [[10, 0.01, 0], [10, 0.01, 0]]);
});

test("missing receipt support cancels a summary even if the warning cannot be delivered", async t => {
	const { ctx, calls, summarize } = await setup(t, 1);
	Object.defineProperty(ctx.sessionManager, "appendUsage", { value: undefined });
	ctx.ui.notify = () => { throw new Error("disconnected"); };
	assert.deepEqual(await summarize(), { cancel: true });
	assert.equal(calls(), 0);
});

test("receipt storage errors cancel before the retry can spend again", async t => {
	const { ctx, calls, summarize, warnings } = await setup(t, 1);
	ctx.sessionManager.appendUsage = () => { throw new Error("disk full"); };
	assert.deepEqual(await summarize(), { cancel: true });
	assert.equal(calls(), 1);
	assert.match(warnings[0], /未能保存/);
});
