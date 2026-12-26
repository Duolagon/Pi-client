import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { DesktopService } from "../src/backend.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";
import { createModelEndpoint } from "./fixtures/model-endpoint.ts";
import { SubscriptionCache } from "../src/chatgpt-account.ts";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { budgetStop, equivalentUsd, meterView, parseBudgets, subscriptionSummary } from "../src/model-budget.ts";
import { parsePermit } from "../src/request-authorization.ts";
import { calendarUsage, latestTaskUsage, catalogRates, priceSubscriptions } from "../src/subscription-pricing.ts";
import { localDay, UsageStatsCollector } from "../src/usage-stats.ts";

const sub = { provider: CHATGPT_PROVIDER, id: "gpt-fixture" };
const rates = { input: 2, output: 10, cacheRead: 0.2 };
const usage = { input: 30, output: 5, cacheRead: 10, cacheWrite: 0, cost: 0 };
const sample = { ...sub, ...usage };

test("cache coalesces concurrent desktop workers, refreshes only on demand after expiry, invalidation or manual refresh", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: 1000 });
	const cache = new SubscriptionCache();
	let reads = 0;
	const load = async () => { reads++; return { state: "ready" as const, models: [] }; };
	await Promise.all(Array.from({ length: 20 }, () => cache.read("codex", load)));
	t.mock.timers.tick(299999);
	await cache.read("codex", load);
	assert.equal(reads, 1);
	t.mock.timers.tick(1);
	assert.equal(reads, 1);
	await cache.read("codex", load);
	assert.equal(reads, 2);
	await cache.read("codex", load, true);
	assert.equal(reads, 3);
	cache.invalidate();
	await cache.read("codex", load);
	assert.equal(reads, 4);
});

test("per-model ceilings use disjoint token buckets, apply exact rates and keep API fees separate", () => {
	assert.equal(equivalentUsd(sample, rates), 0.000112);
	assert.equal(meterView(sample, rates).tokens, 45);
	assert.match(budgetStop({ ...sub, tokens: 45 }, sample, rates)!, /Token/);
	assert.match(budgetStop({ ...sub, usd: 0.000112 }, sample, rates)!, /折算/);
	assert.equal(budgetStop({ ...sub, tokens: 46, usd: 0.000113 }, sample, rates), undefined);
	assert.match(budgetStop({ ...sub, usd: 1 }, sample, undefined)!, /报价/);
	assert.match(budgetStop({ ...sub, provider: "api", usd: 1 }, { ...sample, provider: "api", cost: 1 }, undefined)!, /费用/);
	assert.equal(catalogRates("not-a-catalog-model"), undefined);
	assert.ok(catalogRates("gpt-5.4")?.input);
	assert.deepEqual(subscriptionSummary([meterView(sample, rates), meterView(sample), meterView({ ...sample, provider: "api" })]),
		{ tokens: 90, equivalent: 0.000112, unpriced: 45 });
	for (const bad of [{ tokens: 1.2 }, { tokens: -1 }, { usd: Infinity }, { rates: { ...rates, output: 0 } }, { rates: {} }])
		assert.throws(() => parseBudgets([{ ...sub, ...bad }]));
	assert.equal(parsePermit({ at: "request", spent: 0, anticipated: 0, meter: sub })?.meter?.id, sub.id);
	assert.equal(parsePermit({ at: "request", spent: 0, anticipated: 0, meter: { ...sub, usage } }), undefined);
	assert.equal(parsePermit({ at: "model", spent: 0, anticipated: 0, meter: { ...sub, usage: { ...usage, input: -1 } } }), undefined);
});

test("30-day report deduplicates copied sessions and marks missing quotes without inflating API cost", async () => {
	const row = { ...usage, key: "one", day: localDay(Date.now()), model: CHATGPT_PROVIDER + "/" + sub.id };
	const report = await new UsageStatsCollector().collect([], {}, [row, row,
		{ ...row, key: "unknown", model: CHATGPT_PROVIDER + "/unknown" }, { ...row, key: "paid", model: "desktop-openai/gpt-fixture", cost: 0.05 }]);
	priceSubscriptions(report, [{ ...sub, rates }]);
	assert.deepEqual(report.subscription, { tokens: 90, equivalent: 0.000112, unpriced: 45 });
	assert.equal(report.totals.cost, 0.05);
	assert.equal(report.totals.tokens, 135);
});

test("API model receipts stop the next side request and clearing the rule restores access", { timeout: 45000 }, async t => {
	const fixture = await createCoreFixture();
	const endpoint = await createModelEndpoint();
	const service = new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		env: { ...fixture.env, HOME: fixture.root }, initialProject: fixture.project,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		providerBaseUrls: { deepseek: endpoint.baseUrl },
		encrypt: value => Buffer.from(value).toString("base64"),
		decrypt: value => Buffer.from(value, "base64").toString(),
	});
	t.after(async () => { try { await service.close(); } finally { await endpoint.close(); await fixture.cleanup(); } });
	await service.initialize();
	const settings = { permission: "ask", theme: "light" } as const;
	await service.saveSettings({ ...settings, provider: "deepseek", apiKey: "test-only",
		modelBudgets: [{ provider: "desktop-deepseek", id: "deepseek-flash", tokens: 2 }] });
	await service.askBtw("first");
	const row = (await service.snapshot()).modelUsage?.find(m => m.provider === "desktop-deepseek");
	assert.equal(row?.tokens, 2);
	assert.ok(row.cost > 0);
	assert.equal(row.equivalent, undefined);
	await assert.rejects(service.askBtw("second"));
	assert.equal(endpoint.requests.length, 1);
	await service.saveSettings({ ...settings, modelBudgets: [] });
	await service.askBtw("third");
	assert.equal(endpoint.requests.length, 2);
});

test("calendar scopes include day 31, deduplicate copies and separate API costs from subscription estimates", async () => {
	const now = new Date(2026, 11, 31, 12).getTime();
	const calendar = calendarUsage(now, [{ ...sub, rates }]);
	const row = { ...usage, key: "today", day: "2026-12-31", model: CHATGPT_PROVIDER + "/" + sub.id };
	const report = await new UsageStatsCollector().collect([], { now, days: 30, onCalendarRecord: calendar.add }, [
		row, row, { ...row, key: "paid", cost: 0.03, model: "other/model" },
		{ ...row, key: "monday", day: "2026-12-28" }, { ...row, key: "sunday", day: "2026-12-27" },
		{ ...row, key: "first", day: "2026-12-01" }, { ...row, key: "future", day: "2027-01-01" },
	]);
	assert.equal(report.since, "2026-12-02");
	assert.equal(report.totals.tokens, 4 * 45);
	assert.deepEqual(calendar.periods.today, { tokens: 45, equivalent: 0.000112, unpriced: 0, fees: 0.03 });
	assert.equal(calendar.periods.week.tokens, 90);
	assert.equal(calendar.periods.month.tokens, 180);
	const newYear = calendarUsage(new Date(2027, 0, 1, 0, 1).getTime());
	newYear.add(row);
	assert.equal(newYear.periods.month.tokens, 0);
	assert.equal(newYear.periods.week.unpriced, 45);
});

test("latest task starts at last user turn, includes all direct calls and ignores tool receipts", () => {
	const turn = { role: "assistant", provider: sub.provider, model: sub.id, usage: { ...usage, cost: { total: 0 } } };
	const messages = [turn, { role: "user" }, turn, { ...turn, role: "toolResult" }, turn,
		{ ...turn, provider: "other", usage: { ...usage, cost: { total: 0.9 } } }];
	assert.deepEqual(latestTaskUsage(messages as any, [{ ...sub, rates }]),
		{ tokens: 90, equivalent: 0.000224, unpriced: 0, fees: 0.9 });
	assert.equal(latestTaskUsage([]), undefined);
});
