import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as diagnostics from "../src/sandbox-diagnostic.ts";
import { createGuardedBashOperations } from "../src/host-guard-bash.ts";
import { MonitorService } from "../src/monitor-service.ts";

const denied = "/bin/sh: /bin/ps: Operation not permitted\n";
const missing = "cat: absent: No such file or directory\n       0\n";

test("command assessment keeps the real exit and correlates command, control flow and evidence", () => {
	for (const [command, output] of [
		["/bin/ps -p 42 2>&1 | head -1", denied],
		["/bin/sh probe.sh", "probe.sh: line 2: /bin/ps: Operation not permitted\nCHECK_END"],
		["cat absent | wc -l", missing],
		["cat absent | wc -l; echo $(date)", missing],
		['/bin/sh -c "ps | head"', denied],
		["/bin/sh -c 'cat absent | wc -l'", missing],
		["/usr/bin/touch /some/target; echo CHECK_END", "touch: /some/target: Operation not permitted\nCHECK_END"],
		["git rev-parse --verify invalid-ref | head -1", "fatal: Needed a single revision"],
		["/usr/bin/curl -fsS http://localhost | wc -c", "curl: (7) Failed to connect to localhost\n0"],
		["/opt/homebrew/bin/node --test fail.cjs; echo TEST_END", "ℹ tests 1\nℹ pass 0\nℹ fail 1\nTEST_END"],
	]) {
		const result = diagnostics.assessExecution(command, output, 0);
		assert.equal(result.status, "failed", command);
		assert.equal(result.exitCode, 0, command);
		assert.ok(result.reason, command);
	}
	for (const command of ["ps -p 42 2>/dev/null | head -1", "cat absent 2>/dev/null | wc -l",
		"node --test fail.cjs | tail -10", "node --test fail.cjs > report.txt; echo END", "false | true"]) {
		const result = diagnostics.assessExecution(command, "0\n", 0);
		assert.equal(result.status, "uncertain", command);
		assert.equal(result.exitCode, 0);
	}
	for (const [command, output] of [
		["ps -p 42 || cat seed.txt", denied + "fallback"],
		["cat absent || echo FALLBACK_OK", missing + "FALLBACK_OK"],
		["cat absent || cat seed.txt; echo done", missing + "seed\ndone"],
		["cat log | head -1", missing],
		["/bin/sh -c 'echo /bin/sh: /bin/ps: Operation not permitted >&2'", denied],
		["printf 'probe.sh: line 2: /bin/ps: Operation not permitted' >&2", "probe.sh: line 2: /bin/ps: Operation not permitted"],
		["echo '/bin/sh: /bin/ps: Operation not permitted' >&2", denied],
		["printf 'ps | head; cat absent' >&2", denied],
		["cat logfile", denied],
		["echo '/bin/sh: /bin/ps: Operation not permitted' | cat", denied],
		["cat seed.txt | wc -l", "1\n"],
		["/bin/ps -p 42 | head -1", "42\n"],
		["/usr/bin/false || echo OK", "OK"],
	]) assert.equal(diagnostics.assessExecution(command, output, 0).status, "completed", command);
	assert.equal(diagnostics.assessExecution("ps -p 42; exit 7", denied, 7).exitCode, 7);
	assert.equal(diagnostics.assessExecution("ps -p 42", denied, null).exitCode, null);
});

test("foreground and background share assessments without rewriting commands or changing raw output", {skip: process.platform === "win32"}, async t => {
	const cwd = await mkdtemp(join(tmpdir(), "pi-execution-"));
	const notices: Record<string, unknown>[] = [];
	const monitors = new MonitorService({ deliver: async (_, params) => { notices.push(params.details); return "sent"; } });
	t.after(async () => { await monitors.close(); await rm(cwd, { recursive: true, force: true }); });
	await writeFile(join(cwd,"seed.txt"), "OK\n");
	const ops = createGuardedBashOperations();
	for (const [command, expected] of [
		["cat absent | wc -l; echo once >> count", "failed"],
		["cat absent 2>/dev/null | wc -l", "uncertain"],
		["cat absent || cat seed.txt", "completed"],
		["printf '/bin/sh: /bin/ps: Operation not permitted\\n' >&2", "completed"],
		["set -o pipefail; cat absent | wc -l", "failed"],
	]) {
		let output = "";
		const result = await ops.exec(command,cwd,{onData: c => {output+=c.toString();}});
		assert.equal(result.exitCode, command.startsWith("set ") ? 1 : 0);
		assert.equal(result.execution?.status,expected,command);
		assert.deepEqual(result.execution, diagnostics.assessExecution(command, output, result.exitCode));
		const {id} = monitors.startShell({ conversationId: "c", rootConversationId: "c", workingDirectory: cwd, command });
		for (let i = 0; i < 300 && !notices.some(d=>d.shell_id===id); i++) await delay(10);
		const status = monitors.shellOutputStatus(id);
		assert.deepEqual(status.execution, result.execution);
		assert.deepEqual(monitors.get(id)?.execution, result.execution);
		assert.deepEqual(notices.find(d=>d.shell_id===id)?.execution, result.execution);
		assert.deepEqual(monitors.readShell(id).execution, result.execution);
		assert.deepEqual(monitors.readShell(id).execution, result.execution);
		assert.equal(status.exit_code,result.exitCode);
	}
	assert.equal(await readFile(join(cwd, "count"),"utf8"),"once\nonce\n");
});

test("a successful targeted ps with hidden stderr stays complete only for the requested PID", () => {
	const command = "/bin/ps -p 4321 -o pid= 2>/dev/null | head -1";
	assert.equal(diagnostics.assessExecution(command, " 4321\n", 0).status, "completed");
	for (const output of ["", "0\n", "14321\n", "4321 failed\n"])
		assert.equal(diagnostics.assessExecution(command, output, 0).status, "uncertain");
	assert.equal(diagnostics.assessExecution(command + "; echo 4321", "4321\n", 0).status, "uncertain");
});
