import assert from "node:assert/strict";
import { test } from "node:test";
import { latestTokens, sessionDollars, sessionUsage, sumTokens } from "../src/session-usage.ts";
import { ReviewLedger } from "../src/review-usage.ts";

test("the status displays and /cost retain live receipts across stale snapshots without crossing conversations", () => {
	const tokens = sumTokens({ input: 443, output: 7 });
	const costs = { btw: 0.0001368, commit: 0, tokens };
	const event = { conversationId: "current", costs };
	const snapshot = { active: { id: "current" }, auxiliaryCosts: { btw: 0, commit: 0 } };
	const side = sessionUsage(snapshot, event);
	assert.equal(side.tokens.total, 450);
	assert.equal(sessionDollars(side.cost), "$0.000137");
	assert.equal(sessionDollars(0.000061836), "$0.000062");
	assert.deepEqual(sessionUsage({ ...snapshot, auxiliaryCosts: costs }, event), side);
	assert.deepEqual(sessionUsage({ ...snapshot, auxiliaryCosts: costs }), side);
	const other = sessionUsage({ active: { id: "other" } }, event);
	assert.equal(other.cost, 0);
	assert.equal(other.tokens.total, 0);
});

test("native receipts are combined with distinct side, review and delegated ledgers exactly once", () => {
	const tokens = sumTokens({ input: 10, output: 5, cacheRead: 4, cacheWrite: 1 });
	const usage = sessionUsage({
		active: { id: "current" }, stats: { cost: 0.01, tokens },
		auxiliaryCosts: { btw: 0.001, commit: 0.002, delegated: 0.003, tokens: sumTokens(tokens, tokens, tokens) },
	}, undefined, { conversationId: "current", spentUsd: 0.004, tokens }, { conversationId: "current", reviews: [], spentUsd: 0.005, tokens });
	assert.ok(Math.abs(usage.cost - 0.025) < 1e-12);
	assert.deepEqual(usage.tokens, { input: 60, output: 30, cacheRead: 24, cacheWrite: 6, total: 120 });
});

test("a child receipt transfers to native stats without retaining a stale auxiliary balance", () => {
	const active = { id: "current" };
	const root = { cost: 0.00352, tokens: sumTokens({ input: 100, output: 5 }) };
	const child = { cost: 0.008591, tokens: sumTokens({ input: 250, output: 20 }) };
	const event = { conversationId: active.id, costs: { btw: 0, commit: 0, delegated: 0.01, tokens: sumTokens({ input: 10 }) } };
	const waiting = sessionUsage({ active, stats: root, pendingTaskUsage: child }, event);
	const delivered = sessionUsage({ active, stats: { cost: root.cost + child.cost, tokens: sumTokens(root.tokens, child.tokens) } }, event);
	assert.equal(waiting.cost, delivered.cost);
	assert.equal(sessionDollars(waiting.cost), "$0.0221");
	assert.equal(waiting.tokens.total, 385);
	assert.deepEqual(waiting.tokens, delivered.tokens);
	assert.deepEqual(waiting.pendingTaskUsage, child);
	assert.equal(delivered.pendingTaskUsage, undefined);
});

test("token lifetime counters survive archive expiry without inflating daily totals", () => {
	const usage = { input: 100, output: 1, cacheRead: 5, cacheWrite: 4, messages: 1, cost: 0.01 };
	const ledger = new ReviewLedger([], {});
	ledger.add({ id: "expired", at: 1, model: "fixture", usage });
	ledger.add({ id: "recent", at: Date.now(), model: "fixture", usage });
	const restarted = new ReviewLedger([], { tokens: ledger.tokens, spentUsd: ledger.spentUsd, archivedUsage: ledger.archive([]) });
	assert.equal(restarted.tokens.total, 220);
	assert.equal(restarted.records("btw").length, 1);
	assert.equal(restarted.spentUsd, 0.02);
	assert.deepEqual(latestTokens(restarted.tokens, undefined), ledger.tokens);
});
