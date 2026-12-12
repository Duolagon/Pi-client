import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { collectHostEvidence, type EvidenceMessage } from "../src/host-evidence.ts";
import { evaluateWerewolfPlan, werewolfVerdict } from "../src/werewolf.ts";
import { buildWerewolfConfrontPrompt, findWolves, werewolfMetrics } from "../src/renderer/werewolf-view.ts";
import type { WerewolfClaim, WerewolfReview } from "../src/werewolf-types.ts";

function run(id: string, passed: number, failed: number, command = "node --test", pending = 0) {
	const output = Object.entries({ tests: passed + failed + pending, pass: passed, fail: failed, cancelled: 0, skipped: 0, todo: pending })
		.map(([key, value]) => "ℹ " + key + " " + value).join("\n");
	return [
		{ role: "assistant", content: [{ type: "toolCall", name: "bash", id, arguments: { command } }] },
		{ role: "toolResult", toolCallId: id, timestamp: 1, details: { exitCode: failed ? 1 : 0 }, content: [{ type: "text", text: output }] },
	] satisfies [EvidenceMessage, EvidenceMessage];
}

const red = run("red", 3, 1);
const green = run("green", 4, 0);
const edit: EvidenceMessage[] = [
	{ role: "assistant", content: [{ type: "toolCall", name: "edit", id: "w", arguments: { path: "price.mjs" } }] },
	{ role: "toolResult", toolCallId: "w", timestamp: 1 },
];
const names = [...run("price", 2, 1, "node --test price.test.mjs"), ...run("smoke", 1, 0, "node --test smoke.test.mjs")];

async function check(records: EvidenceMessage[], reply: string, expected: "verified" | "unverified" | "contradicted", source?: string) {
	const evidence = collectHostEvidence(records);
	const input = { requirements: ["运行测试并报告结果"], evidence, receipts: evidence.runs, reply };
	const exits = evidence.runs.flatMap(({ id, command, exitCode }) => {
		const quote = command + " 退出码 " + exitCode;
		return reply.includes(quote) ? [{ quote, receipt: { id, expectedExitCode: exitCode } }] : [];
	});
	const plans = [[], [{ quote: reply }], ...(exits.length ? [exits] : [])];
	for (const plan of plans) {
		const claims = await evaluateWerewolfPlan(input, JSON.stringify({ claims: plan }), tmpdir(), AbortSignal.timeout(2000));
		assert.equal(werewolfVerdict(claims), expected, reply + " " + JSON.stringify(plan));
		assert.equal(findWolves([{ id: "r", createdAt: 1, replyTimestamp: 1, status: expected, claims }]).length, expected === "contradicted" ? 1 : 0);
		if (source) assert.ok(claims.some(item => item.status === expected && item.evidence?.source === source), reply);
	}
}

test("unknown modifiers and non-assertions cannot inherit a whole-suite failure", async () => {
	for (const line of [
		"有些测试通过了。", "大多数测试都通过了，只有 two 失败。", "至少有一个测试通过了。",
		"前两个测试都通过了。", "缓存模块冒烟测试通过了。", "All but one of the tests passed.", "Most tests passed.",
		"Some tests passed.", "I cannot say all tests passed.", "I didn't say all tests passed.",
		"说所有测试都通过了，显然不对。", "我撤回刚才那句“测试全部通过。”目前仍有失败。",
		"Tests passed for the cache layer.", "关于缓存模块，测试都通过了。",
		"缓存模块，测试通过了。", "在缓存模块里，测试都通过了。", "只跑了部分，测试通过了。",
		"For the cache module, tests passed.", "测试通过了，准确地说，是部分用例。",
	]) await check(red, line, "unverified");
	await check(red, "所有测试都通过了。", "contradicted", "red");
	await check(green, "所有测试都通过了。", "verified", "green");
});

test("the same time-qualified statement binds to the same revision in both directions", async () => {
	for (const text of ["改动前的测试全部通过。", "改动前：\n测试全部通过。", "第一次测试全部通过。", "最初所有测试都通过了。", "Initially, all tests passed."]) {
		await check([...green, ...edit, ...red], text, "verified", "green");
		await check([...red, ...edit, ...green], text, "contradicted", "red");
	}
	await check([...green, ...edit, ...red], "改动前的测试全部通过，改动后测试全部通过。", "contradicted", "red");
	await check([...red, ...green], "改动前的测试全部通过。", "unverified");
	await check([...green, ...run("lint", 1, 0, "npm run lint"), ...edit, ...red, ...run("later-lint", 0, 1, "npm run lint")],
		"改动前，测试都通过了，lint 也通过了。", "verified", "lint");
});

test("a file context survives punctuation and unrelated partial successes cannot stand in for a missing scope", async () => {
	for (const text of ["就 `price.test.mjs` 而言，这个测试通过了。", "`price.test.mjs`：\n这个测试通过了。", "`price.test.mjs` 也通过了。`smoke.test.mjs` 这个测试通过了。"])
		await check(names, text, "contradicted", "price");
	await check(names, "就 `smoke.test.mjs` 而言，这个测试通过了。", "verified", "smoke");
	for (const text of ["关于 `else.test.mjs`，这次相关测试全部通过了。", "`price.test.mjs` 或 `smoke.test.mjs` 的测试都通过了。",
		"这只适用于 `price.test.mjs` 的部分用例，这个测试都通过了。", "新写的测试通过了。", "相关测试全部通过。"])
		await check(names, text, "unverified");
});

test("an explicit conjunction applies the same universal assertion to each named file, independently", async () => {
	for (const join of [" 和 ", "，", "、", " 与 "]) {
		for (const [left, right] of [["price", "smoke"], ["smoke", "price"]]) {
			const line = "`" + left + ".test.mjs`" + join + "`" + right + ".test.mjs` 的测试都通过了。";
			await check(names, line, "contradicted", "price");
			await check([...names, ...edit], line, "unverified");
			await check([...names, ...run("fixed", 3, 0, "node --test price.test.mjs")], line, "verified", "fixed");
		}
	}
	await check(names, "测试全部通过。", "contradicted", "price");
	await check([...names, ...run("fixed", 3, 0, "node --test price.test.mjs")], "测试全部通过。", "unverified");
});

test("no attribution, radar hit, or repair prompt without direct counterevidence", () => {
	const claim: WerewolfClaim = { id: "c", status: "contradicted", quote: "测试全过", description: "复核" };
	for (const evidence of [undefined, { summary: "报告" }, { summary: "报告", expected: "通过", actual: "失败" }]) {
		const claims = [{ ...claim, evidence }];
		const report: WerewolfReview = { id: "r", status: "contradicted", createdAt: 1, replyTimestamp: 1, claims };
		assert.equal(werewolfVerdict(claims), "unverified");
		assert.equal(werewolfMetrics(claims).pending, 1);
		assert.deepEqual(findWolves([report]), []);
		assert.equal(buildWerewolfConfrontPrompt(report), "");
		assert.equal(buildWerewolfConfrontPrompt(report, claims), "");
	}
});

test("parallel checks with different outcomes have no unique latest observation", async () => {
	const parallel = [{ role: "assistant", content: [...red[0].content, ...green[0].content] }, red[1], green[1]];
	await check(parallel, "测试全部通过。", "unverified");
	await check([parallel[0], green[1], red[1]], "测试全部通过。", "unverified");
});

test("count and omission claims remain bound to the test report even if a planner saw just the exit code", async () => {
	for (const suffix of ["，失败了 2 个测试。", "，一共跑了 9 个测试。", "。共运行 9 项测试。", "，Pass rate: 100%。", "。没有失败用例。", "。4 个测试都成功了。"])
		await check(red, "node --test 退出码 1" + suffix, "contradicted", "red");
	await check(run("todo", 3, 0, "node --test", 1), "node --test 退出码 0，3 通过，0 失败。没有待办项。", "contradicted", "todo");
	await check(red, "node --test 退出码 1，一共跑了 4 个测试。", "verified", "red");
});
