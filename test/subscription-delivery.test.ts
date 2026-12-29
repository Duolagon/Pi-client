import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runCodexController } from "../src/multi-codex-controller.ts";
import { subscriptionProvider } from "../src/multi-controller-provider.ts";
import type { MeterUsage } from "../src/model-budget.ts";

async function harness(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-delivery-"));
	const cli = join(root, "codex.cjs");
	const abort = new AbortController();
	t.after(async () => { abort.abort(); await rm(root, { recursive: true, force: true }); });
	await writeFile(cli, `#!/usr/bin/env node
const fs = require("node:fs");
const mode = process.argv[process.argv.indexOf("--model")+1];
const output = process.argv[process.argv.indexOf("-o")+1];
const marker = name => fs.writeFileSync(__dirname+"/"+name, String(process.pid));
const send = data => console.log(JSON.stringify(data));
const done = () => send({type:"turn.completed",usage:{input_tokens:20,cached_input_tokens:5,output_tokens:3}});
const failed = () => send({type:"turn.failed",error:{message:"stream disconnected secret@example.invalid"}});
const result = JSON.stringify({text:mode,calls:[]});
const write = () => fs.writeFileSync(output,result);
process.stdin.resume();
process.stdin.on("end",()=>{
	send({type:"turn.started"});
	send({type:"item.completed",item:{id:"id1",type:"agent_message",text:result}});
	fs.writeFileSync(__dirname + "/" + mode + ".dir",process.cwd());
	process.on("SIGTERM",()=>{
		if (mode === "gentle") {
			marker("terminated");
			process.exit(0);
		}
	});
	setTimeout(()=>process.exit(9),10000);
	if (mode==="failed") failed();
	else if (mode==="hold") { marker(mode); }
	else if (mode==="malformed") send({type:"turn.failed",error:{message:{toString:"secret"}}});
	else if (mode==="extra") { fs.writeFileSync(output,JSON.stringify({text:"fake",calls:[],broken:true})); done(); }
	else if (mode==="legacy") { write(); process.exit(0); }
	else if (mode==="partial") { done(); fs.writeFileSync(output,"{");setTimeout(write,240); }
	else if (mode==="missing") done();
	else if (mode==="invalid") { fs.writeFileSync(output,'{"text":"fake","calls":[null]}'); done(); }
	else if (mode==="file") {write();setTimeout(done,420);}
	else if (mode==="only-file") write();
	else if (mode==="flood") {
		for(let i=0;i<4802;i++) send({type:"item.updated",item:{id:"id1",type:"reasoning",text:"x".repeat(120)}});
		write(); done();
	} else {
		write(); done();
		if (mode==="natural") setTimeout(() => {
			if (fs.readFileSync(output,"utf8") === result) marker("natural-finish");
			process.exit(0);
		}, 750);
		if(mode==="duplicate") done();
		if(mode==="contradiction") failed();
		if(mode==="bad-exit") return setTimeout(()=>process.exit(1),10);
	}
	marker(mode);
});
`, { mode: 0o700 });
	const receipts: MeterUsage[] = [];
	const timeline: unknown[] = [];
	const run = (mode: string) => runCodexController(cli, mode, "high", "{}", { HOME: root, PATH: process.env.PATH },
		abort.signal, true, async usage => { receipts.push(usage); }, undefined, stage => timeline.push(stage));
	const ready = async (mode: string) => {
		for (let i = 0; i < 300; i++) {
			const pid = Number(await readFile(join(root, mode), "utf8").catch(() => ""));
			if (pid) return pid;
			await delay(10);
		}
		assert.fail("CLI not ready");
	};
	const workspace = (mode: string) => readFile(join(root, mode + ".dir"), "utf8");
	return { abort, run, ready, receipts, timeline, workspace, cli, root };
}

async function bounded<T>(p: Promise<T>, ms = 2000) {
	const controller = new AbortController();
	try {
		return await Promise.race([p, delay(ms, undefined, {signal:controller.signal}).then(() => assert.fail("blocked on CLI exit"))]);
	} finally { controller.abort(); }
}

async function reaped(pid: number, dir: string) {
	for (let i = 0; i < 500; i++) {
		try { process.kill(pid, 0); }
		catch (err) {
			assert.equal((err as NodeJS.ErrnoException).code, "ESRCH");
			if (await access(dir).then(() => false, () => true)) return;
		}
		await delay(10);
	}
	assert.fail("CLI or workspace still present after cleanup deadline");
}

test("completed replies leave enough time for normal CLI shutdown and keep its workspace available", async t => {
	const { run, ready, timeline, workspace } = await harness(t);
	const pending = run("natural");
	const pid = await ready("natural");
	const dir = await workspace("natural");
	assert.equal((await bounded(pending)).reply.text, "natural");
	assert.doesNotThrow(() => process.kill(pid, 0));
	await access(dir);
	assert.equal(await ready("natural-finish"), pid);
	await reaped(pid, dir);
	assert.ok(timeline.includes("graceful"));
	assert.ok(!timeline.includes("terminate") && !timeline.includes("kill"));
});

test("a cooperative CLI gets SIGTERM before force and exits without SIGKILL", { skip: process.platform === "win32" }, async t => {
	const { run, ready, timeline, workspace } = await harness(t);
	const pending = run("gentle");
	const pid = await ready("gentle");
	assert.equal((await bounded(pending)).reply.text, "gentle");
	assert.doesNotThrow(() => process.kill(pid, 0));
	await reaped(pid, await workspace("gentle"));
	assert.equal(await ready("terminated"), pid);
	assert.ok(timeline.includes("terminate"));
	assert.ok(!timeline.includes("kill"));
});

test("a final structured reply reaches the provider once even when the CLI never exits", async t => {
	const { run, ready, receipts, timeline, workspace } = await harness(t);
	const provider = subscriptionProvider([{id:"stuck", efforts:["high"]}], async () => run("stuck"));
	const stream = provider.streamSimple!(provider.models![0] as never, {messages:[
		{role:"system", content:"fixture",toolsAdded:[],timestamp:1},
		{role:"user",content:"demo",timestamp:2},
	]} as never, {});
	const events: string[] = [];
	const drain = (async () => { for await (const event of stream) events.push(event.type); })();
	const pid = await ready("stuck");
	await bounded(drain);
	assert.deepEqual(events, ["start","text_start","text_delta","text_end","done"]);
	assert.deepEqual(receipts, [{input:15,cacheRead:5,output:3,cacheWrite:0,cost:0}]);
	assert.doesNotThrow(() => process.kill(pid, 0));
	await reaped(pid, await workspace("stuck"));
	if (process.platform !== "win32") {
		assert.ok(timeline.includes("terminate"));
		assert.ok(timeline.indexOf("kill") > timeline.indexOf("terminate"));
	}
});

test("exiting the host in the grace period cleans the CLI and its private workspace", async t => {
	const { cli, root, ready, workspace } = await harness(t);
	const controller = new URL("../src/multi-codex-controller.ts", import.meta.url).href;
	const command = `
		import { runCodexController } from ${JSON.stringify(controller)};
		await runCodexController(process.argv[1], "stuck", "high", "{}", process.env, new AbortController().signal, true);
		process.exit(0);
	`;
	await promisify(execFile)(process.execPath, ["--input-type=module", "-e", command, cli], {
		cwd: root, env: { HOME: root, PATH: process.env.PATH, TMPDIR: root }, timeout: 8000,
	});
	const dir = await workspace("stuck");
	await assert.rejects(access(dir), { code: "ENOENT" });
	await reaped(await ready("stuck"), dir);
});

test("terminal failure does not wait for process exit or disclose the diagnostic", async t => {
	const {run, receipts} = await harness(t);
	await assert.rejects(bounded(run("failed")), /网络.*未切换至 API/);
	assert.equal(receipts.length,0);
});

test("completion and file may arrive in either order, including partial writes and duplicate events", async t => {
	const {run,ready,receipts} = await harness(t);
	const listeners = process.listenerCount("exit");
	for (const mode of ["file","partial","duplicate","flood"]) {
		let settled = false;
		const reply = run(mode).finally(()=>{settled=true;});
		if (mode==="file") {
			await ready(mode);
			await delay(150);
			assert.equal(settled,false);
		}
		assert.equal((await bounded(reply)).reply.text,mode);
	}
	assert.equal(receipts.length,4);
	assert.ok(receipts.every(r=>r.output===3));
	assert.ok(process.listenerCount("exit") <= listeners + 1, "draining turns share one host exit guard");
});

test("failure, cancellation and invalid output cannot authorize a partial reply", async t => {
	const {run,ready,abort} = await harness(t);
	await assert.rejects(bounded(run("contradiction")), /网络/);
	await assert.rejects(bounded(run("bad-exit")), /未切换至 API/);
	const pending = run("only-file");
	await ready("only-file");
	abort.abort();
	await assert.rejects(pending, error=>error===abort.signal.reason);
});

test("missing or malformed final files fail promptly after turn completion", async t => {
	const {run,receipts} = await harness(t);
	await Promise.all(["missing","invalid","extra"].map(mode=>assert.rejects(bounded(run(mode),5000), /回复.*无效/)));
	assert.equal(receipts.length,3);
});

test("cancellation between the CLI result and provider publication cannot dispatch a tool or a correction", async () => {
	for (const args of ["{}", "{"]) {
		const abort = new AbortController();
		let calls = 0;
		const provider = subscriptionProvider([{ id: "fixture", efforts: [] }], async () => {
			calls++;
			abort.abort();
			return {reply:{text:"", calls:[{name:"read",arguments:args}]},input:20,generated:5};
		});
		const stream = provider.streamSimple!(provider.models![0] as never, {messages:[
			{role:"system",content:"fixture",toolsAdded:[{name:"read",description:"demo",parameters:{type:"object"}}],timestamp:1},
			{role:"user",content:"demo",timestamp:2},
		]} as never, {signal:abort.signal});
		const events = [];
		for await (const e of stream) {
			events.push(e.type);
			if (e.type==="error") {
				assert.equal(e.error.stopReason,"aborted");
				assert.equal(e.error.usage.totalTokens,25);
			}
		}
		assert.deepEqual(events,["start","error"]);
		assert.equal(calls,1);
	}
});

test("a lone file is bounded but never authorizes execution and a clean legacy exit still delivers", async t => {
	const { run, timeline } = await harness(t);
	t.mock.timers.enable({apis:["setTimeout"]});
	const failure = assert.rejects(run("only-file"), /回复缺失或无效/);
	for (let i = 0; i < 300 && !timeline.includes("file"); i++) await delay(10);
	assert.ok(timeline.includes("file"));
	t.mock.timers.tick(10_001);
	await failure;
	assert.equal(timeline.includes("parsed"),false);
	assert.equal((await run("legacy")).reply.text, "legacy");
	await assert.rejects(run("malformed"), /未切换至 API/);
});

test("stop after completion wins over the pending file confirmation and preserves usage", async t => {
	const { run, abort, timeline, receipts } = await harness(t);
	t.mock.timers.enable({apis:["setTimeout"]});
	const failure = assert.rejects(run("stuck"), error=>error===abort.signal.reason);
	for (let i=0; i<300 && !timeline.includes("completed"); i++) await delay(10);
	assert.ok(timeline.includes("completed"));
	abort.abort();
	await failure;
	assert.equal(receipts.length,1);
	assert.equal(timeline.includes("parsed"),false);
});

test("reaping one stalled CLI does not interrupt a different conversation or mix usage", async t => {
	const left = await harness(t);
	const right = await harness(t);
	const held = assert.rejects(right.run("hold"), error => error === right.abort.signal.reason);
	const pid = await right.ready("hold");
	assert.equal((await bounded(left.run("stuck"))).reply.text, "stuck");
	assert.equal(left.receipts.length, 1);
	await reaped(await left.ready("stuck"), await left.workspace("stuck"));
	assert.doesNotThrow(() => process.kill(pid, 0));
	right.abort.abort();
	await held;
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	assert.deepEqual(right.receipts, []);
});
