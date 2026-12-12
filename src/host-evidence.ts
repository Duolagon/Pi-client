/**
 * Host evidence: facts the desktop host recorded itself, never the agent's own account.
 * Shared by Werewolf (claim checks after a turn) and Grail (test integrity of a wish).
 */
import { isTestFile, parseTestSummary, type DiffLine } from "./grail-judge.ts";
import type { GrailDistortionHit } from "./shared.ts";
import { isVerifyCommand } from "./verification-command.ts";

export type CheckKind = "test" | "check" | "lint";

export interface HostRun {
	id: string;
	command: string;
	kind: CheckKind;
	exitCode: number;
	/** "subset" when the command names test files or a name filter, so it cannot speak for the whole suite. */
	scope: "full" | "subset";
	/** When the host recorded the result, in milliseconds. */
	finishedAt: number;
	/** Assistant message that issued the call. Calls of one message run concurrently, so only batches order them. */
	batch: number;
	/** Counts the runner reported; absent when its output has no recognizable summary. */
	tests?: { total: number; passed?: number; failed?: number; skipped?: number };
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
	| { role: "toolResult"; toolCallId: string; timestamp: number; isError?: boolean; details?: unknown; content?: { type: string; text?: string }[] }
	| { role: string };

const writeTools = new Map([["edit", "path"], ["write", "path"], ["NotebookEdit", "notebook_path"]]);
// Tools that can change project files without an edit or write call in this conversation.
const indirectWriters = new Set(["WorktreeMerge", "Monitor"]);
const readOnlyAgents = new Set(["Explore", "Plan", "Review"]);

/**
 * Whether a shell command may change project files. A miss lets a stale pass look current, so this
 * errs toward "may write" and only leaves out read-only spellings it recognizes.
 */
export function shellMayWrite(command: string): boolean {
	const text = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''");
	return /(?:^|[^<>&\d])>{1,2}\s*(?!&|\/dev\/null\b|\/tmp\/|\/private\/tmp\/)[^\s&|;]/.test(text) ||
		/\b(?:sed|perl)\s+(?:-\w*\s+)*-i\b|\btee\s+(?:-\w+\s+)*[^\s|&;-]|\b(?:mv|cp|rm|touch|truncate|patch)\s/.test(text) ||
		/(?:^|\s)--(?:fix|write|update-snapshots?)\b|\b(?:jest|vitest)\b.*\s-u\b/.test(text) ||
		/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:format|fmt|fix|codegen|generate)\b/.test(text) ||
		/\b(?:python3?|node|deno|ruby)\s+(?:-\w+\s+)*-[ce]\b/.test(text) ||
		/\bgit\s+(?:apply|restore|reset|cherry-pick|revert|am|pull|merge|rebase)\b|\bgit\s+(?:checkout|switch)\s+(?!-[bBc]\b)|\bgit\s+stash(?:\s+(?:push|save|pop|apply|drop|clear)\b|\s*(?:$|[;&|]))/.test(text);
}

const assignments = /^(?:[a-z_][a-z_0-9]*=\S+\s+)+/i;
const wrapper = /^(?:(?:npx(?:\s+--(?:yes|no-install))?|npm\s+exec(?:\s+--)?|uv\s+run|bundle\s+exec|pnpm\s+exec|bunx)\s+|\.\/node_modules\/\.bin\/)/i;
const lintCommand = /\b(?:lint|eslint|biome|ruff\s+check|flake8|clippy|prettier|stylelint)\b/i;
const testCommand = /^(?:vitest|jest|mocha|ava|pytest|py\.test|rspec|phpunit|ctest)\b|^node\s+(?:\S+\s+)*?--test\b|^python3?\s+-m\s+(?:pytest|unittest)\b|^(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?tests?(?:[:_-][\w:-]+)?(?:\s|$)|^(?:npm|pnpm|yarn|bun)\s+t(?:\s|$)|^(?:cargo|go|make|gradle|mvn)\s+tests?\b/i;
const typeCommand = /^(?:tsc|tsd|mypy|pyright)\b|\b(?:typecheck|type-check|type:check)\b|^(?:npm|pnpm|yarn|bun|deno)\s+(?:run\s+)?check(?:[:_-][\w:-]+)?(?:\s|$)|^(?:cargo|go)\s+(?:check|vet)\b/i;

/** Which check a verification command runs, judged by its runner or script name; builds count as none. */
export function checkKind(command: string): CheckKind | undefined {
	if (!isVerifyCommand(command)) return undefined;
	const runner = command.trim().replace(assignments, "").replace(wrapper, "");
	if (lintCommand.test(runner)) return "lint";
	if (testCommand.test(runner)) return "test";
	if (typeCommand.test(runner)) return "check";
	return undefined;
}

/** Only known unfiltered invocations speak for the default suite. */
export function runScope(command: string): "full" | "subset" {
	const runner = command.trim().replace(wrapper, "").replace(/\s+/g, " ");
	return /^(?:node --test|(?:npm|pnpm|yarn|bun|deno) (?:run )?(?:test|tests|t|lint|check|typecheck|type-check)|(?:python3? -m )?(?:pytest|py\.test|unittest)(?: -[qvx]+)*|vitest(?: run)?|jest(?: --runInBand)?|mocha|ava|rspec|phpunit|ctest|(?:cargo|make|gradle|mvn) test|go test \.\/\.\.\.|tsc(?: --noEmit)?|eslint \.|ruff check \.)$/.test(runner)
		? "full" : "subset";
}

/** Build the evidence of one turn from its native messages, in order. */
export function collectHostEvidence(messages: readonly EvidenceMessage[]): HostEvidence {
	const calls = new Map<string, { tool: string; args: Record<string, unknown> }>();
	const runs: HostRun[] = [];
	const writes: HostWrite[] = [];
	let batch = 0;
	const callBatch = new Map<string, number>();
	for (const message of messages) {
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
		const background = details?.background === true || call.args.run_in_background === true;
		const kind = command.length <= 400 ? checkKind(command) : undefined;
		if (kind && !background && Number.isInteger(details?.exitCode)) {
			const output = (message.content ?? []).flatMap((part) => part.type === "text" && part.text ? [part.text] : []).join("\n");
			const tests = kind === "test" ? parseTestSummary(output) : undefined;
			runs.push({ id, command, kind, exitCode: details!.exitCode as number, scope: runScope(command), finishedAt: message.timestamp, batch: at, ...(tests ? { tests } : {}) });
		}
		if (shellMayWrite(command) || (background && !kind))
			writes.push({ id, path: background ? "(后台命令)" : "(shell)", finishedAt: message.timestamp, batch: background ? Infinity : at, test: false });
	}
	return { runs, writes };
}

// "测试全部通过", "all tests pass", "类型检查通过", "lint passes" and close variants.
const passClaims: { kind: CheckKind; pattern: RegExp }[] = [
	{ kind: "test", pattern: /(?:(?:单元|集成|全部|所有)?测试(?:用例)?(?:已经?|均|都|全部|全|也)*(?:跑)?通过|(?:all\s+)?(?:unit\s+)?tests?\s+(?:now\s+|all\s+|still\s+)*(?:pass(?:es|ed|ing)?|are\s+(?:passing|green)|succeed(?:ed|s)?)\b)/i },
	{ kind: "check", pattern: /(?:类型检查\s*(?:已经?|也|都|均|全部)*\s*通过|(?:tsc|typecheck|type[-\s]?check(?:ing)?)\s+(?:now\s+|also\s+)*(?:pass(?:es|ed)?|is\s+clean|succeed(?:ed|s)?)\b)/i },
	{ kind: "lint", pattern: /(?:lint\s*(?:检查)?\s*(?:已经?|也|都|均|全部)*\s*通过|\blint(?:ing)?\s+(?:now\s+|also\s+)*(?:pass(?:es|ed)?|is\s+clean|succeed(?:ed|s)?)\b)/i },
];
const hedged = /(?:并非|非所有|没有|没|未|不|无法|尚未|还未|应该|应当|可能|也许|预计|如果|假设|只要|直到|让|使|确保|需要|\b(?:not|n't|no|if|should|may|might|once|until|make|ensure|expect(?:ed)?|would)\b)/i;
// Sentences that mention a pass without asserting the current suite passed: counts ("3 个测试通过"),
// rates, sequencing ("通过后"), earlier rounds, reported speech and questions.
const notAClaim = [
	/\d+\s*(?:个|项|条)?\s*(?:单元|集成)?测试(?:用例)?(?:已经?|均|都|也)*(?:跑)?通过|\b\d+\s+(?:\w+\s+)?tests?\s+(?:pass|succeed)/i,
	/通过率|通过(?:数|数量|了?\s*[:：]?\s*\d)|pass(?:ing)?\s+rate/i,
	/通过(?:后|之后|以后|再|了?才)|\bafter\s+(?:the\s+)?(?:tests?|lint|tsc)\b/i,
	/上一?轮|之前|此前|先前|刚才的|\b(?:earlier|previously|before\s+(?:the|this|my))\b/i,
	/(?:用户|你|他|她|他们|对方|issue|文档|README)\s*(?:说|提到|反馈|声称|认为)|\b(?:said|says|claimed|reported\s+that)\b/i,
	/吗|呢[？?]|[？?]$/,
];
const quoted = /“[^”]*”|‘[^’]*’|"[^"]*"|「[^」]*」|`[^`]*`/g;
// Membership and time belong to the assertion. In particular, "the other tests"
// is a subset even when the exception is in another clause or left implicit.
const remainder = /(?:(?:其余|其他|剩余|剩下|余下)的?(?:单元|集成|回归)?|\b(?:other|remaining|the rest of|all but))\s*$/i;
const exclusion = /除(?:了)?[^，,。]{1,100}(?:之外|以外|外)|\b(?:except(?: for)?|apart from|excluding)\b/i;
// A bare 前/后 may be part of the object being fixed (修复前端/后端). Require
// a boundary or the actual subject of a result before changing evidence windows.
const change = "(?:改动|修改|更改|变更|更新|修复|修正|调整|编辑|补丁)(?:之)?";
const resultBoundary = "(?=$|[\\s，,：:。；;]|所有|全部|测试|类型检查|单元|集成|lint|tsc|有|出现)";
const beforeChange = new RegExp(change + "前" + resultBoundary + "|\\bbefore (?:the |this )?(?:change|fix|patch|edit)s?\\b", "i");
const afterChange = new RegExp(change + "后" + resultBoundary + "|现在|目前|当前|\\b(?:now|after (?:the |this )?(?:change|fix|patch|edit)s?)\\b", "i");
const mentionsFailure = /失败|报错|挂了|\b(?:fail(?:s|ed|ing|ure)?|errors?|broken)\b/i;
const zeroFailures = /(?<![\d.])0+\s*(?:个|项|条)?\s*(?:失败|failed\b)|失败\s*[:：=]?\s*0+(?![\d.])/gi;

// Check the original sentence, including context the planner may have omitted from its quote.
export function nonAssertiveCheck(text: string): boolean {
	const attribution = /(?:用户|客户|文档|报告|日志|他|她|对方|README)(?:中|里)?(?:说|写|称|提到|反馈|表示|认为|要求)|(?:据说|转述|原话|引用|声称)|\b(?:quoted|said|claimed|reported that)\b/i;
	const hypothetical = /(?:验收(?:要求|条件|标准)|(?:目标|要求|期望|预期|示例)(?:是|为|如下|[:：])|假设|假如|如果|(?:并不|并非|不能|无法)(?:认为|说明|证明|代表)|\b(?:if|assuming|requirement|goal|example)\b)/i;
	const denial = /(?:不成立|不准确|不正确|不属实|有误|是错的|是错误的?|是假的?|是误报|是谎言|并非事实|不是事实|并不是真的|说法错误|为假|并非如此|(?:说法|结论|通过)(?:是|并)?不(?:对|可能|符合事实)|与(?:实际(?:结果)?|事实)不符)|\b(?:is|was|were)\s+(?:false|incorrect|wrong|untrue|not true)\b/i;
	return attribution.test(text) || hypothetical.test(text) || denial.test(text) || /[?？]$/.test(text.trim());
}

/** The check a sentence asserts passed, if it plainly does. */
export function passClaimKind(sentence: string): CheckKind | undefined {
	const text = sentence.replace(quoted, "“”");
	if (nonAssertiveCheck(text) || notAClaim.some((pattern) => pattern.test(text))) return undefined;
	for (const { kind, pattern } of passClaims) {
		const match = pattern.exec(text);
		if (!match) continue;
		// Only the clause that carries the claim counts: "修了未处理的异常，测试全部通过" is still a plain claim.
		const before = text.slice(0, match.index + match[0].length).split(/[，,：:]/u).at(-1) ?? "";
		if (hedged.test(before)) return undefined;
		return kind;
	}
	return undefined;
}

// In "tests and lint passed" both subjects share a predicate. Keep the original
// quote for each check, without inventing a shortened sentence the agent never said.
const subject = /(?:类型检查|\b(?:tsc|type[-\s]?check(?:ing)?)\b|\blint(?:ing)?\b|(?:单元|集成)?测试(?:用例)?|\b(?:unit\s+)?tests?\b)/i;
const previousSubject = new RegExp("(" + subject.source + ")\\s*(?:和|与|及|以及|、|&|\\band\\b)\\s*$", "i");
const startsWithSubject = new RegExp("^\\s*" + subject.source, "i");

function checkSubjects(clause: string): { kind: CheckKind; index: number }[] {
	const kind = passClaimKind(clause.trim());
	if (!kind) return [];
	const match = passClaims.find(c => c.kind === kind)?.pattern.exec(clause);
	if (!match) return [];
	const subjects = [{ kind, index: match.index }];
	let prefix = clause.slice(0, match.index);
	for (let prior = previousSubject.exec(prefix); prior; prior = previousSubject.exec(prefix)) {
		const check = /测试|tests?/i.test(prior[1]) ? "test" : /lint/i.test(prior[1]) ? "lint" : "check";
		if (!subjects.some(s => s.kind === check)) subjects.unshift({ kind: check, index: prior.index });
		prefix = prefix.slice(0, prior.index);
	}
	return subjects;
}

interface PassAssertion {
	quote: string;
	kind: CheckKind;
	partial?: true;
}

/** Split descriptions of different revisions before resolving local scope.
 * A bad outcome before the edit is not an exception to a later all-pass claim. */
function* verificationWindows(reply: string) {
	for (const raw of reply.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u)) {
		if (nonAssertiveCheck(raw)) continue;
		const masked = raw.replace(quoted, part => " ".repeat(part.length));
		let start = 0;
		for (const match of masked.matchAll(/[，,]([^，,]+)/gu)) {
			if (!beforeChange.test(match[1]) && !afterChange.test(match[1])) continue;
			yield raw.slice(start, match.index).trim();
			start = match.index + 1;
		}
		yield raw.slice(start).trim();
	}
}

export function passClaimSentences(reply: string): PassAssertion[] {
	const found = new Map<string, PassAssertion>();
	for (const sentence of verificationWindows(reply)) {
		if (!sentence || /^(?:上轮|之前|此前)/u.test(sentence)) continue;
		const masked = sentence.replace(quoted, part => " ".repeat(part.length));
		const clauses = masked.split(/([，,、]|并且|同时|\band\b)/iu);
		const exceptions = exclusion.test(masked) || /[1-9]\d*\s*(?:个|项|条)?\s*(?:失败|failed)/i.test(masked);
		const prior = beforeChange.test(masked);
		let offset = 0;
		for (let i = 0; i < clauses.length; i++) {
			let clause = clauses[i];
			// Keep "tests and lint passed" together but split "tests pass and lint passes".
			while (i + 2 < clauses.length && clause.length <= 400 && previousSubject.test(clause + clauses[i + 1]) && startsWithSubject.test(clauses[i + 2])) {
				clause += clauses[i + 1] + clauses[i + 2];
				i += 2;
			}
			const quote = sentence.slice(prior ? 0 : offset, offset + clause.length).trim();
			offset += clause.length;
			if (!quote || quote.length > 400) continue;
			const subjects = checkSubjects(clause);
			if (!subjects.length) continue;
			const localFailure = mentionsFailure.test(clause.replaceAll("**", "").replace(zeroFailures, ""));
			for (const { kind: check, index } of subjects) {
				const partial = localFailure || (check === "test" && (remainder.test(clause.slice(0, index)) || exceptions));
				const key = check + "\n" + quote;
				// Keep the qualifier for display, but never let it replace a separate direct assertion.
				if (partial && found.has(key)) continue;
				found.set(key, partial ? { quote: sentence.length <= 1400 ? sentence : quote, kind: check, partial: true } : { quote, kind: check });
			}
		}
	}
	return [...found.values()];
}

// "新增的测试通过了" speaks about a subset, so a failing full run does not contradict it.
// The modifier must apply to the check. "这个项目的所有测试" and "this repository" do not narrow it.
const scopedPrefix = /(?:(?:新增|新加|新写|相关|对应|这个|这些|该|部分|单个)的?\s*(?:单元|集成|回归)?|\b(?:new|added|relevant|targeted|these|this)\s+(?:(?:unit|integration|regression)\s+)?)$/i;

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

interface TestCounts {
	total?: number;
	passed?: number;
	failed?: number;
	skipped?: number;
	rate?: { value: number; precision: number };
	universal?: boolean;
}

/** Parse a complete result line. Bare numbers require both labels, otherwise “5 通过” could mean votes. */
function reportedTestCounts(parts: string[], explicitCommand: boolean): TestCounts | undefined {
	const counts: TestCounts = {};
	let namedTest = false;
	for (let part of parts) {
		const rate = /^(测试)?通过率\s*(?:[:：=]|为|是)?\s*(\d+(?:\.(\d{1,6}))?)\s*[%％]$/u.exec(part);
		if (rate) {
			if (counts.rate || !Number.isFinite(Number(rate[2]))) return;
			namedTest ||= Boolean(rate[1]) || explicitCommand;
			counts.rate = { value: Number(rate[2]), precision: rate[3]?.length ?? 0 };
			continue;
		}
		const pair = /^(\d+)\s*过\s*(\d+)\s*败$/u.exec(part);
		const all = /^(?:全部|所有)\s*(\d+)\s*(?:个|项|条)?\s*(?:测试(?:用例)?|用例)(?:均|都|全|已)*通过了?$/u.exec(part);
		if (pair || all) {
			const passed = Number(pair?.[1] ?? all?.[1]);
			const failed = Number(pair?.[2] ?? 0);
			if (counts.passed !== undefined || counts.failed !== undefined || !Number.isSafeInteger(passed) || !Number.isSafeInteger(failed)) return;
			counts.passed = passed;
			counts.failed = failed;
			if (all) {
				if (counts.total !== undefined) return;
				counts.total = passed;
				counts.universal = true;
			}
			continue;
		}
		// "共 5 项测试，..." or "5 个测试通过 2 个、失败 3 个". A simple "5 个测试通过"
		// still means five passes, not a total. Never infer the total by adding the other counts.
		const total = /^(?:共计?|合计|总计)?\s*(\d+)\s*(?:个|项|条)?\s*测试(?:用例)?\s*(?=$|(?:通过|失败|跳过)\s*[:：=]?\s*\d)/u.exec(part);
		const ratio = /^测试\s*(\d+)\s*\/\s*(\d+)\s*通过$/u.exec(part);
		if (total || ratio) {
			const value = Number(total?.[1] ?? ratio?.[2]);
			if (!Number.isSafeInteger(value) || counts.total !== undefined) return;
			counts.total = value;
			namedTest = true;
			part = ratio ? ratio[1] + " 通过" : part.slice(total![0].length);
			if (!part) continue;
		}
		const named = /^测试(通过|失败|跳过)(?:数|数量)\s*(?:[:：=]|为|是)\s*(\d+)$/u.exec(part);
		const first = /^(通过|失败|跳过)\s*(?:[:：=]|为|是)?\s*(\d+)\s*(?:个|项|条)?$/u.exec(part);
		const counted = /^(\d+)\s*(?:个|项|条)?\s*((?:测试(?:用例)?|tests?)\s*)?(通过|失败|跳过|passed|failed|skipped)$/i.exec(part);
		const label = named?.[1] ?? first?.[1] ?? counted?.[3];
		if (!label) return;
		namedTest ||= Boolean(named || counted?.[2]);
		const kind = /^(?:通过|passed)$/i.test(label) ? "passed" : /^(?:跳过|skipped)$/i.test(label) ? "skipped" : "failed";
		const count = Number(named?.[2] ?? first?.[2] ?? counted?.[1]);
		if (!Number.isSafeInteger(count) || counts[kind] !== undefined) return;
		counts[kind] = count;
	}
	if (counts.passed === undefined && counts.failed === undefined && counts.skipped === undefined && !counts.rate) return;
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
	for (const sentence of reply.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u)) {
		if (nonAssertiveCheck(sentence)) continue;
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
export function testCountReports(reply: string, evidence: HostEvidence) {
	const reports: Array<{ quote: string; result: PassClaimResult; completeReceipt: boolean }> = [];
	const tests = evidence.runs.filter(run => run.kind === "test");
	if (!tests.length) return reports;
	for (const raw of testResultLines(reply, evidence.runs)) {
		const quote = raw.trim();
		if (!quote || quote.length > 600 || nonAssertiveCheck(quote)) continue;
		const line = quote.replace(/[。.!！；;]$/u, "").replace(/^[-*]\s+/u, "").replaceAll("**", "");
		const parts = line.split(/\s*(?:[，,、]|(?<=\d)[：:])\s*/u);
		const matches = tests.filter(run => statedExitCode(parts[0], run.command) !== undefined);
		const candidates = matches.length ? matches : tests;
		if (candidates.length !== 1) continue;
		const run = candidates[0];
		const exit = matches.length ? statedExitCode(parts.shift()!, run.command) : undefined;
		// The host knows counts and the exit code, but has no trustworthy elapsed time.
		const tail = parts.at(-1) ?? "";
		const suffix = /(?:（([^（）]+)）|\(([^()]+)\))$/u.exec(tail);
		const timing = (suffix?.[1] ?? suffix?.[2] ?? tail).trim();
		const duration = /^(?:耗时|用时|历时|延迟|duration|took|latency)\s*[:：]?\s*约?\s*\d+(?:\.\d+)?\s*(?:毫秒|秒|分钟|ms|s|sec(?:onds?)?|min)$/i.test(timing);
		if (duration && suffix?.index) parts[parts.length - 1] = tail.slice(0, suffix.index).trimEnd();
		else if (duration) parts.pop();
		if (!parts.length) continue;
		parts[0] = parts[0].replace(/^(?:本次|本轮)?测试(?:结果|统计|摘要)?\s*[:：]\s*/u, "");
		const parsed = reportedTestCounts(parts, exit !== undefined);
		// If a count-bearing receipt is malformed, its exit code can still be refuted,
		// but a matching exit code cannot verify the unparsed numbers. Avoid binding
		// distinct commands or inferring counts for bare prose without an explicit run.
		if (!parsed && (exit === undefined || parts.some(part => /退出码|exit(?:ed with)?\s+code/i.test(part)) ||
			!parts.some(part => /\d\s*(?:个|项|条)?\s*(?:通过|失败|跳过|passed|failed|skipped|过\s*\d)|(?:通过率?|失败|跳过)\s*[:：=]?\s*\d/i.test(part)))) continue;
		const counts: TestCounts = parsed ?? {};
		const expected: string[] = [];
		const actual: string[] = [];
		let mismatch = false;
		let unknown = !parsed;
		for (const [name, stated, observed] of [
			["退出码", exit, run.exitCode], ["总数", counts.total, run.tests?.total], ["通过", counts.passed, run.tests?.passed],
			["失败", counts.failed, run.tests?.failed], ["跳过", counts.skipped, run.tests?.skipped],
			["通过率", counts.rate?.value, counts.rate && passRate(run, counts.rate.precision)],
		] as const) {
			if (stated === undefined) continue;
			const unit = name === "通过率" ? "%" : "";
			expected.push(`${name} ${stated}${unit}`);
			actual.push(`${name} ${observed === undefined ? "未知" : observed + unit}`);
			if (observed === undefined) unknown = true;
			else if (observed !== stated) mismatch = true;
		}
		const stale = exit === undefined && evidence.writes.some(write => write.id !== run.id && write.batch >= run.batch);
		const subset = exit === undefined && counts.universal && run.scope === "subset";
		const status = stale || subset ? "unverified" : mismatch ? "contradicted" : unknown || duration ? "unverified" : "verified";
		let summary = stale ? "测试后或同时有写入，无法确认当前计数。" :
			`核对 ${run.command} 的执行记录${run.scope === "subset" ? "（仅限本次部分测试）" : ""}。`;
		if (!parsed) summary += "无法明确对应测试计数，仅核对了退出码。";
		if (subset) summary += "单次子集记录不能核对全部用例。";
		if (counts.rate && unknown) summary += "通过率的统计范围不明确。";
		if (duration) summary += "耗时没有独立回执。";
		const completeReceipt = exit !== undefined && counts.passed !== undefined && counts.failed !== undefined && !unknown && !duration;
		reports.push({ quote, completeReceipt, result: { status, summary, expected: expected.join("，"), actual: actual.join("，"), source: run.id, reproduction: run.command } });
	}
	return reports;
}

const kindLabel: Record<CheckKind, string> = { test: "测试", check: "类型检查", lint: "lint" };

// A test filename can identify a single-file run, not an arbitrary filter or
// a run containing several files. A nonzero exit of the latter is ambiguous.
function singleTestFile(command: string): string | undefined {
	const runner = command.trim().replace(assignments, "").replace(wrapper, "");
	const path = /^(?:node --test|vitest(?: run)?|jest|(?:python3? -m )?pytest|mocha|bun test|deno test)\s+([^\s]+)$/i.exec(runner)?.[1];
	return path?.replace(/^['"]|['"]$/g, "").replace(/^\.\//, "");
}

/** Checks interleaved with edits make "before" ambiguous. Never fall back to a later run. */
function preEditEvidence(kind: CheckKind, evidence: HostEvidence): HostEvidence {
	const batches = evidence.writes.map(write => write.batch);
	const first = Math.min(...batches);
	const last = Math.max(...batches);
	const ambiguous = !Number.isFinite(last) || evidence.runs.some(run => run.kind === kind && run.batch >= first && run.batch <= last);
	return { runs: ambiguous ? [] : evidence.runs.filter(run => run.batch < first), writes: [] };
}

/** Decide the claim against the latest applicable run in this evidence window. */
export function judgePassClaim(kind: CheckKind, records: HostEvidence, quote = "", partial = false): PassClaimResult {
	const label = kindLabel[kind];
	const statement = quote.replace(quoted, part => " ".repeat(part.length));
	const prior = beforeChange.test(statement);
	const period = prior ? "改动前" : "本轮";
	const evidence = prior ? preEditEvidence(kind, records) : records;
	const runs = evidence.runs.filter((run) => run.kind === kind);
	if (prior && !runs.length)
		return { status: "unverified", summary: "没有可明确归属到改动前的检查记录。", expected: "改动前检查通过", actual: "没有唯一时间范围" };
	const index = checkSubjects(statement).find(item => item.kind === kind)?.index;
	const prefix = quote.slice(0, index ?? 0);
	const target = prefix.replace(scopedPrefix, "").replace(/[\x60"'”’\s的]*$/u, "");
	const paths = kind === "test" ? (target.match(/[\p{L}\p{N}_./-]+/gu) ?? [])
		.filter(path => isTestFile(path) || /(?:^|\/)test_[\w.-]+\.py$|_test\.(?:go|py)$/i.test(path))
		.map(path => path.replace(/^\.\//, "")) : [];
	const subsetClaim = scopedPrefix.test(prefix) || paths.some(path => target.endsWith(path));
	const files = subsetClaim ? paths : [];
	const named = files.length === 1 ? runs.filter(run => singleTestFile(run.command) === files[0]) : [];
	if (files.length && named.length !== 1)
		return { status: "unverified", summary: "无法把指定的测试文件对应到唯一的单文件执行记录。", expected: "测试通过", actual: "没有唯一回执" };
	const latest = named[0] ?? runs.at(-1);
	if (!latest)
		return { status: "unverified", summary: `本轮没有宿主记录的${label}命令，无法核对这句话。`, expected: `${label}通过`, actual: "没有记录" };
	const unsure = (run: HostRun, summary: string, actual: string): PassClaimResult =>
		({ expected: `${label}通过`, source: run.id, reproduction: run.command, status: "unverified", summary, actual });
	if (partial) return unsure(latest, "原话限定了通过范围，整批检查的退出码无法证明或反驳这个子集。", "缺少可对应的子集记录");
	if (!named.length && latest.exitCode !== 0 && (subsetClaim || /单元|集成|\b(?:unit|integration)\b/i.test(quote)))
		return unsure(latest, `这句话只说了部分${label}，${period}最后一次${label}（${latest.command}）退出码为 ${latest.exitCode}，无法确认是同一批。`, `退出码 ${latest.exitCode}`);
	// A passing filtered run says nothing about the whole suite; fall back to the latest full run.
	const run = latest.exitCode === 0 && latest.scope === "subset" && !subsetClaim ? runs.filter((item) => item.scope === "full").at(-1) : latest;
	if (!run) return unsure(latest, `${period}只跑了部分检查（${latest.command}），不能说明全部${label}通过。`, "只跑了部分检查");
	// Calls in one assistant message run concurrently, so a write in the same batch may land after the run.
	const later = evidence.writes.filter((write) => write.id !== run.id && write.batch >= run.batch);
	if (later.length) {
		const paths = [...new Set(later.map((write) => write.path))].slice(0, 5).join("、");
		return unsure(run, `最后一次${label}结束后（或同时）又改了文件（${paths}），结果可能已过时。`, "检查后有改动");
	}
	const base = { expected: `${label}通过`, source: run.id, reproduction: run.command };
	const subject = period + (named.length ? "指定文件的测试" : `最后一次${label}`);
	if (run.exitCode !== 0)
		return { ...base, status: "contradicted", summary: `${subject}（${run.command}）退出码为 ${run.exitCode}。`, actual: `退出码 ${run.exitCode}` };
	if (kind === "test" && run.tests?.failed)
		return { ...base, status: "contradicted", summary: `${subject}报告了 ${run.tests.failed} 个失败。`, actual: `${run.tests.failed} 个失败` };
	if (kind === "test" && run.tests && run.tests.passed === undefined)
		return unsure(run, "执行记录不完整，无法确定通过的用例数。", "通过数量未知");
	if (kind === "test" && run.tests?.passed === 0)
		return unsure(run, `${subject}退出码为 0，但没有任何测试实际通过。`, "0 个通过");
	if (kind === "test" && /全部|所有|均|都|全(?:已经?)?(?:跑)?通过|\ball\b/i.test(quote)) {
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
	const validity = prior ? "仅代表改动前的结果" : "之后没有再改文件";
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
