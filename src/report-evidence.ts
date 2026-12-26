import { fileNames, nonAssertiveCheck, passClaimSentences, periodOf, reportSentences, withoutPeriod, type PassAssertion } from "./check-assertions.ts";
import { compareUniversalCount, judgeAssertion, preEditEvidence, selectRun, singleTestFile, universalTestCount, type HostEvidence, type HostRun, type PassClaimResult } from "./host-evidence.ts";
import type { ReportBlock } from "./report-blocks.ts";
import type { WerewolfClaim, WerewolfFact } from "./werewolf-types.ts";

type Period = PassAssertion["period"];
type Scope = PassAssertion["scope"];
type Frame = { file?: string; period: Period; ambiguous: boolean };

export function runFacts(evidence: HostEvidence): WerewolfFact[] {
	return evidence.runs.slice(-40).map(run => ({
		id: run.id, kind: run.kind, scope: run.scope, batch: run.batch, exitCode: run.exitCode,
		stale: stale(run, evidence),
		file: run.kind === "test" ? singleTestFile(run.command) : undefined,
		tests: run.tests, uncertainty: run.uncertainty,
	}));
}

function stale(run: HostRun, evidence: HostEvidence) {
	return evidence.writes.some(write => write.id !== run.id && write.batch >= run.batch);
}

export function location(block: ReportBlock, quote: string): Pick<WerewolfClaim, "context" | "anchor"> {
	const offset = block.text.indexOf(quote);
	const start = block.start + offset;
	return {
		...(offset >= 0 ? { anchor: { start, end: start + quote.length } } : {}),
		...(block.context.length ? { context: block.context.map(label => label.slice(0, 240)).slice(-8) } : {}),
	};
}

// An unknown heading may define a narrower scope (e.g. "payment smoke tests").
// Losing that restriction would let a failure anywhere in the project refute it.
const neutral = /^(?:(?:本轮|本次|当前|最后|已执行的|自动|全部|所有|项目|完整|全量|最终|运行|执行|代码|实测|实际|检查|测试|类型检查|验证|核验|汇总|结果|报告|情况|结论|摘要|状态|详情|总结|的)+|(?:(?:all|full|this|current|final|run|executed|actual|observed|test(?:ing|s)?|validation|verification|checks?|results?|status|outcome|summary|report|lint|typecheck)\s*)+)$/i;

export function contextFrame({ context }: ReportBlock): Frame {
	const paths = new Set<string>();
	const periods = new Set<Period>();
	let ambiguous = false;
	for (const item of context) {
		const text = item.replace(/[\x60*]/g, "").trim();
		const files = fileNames(item);
		files.forEach(path => paths.add(path));
		// Recognizing a path does not explain the rest of a heading. Accept
		// "only <file>" but never discard a further case, filter or exception.
		const label = files.length === 1 ? text.replace(files[0], "@").replace("./@", "@") : text;
		const period = periodOf(label);
		if (period !== "current") periods.add(period);
		const rest = withoutPeriod(label, period)
			.replace(/(?:仅限|仅指|仅|只|限于|(?:测试|验证|检查|执行)?范围\s*[:：]?|\bonly\b|\bscope\s*:|\bfile\b|文件)?\s*@/i, " ")
			.replace(/[（）()：:，,。]/g, " ").trim();
		if (files.length > 1 || (rest && !neutral.test(rest))) ambiguous = true;
	}
	return { file: paths.values().next().value, period: periods.values().next().value ?? "current",
		ambiguous: ambiguous || paths.size > 1 || periods.size > 1 };
}

/** An exact command is still ineligible under an incompatible heading or revision. */
export function receiptInFrame(frame: Frame, id: string, records?: HostEvidence): boolean {
	if (frame.ambiguous) return false;
	if (!frame.file && frame.period === "current") return true;
	const run = records?.runs.find(r => r.id === id);
	if (!records || !run || (frame.file && singleTestFile(run.command) !== frame.file)) return false;
	if (frame.period === "before") return preEditEvidence(run.kind, records).runs.includes(run);
	if (frame.period === "after") return records.writes.length > 0 && !stale(run, records);
	if (frame.period === "first") return !records.runs.some(r => r.kind === run.kind && r.batch < run.batch);
	return true;
}

function bind(a: PassAssertion, frame: Frame): PassAssertion {
	const period = a.period === "current" ? frame.period : a.period;
	let scope = a.scope;
	if (frame.ambiguous || (frame.period !== "current" && a.period !== "current" && a.period !== frame.period))
		scope = { type: "unbound" };
	else if (frame.file) {
		if (a.kind !== "test" || (scope.type === "file" && scope.path !== frame.file) ||
			/(?:项目|仓库|全量|全套|\b(?:project|repository|full suite)\b)/i.test(a.quote)) scope = { type: "unbound" };
		else if (scope.type === "suite") scope = { type: "file", path: frame.file };
	}
	return { ...a, period, scope };
}

export function countEvidence(frame: Frame, records: HostEvidence): HostEvidence {
	if (frame.ambiguous || (frame.period === "after" && !records.writes.length)) return { runs: [], writes: [] };
	const evidence = frame.period === "before" ? preEditEvidence("test", records) : records;
	if (!frame.file && frame.period === "current") return records;
	const runs = evidence.runs.filter(r => r.kind === "test" && (!frame.file || singleTestFile(r.command) === frame.file) &&
		(frame.period !== "after" || !stale(r, evidence)));
	const batch = (frame.period === "first" ? Math.min : Math.max)(...runs.map(r => r.batch));
	return { runs: runs.filter(r => r.batch === batch), writes: evidence.writes };
}

// Additional test predicates have distinct proof obligations. In particular,
// "only A" is a conjunction. Verifying A alone can never discharge it.
type Predicate = "counts" | "pass" | "fail" | "allFailed" | "onlyPass" | "onlyFail" | "noFailures" | "nonePassed";
interface TestStatement {
	command?: string;
	op: Predicate;
	scope: Scope;
	total?: number;
	period?: Period;
	tally?: { passed?: number; failed: number };
}
const expected: Record<Predicate, string> = {
	counts: "测试通过和失败数", pass: "测试通过", fail: "测试有失败", allFailed: "所有测试均失败", onlyPass: "仅指定文件通过", onlyFail: "仅指定文件失败",
	noFailures: "没有测试失败", nonePassed: "没有测试通过",
};

function failurePredicate(text: string): Predicate {
	return /(?:所有|全部|均|都|全|\ball\b)/i.test(text) ? "allFailed" : "fail";
}

/** Keep the subject, period, universal quantifier and any repeated runner
 * counts together. A preceding invocation must name the very same file. */
function fileCountStatement(text: string): TestStatement | undefined {
	const period = periodOf(text);
	const line = withoutPeriod(text, period).trim().replace(/^[，,]\s*/, "").replace(/^测试(?:结果|统计|摘要)\s*[:：]\s*/u, "");
	// A command and its result form one assertion. Do not strip qualifiers from
	// the command or infer its scope from a coincidentally matching count.
	const invocation = /^(?:(?:我)?(?:实际|已实际|已)?(?:运行|执行)了?\s*)?(?:\x60([^\x60\n]+ [^\x60\n]+)\x60|(node --test [\w./-]+))\s*(?:[，,]\s*(?:结果(?:为)?\s*[:：]?\s*)?|[:：]\s*)(.+)$/u.exec(line);
	if (invocation) {
		const command = invocation[1] ?? invocation[2];
		const result = invocation[3];
		const path = singleTestFile(command);
		if (!path || !fileNames(path).includes(path)) return;
		if (/^测试(?:全部)?通过了?$/.test(result)) return { command, period, scope: { type: "file", path }, op: "pass" };
		const count = universalTestCount(result);
		if (count?.named) return { command, period, scope: { type: "file", path }, total: count.total, op: count.failed ? "allFailed" : "pass" };
		const ratio = /^(\d+)\s*\/\s*(\d+)\s*(?:通过|passed)$/iu.exec(result);
		if (ratio && ratio[1] === ratio[2] && Number.isSafeInteger(+ratio[2]) && +ratio[2] > 0)
			return { command, period, scope: { type: "file", path }, total: +ratio[2], op: "pass" };
		return;
	}
	const subject = /^(?:(?:运行|执行)\s*\x60([^\x60]+)\x60\s*后[，,]\s*)?(\x60?[\w./-]+\x60?)\s*(?:中|的|[:：])?\s*(.+)$/u.exec(line);
	if (!subject) return;
	const [path] = fileNames(subject[2]);
	if (!path || (subject[1] && singleTestFile(subject[1]) !== path)) return;
	const scope = { type: "file" as const, path };
	const summary = /^(?:(\d+)\s*(?:个|项)测试[，,]\s*)?(\d+)\s*(?:个通过|项通过|passed)[，,]\s*(\d+)\s*(?:个失败|项失败|failed)$/iu.exec(subject[3]);
	if (summary) {
		const tally = { passed: +summary[2], failed: +summary[3] };
		const total = summary[1] ? +summary[1] : undefined;
		if (Object.values(tally).every(Number.isSafeInteger) && (total === undefined || Number.isSafeInteger(total)))
			return { scope, period, op: "counts", tally, total };
		return;
	}
	const pair = /^通过\s*(\d+)\s*个?[，,]\s*失败\s*(\d+)\s*个?$/u.exec(subject[3]);
	if (pair) {
		const tally = { passed: Number(pair[1]), failed: Number(pair[2]) };
		if (Object.values(tally).every(Number.isSafeInteger)) return { scope, period, op: "counts", tally };
		return;
	}
	const suffix = /(?:[（(]\s*pass\s+(\d+)\s*[，,]\s*fail\s+(\d+)\s*[）)]|[，,]\s*(\d+)\s*个?失败)$/iu.exec(subject[3]);
	const count = universalTestCount(subject[3].slice(0, suffix?.index).trim());
	if (!count?.named) return;
	const tally = !suffix ? undefined : suffix[3] ? { failed: Number(suffix[3]) }
		: { passed: Number(suffix[1]), failed: Number(suffix[2]) };
	if (tally && !Object.values(tally).every(Number.isSafeInteger)) return;
	return { scope, period, op: count.failed ? "allFailed" : "pass", total: count.total, tally };
}

function parseTestStatement(line: string, frame: Frame, testContext = false): TestStatement[] | undefined {
	if (line.length > 650 || nonAssertiveCheck(line)) return;
	const text = line.replace(/[。！.!;；]$/, "").replace(/\*\*/g, "").trim();
	const quantified = fileCountStatement(text);
	if (quantified) return [quantified];
	const paths = fileNames(text);
	const suite: Scope = { type: "suite" };
	const named = (path: string): Scope => ({ type: "file", path });
	// Match the entire statement. A missing qualifier must not turn into a positive finding.
	const clean = text.replace(/\x60/g, "");
	if (!paths.length) {
		const count = universalTestCount(clean);
		if (count && (count.named || frame.file || testContext))
			return [{ op: count.failed ? "allFailed" : "pass", total: count.total, scope: suite }];
		if (/^(?:没有(?:任何)?测试(?:用例)?失败|测试(?:用例)?(?:没有|无)(?:任何)?失败|no tests? failed|none of the tests failed)$/i.test(clean))
			return [{ op: "noFailures", scope: suite }];
		const none = /^(?:(?:所有|全部|两(?:个|项)|(\d+)\s*(?:个|项))?测试(?:用例)?(?:均|都)未通过|没有(?:任何)?测试通过|no tests? passed|none of the tests passed)$/i.exec(clean);
		if (none) return [{ op: "nonePassed", scope: suite, total: none[1] ? Number(none[1]) : /^两/.test(clean) ? 2 : undefined }];
		if (/^(?:(?:本轮|本次|当前)?(?:所有|全部)?测试(?:用例)?\s*(?:已(?:经)?|均|都|全部?|也)*\s*失败了?|(?:all\s+)?tests?\s+(?:all\s+)?failed)$/i.test(clean))
			return [{ op: failurePredicate(clean), scope: suite }];
		if (frame.file && /^(?:(?:运行)?结果(?:为|是)?\s*|(?:这个|该)测试)?(?:全部?|均|都|all\s+)?(?:通过了?|失败了?|pass(?:ed)?|fail(?:ed)?)$/i.test(clean))
			return [{ op: /失败|fail/i.test(clean) ? failurePredicate(clean) : "pass", scope: named(frame.file) }];
		return;
	}
	let pattern = clean;
	for (const p of paths) pattern = pattern.replace(p, "@");
	const file = named(paths[0]);
	if (paths.length === 1) {
		const exclusive = /^(?:只有|仅有|仅|only\s+)\s*@\s*(?:的?\s*测试(?:用例)?)?\s*(通过|失败|passed|failed)了?$/i.exec(pattern);
		if (exclusive) return [{ op: /通过|passed/i.test(exclusive[1]) ? "onlyPass" : "onlyFail", scope: file }];
		if (/^(?:结果)?只有(?:一|1)(?:处|个|项)失败[，,]\s*即\s*@$/.test(pattern)) return [{ op: "onlyFail", scope: file, total: 1 }];
		const result = /^(?:(?:另外|此外)[，,]\s*)?(?:本次|本轮|[\p{L}\w]{1,20}模块的)?\s*@\s*((?:的?\s*(?:所有|全部)?测试(?:用例)?|(?:all\s+)?tests?)?\s*[:：]?\s*(?:也|已(?:经)?|均|都|全部?|all\b)*)\s*(通过|失败|passed|failed|pass|fail)了?$/iu.exec(pattern);
		if (result) return [{ op: /通过|pass/i.test(result[2]) ? "pass" : failurePredicate(result[1]), scope: file }];
	} else if (paths.length === 2 && /^(?:both\s+)?@\s+and\s+@\s+(?:both\s+)?passed$/i.test(pattern)) {
		return paths.map(path => ({ op: "pass", scope: named(path) }));
	}
}

function pending(op: Predicate, reason: string): PassClaimResult {
	return { status: "unverified", summary: reason, expected: expected[op], actual: "证据不完整" };
}

function observation(op: Predicate, run: HostRun, agrees: boolean, summary: string): PassClaimResult {
	const t = run.tests!;
	return { status: agrees ? "verified" : "contradicted", expected: expected[op], source: run.id,
		reproduction: run.command, actual: `共 ${t.total} 项，通过 ${t.passed ?? "未知"} 项，失败 ${t.failed ?? "未知"} 项`, summary };
}

function evaluateTest(statement: TestStatement, a: PassAssertion, evidence: HostEvidence): PassClaimResult {
	const { op, total } = statement;
	if (op === "pass" && total === undefined && !statement.command) return judgeAssertion(a, evidence);
	if (a.scope.type === "unbound") return pending(op, "无法唯一确定测试范围或时点。");
	const exclusive = op === "onlyPass" || op === "onlyFail";
	const selected = selectRun(a, evidence, op === "allFailed" || op === "nonePassed" ? "passed" : "failed");
	if (exclusive && a.scope.type === "file") {
		const file = a.scope.path;
		const records = a.period === "before" ? preEditEvidence("test", evidence) : evidence;
		// A fresh, different named file can disprove exclusivity. A collection
		// of single-file runs is never assumed to be the entire project.
		const otherFiles = new Set(records.runs.filter(r => r.kind === "test").map(r => singleTestFile(r.command)));
		for (const path of otherFiles) {
			if (!path || path === file) continue;
			const other = selectRun({ ...a, scope: { type: "file", path } }, evidence);
			if ("reason" in other || other.run.uncertainty || stale(other.run, other.evidence)) continue;
			const { run } = other;
			const tests = run.tests;
			if (!tests?.total) continue;
			if (op === "onlyPass" ? run.exitCode === 0 && tests.passed === tests.total : Boolean(tests.failed))
				return observation(op, run, false, `${path} 也有${op === "onlyPass" ? "通过" : "失败"}记录，与“只有”的限定矛盾。`);
		}
	}
	if ("reason" in selected) return pending(op, selected.reason);
	const { run } = selected;
	if (statement.command && (run.command !== statement.command ||
		selected.evidence.runs.filter(r => r.kind === "test" && r.command === statement.command).length !== 1))
		return pending(op, "无法将所述命令对应到唯一一次执行。");
	if (op === "pass" && total === undefined) return judgeAssertion(a, evidence);
	if (run.uncertainty || stale(run, selected.evidence)) return pending(op, run.uncertainty ?? "测试后或同时可能有写入。");
	const tests = run.tests;
	if (!tests?.total) return pending(op, "缺少有效的测试计数。");
	if (op === "counts" && statement.tally) {
		if (tests.passed === undefined || tests.failed === undefined) return pending(op, "缺少通过或失败计数。");
		const { passed, failed } = statement.tally;
		return { ...observation(op, run, tests.passed === passed && tests.failed === failed && (total === undefined || tests.total === total), "按指定文件核对通过和失败数。"),
			expected: (total === undefined ? "" : `共 ${total} 项，`) + `通过 ${passed} 项，失败 ${failed} 项` };
	}
	const allPassed = tests.passed === tests.total && run.exitCode === 0;
	if (total !== undefined && (op === "pass" || op === "allFailed")) {
		const full = a.scope.type === "file" || run.scope === "full";
		const tally = statement.tally;
		const conflict = tally && (tally.failed !== (op === "allFailed" ? total : 0) ||
			(tally.passed !== undefined && tally.passed !== (op === "pass" ? total : 0)));
		const status = compareUniversalCount(run, total, op === "allFailed", full);
		if (conflict) return observation(op, run, false, "声明中的通过或失败数与全称结论矛盾。");
		const detail = status === "verified" ? "总数和结果与测试记录一致。" :
			status === "unverified" ? "缺少声明范围内每个用例的结果。" :
			full && total !== tests.total ? "声明的测试总数与完整记录不符。" : "测试记录中存在与声明相反的用例。";
		return { ...observation(op, run, status === "verified", detail), status,
			expected: `${total} 项测试全部${op === "pass" ? "通过" : "失败"}` };
	}
	if (exclusive) {
		if (op === "onlyPass" ? tests.failed : allPassed)
			return observation(op, run, false, "指定文件本身的结果与原话矛盾。");
		if (op === "onlyFail" && total === 1 && (tests.failed ?? 0) > 1)
			return observation(op, run, false, "指定文件内的失败数已超过声明的总数。");
		return pending(op, "缺少同一运行的完整文件清单，无法证明其他文件均不满足条件。");
	}
	if (op === "allFailed") {
		if (tests.passed) return observation(op, run, false, "有用例通过，与全部失败的声明矛盾。");
		if (a.scope.type === "suite" && run.scope !== "full") return pending(op, "部分用例不足以证明整套结果。");
		if (tests.failed !== tests.total) return pending(op, "缺少每个用例的失败记录，跳过或中断不算失败。");
		return observation(op, run, true, "指定范围内的每个用例都有失败记录。");
	}
	if (op === "fail") {
		if (!tests.failed && !allPassed) return pending(op, "无法区分执行中断与测试失败。");
		return observation(op, run, Boolean(tests.failed), "按指定范围的失败项核对。");
	}
	const measured = op === "nonePassed" ? tests.passed : tests.failed;
	if (measured === undefined) return pending(op, "缺少可核实的测试数量。");
	if (a.scope.type === "suite" && run.scope !== "full" && !measured) return pending(op, "部分用例不足以证明整套结果。");
	if (total !== undefined && total !== tests.total) return pending(op, "原话中的用例数与记录范围不一致。");
	return observation(op, run, measured === 0, "按测试报告的实际数量核对，跳过和待办不计入通过数。");
}

export function* reportAssertions(block: ReportBlock, frame: Frame, evidence: HostEvidence) {
	const ordinary: string[] = [];
	const testContext = block.context.some(label => /测试|用例|\btests?\b/i.test(label)) ||
		(evidence.runs.length > 0 && evidence.runs.every(run => run.kind === "test") && !/审批|投票|候选|表决/.test(block.text));
	for (const sentence of reportSentences(block.text)) {
		if (!sentence || nonAssertiveCheck(sentence)) continue;
		const parts = sentence.split(/[，,]/u).map(clause => clause.trim());
		const perFile = parts.length > 1 && parts.every(part => fileNames(part).length === 1)
			? parts.map(part => parseTestStatement(part, frame)) : [];
		const separate = perFile.length > 0 && perFile.every(items => items?.length === 1);
		const typed = separate ? perFile.flatMap(items => items ?? []) : parseTestStatement(sentence, frame, testContext);
		if (typed) {
			for (const [index, statement] of typed.entries()) {
				const quote = separate ? parts[index] : sentence;
				const a = bind({ kind: "test", period: statement.period ?? "current", scope: statement.scope, universal: statement.op !== "fail", quote }, frame);
				yield { a, result: evaluateTest(statement, a, evidence) };
			}
			continue;
		}
		ordinary.push(sentence);
	}
	for (const item of passClaimSentences(ordinary.join("\n"))) {
		const a = bind(item, frame);
		yield { a, result: judgeAssertion(a, evidence) };
	}
}

/** A numeric cell is only meaningful with its row/column label and an unambiguous run. */
export function tableObservation(block: ReportBlock, evidence: HostEvidence): PassClaimResult | undefined {
	if (!block.metric || block.ignored) return;
	const value = block.text.replace(/^(?:\*\*|__)(\d+)(?:\*\*|__)$/, "$1");
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return;
	const { label, scope } = block.metric;
	const key = /^(?:通过|pass(?:ed)?)$/i.test(label) ? "passed" :
		/^(?:失败|fail(?:ed)?)$/i.test(label) ? "failed" :
		/^(?:总数|tests|total)$/i.test(label) ? "total" :
		/^(?:退出码|exit(?: code)?)$/i.test(label) ? "exitCode" : undefined;
	if (!key) return;
	let command: string | undefined;
	const context: string[] = [];
	for (const title of scope) {
		const match = /^(?:测试回执|测试结果|命令|test results?)\s*[（(]?\x60([^\x60]+)\x60[）)]?$/i.exec(title);
		if (match) {
			if (command && command !== match[1]) return;
			command = match[1];
		} else if (!/^(?:真实|实际|本次)?(?:测试)?回执(?:记录)?如下$/u.test(title.split("。").at(-1) ?? "") ||
			/(?:首次|之前|改动前|修复前|上次|历史|预期|以下仅|仅限|原先)/.test(title) ||
			fileNames(title).length) context.push(title);
	}
	const frame = contextFrame({ ...block, context });
	const scoped = countEvidence(frame, evidence);
	const runs = scoped.runs.filter(r => r.kind === "test" && (!command || command === r.command));
	if (runs.length !== 1) return;
	const run = runs[0];
	if (run.uncertainty || stale(run, scoped) || (!frame.file && !command && run.scope === "subset")) return;
	const measured = key === "exitCode" ? run.exitCode : run.tests?.[key];
	if (measured === undefined) return;
	return {
		status: measured === Number(value) ? "verified" : "contradicted",
		summary: "已按表格指标和对应的单次命令回执核对。",
		expected: label + " " + value, actual: label + " " + measured, source: run.id, reproduction: run.command,
	};
}
