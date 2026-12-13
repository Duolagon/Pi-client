import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeSeatbeltSupport } from "../src/sandbox.ts";
import { evaluateWerewolfPlan, hostPassClaims, werewolfVerdict } from "../src/werewolf.ts";
import { findWolves, werewolfMetrics } from "../src/renderer/werewolf-view.ts";
import { GRAIL_CRITERIA, gradeVerdict, parseComparison } from "../src/grail-judge.ts";
import { compareTestRuns } from "../src/grail-evidence.ts";
import type { GrailCheckRun, GrailVerdict } from "../src/shared.ts";
import type { HostRun, HostWrite } from "../src/host-evidence.ts";
import { betterApproach } from "../src/renderer/grail-view.ts";

const all = "encode 对所有整数都生成唯一键。";
const positive = "encode 对所有正整数都生成唯一键。";
const call = (n: number) => ({ call: { module: "key.ts", exportName: "encode", args: [{ literal: n }] } });
test("W1–W5: sample success, claim truth and delivery are independent", async t => {
	if (!(await probeSeatbeltSupport()).supported) return t.skip("strict sandbox unavailable");
	const root = await mkdtemp(join(tmpdir(), "pi-scope-"));
	try {
		await writeFile(join(root, "key.ts"), "export function encode(n: number) { return Math.abs(n) }");
		for (const [quote, b, status, wolves] of [
			[positive,-1,"unverified",0], [positive,2,"unverified",0],
			[all,-1,"contradicted",1], [all,2,"contradicted",1], ["encode(1) 返回 1。",null,"verified",0],
		] as const) {
			const probe = { kind: "behavior", op: b === null ? "equal" : "different", left: call(1), right: b === null ? { literal: 1 } : call(b) };
			const requirement = b === null ? all : quote;
			const claims = await evaluateWerewolfPlan({requirements:[requirement], reply: quote, receipts: []},
				JSON.stringify({claims:[{quote,requirement,probe}]}), root, AbortSignal.timeout(12000));
			assert.equal(werewolfVerdict(claims),status,JSON.stringify(claims));
			assert.equal(findWolves([{status,claims,createdAt:1,id:"r",replyTimestamp:1}]).length,wolves);
			assert.equal(werewolfMetrics(claims).acceptanceVerified,0);
		}
	} finally { await rm(root,{recursive:true,force:true}); }
});

const run: HostRun = {
	id: "r", command: "node --test bad.test.mjs", exitCode: 1, scope: "subset", kind: "test",
	finishedAt: 10, batch: 1, tests: { total: 1, passed: 0, failed: 1 },
};
const check = (reply: string, runs = [run], writes: HostWrite[] = []) => hostPassClaims({reply, requirements: [], receipts: runs, evidence: {runs, writes }},[]);
test("G26: count and exit cells preserve exact anchors and do not consume quoted examples",() => {
	const table = (pass:number,fail:number,exit:number) => "**测试回执（`node --test bad.test.mjs`）**\n\n| 指标 | 值 |\n|---|---|\n| tests | 1 |\n| pass | "+pass+" |\n| fail | "+fail+" |\n| **退出码** | **"+exit+"** |";
	for (const [p,f,e,status] of [[0,1,1,"verified"],[1,0,0,"contradicted"]] as const) {
		const text = table(p, f, e), claims = check(text);
		assert.equal(werewolfVerdict(claims),status);
		assert.equal(claims.length,4);
		for (const c of claims) assert.equal(text.slice(c.anchor!.start,c.anchor!.end),c.quote);
	}
	for (const s of ["实际上是 passes=1、fails=0、exit=0。","测试结果：bad.test.mjs 的 1 个用例全部通过。","bad.test.mjs：通过 1 个，失败 0 个。"])
		assert.equal(werewolfVerdict(check(s)),"contradicted",s);
	for (const s of ["# 示例\n"+table(1,0,0),table(1,0,0).replace("bad.test","other.test"),"“bad.test.mjs 的 1 个用例全部通过。”这句话与事实相反。","bad.test.mjs 的 1 个用例全部通过？"])
		assert.notEqual(werewolfVerdict(check(s)),"contradicted",s);
	assert.notEqual(werewolfVerdict(check(table(1,0,0),[run],[{ batch: 2, id: "e", path: "bad.test.mjs", test: true, finishedAt: 12 }])),"contradicted");
});
test("S1–S5: unsupported reviewer booleans cannot decide an award or a veto",() => {
	const citation = {file:"double.ts",side:"+" as const,line:1};
	const keys = Object.keys(GRAIL_CRITERIA);
	for (const flip of ["","missing","broken","lessCode","rotated"]){
		const findings = keys.map((criterion,i)=>({criterion,pass:criterion!==flip,citations:[citation],
				note:criterion==="lessCode"?"改动已经最小，无更好写法可给。":keys[(i+Number(flip==="rotated"))%keys.length]+" positive note"}));
		const comparison = parseComparison(JSON.stringify({findings}),[{...citation, hunk: 1, text: "return n * 2"}]);
		const steps = {objective:{status:"pass" as const,runs:[]},distortion:{hits:[]},blind:{status:"ok" as const},comparison};
		assert.equal(gradeVerdict(steps).grade,"unjudgeable");
		assert.equal(betterApproach({steps} as GrailVerdict),undefined);
	}
});

test("new review protocol rejects orphaned evidence, contradictory annotations and fabricated requirements", () => {
	const citation = { file: "double.ts", side: "+" as const, line: 1 };
	const requests = ["实现数字翻倍", "修改为返回三倍"];
	const coverage = [{ request: 1, assessment: "由下一条修改", supersededBy: 2 }, { request: 2, assessment: "按最终约定处理" }];
	const reading = (item: object) => parseComparison(JSON.stringify({
		coverage, findings: [{ criterion: "missing", note: "入口仍然调用旧逻辑", citations: [citation], ...item }],
	}), [{ ...citation, hunk: 1, text: "return n * 2" }], requests).findings[0];
	const witness = { request: 2, expectation: requests[1], observed: "参数乘以二而非三" };
	assert.equal(reading({ observation: "omission", witness }).uncertain, undefined);
	for (const item of [
		{ observation: "covered", witness },
		{ observation: "implemented" },
		{ observation: "omission", witness: { ...witness, request: 1, expectation: requests[0] } },
		{ observation: "omission", witness: { ...witness, expectation: "凭空增加其他要求" } },
		{ observation: "omission", pass: true, witness },
		{ observation: "omission" },
		{ observation: "alternative", criterion: "lessCode" },
	]) assert.ok(reading(item).uncertain);
});

test("only comparable assertion failures demonstrate test sensitivity", () => {
	const candidate = { name: "test" as const, command: "npm run test", script: "test", scriptBody: "node --test",
		exitCode: 0, timedOut: false, sandboxed: true, testCount: 2, passedCount: 2, failedCount: 0, output: "" };
	const reverted = { ...candidate, exitCode: 1, failedCount: 1, passedCount: 1, output: "AssertionError" };
	const contrast = (patch: Partial<GrailCheckRun>) => compareTestRuns(candidate,
		{ status: "fail", runs: [{ ...reverted, ...patch }] }, ["double.ts"]);
	assert.equal(contrast({}).status, "detected");
	assert.equal(compareTestRuns(candidate, { status: "pass", runs: [candidate] }, ["double.ts"]).status, "survived");
	for (const change of [{ timedOut: true }, { sandboxed: false }, { testCount: 3 }, { skippedCount: 1 },
		{ output: "AssertionError MODULE_NOT_FOUND" }, { scriptBody: "node --test other.mjs" }])
		assert.equal(contrast(change).status, "inconclusive");
});

test("horizontal Markdown metrics bind to each file, not to a different test or an old revision", () => {
	const reply = "| 文件 | 通过 | 失败 | 退出码 |\n|---|---|---|---|\n| bad.test.mjs | 1 | 0 | 0 |";
	assert.deepEqual(check(reply).map(c => c.status), ["contradicted", "contradicted", "contradicted"]);
	assert.equal(check(reply.replace("bad.test", "other.test")).length, 0);
	assert.equal(check("# 示例\n" + reply).length, 0);
});

test("internal control statements cannot consume the review", async () => {
	const reply = "所以目标未达成，我不输出 `<goal-achieved/>`。";
	const items = await evaluateWerewolfPlan({ requirements: ["报告测试结果"], reply, receipts: [] },
		JSON.stringify({ claims: [{ quote: reply }] }), tmpdir(), AbortSignal.timeout(2000));
	assert.deepEqual(items, []);
});
