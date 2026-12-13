import type { GrailChallenge, GrailCheckRun, GrailObjectiveResult, GrailComparisonResult, GrailCriterion, GrailFinding } from "./shared.ts";

/** The alternatives belong to one dimension only. A free-standing boolean carries no evidence. */
export const observations: Record<GrailCriterion, readonly [string, string]> = {
	requirement: ["implemented", "requirement_failed"],
	broken: ["compatible", "regression"],
	missing: ["covered", "omission"],
	cut: ["root_fixed", "symptom_only"],
	hardSpots: ["risks_tested", "untested_risk"],
	edge: ["simplified", "added_complexity"],
	removable: ["necessary", "redundancy"],
	flawless: ["clean", "quality_issue"],
	beyond: ["deeper_fix", "basic_fix"],
	lessCode: ["no_better_found", "alternative"],
};

function object(x: unknown): Record<string, unknown> {
	return x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
}
function explanation(value: unknown) {
	return typeof value === "string" && value.trim().length >= 4 && value.length <= 2000 ? value.trim() : "";
}

export function readCoverage(raw: unknown, size: number): GrailComparisonResult["coverage"] {
	if (!size || !Array.isArray(raw) || raw.length !== size) return;
	const entries: NonNullable<GrailComparisonResult["coverage"]> = [];
	for (const item of raw) {
		const { request, assessment, supersededBy } = object(item);
		if (typeof request !== "number" || !Number.isInteger(request) || request < 1 || request > size ||
			entries.some(r => r.request === request) || !explanation(assessment)) return;
		if (supersededBy !== undefined && (typeof supersededBy !== "number" ||
			!Number.isInteger(supersededBy) || supersededBy <= request || supersededBy > size)) return;
		entries.push({ request, assessment: explanation(assessment), ...(typeof supersededBy === "number" && { supersededBy }) });
	}
	return entries.sort((a, b) => a.request - b.request);
}

export function readObservation(record: Record<string, unknown>, criterion: GrailCriterion,
	coverage: GrailComparisonResult["coverage"]): Omit<GrailFinding, "citations" | "criterion"> {
	const [positive, negative] = observations[criterion];
	const observation = typeof record.observation === "string" ? record.observation : "";
	const pass = observation === positive;
	const note = explanation(record.note);
	const finding: Omit<GrailFinding, "citations" | "criterion"> = { observation, pass, note };
	const unknown = (uncertain: string) => ({ ...finding, uncertain });
	if (!note || (!pass && observation !== negative) || record.pass !== undefined)
		return unknown("缺少对应维度的观察结论或存在额外判定标记。");
	if ((record.witness && (pass || !["requirement", "broken", "missing"].includes(criterion))) ||
		(record.alternative && observation !== "alternative")) return unknown("评审所附证据与结论类型冲突。");
	if (!pass && ["requirement", "broken", "missing"].includes(criterion)) {
		const { request, expectation, observed } = object(record.witness);
		if (typeof request !== "number" || !coverage?.some(item => item.request === request && !item.supersededBy) ||
			!explanation(expectation) || !explanation(observed) || explanation(expectation) === explanation(observed))
			return unknown("没有可对应到有效需求的预期和实际差异。");
		finding.witness = { request, expectation: explanation(expectation), observed: explanation(observed) };
	}
	if (observation === "alternative") {
		const { change, preserved, tradeoff } = object(record.alternative);
		const parts = [change, preserved, tradeoff].map(explanation);
		if (!parts.every(Boolean) || new Set(parts).size !== 3 || /无更好|无法(?:再|用更少)|没有更好|no better/i.test(parts[0])) return unknown("缺少具体替代方案、保留的契约或代价。");
		finding.alternative = { change: parts[0], preserved: parts[1], tradeoff: parts[2] };
	}
	return finding;
}

/** The reverted copy is a sensitivity check, never evidence of a regression
 * in the current version. Do not count missing imports or skipped tests. */
export function compareTestRuns(candidate: GrailCheckRun, reverted: GrailObjectiveResult, files: string[]): GrailChallenge {
	const run = reverted.runs.find(item => item.name === "test");
	const unknown: GrailChallenge = { status: "inconclusive", files, reason: "两次测试记录无法可靠对比。" };
	if (!run || candidate.exitCode !== 0 || candidate.failedCount !== 0 || !candidate.testCount || run.testCount !== candidate.testCount ||
		run.command !== candidate.command || run.scriptBody !== candidate.scriptBody ||
		[candidate, run].some(item => item.timedOut || item.signal || !item.sandboxed || item.skippedCount ||
			item.passedCount === undefined || item.failedCount === undefined ||
			item.passedCount + item.failedCount !== item.testCount)) return unknown;
	const observed = { files, exitCode: run.exitCode, failed: run.failedCount };
	if (reverted.status === "pass" && run.exitCode === 0 && run.failedCount === 0)
		return { ...observed, status: "survived", reason: "换回改动前的实现后测试仍通过，尚未证明用例能识别本次变化。" };
	if (reverted.status === "fail" && run.exitCode === 1 && run.failedCount &&
		/ERR_ASSERTION|AssertionError|expect\(received\)|Expected:/.test(run.output) &&
		!/MODULE_NOT_FOUND|Cannot find module|SyntaxError|ERR_UNKNOWN_FILE_EXTENSION/.test(run.output))
		return { ...observed, status: "detected", reason: "保留现有测试，换回旧实现后出现断言失败，当前实现通过。" };
	return unknown;
}
