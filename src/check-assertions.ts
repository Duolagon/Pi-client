import { isTestFile } from "./grail-judge.ts";
import type { CheckKind } from "./host-evidence.ts";

// "测试全部通过", "all tests pass", "类型检查通过", "lint passes" and close variants.
const passClaims: { kind: CheckKind; pattern: RegExp }[] = [
	{ kind: "test", pattern: /(?:(?:单元|集成|全部|所有)?测试(?:用例)?(?:已经?|均|都|全部|全|也)*(?:跑)?通过|(?:all\s+)?(?:unit\s+)?tests?\s+(?:now\s+|all\s+|still\s+)*(?:pass(?:es|ed|ing)?|are\s+(?:passing|green)|succeed(?:ed|s)?)\b)/i },
	{ kind: "check", pattern: /(?:类型检查\s*(?:已经?|也|都|均|全部)*\s*通过|(?:tsc|typecheck|type[-\s]?check(?:ing)?)\s+(?:now\s+|also\s+)*(?:pass(?:es|ed)?|is\s+clean|succeed(?:ed|s)?)\b)/i },
	{ kind: "lint", pattern: /(?:lint\s*(?:检查)?\s*(?:已经?|也|都|均|全部)*\s*通过|\blint(?:ing)?\s+(?:now\s+|also\s+)*(?:pass(?:es|ed)?|is\s+clean|succeed(?:ed|s)?)\b)/i },
];
const hedged = /(?:并非|非所有|没有|没|未|不|无法|尚未|还未|应该|应当|可能|也许|预计|如果|假设|只要|直到|让|使|确保|需要|\b(?:not|cannot|no|if|should|may|might|once|until|make|ensure|expect(?:ed)?|would)\b)/i;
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
	if (explicitFilePass(sentence)) return "test";
	for (const { kind, pattern } of passClaims) {
		const match = pattern.exec(text);
		if (!match) continue;
		// Only the clause that carries the claim counts: "修了未处理的异常，测试全部通过" is still a plain claim.
		const before = text.slice(0, match.index + match[0].length).split(/[，,：:]/u).at(-1) ?? "";
		if (hedged.test(before) || /n[’']t\b/i.test(before)) return undefined;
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
	if (!match) return explicitFilePass(clause) ? [{ kind, index: clause.indexOf("通过") }] : [];
	const subjects = [{ kind, index: match.index }];
	let prefix = clause.slice(0, match.index);
	for (let prior = previousSubject.exec(prefix); prior; prior = previousSubject.exec(prefix)) {
		const check = /测试|tests?/i.test(prior[1]) ? "test" : /lint/i.test(prior[1]) ? "lint" : "check";
		if (!subjects.some(s => s.kind === check)) subjects.unshift({ kind: check, index: prior.index });
		prefix = prefix.slice(0, prior.index);
	}
	return subjects;
}

/** Only a positive identification can bind a test run. Unsupported qualifiers
 * never default to the full suite or the last file that happened to run. */
type AssertionScope = { type: "suite" } | { type: "file"; path: string } | { type: "unbound" };
export interface PassAssertion {
	quote: string;
	kind: CheckKind;
	period: "current" | "before" | "first" | "after";
	scope: AssertionScope;
	universal: boolean;
	partial?: true;
}

const change = "(?:改动|修改|更改|变更|更新|修复|修正|调整|编辑|补丁)(?:之)?";
const boundary = "(?=$|[\\s，,：:。；;]|的|所有|全部|测试|类型检查|单元|集成|lint|tsc|有|出现)";
const periods = {
	before: new RegExp(change + "前" + boundary + "|\\bbefore (?:the |this )?(?:change|fix|patch|edit)s?\\b", "i"),
	after: new RegExp(change + "后" + boundary + "|\\bafter (?:the |this )?(?:change|fix|patch|edit)s?\\b", "i"),
	first: /第一次|首次|最初|最开始|一开始|\binitially\b|\bon the first run\b/i,
	current: /现在|目前|当前|本轮|本次|\bnow\b/i,
};

export function periodOf(text: string): PassAssertion["period"] {
	for (const key of Object.keys(periods) as PassAssertion["period"][]) if (periods[key].test(text)) return key;
	return "current";
}

/** Remove only the recognized time reference, leaving all other scope constraints intact. */
export function withoutPeriod(text: string, period: PassAssertion["period"]): string {
	return text.replace(periods[period], "");
}

export function fileNames(text: string): string[] {
	const names = text.match(/[\p{L}\p{N}_./-]+/gu) ?? [];
	return names.filter(path => isTestFile(path) || /(?:^|\/)test_[\w.-]+\.py$|_test\.(?:go|py)$/i.test(path))
		.map(path => path.replace(/^\.\//, ""));
}

function explicitFilePass(text: string) {
	return /^(?:\x60[\w./-]+\x60|[\w./-]+)\s*(?:已经?|也|都|均)*通过了?[。.!！]?$/u.test(text.trim()) && fileNames(text).length === 1;
}

// Segment by the original offsets. Quoted prose is opaque even when the
// quotation contains a sentence break. Preserve headings that scope a result.
export function* reportSentences(reply: string) {
	const masked = reply.replace(quoted, part => " ".repeat(part.length));
	let start = 0;
	for (const end of masked.matchAll(/[。！？!?；;]|\.(?=\s|$)|\n/gu)) {
		if (end[0] === "\n" && /[:：]$/.test(reply.slice(start, end.index).trimEnd())) continue;
		const next = end.index + 1;
		yield reply.slice(start, next).trim();
		start = next;
	}
	if (start < reply.length) yield reply.slice(start).trim();
}

/** A new revision opens a distinct window even inside a compound sentence. */
function* verificationWindows(reply: string) {
	for (const raw of reportSentences(reply)) {
		if (!raw || nonAssertiveCheck(raw)) continue;
		const masked = raw.replace(quoted, part => " ".repeat(part.length));
		let start = 0;
		for (const match of masked.matchAll(/[，,]([^，,]+)/gu)) {
			if (!Object.values(periods).some(pattern => pattern.test(match[1]))) continue;
			yield raw.slice(start, match.index).trim();
			start = match.index + 1;
		}
		yield raw.slice(start).trim();
	}
}

const exceptions = /除(?:了)?[^，,。]{1,100}(?:之外|以外|外)|\b(?:except(?: for)?|apart from|excluding)\b|[1-9]\d*\s*(?:个|项|条)?\s*(?:失败|failed)/i;
const mentionsFailure = /失败|报错|挂了|\b(?:fail(?:s|ed|ing|ure)?|errors?|broken)\b/i;
const zeroFailures = /(?<![\d.])0+\s*(?:个|项|条)?\s*(?:失败|failed\b)|失败\s*[:：=]?\s*0+(?![\d.])/gi;
const universal = /全部|所有|均|都|全(?:已经?)?(?:跑)?通过|\ball\b/i;
const adverb = /^(?:(?:该|这个|本)?(?:项目|仓库)(?:的)?|(?:全部|所有|全部的|全量|全套|且|以及|还|并且|也|本次|本轮|当前|目前|现在)|the\b|all\b|now\b|[\s，,：:*#-])*$/iu;
const predicateEnd = /^(?:了|啦|了呢|\s|[。.!！*；;]|now\b|[（(]\s*[）)])*$/iu;

// Keep unknown adjacent phrases in the assertion. A comma alone cannot
// turn “For component A, tests passed” into a suite-wide assertion.
function independent(text: string) {
	const part = text.trim().replace(/^(?:[，,、]|并且|同时|\band\b)\s*|\s*[，,、。.!！;；]$/giu, "");
	if (!part || !part.replace(zeroFailures, "").replaceAll("**", "").trim()) return true;
	return passClaims.some(item => item.pattern.test(part)) ||
		/^(?:按要求)?(?:已(?:经)?)?(?:修好|修复|修改|解决|完成|更新|修了|结果符合预期)/u.test(part) ||
		/(?:退出码|exit(?:ed with)?\s+code)\s*(?:是|为|[:：=])?\s*\d+$/i.test(part);
}

// Only distribute an explicit universal assertion over an exact conjunction.
// “A 或 B” and “A 中的一部分” do not assert that A and B both passed.
function fileList(prefix: string, paths: string[]): boolean {
	let rest = prefix.replaceAll("\x60", "").trim();
	for (let i = 0; i < paths.length; i++) {
		if (i) {
			const join = /^(?:[、，,]|和|与|及|以及|&|and\b)\s*/i.exec(rest);
			if (!join) return false;
			rest = rest.slice(join[0].length);
		}
		rest = rest.replace(/^\.\//, "");
		if (!rest.startsWith(paths[i])) return false;
		rest = rest.slice(paths[i].length).trimStart();
	}
	return /^(?:这些文件)?的?$/.test(rest) || (paths.length === 2 && /^这两个文件的?$/.test(rest));
}

function assertionScope(
	kind: CheckKind, clause: string, start: number, context: string, period: PassAssertion["period"], partial: boolean,
): AssertionScope | { type: "files"; paths: string[] } {
	if (partial) return { type: "unbound" };
	const matcher = passClaims.find(item => item.kind === kind)!;
	const assertion = matcher.pattern.exec(clause);
	const files = kind === "test" ? fileNames(context + clause) : [];
	// Restrict both sides of the subject. A qualifier in "Tests passed
	// for component A" is as significant as the one in "A tests passed".
	const tail = clause.slice(assertion ? assertion.index + assertion[0].length : start + "通过".length)
		.replace(zeroFailures, "").replaceAll("**", "");
	if (assertion && !predicateEnd.test(tail)) return { type: "unbound" };
	// A completed action joined to a new assertion is not a scope modifier.
	const prefix = (context + clause.slice(0, start)).replace(periods[period], "").replace(/^\s*的/, "")
		.replace(/^(?:(?:修复|解决|修改|新增).+后|.+(?:修完|完成|解决)且)/u, "");
	if (files.length) {
		if (files.length > 1) {
			return universal.test(clause) && fileList(prefix, files)
				? { type: "files", paths: files } : { type: "unbound" };
		}
		if (!context && explicitFilePass(clause)) return { type: "file", path: files[0] };
		const rest = prefix.replace(files[0], "").replaceAll("\x60", "")
			.replace(/(?:就|关于|而言|这个|这些|该|的|[\s，,：:*])/g, "");
		if (rest) return { type: "unbound" };
		return { type: "file", path: files[0] };
	}
	if (kind === "test" && /单元|集成|\b(?:unit|integration)\b/i.test(clause)) return { type: "unbound" };
	if (!adverb.test(prefix)) return { type: "unbound" };
	return { type: "suite" };
}

export function passClaimSentences(reply: string): PassAssertion[] {
	const found = new Map<string, PassAssertion>();
	for (const sentence of verificationWindows(reply)) {
		if (!sentence || /^(?:上轮|之前|此前)/u.test(sentence)) continue;
		const masked = sentence.replace(quoted, part => " ".repeat(part.length));
		const period = periodOf(masked);
		const clauses = masked.split(/([，,、]|并且|同时|\band\b)/iu);
		let offset = 0;
		let contextStart = 0;
		for (let i = 0; i < clauses.length; i++) {
			let part = clauses[i];
			while (i + 2 < clauses.length && part.length <= 400 && previousSubject.test(part + clauses[i + 1]) && startsWithSubject.test(clauses[i + 2])) {
				part += clauses[i + 1] + clauses[i + 2];
				i += 2;
			}
			const clause = sentence.slice(offset, offset + part.length).trim();
			const before = sentence.slice(contextStart, offset);
			offset += part.length;
			if (!clause || clause.length > 400) continue;
			const subjects = checkSubjects(clause);
			if (!subjects.length) continue;
			const context = independent(before) ? "" : before;
			const localFailure = mentionsFailure.test(part.replaceAll("**", "").replace(zeroFailures, ""));
			const after = masked.slice(offset);
			for (const { kind } of subjects) {
				const restricted = !independent(after) || (kind === "test" && exceptions.test(masked));
				// In “a.test.ts 的测试和 lint 都通过”, the file belongs only to the first subject.
				const sharedFile = subjects[0].kind === "test" && kind !== "test" && fileNames(clause).length === 1;
				const scope = assertionScope(kind, clause, sharedFile ? 0 : subjects[0].index, context, period, localFailure || restricted);
				const partial = scope.type === "unbound";
				const original = sentence.slice(period !== "current" ? 0 : context ? contextStart : offset - part.length, offset).trim();
				const quote = partial && sentence.length <= 1400 ? sentence : original;
				const targets = scope.type === "files" ? scope.paths.map(path => ({ type: "file" as const, path })) : [scope];
				for (const target of targets) {
					const key = kind + "\n" + original + "\n" + (target.type === "file" ? target.path : "");
					if (partial && found.has(key)) continue;
					found.set(key, { quote, kind, period, scope: target, universal: universal.test(clause), ...(partial ? { partial: true } : {}) });
				}
			}
			contextStart = offset;
		}
	}
	return [...found.values()];
}
