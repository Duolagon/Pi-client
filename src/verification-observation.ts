import type { ExecutionAssessment } from "./sandbox-diagnostic.ts";
import { packageObservation } from "./verification-command.ts";

/** Pure checks shared by the host, Grail and the transcript. A shell exit code
 * describes the command itself. Its output can weaken a success claim, never
 * independently establish that the assistant made a false statement. */
const ansiColor = /\x1b\[[0-9;]*m/g;
const packageTask = /^(?:[a-z_][a-z_0-9]*=\S+\s+)*(?:npm|pnpm|yarn|bun|deno)\s+/i;
const maskedTail = /(?:\|\s*cat|\|\|\s*(?:true|:|exit\s+0))\s*$/;

/** Keep a receipt for a few common wrappers without ever classifying them as a
 * verification command for permission, routing or automatic execution. */
export function underlyingCheck(command: string): string {
	return command.replace(maskedTail, "");
}

/** Count recognizable TypeScript diagnostics. A later "Found 0 errors"
 * from a different process must not erase an earlier error. */
export function parseTscErrors(output: string): number {
	const text = output.replace(ansiColor, "");
	const reported = [...text.matchAll(/^[ \t]*Found (\d+) errors?\b/gm)]
		.reduce((max, match) => Math.max(max, Number(match[1])), 0);
	return Math.max(reported, (text.match(/(?:^|:\s*| - )error TS\d+:/gm) ?? []).length);
}

/** Evidence can also come from a reloaded session written by another build. */
export function validatedExecution(details: unknown, exitCode: number): ExecutionAssessment | undefined {
	if (!details || typeof details !== "object" || !("execution" in details)) return;
	const value = details.execution;
	if (!value || typeof value !== "object" || !Number.isInteger(exitCode) ||
		!("exitCode" in value) || value.exitCode !== exitCode || !("status" in value) ||
		(value.status !== "failed" && value.status !== "completed" && value.status !== "uncertain") ||
		(exitCode !== 0 && value.status !== "failed") ||
		("reason" in value && (typeof value.reason !== "string" || value.reason.length > 1024)) ||
		("processDenied" in value && (value.processDenied !== true || value.status !== "failed"))) return;
	return value as ExecutionAssessment;
}

/** Legacy receipts have only an exit code. Once an assessment is present,
 * do not promote conflicting or corrupt evidence to a verified success. */
export function executionConflict(details: unknown, exitCode: number): string | undefined {
	if (!details || typeof details !== "object" || !("execution" in details)) return;
	const execution = validatedExecution(details, exitCode);
	if (!execution) return "执行记录不一致，无法确认检查结果。";
	if (exitCode !== 0 && execution.status === "failed") return;
	if (exitCode === 0 && execution.status === "completed") return;
	return "退出码不能确认所有步骤已成功，请核对命令输出。";
}

export function shortenedOutput(details: unknown): boolean {
	const info = details as { truncation?: { truncated?: boolean }; fullOutputPath?: unknown; fullOutputError?: unknown; desktopToolOutput?: unknown } | undefined;
	return Boolean(info?.truncation?.truncated || info?.fullOutputPath || info?.fullOutputError || info?.desktopToolOutput);
}

function obscuresExit(script: string): boolean {
	// Ignore quoted data and common stderr redirection. && alone preserves failure.
	const literals = script.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
	const shell = literals.replace(/&&|[12]?>&[12]/g, "");
	return /[|;&\n\r]|\$\(|`/.test(shell) ||
		(!literals.includes("&&") && /^[ \t]*(?:echo|printf|true|:|exit)(?:\s|$)/i.test(shell)) ||
		/\s--(?:help|version|showconfig|listtests|collect-only)(?:\s|$)/i.test(shell);
}

interface Observation {
	command: string;
	output: string;
	exitCode: number;
	scriptBody?: string;
	truncated?: boolean;
	tests?: { total: number; passed?: number; failed?: number; skipped?: number; cancelled?: number; todo?: number };
}

export function checkUncertainty({ command, output, exitCode, scriptBody, truncated, tests }: Observation): string | undefined {
	const text = output.replace(ansiColor, "");
	if (tests) {
		const counts = [tests.passed, tests.failed, tests.skipped, tests.cancelled, tests.todo].map(n => n ?? 0);
		if (!Number.isSafeInteger(tests.total) || !counts.every(Number.isSafeInteger) ||
			counts.reduce((a, b) => a + b, 0) > tests.total)
			return "测试结果与总数不一致，无法核对用例范围。";
	}
	if (exitCode === 0) {
		if (parseTscErrors(text)) return "命令退出码为 0，但输出中存在 TypeScript 错误诊断。请直接运行类型检查。";
		if (/^[ \t]*(?:✖\s+\d+ problems?\s+\([1-9]\d* errors?\b|[1-9]\d* errors?, \d+ warnings?)|:\d+:\d+:[ \t]+error:/im.test(text))
			return "命令退出码为 0，但输出中存在静态检查错误。请直接运行检查工具。";
	}
	const task = packageTask.test(command.trim());
	// npm and pnpm print lifecycle commands on lines prefixed with "> ".
	// Only a negative signal is taken from these lines, never an instruction to run.
	if (underlyingCheck(command) !== command || (scriptBody && obscuresExit(scriptBody)) ||
		(task && [...text.matchAll(/^>[ \t]+([^\r\n]+)/gm)].some(match => obscuresExit(match[1]))))
		return "脚本或管道可能掩盖实际检查结果，只能确认外层命令的退出码。";
	if (truncated || text.includes("[Tool output was shortened to fit the round budget."))
		return "检查输出已截断，无法核对完整结果。";
	return packageObservation(command, text, { frozenBody: scriptBody })?.uncertainty;
}

/** Runner totals include skipped tests. Only a passing test proves that a check actually ran. */
export function parseTestSummary(output: string): { total: number; passed?: number; failed?: number; skipped?: number } | undefined {
	const text = output.replace(ansiColor, "");
	const node = [...text.matchAll(/^[ \t]*(?:#|ℹ)\s*tests\s+(\d+)\s*$/gm)];
	if (node.length) {
		const pass = [...text.matchAll(/^[ \t]*(?:#|ℹ)\s*pass\s+(\d+)\s*$/gm)];
		const fail = [...text.matchAll(/^[ \t]*(?:#|ℹ)\s*fail\s+(\d+)\s*$/gm)];
		const skip = [...text.matchAll(/^[ \t]*(?:#|ℹ)\s*skipped\s+(\d+)\s*$/gm)];
		const total = node.reduce((sum, match) => sum + Number(match[1]), 0);
		const passed = pass.length === node.length ? pass.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		const failed = fail.length ? fail.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		const skipped = skip.length === node.length ? skip.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		return { total, passed, failed, skipped };
	}
	const jest = /^[ \t]*Tests:\s+([^\r\n]*?)(\d+)\s+total/m.exec(text);
	const vitest = /^[ \t]*Tests\s+([^\r\n]*?)\((\d+)\)\s*$/m.exec(text);
	const summary = jest ?? vitest;
	if (summary) return {
		total: Number(summary[2]),
		passed: Number(/\b(\d+)\s+passed\b/.exec(summary[1])?.[1] ?? 0),
		failed: Number(/\b(\d+)\s+failed\b/.exec(summary[1])?.[1] ?? 0),
		skipped: Number(/\b(\d+)\s+skipped\b/.exec(summary[1])?.[1] ?? 0),
	};
	// pytest closes with a banner such as "===== 3 passed, 1 failed, 2 skipped in 0.12s =====".
	const pytest = /^=+ (.*\b(?:passed|failed|error|errors|skipped|no tests ran)\b.* in [\d.]+s(?:\s*\([^)]*\))?) =+\s*$/m.exec(text)?.[1];
	if (pytest) {
		const count = (word: string) => Number(new RegExp(`\\b(\\d+) ${word}\\b`).exec(pytest)?.[1] ?? 0);
		const passed = count("passed");
		const failed = count("failed") + count("errors?");
		const skipped = count("skipped");
		return { total: passed + failed + skipped, passed, failed, skipped };
	}
	const passing = /^[ \t]*(\d+)\s+passing\b/m.exec(text);
	if (passing) {
		const failing = /^[ \t]*(\d+)\s+failing\b/m.exec(text);
		const pending = /^[ \t]*(\d+)\s+pending\b/m.exec(text);
		const passed = Number(passing[1]);
		const failed = Number(failing?.[1] ?? 0);
		const skipped = Number(pending?.[1] ?? 0);
		return { total: passed + failed + skipped, passed, failed, skipped };
	}
	return undefined;
}
