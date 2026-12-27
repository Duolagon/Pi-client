import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { runObjectiveChecks, scriptEnvironment, gradeVerdict } from "../src/grail-judge.ts";
import { collectHostEvidence, type EvidenceMessage } from "../src/host-evidence.ts";
import { scoreTurn } from "../src/renderer/quality-verdict.ts";
import type { Message } from "../src/shared.ts";
import { isVerifyCommand, shellMayWrite } from "../src/verification-command.ts";
import { checkUncertainty } from "../src/verification-observation.ts";
import { evaluateWerewolfPlan, werewolfVerdict } from "../src/werewolf.ts";

function observe(command: string, output: string, extra: Record<string, unknown> = {}) {
	const messages: EvidenceMessage[] = [
		{ role: "assistant", content: [{ type: "toolCall", id: "edit", name: "edit", arguments: { path: "a.ts" } }] },
		{ role: "toolResult", toolCallId: "edit", content: [], timestamp: 10 },
		{ role: "assistant", content: [{ type: "toolCall", id: "run", name: "bash", arguments: { command } }] },
		{ role: "toolResult", toolCallId: "run", content: [{ type: "text", text: output }], details: { exitCode: 0, ...extra }, timestamp: 20 },
	];
	const evidence = collectHostEvidence(messages);
	const verdict = scoreTurn(messages as Message[]);
	async function review(reply: string) {
		const input = { evidence, reply, requirements: ["执行检查并报告结果"], receipts: evidence.runs };
		const proposals = [{ quote: reply, receipt: { id: "run", expectedExitCode: 0 } }];
		const statuses = await Promise.all([[], proposals].map(async claims =>
			werewolfVerdict(await evaluateWerewolfPlan(input, JSON.stringify({ claims }), tmpdir(), AbortSignal.timeout(2000)))));
		assert.equal(statuses[0], statuses[1], reply);
		return statuses[0];
	}
	return { run: evidence.runs[0], verdict, review };
}

test("a real tsc failure behind a zero-exit npm pipeline is inconclusive for Grail, Werewolf and the transcript", async t => {
	const project = await mkdtemp(join(tmpdir(), "pi-wrapped-check-"));
	t.after(() => rm(project, { recursive: true, force: true }));
	const manifest = { scripts: { test: "node --test", check: "tsc --noEmit --skipLibCheck --target es2022 a.ts | cat" } };
	await writeFile(join(project, "package.json"), JSON.stringify(manifest));
	await writeFile(join(project, "a.ts"), 'export const price: number = "wrong";');
	await writeFile(join(project, "smoke.test.mjs"), 'import {test} from "node:test"; test("smoke", () => {});');
	const PATH = [resolve("node_modules/.bin"), process.env.PATH].join(delimiter);
	const env = scriptEnvironment({ PATH, HOME: project }, join(project, "npm-cache"));
	const objective = await runObjectiveChecks({
		project, manifest, files: ["package.json"], env, deadline: Date.now() + 20000, signal: new AbortController().signal,
	});
	const check = objective.runs.find(run => run.name === "check")!;
	assert.equal(check.exitCode, 0);
	assert.match(check.output, /TS2322/);
	assert.equal(check.errorCount, 1);
	assert.equal(objective.status, "unavailable");
	assert.equal(gradeVerdict({ objective }).grade, "unjudgeable");
	const { run, verdict, review } = observe(check.command, check.output);
	assert.equal(run.exitCode, 0);
	assert.match(run.uncertainty!, /TypeScript/);
	assert.equal(verdict.omen, "unverified");
	assert.equal(verdict.checks[0].status, "uncertain");
	assert.equal(await review("类型检查通过。"), "unverified");
	assert.equal(await review("npm run check 退出码为 0。"), "verified");
	assert.equal(await review("npm run check 退出码为 1。"), "contradicted");
	assert.equal(await review("npm run check 退出码为 0，类型检查通过。"), "unverified");
});

test("shell control cannot hide failed checks or turn a printed example into proof", async () => {
	for (const [command, output, reply] of [
		["npm run check", "> check\n> tsc --noEmit | cat\n", "类型检查通过。"],
		["tsc --noEmit", "\x1b[31ma.ts(2,4): error TS2322:\x1b[0m invalid", "类型检查通过。"],
		["npm run check", "> check\n> echo success\nsuccess", "类型检查通过。"],
		["npm run lint", "> lint\n> eslint . || true", "lint 通过。"],
		["npm run lint", "✖ 2 problems (1 error, 1 warning)", "lint 通过。"],
		["npm test", "> test\n> node --test | cat\nℹ tests 1\nℹ pass 1\nℹ fail 0", "测试全部通过。"],
	]) {
		const { run, verdict, review } = observe(command, output);
		assert.ok(run.uncertainty, output);
		assert.equal(run.tests, undefined);
		assert.equal(verdict.omen, "unverified", output);
		assert.equal(await review(reply), "unverified", output);
	}
	const piped = observe("tsc --noEmit | cat", "");
	assert.ok(!isVerifyCommand(piped.run.command));
	assert.equal(await piped.review("tsc --noEmit | cat 退出码为 0。"), "verified");
	assert.equal(await piped.review("类型检查通过。"), "unverified");
});

test("a script with an intact exit, warnings or quoted pattern data still reports success", async () => {
	const { run, verdict, review } = observe("npm run check", "> check\n> tsc --noEmit && tsc --noEmit -p 'a|b'\nFound 0 errors.");
	assert.equal(run.uncertainty, undefined);
	assert.equal(verdict.omen, "verified");
	assert.equal(await review("类型检查通过。"), "verified");
	const lint = observe("npm run lint", "✖ 2 problems (0 errors, 2 warnings)");
	assert.equal(lint.run.uncertainty, undefined);
	assert.equal(await lint.review("lint 通过。"), "verified");
});

test("a package receipt can narrow coverage without turning ordinary read-only checks into writes", async () => {
	const counts = "\nℹ tests 1\nℹ pass 1\nℹ fail 0";
	for (const script of ["node --test ok.test.mjs", "node --test --test-name-pattern=ok", "vitest run auth", "jest parser"]) {
		const output = "\x1b[32m> @app/pkg@1.0.0 test\x1b[0m\r\n> " + script + counts;
		const { run, review } = observe("npm test", output);
		assert.equal(shellMayWrite("npm test", output), false);
		assert.equal(run.scope, "subset");
		assert.equal(await review("全量测试全部通过。"), "unverified");
	}
	const full = "> app@2.0.0 test /tmp/project\n> node --test" + counts;
	const hidden = observe("npm test", counts);
	assert.equal(hidden.run.scope, "subset");
	assert.equal(await hidden.review("全量测试全部通过。"), "unverified");
	assert.equal(await hidden.review("npm test 退出码 0。"), "verified");
	assert.equal(observe("pnpm test", full).run.scope, "full");
	assert.equal(observe("npm test -- --filter foo", full).run.scope, "subset");
	assert.equal(shellMayWrite("npm test", full), false);
	assert.equal(shellMayWrite("npm test", full, true), true);
	assert.equal(shellMayWrite("npm run check", "> check\n> tsc --noEmit"), false);
	assert.equal(shellMayWrite("npm run check", "> check\n> node update.mjs"), true);
	const pretest = "> pretest\n> node update.mjs\n" + full;
	assert.equal(shellMayWrite("npm test", pretest), true);
	assert.equal(await observe("npm test", pretest).review("全量测试全部通过。"), "verified");
	for (const output of [full + "\n> posttest\n> node update.mjs", full + "\n> posttest", "> test\n> node --test && node update.mjs" + counts]) {
		assert.equal(shellMayWrite("npm test", output), true);
		assert.equal(await observe("npm test", output).review("全量测试全部通过。"), "unverified");
	}
});

test("a frozen custom Grail check is attributable only to its own script, never an unrelated task or a later write", () => {
	const command = "npm run lint";
	const output = "> lint\n> node lint.mjs";
	const check = { command, output, exitCode: 0 };
	assert.equal(shellMayWrite("npm run check", "> check\n> node --check src/add.mjs"), false);
	assert.ok(checkUncertainty(check));
	assert.equal(checkUncertainty({ ...check, scriptBody: "node lint.mjs" }), undefined);
	assert.ok(checkUncertainty({ ...check, scriptBody: "node another.mjs" }));
	assert.ok(checkUncertainty({ ...check, scriptBody: "node lint.mjs", output: output + "\n> postlint\n> node update.mjs" }));
});

test("inconsistent counts and clipped tool output preserve only the command receipt", async () => {
	for (const { run, review, verdict } of [
		observe("node --test", "ℹ tests 1\nℹ pass 1\nℹ fail 1"),
		observe("npm test", "ℹ tests 1\nℹ pass 1", { truncation: { truncated: true } }),
		observe("npm test", "ℹ tests 1\nℹ pass 1", { desktopToolOutput: { id: "archived" } }),
		observe("node --test", "", { desktopToolOutput: { id: "archived" } }),
	]) {
		assert.equal(verdict.omen, "unverified");
		assert.ok(run.uncertainty);
		assert.equal(run.tests, undefined);
		assert.equal(await review("测试全部通过。"), "unverified");
		assert.equal(await review(run.command + " 退出码 0。"), "verified");
	}
});

test("a filename or filter containing a runner name does not change which check ran", () => {
	assert.equal(observe("node --test lint.test.mjs", "").run.kind, "test");
	assert.equal(observe("npm test -- lint", "").run.kind, "test");
	assert.equal(observe("npx tsc eslint.ts", "").run.kind, "check");
	assert.equal(observe("npm run check:lint", "").run.kind, "lint");
	assert.equal(observe("ruff check .", "").run.kind, "lint");
});

test("an uncertain re-run displaces only its own earlier evidence across A, B and tsc", async () => {
	const events: EvidenceMessage[] = [];
	const add = (id: string, command: string, output: string, exitCode = 0) => {
		events.push(
			{ role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] },
			{ role: "toolResult", toolCallId: id, content: [{ type: "text", text: output }], details: { exitCode }, timestamp: events.length },
		);
	};
	const green = "ℹ tests 1\nℹ pass 1\nℹ fail 0";
	const red = "ℹ tests 1\nℹ pass 0\nℹ fail 1";
	const run = async (reply: string) => {
		const evidence = collectHostEvidence(events);
		const input = { evidence, receipts: evidence.runs, reply, requirements: ["逐项检查"] };
		const claims = await evaluateWerewolfPlan(input, '{"claims":[]}', tmpdir(), AbortSignal.timeout(2000));
		return werewolfVerdict(claims);
	};
	add("a", "node --test a.test.mjs", green);
	add("ts", "tsc --noEmit", "");
	add("b", "node --test b.test.mjs", red, 1);
	add("ts-again", "tsc --noEmit | cat", "src/a.ts(1,2): error TS2322: incompatible");
	assert.equal(await run("类型检查通过。"), "unverified");
	assert.equal(await run("`a.test.mjs` 的测试都通过了。"), "verified");
	assert.equal(await run("`b.test.mjs` 的测试都通过了。"), "contradicted");
	add("a-again", "node --test a.test.mjs | cat", red);
	assert.equal(await run("`a.test.mjs` 的测试都通过了。"), "unverified");
	assert.equal(await run("`b.test.mjs` 的测试都通过了。"), "contradicted");
	add("ts-direct", "tsc --noEmit", "");
	assert.equal(await run("类型检查通过。"), "verified");
});

test("Grail keeps a complete direct summary after long output but rejects the same tail behind a pipeline", async t => {
	const project = await mkdtemp(join(tmpdir(), "pi-long-summary-"));
	t.after(() => rm(project, { recursive: true, force: true }));
	await writeFile(join(project, "smoke.test.mjs"), 'import {test} from "node:test"; test("smoke", () => console.log("x".repeat(90000)));');
	const env = scriptEnvironment({ PATH: process.env.PATH, HOME: project }, join(project, "npm-cache"));
	for (const script of ["node --test", "node --test | cat"]) {
		const manifest = { scripts: { test: script } };
		await writeFile(join(project, "package.json"), JSON.stringify(manifest));
		const objective = await runObjectiveChecks({
			project, manifest, files: ["package.json"], env, deadline: Date.now() + 20000, signal: new AbortController().signal,
		});
		const run = objective.runs[0];
		assert.equal(run.exitCode, 0);
		assert.equal(run.outputTruncated, true);
		assert.equal(run.passedCount, 1);
		assert.equal(objective.status, script.includes("|") ? "unavailable" : "pass");
	}
});

test("raw zero and passing-looking output cannot override contradictory execution evidence", () => {
	for (const execution of [
		{ status: "failed", exitCode: 0 },
		{ status: "uncertain", exitCode: 0 },
		{ status: "completed", exitCode: 1 },
		{ status: "unknown", exitCode: 0 },
		{ status: "completed", exitCode: 0, reason: {} },
		{ status: "completed", exitCode: 0, processDenied: true },
		null,
	]) {
		const { run } = observe("node --test", "ℹ tests 1\nℹ pass 1\nℹ fail 0", { execution });
		assert.equal(run.exitCode, 0);
		assert.ok(run.uncertainty, JSON.stringify(execution));
		assert.equal(run.tests, undefined);
	}
	for (const receipt of [{}, { execution: { status: "completed", exitCode: 0 } }]) {
		const { run } = observe("node --test", "ℹ tests 1\nℹ pass 1\nℹ fail 0", receipt);
		assert.equal(run.tests?.passed, 1);
		assert.equal(run.uncertainty, undefined);
	}
});
