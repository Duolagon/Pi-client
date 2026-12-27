import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message, MonitorRecord } from "../src/shared.ts";
import { collectVerificationEvidence, scoreTurn } from "../src/renderer/quality-verdict.ts";
import { executionNotice } from "../src/renderer/execution-notice.ts";
import { backgroundRead } from "../src/renderer/transcript-presentation.ts";

const execution = (status: string) => ({ status, exitCode: 0, reason: "请检查前置步骤" });
function turn(command: string, details: unknown, output = "ok", commandId = "cmd"): Message[] {
	return [
		{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "edit", name: "write", arguments: { path: "a" } }] },
		{ role: "toolResult", timestamp: 2, toolCallId: "edit", toolName: "write", content: [], isError: false },
		{ role: "assistant", timestamp: 3, content: [{ type: "toolCall", id: commandId, name: "bash", arguments: { command } }] },
		{ role: "toolResult", timestamp: 4, toolCallId: commandId, toolName: "bash", content: [{ type: "text", text: output }], isError: false, details },
	] as Message[];
}

test("the renderer never certifies a masked or uncertain zero exit as verified", () => {
	for (const status of ["failed", "uncertain"]) {
		const check = scoreTurn(turn("npm test", { exitCode: 0, execution: execution(status) }));
		assert.equal(check.checks[0].status, status);
		assert.equal(check.checks[0].exitCode, 0);
		assert.equal(check.signals.verifyPassed, false);
		assert.equal(check.omen, status === "failed" ? "problem" : "unverified");
	}
});

test("failed or uncertain background events survive replay and live monitor refresh", () => {
	for (const status of ["failed", "uncertain"]) {
		const launch = turn("npm test", { background: true, shell_id: "shell" });
		const event = { role: "custom", customType: "desktop_shell_event", timestamp: 8,
			details: { terminal: true, shell_id: "shell", status, exit_code: 0, execution: execution(status) } } as Message;
		const monitor = { id: "shell", kind: "shell", status: "exited", exitCode: 0, createdAt: 5, updatedAt: 8 } as MonitorRecord;
		for (const monitors of [[], [monitor], [{ ...monitor, execution: execution(status) } as MonitorRecord]]) {
			const evidence = collectVerificationEvidence([...launch, event], monitors);
			assert.equal(scoreTurn(launch, evidence).checks[0].status, status);
		}
		const read = backgroundRead({ content: [], isError: false, details: {
			status: "completed", shell_id: "shell", exit_code: 0, execution: execution(status),
		} }, "shell");
		assert.equal(read.outcome, status === "failed" ? "error" : "unknown");
		assert.match(read.label, /退出码 0/);
	}
});

test("legacy foreground and manual messages explain a missing input without rejecting a good fallback", () => {
	const output = "cat: missing: No such file or directory\n0";
	const command = "cat missing | wc -l";
	const turnMessages = turn(command, { exitCode: 0 }, output);
	assert.equal(scoreTurn(turnMessages).omen, "problem");
	const manual = { role: "bashExecution", command, output, exitCode: 0, timestamp: 8 } as Message;
	assert.equal(scoreTurn([manual]).omen, "problem");
	assert.equal(scoreTurn(turn("cat missing || cat existing", { exitCode: 0 }, output)).signals.toolErrors, 0);
	assert.equal(scoreTurn(turn('echo "/bin/sh: /bin/ps: Operation not permitted" >&2', { exitCode: 0 },
		"/bin/sh: /bin/ps: Operation not permitted")).signals.toolErrors, 0);
});

test("an uncertain compound shell prevents an unrelated success from certifying all work", () => {
	const prior = turn("npm test", { exitCode: 0 });
	const messages = turn("node --test | tail -10", { exitCode: 0, execution: execution("uncertain") }, "", "second").slice(2);
	assert.equal(scoreTurn([...prior, ...messages]).omen, "unverified");
});

test("the precise reason is preserved and corrupt evidence cannot manufacture a pass", () => {
	for (const status of ["uncertain", "failed"]) {
		const notice = executionNotice({ execution: execution(status) }, 0);
		assert.equal(notice?.reason, "请检查前置步骤");
		assert.equal(notice?.label, status === "failed" ? "步骤失败 · 退出码 0" : "待核实 · 退出码 0");
	}
	for (const execution of [null, { status: "completed", exitCode: 126 }, { status: "invalid", exitCode: 0 }]) {
		const details = { execution, exitCode: 0 };
		assert.equal(executionNotice(details, 0)?.outcome, "unknown");
		assert.equal(scoreTurn(turn("npm test", details)).checks[0].status, "uncertain");
	}
});

test("terminal notices and a filtered shell lookup cannot change a stopped or uncertain outcome", () => {
	for (const [status, label] of [["killed", "已停止"], ["uncertain", "结果待核实"]]) {
		const receipt = { shell_id: "fixture", status, exit_code: 0 };
		const result = backgroundRead({ content: [], isError: false, details: receipt }, undefined);
		assert.equal(result.outcome, "unknown");
		assert.equal(result.label, label);
	}
});
