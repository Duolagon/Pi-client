import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { meterView, subscriptionSummary } from "../src/model-budget.ts";
import { calendarUsage, latestTaskUsage, priceSubscriptions } from "../src/subscription-pricing.ts";
import { UsageStatsCollector, usageRecordFromLine } from "../src/usage-stats.ts";
import { subscriptionAmount, subscriptionLabel, subscriptionTokens } from "../src/renderer/subscription-labels.ts";
import type { Message } from "../src/shared.ts";

const now = new Date(2026, 11, 29, 12).getTime();
const user = { role: "user", content: "example", timestamp: now - 1 } as Message;
const model = { provider: CHATGPT_PROVIDER, id: "fixture" };
const rates = { input: 2, output: 10, cacheRead: 0.2 };
const rules = [{ ...model, rates }];
const usage = { input: 30, cacheRead: 10, cacheWrite: 0, output: 5, cost: 0 };
const known = { role: "assistant", provider: CHATGPT_PROVIDER, model: model.id, stopReason: "aborted",
	timestamp: now, usage: { ...usage, cost: { total: 0 }, totalTokens: 45 } };
const cancelled = { ...known, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } } };
const line = (message: unknown, id = "a1") => JSON.stringify({ type: "message", id, message });

test("a stopped ChatGPT request without a receipt is unconfirmed, even when reloaded as an all-zero message", () => {
	for (const message of [cancelled, { ...cancelled, usage: undefined }]) {
		const messages = [user, message as Message];
		assert.equal(latestTaskUsage(messages)?.unconfirmed, true);
		assert.equal(subscriptionSummary([], messages)?.unconfirmed, true);
		const record = usageRecordFromLine(line(message));
		assert.equal(record?.unconfirmed, true);
		assert.equal(record?.samples, 0);
	}
});

test("API stops, confirmed cancellations, and explicitly confirmed zero-usage entries do not create unconfirmed charges", () => {
	for (const message of [known, { ...cancelled, provider: "other" }, { ...cancelled, stopReason: "stop", subscriptionUsageUnconfirmed: false },
		{ ...cancelled, subscriptionUsageUnconfirmed: false }, { ...cancelled, role: "toolResult" }]) {
		const messages = [user, message as Message];
		assert.equal(latestTaskUsage(messages, rules)?.unconfirmed, undefined);
		assert.equal(subscriptionSummary([], messages), undefined);
		assert.equal(usageRecordFromLine(line(message))?.unconfirmed, undefined);
	}
	assert.deepEqual(latestTaskUsage([user, known as Message], rules), { tokens: 45, equivalent: 0.000112, unpriced: 0, fees: 0 });
});

test("cancelled correction keeps the first call's receipt and marks only the affected task incomplete", () => {
	const partial = { ...known, subscriptionUsageUnconfirmed: true };
	const turn = [user, partial as unknown as Message];
	assert.deepEqual(latestTaskUsage(turn, rules), { tokens: 45, equivalent: 0.000112, unpriced: 0, fees: 0, unconfirmed: true });
	assert.equal(usageRecordFromLine(line(partial))?.unconfirmed, true);
	const next = [...turn, user, known as Message];
	assert.equal(latestTaskUsage(next, rules)?.unconfirmed, undefined);
	assert.deepEqual(subscriptionSummary([meterView({ ...model, ...usage }, rates)], next),
		{ tokens: 45, equivalent: 0.000112, unpriced: 0, unconfirmed: true });
});

test("calendar and rolling totals retain the missing receipt after restart without counting or pricing it", async t => {
	const root = await mkdtemp(join(tmpdir(), "pi-receipt-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = join(root, "session.jsonl");
	await writeFile(file, [line(cancelled), line(cancelled), line(known, "a2")].join("\n"));
	for (let i = 0; i < 2; i++) {
		const calendar = calendarUsage(now, rules);
		const report = await new UsageStatsCollector().collect([file], { now, onCalendarRecord: calendar.add });
		priceSubscriptions(report, rules);
		assert.equal(report.totals.messages, 1);
		assert.equal(report.totals.tokens, 45);
		assert.equal(report.totals.cost, 0);
		assert.deepEqual(report.subscription, { tokens: 45, equivalent: 0.000112, unpriced: 0, unconfirmed: true });
		for (const scope of Object.values(calendar.periods)) assert.deepEqual(scope, { ...report.subscription, fees: 0 });
	}
});

test("no receipt displays no zero Token or API value, while partial and complete receipts retain their prices", () => {
	const missing = latestTaskUsage([user, cancelled as Message], rules)!;
	assert.equal(subscriptionTokens(missing), "用量未确认");
	assert.equal(subscriptionTokens(missing, "compact"), "用量未确认");
	assert.equal(subscriptionLabel(missing), "用量未确认");
	assert.equal(subscriptionAmount(missing), "—");
	const complete = latestTaskUsage([user, known as Message], rules)!;
	assert.equal(subscriptionLabel(complete), "45 Token · API 折算 $0.000112");
	const mixed = latestTaskUsage([user, known as Message, cancelled as Message], rules)!;
	assert.equal(subscriptionLabel(mixed), "已确认 45 Token · API 折算 $0.000112（部分）");
});

test("unknown-only usage stays distinct from chargeable API calls on another day", async () => {
	const billed = { ...known, provider: "api", timestamp: now - 86_400_000,
		usage: { ...known.usage, cost: { total: 0.23 } } };
	const records = [usageRecordFromLine(line(cancelled))!, usageRecordFromLine(line(billed, "a2"))!];
	const calendar = calendarUsage(now, rules);
	const report = await new UsageStatsCollector().collect([], { now, onCalendarRecord: calendar.add }, records);
	priceSubscriptions(report, rules);
	assert.equal(report.totals.messages, 1);
	assert.equal(report.totals.tokens, 45);
	assert.equal(report.totals.cost, 0.23);
	assert.deepEqual(report.subscription, { tokens: 0, equivalent: 0, unpriced: 0, unconfirmed: true });
	assert.equal(subscriptionLabel(report.subscription!), "用量未确认");
	assert.equal(report.days[0].unconfirmed, true);
	assert.equal(report.days[1].unconfirmed, undefined);
	assert.equal(calendar.periods.today.unconfirmed, true);
	assert.equal(calendar.periods.today.fees, 0);
	assert.equal(calendar.periods.month.fees, 0.23);
	assert.equal(latestTaskUsage([user, billed as Message, cancelled as Message], rules)?.fees, 0.23);
});
