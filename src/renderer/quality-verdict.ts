import { executionNotice, foregroundNotice, type ExecutionNotice } from "./execution-notice.ts";
import type { Message, MonitorRecord } from "../shared.ts";
import { isReadOnlyProbe, isVerifyCommand, shellMayWrite } from "../verification-command.ts";
import { checkUncertainty, parseTestSummary, shortenedOutput } from "../verification-observation.ts";
export { isVerifyCommand } from "../verification-command.ts";

/** Summarize recorded checks without promoting older results to the current code state. */
export type QualityOmen =
	/** Code changed, a recognized verify command exited 0, and nothing errored. */
	| "verified"
	/** A tool/model error, a nonzero verify exit, or an aborted turn. */
	| "problem"
	/** Code changed but no verification ran — honest "unproven", never a pass. */
	| "unverified"
	/** No code was produced (conversation-only turn): no omen is shown. */
	| "none";

export interface VerificationCheck {
	id: string;
	command: string;
	exitCode?: number;
	shellId?: string;
	status: "passed" | "failed" | "pending" | "stale" | "stopped" | "timed_out" | "uncertain";
	uncertainty?: string;
}

export interface QualityVerdict {
	checks: VerificationCheck[];
	omen: QualityOmen;
	/** Short Chinese label for the badge/reveal. */
	label: string;
	/** One-line reason, surfaced on hover. */
	reason: string;
	/** Signals that fed the verdict, for the detail tooltip. */
	signals: {
		edited: boolean;
		verifyRan: boolean;
		verifyPassed: boolean;
		toolErrors: number;
		modelError: boolean;
		aborted: boolean;
	};
}

type Assistant = Extract<Message, { role: "assistant" }>;
type ToolResult = Extract<Message, { role: "toolResult" }>;
type BashExecution = Extract<Message, { role: "bashExecution" }>;

/**
 * Tools that write code to disk. Pi registers its built-in tools in lower case
 * (`edit`, `write`, `bash`), so names are compared case-insensitively.
 */
const EDIT_TOOLS = new Set(["edit", "write", "notebookedit", "multiedit"]);

function toolName(call: { name: string }): string {
	return call.name.toLowerCase();
}

const USER_DENIAL_TEXT = "用户未批准此操作。";

function isUserDenial(result: ToolResult): boolean {
	const content = (result as { content?: unknown }).content;
	if (typeof content === "string") return content.trim() === USER_DENIAL_TEXT;
	if (!Array.isArray(content)) return false;
	return content.some(
		(part) => part && typeof part === "object" && (part as { type?: unknown }).type === "text" && String((part as { text?: unknown }).text ?? "").trim() === USER_DENIAL_TEXT,
	);
}

/** A Bash tool call's command string, from its finalized arguments. */
function bashCommandOf(call: Extract<Assistant["content"][number], { type: "toolCall" }>): string | null {
	if (toolName(call) !== "bash") return null;
	const args = call.arguments as { command?: unknown };
	return typeof args.command === "string" ? args.command : null;
}

type ToolCall = Extract<Assistant["content"][number], { type: "toolCall" }>;

function resultText(result: ToolResult): string {
	return Array.isArray(result.content)
		? result.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n")
		: String(result.content ?? "");
}

function possibleWrite(call: ToolCall, result: ToolResult | undefined): boolean {
	if (!result || isUserDenial(result)) return false;
	if (EDIT_TOOLS.has(toolName(call))) return !result.isError;
	const command = bashCommandOf(call);
	if (command === null) return false;
	// A launch acknowledgement is not the background process's output.
	const background = (call.arguments as { run_in_background?: boolean }).run_in_background === true ||
		(result.details as { background?: boolean } | undefined)?.background === true;
	return shellMayWrite(command, background ? "" : resultText(result), shortenedOutput(result.details));
}

function resultIndex(messages: readonly Message[]): Map<string, ToolResult> {
	return new Map(messages.flatMap((message) => message.role === "toolResult" ? [[message.toolCallId, message]] : []));
}

const PROBE_TOOLS = new Set(["read", "grep", "find", "ls"]);

function probeKey(key: string): boolean {
	const split = key.indexOf(":");
	if (split < 0) return false;
	const name = key.slice(0, split);
	return PROBE_TOOLS.has(name) || (name === "bash" && isReadOnlyProbe(key.slice(split + 1)));
}

function toolAttemptKey(call: ToolCall): string {
	const { path, file_path, notebook_path } = (call.arguments ?? {}) as Record<string, unknown>;
	const target = path ?? file_path ?? notebook_path ?? bashCommandOf(call);
	return typeof target === "string" ? `${toolName(call)}:${target.trim()}` : call.id;
}

interface BackgroundCheckExit {
	issue?: ExecutionNotice;
	status: "exited" | "error" | "stopped" | "timed_out";
	exitCode?: number;
	startedAt?: number;
	finishedAt: number;
}

interface VerificationEvidence {
	shellExits: ReadonlyMap<string, BackgroundCheckExit>;
	writeTimes: readonly number[];
}

/** Background checks may finish in a later turn, so index terminal events across the conversation. */
export function collectVerificationEvidence(messages: readonly Message[], monitors: readonly MonitorRecord[] = []): VerificationEvidence {
	const shellExits = new Map<string, BackgroundCheckExit>();
	const writeTimes: number[] = [];
	const results = resultIndex(messages);
	for (const message of messages) {
		if (message.role === "custom" && message.customType === "desktop_shell_event") {
			const details = message.details as {
				terminal?: unknown; shell_id?: unknown; status?: unknown; exit_code?: unknown; reason?: unknown;
				started_at?: unknown; finished_at?: unknown;
			} | undefined;
			if (details?.terminal !== true || typeof details.shell_id !== "string") continue;
			const status = details.reason === "timed_out" ? "timed_out"
				: details.status === "killed" ? "stopped"
				: details.status === "failed" ? "error"
				: details.status === "completed" || details.status === "uncertain" ? "exited" : undefined;
			if (status) shellExits.set(details.shell_id, {
				status,
				issue: executionNotice(details, details.exit_code) ?? (details.status === "uncertain" ?
					{ outcome: "unknown", label: "结果待核实", reason: "后台命令未能确认所有步骤的结果。" } : undefined),
				exitCode: exitCodeOf(details.exit_code),
				startedAt: typeof details.started_at === "number" ? details.started_at : undefined,
				finishedAt: typeof details.finished_at === "number" ? details.finished_at : message.timestamp,
			});
		} else if (message.role === "assistant") {
			for (const call of message.content) {
				if (call.type !== "toolCall") continue;
				const result = results.get(call.id);
				if (result && possibleWrite(call, result)) writeTimes.push(result.timestamp);
			}
		} else if (message.role === "bashExecution" && shellMayWrite(message.command, message.output, message.truncated)) {
			writeTimes.push(message.timestamp);
		}
	}
	for (const monitor of monitors) {
		if (monitor.kind !== "shell" || monitor.status === "running") continue;
		shellExits.set(monitor.id, {
			status: monitor.status,
			issue: executionNotice(monitor, monitor.exitCode) ?? shellExits.get(monitor.id)?.issue,
			exitCode: exitCodeOf(monitor.exitCode),
			startedAt: monitor.createdAt,
			finishedAt: monitor.updatedAt,
		});
	}
	return { shellExits, writeTimes };
}

function exitCodeOf(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function exitStatus(exitCode: number | undefined, failed: boolean): VerificationCheck["status"] {
	if (failed) return "failed";
	return exitCode === undefined ? "pending" : exitCode === 0 ? "passed" : "failed";
}

function applyNotice(check: VerificationCheck, notice?: ExecutionNotice) {
	if (notice && check.status === "passed") {
		check.status = notice.outcome === "error" ? "failed" : "uncertain";
		check.uncertainty = notice.reason;
	}
}

function inspectSuccess(check: VerificationCheck, output: string, truncated: boolean): void {
	if (check.status !== "passed" || check.exitCode !== 0) return;
	const tests = parseTestSummary(output);
	const reason = checkUncertainty({ command: check.command, output, exitCode: 0, truncated, tests })
		?? (tests?.failed ? "命令退出码为 0，但测试报告中有失败项。" :
			tests && !tests.passed ? "未能确认有实际通过的测试。" : undefined);
	if (reason) {
		check.status = "uncertain";
		check.uncertainty = reason;
	}
}

export function scoreTurn(
	turnMessages: readonly Message[],
	evidence: VerificationEvidence = collectVerificationEvidence(turnMessages),
): QualityVerdict {
	let editVersion = 0;
	const toolErrors = new Set<string>();
	const attempts = new Map<string, string>();
	const commands = new Map<string, string>();
	const uncertainSteps = new Map<string, string>();
	// A failed lookup changed nothing. Any later successful step shows the agent moved on.
	const probeFailures = new Map<string, number>();
	let resultSeq = 0;
	let lastSuccess = -1;
	function recordStep(key: string, failed: boolean, notice?: ExecutionNotice, probe = false) {
		if (failed || notice?.outcome === "error") {
			toolErrors.add(key);
			if (probe) probeFailures.set(key, resultSeq);
			else probeFailures.delete(key);
		} else if (!notice) {
			toolErrors.delete(key);
			probeFailures.delete(key);
		}
		if (notice?.outcome === "unknown") uncertainSteps.set(key, notice.reason);
		else uncertainSteps.delete(key);
	}
	const pipelines = new Set<string>();
	const outcomes = resultIndex(turnMessages);
	let modelError = false;
	let aborted = false;
	let truncated = false;
	let edited = false;
	let latestWriteEnd = -Infinity;
	const writes = new Set<string>();
	const runningChecks = new Map<string, { check: VerificationCheck; version: number; background?: boolean; startedAt?: number }>();
	for (const message of turnMessages) {
		switch (message.role) {
			case "assistant": {
				// Retries share the same turn. A later response supersedes the attempt's terminal state.
				modelError = message.stopReason === "error";
				aborted = message.stopReason === "aborted";
				truncated = message.stopReason === "length";
				const writingChecks: string[] = [];
				for (const call of message.content) {
					if (call.type !== "toolCall") continue;
					attempts.set(call.id, toolAttemptKey(call));
					const command = bashCommandOf(call);
					if (command) commands.set(call.id, command);
					if (command && /\|(?!\|)/.test(command) && command.split(/&&|\|/).some(segment =>
						isVerifyCommand(segment.replace(/\s+2>&1\s*$/, "").trim()))) pipelines.add(toolAttemptKey(call));
					if (command && isVerifyCommand(command)) {
						if (possibleWrite(call, outcomes.get(call.id))) writingChecks.push(call.id);
						runningChecks.set(call.id, {
							check: { id: call.id, command, status: "pending" },
							version: editVersion,
							background: (call.arguments as { run_in_background?: unknown }).run_in_background === true,
						});
					} else if (possibleWrite(call, outcomes.get(call.id))) {
						editVersion++;
						writes.add(call.id);
						edited ||= EDIT_TOOLS.has(toolName(call));
					}
				}
				// A package task can be both a check and a writer. Calls in
				// one batch can race in either order. Exclude only its own write.
				if (writingChecks.length) {
					editVersion++;
					if (writingChecks.length === 1) runningChecks.get(writingChecks[0])!.version++;
				}
				break;
			}
			case "toolResult": {
				resultSeq++;
				if (!message.isError && !isUserDenial(message)) lastSuccess = resultSeq;
				const entry = runningChecks.get(message.toolCallId);
				const issue = foregroundNotice(commands.get(message.toolCallId), message);
				if (!entry) {
					const key = attempts.get(message.toolCallId) ?? message.toolCallId;
					if (!isUserDenial(message)) recordStep(key, message.isError, issue, probeKey(key));
				}
				if (writes.has(message.toolCallId)) latestWriteEnd = Math.max(latestWriteEnd, message.timestamp);
				if (entry) {
					entry.startedAt = message.timestamp - (message.durationMs ?? 0);
					const details = message.details as { exitCode?: unknown; background?: unknown; shell_id?: unknown } | undefined;
					if (entry.background || details?.background === true) {
						if (message.isError) entry.check.status = "failed";
						else if (typeof details?.shell_id === "string") entry.check.shellId = details.shell_id;
					} else {
						entry.check.exitCode = exitCodeOf(details?.exitCode);
						entry.check.status = exitStatus(entry.check.exitCode, message.isError);
						applyNotice(entry.check, issue);
						inspectSuccess(entry.check, resultText(message), shortenedOutput(details));
					}
				}
				break;
			}
			case "bashExecution": {
				resultSeq++;
				if (!message.cancelled && message.exitCode === 0) lastSuccess = resultSeq;
				if (shellMayWrite(message.command, message.output, message.truncated)) {
					editVersion++;
					latestWriteEnd = Math.max(latestWriteEnd, message.timestamp);
				}
				const issue = message.cancelled ? undefined : executionNotice(message, message.exitCode, message.command, message.output);
				if (!isVerifyCommand(message.command)) {
					if (!message.cancelled && message.exitCode != null)
						recordStep("bash:" + message.command.trim(), message.exitCode !== 0, issue, isReadOnlyProbe(message.command));
					break;
				}
				const id = `shell-${message.timestamp}-${runningChecks.size}`;
				const exitCode = exitCodeOf(message.exitCode);
				const status = message.cancelled ? "stopped" : exitStatus(exitCode, false);
				const check = { id, command: message.command, exitCode, status };
				applyNotice(check, issue);
				inspectSuccess(check, message.output ?? "", message.truncated);
				runningChecks.set(id, { check, version: editVersion, startedAt: message.timestamp });
				break;
			}
		}
	}
	const assessed = [...runningChecks.values()].map(({ check, version, startedAt }) => {
		const shell = check.shellId ? evidence.shellExits.get(check.shellId) : undefined;
		const started = shell?.startedAt ?? startedAt;
		if (shell) {
			check.exitCode = shell.exitCode;
			check.status = shell.status === "timed_out" || shell.status === "stopped" ? shell.status
				: exitStatus(shell.exitCode, shell.status === "error");
			applyNotice(check, shell.issue);
		}
		const wroteDuringShell = shell && started !== undefined && evidence.writeTimes.some((time) => time > started && time <= shell.finishedAt);
		if (check.status !== "pending" && (version !== editVersion || (started !== undefined && latestWriteEnd > started) || wroteDuringShell)) {
			check.status = "stale";
		}
		return { check, started: started ?? -Infinity };
	});
	const latestPass = new Map<string, number>();
	for (const { check, started } of assessed)
		if (check.status === "passed") latestPass.set(check.command, Math.max(latestPass.get(check.command) ?? -Infinity, started));
	const checks = assessed.map(({ check, started }) => {
		if (["failed", "stopped", "timed_out", "uncertain"].includes(check.status) && (latestPass.get(check.command) ?? -Infinity) > started)
			check.status = "stale";
		return check;
	});
	const verifyPassed = checks.some((check) => check.status === "passed");
	for (const [key, seq] of probeFailures) if (lastSuccess > seq) toolErrors.delete(key);
	const unresolvedErrors = toolErrors.size;
	const signals = { edited, verifyRan: checks.length > 0, verifyPassed, toolErrors: unresolvedErrors, modelError, aborted };
	const result = (omen: QualityOmen, label: string, reason: string): QualityVerdict => ({ omen, label, reason, signals, checks });
	if (aborted) return result("none", "", "本次回复已停止");
	if (modelError) return result("problem", "有报错", "模型返回错误");
	if (checks.some((check) => ["failed", "stopped", "timed_out"].includes(check.status)))
		return result("problem", "有检查未通过", "展开查看失败命令和工具记录");
	if (unresolvedErrors) {
		if (edited && [...toolErrors].every(key => pipelines.has(key)))
			return verifyPassed
				? result("unverified", "检查通过，另有管道报错", "历史管道命令曾失败，请展开查看记录")
				: result("unverified", "有步骤报错，测试待核实", "管道退出码不能证明测试结果，请单独运行测试命令");
		return result("problem", "有工具执行失败", "展开查看未解决的工具错误");
	}
	// A dedicated notice offers continuation. Keep the check list, but do not badge an incomplete reply as verified.
	if (truncated) return result("none", "", "回复已达到输出上限");
	if (!signals.edited) return result("none", "", "本轮无代码改动");
	const uncertain = checks.find(check => check.status === "uncertain");
	if (uncertain) return result("unverified", "检查结果待核验", uncertain.uncertainty!);
	const step = uncertainSteps.values().next().value;
	if (step) return result("unverified", "有步骤待核实", step);
	if (verifyPassed && !checks.some((check) => check.status === "pending"))
		return result("verified", `${checks.filter((check) => check.status === "passed").length} 项命令检查通过`, "这些检查在本轮最后一次编辑后完成");
	if (checks.some((check) => check.status === "stale"))
		return result("unverified", "改动后待验证", "最近的成功检查早于本轮最后一次编辑");
	if (checks.some((check) => check.shellId && check.status === "pending"))
		return result("unverified", "等待检查结果", "后台检查尚无最终退出记录");
	return result("unverified", "未验证", "本轮改动尚无完成的检查");
}
