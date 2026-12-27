import { isVerifyCommand } from "./verification-command.ts";
import { parseTestSummary } from "./verification-observation.ts";

export const PROCESS_DENIAL_HINT = "进程查询未完成。若主会话已启用 ProcessQuery，请改用该只读工具。";

export interface ExecutionAssessment {
	/** Shell exit and outcome of the requested work are distinct facts. */
	exitCode: number | null;
	status: "completed" | "failed" | "uncertain";
	reason?: string;
	processDenied?: true;
}

/** For display/diagnostics only. Never use this unwrapping to authorize or launch a command. */
function diagnosticCommand(command: string): string {
	const prefix = "/usr/bin/sandbox-exec -f '";
	const separator = "' /bin/sh -c '";
	const index = command.indexOf(separator, prefix.length);
	return command.startsWith(prefix) && index !== -1 && command.endsWith("'")
		? command.slice(index + separator.length, -1).replaceAll("'\\''", "'")
		: command;
}

/**
 * A small recognizer for simple lists. Never evaluate, modify, or replay input.
 * Quoted log lines and arguments must not create phantom commands. Deliberately
 * avoid attributing evidence to commands inside substitutions or here-docs.
 */
function commandSteps(command: string) {
	const steps: { text: string; name: string; next: string }[] = [];
	let quote = "";
	let text = "";
	const add = (next: string) => {
		const value = text.trim().replace(/^(?:\w+=\S+\s+)+/, "");
		const name = value.split(/\s/, 1)[0].split("/").at(-1) ?? "";
		if (value) steps.push({ text: value, name, next });
		text = "";
	};
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === "\\" && quote !== "'") {
			text += command[++i] ?? "";
		} else if (quote) {
			if (quote === c) quote = "";
			else text += c;
		} else if (c === "'" || c === '"') quote = c;
		else if (c === "#" && (!text || /\s$/.test(text))) {
			const end = command.indexOf("\n", i);
			i = end === -1 ? command.length : end - 1;
		} else if (c === "\x60" || (c === "$" && command[i + 1] === "(") || (c === "<" && command[i + 1] === "<")) {
			// Preserve already recognized steps before an opaque expression.
			steps.push({ text: "", name: "", next: "" });
			return steps;
		} else if ((c === "&" || c === "|") && command[i + 1] === c) {
			add(c + command[++i]);
		} else if (c === ";" || c === "\n" || c === "|") add(c);
		else text += c;
	}
	add("");
	return steps;
}

const denial = /^([^\r\n:]{1,256}): (?:line \d+: )?(\/bin\/ps|\/usr\/bin\/top): Operation not permitted\r?$/m;
const fileFailure = /^(?:\/[^\r\n: ]+\/)?([\w.-]+): ([^\r\n]{1,1024}): (?:Operation not permitted|Permission denied|No such file or directory)\r?$/gm;
const scriptTools = new Set(["sh", "bash", "zsh"]);

/** Correlate the operation and its operand, not just the executable name.
 * A successful fallback can use the same executable on a different file. */
function failedFiles(message: string) {
	const errors = new Map<string, Set<string>>();
	for (const [, name, target] of message.matchAll(fileFailure)) {
		const files = errors.get(name) ?? new Set<string>();
		files.add(target);
		errors.set(name, files);
	}
	return errors;
}

/**
 * Shell success refers only to the status returned by the interpreter. Require
 * both an operation and matching evidence before surfacing a masked failure.
 * Unknown upstream statuses are not zero, and a successful || branch is allowed.
 */
export function assessExecution(command: string, output: string, exitCode: number | null): ExecutionAssessment {
	const message = output.replace(/\x1b\[[0-9;]*m/g, "");
	const processFailure = denial.exec(message);
	const errors = failedFiles(message);
	const gitFailed = /^fatal: .+/m.test(message);
	const curlFailed = /^curl: \(\d+\) .+/m.test(message);
	const hasNumbers = /\d/.test(message);
	const empty = !message.trim();
	let testsFailed: boolean | undefined;
	const outcome: ExecutionAssessment = { exitCode, status: exitCode === 0 ? "completed" : "failed" };

	function analyze(source: string, depth: number): ExecutionAssessment {
		const steps = commandSteps(source);
		let uncertain = false;
		for (const [index, step] of steps.entries()) {
			const next = steps[index + 1];
			if (step.next === "||" && next) {
				if (/^(?:true|:|exit\s+0)$/.test(next.text)) uncertain = true;
				continue;
			}
			const script = scriptTools.has(step.name);
			const inner = script && /^\S+\s+-[a-z]*c\s+(.+)$/s.exec(step.text);
			if (inner && depth < 3) {
				const nested = analyze(inner[1], depth + 1);
				if (nested.status !== "completed") return nested;
			}
			const obscured = next && step.next !== "&&";
			const process = step.name === "ps" || step.name === "top";
			if (processFailure) {
				const [, file, tool] = processFailure;
				const shell = scriptTools.has(file.split("/").at(-1)!);
				const direct = shell && process && tool.endsWith("/" + step.name) && (obscured || exitCode !== 0);
				const fromScript = !shell && !inner && (script || step.name.endsWith(".sh")) &&
					step.text.split(/\s+/).includes(file) && processFailure[0].includes(": line ");
				if (direct || fromScript) {
					return { exitCode, status: "failed", processDenied: true, reason: PROCESS_DENIAL_HINT + "其他命令可能已执行，勿重复运行整条命令。" };
				}
			}
			if (exitCode !== 0 || !obscured) continue;
			const operands = errors.get(step.name);
			if ((operands && !["echo", "printf"].includes(step.name) &&
				(step.text.split(/\s+/).slice(1).some(arg => operands.has(arg)) || operands.has(step.text.slice(step.text.indexOf(" ") + 1)))) ||
				(step.name === "git" && gitFailed) || (step.name === "curl" && curlFailed)) {
				return { exitCode, status: "failed", reason: "前置命令报告了错误，退出码 0 仅代表最后一步。请核对输出，勿重复执行整条命令。" };
			}
			const runner = step.text.replace(/^\S*\//, "").replace(/[12]?>&[12]|[12]?>>?\s*\S+/g, "").trim();
			if (isVerifyCommand(runner)) {
				testsFailed ??= Boolean(parseTestSummary(message)?.failed);
				if (testsFailed) return { exitCode, status: "failed", reason: "测试报告中有失败项，后续命令掩盖了测试退出码。" };
				uncertain = true;
			}
			// A PID-only query can prove its own postcondition, even with stderr
			// redirected. Do not credit numbers from another step, file or PID.
			if (step.name === "ps" && index === 0 && steps.length === 2 && step.next === "|" &&
				/^(?:\/usr\/bin\/)?head(?:\s+-(?:n\s*)?[1-9]\d*)?$/.test(next.text)) {
				const pid = /^ps\s+-p\s+(\d+)\s+-o\s+pid=$/.exec(runner)?.[1];
				if (pid && message.trim() === pid) continue;
			}
			if (step.name === "false" || /\b2\s*>\s*\/dev\/null\b/.test(step.text) ||
				(process && !hasNumbers) || (step.next === "|" && empty)) uncertain = true;
		}
		if (uncertain && exitCode === 0) return {
			exitCode, status: "uncertain", reason: "只取得了末尾命令的退出码，无法确认前置步骤是否成功。请核对原始结果。",
		};
		return outcome;
	}
	return analyze(diagnosticCommand(command), 0);
}

/** Bound diagnostics separately from the UI buffer. Taking a read cursor,
 * filtering or truncating a BashOutput response cannot erase the assessment. */
export class ExecutionObserver {
	private readonly buffers = { stdout: "", stderr: "" };

	observe(source: "stdout" | "stderr", chunk: Buffer) {
		const previous = this.buffers[source];
		const limit = 32768;
		const next = previous + chunk.toString("utf8");
		this.buffers[source] = next.length > 2 * limit ? next.slice(0, limit) + "\n…\n" + next.slice(-limit) : next;
	}

	finish(command: string, exitCode: number | null): ExecutionAssessment {
		return assessExecution(command, this.buffers.stderr + "\n" + this.buffers.stdout, exitCode);
	}
}
