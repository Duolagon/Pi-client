import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
		const { stdout, stderr, status } = spawnSync(process.execPath, command.split(" ").slice(1), {
			cwd, env: { HOME: cwd, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 10000,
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
	return { run, messages, expect };
}

test("a real script changes a green workspace and invalidates that run until another check", async t => {
	const { run, messages, expect } = await project(t, {
		"price.mjs": "export default 1",
		"price.test.mjs": "import test from 'node:test'; import p from './price.mjs'; test('price',()=>{if(p!==1) throw Error('wrong')})",
		"update-price.mjs": "import {writeFileSync} from 'node:fs'; writeFileSync('price.mjs','export default 2')",
	});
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

const mixed = { "mixed.test.mjs": "import test from 'node:test';test('ok',()=>{});test('bad',()=>{throw Error('fail')})" };

test("one failure is insufficient to certify that every test failed", async t => {
	const { run, expect } = await project(t, mixed);
	run("node --test mixed.test.mjs", 1);
	await expect("`mixed.test.mjs` 的测试失败。", "verified");
	await expect("`mixed.test.mjs` 的测试全部失败。", "contradicted");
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
