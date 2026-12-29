import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { sanitizeRateLimitUpdate, subscriptionAccount, SubscriptionCache } from "../src/chatgpt-account.ts";

async function account(t: TestContext) {
	const home = await mkdtemp(join(tmpdir(), "pi-cli-quotas-"));
	t.after(() => rm(home, { recursive: true, force: true }));
	const executable = join(home, "codex.mjs");
	await writeFile(executable, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const { limits, updates } = JSON.parse(readFileSync(process.env.CODEX_HOME + "/snapshot.json"));
if (process.argv.includes("--help")) console.log("--ignore-user-config --ignore-rules --ephemeral --output-schema");
else for await (const line of createInterface({ input: process.stdin })) {
	const { id, method } = JSON.parse(line);
	if (!id) continue;
	const result = {
		"account/read": { account: { type: "chatgpt", email: "sensitive@example.test" } },
		"model/list": { data: [{ model: "gpt-fixture", contextWindow: 272000 }] },
		"account/rateLimits/read": limits,
	}[method] ?? {};
	let message = JSON.stringify({ id, result }) + "\\n";
	if (method === "account/rateLimits/read") for (const params of updates)
		message += JSON.stringify({ method: "account/rateLimits/updated", params }) + "\\n";
	process.stdout.write(message);
}
`, { mode: 0o700 });
	const cache = new SubscriptionCache();
	const read = async (limits: unknown, updates: unknown[] = []) => {
		await writeFile(join(home, "snapshot.json"), JSON.stringify({ limits, updates }));
		const value = await cache.read(executable, () => subscriptionAccount(executable, { HOME: home, CODEX_HOME: home, PATH: process.env.PATH }), true);
		assert.equal(value.state, "ready");
		return value;
	};
	return { cache, read };
}

const extras = {
	limitId: "optional", limitName: "Optional", primary: { usedPercent: 100, windowDurationMins: 10080 },
	rateLimitReachedType: "rate_limit_reached", spendControlReached: true,
};
const base = {
	ordinaryUsageAllowed: true, accountId: "sensitive-account",
	rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1900000000 } },
	rateLimitsByLimitId: {
		optional: extras,
		codex: { limitId: "codex", limitName: "Codex", primary: { usedPercent: 25 }, secondary: { usedPercent: 50, windowDurationMins: 10080 } },
		other: { secondary: { usedPercent: 18, windowDurationMins: 1440 } },
		malformed: { primary: { usedPercent: -1 } },
	},
};

test("Codex normalizes the legacy mirror and map once, ordinary usage is independent of exhausted supplemental buckets", async t => {
	const { read } = await account(t);
	const result = await read(base);
	assert.deepEqual(result.limits, [
		{ bucket: "Codex", minutes: 300, remaining: 75, resetsAt: 1900000000000 },
		{ bucket: "Codex", minutes: 10080, remaining: 50, resetsAt: undefined },
		{ bucket: "Optional", minutes: 10080, remaining: 0, resetsAt: undefined },
		{ bucket: "other", minutes: 1440, remaining: 82, resetsAt: undefined },
	]);
	assert.equal(result.blocked, false);
	assert.doesNotMatch(JSON.stringify(result), /sensitive|spendControl|rateLimitReached/);
	const legacy = await read({ ordinaryUsageAllowed: false, rateLimits: base.rateLimits });
	assert.equal(legacy.blocked, true);
	assert.deepEqual(legacy.limits, [{ minutes: 300, remaining: 93, resetsAt: 1900000000000 }]);
});

test("Codex sparse quota updates preserve windows and never override ordinary permission, account identity or account TTL", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: 1000 });
	const { cache, read } = await account(t);
	const original = await read({ ...base, ordinaryUsageAllowed: false },
		[{ rateLimits: { limitId: "codex", primary: { usedPercent: 37 }, secondary: null } }]);
	assert.equal(original.limits?.[0]?.remaining, 63);
	t.mock.timers.tick(299999);
	const event = { rateLimits: { limitId: "optional", limitName: null, primary: { usedPercent: 0 } }, ordinaryUsageAllowed: true };
	const current = cache.updateRateLimits(event, original);
	assert.equal(current?.blocked, true);
	assert.deepEqual(current?.limits?.[2], { bucket: "Optional", remaining: 100, minutes: 10080, resetsAt: undefined });
	const next = cache.updateRateLimits({ rateLimits: { primary: { usedPercent: 41 } } }, original);
	assert.equal(next?.limits?.length, 4);
	assert.deepEqual(next?.limits?.[0], { bucket: "Codex", remaining: 59, minutes: 300, resetsAt: 1900000000000 });
	assert.equal(next?.limits?.[1].remaining, 50);
	assert.equal(original.limits?.[0]?.remaining, 63);
	t.mock.timers.tick(1);
	assert.equal(cache.peek(), undefined);
	assert.equal(cache.updateRateLimits(event), undefined);
});

test("Codex null ordinary permission cannot recover a blocked account or block a newly selected one", async t => {
	const { cache, read } = await account(t);
	const original = await read({ ...base, ordinaryUsageAllowed: false });
	const unknown = await read({ ...base, ordinaryUsageAllowed: null });
	assert.equal(unknown.blocked, true);
	assert.equal(cache.updateRateLimits({ rateLimits: extras }, original), undefined);
	assert.equal((await read({ ...base, accountId: "another", ordinaryUsageAllowed: null })).blocked, false);
	assert.equal((await read({ ...base, ordinaryUsageAllowed: false })).blocked, true);
	assert.equal((await read(base)).blocked, false);
	cache.invalidate();
	assert.equal(cache.updateRateLimits({ rateLimits: extras }), undefined);
});

test("Codex quota notifications forward only sanitized window values, never authorization or account data", () => {
	assert.deepEqual(sanitizeRateLimitUpdate({
		ordinaryUsageAllowed: false, accountId: "hidden", rateLimits: {
			...extras, limitName: "hidden@example.invalid", credits: { id: "hidden" },
			primary: { usedPercent: 150, windowDurationMins: -55, resetsAt: "private", stuff: "sensitive" },
		},
	}), { rateLimits: { limitId: "optional", primary: { usedPercent: 100 } } });
	for (const data of [null, {}, { rateLimits: [] }, { rateLimits: { primary: { usedPercent: NaN } } },
		{ rateLimits: { ...extras, limitId: "private@example.invalid" } }]) {
		assert.equal(sanitizeRateLimitUpdate(data), undefined);
	}
});
