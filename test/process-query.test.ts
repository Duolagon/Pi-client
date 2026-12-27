import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildSeatbeltProfile } from "../src/sandbox.ts";
import { createGuardedBashOperations } from "../src/host-guard-bash.ts";
import { MonitorService } from "../src/monitor-service.ts";
import { validateDesktopToolInput, validateToolInvocation } from "../src/tool-control-types.ts";

test("ProcessQuery only accepts bounded, typed filters at the host boundary", () => {
	const input = { pid: process.pid, limit: 1, sort: "memory" };
	assert.deepEqual(validateToolInvocation({ tool: "ProcessQuery", toolCallId: "probe", input }).input, input);
	for (const bad of [{ command: "ps" }, { pid: "1" }, { pid: -1 }, { pid: 1.2 }, { limit: 0 }, { limit: 101 },
		{ sort: "args" }, { name: " " }, { name: "bad\nname" }, { name: "a".repeat(81) }, { env: true }])
		assert.throws(() => validateDesktopToolInput("ProcessQuery", bad));
});

test("Seatbelt ps and top denials remain failures after a pipe or successful final command", { skip: process.platform !== "darwin" }, async t => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-process-"));
	const profile = join(cwd, "probe.sb");
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await writeFile(profile, buildSeatbeltProfile(cwd));
	const ops = createGuardedBashOperations();
	const run = async (command: string) => {
		let output = "";
		const result = await ops.exec(`/usr/bin/sandbox-exec -f '${profile}' /bin/sh -c '${command}'`, cwd,
			{ onData: data => { output += data.toString(); }, timeout: 5 });
		return { output, code: result.exitCode, execution: result.execution };
	};
	for (const cmd of ["ps -A -o pid,ppid,%cpu,%mem,etime,comm -r | head -26; echo tail", "top -l 1 -n 1; echo tail", "/bin/ps -p $$"]) {
		const result = await run(cmd);
		assert.match(result.output, /Operation not permitted/);
		assert.equal(result.code, cmd.endsWith("echo tail") ? 0 : 126);
		assert.equal(result.execution.status, "failed");
		assert.equal(result.execution.processDenied, true);
		assert.match(result.execution.reason!, /ProcessQuery/);
	}
	assert.equal((await run("echo /bin/sh: /bin/ps: Operation not permitted")).code, 0);
	assert.equal((await run("echo permission denied >&2; true")).code, 0);
	assert.equal((await run("false | true")).code, 0);
	assert.equal((await run("ps -p $$; exit 7")).code, 7);
});

test("background status and completion agree on sandboxed process query failure", { skip: process.platform !== "darwin" }, async t => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-process-bg-"));
	const profile = join(cwd, "probe.sb");
	const notices: string[] = [];
	const monitors = new MonitorService({ deliver: async (_, params) => { notices.push(params.content); return "sent"; } });
	t.after(async () => { await monitors.close(); await rm(cwd, { recursive: true, force: true }); });
	await writeFile(profile, buildSeatbeltProfile(cwd));
	const { id } = monitors.startShell({ conversationId: "parent", rootConversationId: "parent", workingDirectory: cwd,
		sandboxProfileFile: profile, command: "ps -p $$ | head -1; echo tail" });
	for (let i = 0; i < 250 && !notices.length; i++) await delay(20);
	assert.equal(monitors.shellOutputStatus(id).status, "failed");
	const result = monitors.readShell(id);
	assert.equal(result.exit_code, 0);
	assert.equal(result.execution?.exitCode, 0);
	assert.equal(result.execution?.status, "failed");
	assert.match(result.execution?.reason!, /ProcessQuery/);
	assert.match(result.stderr, /Operation not permitted/);
	assert.match(notices[0], /ProcessQuery/);
	assert.match(result.stdout, /tail/);
	assert.match(notices[0], /失败/);
});

test("process snapshot sorts numerically, filters before limiting, and handles no matches", async () => {
	const { processSnapshot, queryProcesses } = await import("../src/process-query.ts");
	const data = [
		"0 0 0.0 0.1 20 01-10:00:05 kernel_task",
		"  10  1 100.2 0.2 1000 12:40 /tmp/private/Pi Desktop ",
		"  11  10 9.0 1.2 12000 01:20 Pi Worker",
	].join("\n");
	assert.deepEqual(processSnapshot(data, { limit: 1 }).processes[0], {
		pid: 10, ppid: 1, name: "Pi Desktop", cpu_percent: 100.2, memory_percent: 0.2, rss_kib: 1000, elapsed: "12:40",
	});
	const filtered = processSnapshot(data, { sort: "memory", name: "PI ", limit: 1 });
	assert.equal(filtered.matched, 2);
	assert.equal(filtered.processes[0].pid, 11);
	assert.equal(processSnapshot(data, { pid: 0 }).processes[0].pid, 0);
	assert.deepEqual(processSnapshot(data, { pid: 11, name: "desktop" }), { matched: 0, processes: [] });
	assert.throws(() => processSnapshot("unrecognized", {}));
	if (process.platform === "darwin") {
		const current = await queryProcesses({ pid: process.pid }, new AbortController().signal);
		assert.equal(current.processes[0].ppid, process.ppid);
		assert.ok(current.processes[0].rss_kib > 0);
		assert.equal(current.matched, 1);
		await assert.rejects(queryProcesses({}, AbortSignal.abort()), { name: "AbortError" });
	}
});

test("only a specific shell diagnostic is retained across chunk boundaries", async () => {
	const { ExecutionObserver } = await import("../src/sandbox-diagnostic.ts");
	const line = "/bin/sh: line 2: /usr/bin/top: Operation not permitted\n";
	for (let index = 0; index <= line.length; index++) {
		const diagnostic = new ExecutionObserver();
		diagnostic.observe("stderr", Buffer.from("previous line\n" + line.slice(0, index)));
		diagnostic.observe("stderr", Buffer.from(line.slice(index)));
		const outcome = diagnostic.finish("top -l 1 | head -1", 0);
		assert.equal(outcome.exitCode, 0);
		assert.equal(outcome.status, "failed");
		assert.equal(diagnostic.finish("top -l 1", null).exitCode, null);
	}
	const other = new ExecutionObserver();
	other.observe("stderr", Buffer.from("log: " + line + "/bin/sh: /tmp/ps: Operation not permitted\n"));
	assert.equal(other.finish("top -l 1 | head -1", 0).status, "completed");
});

test("process inspection follows tool rules and uses its own transcript label", async () => {
	const { evaluatePermission } = await import("../src/permission-policy.ts");
	const { summarizeSteps } = await import("../src/renderer/transcript-presentation.ts");
	const policy = { version: 1, mode: "read", project: tmpdir(), rules: [], disabledTools: [], sandbox: true } as const;
	const call = { toolName: "ProcessQuery", input: {} };
	const base = { ...policy, rules: [], disabledTools: [] };
	assert.equal((await evaluatePermission(base, call)).action, "allow");
	assert.equal((await evaluatePermission({ ...base, disabledTools: ["ProcessQuery"] }, call)).action, "deny");
	assert.equal((await evaluatePermission({ ...base, rules: [{ scope: "global", id: "r", tool: "ProcessQuery", action: "deny" }] }, call)).action, "deny");
	const summary = summarizeSteps([{ name: "ProcessQuery", outcome: "done" }]);
	assert.equal(summary.summary, "查询本机进程 1 次");
	assert.equal("backgroundLabel" in summary, false);
});
