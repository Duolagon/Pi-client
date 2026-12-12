import assert from "node:assert/strict";
import { test } from "node:test";
import { canSpend, parsePermit } from "../src/request-authorization.ts";
import { ReviewLedger, type ReviewCharge } from "../src/review-usage.ts";
import { registerSpendingGuard } from "../src/model-spending.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

test("seeded mixed receipts stay unique through reordered delivery, repeated saves and limit checks", () => {
	// Generate in integer millionths so the oracle is independent of float summation.
	let seed = 0x1248;
	const draw = (bound: number) => {
		seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
		return seed % bound;
	};
	for (let scenario = 0; scenario < 64; scenario++) {
		const limit = 10_000 + draw(20_000);
		const charges: ReviewCharge[] = Array.from({ length: 16 }, (_, id) => ({
			id: String(id), at: Date.now(), model: "local/fixture",
			usage: { input: draw(1200), output: draw(120), cacheRead: 0, cacheWrite: 0, messages: 1,
				cost: (1 + draw(4_000)) / 1e6 },
		}));
		let ledger = new ReviewLedger([], {});
		const seen = new Set<string>();
		let expected = 0;
		const queue = [...charges, ...charges, ...charges];
		while (queue.length) {
			const [next] = queue.splice(draw(queue.length), 1);
			ledger.add(next);
			if (!seen.has(next.id)) expected += Math.round(next.usage.cost * 1e6);
			seen.add(next.id);
			if (draw(5) === 0) ledger = new ReviewLedger([], { archivedUsage: ledger.archive([]), spentUsd: ledger.spentUsd });
			const estimate = draw(1500);
			assert.equal(ledger.records("grail").length, seen.size);
			assert.equal(Math.round(ledger.spentUsd * 1e6), expected);
			assert.equal(canSpend(limit / 1e6, ledger.spentUsd, estimate / 1e6), expected < limit && expected + estimate <= limit);
		}
	}
});

test("invalid costs and incorrectly shaped receipts cannot authorize requests", () => {
	for (const bad of [NaN, Infinity, -Infinity, -1]) {
		assert.equal(canSpend(1, bad), false);
		assert.equal(canSpend(1, 0, bad), false);
		assert.equal(parsePermit({ at: "request", spent: bad, anticipated: 0 }), undefined);
	}
	const receipt = { at: "summary_receipt", spent: 0.1, anticipated: 0 };
	assert.equal(parsePermit(receipt), undefined);
	assert.equal(parsePermit({ ...receipt, entryId: "a", anticipated: 1 }), undefined);
	assert.deepEqual(parsePermit({ ...receipt, entryId: "a" }), { ...receipt, entryId: "a" });
});

test("missing permit credential never falls back to an unmetered provider call", async t => {
	const original = process.env;
	process.env = { ...original, PI_DESKTOP_PERMIT_URL: "http://127.0.0.1:1" };
	delete process.env.PI_DESKTOP_PERMIT_TOKEN;
	t.after(() => { process.env = original; });
	const check = registerSpendingGuard({ on() {} } as unknown as ExtensionAPI, {
		child: false, connectionTest: false, ephemeral: true, target: () => undefined,
	});
	for (const at of ["input", "request", "summary", "cache"] as const) {
		const stop = await check({ sessionManager: { getEntries: () => [] } } as unknown as ExtensionContext, at);
		assert.match(stop?.content ?? "", /费用检查失败/);
	}
});
