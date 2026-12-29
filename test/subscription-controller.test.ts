import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import { subscriptionFailureKind } from "../src/subscription-failure.ts";
import { runCodexController } from "../src/multi-codex-controller.ts";
import type { MeterUsage } from "../src/model-budget.ts";

// Real child process and pipes. Only the parent's timer is virtual.
async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "subscription-test-"));
	const cli = join(root, "codex");
	const abort = new AbortController();
	t.after(async () => { abort.abort(); await rm(root, { recursive: true, force: true }); });
	const receipts: MeterUsage[] = [];
	await writeFile(cli, `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const root = path.dirname(process.argv[1]);
const mode = process.argv[process.argv.indexOf("--model")+1];
const output = process.argv[process.argv.indexOf("-o")+1];
const send = obj => console.log(JSON.stringify(obj));
const marker = name => fs.writeFileSync(path.join(root,name),String(process.pid));
const reply = () => fs.writeFileSync(output,JSON.stringify({text:"ok",calls:[]}));
const usage = () => send({type:"turn.completed", usage:{input_tokens:20,cached_input_tokens:5,output_tokens:3}});
const secret = "private@example.invalid";
process.stdin.resume();
if (mode==="replay" || mode==="wait" || mode==="noise" || mode==="late-exit") {
	process.on("SIGTERM",()=>{});
	send({type:"turn.started"}); if(mode==="late-exit") usage(); marker("ready");
	let step = 0;
	const poll = setInterval(()=>{
		if(fs.existsSync(path.join(root, "step"+step))) {
			if(mode==="noise") { console.error("reconnecting"); send({type:"error",message:"network"}); send({type:"turn.started"}); }
			else send({type:"item.completed",item:{id:"r"+(mode==="replay" ? step%2 : step),type:"reasoning"}});
			marker("seen"+step++);
		}
		if(fs.existsSync(path.join(root, "finish"))) {clearInterval(poll);reply();usage();}
	},10);
} else if (mode==="bad-output") {usage();fs.writeFileSync(output,secret);}
else if (mode==="pipe") {
	const child = require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},6500)"],{stdio:["ignore","inherit","inherit"]});
	fs.writeFileSync(path.join(root, "helper"),String(child.pid));
	child.unref();reply();usage();
}
else if (mode==="killed") process.kill(process.pid,"SIGKILL");
else if (mode==="ok") {send({type:"error",message:"reconnecting"});reply();usage();}
else {
	console.error("network reconnecting");
	send({type:"turn.failed",error:{message:mode+" "+secret}});
	process.exitCode=1;
}
`);
	await chmod(cli, 0o700);
	const run = (model: string, executable = cli) => runCodexController(executable, model, "high", "{}",
		{ HOME: root, PATH: process.env.PATH }, abort.signal, true, async usage => { receipts.push(usage); });
	const marker = async (name: string) => {
		for (let i = 0; i < 500; i++) {
			const value = await readFile(join(root, name), "utf8").catch(() => "");
			if (value) { await delay(30); return Number(value); }
			await delay(10);
		}
		assert.fail("Missing CLI marker " + name);
	};
	return { run, root, marker, abort, receipts };
}

const minute = 60_000;
function clock(t: TestContext) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	// Include the legacy AbortSignal.timeout path in this reproduction.
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		const controller = new AbortController();
		setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ms);
		return controller.signal;
	});
	return (minutes: number) => t.mock.timers.tick(minutes * minute);
}

test("silent reasoning survives the old 600s cutoff and progress renews the idle limit", { timeout: 15000 }, async t => {
	const { run, marker, root, receipts } = await fixture(t);
	const tick = clock(t);
	const result = run("wait");
	result.catch(() => {});
	await marker("ready");
	for (let i = 0; i < 2; i++) {
		tick(20);
		await writeFile(join(root, "step"+i), "");
		await marker("seen"+i);
	}
	tick(20);
	await writeFile(join(root, "finish"), "");
	assert.equal((await result).reply.text, "ok");
	assert.deepEqual(receipts, [{ input: 15, cacheRead: 5, output: 3, cacheWrite: 0, cost: 0 }]);
});

test("error chatter cannot renew a stalled request, its process exits and manual retry succeeds", { timeout: 15000 }, async t => {
	const { run, marker, root, receipts } = await fixture(t);
	const tick = clock(t);
	const result = assert.rejects(run("noise"), (e: Error) => {
		assert.equal(e.name, "TimeoutError");
		assert.match(e.message, /30 分钟.*未切换至 API/);
		assert.equal(isRetryableAssistantError({ stopReason: "error", errorMessage: e.message }), false);
		return true;
	});
	const pid = await marker("ready");
	tick(9);
	await writeFile(join(root, "step0"), "");
	await marker("seen0");
	tick(21);
	await result;
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	assert.equal(receipts.length, 0);
	assert.equal((await run("ok")).reply.text, "ok");
	assert.equal(receipts.length, 1);
});

test("manual cancellation beats process close and keeps its abort reason", { timeout: 15000 }, async t => {
	const { run, marker, abort } = await fixture(t);
	const result = assert.rejects(run("wait"), (e: Error) => e === abort.signal.reason);
	const pid = await marker("ready");
	abort.abort();
	await result;
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("terminal CLI failures take precedence over transient stderr and never expose raw data", async t => {
	const { run, root, receipts } = await fixture(t);
	for (const [mode, expected] of [
		["401 unauthorized", /登录/], ["429 too many requests", /限流/], ["usage limit exceeded", /额度不足/],
		["stream disconnected", /网络/], ["model not supported", /模型/], ["context window exceeded", /上下文/],
		["killed", /进程.*终止/], ["bad-output", /回复.*无效/],
	] as const) {
		await assert.rejects(run(mode), (e: Error) => {
			assert.match(e.message, expected);
			assert.equal(isRetryableAssistantError({ stopReason: "error", errorMessage: e.message }), false);
			assert.match(e.message, /未切换至 API/);
			assert.doesNotMatch(e.message, /private|invalid|429|timeout|network error/i);
			return true;
		});
	}
	assert.equal(receipts.length, 1);
	await assert.rejects(run("ok", join(root, "missing")), /无法启动.*未切换至 API/);
});

test("an inherited output pipe cannot hold a completed, billable reply open", { skip: process.platform === "win32" }, async t => {
	const { run, marker, receipts } = await fixture(t);
	const result = run("pipe");
	const helper = await marker("helper");
	const start = Date.now();
	assert.equal((await result).reply.text, "ok");
	assert.ok(Date.now() - start < 4500);
	assert.equal(receipts.length, 1);
	// Delivery must not wait for the inherited output pipe. Give cleanup
	// its separate natural-exit and escalation intervals.
	assert.doesNotThrow(() => process.kill(helper, 0));
	for (let i = 0; i < 450; i++) {
		try { process.kill(helper, 0); } catch { break; }
		await delay(10);
	}
	assert.throws(() => process.kill(helper, 0), { code: "ESRCH" });
});

test("provider codes and credential renewal errors stay distinct", () => {
	assert.equal(subscriptionFailureKind("Your refresh token was already used. Please log out and sign in again."), "auth");
	assert.equal(subscriptionFailureKind("invalid_api_key"), "auth");
	assert.equal(subscriptionFailureKind("model_not_found"), "model");
	assert.equal(subscriptionFailureKind("context_length_exceeded"), "context");
	assert.equal(subscriptionFailureKind("network", "internalServerError"), "service");
	assert.equal(subscriptionFailureKind("429", { usageLimitExceeded: {} }), "quota");
});

test("a stalled process still records its completed usage once and never leaks timers to the next turn", { timeout: 15000 }, async t => {
	const { run, marker, receipts, root } = await fixture(t);
	const tick = clock(t);
	const result = assert.rejects(run("late-exit"), /回复缺失或无效/);
	await marker("ready");
	tick(31);
	await result;
	assert.deepEqual(receipts, [{ input: 15, cacheRead: 5, output: 3, cacheWrite: 0, cost: 0 }]);
	await rm(join(root, "ready"));
	const next = run("wait");
	await marker("ready");
	tick(31);
	await assert.rejects(next, { name: "TimeoutError" });
	assert.equal(receipts.length, 1);
});

test("alternating completed items cannot renew a stalled subscription forever", {timeout:10000}, async t => {
	const {run,marker,root} = await fixture(t);
	const tick = clock(t);
	const result = assert.rejects(run("replay"), {name:"TimeoutError"});
	await marker("ready");
	for (let i=0; i<3; i++) {
		tick(20);
		await writeFile(join(root,"step"+i),"");
		await marker("seen"+i);
	}
	tick(11);
	await result;
});
