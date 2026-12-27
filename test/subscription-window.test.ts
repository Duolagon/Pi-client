import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { resolveSubscriptionWindows } from "../src/chatgpt-account.ts";
import { withWindowPreference, restoreSubscriptionWindows, activeSubscriptionWindow, subscriptionWindowOptions, subscriptionModels, subscriptionSettings, subscriptionWindow, unknownSubscriptionWindow } from "../src/chatgpt-types.ts";
import { subscriptionProvider } from "../src/multi-controller-provider.ts";

test("subscription windows follow the exact CLI catalog, never a maximum, alias or foreign cache entry", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-test-capacity-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const env = { CODEX_HOME: dir };
	const path = join(dir, "models_cache.json");
	const legacy = subscriptionModels([
		{ model: "gpt-current", contextWindow: 272000, maxContextWindow: 872000 },
		{ id: "gpt-legacy", efforts: ["high"] },
		{ id: "gpt-other" },
		{ id: "gpt-max-only", max_context_window: 872000 },
		{ id: "gpt-invalid", contextWindow: -123 },
	]);
	assert.equal(subscriptionWindow(legacy[1]), unknownSubscriptionWindow);
	await writeFile(path, JSON.stringify({ models: [
		{ slug: "gpt-current", context_window: 600000 },
		{ slug: "gpt-legacy", context_window: 500000, effective_context_window_percent: 95, max_context_window: 872000, instructions: "private data" },
		{ slug: "gpt-other-2", context_window: 500000 },
		{ slug: "gpt-invalid", context_window: 1e12 },
	]}));
	const models = await resolveSubscriptionWindows(legacy, env);
	assert.equal(models.length, 5);
	assert.deepEqual(models.map(subscriptionWindow), [272000, 475000, 128000, 128000, 128000]);
	assert.equal(models[1].contextSource, "cache");
	assert.doesNotMatch(JSON.stringify(models), /private data/);
	assert.deepEqual(subscriptionSettings({ enabled: true, models })?.models, models);
	assert.deepEqual(subscriptionProvider(models, async () => undefined).models?.map(m => m.contextWindow), models.map(subscriptionWindow));
	await writeFile(path, JSON.stringify({ models: [{ slug: "gpt-legacy", context_window: 272000 }] }));
	const next = await resolveSubscriptionWindows(models, env);
	assert.equal(subscriptionWindow(next[1]), 272000);
	assert.equal(next[1].effectiveContextWindowPercent, undefined);
	await writeFile(path, "{");
	assert.deepEqual(await resolveSubscriptionWindows(legacy, env), legacy);
});

test("effective windows survive persisted settings without applying the percentage twice", () => {
	const data = subscriptionModels([{ id: "gpt-test", context_window: 272000, effective_context_window_percent: 95 }]);
	assert.equal(subscriptionWindow(subscriptionModels(data)[0]), 258400);
	assert.equal(subscriptionWindow(subscriptionModels([{ id: "gpt-b", contextWindow: 500000, effectiveContextWindowPercent: 180 }])[0]), 500000);
});

test("only Pi preferences can select a supported window and stale limits cannot survive a catalog downgrade", () => {
	const [base] = subscriptionModels([{ id: "gpt-valid", contextWindow: 272000, maxContextWindow: 872000,
		windowOverride: 872000, effectiveContextWindowPercent: 95 }]);
	assert.equal(base.windowOverride, undefined);
	assert.deepEqual(subscriptionWindowOptions(base), [272000, 500000, 872000]);
	const choice = withWindowPreference(base, 872000);
	assert.equal(subscriptionWindow(choice), 828400);
	assert.equal(activeSubscriptionWindow(choice, 828400), 872000);
	assert.equal(activeSubscriptionWindow(choice, 258400), undefined);
	assert.equal(withWindowPreference(choice, "872000").windowOverride, undefined);
	assert.equal(withWindowPreference(choice, 272000).windowOverride, undefined);
	for (const fresh of [{ ...base, maxContextWindow: 500000 }, { ...base, maxContextWindow: undefined }, { ...base, id: "gpt-other" }])
		assert.equal(restoreSubscriptionWindows([fresh], [choice])[0].windowOverride, undefined);
	assert.equal(subscriptionSettings({ enabled: true, models: [{ ...choice, windowOverride: 123456789 }] })?.models[0].windowOverride, undefined);
});
