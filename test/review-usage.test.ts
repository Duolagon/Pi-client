import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { DesktopService } from "../src/backend.ts";
import { addReviewUsage, type ReviewBudget } from "../src/review-usage.ts";
import type { GrailEvent } from "../src/shared.ts";
import { UsageStatsCollector } from "../src/usage-stats.ts";
import { WerewolfService } from "../src/werewolf.ts";

const model = { provider: "local", id: "review" };
const usage = { input: 10, output: 2, cacheRead: 4, cacheWrite: 0 };

async function tempDir(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "pi-review-usage-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

// Use the production review lifecycle, atomic storage and stats with an offline model and project.
function host(dir: string, modelStep?: (budget: ReviewBudget, signal: AbortSignal) => Promise<string>, timeout = 30) {
	const service: DesktopService = Object.assign(Object.create(DesktopService.prototype), {
		options: { dataDir: dir }, operation: Promise.resolve(), runtimes: new Map(),
		store: { conversations: [{ id: "c", project: dir }], tasks: [], settings: { grailEnabled: true, grailModel: model, grailTimeoutSec: timeout } },
		childIndependentSpend: new Map(),
		usage: new UsageStatsCollector(), external: { usageRecords: () => [] },
		grailWrites: new Map(), grailRuns: new Map(), grailListeners: new Set(),
		grailWish: async () => ({ wish: 0, since: 0, checkpoint: { id: "cp" }, readiness: "ready" }),
		grailRequirements: async () => ({ requirements: ["PRIVATE_REQUIREMENT"] }),
		isProjectTrusted: () => true,
		git: {
			diffToWorktree: async () => ({
				files: [{ path: "sum.js", diff: "@@ -1 +1 @@\n-return a - b;\n+return a + b;" }],
				objective: { project: dir },
			}),
			hasWorktreeChanges: async () => true, materializeBefore: async () => {},
		},
		grailObjective: async () => ({ status: "pass", runs: [] }),
		grailModelRun: async (_cwd: string, _model: unknown, _prompt: string, budget: ReviewBudget, _deadline: number, signal: AbortSignal) =>
			modelStep?.(budget, signal) ?? "{}",
	});
	return service;
}

function terminal(service: DesktopService) {
	const end = Promise.withResolvers<GrailEvent>();
	const unsubscribe = service.subscribeGrail(event => {
		if (event.type === "grail_failed" || event.type === "grail_verdict") {
			unsubscribe();
			end.resolve(event);
		}
	});
	return end.promise;
}

for (const stop of ["cancel", "timeout"] as const) {
	test(`Grail retains settled steps after ${stop} without publishing an incomplete verdict`, { timeout: 5000 }, async t => {
		const dir = await tempDir(t);
		const reached = Promise.withResolvers<void>();
		let calls = 0;
		const service = host(dir, async (budget, signal) => {
			addReviewUsage(budget, usage, 0.000013);
			if (++calls === 1) return JSON.stringify({
				rootCause: "sign", cutPoint: "sum", files: ["sum.js"], sizeEstimate: "1",
				hardSpots: ["zero"], tests: ["addition"],
			});
			reached.resolve();
			return new Promise<string>((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		}, stop === "timeout" ? 0.5 : 30);
		const published = terminal(service);
		await service.startGrail("c");
		await Promise.race([reached.promise, published.then(event => {
			throw new Error("Grail stopped before reaching the second step: " + event.type);
		})]);
		if (stop === "cancel") assert.equal(await service.cancelGrail("c"), true);
		const event = await published;
		assert.equal(event.type, "grail_failed");
		assert.equal(event.cancelled, stop === "cancel");
		const restarted = host(dir);
		const report = await restarted.usageStats();
		assert.equal(report.totals.messages, 2);
		assert.equal(report.totals.tokens, 32);
		assert.equal(report.models[0].key, "local/review");
		assert.equal(report.reviewCosts?.grail, 0.000026);
		const state = await restarted.grailState("c");
		assert.equal(state.spentUsd, 0.000026);
		assert.equal(state.verdicts.length, 0);
		const raw = await readFile(join(dir, "grail", "c.json"), "utf8");
		assert.doesNotMatch(raw, /PRIVATE_REQUIREMENT|sum\.js/);
	});
}

test("Grail evicts report text while preserving costs, legacy entries and new usage exactly once", async t => {
	const dir = await tempDir(t);
	await mkdir(join(dir, "grail"));
	const file = join(dir, "grail", "c.json");
	const verdicts = Array.from({ length: 200 }, (_, index) => ({
		id: String(index), grade: "grail", finishedAt: Date.now(), model, costUsd: 0.125,
		requirement: [index === 0 ? "OLD_REQUIREMENT" : "sum"],
	}));
	await writeFile(file, JSON.stringify({ version: 1, sealedAt: [], verdicts }));
	const service = host(dir, async budget => {
		addReviewUsage(budget, usage, 0.000013);
		return "{}";
	});
	const published = terminal(service);
	await service.startGrail("c");
	assert.equal((await published).type, "grail_verdict");
	assert.doesNotMatch(await readFile(file, "utf8"), /OLD_REQUIREMENT/);
	const restarted = host(dir);
	const state = await restarted.grailState("c");
	assert.equal(state.verdicts.length, 200);
	const report = await restarted.usageStats();
	assert.equal(report.reviewCosts?.legacy, 200);
	assert.equal(report.totals.messages, 1);
	assert.equal(report.totals.cost, 25.000013);
	assert.equal(state.spentUsd, report.totals.cost);
});

test("cancelling while publishing saves only the charge, then a new judgement settles independently", { timeout: 10000 }, async t => {
	const dir = await tempDir(t);
	const service = host(dir, async budget => {
		addReviewUsage(budget, usage, 0.001);
		return "{}";
	});
	const storage = service as unknown as { atomicJson(path: string, data: unknown, publish?: () => void): Promise<void> };
	const atomic = storage.atomicJson.bind(service);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	storage.atomicJson = async (path, data, publish) => {
		if (publish) {
			entered.resolve();
			await release.promise;
		}
		await atomic(path, data, publish);
	};
	const premature = terminal(service);
	await service.startGrail("c");
	await Promise.race([entered.promise, premature.then(event => {
		throw new Error("Grail stopped before atomic publish: " + event.type);
	})]);
	const cancelled = service.cancelGrail("c");
	release.resolve();
	assert.equal(await cancelled, true);
	assert.equal((await service.grailState("c")).verdicts.length, 0);
	const published = terminal(service);
	const next = await service.startGrail("c");
	assert.equal((await published).type, "grail_verdict");
	const restarted = host(dir);
	const state = await restarted.grailState("c");
	assert.deepEqual(state.verdicts.map(item => item.id), [next.id]);
	assert.equal(state.spentUsd, 0.002);
	const report = await restarted.usageStats();
	assert.equal(report.totals.messages, 2);
	assert.equal(report.totals.cost, state.spentUsd);
});

test("ledger de-duplicates archived charges and never re-dates prior spend into today's usage", async t => {
	const dir = await tempDir(t);
	await mkdir(join(dir, "werewolf"));
	const file = join(dir, "werewolf", "c.json");
	const charge = { id: "same", at: Date.now(), model: "local/review", usage: { ...usage, messages: 1, cost: 0.125 } };
	await writeFile(file, JSON.stringify({
		version: 1, enabled: true, spentUsd: 1, archivedUsage: [charge, charge, { ...charge, id: "expired", at: 1 }],
		reviews: [{ id: charge.id, status: "verified", createdAt: charge.at, reviewerModel: charge.model, usage: charge.usage }],
	}));
	const service = new WerewolfService(dir, () => true);
	t.after(() => service.close());
	const state = await service.setBudget("c", 1);
	assert.equal(state.spentUsd, 1);
	assert.deepEqual(JSON.parse(await readFile(file, "utf8")).archivedUsage, []);
	const report = await host(dir).usageStats({ days: 365 });
	assert.equal(report.totals.messages, 1);
	assert.equal(report.totals.cost, 0.125);
});

test("concurrent Werewolf settlements survive report rotation and a free skipped check", async t => {
	const dir = await tempDir(t);
	const service = new WerewolfService(dir, () => true);
	t.after(() => service.close());
	const reply = (i: number) => ({ entryId: String(i), timestamp: i, checkpointId: "cp" });
	const input = { requirements: ["sum"], reply: "ok", receipts: [], reviewerModel: "local/review" };
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const first = service.start("c", reply(0), input, async () => "rev", async ({ budget }) => {
		entered.resolve();
		await release.promise;
		addReviewUsage(budget, usage, 0.002);
		return '{"claims":[]}';
	});
	try {
		await entered.promise;
		await Promise.all(Array.from({ length: 31 }, (_, i) =>
			service.start("c", reply(i + 1), input, async () => "rev", async ({ budget }) => {
				addReviewUsage(budget, usage, 0.001);
				return '{"claims":[]}';
			})));
	} finally {
		release.resolve();
		await first;
	}
	await service.recordSkipped("c", reply(32), "no code");
	const restarted = new WerewolfService(dir, () => true);
	t.after(() => restarted.close());
	const state = await restarted.setBudget("c", 1);
	assert.equal(state.reviews.length, 30);
	assert.ok(Math.abs((state.spentUsd ?? 0) - 0.033) < 1e-10);
	const report = await host(dir).usageStats();
	assert.equal(report.totals.messages, 32);
	assert.equal(report.totals.tokens, 512);
	assert.ok(Math.abs(report.reviewCosts!.werewolf - 0.033) < 1e-10);
});

test("review boundaries honor inherited and still-active sandbox profiles without loading a tool registry", async t => {
	const dir = await tempDir(t);
	const service = host(dir) as unknown as {
		store: { tasks: { conversationId: string; parentConversationId: string }[]; taskPolicies: Record<string, { sandbox: boolean }> };
		runtimes: Map<string, { sandboxProfileFile: string }>;
		protectedDiff(owner: string, project: string, files: { path: string }[]): boolean;
	};
	const protectedFile = () => service.protectedDiff("child", dir, [{ path: "lib/.env.production" }]);
	service.store.tasks.push({ conversationId: "child", parentConversationId: "c" });
	assert.equal(protectedFile(), false);
	service.store.taskPolicies = { c: { sandbox: true } };
	assert.equal(protectedFile(), true);
	service.store.taskPolicies = {};
	service.runtimes.set("c", { sandboxProfileFile: "temporary-profile" });
	assert.equal(protectedFile(), true);
	assert.equal(service.protectedDiff("child", dir, [{ path: ".env.example" }]), false);
	service.runtimes.clear();
	assert.equal(protectedFile(), false);
});
