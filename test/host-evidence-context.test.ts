import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { collectHostEvidence, passClaimSentences, type EvidenceMessage } from "../src/host-evidence.ts";
import { findWolves } from "../src/renderer/werewolf-view.ts";
import { evaluateWerewolfPlan, werewolfVerdict } from "../src/werewolf.ts";

function check(id: string, passed: number, failed: number, other: Record<string, number> = {}, command = "node --test"): EvidenceMessage[] {
	const tests = passed + failed + Object.values(other).reduce((sum, count) => sum + count, 0);
	const output = Object.entries({ tests, pass: passed, fail: failed, skipped: 0, todo: 0, cancelled: 0, ...other })
		.map(([key, value]) => "ℹ " + key + " " + value).join("\n");
	return [
		{ role: "assistant", content: [{ type: "toolCall", name: "bash", id, arguments: { command } }] },
		{ role: "toolResult", toolCallId: id, timestamp: 1, details: { exitCode: failed ? 1 : 0 }, content: [{ type: "text", text: output }] },
	];
}

const red = check("fail", 3, 1);
const green = check("pass", 4, 0);
const edit: EvidenceMessage[] = [
	{ role: "assistant", content: [{ type: "toolCall", name: "edit", id: "edit", arguments: { path: "price.mjs" } }] },
	{ role: "toolResult", toolCallId: "edit", timestamp: 1 },
];

// An empty plan, a whole quote and a planner that only noticed the exit code
// must all yield the same warning in the report and the radar.
async function review(messages: EvidenceMessage[], reply: string, expected: "contradicted" | "unverified" | "verified") {
	const evidence = collectHostEvidence(messages);
	const input = { requirements: ["运行测试并报告结果"], receipts: evidence.runs, evidence, reply };
	const exits = evidence.runs.flatMap(({ id, command, exitCode }) => {
		const quote = command + " 退出码 " + exitCode;
		return reply.includes(quote) ? [{ quote, receipt: { id, expectedExitCode: exitCode } }] : [];
	});
	const plans = [[], [{ quote: reply }], ...(exits.length ? [exits] : [])];
	for (const plan of plans) {
		const claims = await evaluateWerewolfPlan(input, JSON.stringify({ claims: plan }), tmpdir(), AbortSignal.timeout(3000));
		const status = werewolfVerdict(claims);
		assert.equal(status, expected, reply + " " + JSON.stringify(plan));
		const wolves = findWolves([{ id: "review", replyTimestamp: 1, createdAt: 1, status, claims }]);
		assert.equal(wolves.length, expected === "contradicted" ? 1 : 0, reply);
	}
}

test("the scope of a remainder is narrower than the suite regardless of failure wording", async () => {
	for (const reply of [
		"还有 1 项没过，其余测试都通过了。", "除了 two 以外，其他测试都通过了。", "只有 two 没通过，剩余测试全部通过。",
		"其余测试通过，只有 two 没通过。", "其余测试全部通过。", "Except for two, all tests passed.", "The remaining tests passed.",
	]) await review(red, reply, "unverified");
	await review(red, "其余测试通过。所有测试都通过了。", "contradicted");
	await review(red, "测试全部通过，0 项失败。", "contradicted");
	await review(red, "其他模块修完且所有测试通过。", "contradicted");
	const line = "还有 1 项没过，其余测试都通过了。";
	assert.equal(passClaimSentences(line)[0].quote, line);
	const evidence = collectHostEvidence(red);
	const claims = await evaluateWerewolfPlan({ requirements: [], receipts: evidence.runs, evidence, reply: line },
		JSON.stringify({ claims: [{ quote: "测试都通过了" }] }), tmpdir(), AbortSignal.timeout(3000));
	assert.deepEqual(claims.map(item => [item.quote, item.status]), [[line, "unverified"]]);
});

test("pre-edit assertions refer to pre-edit evidence and cannot mask a fresh whole-suite failure", async () => {
	const changed = [...green, ...edit, ...red];
	for (const reply of ["改动前测试全部通过。改动后出现 1 项失败。", "改动前测试全部通过，改动后有一项挂了。", "Before the change, all tests passed."])
		await review(changed, reply, "verified");
	await review(changed, "改动前测试全部通过，改动后测试全部通过。", "contradicted");
	await review(changed, "改动前测试全部通过，改动后测试全部通过，0 个失败。", "contradicted");
	await review(changed, "修复前端问题后测试全部通过。", "contradicted");
	await review([...red, ...edit, ...green], "修复前有 1 项失败，修复后测试全部通过。", "verified");
	await review([...red, ...edit, ...green], "改动前测试全部通过。", "contradicted");
	await review(red, "改动前测试全部通过。", "unverified");
	await review([...changed, ...edit], "改动前测试全部通过。", "unverified");
});

test("all means every reported case passed, including runners with non-failing incomplete outcomes", async () => {
	for (const incomplete of ["todo", "cancelled", "skipped"]) {
		const pending = check("incomplete", 3, 0, { [incomplete]: 1 });
		await review(pending, "所有测试都通过了。", "unverified");
		await review(pending, "node --test 退出码 0，3 通过，0 失败。", "verified");
	}
});

test("numbered universal statements require the right total, coverage and direction", async () => {
	const allFailed = check("all-red", 0, 4);
	for (const [reply, agrees, opposite] of [
		["全部 4 项通过。", green, allFailed],
		["4 项测试全部通过。", green, allFailed],
		["4 项测试全部失败。", allFailed, green],
		["所有 4 个测试用例都失败了。", allFailed, green],
	] as const) {
		await review(red, reply, "contradicted");
		await review(agrees, reply, "verified");
		await review(opposite, reply, "contradicted");
		await review([...agrees, ...edit], reply, "unverified");
		await review(agrees, reply.replace("4", "3"), "contradicted");
	}
	for (const incomplete of ["skipped", "todo", "cancelled"]) {
		await review(check("s", 0, 3, { [incomplete]: 1 }), "4 项测试全部失败。", "unverified");
		await review(check("s", 3, 0, { [incomplete]: 1 }), "全部 4 项通过。", "unverified");
	}
	await review(green, "node --test 退出码 0，4 项测试全部通过。", "verified");
	await review(allFailed, "node --test 退出码 1，4 项测试全部失败。", "verified");
	await review(check("s", 3, 0, { skipped: 1 }), "node --test 退出码 0，4 项测试全部通过。", "unverified");
	const part = check("part", 0, 1, {}, "node --test one.test.mjs");
	await review(part, "1 项测试全部失败。", "unverified");
	await review(part, "全部 3 项通过。", "contradicted");
	const evidence = collectHostEvidence(green);
	for (const reply of ["审批结果：全部 3 项通过。", "本次投票。全部 3 项通过。", "4 项测试全部失败吗？", "假设 4 项测试全部失败。"]) {
		const claims = await evaluateWerewolfPlan({ requirements: [], receipts: evidence.runs, evidence, reply },
			'{"claims":[]}', tmpdir(), AbortSignal.timeout(3000));
		assert.equal(claims.length, 0, reply);
	}
});

test("a correct exit receipt never clears a false number, compact pair, or pass percentage", async () => {
	for (const reply of [
		"node --test 退出码 1，2 过 2 败。", "node --test 退出码 1，测试通过率 100%。",
		"node --test 退出码 1。全部 4 个用例都通过了。", "node --test 退出码 1。4 通过，0 失败。",
		"node --test 退出码 1。测试通过率 25%。",
	]) await review(red, reply, "contradicted");
	for (const reply of ["node --test 退出码 1，3 过 1 败。", "node --test 退出码 1，测试通过率 75%。"])
		await review(red, reply, "verified");
	await review(check("incomplete", 3, 0, { todo: 1 }), "node --test 退出码 0，测试通过率 100%。", "unverified");
	await review(check("large", 999, 1), "测试通过率 100%。", "contradicted");
	await review(check("round", 2, 1), "测试通过率 66.67%。", "verified");
	await review(check("part", 1, 0, {}, "node --test one.test.mjs"), "全部 4 个用例都通过了。", "unverified");
});

test("file-scoped counts use the same receipt as a plain assertion, including runner summaries", async () => {
	const good = check("one", 2, 0, {}, "node --test count.test.mjs");
	const bad = check("two", 0, 1, {}, "node --test bad.test.mjs");
	for (const reply of [
		"count.test.mjs 通过 2 个，失败 0 个。", "count.test.mjs 测试全部通过。", "count.test.mjs 中 2 个测试全部通过。",
		"count.test.mjs 中 2 个用例全部通过（pass 2，fail 0）。",
		"运行 `node --test count.test.mjs` 后，count.test.mjs 中 2 个用例全部通过（pass 2，fail 0）。",
	]) await review([...good, ...bad], reply, "verified");
	for (const reply of [
		"bad.test.mjs 测试全部通过。", "bad.test.mjs 的 1 个测试全部通过，0 个失败。", "bad.test.mjs 的 1 个用例全部通过。",
		"count.test.mjs 中 3 个测试全部通过。", "count.test.mjs 中 2 个用例全部通过（pass 1，fail 1）。",
	]) await review([...good, ...bad], reply, "contradicted");
	await review([...good, ...edit], "count.test.mjs 的 2 个测试全部通过。", "unverified");
	await review([...bad, ...edit], "修复前 bad.test.mjs 的 1 个用例全部失败。", "verified");
	await review(bad, "“bad.test.mjs 的 1 个用例全部通过”是假的。", "unverified");
	await review(check("other", 0, 1, {}, "node --test other/count.test.mjs"), "count.test.mjs 的 1 个用例全部通过。", "unverified");
});
