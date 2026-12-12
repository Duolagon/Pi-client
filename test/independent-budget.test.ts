import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { DesktopService, type ServiceOptions } from "../src/backend.ts";
import type { ReviewBudget } from "../src/review-usage.ts";
import type { AuxiliaryCosts } from "../src/shared.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

interface Internals {
	reserveReviewCost(id: string, budget: ReviewBudget): Promise<() => Promise<void>>;
	beginAuxiliaryCharge(id: string, source: "commit" | "btw", model: { provider: string; id: string }): Promise<{
		add(message: unknown): void;
		finish(): Promise<void>;
	}>;
}

async function setup(t: TestContext) {
	const fixture = await createCoreFixture();
	const { dataDir, entry, project, root } = fixture;
	const events: { conversationId: string; costs: AuxiliaryCosts }[] = [];
	const options: ServiceOptions = {
		dataDir, executable: process.execPath, entry, env: { ...fixture.env, HOME: root },
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		onAuxiliaryCosts: event => events.push(event),
	};
	let service = new DesktopService({ ...options, initialProject: project });
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	const { active } = await service.initialize();
	assert.ok(active);
	const { id } = active;
	await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
	return {
		id, dataDir, events, service, internals: service as unknown as Internals,
		async limit() {
			const files = (await readdir(dataDir)).filter(name => name.startsWith("cost-" + id + "-") && name.endsWith(".txt"));
			assert.equal(files.length, 1);
			return Number(await readFile(join(dataDir, files[0]), "utf8"));
		},
		async restart() {
			await service.close();
			service = new DesktopService(options);
			assert.equal((await service.initialize()).active?.id, id);
			return service;
		},
	};
}

test("review totals lower the real Pi input limit immediately and across restart", { timeout: 45000 }, async t => {
	const { id, dataDir, service, internals, limit, restart } = await setup(t);
	const publish = async (source: string, spentUsd: number) => {
		const release = await internals.reserveReviewCost(id, { max: 0.03, spent: 0 });
		assert.ok(release);
		try {
			await mkdir(join(dataDir, source), { recursive: true });
			const record = source === "grail" ? { verdicts: [], sealedAt: [] } : { enabled: true, reviews: [] };
			await writeFile(join(dataDir, source, id + ".json"), JSON.stringify({ version: 1, ...record, spentUsd }));
		} finally { await release(); }
	};
	await publish("werewolf", 0.002738088);
	assert.ok(Math.abs(await limit() - 0.007261912) < 1e-12);
	await publish("grail", 0.00916728);
	const blocked = async (host: DesktopService) => {
		assert.equal(await limit(), 0);
		const prompt = await host.command({ type: "prompt", message: "must not send" }, id);
		assert.equal((prompt as { disposition: string }).disposition, "handled");
		assert.equal((await host.snapshot()).messages.length, 0);
		await assert.rejects(host.askBtw("must not send", id), /费用额度/);
		await assert.rejects((host as unknown as Internals).reserveReviewCost(id, { max: 0.03, spent: 0 }), /费用额度/);
	};
	await blocked(service);
	await blocked(await restart());
});

test("concurrent side and draft receipts count once without retaining text or resetting after restart", { timeout: 45000 }, async t => {
	const { id, dataDir, events, service, internals, limit, restart } = await setup(t);
	const model = { provider: "local", id: "model" };
	const sources = ["btw", "btw", "commit", "btw"] as const;
	const runs = await Promise.all(sources.map(source => internals.beginAuxiliaryCharge(id, source, model)));
	try {
		assert.ok(await limit() < 0.01);
		await assert.rejects(service.removeConversation(id), /侧问/);
		for (const [index, total] of [0.001, 0.002, 0.003].entries()) {
			runs[index].add({ role: "assistant", content: [{ type: "text", text: "private-content" }],
				usage: { input: 9, output: 2, cacheWrite: 3, cacheRead: 1, cost: { total } } });
		}
		runs[3].add({ role: "assistant", usage: { input: 0, output: 0, cost: { total: 0 } } });
	} finally { await Promise.all(runs.flatMap(run => [run.finish(), run.finish()])); }
	assert.ok(Math.abs(await limit() - 0.004) < 1e-12);
	const costs = { btw: 0.003, commit: 0.003, tokens: { input: 27, output: 6, cacheWrite: 9, cacheRead: 3, total: 45 } };
	assert.equal(events.length, 3);
	assert.deepEqual(events.at(-1), { conversationId: id, costs });
	assert.deepEqual((await service.snapshot()).auxiliaryCosts, costs);
	for (const source of new Set(sources)) {
		const json = await readFile(join(dataDir, source, id + ".json"), "utf8");
		assert.doesNotMatch(json, /private-content/);
		assert.equal(JSON.parse(json).archivedUsage.length, source === "btw" ? 2 : 1);
	}
	const next = await restart();
	assert.ok(Math.abs(await limit() - 0.004) < 1e-12);
	assert.equal((await next.snapshot()).messages.length, 0);
	const stats = await next.usageStats();
	assert.equal(stats.totals.tokens, 45);
	assert.equal(stats.totals.messages, 3);
	assert.equal(stats.totals.cost, 0.006);
	assert.deepEqual(stats.auxiliaryCosts, costs);
	assert.equal(stats.models[0].key, "local/model");
});

test("a concurrent reserve is not the reviewer ceiling and the next stage rechecks other spend", { timeout: 30000 }, async t => {
	const { id, internals, limit } = await setup(t);
	const budget: ReviewBudget = { max: 0.03, spent: 0 };
	const release = await internals.reserveReviewCost(id, budget);
	try {
		assert.equal(budget.max, 0.01);
		assert.ok(await limit() < budget.max);
		budget.spent = 0.002738088;
		const side = await internals.beginAuxiliaryCharge(id, "btw", { provider: "local", id: "test" });
		side.add({ usage: { input: 120, cost: { total: 0.006 } } });
		await side.finish();
		assert.ok(budget.refresh);
		await budget.refresh();
		assert.ok(Math.abs(budget.max - 0.004) < 1e-12);
		assert.ok(Math.abs(await limit() - (0.004 - budget.spent)) < 1e-12);
	} finally { await release(); }
});

test("a new cap applies when a previously uncapped request settles", { timeout: 30000 }, async t => {
	const { id, service, internals, limit } = await setup(t);
	await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: null });
	const side = await internals.beginAuxiliaryCharge(id, "btw", { provider: "local", id: "test" });
	try {
		await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
		assert.equal(await limit(), 0.01);
		side.add({ usage: { input: 120, cost: { total: 0.012 } } });
	} finally { await side.finish(); }
	assert.equal(await limit(), 0);
});
