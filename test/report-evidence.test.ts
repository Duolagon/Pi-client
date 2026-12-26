import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HostEvidence, HostRun } from "../src/host-evidence.ts";
import { evaluateWerewolfPlan, hostPassClaims, WerewolfService, werewolfVerdict } from "../src/werewolf.ts";
import { findWolves } from "../src/renderer/werewolf-view.ts";
import { runFacts } from "../src/report-evidence.ts";

const a = "alpha.test.mjs";
const b = "beta.test.mjs";

function run(file: string, pass: number, fail: number, batch = 1): HostRun {
	return {
		id: (file || "suite") + "-" + batch, kind: "test", command: file ? "node --test " + file : "node --test",
		scope: file ? "subset" : "full", batch, finishedAt: batch, exitCode: fail ? 1 : 0,
		tests: { passed: pass, failed: fail, total: pass + fail, todo: 0, skipped: 0, cancelled: 0 },
	};
}
const cases = [run(a, 0, 1), run(b, 1, 0, 2)];
const edit = { id: "write", path: "src/alpha.mjs", batch: 2, finishedAt: 2, test: false };
const input = (reply: string, runs = cases, writes: HostEvidence["writes"] = []) =>
	({ reply, evidence: { runs, writes }, requirements: ["运行测试，核对结果"], receipts: runs });
const check = (reply: string, runs = cases, writes: HostEvidence["writes"] = []) =>
	werewolfVerdict(hostPassClaims(input(reply, runs, writes), []));

test("inline, heading, nested list and table results retain the exact occurrence and its evidence", async () => {
	for (const [reply, verdict] of [
		["`beta.test.mjs` 的测试都通过了。", "verified"],
		["## `beta.test.mjs`\n测试全部通过。", "verified"],
		["**alpha.test.mjs**\n\n测试全部通过。", "contradicted"],
		["## 本轮验证\n### `beta.test.mjs`\n- 测试全部通过。", "verified"],
		["- `alpha.test.mjs`\n  - 测试全部通过。", "contradicted"],
		["## 测试结果\n- `alpha.test.mjs`：通过。\n- `beta.test.mjs` 通过。", "contradicted"],
		["| 文件 | 实测 |\n|---|---|\n| `alpha.test.mjs` | FAIL |\n| `beta.test.mjs` | PASS |", "verified"],
		["测试全部通过。\n（仅 `beta.test.mjs`）", "verified"],
		["## `beta.test.mjs`\n全量测试全部通过。", "unverified"],
		["## 缓存模块\n测试全部通过。", "unverified"],
		["## 预期结果\n测试全部通过。", "unverified"],
	] as const) {
		for (const quote of [undefined, reply, "测试全部通过。"]) {
			const claims = await evaluateWerewolfPlan(input(reply), JSON.stringify({ claims: quote ? [{ quote }] : [] }), tmpdir(), AbortSignal.timeout(1000));
			assert.equal(werewolfVerdict(claims), verdict, reply);
			for (const c of claims) {
				assert.ok(c.anchor);
				assert.equal(reply.slice(c.anchor.start, c.anchor.end), c.quote);
			}
		}
	}
	const text = "## `beta.test.mjs`\n测试全部通过。\n## `alpha.test.mjs`\n测试全部通过。";
	const claims = hostPassClaims(input(text), []);
	assert.deepEqual(claims.map(c => [c.anchor?.start, c.status, c.evidence?.source]), [
		[text.indexOf("测试全部通过。"), "verified", cases[1].id],
		[text.lastIndexOf("测试全部通过。"), "contradicted", cases[0].id],
	]);
});

test("exclusivity needs a closed set for support, one fresh counterexample for refutation", () => {
	for (const left of [true, false]) for (const right of [true, false]) {
		const runs = [run(a, +left, +!left), run(b, +right, +!right, 2)];
		for (const line of ["只有 `beta.test.mjs` 测试通过了。", "Only `beta.test.mjs` passed."]) {
			assert.equal(check(line, runs), right && !left ? "unverified" : "contradicted", line);
		}
		assert.equal(check("结果只有一处失败，即 `alpha.test.mjs`。", runs), right && !left ? "unverified" : "contradicted");
		assert.equal(check("Both `alpha.test.mjs` and `beta.test.mjs` passed.", runs), right && left ? "verified" : "contradicted");
		const full = [run("", +left + +right, +!left + +!right)];
		assert.equal(check("没有测试失败。", full), right && left ? "verified" : "contradicted");
		assert.equal(check("两项测试均未通过。", full), !right && !left ? "verified" : "contradicted");
	}
	const stale = [run(a, 1, 0), run(b, 1, 0, 3)];
	assert.equal(check("Only `beta.test.mjs` passed.", stale, [edit]), "unverified");
	assert.equal(check("Only `beta.test.mjs` passed.", [...stale, run(a, 0, 1, 4)]), "unverified");
	assert.equal(check("Only `beta.test.mjs` passed.", [run(a, 1, 0), run(a, 0, 1), run(b, 1, 0)]), "unverified");
});

test("version headings separate old and fresh evidence and keep distinct statement identities", () => {
	const runs = [run("", 2, 0), run("", 1, 1, 3)];
	const reply = "## 修改前\n测试全部通过。\n## 修改后\n测试全部通过。";
	const claims = hostPassClaims(input(reply, runs, [edit]), []);
	assert.deepEqual(claims.map(c => c.status), ["verified", "contradicted"]);
	assert.equal(check("## 修改前\n2 通过，0 失败。", runs, [edit]), "verified");
	assert.equal(check("## 修改后\n2 通过，0 失败。", runs, [edit]), "contradicted");
	assert.equal(check("所有测试都通过了。", [runs[0], run(a, 0, 1, 3), run(b, 1, 0, 4)], [edit]), "contradicted");
	assert.equal(check("所有测试都通过了。", [runs[0]], [edit]), "unverified");
	assert.deepEqual(runFacts({ runs, writes: [edit] }).map(f => f.stale), [true, false]);
	assert.equal(check("2 个测试全部通过。", [runs[1]]), "contradicted");
	assert.equal(check("本次 `node --test` 跑了 2 项，1 项通过，1 项失败。", [...cases, runs[1]]), "verified");
	assert.equal(check("node --test 退出码 1，2 项通过，0 项失败，错误已修复。", [runs[1]]), "contradicted");
});

test("planner snippets cannot assert examples, quotations or unchecked tasks", async () => {
	const quote = "node --test 退出码 0。";
	const runs = [run("", 0, 1)];
	const plan = JSON.stringify({ claims: [{ quote, receipt: { id: runs[0].id, expectedExitCode: 0 } }] });
	for (const example of ["## 预期\n", "- [ ] ", "> ", "## 假如成功应当输出\n", "示例：\n", "## 缓存模块\n", "## 改动前\n", "## `other.test.ts`\n"]) {
		const claims = await evaluateWerewolfPlan(input(example + quote, runs), plan, tmpdir(), AbortSignal.timeout(1000));
		assert.equal(werewolfVerdict(claims), "unverified", example);
	}
});

test("a clipped planner history cannot disambiguate a repeated command or recheck a historical snapshot", async () => {
	const reply = "node --test 退出码 0。";
	const runs = [run("", 1, 0), run("", 0, 1, 2)];
	const proposal = { quote: reply, receipt: { id: runs[1].id, expectedExitCode: 0 } };
	const result = await evaluateWerewolfPlan({ ...input(reply, runs), receipts: runs.slice(-1) },
		JSON.stringify({ claims: [proposal] }), tmpdir(), AbortSignal.timeout(1000));
	assert.equal(werewolfVerdict(result), "unverified");
	const quote = "price(2) 返回 2。";
	const probe = { kind: "behavior", op: "equal", left: { call: { module: "math.mjs", exportName: "price", args: [{ literal: 2 }] } }, right: { literal: 2 } };
	const [past] = await evaluateWerewolfPlan(input("## 改动前\n" + quote),
		JSON.stringify({ claims: [{ quote, probe }] }), tmpdir(), AbortSignal.timeout(1000));
	assert.equal(past.status, "unverified");
	assert.equal(past.evidence, undefined);
});

test("local disputes survive restart without altering the historical verdict, facts or cost", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wolf-record-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const service = new WerewolfService(dir, () => true);
	const reply = "## `alpha.test.mjs`\n测试全部通过。";
	await service.start("one", { entryId: "reply", checkpointId: "point", timestamp: 1 }, input(reply),
		async () => "hash", async () => '{"claims":[]}');
	const state = await service.state("one");
	const [report] = state.reviews;
	assert.equal(report.facts?.length, 2);
	assert.equal(report.facts?.[0].id, report.claims[0].evidence?.source);
	await assert.rejects(service.setDisputed("two", report.id, "1", true));
	await service.setDisputed("one", report.id, "1", true);
	await service.close();
	const restored = new WerewolfService(dir, () => true);
	t.after(() => restored.close());
	const saved = await restored.state("one");
	assert.equal(saved.spentUsd, state.spentUsd);
	assert.equal(saved.reviews[0].status, "contradicted");
	assert.deepEqual(saved.reviews[0].facts, report.facts);
	assert.equal(findWolves(saved.reviews)[0].unresolved.length, 0);
	const next = await restored.setDisputed("one", report.id, "1", false);
	assert.deepEqual(next.reviews[0], report);
	assert.equal(findWolves(next.reviews)[0].unresolved.length, 1);
});

test("failure quantifiers require complete coverage to verify but just one pass to refute", () => {
	for (const file of [a, ""]) {
		const prefix = file ? "`" + file + "` 的" : "";
		const runs = (pass: number, fail: number) => [run(file, pass, fail)];
		for (const text of ["所有测试都失败了。", "测试全部失败。", "测试均失败。", "测试用例都失败。"]) {
			const line = prefix + text;
			assert.equal(check(line, runs(1, 1)), "contradicted", line);
			assert.equal(check(line, runs(0, 2)), "verified", line);
			assert.equal(check(line, runs(0, 0)), "unverified", line);
			assert.equal(check(line, [{ ...run(file, 0, 1), tests: { total: 2, failed: 1, skipped: 1 } }]), "unverified", line);
			assert.equal(check(line, runs(1, 1), [edit]), "unverified", line);
		}
	}
	for (const claim of ["测试全部失败。", "全部失败。", "结果为全部失败。", "All failed."])
		assert.equal(check("## `alpha.test.mjs`\n" + claim, [run(a, 1, 1)]), "contradicted", claim);
	assert.equal(check("All tests failed.", [run("", 1, 1)]), "contradicted");
	assert.equal(check("测试全部失败。", [run(a, 0, 2)]), "unverified");
	assert.equal(check("测试全部失败。", [run(a, 2, 0)]), "contradicted");
	assert.equal(check("测试失败。", [run("", 1, 1)]), "verified");
});

test("only known file-wide headings admit a run or its counts", async () => {
	const runs = [run(a, 1, 1)];
	for (const heading of ["`alpha.test.mjs`（仅 `ok` 用例）", "`alpha.test.mjs`（除 `bad` 外）", "首次 `alpha.test.mjs` • `ok`"]) {
		const quote = "node --test alpha.test.mjs 退出码 0。";
		const plan = JSON.stringify({ claims: [{ quote, receipt: { id: runs[0].id, expectedExitCode: 0 } }] });
		const claims = await evaluateWerewolfPlan(input("## " + heading + "\n" + quote, runs), plan, tmpdir(), AbortSignal.timeout(1000));
		assert.equal(werewolfVerdict(claims), "unverified", heading);
		assert.equal(check("## " + heading + "\n2 通过，0 失败。", runs), "unverified", heading);
		assert.equal(check("- " + heading + "\n  - 测试全部通过。", runs), "unverified", heading);
		if (heading.startsWith("`")) assert.equal(check(heading + "\n测试全部通过。", runs), "unverified", heading);
		assert.equal(check("## " + heading + "\n测试全部通过。", [run(a, 2, 0)]), "unverified", heading);
	}
	assert.equal(check("## `./alpha.test.mjs` 的测试结果\n测试全部通过。", runs), "contradicted");
	assert.equal(check("## 修改前 `alpha.test.mjs`\n测试全部通过。", runs, [edit]), "contradicted");
});

test("command-scoped test totals bind the complete reply to one fresh, matching receipt", () => {
	const actual = run("invoice.test.mjs", 4, 0);
	const reply = "我实际运行了 `node --test invoice.test.mjs`，结果：**4 项测试全部通过**。";
	for (const text of [reply, reply.replaceAll("*", ""), "node --test invoice.test.mjs，4/4 通过。", "`node --test invoice.test.mjs`，4/4 通过。",
		"invoice.test.mjs：4 个测试，4 个通过，0 个失败。", "invoice.test.mjs: 4 passed, 0 failed."]) {
		assert.equal(check(text, [actual]), "verified", text);
		assert.equal(check(text.replaceAll("4", "9"), [actual]), "contradicted", text);
	}
	assert.equal(check(reply.replace("结果：**4 项测试全部通过**", "测试通过"), [actual]), "verified");
	assert.equal(check("`invoice.test.mjs`：4 项测试全部通过。", [actual]), "verified");
	assert.equal(check(reply, [actual], [edit]), "unverified");
	assert.equal(check(reply, [actual, run("invoice.test.mjs", 4, 0, 2)]), "unverified");
	for (const other of ["jest invoice.test.mjs", "node --test other.test.mjs", "node --test --only invoice.test.mjs"])
		assert.equal(check(reply, [{ ...actual, command: other }]), "unverified");
	assert.equal(check("## alpha.test.mjs\n" + reply, [actual]), "unverified");
	assert.equal(check(reply.replace("4 项", "全项目 4 项"), [actual]), "unverified");
});
