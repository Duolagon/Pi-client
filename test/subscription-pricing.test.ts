import assert from "node:assert/strict";
import test from "node:test";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import * as meter from "../src/model-budget.ts";
import { calendarUsage, latestTaskUsage, catalogRates, priceSubscriptions } from "../src/subscription-pricing.ts";
import { UsageStatsCollector, usageRecordFromLine } from "../src/usage-stats.ts";
import type { Message } from "../src/shared.ts";

const id = "gpt-6.3-astra";
const model = { id, provider: CHATGPT_PROVIDER };
const rates = catalogRates(id)!;
const now = new Date(2026, 11, 30, 12).getTime();
const short = { input: 100_000, output: 21, cacheRead: 171_998, cacheWrite: 2, cost: 0 };
const long = { ...short, cacheRead: 171_999 };
const small = { input: 50, output: 2, cacheRead: 8, cacheWrite: 0, cost: 0 };
const shortUsd = (100_000 * 8 + 21 * 40 + 171_998 * 0.4 + 2 * 10) / 1e6;
const longUsd = (100_000 * 16 + 21 * 60 + 171_999 * 0.8 + 2 * 20) / 1e6;
const user = { role: "user", content: "sample", timestamp: now - 1 } as Message;
const message = (a: meter.MeterUsage, b?: meter.MeterUsage) => ({
	role: "assistant", api: "openai-responses", content: [], provider: model.provider, model: id, timestamp: now, stopReason: "stop",
	usage: { input: a.input + (b?.input ?? 0), output: a.output + (b?.output ?? 0), cacheRead: a.cacheRead + (b?.cacheRead ?? 0),
		cacheWrite: a.cacheWrite + (b?.cacheWrite ?? 0), totalTokens: [a, ...(b ? [b] : [])].reduce((n, r) => n + r.input + r.output + r.cacheRead + r.cacheWrite, 0),
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	subscriptionReceipts: b ? [a, b] : [a],
});
const parse = (m: unknown, key: string) => usageRecordFromLine(JSON.stringify({ type: "message", id: key, message: m }))!;
function close(actual: number | undefined, expected: number) {
	assert.ok(typeof actual === "number" && Math.abs(actual - expected) < 1e-10, actual + " != " + expected);
}

test("Astra counts all input including cache reads and writes; 272001 reprices every bucket, not only the excess", () => {
	close(meter.equivalentUsd(short, rates), shortUsd);
	close(meter.equivalentUsd(long, rates), longUsd);
	close(meter.equivalentUsd({ ...short, output: 40000 }, rates), shortUsd + (40000 - 21) * 40 / 1e6);
});

test("two calls in one reply and forked JSONL copies keep separate price tiers across all history scopes", async () => {
	const corrected = message(short, long);
	const legacy = { ...message(short), subscriptionReceipts: undefined };
	const rows = [parse(corrected, "a"), parse(corrected, "a"), parse(legacy, "b")];
	const calendar = calendarUsage(now);
	const report = await new UsageStatsCollector().collect([], { now, onCalendarRecord: calendar.add }, rows);
	priceSubscriptions(report);
	const expected = shortUsd * 2 + longUsd;
	close(report.subscription?.equivalent, expected);
	close(report.models[0].equivalent, expected);
	assert.equal(report.totals.messages, 2);
	assert.equal(report.totals.cost, 0);
	for (const scope of Object.values(calendar.periods)) close(scope.equivalent, expected);
	close(latestTaskUsage([user, corrected as Message, legacy as Message])?.equivalent, expected);
});

test("the session meter survives reload, coalesces by tier and re-prices under flat custom rates", () => {
	const row: meter.ModelMeter = { ...model, ...small };
	for (const receipt of [short, short, long]) meter.addModelUsage(row, receipt, rates);
	const [restored] = meter.loadMeters(JSON.parse(JSON.stringify([row])))!;
	const expected = shortUsd * 2 + longUsd + meter.equivalentUsd(small, rates);
	close(meter.meterView(restored, rates).equivalent, expected);
	assert.equal(meter.budgetStop({ ...model, usd: expected + 0.01 }, restored, rates), undefined);
	assert.match(meter.budgetStop({ ...model, usd: expected }, restored, rates)!, /折算/);
	const custom = { input: 1, cacheRead: 0, output: 2 };
	close(meter.meterView(restored, custom).equivalent, (restored.input + restored.cacheWrite + 2 * restored.output) / 1e6);
});

test("actual model selects the price while the requested model owns the limit; unknown prices never substitute", async () => {
	const routed = { ...small, actualModel: "gpt-6.2-sol" };
	const unknown = { ...small, actualModel: "gpt-new-unknown" };
	const expected = (50 * 2 + 8 * 0.1 + 2 * 10) / 1e6;
	const row = { ...model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	meter.addModelUsage(row, routed, catalogRates(routed.actualModel));
	close(meter.meterView(row, rates, catalogRates).equivalent, expected);
	assert.match(meter.budgetStop({ ...model, usd: expected }, row, rates, catalogRates)!, /折算/);
	meter.addModelUsage(row, unknown);
	const view = meter.meterView(row, rates, catalogRates);
	close(view.equivalent, expected);
	assert.equal(meter.subscriptionSummary([view])?.unpriced, 60);
	assert.match(meter.budgetStop({ ...model, usd: 2 }, row, rates, catalogRates)!, /报价/);
	const m = message(routed, unknown);
	const report = await new UsageStatsCollector().collect([], { now }, [parse(m, "a")]);
	priceSubscriptions(report);
	assert.deepEqual(new Set(report.models.map(m => m.key)), new Set([routed, unknown].map(r => model.provider + "/" + r.actualModel)));
	for (const scope of [report.subscription, latestTaskUsage([user, m as Message])]) {
		close(scope?.equivalent, expected);
		assert.equal(scope?.unpriced, 60);
		assert.equal(scope?.tokens, 120);
	}
});

test("successful, failed and stopped subscription requests without a receipt are not zero-dollar completions", () => {
	for (const stopReason of ["stop", "toolUse", "error", "aborted"]) {
		const m = { ...message(small), stopReason, usage: undefined, subscriptionReceipts: undefined };
		assert.equal(meter.unconfirmedSubscriptionUsage(m), true);
		assert.equal(parse(m, stopReason).unconfirmed, true);
		assert.equal(meter.unconfirmedSubscriptionUsage({ ...m, subscriptionUsageUnconfirmed: false }), false);
	}
});

test("legacy accumulated input cannot be priced as a single long request, and new calls retain their tier", () => {
	const [legacy] = meter.loadMeters([{ ...model, ...long }])!;
	const oldView = meter.meterView(legacy, rates);
	const baseline = (long.input * 8 + long.cacheRead * 0.4 + long.output * 40 + long.cacheWrite * 10) / 1e6;
	close(oldView.equivalent, baseline);
	assert.equal(oldView.estimated, true);
	meter.addModelUsage(legacy, long, rates);
	const restored = meter.loadMeters(JSON.parse(JSON.stringify([legacy])))![0];
	close(meter.meterView(restored, rates).equivalent, baseline + longUsd);
	assert.equal(meter.subscriptionSummary([meter.meterView(restored, rates)])?.estimated, true);
});

test("custom quotes override catalog tiers and can specify a distinct cache-write price", async () => {
	const flat = { input: 1, cacheRead: 0.2, cacheWrite: 4, output: 2 };
	const rules = meter.parseBudgets([{ ...model, rates: flat }]);
	assert.deepEqual(rules[0].rates, flat);
	assert.throws(() => meter.parseBudgets([{ ...model, rates: { ...flat, cacheWrite: -1 } }]));
	const expected = (long.input + long.cacheRead * 0.2 + long.output * 2 + long.cacheWrite * 4) / 1e6;
	const report = await new UsageStatsCollector().collect([], { now }, [parse(message(long), "l")]);
	priceSubscriptions(report, rules);
	close(report.subscription?.equivalent, expected);
	priceSubscriptions(report);
	close(report.subscription?.equivalent, longUsd);
});

test("one invalid split cannot inject tokens, unsupported pricing, or a different model", () => {
	const bad = { ...message(short), subscriptionReceipts: [{ ...short, output: 11, actualModel: "invalid" }] };
	assert.equal(meter.subscriptionReceipts(bad), undefined);
	assert.equal(meter.unconfirmedSubscriptionUsage(bad), true);
	close(latestTaskUsage([user, bad as Message])?.equivalent, shortUsd);
	assert.equal(meter.validMeterEvent({ ...model, usage: { ...long, actualModel: "bad\nname" } }), false);
});

test("desktop rechecks concurrent receipts after account lookup and restores budget stops on restart", { timeout: 30000 }, async t => {
	const { DesktopService } = await import("../src/backend.ts");
	const { createCoreFixture } = await import("./fixtures/core-fixture.ts");
	const fixture = await createCoreFixture();
	const create = () => new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry, initialProject: fixture.project,
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root },
	});
	let service = create();
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	const owner = (await service.initialize()).active!.id;
	const permit = (event: meter.MeterEvent) => (service as unknown as {
		modelPermit(id: string, event: meter.MeterEvent): Promise<{ content: string } | undefined>;
	}).modelPermit(owner, event);
	const amount = shortUsd * 2 + longUsd;
	const settings = { permission: "ask", theme: "light", modelBudgets: [{ ...model, usd: amount }] } as const;
	await service.saveSettings({ ...settings, modelBudgets: [...settings.modelBudgets] });
	// A parallel worker settles while the account status is still being read.
	const gate = Promise.withResolvers<void>();
	t.mock.method(service, "chatgptStatus", async () => {
		await gate.promise;
		return { state: "ready", models: [model] };
	});
	const preflight = permit(model);
	await Promise.all([short, short, long].map(usage => permit({ ...model, usage })));
	gate.resolve();
	assert.match((await preflight)?.content ?? "", /折算上限/);
	await permit({ ...model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unconfirmed: true } });
	for (let i = 0; i < 2; i++) {
		const view = (await service.snapshot()).modelUsage![0];
		close(view.equivalent, amount);
		assert.equal(view.unconfirmed, true);
		assert.equal(view.priceGroups?.length, 2);
		assert.match((await permit(model))!.content, /折算上限/);
		if (!i) {
			await service.close();
			service = create();
			await service.initialize();
		}
	}
});

test("the turn receipt shows actual models and the reported usable window after reload, without guessing from settings", async () => {
	const { subscriptionReceiptDetails } = await import("../src/renderer/subscription-labels.ts");
	const routed = { ...message({ ...short, actualModel: "gpt-6.2-sol" }, long),
		subscriptionActualModel: "gpt-6.2-sol", subscriptionContextWindow: 828400 };
	const data = JSON.parse(JSON.stringify([routed, routed]));
	const details = subscriptionReceiptDetails(data);
	assert.equal(details?.routed, true);
	assert.equal(details?.text, "请求模型 gpt-6.3-astra · 实际模型 gpt-6.2-sol、gpt-6.3-astra · 回执上下文窗口 828,400 Token");
	assert.equal(subscriptionReceiptDetails([message(short)]), undefined);
	assert.equal(subscriptionReceiptDetails([{ ...routed, provider: "api" }]), undefined);
	const malformed = { ...message(short), subscriptionContextWindow: 1e20, subscriptionActualModel: "private@example.org" };
	assert.equal(subscriptionReceiptDetails([malformed]), undefined);
	for (const window of [-1, 0, 500.5, Infinity, "500"]) {
		assert.equal(subscriptionReceiptDetails([{ ...malformed, subscriptionContextWindow: window }]), undefined);
	}
	const noUsage = { ...message(short), usage: undefined, subscriptionReceipts: undefined, subscriptionContextWindow: 475000,
		subscriptionUsageUnconfirmed: true, subscriptionActualModel: "gpt-6.2-sol" };
	assert.equal(subscriptionReceiptDetails([noUsage])?.text, "请求模型 gpt-6.3-astra · 实际模型 gpt-6.2-sol · 回执上下文窗口 475,000 Token");
	assert.equal(subscriptionReceiptDetails([{ ...message(short), subscriptionContextWindow: 475000 }])?.text, "回执上下文窗口 475,000 Token");
});

test("12-hour cache writes are a subset of cacheWrite, charged once at the proper short or long price", async () => {
	const a = { ...short, cacheWrite12h: 1 };
	const b = { ...long, cacheWrite12h: 2 };
	const expected = shortUsd + longUsd + (10 + 2 * 20) / 1e6;
	const m = message(a, b);
	const calendar = calendarUsage(now);
	const report = await new UsageStatsCollector().collect([], { now, onCalendarRecord: calendar.add }, [parse(m, "ttl")]);
	priceSubscriptions(report);
	const row: meter.ModelMeter = { ...model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	meter.addModelUsage(row, a, rates);
	meter.addModelUsage(row, b, rates);
	const restored = meter.loadMeters(JSON.parse(JSON.stringify([row])))![0];
	for (const scope of [latestTaskUsage([user, m as Message]), report.subscription, ...Object.values(calendar.periods), meter.meterView(restored, rates)]) {
		close(scope?.equivalent, expected);
		assert.equal(scope?.tokens, 272000 + 272001 + 21 * 2);
	}
	assert.equal(meter.validUsage({ ...short, cacheWrite12h: 3 }), false);
	assert.equal(meter.validUsage({ ...short, cacheWrite12h: -1 }), false);
	assert.match(meter.budgetStop({ ...model, usd: expected }, restored, rates)!, /折算/);
});

test("the receipt footer counts corrected requests separately and a standalone calendar call does not merge tiers", async () => {
	const { summarizeTurn } = await import("../src/renderer/transcript-presentation.ts");
	const m = message(short, long);
	const usage = summarizeTurn([m]);
	assert.equal(usage.calls, 2);
	assert.equal(usage.input, short.input + long.input);
	assert.equal(usage.cached, short.cacheRead + short.cacheWrite + long.cacheRead + long.cacheWrite);
	const calendar = calendarUsage(now);
	calendar.add(parse(m, "corrected"));
	close(calendar.periods.today.equivalent, shortUsd + longUsd);
});
