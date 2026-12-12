import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { cacheHitPercent, estimateMiss, parseProviderMetrics, PROVIDER_METRICS_KEY, registerProviderMetrics } from "../src/provider-metrics.ts";
import { buildContextReport } from "../src/context-inspector.ts";
import { commandLogNotice } from "../src/command-log.ts";
import { shortenedOutput } from "../src/verification-observation.ts";
import type { SessionStats } from "../src/shared.ts";
import { providerModels } from "../src/provider-presets.ts";

test("the pinned DeepSeek catalog preserves the Flash prefix and merges V4 Pro instructions", () => {
	const midConversation = (id: string) => {
		const entry = providerModels.deepseek.find(model => model.id === id);
		assert.ok(entry);
		return entry.compat?.supportsMidConvoSystemMessages === true;
	};
	assert.equal(midConversation("deepseek-flash"), true);
	assert.equal(midConversation("deepseek-v4-pro"), false);
});

test("cache hits are a share of all input, including cache writes and excluding output", () => {
	assert.equal(cacheHitPercent(undefined), undefined);
	assert.equal(cacheHitPercent({ input: 0, output: 8, cacheRead: 0, cacheWrite: 0 }), undefined);
	assert.equal(cacheHitPercent({ input: 4, output: 50, cacheRead: 12, cacheWrite: 4 }), 60);
});

test("the context report and request history use the same cache denominator and unknown state", async () => {
	const dir = new URL("./fixtures", import.meta.url).pathname;
	for (const tokens of [{ input: 4, output: 50, cacheRead: 12, cacheWrite: 4 }, { input: 0, output: 1, cacheRead: 0, cacheWrite: 0 }]) {
		const report = await buildContextReport({ project: dir, agentDir: dir, home: dir, tools: [], messages: [],
			stats: { tokens } as SessionStats });
		assert.equal(report.cacheHitPercent, cacheHitPercent(tokens));
	}
});

test("a miss excludes growth, marks switches and has no dollar estimate without a price", () => {
	const warm = { input: 1000, cacheRead: 3000, cacheWrite: 0, output: 6 };
	const cold = { ...warm, input: 8000, cacheRead: 0 };
	const prior = estimateMiss(undefined, "a", 0, warm);
	assert.equal(prior.miss, undefined);
	assert.equal(estimateMiss(prior.next, "a", 50, warm).miss, undefined);
	assert.equal(estimateMiss(estimateMiss(undefined, "a", 0, cold).next, "b", 1200, cold).miss, undefined);
	assert.equal(estimateMiss(prior.next, "a", 50, cold).miss?.extraUsd, undefined);
	const priced = estimateMiss(prior.next, "b", 311000, { ...cold, cost: { input: 0.016, cacheWrite: 0, cacheRead: 0 } }, 1);
	assert.deepEqual(priced.miss, { tokens: 4000, extraUsd: 0.004, modelChanged: true, gapSeconds: 311 });
});

test("cache warnings follow adjacent requests only, without the model name or message text", () => {
	const handlers = new Map<string, Function>();
	const records: string[] = [];
	registerProviderMetrics({ on: (event: string, fn: Function) => handlers.set(event, fn) } as unknown as ExtensionAPI);
	const ctx = {
		model: { provider: "local", id: "private-model", cost: { cacheRead: 1 } },
		ui: { setStatus(_key: string, body: string) { records.push(body); } },
	};
	const emit = (type: string, data = {}) => handlers.get(type)!({ type, ...data }, ctx);
	const reply = (cacheRead: number) => {
		emit("turn_start");
		emit("before_provider_request");
		emit("after_provider_response", { status: 200 });
		const input = 4000 - cacheRead;
		emit("message_end", { message: {
			provider: "local", model: "private-model", role: "assistant", stopReason: "stop",
			timestamp: records.length * 2000, content: [{ type: "text", text: "private-body" }],
			usage: { input, cacheRead, cacheWrite: 0, output: 2, cost: { input: input * 2 / 1e6, cacheRead: cacheRead / 1e6, cacheWrite: 0 } },
		} });
		emit("agent_end");
		const sample = parseProviderMetrics(records.at(-1));
		assert.ok(sample);
		return sample.miss;
	};
	assert.equal(reply(3000), undefined);
	assert.deepEqual(reply(0), { tokens: 4000, modelChanged: false, gapSeconds: 2, extraUsd: 0.004 });
	for (const event of ["session_compact", "session_tree", "session_start"]) {
		reply(3000);
		emit(event);
		assert.equal(reply(0), undefined);
	}
	assert.doesNotMatch(records.join("\n"), /private-/);
});

test("a missing log is marked partial even without a native truncation flag", () => {
	const failure = { fullOutputError: "ENOSPC\nout of space" };
	assert.equal(shortenedOutput(failure), true);
	assert.match(commandLogNotice(failure)!, /完整日志保存失败.*ENOSPC out of space/);
	assert.match(commandLogNotice({ truncated: true, fullOutputPath: "/tmp/full" })!, /保存至 \/tmp\/full/);
	assert.equal(commandLogNotice({ truncated: false }), undefined);
});

test("untrusted status packets cannot send text, invalid counters or unbounded responses to the renderer", () => {
	const sample = { elapsedMs: 50, firstDeltaMs: 20, outcome: "stop", responseCount: 1, statuses: [200],
		tokens: { input: 4, output: 50, cacheRead: 12, cacheWrite: 4 } };
	const read = (values: object) => parseProviderMetrics(JSON.stringify({ ...sample, ...values }));
	assert.deepEqual(read({ data: "redact", tokens: { ...sample.tokens, secret: "redact" } }), sample);
	assert.equal(read({ estimatedCostUsd: 0.001 })?.estimatedCostUsd, 0.001);
	for (const invalid of [
		{ estimatedCostUsd: "0.001" }, { estimatedCostUsd: -1 },
		{ miss: { tokens: 1025, modelChanged: false, gapSeconds: 10, extraUsd: "unsafe" } },
		{ tokens: null }, { tokens: { ...sample.tokens, input: -2 } }, { firstDeltaMs: 80 },
		{ statuses: ["200"] }, { statuses: [999] }, { statuses: Array(9).fill(200), responseCount: 9 },
		{ outcome: "unknown" }, { elapsedMs: 2.5 }, { data: "x".repeat(600) },
	]) assert.equal(read(invalid), undefined);
	assert.equal(parseProviderMetrics("{"), undefined);
});

test("an interrupted stream after HTTP 200 has no inferred receipt and cannot leak into another turn", () => {
	const records: string[] = [];
	const handlers = new Map<string, Function>();
	registerProviderMetrics({ on: (event: string, fn: Function) => handlers.set(event, fn) } as unknown as ExtensionAPI);
	const ctx = { ui: { setStatus(key: string, body: string) { assert.equal(key, PROVIDER_METRICS_KEY); records.push(body); } } };
	const emit = (type: string, data = {}) => handlers.get(type)!({ type, ...data }, ctx);
	const end = () => emit("message_end", { message: { role: "assistant", stopReason: "aborted",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } });
	emit("turn_start");
	emit("before_provider_request");
	emit("after_provider_response", { status: 401 });
	emit("agent_end");
	end();
	assert.equal(records.length, 0);
	emit("turn_start");
	emit("before_provider_request");
	for (let i = 0; i < 10; i++) emit("after_provider_response", { status: i < 9 ? 429 : 200 });
	end();
	const last = parseProviderMetrics(records[0]);
	assert.equal(last?.outcome, "aborted");
	assert.equal(last?.responseCount, 10);
	assert.deepEqual(last?.statuses, [429, 429, 429, 429, 429, 429, 429, 200]);
	assert.equal(last?.tokens, undefined);
});
