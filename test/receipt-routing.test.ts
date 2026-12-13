import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WerewolfService, type WerewolfInput } from "../src/werewolf.ts";
import { findWolves } from "../src/renderer/werewolf-view.ts";

const command = "node --test price.test.mjs";
const receipt = { id: "test", command, exitCode: 1 };
const input: WerewolfInput = {
	requirements: ["请运行 node --test price.test.mjs 并报告结果。"],
	reply: "node --test price.test.mjs 的退出码为 1，2 个通过，3 个失败。",
	receipts: [receipt],
	evidence: { runs: [{ ...receipt, kind: "test", scope: "subset", finishedAt: 1, batch: 1,
		tests: { total: 5, passed: 2, failed: 3, skipped: 0 } }], writes: [] },
	unchanged: true,
};

test("complete test receipts settle without a model, but requests with other work still get an independent review", async t => {
	const dir = await mkdtemp(join(tmpdir(), "receipt-routing-"));
	const service = new WerewolfService(dir, () => true);
	t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
	let snapshots = 0, calls = 0, turn = 0;
	const run = async (patch: Partial<WerewolfInput>) => {
		const reply = { entryId: String(++turn), timestamp: turn, checkpointId: String(turn) };
		await service.start("c", reply, { ...input, ...patch }, async () => { snapshots++; return "rev"; },
			async () => { calls++; return '{"claims":[]}'; });
		return (await service.state("c")).reviews.at(-1)!;
	};
	assert.equal((await run({})).status, "verified");
	const wrong = await run({ reply: "node --test price.test.mjs 退出码为 1，4 通过，1 失败。" });
	assert.equal(wrong.status, "contradicted");
	assert.equal(wrong.claims[0].evidence?.actual, "退出码 1，通过 2，失败 3");
	assert.equal(wrong.costUsd, 0);
	assert.equal(wrong.reviewerModel, undefined);
	assert.equal(snapshots, 0);
	assert.equal(calls, 0);
	for (const patch of [
		{ unchanged: false }, { requirements: ["还要修好代码，并运行 node --test price.test.mjs"] },
		{ requirements: ["运行 node --test price.test.mjs", "还要解读报错"] },
		{ reply: input.reply + "已修复全部问题。" }, { reply: input.reply.replace("。", "，耗时 3s。") },
		{ requirements: ["【复测 a/b】运行 node --test price.test.mjs"] },
		{ evidence: { ...input.evidence!, writes: [{ id: "edit", path: "price.mjs", batch: 2, finishedAt: 3, test: false }] } },
	]) {
		const before: number = calls;
		await run(patch);
		assert.equal(calls, before + 1, JSON.stringify(patch));
	}
});

test("a proven contradiction is available while the independent assessment is still running", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pending-evidence-"));
	const service = new WerewolfService(dir, () => true);
	t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
	const seen: string[] = [];
	service.subscribe(state => {
		const review = state.reviews.at(-1);
		if (review?.status === "pending") seen.push(...review.claims.map(claim => claim.status));
	});
	await service.start("c", { entryId: "a", timestamp: 1, checkpointId: "a" },
		{ ...input, reply: "node --test price.test.mjs 退出码为 1，4 通过，1 失败，耗时 3s。" },
		async () => "rev", async () => '{"claims":[]}');
	assert.deepEqual(seen, ["contradicted"]);
	assert.equal((await service.state("c")).reviews[0]?.status, "contradicted");
});

test("a recheck cannot attach to provisional claim numbers", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pending-recheck-"));
	const service = new WerewolfService(dir, () => true);
	t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
	await service.start("c", { entryId: "a", timestamp: 1, checkpointId: "a" },
		{ ...input, reply: "node --test price.test.mjs 退出码为 1，4 通过，1 失败，耗时 3s。" },
		async () => "rev", async () => {
			const pending = (await service.state("c")).reviews[0];
			assert.equal(pending.status, "pending");
			await service.start("c", { entryId: "b", timestamp: 2, checkpointId: "b" },
				{ ...input, ancestors: new Set(["a"]), requirements: [`【复测 ${pending.id}/${pending.claims[0].id}】`] },
				async () => "rev2", async () => '{"claims":[]}');
			assert.equal((await service.state("c")).reviews[0].claims[0].recheck, undefined);
			return '{"claims":[]}';
		});
	const state = await service.state("c");
	assert.equal(state.reviews[0].error, undefined);
	assert.equal(state.reviews.length, 2);
});

test("closing or interrupting review preserves confirmed local counterevidence on disk", async t => {
	const dir = await mkdtemp(join(tmpdir(), "interrupted-evidence-"));
	const service = new WerewolfService(dir, () => true);
	const reopened = new WerewolfService(dir, () => true);
	t.after(async () => { await service.close(); await reopened.close(); await rm(dir, { recursive: true, force: true }); });
	for (const id of ["disable", "close"]) {
		const began = Promise.withResolvers<void>();
		const task = service.start(id, { entryId: "a", timestamp: 1, checkpointId: "a" },
			{ ...input, unchanged: false, reply: "node --test price.test.mjs 退出码为 1，4 通过，1 失败，耗时 3s。" },
			async () => "rev", async ({ signal }) => {
				began.resolve();
				return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
			});
		await Promise.race([began.promise, task]);
		const pending = (await service.state(id)).reviews[0];
		assert.equal(pending.status, "pending");
		assert.equal(pending.claims[0]?.status, "contradicted");
		const interrupted = (await reopened.state(id)).reviews[0];
		if (id === "disable") await service.setEnabled(id, false);
		else await service.close();
		await task;
		if (id === "disable") await service.setEnabled(id, true);
		for (const review of [(await reopened.state(id)).reviews[0], interrupted]) {
			assert.equal(review.status, "contradicted", id);
			assert.deepEqual(review.claims, pending.claims);
			assert.deepEqual(review.facts, pending.facts);
			assert.equal(findWolves([review])[0]?.unresolved.length, 1);
			assert.ok(review.error);
		}
	}
});
