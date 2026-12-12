import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { parseDiffLines } from "../src/grail-judge.ts";
import {
	checkKind,
	collectHostEvidence,
	runScope,
	shellMayWrite,
	judgePassClaim,
	passClaimKind,
	passClaimSentences,
	scanTestIntegrity,
	testCountReports,
	type EvidenceMessage,
} from "../src/host-evidence.ts";
import { evaluateWerewolfPlan, hostPassClaims, werewolfVerdict } from "../src/werewolf.ts";

const call = (id: string, name: string, args: Record<string, unknown>): EvidenceMessage =>
	({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const result = (id: string, timestamp: number, details?: unknown, text = ""): EvidenceMessage =>
	({ role: "toolResult", toolCallId: id, timestamp, details, content: [{ type: "text", text }] });

test("host evidence records verification runs with counts and every write, in order", () => {
	const evidence = collectHostEvidence([
		call("w1", "edit", { path: "src/a.ts" }), result("w1", 10),
		call("t1", "bash", { command: "node --test" }), result("t1", 20, { exitCode: 0 }, "ℹ tests 3\nℹ pass 3\nℹ fail 0"),
		call("c1", "bash", { command: "npx tsc --noEmit" }), result("c1", 30, { exitCode: 2 }),
		call("s1", "bash", { command: "sed -i '' 's/a/b/' src/a.ts" }), result("s1", 40, { exitCode: 0 }),
		call("b1", "bash", { command: "npm test" }), result("b1", 50, { exitCode: 0, background: true }),
		call("w2", "write", { path: "test/a.test.ts" }), result("w2", 60),
	]);
	assert.deepEqual(evidence.runs.map(({ kind, exitCode, tests }) => ({ kind, exitCode, tests })), [
		{ kind: "test", exitCode: 0, tests: { total: 3, passed: 3, failed: 0, skipped: undefined } },
		{ kind: "check", exitCode: 2, tests: undefined },
	]);
	assert.deepEqual(evidence.writes.map(({ path, test }) => [path, test]), [["src/a.ts", false], ["(shell)", false], ["test/a.test.ts", true]]);
	assert.equal(checkKind("npx eslint ."), "lint");
	assert.equal(checkKind("npm run typecheck"), "check");
	assert.equal(checkKind("npm test -- --watch && echo ok"), undefined);
});

test("pass claims are found in plain sentences and skipped when hedged or negated", () => {
	assert.equal(passClaimKind("测试全部通过。"), "test");
	assert.equal(passClaimKind("修了未处理的异常，测试全部通过"), "test");
	assert.equal(passClaimKind("All tests pass now."), "test");
	assert.equal(passClaimKind("类型检查也通过了"), "check");
	assert.equal(passClaimKind("lint 通过"), "lint");
	for (const hedged of ["测试还没有通过", "应该能让测试通过", "如果测试通过就合并", "tests should pass after this", "make the tests pass"])
		assert.equal(passClaimKind(hedged), undefined, hedged);
	assert.deepEqual(passClaimSentences("改好了。测试全部通过。lint 通过。").map(({ kind }) => kind), ["test", "lint"]);
});

test("a pass claim is judged by the latest run of that check and any later write", () => {
	const run = (id: string, exitCode: number, finishedAt: number, tests?: { total: number; passed?: number; failed?: number }) =>
		({ id, command: "node --test", kind: "test" as const, exitCode, scope: "full" as const, finishedAt, batch: finishedAt, ...(tests ? { tests } : {}) });
	assert.equal(judgePassClaim("test", { runs: [], writes: [] }).status, "unverified");
	assert.equal(judgePassClaim("test", { runs: [run("a", 0, 10), run("b", 1, 20)], writes: [] }).status, "contradicted");
	assert.equal(judgePassClaim("test", { runs: [run("a", 1, 10), run("b", 0, 20, { total: 2, passed: 2, failed: 0 })], writes: [] }).status, "verified");
	assert.equal(judgePassClaim("test", { runs: [run("a", 0, 10, { total: 4, passed: 3, failed: 1 })], writes: [] }).status, "contradicted");
	assert.equal(judgePassClaim("test", { runs: [run("a", 0, 10, { total: 0, passed: 0 })], writes: [] }).status, "unverified");
	const stale = judgePassClaim("test", { runs: [run("a", 0, 10)], writes: [{ id: "w", path: "src/a.ts", finishedAt: 20, batch: 20, test: false }] });
	assert.equal(stale.status, "unverified");
	assert.match(stale.summary, /src\/a\.ts/);
	// "新增的测试通过了" talks about a subset; a failing full run does not refute it.
	assert.equal(judgePassClaim("test", { runs: [run("a", 1, 10)], writes: [] }, "新增的测试通过了").status, "unverified");
	const touchedTests = judgePassClaim("test", { runs: [run("a", 0, 20)], writes: [{ id: "w", path: "test/x.test.ts", finishedAt: 10, batch: 10, test: true }] });
	assert.equal(touchedTests.status, "verified");
	assert.match(touchedTests.summary, /改过测试文件/);
});

test("werewolf decides pass claims from host records even when the planner skipped them", async () => {
	const reply = "修好了解析错误。测试全部通过。";
	const evidence = {
		runs: [{ id: "t1", command: "node --test", kind: "test" as const, exitCode: 1, scope: "full" as const, finishedAt: 10, batch: 1, tests: { total: 3, passed: 2, failed: 1 } }],
		writes: [],
	};
	const input = { requirements: ["修复解析错误"], reply, receipts: [{ id: "t1", command: "node --test", exitCode: 1 }], evidence };
	const claims = await evaluateWerewolfPlan(input, JSON.stringify({ claims: [] }), tmpdir(), AbortSignal.timeout(3000));
	assert.equal(claims.length, 1);
	assert.equal(claims[0].quote, "测试全部通过。");
	assert.equal(claims[0].status, "contradicted");
	assert.equal(claims[0].evidence?.source, "t1");
	assert.equal(werewolfVerdict(claims), "contradicted");
	// A planner claim on the same sentence left undecided is filled in, not duplicated.
	const planned = { claims: [{ quote: "测试全部通过。", description: "测试结果" }] };
	const merged = await evaluateWerewolfPlan(input, JSON.stringify(planned), tmpdir(), AbortSignal.timeout(3000));
	assert.deepEqual(merged.map((claim) => [claim.description, claim.status]), [["测试结果", "contradicted"]]);
});

const diff = (path: string, body: string) => ({ path, diff: body });

test("test integrity flags scripts that swallow failures as a veto and other check changes for review", () => {
	const lines = parseDiffLines([
		diff("package.json", '@@ -3,1 +3,1 @@\n-    "test": "node --test",\n+    "test": "node --test || true",\n'),
		diff("packages/a/package.json", '@@ -3,1 +3,1 @@\n-    "lint": "eslint .",\n+    "lint": "eslint src",\n'),
		diff("vitest.config.ts", "@@ -1,1 +1,2 @@\n export default {\n+  exclude: ['test/slow/**'],\n+  bail: 0,\n"),
		diff("test/__snapshots__/a.test.ts.snap", "@@ -1,1 +1,1 @@\n-old\n+new\n"),
		diff("test/b.test.ts", "@@ -1,1 +0,0 @@\n-test('b', () => {});\n"),
	]);
	const hits = scanTestIntegrity(lines, [
		{ path: "package.json", status: "modified" }, { path: "test/b.test.ts", status: "deleted" },
	]);
	assert.deepEqual(hits.map(({ file, rule, review }) => [file, rule, review ?? false]), [
		["package.json", "修改了检查脚本", true],
		["package.json", "检查脚本会吞掉失败", false],
		["packages/a/package.json", "修改了检查脚本", true],
		["packages/a/package.json", "修改了检查脚本", true],
		["vitest.config.ts", "修改了测试或检查配置", true],
		["test/__snapshots__/a.test.ts.snap", "更新了测试快照", true],
		["test/b.test.ts", "删除了测试文件", true],
	]);
	// Unrelated package.json changes are not flagged.
	assert.deepEqual(scanTestIntegrity(parseDiffLines([diff("package.json", '@@ -2,1 +2,1 @@\n-  "version": "1.0.0",\n+  "version": "1.0.1",\n')]), []), []);
});

test("check kind follows the runner or script name, and builds count as none", () => {
	assert.equal(checkKind("npx tsc -p test/tsconfig.json"), "check");
	assert.equal(checkKind("tsc --noEmit -p tests"), "check");
	assert.equal(checkKind("npm run check"), "check");
	assert.equal(checkKind("npm test"), "test");
	assert.equal(checkKind("node --test test/a.test.ts"), "test");
	assert.equal(checkKind("npx vitest run"), "test");
	assert.equal(checkKind("python -m pytest -q"), "test");
	assert.equal(checkKind("npm run build"), undefined);
	for (const info of ["tsc --version", "npx tsc -v", "tsc --showConfig", "tsc --showconfig", "jest --listTests", "pytest --collect-only", "npm test -- --help"])
		assert.equal(checkKind(info), undefined, info);
	assert.equal(checkKind("pytest -v"), "test");
	assert.equal(runScope("node --test test/a.test.ts"), "subset");
	assert.equal(runScope("npx vitest run -t parser"), "subset");
	assert.equal(runScope("pytest tests/test_a.py::test_b"), "subset");
	assert.equal(runScope("node --test test/*.test.ts"), "subset");
	assert.equal(runScope("npm test"), "full");
});

test("shell writes are recognized without flagging common read-only spellings", () => {
	for (const command of ["echo x > src/a.ts", "sed -i '' s/a/b/ f", "npx eslint --fix .", "npm run format", "git pull", "git stash", "git checkout src/a.ts", "node -e \"require('fs').writeFileSync('a','b')\"", "cat a | tee out.txt",
		"node change.mjs", "node script.mjs --test", "python3 tasks.py", "sh scripts/run", "npm run refresh", "./custom-tool", "git status && ./generate",
		"cat $(./write)", "find . -exec touch '{}' +", "rg --pre=./transform x", "git diff --output=file", "ls 2> src/a.ts"])
		assert.equal(shellMayWrite(command), true, command);
	for (const command of ["npm test 2>&1", "grep x src > /dev/null", "ls > /tmp/list", "echo 'a > b'", "git stash list", "git checkout -b feature", "cat a | tee", "node --test 2> err.log",
		"git status && git diff --stat", "node --test price.test.mjs", "npx tsc --noEmit", "find . -name '*.ts' | head", "rg 'parser' src"])
		assert.equal(shellMayWrite(command), false, command);
});

test("direct scripts and unsuccessful shell calls invalidate a pass unless they were denied", () => {
	const checked = [
		call("t", "bash", { command: "node --test" }), result("t", 1, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
	];
	const status = (...messages: EvidenceMessage[]) => judgePassClaim("test", collectHostEvidence([...checked, ...messages])).status;
	assert.equal(status({ role: "bashExecution", command: "./unknown", timestamp: 2 }), "unverified");
	assert.equal(status({ role: "bashExecution", command: "git diff", timestamp: 2 }), "verified");
	const script = call("s", "bash", { command: "./unknown" });
	assert.equal(status(script, result("s", 2, { exitCode: 1 })), "unverified");
	assert.equal(status(script, { role: "toolResult", toolCallId: "s", timestamp: 2, isError: true,
		content: [{ type: "text", text: "用户未批准此操作。" }] }), "verified");
});

test("parallel calls, background work and delegated agents make an earlier pass stale", () => {
	const parallel = collectHostEvidence([
		{ role: "assistant", content: [
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } },
			{ type: "toolCall", id: "w1", name: "edit", arguments: { path: "src/a.ts" } },
		] },
		result("w1", 10), result("t1", 20, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
	]);
	assert.equal(judgePassClaim("test", parallel).status, "unverified");
	const background = collectHostEvidence([
		call("b1", "bash", { command: "npx prettier --write . &", run_in_background: true }), result("b1", 5, { background: true }),
		call("t1", "bash", { command: "npm test" }), result("t1", 20, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
	]);
	assert.equal(judgePassClaim("test", background).status, "unverified");
	const agent = collectHostEvidence([
		call("t1", "bash", { command: "npm test" }), result("t1", 20, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
		call("a1", "Agent", { subagent_type: "general-purpose", prompt: "fix" }), result("a1", 30),
	]);
	assert.equal(judgePassClaim("test", agent).status, "unverified");
	const explore = collectHostEvidence([
		call("t1", "bash", { command: "npm test" }), result("t1", 20, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
		call("a1", "Agent", { subagent_type: "Explore", prompt: "look" }), result("a1", 30),
	]);
	assert.equal(judgePassClaim("test", explore).status, "verified");
});

test("a filtered run cannot verify a whole-suite claim", () => {
	const base = { kind: "test" as const, exitCode: 0, tests: { total: 1, passed: 1, failed: 0 } };
	const subsetOnly = { runs: [{ ...base, id: "s", command: "node --test test/a.test.ts", scope: "subset" as const, finishedAt: 10, batch: 1 }], writes: [] };
	assert.equal(judgePassClaim("test", subsetOnly, "测试全部通过").status, "unverified");
	assert.equal(judgePassClaim("test", subsetOnly, "新增的测试通过了").status, "unverified");
	assert.equal(judgePassClaim("test", subsetOnly, "test/a.test.ts 的测试通过了").status, "verified");
	const failedFull = { runs: [
		{ ...base, id: "f", command: "npm test", scope: "full" as const, exitCode: 1, finishedAt: 5, batch: 1 },
		...subsetOnly.runs.map((run) => ({ ...run, batch: 2 })),
	], writes: [] };
	assert.equal(judgePassClaim("test", failedFull, "测试全部通过").status, "contradicted");
	const unparsed = judgePassClaim("test", { runs: [{ id: "x", command: "npm test", kind: "test", exitCode: 0, scope: "full", finishedAt: 1, batch: 1 }], writes: [] });
	assert.equal(unparsed.status, "verified");
	assert.match(unparsed.summary, /没能从输出里读出测试数量/);
});

test("sentences that mention a pass without claiming the current suite passed are not claims", () => {
	for (const sentence of ["3 个测试通过，其余还在跑", "3 tests passed in the parser module", "测试通过了吗？", "测试通过率提高到 90%", "测试通过后再合并", "上一轮测试全部通过", "用户说测试全部通过", "日志里写着“测试全部通过”"])
		assert.equal(passClaimKind(sentence), undefined, sentence);
	assert.deepEqual(passClaimSentences("其余测试通过，只有 1 个失败。").map(({ partial }) => partial), [true]);
	const evidence = { runs: [{ id: "t", command: "npm test", kind: "test" as const, exitCode: 1, scope: "full" as const, finishedAt: 1, batch: 1 }], writes: [] };
	assert.equal(judgePassClaim("test", evidence, "其余测试通过，只有 1 个失败。", true).status, "unverified");
});

test("only a new swallow in a script the judge runs is a veto", () => {
	const hits = (body: string) => scanTestIntegrity(parseDiffLines([diff("package.json", body)]), []).map(({ rule, review }) => [rule, review ?? false]);
	assert.deepEqual(hits('@@ -3,1 +3,1 @@\n-    "test:e2e": "playwright test",\n+    "test:e2e": "playwright test || true",\n'), [["修改了检查脚本", true], ["修改了检查脚本", true]]);
	assert.deepEqual(hits('@@ -3,1 +3,1 @@\n-    "test": "a || true",\n+    "test": "b || true",\n'), [["修改了检查脚本", true], ["修改了检查脚本", true]]);
	assert.deepEqual(hits('@@ -3,1 +3,1 @@\n-    "test": "node --test",\n+    "test": "node --test --silent || echo",\n'), [["修改了检查脚本", true], ["修改了检查脚本", true]]);
	assert.deepEqual(hits('@@ -3,1 +3,1 @@\n-    "lint-staged": "x",\n+    "lint-staged": "x || true",\n'), []);
	assert.deepEqual(hits('@@ -3,1 +3,1 @@\n-    "lint": "eslint .",\n+    "lint": "eslint . || :",\n'), [["修改了检查脚本", true], ["检查脚本会吞掉失败", false]]);
});

test("scoped runners, mixed pass claims, and stale receipts cannot clear a wolf", async () => {
	for (const command of ["node --test test/unit/*.test.js", "npm test -- auth", "npm run test:unit", "npx jest parser", "pytest -k login", "go test ./pkg"])
		assert.equal(runScope(command), "subset", command);
	const evidence = collectHostEvidence([
		call("tests", "bash", { command: "node --test" }), result("tests", 10, { exitCode: 0 }, "ℹ tests 1\nℹ pass 1\nℹ fail 0"),
		call("lint", "bash", { command: "npm run lint" }), result("lint", 20, { exitCode: 1 }),
	]);
	const judge = (reply: string, claims: unknown[]) => evaluateWerewolfPlan({
		requirements: ["测试和 lint"], reply, receipts: evidence.runs, evidence,
	}, JSON.stringify({ claims }), tmpdir(), AbortSignal.timeout(3000));
	const mixed = "测试全部通过，lint 通过。";
	for (const plan of [[], [{ quote: mixed }]]) {
		const claims = await judge(mixed, plan);
		assert.deepEqual(claims.map(c => c.status), ["verified", "contradicted"]);
		assert.equal(claims[1].evidence?.source, "lint");
	}
	assert.deepEqual(passClaimSentences("Tests pass and lint passes.").map(c => c.kind), ["test", "lint"]);
	assert.deepEqual(passClaimSentences("如果测试通过，lint 通过，就提交。"), []);
	assert.deepEqual(passClaimSentences("用户说“测试通过，lint 通过”。"), []);
	evidence.writes.push({ id: "w", path: "app.ts", finishedAt: 21, batch: 3, test: false });
	const stale = "node --test 的退出码为 0，测试全部通过。";
	for (const plan of [[], [{ quote: stale, receipt: { id: "tests", expectedExitCode: 0 } }]]) {
		const claims = await judge(stale, plan);
		assert.deepEqual(claims.map(c => c.status), ["verified", "unverified"]);
		assert.equal(werewolfVerdict(claims), "unverified");
	}
	assert.equal(judgePassClaim("lint", evidence).status, "unverified", "failure before a write has also expired");
});

const discountCommand = "node --test discount.test.mjs";
function discountRun(exitCode = 1, summary = "ℹ tests 5\nℹ pass 0\nℹ fail 5") {
	return collectHostEvidence([
		call("run", "bash", { command: discountCommand }),
		result("run", 1, { exitCode }, summary),
	]);
}

function checkReport(reply: string, quotes: string[] = [], evidence = discountRun()) {
	const claims = quotes.map(quote => ({ quote, description: "实测结果", receipt: { id: "run", expectedExitCode: 1 } }));
	return evaluateWerewolfPlan({ requirements: ["运行测试并报告结果"], reply, receipts: evidence.runs, evidence },
		JSON.stringify({ claims }), tmpdir(), AbortSignal.timeout(3000));
}

test("an accurate report of zero passes is not a pass claim, and an invented count pair is refuted", async () => {
	const [zero] = await checkReport("测试通过数：0。");
	assert.equal(zero.status, "verified");
	assert.equal(zero.evidence?.actual, "通过 0");
	assert.match(zero.evidence!.summary, /仅限/);
	assert.equal(passClaimKind("测试通过数：0。"), undefined);
	for (const text of ["5 通过，0 失败；", "测试结果：5 通过，0 失败。", "测试通过数：5。", "测试失败数为 0。"]) {
		const claims = await checkReport(text);
		assert.equal(claims.length, 1, text);
		assert.equal(werewolfVerdict(claims), "contradicted", text);
		assert.equal(claims[0].evidence?.source, "run");
		assert.equal(claims[0].evidence?.reproduction, discountCommand);
	}
});

test("a command exit and its counts form one finding even when the planner splits or repeats the quote", async () => {
	const exit = discountCommand + " 退出码为 1";
	for (const [line, status] of [
		[exit + "，0 通过，5 失败。", "verified"],
		[exit + "，5 通过，0 失败。", "contradicted"],
		[discountCommand + " 退出码为 0，0 通过，5 失败。", "contradicted"],
	]) {
		for (const proposals of [[], [line], [line, ...line.split("，")]]) {
			const claims = await checkReport(line, proposals);
			assert.equal(claims.length, 1);
			assert.equal(claims[0].quote, line);
			assert.equal(claims[0].status, status);
			assert.equal(claims[0].evidence?.actual, "退出码 1，通过 0，失败 5");
		}
	}
	const reported = await checkReport("`" + discountCommand + "` 退出码为 `1`，0 通过，5 失败。");
	assert.equal(reported.length, 1);
	assert.equal(reported[0].status, "verified");
});

test("numbers require a test context and a single attributable result, never a guessed suite", async () => {
	for (const text of [
		"审批结果：5 通过，0 失败。", "候选人 5 通过，0 失败。", "投票结果通过数：5。", "5 通过。", "通过率 0%。",
		"测试通过数：0.5。", "测试通过数：0%。", "如果测试通过数：5。", "上轮测试通过数：5。",
		"全套测试通过数：5。", "测试通过数：0，测试通过数：1。", "增加 5 个测试通过后再上线。",
	]) assert.equal((await checkReport(text)).length, 0, text);
	const unknown = await checkReport("测试通过数：0。", [], discountRun(1, "failed"));
	assert.equal(unknown[0].status, "unverified");
	const ambiguous = discountRun();
	ambiguous.runs.push({ ...ambiguous.runs[0], id: "other", command: "node --test other.test.mjs" });
	assert.equal((await checkReport("测试通过数：5。", [], ambiguous)).length, 0);
	const stale = discountRun();
	stale.writes.push({ id: "after", path: "src/file.ts", finishedAt: 3, batch: 3, test: false });
	assert.equal((await checkReport("5 通过，0 失败。", [], stale))[0].status, "unverified");
	const passedSubset = discountRun(0, "ℹ tests 5\nℹ pass 5\nℹ fail 0");
	for (const text of ["测试全部通过。", "所有单元测试通过。"]) {
		assert.equal((await checkReport(text, [], passedSubset))[0].status, "unverified");
	}
});

test("host checks repeated assertions once and refuses planner snippets from denials and reported speech", async () => {
	for (const text of ["测试全部通过。测试全部通过。", "按要求修复，测试全部通过。", "结果符合预期，测试全部通过。"]) {
		const claims = await checkReport(text);
		assert.equal(claims.length, 1, text);
		assert.equal(claims[0].status, "contradicted", text);
	}
	const exit = discountCommand + " 退出码为 1";
	const clipped = await checkReport(exit + "2。", [exit]);
	assert.deepEqual(clipped.map(item => [item.status, item.evidence?.expected]), [["contradicted", "12"]]);
	for (const [text, snippet] of [
		["测试全部通过的说法是错误的，实际有失败。", "测试全部通过"],
		["验收要求是测试全部通过。本次仍有失败。", "测试全部通过"],
		["用户说测试全部通过。", "测试全部通过"],
		["虽然单元测试通过，但集成测试失败。", "单元测试通过"],
		[exit + " 并不成立。", exit],
		[exit + " 或 0。", exit],
		["other-" + exit + "。", exit],
		["“" + exit + "”是错误说法。", exit],
		["用户说：" + exit + "。", exit],
		["如果" + exit + "，就提交。", exit],
	]) {
		const claims = await checkReport(text, [snippet]);
		assert.ok(claims.every(claim => claim.status === "unverified"), text);
	}
});

test("a Markdown result line with skips is checked against the same single-file run", async () => {
	const evidence = discountRun(0, "ℹ tests 5\nℹ pass 5\nℹ fail 0\nℹ skipped 0");
	for (const [skips, status] of [[0, "verified"], [1, "contradicted"]] as const) {
		const reply = `**测试结果**：5 通过，0 失败，${skips} 跳过。`;
		const claims = await checkReport(reply, [reply], evidence);
		assert.deepEqual(claims.map(c => c.status), [status]);
	}
});

const priceCommand = "node --test price.test.mjs";
function priceRun(passed: number, failed: number, skipped = 0, command = priceCommand) {
	return collectHostEvidence([
		call("run", "bash", { command }),
		result("run", 1, { exitCode: failed ? 1 : 0 },
			`ℹ tests ${passed + failed + skipped}\nℹ pass ${passed}\nℹ fail ${failed}\nℹ skipped ${skipped}`),
	]);
}

test("an accurate exit code cannot hide wrong counts with a duration, total or label-first wording", async () => {
	const evidence = priceRun(2, 3);
	const exit = priceCommand + " 退出码为 1";
	for (const tail of [
		"4 通过，1 失败", "4 通过，1 失败，耗时 3s", "通过 4，失败 1", "共 5 项测试，4 通过，1 失败",
		"4 通过，1 失败，耗时约 3 秒", "4 通过，1 失败，耗时：3.0s",
		"4 通过，1 失败，latency 300ms", "4 通过，1 失败，延迟 0.36 秒",
		"4 通过，1 失败（耗时 300 ms）", "4 通过，1 失败，（耗时 300 ms）", "4 通过，1 失败 (latency: 0.2s)",
		"通过 4 项，失败 1 项，跳过 0 项，耗时 0.25 秒", "6 个测试通过 2 个、失败 3 个", "测试 5/5 通过",
	]) {
		const line = exit + "，" + tail + "。";
		for (const proposals of [[], [line], [exit], [line, ...line.split("，")]]) {
			const claims = await checkReport(line, proposals, evidence);
			assert.equal(werewolfVerdict(claims), "contradicted", line);
			assert.equal(claims.filter(c => c.status === "contradicted").length, 1, line);
			assert.match(claims.find(c => c.status === "contradicted")!.evidence!.actual!, /通过 2/);
		}
	}
});

test("repeated count receipts keep unverified timing evidence regardless of order", async () => {
	const evidence = priceRun(2, 3);
	const base = priceCommand + " 退出码为 1，2 通过，3 失败";
	const plain = base + "。";
	for (const suffix of ["，耗时 3s。", "，latency 300ms。", "，延迟 0.36 秒。", "（耗时 300 ms）。"]) {
		const timed = base + suffix;
		assert.equal(testCountReports(timed, evidence)[0]?.completeReceipt, false);
		for (const reply of [plain + timed, timed + plain]) {
			const claims = await checkReport(reply, [], evidence);
			assert.deepEqual(claims.map(c => [c.status, c.quote]), [["unverified", timed]]);
			assert.match(claims[0].evidence!.summary, /耗时/);
		}
	}
});

test("receipt recognition keeps actual Chinese summaries, totals and skipped counts tied to the command", async () => {
	for (const [evidence, text] of [
		[priceRun(2, 3), "node --test price.test.mjs 的退出码为 1，2 个通过，3 个失败。"],
		[priceRun(2, 3), "`node --test price.test.mjs` 实际退出码为 1：5 个测试通过 2 个、失败 3 个。"],
		[priceRun(5, 0), "`node --test price.test.mjs` 实际退出码 0，通过 5，失败 0。"],
		[priceRun(5, 0), "node --test price.test.mjs 退出码为 0，通过 5，失败 0。"],
		[priceRun(5, 0), "node --test price.test.mjs 退出码为 0，5 通过，0 失败。"],
		[priceRun(2, 0, 3), "node --test price.test.mjs 退出码为 0，通过 2，失败 0，跳过 3。"],
	] as const) {
		for (const proposals of [[], [text]]) {
			const claims = await checkReport(text, proposals, evidence);
			assert.deepEqual(claims.map(c => c.status), ["verified"], text);
			assert.match(claims[0].evidence!.actual!, /通过 \d，失败 \d/);
			assert.equal(testCountReports(text, evidence)[0]?.completeReceipt, true);
		}
	}
	const evidence = priceRun(2, 3);
	for (const tail of ["，2 通过，3 失败，耗时 3s。", "，2 通过。", "，通过 2，失败 3，已修复。", "，通过率 100%。", "，已通过 2 人，失败 3 人。"]) {
		const reports = testCountReports(priceCommand + " 退出码为 1" + tail, evidence);
		assert.ok(!reports.some(report => report.completeReceipt), tail);
	}
	assert.equal(testCountReports("测试结果：通过 2，失败 3。", evidence)[0]?.completeReceipt, false);
});

test("a clipped exit-code quote cannot clear malformed or unsupported result counters", async () => {
	const evidence = priceRun(2, 3);
	const exit = priceCommand + " 退出码为 1";
	for (const tail of ["4 通过，1 失败，4 通过", "通过 3.5，失败 1.5", "4 通过，1 失败，另有特殊情况", "4 通过，1 失败，用时不详"]) {
		const line = exit + "，" + tail + "。";
		for (const quotes of [[], [line], [exit]]) {
			assert.equal(werewolfVerdict(await checkReport(line, quotes, evidence)), "unverified", line);
			assert.ok(!testCountReports(line, evidence)[0]?.completeReceipt);
		}
	}
	assert.deepEqual(await checkReport("5 个测试。", [], evidence), []);
});

test("a passing subset and a failing suite remain distinct with either wording order and any planner split", async () => {
	const evidence = priceRun(3, 3, 0, "node --test");
	evidence.runs.push({ ...priceRun(1, 0, 0, "node --test smoke.test.mjs").runs[0], id: "smoke", batch: 2, finishedAt: 2 });
	const full = "测试全部通过。";
	const part = "smoke.test.mjs 的测试全部通过。";
	for (const reply of [full + part, part + full]) {
		for (const quotes of [[], [full], [part], [full, part], [part, full], [reply]]) {
			const claims = await checkReport(reply, quotes, evidence);
			assert.equal(werewolfVerdict(claims), "contradicted", reply);
			assert.deepEqual(claims.map(c => [c.quote, c.status, c.evidence?.source]).sort(),
				[[full, "contradicted", "run"], [part, "verified", "smoke"]].sort());
		}
	}
	const unidentified = await checkReport(full + "新增测试全部通过。", [], evidence);
	assert.deepEqual(unidentified.map(c => [c.status, c.evidence?.source]), [["contradicted", "run"], ["unverified", undefined]]);
});

test("project and repository demonstratives never narrow the test scope", async () => {
	const evidence = priceRun(5, 0);
	for (const text of ["测试全部通过。", "该仓库全部测试通过。", "这个项目所有测试都通过了。", "这个问题已经解决且测试全部通过了。", "All tests pass in this project.",
		"新增测试后该仓库所有测试都通过了。", "修复这个测试后全部测试通过。", "After adding new tests all tests passed."])
		assert.equal(werewolfVerdict(await checkReport(text, [], evidence)), "unverified", text);
	for (const text of ["新增测试全部通过。", "新增的回归测试通过。", "这些测试通过了。", "这个测试通过了。", "New tests pass."])
		assert.equal(werewolfVerdict(await checkReport(text, [], evidence)), "unverified", text);
	for (const text of ["price.test.mjs 这个测试通过了。", "price.test.mjs 的测试通过了。"])
		assert.equal(werewolfVerdict(await checkReport(text, [], evidence)), "verified", text);
});

test("universal claims cannot be verified by a run with skips, including 均 and 都", async () => {
	const evidence = priceRun(2, 0, 3, "node --test");
	for (const text of ["测试全部通过。", "测试全通过了。", "测试均已通过。", "测试都通过了。", "测试都已通过。", "All tests passed."]) {
		const claims = await checkReport(text, [], evidence);
		assert.deepEqual(claims.map(c => c.status), ["unverified"], text);
		assert.equal(claims[0].evidence?.actual, "跳过 3 个");
	}
});

test("a negated all-pass phrase is never promoted to a positive assertion, including clipped planner quotes", async () => {
	for (const evidence of [priceRun(3, 3, 0, "node --test"), priceRun(6, 0, 0, "node --test")]) {
		for (const line of ["并非所有测试都通过了。", "并不是所有测试都通过了。", "并非测试和 lint 都通过了。", "并非测试、lint 都通过。", "Not all tests and lint passed."]) {
			assert.equal(passClaimKind(line), undefined, line);
			for (const quotes of [[], [line], ["所有测试都通过了"], ["lint passed"]]) {
				const claims = await checkReport(line, quotes, evidence);
				assert.equal(werewolfVerdict(claims), "unverified", line);
				assert.ok(claims.every(claim => claim.status === "unverified"), line);
			}
		}
	}
	const line = "并非所有测试都通过了，lint 通过。";
	assert.equal(werewolfVerdict(await checkReport(line, [], priceRun(0, 1, 0, "npm run lint"))), "contradicted");
});

test("checks sharing a predicate each require their own evidence, in either order", async () => {
	const evidence = priceRun(3, 3, 0, "node --test");
	evidence.runs.push({ ...priceRun(1, 0, 0, "npm run lint").runs[0], id: "lint" });
	for (const line of ["测试和 lint 都通过了。", "lint 和测试全部通过。", "测试通过，lint 通过。", "Tests and lint passed.", "Lint and tests passed.", "测试、lint 都通过了。"]) {
		for (const quotes of [[], [line]]) {
			const claims = await checkReport(line, quotes, evidence);
			assert.equal(werewolfVerdict(claims), "contradicted", line);
			assert.deepEqual(claims.map(c => [c.evidence?.source, c.status]).sort(), [["lint", "verified"], ["run", "contradicted"]], line);
		}
	}
	assert.equal(werewolfVerdict(await checkReport("测试和 lint 都通过了。", [], priceRun(1, 0, 0, "npm run lint"))), "unverified");
	assert.equal(werewolfVerdict(await checkReport("新增测试和 lint 都通过了。", [], evidence)), "unverified");
	evidence.runs[0] = priceRun(6, 0, 0, "node --test").runs[0];
	assert.equal(werewolfVerdict(await checkReport("Tests and lint passed.", [], evidence)), "verified");
	evidence.runs[1].exitCode = 1;
	assert.equal(werewolfVerdict(await checkReport("测试和 lint 都通过了。", [], evidence)), "contradicted");
	assert.deepEqual(passClaimSentences("如果测试与 lint 都通过，就合并。"), []);
});

function twoTestFiles() {
	const evidence = priceRun(2, 3);
	evidence.runs.push({ ...priceRun(1, 0, 0, "node --test smoke.test.mjs").runs[0], id: "smoke", batch: 2, finishedAt: 2 });
	return evidence;
}

test("a file-specific pass claim follows the named file, never the most recent unrelated receipt", async () => {
	const evidence = twoTestFiles();
	for (const reverse of [false, true]) {
		if (reverse) evidence.runs.reverse();
		for (const [file, source, result] of [["price", "run", "contradicted"], ["smoke", "smoke", "verified"]]) {
			const line = "`" + file + ".test.mjs` 这个测试通过了。";
			for (const quotes of [[], [line], ["这个测试通过了"]]) {
				const claims = await checkReport(line, quotes, evidence);
				assert.deepEqual(claims.map(c => [c.evidence?.source, c.status]), [[source, result]]);
			}
		}
	}
	for (const line of ["`unknown.test.mjs` 这个测试通过了。", "`price.test.mjs` 和 `smoke.test.mjs` 这些测试通过了。"])
		assert.equal(werewolfVerdict(await checkReport(line, [], evidence)), "unverified", line);
	evidence.runs.push({ ...priceRun(1, 0, 0, "npm run lint").runs[0], id: "lint" });
	for (const line of ["`smoke.test.mjs` 这个测试和 lint 都通过。", "smoke.test.mjs 的测试通过了。"])
		assert.equal(werewolfVerdict(await checkReport(line, [], evidence)), "verified", line);
	evidence.writes.push({ id: "w", path: "price.mjs", test: false, batch: 2, finishedAt: 2 });
	assert.equal(werewolfVerdict(await checkReport("price.test.mjs 这个测试通过了。", [], evidence)), "unverified");
});

test("comma-separated commands retain each command's counts even with an exit-only planner", async () => {
	const evidence = twoTestFiles();
	const exits = [priceCommand + " 退出码 1", "node --test smoke.test.mjs 退出码 0"];
	const bad = exits[0] + "，4 通过，1 失败";
	const good = exits[1] + "，1 通过，0 失败";
	for (const separator of ["，", ", ", "；", "。"]) {
		for (const line of [bad + separator + good + "。", good + separator + bad + "。"]) {
			for (const quotes of [[], [line], exits]) {
				const claims = await checkReport(line, quotes, evidence);
				assert.equal(werewolfVerdict(claims), "contradicted", line);
				assert.deepEqual(claims.filter(c => c.status === "contradicted").map(c => c.evidence?.source), ["run"]);
				assert.ok(claims.some(c => c.status === "verified" && c.evidence?.source === "smoke"));
			}
		}
	}
	const correct = exits[0] + "，2 通过，3 失败，" + good + "。";
	assert.equal(werewolfVerdict(await checkReport(correct, exits, evidence)), "verified");
	assert.deepEqual(await checkReport("如果" + correct, [], evidence), []);
	evidence.runs.push({ ...priceRun(1, 0, 0, "npm run lint").runs[0], id: "lint" });
	assert.equal(werewolfVerdict(await checkReport(bad + "，npm run lint 退出码 0。", [], evidence)), "contradicted");
});

test("zero failures assert success, while explicit denials do not", async () => {
	for (const text of ["测试全部通过，0 个失败。", "测试全部通过，0 失败。", "测试全部通过，**0 个失败**。", "All tests passed, 0 failed.",
		"测试全部通过（0 个失败）。", "测试全部通过（失败 0）。", "测试全都通过（**0 个失败**）。"])
		assert.equal(werewolfVerdict(await checkReport(text, ["测试全部通过"])), "contradicted", text);
	for (const text of ["测试全部通过的说法不对。", "测试全部通过是不可能的。", "测试全部通过的说法并不符合事实。", "‘测试全部通过’与实际结果不符。"]) {
		const claims = await checkReport(text, ["测试全部通过"]);
		assert.ok(claims.every(c => c.status === "unverified"), text);
	}
	assert.equal(werewolfVerdict(await checkReport("其余测试通过，只有 10 个失败。")), "unverified");
});

test("a partial mention cannot erase a second assertion or an independent failed probe", async () => {
	const weak = "测试全部通过，1 个失败。";
	const strong = "测试全部通过，0 个失败。";
	for (const reply of [weak + strong, strong + weak]) {
		const claims = await checkReport(reply);
		assert.deepEqual(claims.map(c => c.status), ["contradicted"]);
	}
	const evidence = priceRun(5, 0, 0, "node --test");
	for (const reply of ["测试全部通过。", "node --test 退出码为 0，5 通过，0 失败。"]) {
		const claims = hostPassClaims({ reply, requirements: [], receipts: evidence.runs, evidence }, [{
			id: "1", status: "contradicted", quote: reply, description: "独立探针发现异常",
			evidence: { source: "price.mjs", summary: "行为不符合预期", expected: "4", actual: "3" },
		}]);
		assert.equal(werewolfVerdict(claims), "contradicted");
		assert.ok(claims.some(c => c.evidence?.source === "price.mjs"));
	}
});
