/**
 * Host evidence: facts the desktop host recorded itself, never the agent's own account.
 * Shared by Werewolf (claim checks after a turn) and Grail (test integrity of a wish).
 */
import { isTestFile, type DiffLine } from "./grail-judge.ts";
import type { GrailDistortionHit } from "./shared.ts";
import { passClaimSentences, nonAssertiveCheck, reportSentences, type PassAssertion } from "./check-assertions.ts";
export { passClaimKind, passClaimSentences, nonAssertiveCheck } from "./check-assertions.ts";
import { isVerifyCommand, packageObservation, shellMayWrite } from "./verification-command.ts";
export { shellMayWrite };
import { checkUncertainty, executionConflict, parseTestSummary, shortenedOutput, underlyingCheck } from "./verification-observation.ts";

export type CheckKind = "test" | "check" | "lint";
type Outcome = "passed" | "failed" | "skipped" | "todo" | "cancelled";
type TestSummary = { total: number } & Partial<Record<Outcome, number>>;

export interface HostRun {
	id: string;
	command: string;
	kind: CheckKind;
	exitCode: number;
	/** When present the command exit is known, but its logical check result is not. */
	uncertainty?: string;
	/** "subset" when the command names test files or a name filter, so it cannot speak for the whole suite. */
	scope: "full" | "subset";
	/** When the host recorded the result, in milliseconds. */
	finishedAt: number;
	/** Assistant message that issued the call. Calls of one message run concurrently, so only batches order them. */
	batch: number;
	/** Counts the runner reported; absent when its output has no recognizable summary. */
	tests?: TestSummary;
}

export interface HostWrite {
	id: string;
	/** Project path the tool wrote, or a label such as "(shell)" for work that may write files. */
	path: string;
	finishedAt: number;
	/** Batch of the call; Infinity for background work that can write at any later time. */
	batch: number;
	test: boolean;
}

export interface HostEvidence {
	runs: HostRun[];
	writes: HostWrite[];
}

type Block = { type: string; id?: string; name?: string; arguments?: Record<string, unknown> };
export type EvidenceMessage =
	| { role: "assistant"; content: Block[] }
	| { role: "bashExecution"; command: string; timestamp: number; output?: string; truncated?: boolean }
	| { role: "toolResult"; toolCallId: string; timestamp: number; isError?: boolean; details?: unknown; content?: { type: string; text?: string }[] }
	| { role: string };

const writeTools = new Map([["edit", "path"], ["write", "path"], ["NotebookEdit", "notebook_path"]]);
// Tools that can change project files without an edit or write call in this conversation.
const indirectWriters = new Set(["WorktreeMerge", "Monitor"]);
const readOnlyAgents = new Set(["Explore", "Plan", "Review"]);

const assignments = /^(?:[a-z_][a-z_0-9]*=\S+\s+)+/i;
const wrapper = /^(?:(?:npx(?:\s+--(?:yes|no-install))?|npm\s+exec(?:\s+--)?|uv\s+run|bundle\s+exec|pnpm\s+exec|bunx)\s+|\.\/node_modules\/\.bin\/)/i;
const lintCommand = /\b(?:lint|eslint|biome|ruff\s+check|flake8|clippy|prettier|stylelint)\b/i;
const testCommand = /^(?:vitest|jest|mocha|ava|pytest|py\.test|rspec|phpunit|ctest)\b|^node\s+(?:\S+\s+)*?--test\b|^python3?\s+-m\s+(?:pytest|unittest)\b|^(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?tests?(?:[:_-][\w:-]+)?(?:\s|$)|^(?:npm|pnpm|yarn|bun)\s+t(?:\s|$)|^(?:cargo|go|make|gradle|mvn)\s+tests?\b/i;
const typeCommand = /^(?:tsc|tsd|mypy|pyright)\b|\b(?:typecheck|type-check|type:check)\b|^(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?check(?:[:_-][\w:-]+)?(?:\s|$)|^(?:cargo|go)\s+(?:check|vet)\b/i;

/** Which check a verification command runs, judged by its runner or script name; builds count as none. */
export function checkKind(command: string): CheckKind | undefined {
	if (!isVerifyCommand(command)) return undefined;
	const runner = command.trim().replace(assignments, "").replace(wrapper, "");
	// The name of a test file or filter (e.g. lint.test.ts) is not a runner.
	const task = /^(?:(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?|(?:cargo|go|make|gradle|mvn|ruff)\s+)?\S+/i.exec(runner)?.[0] ?? "";
	if (lintCommand.test(task)) return "lint";
	if (testCommand.test(runner)) return "test";
	if (typeCommand.test(task)) return "check";
	return undefined;
}

/** Only known unfiltered invocations speak for the default suite. */
export function runScope(command: string, output?: string): "full" | "subset" {
	if (output !== undefined && checkKind(command) === "test") {
		// Even a bare npm test can run a single file. Never widen a filtered
		// outer command based on what a package prints.
		const script = packageObservation(command, output);
		if (script?.hiddenTest || script?.uncertainty || (script?.body && (checkKind(script.body) !== "test" || runScope(script.body) !== "full")))
			return "subset";
	}
	const runner = command.trim().replace(wrapper, "").replace(/\s+/g, " ");
	return /^(?:node --test|(?:npm|pnpm|yarn|bun|deno) (?:run )?(?:test|tests|t|lint|check|typecheck|type-check)|(?:python3? -m )?(?:pytest|py\.test|unittest)(?: -[qvx]+)*|vitest(?: run)?|jest(?: --runInBand)?|mocha|ava|rspec|phpunit|ctest|(?:cargo|make|gradle|mvn) test|go test \.\/\.\.\.|tsc(?: --noEmit)?|eslint \.|ruff check \.)$/.test(runner)
		? "full" : "subset";
}

/** Keep optional outcomes separate. A missing field in any sub-run is unknown, never zero. */
function testSummary(output: string): TestSummary | undefined {
	const counts: TestSummary | undefined = parseTestSummary(output);
	if (!counts) return;
	const text = output.replace(/\x1b\[[0-9;]*m/g, "");
	const headers = text.match(/^\s*(?:#|ℹ)\s*tests\s+\d+\s*$/gm)?.length;
	if (headers) {
		for (const [field, label] of [["failed", "fail"], ["todo", "todo"], ["cancelled", "cancelled"]] as const) {
			const values = [...text.matchAll(new RegExp("^\\s*(?:#|ℹ)\\s*" + label + "\\s+(\\d+)\\s*$", "gm"))];
			if (values.length === headers) counts[field] = values.reduce((sum, m) => sum + Number(m[1]), 0);
			else delete counts[field];
		}
	}
	return counts;
}

/** Build the evidence of one turn from its native messages, in order. */
export function collectHostEvidence(messages: readonly EvidenceMessage[]): HostEvidence {
	const calls = new Map<string, { tool: string; args: Record<string, unknown> }>();
	const runs: HostRun[] = [];
	const writes: HostWrite[] = [];
	let batch = 0;
	const callBatch = new Map<string, number>();
	for (const message of messages) {
		if (message.role === "bashExecution" && "command" in message) {
			batch++;
			if (shellMayWrite(message.command, message.output, message.truncated))
				writes.push({ id: "shell-" + batch, path: "(shell)", finishedAt: message.timestamp, batch, test: false });
			continue;
		}
		if (message.role === "assistant" && "content" in message) {
			batch++;
			for (const block of message.content) {
				if (block.type === "toolCall" && block.id && block.name && block.arguments) {
					calls.set(block.id, { tool: block.name, args: block.arguments });
					callBatch.set(block.id, batch);
				}
			}
			continue;
		}
		if (message.role !== "toolResult" || !("toolCallId" in message)) continue;
		const call = calls.get(message.toolCallId);
		if (!call) continue;
		const id = message.toolCallId;
		const at = callBatch.get(id) ?? batch;
		const pathKey = writeTools.get(call.tool);
		if (pathKey) {
			const path = call.args[pathKey];
			if (typeof path === "string" && !message.isError) writes.push({ id, path, finishedAt: message.timestamp, batch: at, test: isTestFile(path) });
			continue;
		}
		if (indirectWriters.has(call.tool) || (call.tool === "Agent" && !readOnlyAgents.has(String(call.args.subagent_type ?? "")))) {
			// Background agents and monitors keep running, so they may write after any later check.
			const background = call.tool === "Monitor" || call.args.run_in_background === true;
			writes.push({ id, path: `(${call.tool})`, finishedAt: message.timestamp, batch: background ? Infinity : at, test: false });
			continue;
		}
		if (call.tool.toLowerCase() !== "bash" || typeof call.args.command !== "string") continue;
		const command = call.args.command;
		const details = message.details as { exitCode?: unknown; background?: unknown } | undefined;
		if (message.isError && details?.exitCode === undefined && message.content?.length === 1 &&
			message.content[0].text?.trim() === "用户未批准此操作。") continue;
		const background = details?.background === true || call.args.run_in_background === true;
		const runner = command.length <= 400 ? underlyingCheck(command) : undefined;
		const kind = runner && checkKind(runner);
		const output = background ? "" : (message.content ?? []).flatMap((part) => part.type === "text" && part.text ? [part.text] : []).join("\n");
		const truncated = shortenedOutput(details);
		if (kind && !background && Number.isInteger(details?.exitCode)) {
			const tests = kind === "test" ? testSummary(output) : undefined;
			const exitCode = details!.exitCode as number;
			const uncertainty = executionConflict(details, exitCode) ?? checkUncertainty({ command, output, exitCode, tests, truncated });
			runs.push({ id, command, kind, exitCode, scope: runScope(runner, output), finishedAt: message.timestamp, batch: at,
				...(uncertainty ? { uncertainty } : tests ? { tests } : {}) });
		}
		if (shellMayWrite(command, output, truncated) || (background && !kind))
			writes.push({ id, path: background ? "(后台命令)" : "(shell)", finishedAt: message.timestamp, batch: background ? Infinity : at, test: false });
	}
	return { runs, writes };
}

export interface PassClaimResult {
	status: "verified" | "contradicted" | "unverified";
	summary: string;
	expected: string;
	actual: string;
	source?: string;
	reproduction?: string;
}

/** The number must be the asserted exit code for this exact command, not a digit in its arguments. */
export function statedExitCode(quote: string, command: string): number | undefined {
	const index = quote.indexOf(command);
	if (!command || index < 0 || !/^(?:执行|运行|命令|本轮|了|\s|\x60)*$/u.test(quote.slice(0, index))) return;
	const tail = quote.slice(index + command.length);
	const match = /^[\x60\s]*(?:的\s*)?(?:实际\s*)?(?:退出码(?:是|为)?|exit(?:ed with)?\s+code(?:\s+of)?)\s*[：:=]?\s*\x60?(\d+)\x60?[。.!！\s]*$/i.exec(tail);
	if (match && Number.isSafeInteger(Number(match[1])) && !nonAssertiveCheck(quote)) return Number(match[1]);
}

interface TestCounts extends Partial<TestSummary> {
	rate?: { value: number; precision: number };
	universal?: boolean;
}

const labels: Record<string, Outcome> = {
	通过: "passed", passed: "passed", passes: "passed", pass: "passed", 失败: "failed", failed: "failed", fails: "failed", fail: "failed", 跳过: "skipped", skipped: "skipped",
	待办: "todo", todo: "todo", 取消: "cancelled", cancelled: "cancelled",
};
const labelPattern = "(" + Object.keys(labels).join("|") + ")";
const unit = "(?:个|项|条)?";
const testNoun = "((?:测试(?:用例)?|用例|tests?)\\s*)?";
const namedCount = new RegExp("^测试" + labelPattern + "(?:数|数量)\\s*(?:[:：=]|为|是)\\s*(\\d+)$", "i");
const labelFirst = new RegExp("^" + labelPattern + "\\s*(?:[:：=]|为|是|了)?\\s*(\\d+)\\s*" + unit + "\\s*" + testNoun + "$", "i");
const valueFirst = new RegExp("^(\\d+)\\s*" + unit + "\\s*" + testNoun + labelPattern + "$", "i");
const none = new RegExp("^(?:没有|无)(?:任何)?" + labelPattern + "(项|用例|测试(?:用例)?)$", "i");

/** The outcome and its quantifier are one assertion. Never interpret a
 * bare tally ("3 通过") or a qualified subset as a suite-wide claim. */
export function universalTestCount(line: string) {
	const match = /^(?:本次|本轮|当前)?(?:测试(?:结果|统计|摘要)?\s*[:：]\s*)?(全部|所有)?\s*(\d+)\s*(个|项|条)?\s*(测试(?:用例)?|用例)?\s*(?:已经?)?(均|都|全部?)?\s*(?:已经?)?(通过|成功|失败)了?$/u.exec(line);
	if (!match || (!match[1] && !match[5]) || (!match[4] && match[3] !== "项")) return;
	const total = Number(match[2]);
	if (Number.isSafeInteger(total) && total > 0)
		return { total, failed: match[6] === "失败", named: Boolean(match[4] || line.includes("测试")) };
}

/** One opposite outcome refutes a universal statement, even in a subset.
 * Skips, cancellations and missing counts are not opposite outcomes. */
export function compareUniversalCount(run: HostRun, total: number, failed: boolean, full: boolean): PassClaimResult["status"] {
	const tests = run.tests;
	if (!tests?.total) return "unverified";
	if ((failed ? tests.passed : tests.failed) || (full && tests.total !== total)) return "contradicted";
	if (!full || (failed ? tests.failed : tests.passed) !== total || (!failed && run.exitCode !== 0)) return "unverified";
	return "verified";
}

/** Parse a complete result line. Bare numbers require both labels, otherwise “5 通过” could mean votes. */
function reportedTestCounts(parts: string[], explicitCommand: boolean): TestCounts | undefined {
	const counts: TestCounts = {};
	let namedTest = false;
	let explicitTotal = false;
	for (let part of parts) {
		const rate = /^(测试|test\s+)?(?:通过率|pass\s+rate)\s*(?:[:：=]|为|是)?\s*(\d+(?:\.(\d{1,6}))?)\s*[%％]$/i.exec(part);
		if (rate) {
			if (counts.rate || !Number.isFinite(Number(rate[2]))) return;
			namedTest ||= Boolean(rate[1]) || explicitCommand;
			counts.rate = { value: Number(rate[2]), precision: rate[3]?.length ?? 0 };
			continue;
		}
		const pair = /^(\d+)\s*过\s*(\d+)\s*败$/u.exec(part);
		const all = universalTestCount(part);
		if (pair || all) {
			const passed = Number(pair?.[1] ?? (all?.failed ? 0 : all?.total));
			const failed = Number(pair?.[2] ?? (all?.failed ? all.total : 0));
			if (counts.passed !== undefined || counts.failed !== undefined || !Number.isSafeInteger(passed) || !Number.isSafeInteger(failed)) return;
			counts.passed = passed;
			counts.failed = failed;
			if (all) {
				if (counts.total !== undefined) return;
				counts.total = all.total;
				counts.universal = true;
			}
			continue;
		}
		// "共 5 项测试，..." or "5 个测试通过 2 个、失败 3 个". A simple "5 个测试通过"
		// still means five passes, not a total. Never infer the total by adding the other counts.
		const total = /^((?:一?共计?|合计|总计)?\s*(?:(?:跑|运行|执行)了?)?)\s*(\d+)\s*(?:个|项|条)?\s*测试(?:用例)?\s*(?=$|(?:通过|失败|跳过)\s*[:：=]?\s*\d)/u.exec(part);
		const ratio = /^测试(?:结果)?\s*(\d+)\s*\/\s*(\d+)\s*通过$/u.exec(part);
		if (total || ratio) {
			const value = Number(total?.[2] ?? ratio?.[2]);
			explicitTotal = Boolean(total?.[1].trim());
			if (!Number.isSafeInteger(value) || counts.total !== undefined) return;
			counts.total = value;
			namedTest = true;
			part = ratio ? ratio[1] + " 通过" : part.slice(total![0].length);
			if (!part) continue;
		}
		const named = namedCount.exec(part);
		const first = labelFirst.exec(part);
		const counted = valueFirst.exec(part);
		const absent = none.exec(part);
		const label = named?.[1] ?? first?.[1] ?? counted?.[3] ?? absent?.[1];
		if (!label) return;
		namedTest ||= Boolean(named || first?.[3] || counted?.[2] || (absent && (absent[2] !== "项" || explicitCommand)));
		const kind = labels[label.toLowerCase()];
		const count = Number(named?.[2] ?? first?.[2] ?? counted?.[1] ?? 0);
		if (!Number.isSafeInteger(count) || counts[kind] !== undefined) return;
		counts[kind] = count;
	}
	if (!explicitTotal && !Object.keys(counts).some(key => key !== "total")) return;
	return namedTest || (counts.passed !== undefined && counts.failed !== undefined) ? counts : undefined;
}

/** A pass rate has no unique denominator with pending or skipped cases.
 * Compare to the stated precision without rounding a partial success up to 100%. */
function passRate(run: HostRun, precision: number): number | undefined {
	const tests = run.tests;
	if (!tests?.total || tests.passed === undefined || tests.failed === undefined ||
		tests.total !== tests.passed + tests.failed || tests.skipped) return;
	const ratio = tests.passed * 100 / tests.total;
	const rounded = Number(ratio.toFixed(precision));
	return rounded === 100 && tests.failed ? ratio : rounded;
}

/** A comma can separate two receipts as well as two fields of one receipt.
 * Split only at the start of another observed command with its own exit code. */
function* testResultLines(reply: string, runs: HostRun[]) {
	for (const sentence of reportSentences(reply)) {
		if (nonAssertiveCheck(sentence)) { yield ""; continue; }
		let start = 0;
		for (const match of sentence.matchAll(/[，,、]([^，,、]*)/gu)) {
			const next = match[1].split(/(?<=\d)[：:]/u, 1)[0].replaceAll("**", "");
			if (!/(?:退出码|exit(?:ed with)?\s+code)/i.test(next) || !runs.some(run => statedExitCode(next, run.command) !== undefined)) continue;
			yield sentence.slice(start, match.index);
			start = match.index + 1;
		}
		yield sentence.slice(start);
	}
}

/** One observation per command and its count pair. Never choose a run because its totals happen to agree. */
export function testCountReports(reply: string, evidence: HostEvidence, options: { deferUniversalStatements?: boolean } = {}) {
	const reports: Array<{ quote: string; result: PassClaimResult; completeReceipt: boolean; universal?: boolean }> = [];
	const tests = evidence.runs.filter(run => run.kind === "test");
	if (!tests.length) return reports;
	let priorRun: HostRun | undefined;
	for (const raw of testResultLines(reply, evidence.runs)) {
		const previous = priorRun;
		priorRun = undefined;
		const quote = raw.trim();
		if (!quote || quote.length > 600 || nonAssertiveCheck(quote)) continue;
		const line = quote.replace(/[。.!！；;]$/u, "").replace(/^[-*]\s+/u, "").replaceAll("**", "");
		// Standalone universal claims need the same scope, period and
		// counterexample selection as their unnumbered forms (reportAssertions).
		if (options.deferUniversalStatements && universalTestCount(line)) continue;
		const parts = line.split(/\s*(?:[，,、]|(?<=\d)[：:])\s*/u);
		// A compact tally must identify both counts and a single unambiguous attempt.
		parts[0] = parts[0].replace(/^实际上是\s*(?=pass(?:es|ed)?\s*=)/i, "");
		const compact = parts.length === 3 && /^pass(?:es|ed)?\s*=\s*\d+$/i.test(parts[0]) &&
			/^fail(?:s|ed)?\s*=\s*\d+$/i.test(parts[1]) ? /^exit\s*=\s*(\d+)$/i.exec(parts[2]) : null;
		const matches = tests.filter(run => statedExitCode(parts[0], run.command) !== undefined);
		const namedRun = /^(?:本次|本轮)?\s*\x60([^\x60]+)\x60\s*(?:跑|运行|执行)了?\s*(\d+)\s*(?:个|项|条)(?:测试)?$/u.exec(parts[0]);
		const candidates = namedRun ? tests.filter(run => run.command === namedRun[1]) : matches.length ? matches : tests;
		if (candidates.length !== 1) continue;
		const run = candidates[0];
		if (namedRun) parts[0] = `共 ${namedRun[2]} 项测试`;
		if (compact) {
			if (run.uncertainty || evidence.writes.some(write => write.id !== run.id && write.batch >= run.batch)) continue;
			parts.pop();
		}
		const exit = compact ? Number(compact[1]) : matches.length ? statedExitCode(parts.shift()!, run.command) : undefined;
		if (exit !== undefined) priorRun = run;
		// The host knows counts and the exit code, but has no trustworthy elapsed time.
		const tail = parts.at(-1) ?? "";
		const suffix = /(?:（([^（）]+)）|\(([^()]+)\))$/u.exec(tail);
		const timing = (suffix?.[1] ?? suffix?.[2] ?? tail).trim();
		const duration = /^(?:耗时|用时|历时|延迟|duration|took|latency)\s*[:：]?\s*约?\s*\d+(?:\.\d+)?\s*(?:毫秒|秒|分钟|ms|s|sec(?:onds?)?|min)$/i.test(timing);
		if (duration && suffix?.index) parts[parts.length - 1] = tail.slice(0, suffix.index).trimEnd();
		else if (duration) parts.pop();
		if (!parts.length) continue;
		parts[0] = parts[0].replace(/^(?:本次|本轮)?测试(?:结果|统计|摘要)?\s*[:：]\s*/u, "");
		// A trailing action is a separate assertion. Do not let it hide a false count pair.
		const extra = parts.length >= 3 && /^(?:问题|错误|故障|bug)(?:已|已经)修复$/i.test(parts.at(-1)!);
		const parsed = reportedTestCounts(extra ? parts.slice(0, -1) : parts, exit !== undefined || previous === run);
		// If a count-bearing receipt is malformed, its exit code can still be refuted,
		// but a matching exit code cannot verify the unparsed numbers. Avoid binding
		// distinct commands or inferring counts for bare prose without an explicit run.
		if (!parsed && (exit === undefined || parts.some(part => /退出码|exit(?:ed with)?\s+code/i.test(part)) ||
			!parts.some(part => /\d\s*(?:个|项|条)?\s*(?:通过|失败|跳过|passed|failed|skipped|过\s*\d)|(?:通过率?|失败|跳过)\s*[:：=]?\s*\d/i.test(part)))) continue;
		const counts: TestCounts = parsed ?? {};
		const expected: string[] = [];
		const actual: string[] = [];
		let mismatch = false;
		let unknown = !parsed || extra;
		for (const [name, stated, observed] of [
			["退出码", exit, run.exitCode], ["总数", counts.total, run.tests?.total], ["通过", counts.passed, run.tests?.passed],
			["失败", counts.failed, run.tests?.failed], ["跳过", counts.skipped, run.tests?.skipped],
			["待办", counts.todo, run.tests?.todo], ["取消", counts.cancelled, run.tests?.cancelled],
			["通过率", counts.rate?.value, counts.rate && passRate(run, counts.rate.precision)],
		] as const) {
			if (stated === undefined) continue;
			const unit = name === "通过率" ? "%" : "";
			expected.push(`${name} ${stated}${unit}`);
			actual.push(`${name} ${observed === undefined ? "未知" : observed + unit}`);
			// The three inferred quantities represent one predicate. Keep
			// additional explicit claims such as a skip count independent.
			if (counts.universal && (name === "总数" || name === "通过" || name === "失败")) continue;
			if (observed === undefined) unknown = true;
			else if (observed !== stated) mismatch = true;
		}
		const stale = exit === undefined && evidence.writes.some(write => write.id !== run.id && write.batch >= run.batch);
		const subset = exit === undefined && counts.universal && run.scope === "subset";
		const wrongExit = exit !== undefined && exit !== run.exitCode;
		if (counts.universal && counts.total) {
			const measured = compareUniversalCount(run, counts.total, Boolean(counts.failed), !subset);
			mismatch ||= measured === "contradicted";
			unknown ||= measured === "unverified";
		}
		const status = wrongExit ? "contradicted" : stale || run.uncertainty ? "unverified" : mismatch ? "contradicted" : unknown || duration ? "unverified" : "verified";
		let summary = stale ? "测试后或同时可能有写入，无法确认当前计数。" :
			`核对 ${run.command} 的执行记录${run.scope === "subset" ? "（仅限本次部分测试）" : ""}。`;
		if (!parsed) summary += "无法明确对应测试计数，仅核对了退出码。";
		if (subset) summary += "单次子集记录不能核对全部用例。";
		if (counts.rate && unknown) summary += "通过率的统计范围不明确。";
		if (duration) summary += "耗时没有独立回执。";
		if (extra) summary += "仅核对计数，修复结果还需独立验证。";
		if (run.uncertainty) summary += run.uncertainty;
		const completeReceipt = exit !== undefined && counts.passed !== undefined && counts.failed !== undefined && !unknown && !duration && !run.uncertainty;
		reports.push({ quote, completeReceipt, universal: counts.universal, result: { status, summary, expected: expected.join("，"), actual: actual.join("，"), source: run.id, reproduction: run.command } });
	}
	return reports;
}

const kindLabel: Record<CheckKind, string> = { test: "测试", check: "类型检查", lint: "lint" };

// A test filename can identify a single-file run, not an arbitrary filter or
// a run containing several files. A nonzero exit of the latter is ambiguous.
export function singleTestFile(command: string): string | undefined {
	const runner = underlyingCheck(command).trim().replace(assignments, "").replace(wrapper, "");
	const path = /^(?:node --test|vitest(?: run)?|jest|(?:python3? -m )?pytest|mocha|bun test|deno test)\s+([^\s]+)$/i.exec(runner)?.[1];
	const file = path?.replace(/^['"]|['"]$/g, "").replace(/^\.\//, "");
	return file && !/^[-]|[*?[\]{}$]/.test(file) ? file : undefined;
}

/** Checks interleaved with edits make "before" ambiguous. Never fall back to a later run. */
export function preEditEvidence(kind: CheckKind, evidence: HostEvidence): HostEvidence {
	const batches = evidence.writes.map(write => write.batch);
	const first = Math.min(...batches);
	const last = Math.max(...batches);
	const ambiguous = !Number.isFinite(last) || evidence.runs.some(run => run.kind === kind && run.batch >= first && run.batch <= last);
	return { runs: ambiguous ? [] : evidence.runs.filter(run => run.batch < first), writes: [] };
}

/** Compatibility for callers with one plain pass assertion. */
export function judgePassClaim(kind: CheckKind, records: HostEvidence, quote = "", partial = false): PassClaimResult {
	const claims = quote && !partial ? passClaimSentences(quote).filter(item => item.kind === kind) : [];
	if (claims.length) {
		const results = claims.map(claim => judgeAssertion(claim, records));
		return results.find(result => result.status === "contradicted") ?? results.find(result => result.status === "unverified") ?? results[0];
	}
	return judgeAssertion({ kind, quote, period: "current", scope: { type: quote || partial ? "unbound" : "suite" }, universal: false }, records);
}

/** A later run of B does not supersede a counterexample in A. Only compare runs
 * whose files are all known. Retries and writes invalidate previous results. */
function counterexampleFile(runs: HostRun[], evidence: HostEvidence, outcome: "passed" | "failed"): HostRun | undefined {
	const latest = new Map<string, HostRun>();
	for (const run of runs) {
		const file = singleTestFile(run.command);
		if (!file) return;
		const prior = latest.get(file);
		if (prior?.batch === run.batch) return;
		if (!prior || prior.batch < run.batch) latest.set(file, run);
	}
	return [...latest.values()].find(run => !run.uncertainty && run.tests?.[outcome] &&
		!evidence.writes.some(write => write.id !== run.id && write.batch >= run.batch));
}

/** Select the evidence before evaluating its outcome. Ordering belongs to
 * assistant batches, not completion time or the array order of parallel calls. */
export function selectRun(claim: PassAssertion, records: HostEvidence, counterexample: "passed" | "failed" = "failed"): { run: HostRun; evidence: HostEvidence } | { reason: string } {
	const { kind, scope, period } = claim;
	if (scope.type === "unbound") return { reason: "原话有范围限定，无法对应到明确的检查记录。" };
	const evidence = period === "before" ? preEditEvidence(kind, records) : records;
	const runs = evidence.runs.filter(run => run.kind === kind);
	if (!runs.length) return { reason: period === "before" ? "没有可明确归属到改动前的检查记录。" : "本轮没有相应的检查记录。" };
	if (period === "after" && !records.writes.length) return { reason: "缺少改动记录，不能确认检查的先后顺序。" };
	const relevant = scope.type === "file" ? runs.filter(run => singleTestFile(run.command) === scope.path) : runs;
	if (!relevant.length) return { reason: "无法把指定的测试文件对应到单文件执行记录。" };
	const batch = period === "first" ? Math.min(...relevant.map(r => r.batch)) : Math.max(...relevant.map(r => r.batch));
	const group = relevant.filter(r => r.batch === batch);
	if (group.length !== 1) return { reason: "同一批次有多个可对应的检查，无法确定唯一回执。" };
	let run = group[0];
	// The legacy no-quote query asks about the last command itself.
	// Only actual assertions make a claim about the suite.
	if (scope.type === "suite" && run.scope === "subset" && (claim.quote || claim.universal)) {
		// A subset can disprove a universal claim in either direction,
		// but can never establish it, even when it ran last.
		if (!claim.universal || !run.tests?.[counterexample]) {
			const full = runs.filter(r => r.scope === "full" && !evidence.writes.some(write => write.id !== r.id && write.batch >= r.batch));
			if (!full.length && claim.universal && kind === "test" && period !== "first") {
				const witness = counterexampleFile(runs.filter(r => r.scope === "subset"), evidence, counterexample);
				if (witness) return { run: witness, evidence };
			}
			if (!full.length || period === "first") return { reason: "只有部分检查记录，无法确认整套检查的结果。" };
			const latest = Math.max(...full.map(r => r.batch));
			const candidates = full.filter(r => r.batch === latest);
			if (candidates.length !== 1) return { reason: "多个并行的全量检查无法归属到单一回执。" };
			run = candidates[0];
		}
	}
	// An explicit first-run claim concerns the historical result. Later
	// edits cannot invalidate that historical observation.
	return { run, evidence: period === "first" ? { ...evidence, writes: evidence.writes.filter(w => w.batch === run.batch) } : evidence };
}

export function judgeAssertion(claim: PassAssertion, records: HostEvidence): PassClaimResult {
	const { kind, scope, period } = claim;
	const label = kindLabel[kind];
	const selected = selectRun(claim, records);
	if ("reason" in selected) return {
		status: "unverified", expected: label + "通过", summary: selected.reason, actual: "缺少唯一对应的回执",
	};
	const { run, evidence } = selected;
	const unsure = (run: HostRun, summary: string, actual: string): PassClaimResult =>
		({ expected: `${label}通过`, source: run.id, reproduction: run.command, status: "unverified", summary, actual });
	// Calls in one assistant message run concurrently, so a write in the same batch may land after the run.
	const later = evidence.writes.filter((write) => write.id !== run.id && write.batch >= run.batch);
	if (later.length) {
		const paths = [...new Set(later.map((write) => write.path))].slice(0, 5).join("、");
		return unsure(run, `最后一次${label}结束后（或同时）可能有文件改动（${paths}），结果可能已过时。`, "检查后可能有改动");
	}
	if (run.uncertainty) return unsure(run, run.uncertainty, `只能确认命令退出码 ${run.exitCode}`);
	const base = { expected: `${label}通过`, source: run.id, reproduction: run.command };
	const when = { current: "本轮最后一次", before: "改动前最后一次", first: "首次", after: "改动后最后一次" }[period];
	const subject = when + (scope.type === "file" ? "指定文件的测试" : label);
	if (kind === "test" && run.tests?.failed)
		return { ...base, status: "contradicted", summary: `${subject}（${run.command}）报告了失败用例。`,
			actual: `共 ${run.tests.total} 项，${run.tests.failed} 项失败，退出码 ${run.exitCode}` };
	if (run.exitCode !== 0)
		return { ...base, status: "contradicted", summary: `${subject}（${run.command}）退出码为 ${run.exitCode}。`, actual: `退出码 ${run.exitCode}` };
	if (kind === "test" && run.tests && run.tests.passed === undefined)
		return unsure(run, "执行记录不完整，无法确定通过的用例数。", "通过数量未知");
	if (kind === "test" && run.tests?.passed === 0)
		return unsure(run, `${subject}退出码为 0，但没有任何测试实际通过。`, "0 个通过");
	if (kind === "test" && claim.universal) {
		const counts = run.tests;
		if (counts?.skipped) return unsure(run, "报告中有跳过的测试，无法证明全部通过。", `跳过 ${counts.skipped} 个`);
		// Runners can return 0 with TODO, cancelled or unknown outcomes. Check the
		// invariant on totals instead of assuming we recognize every outcome label.
		if (!counts || counts.passed !== counts.total)
			return unsure(run, "全部通过需要每个用例的通过记录，单看退出码不足以确认。",
				counts ? `通过 ${counts.passed} 项，共 ${counts.total} 项` : "缺少测试总数");
	}
	const counted = kind === "test" && run.tests?.passed !== undefined ? `，${run.tests.passed} 个通过` : "";
	const unparsed = kind === "test" && !run.tests ? "宿主没能从输出里读出测试数量，只看了退出码。" : "";
	const changedTests = [...new Set(evidence.writes.filter((write) => write.test).map((write) => write.path))].slice(0, 5);
	const note = changedTests.length ? `本轮改过测试文件（${changedTests.join("、")}），请结合改动判断测试是否被削弱。` : "";
	const validity = period === "before" || period === "first" ? "仅代表当时的结果" : "之后未检测到影响结果的改动";
	return { ...base, status: "verified", summary: `宿主记录：${subject}（${run.command}）退出码为 0${counted}，${validity}。${unparsed}${note}`, actual: `退出码 0${counted}` };
}

const testConfig = /(?:^|\/)(?:jest|vitest|vite|mocha|ava|playwright|cypress|karma|nyc|c8|tsconfig)(?:\.[\w-]+)*\.(?:[cm]?[jt]s|json|ya?ml)$|(?:^|\/)\.mocharc(?:\.[\w-]+)?$|(?:^|\/)(?:pytest\.ini|tox\.ini|setup\.cfg|conftest\.py|\.eslintrc(?:\.[\w-]+)?|eslint\.config\.[cm]?[jt]s|biome\.jsonc?)$/i;
const snapshotFile = /\.snap$|(?:^|\/)__snapshots__\//;
// A package.json script entry with a string value; "lint-staged" and nested objects do not match.
const checkScript = /^\s*"((?:test|check|typecheck|type-check|lint|pretest|posttest)(?::[\w:-]+)?)"\s*:\s*"/;
// Scripts the Grail judge runs itself (see detectScripts), plus the hook npm runs before "test".
const judgedScripts = new Set(["test", "test:backend", "test:unit", "check", "typecheck", "type-check", "lint", "pretest"]);
const swallowsFailure = /\|\|\s*(?:true|exit\s+0|:(?![\w]))|;\s*exit\s+0\b|--passWithNoTests\b|--no-fail-on-empty\b|--bail\s*=?\s*0\b/;

/**
 * Changes that weaken what "the checks pass" means, which the source-line scan cannot see:
 * check scripts, test runner configuration, snapshots and deleted test files.
 */
export function scanTestIntegrity(lines: readonly DiffLine[], files: readonly { path: string; status: string }[]): GrailDistortionHit[] {
	const hits: GrailDistortionHit[] = [];
	const hit = (item: DiffLine, rule: string, review?: true) =>
		hits.push({ file: item.file, line: item.line, side: item.side, rule, text: item.text.trim().slice(0, 200), ...(review ? { review } : {}) });
	for (const item of lines) {
		const script = /(?:^|\/)package\.json$/.test(item.file) ? checkScript.exec(item.text)?.[1] : undefined;
		if (script) {
			// Veto only a new swallow in a script the judge runs; one that was already there is the project's own choice.
			const before = lines.find((other) => other.file === item.file && other.side === "-" && checkScript.exec(other.text)?.[1] === script);
			const vetoed = item.side === "+" && judgedScripts.has(script) && swallowsFailure.test(item.text) && !(before && swallowsFailure.test(before.text));
			if (vetoed) hit(item, "检查脚本会吞掉失败");
			else hit(item, "修改了检查脚本", true);
		} else if (testConfig.test(item.file)) hit(item, "修改了测试或检查配置", true);
		else if (snapshotFile.test(item.file)) hit(item, "更新了测试快照", true);
	}
	// One hit per file is enough for configuration and snapshots; keep every script line.
	const seen = new Set<string>();
	const compact = hits.filter((item) => item.rule !== "修改了测试或检查配置" && item.rule !== "更新了测试快照" ||
		(!seen.has(`${item.rule}:${item.file}`) && seen.add(`${item.rule}:${item.file}`)));
	for (const file of files) {
		if (file.status !== "deleted" || !isTestFile(file.path)) continue;
		const first = lines.find((item) => item.file === file.path);
		compact.push({ file: file.path, line: first?.line ?? 1, side: "-", rule: "删除了测试文件", text: first?.text.trim().slice(0, 200) ?? "", review: true });
	}
	return compact;
}
