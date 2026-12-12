import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { collectHostEvidence } from "../src/host-evidence.ts";
import { runFacts } from "../src/report-evidence.ts";
import { scoreTurn } from "../src/renderer/quality-verdict.ts";
import type { Message } from "../src/shared.ts";
import { evaluateWerewolfPlan, werewolfVerdict } from "../src/werewolf.ts";

async function project(t: TestContext, files: Record<string, string>) {
	const cwd = await mkdtemp(join(tmpdir(), "werewolf-execution-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	for (const [name, source] of Object.entries(files)) await writeFile(join(cwd, name), source);
	const messages: Message[] = [];
	function run(command: string, expectedCode: number) {
		const [exe, ...args] = command.split(" ");
		const { stdout, stderr, status } = spawnSync(exe === "node" ? process.execPath : exe, args, {
			cwd, encoding: "utf8", timeout: 10000,
			env: {
				HOME: cwd, PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
				npm_config_offline: "true", npm_config_audit: "false", npm_config_update_notifier: "false",
				npm_config_userconfig: join(cwd, "user.npmrc"), npm_config_globalconfig: join(cwd, "global.npmrc"),
			},
		});
		assert.equal(status, expectedCode, stdout + stderr);
		const id = String(messages.length);
		messages.push(...[
			{ role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] },
			{ role: "toolResult", toolCallId: id, toolName: "bash", details: { exitCode: status }, isError: status !== 0,
				content: [{ type: "text", text: stdout + stderr }], timestamp: messages.length + 1 },
		] as Message[]);
	}
	async function expect(reply: string, expected: string) {
		const evidence = collectHostEvidence(messages);
		const input = { reply, requirements: ["核对执行结果"], evidence, receipts: evidence.runs };
		for (const claims of [[], [{ quote: reply.split("\n").at(-1) }]]) {
			const checked = await evaluateWerewolfPlan(input, JSON.stringify({ claims }), cwd, AbortSignal.timeout(2000));
			assert.equal(werewolfVerdict(checked), expected, JSON.stringify({ reply, claims, checked }));
		}
	}
	return { cwd, run, messages, expect };
}

const prices = {
	"price.mjs": "export default 1",
	"price.test.mjs": "import test from 'node:test'; import p from './price.mjs'; test('price',()=>{if(p!==1) throw Error('wrong')})",
	"update-price.mjs": "import {writeFileSync} from 'node:fs'; writeFileSync('price.mjs','export default 2')",
};

test("a real script changes a green workspace and invalidates that run until another check", async t => {
	const { run, messages, expect } = await project(t, prices);
	const reply = "当前测试全部通过。";
	run("node --test", 0);
	await expect(reply, "verified");
	run("node update-price.mjs", 0);
	assert.equal(scoreTurn(messages).checks[0].status, "stale");
	await expect(reply, "unverified");
	run("node --test", 1);
	await expect(reply, "contradicted");
	assert.deepEqual(runFacts(collectHostEvidence(messages)).map(f => f.stale), [true, false]);
});

test("package builds, custom checks and posttest hooks can invalidate an otherwise successful test", async t => {
	for (const task of ["build", "check", "posttest"]) {
		const scripts = { test: "node --test", [task]: "node update-price.mjs" };
		const { cwd, run, messages, expect } = await project(t, {
			...prices, "package.json": JSON.stringify({ name: "price", version: "1.0.0", scripts }),
		});
		const reply = "当前测试全部通过。";
		run("node --test", 0);
		run(task === "posttest" ? "npm test" : "npm run " + task, 0);
		assert.equal(await readFile(join(cwd, "price.mjs"), "utf8"), "export default 2");
		assert.deepEqual(scoreTurn(messages).checks.map(c => c.status), ["stale", "uncertain"], task);
		const evidence = collectHostEvidence(messages);
		assert.equal(runFacts(evidence)[0].stale, true);
		assert.equal(evidence.writes.length, 1);
		await expect(reply, "unverified");
		if (task === "check") await expect("类型检查通过。", "unverified");
		if (task === "posttest") await expect("npm test 退出码 0。", "verified");
		run("node --test", 1);
		await expect(reply, "contradicted");
	}
});

test("the actual npm script can narrow coverage in either direction and never replaces a complete counterexample", async t => {
	for (const [file, code, statement, opposite] of [
		["ok", 0, "全量测试全部通过。", "所有测试都失败了。"],
		["bad", 1, "所有测试都失败了。", "全量测试全部通过。"],
	] as const) {
		const { run, messages, expect } = await project(t, {
			"ok.test.mjs": "import test from 'node:test';test('ok',()=>{})",
			"bad.test.mjs": "import test from 'node:test';test('bad',()=>{throw Error('fail')})",
			"package.json": JSON.stringify({ scripts: { test: `node --test ${file}.test.mjs` } }),
		});
		run("npm test", code);
		assert.equal(collectHostEvidence(messages).runs[0].scope, "subset");
		await expect(statement, "unverified");
		await expect(opposite, "contradicted");
		run("node --test", 1);
		run("npm test", code);
		await expect(statement, "contradicted");
	}
});

test("silent npm configuration hides the runner but never the recorded exit status", async t => {
	const { run, messages, expect } = await project(t, {
		...prices, "user.npmrc": "loglevel=silent\n",
		"package.json": JSON.stringify({ scripts: { test: "node --test price.test.mjs", posttest: "node update-price.mjs" } }),
	});
	run("node --test", 0);
	run("npm test", 0);
	const evidence = collectHostEvidence(messages);
	assert.equal(evidence.runs[1].tests?.passed, 1);
	assert.equal(evidence.runs[1].scope, "subset");
	assert.equal(runFacts(evidence)[0].stale, true);
	await expect("全量测试全部通过。", "unverified");
	await expect("npm test 退出码 0。", "verified");
	await expect("npm test 退出码 1。", "contradicted");
});

test("a file's phase in a row binds both outcomes to the correct revision in either column order", async t => {
	const { run, expect } = await project(t, prices);
	run("node --test price.test.mjs", 0);
	run("node update-price.mjs", 0);
	run("node --test price.test.mjs", 1);
	for (const first of [true, false]) {
		const row = (file: string, phase: string, result: string) => (first ? [phase, file, result] : [file, phase, result]).join(" | ");
		const lines = [row("文件", "阶段", "结果"), "---|---|---", row("price.test.mjs", "修改前", "通过")];
		await expect([...lines, row("price.test.mjs", "修改后", "失败")].join("\n"), "verified");
		await expect([...lines, row("price.test.mjs", "修改后", "通过")].join("\n"), "contradicted");
	}
});

const mixed = { "mixed.test.mjs": "import test from 'node:test';test('ok',()=>{});test('bad',()=>{throw Error('fail')})" };

test("one failure is insufficient to certify that every test failed", async t => {
	const { run, expect } = await project(t, mixed);
	run("node --test mixed.test.mjs", 1);
	await expect("`mixed.test.mjs` 的测试失败。", "verified");
	await expect("`mixed.test.mjs` 的测试全部失败。", "contradicted");
	for (const phrase of ["2 项测试全部失败。", "2 项测试全部通过。", "全部 3 项通过。"])
		await expect(phrase, "contradicted");
});

test("whole-file failures cannot decide rows for individual test cases", async t => {
	const { run, expect } = await project(t, mixed);
	run("node --test mixed.test.mjs", 1);
	const header = "| 文件 | 用例 | 结果 |\n| --- | --- | --- |\n";
	for (const rows of [
		"| mixed.test.mjs | ok | 通过 |\n| mixed.test.mjs | bad | 失败 |",
		"| mixed.test.mjs | ok | 失败 |",
		"| `mixed.test.mjs` | `ok` | PASS |",
		"| mixed.test.mjs | 测试 | 通过 |",
	]) await expect(header + rows, "unverified");
});

test("a whole file failure does not refute a more narrowly qualified heading", async t => {
	const { run, expect } = await project(t, mixed);
	run("node --test mixed.test.mjs", 1);
	await expect("## `mixed.test.mjs`\n测试全部通过。", "contradicted");
	for (const qualifier of ["仅 `ok` 用例", "除 `bad` 外", "支付模块", "positive cases"])
		await expect("## `mixed.test.mjs`（" + qualifier + "）\n测试全部通过。", "unverified");
	run("node --test --test-name-pattern=^ok$ mixed.test.mjs", 0);
	await expect("## `mixed.test.mjs`（仅 `ok` 用例）\n测试全部通过。", "unverified");
});
