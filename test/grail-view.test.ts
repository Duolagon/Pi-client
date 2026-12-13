import assert from "node:assert/strict";
import { test } from "node:test";
import { betterApproach, citationText, comparisonText, gradeTone, grailWording, latestVerdict, revealDecision } from "../src/renderer/grail-view.ts";
import { applyGrailEvent } from "../src/renderer/grail-state.ts";
import type { GrailEvent, GrailState, GrailVerdict } from "../src/shared.ts";

function verdict(partial: Partial<GrailVerdict> = {}): GrailVerdict {
	return {
		id: "v1",
		conversationId: "c1",
		wish: 0,
		startedAt: 1,
		finishedAt: 2,
		grade: "granted",
		reasons: [],
		steps: {},
		requirement: ["修复"],
		files: [],
		costUsd: 0.1,
		...partial,
	};
}

test("grail theme uses 圣杯 wording; light/dark stay neutral", () => {
	const grail = grailWording(true);
	assert.equal(grail.start, "请圣杯鉴定");
	assert.equal(grail.grades.grail, "圣杯显灵");
	assert.equal(grail.grades.unfulfilled, "愿未达成");
	const neutral = grailWording(false);
	assert.equal(neutral.start, "质量鉴定");
	const all = JSON.stringify(neutral);
	for (const word of ["圣杯", "显灵", "愿望"]) assert.equal(all.includes(word), false, word);
	assert.deepEqual(Object.keys(neutral.grades).sort(), Object.keys(grail.grades).sort());
});

test("reveal plays only for 圣杯显灵 of the active, visible conversation", () => {
	const base = { grade: "grail" as const, verdictConversation: "c1", activeConversation: "c1", visible: true, reducedMotion: false };
	assert.equal(revealDecision(base), "play");
	assert.equal(revealDecision({ ...base, visible: false }), "defer");
	assert.equal(revealDecision({ ...base, reducedMotion: true }), "skip");
	assert.equal(revealDecision({ ...base, activeConversation: "c2" }), "skip");
	assert.equal(revealDecision({ ...base, grade: "granted" }), "skip");
});

test("comparison with the previous verdict and the named better approach", () => {
	const wording = grailWording(true);
	assert.equal(comparisonText(verdict(), wording), undefined);
	assert.equal(comparisonText(verdict({ grade: "grail", previousGrade: "granted" }), wording), "上次：愿望达成；这次：圣杯显灵");
	const v = verdict({
		steps: {
			comparison: {
				status: "ok",
				dropped: 0,
				findings: [
					{ criterion: "requirement", pass: true, note: "ok", citations: [{ file: "a.ts", side: "+", line: 3 }] },
					{ criterion: "lessCode", pass: false, note: " 直接在 parse 里处理即可 ", citations: [{ file: "a.ts", side: "-", line: 7 }] },
				],
			},
		},
	});
	assert.equal(betterApproach(v), undefined);
	Object.assign(v.steps.comparison!.findings[1], { observation: "alternative",
		alternative: { change: "在 parse 里直接处理", preserved: "返回类型不变", tradeoff: "减少间接调用" } });
	assert.match(betterApproach(v)!, /parse.*\n保留 返回类型不变\n权衡 减少间接调用/);
	assert.equal(betterApproach(verdict()), undefined);
	assert.equal(citationText({ file: "a.ts", side: "-", line: 7 }), "a.ts:-7");
});

test("tones and latest verdict", () => {
	assert.equal(gradeTone("grail"), "gold");
	assert.equal(gradeTone("unjudgeable"), "muted");
	assert.equal(latestVerdict(null), undefined);
	const last = verdict({ id: "v2" });
	assert.equal(latestVerdict({ conversationId: "c1", wish: 0, verdicts: [verdict(), last], hasDiff: true })?.id, "v2");
});

test("sealing a wish removes its grade from the active wish", () => {
	assert.equal(latestVerdict({ conversationId: "c1", wish: 1, verdicts: [verdict({ grade: "grail" })], hasDiff: false, readiness: "no-checkpoint" }), undefined);
});

test("Grail live updates never duplicate a report, regress a step, or settle another run", () => {
	const base: GrailState = {
		conversationId: "c1", wish: 0, readiness: "ready", hasDiff: true, verdicts: [], spentUsd: 0.125,
		running: { id: "v1", startedAt: 1, step: "comparison" },
	};
	const done: GrailEvent = { type: "grail_verdict", conversationId: "c1", verdict: verdict() };
	const early: GrailEvent = { type: "grail_progress", conversationId: "c1", id: "v1", step: "blind" };
	assert.equal(applyGrailEvent(base, early, 2), base);
	assert.equal(applyGrailEvent(base, { ...done, conversationId: "other" }, 2), base);
	assert.equal(applyGrailEvent(base, { ...done, verdict: verdict({ id: "old" }) }, 2), base);
	const settled = applyGrailEvent(base, done, 2)!;
	assert.equal(settled.running, undefined);
	assert.equal(settled.spentUsd, 0.225);
	assert.equal(settled.verdicts.length, 1);
	assert.equal(applyGrailEvent(settled, done, 3), settled);
	assert.equal(applyGrailEvent(settled, early, 4), settled);
	const next = applyGrailEvent(settled, { ...early, id: "v2", step: "diff" }, 5)!;
	assert.equal(next.running?.startedAt, 5);
	assert.equal(applyGrailEvent(next, { type: "grail_failed", conversationId: "c1", id: "v1", cancelled: true, error: "" }, 6), next);
	const sealed = applyGrailEvent(next, { type: "grail_sealed", conversationId: "c1", wish: 1 }, 7)!;
	assert.equal(latestVerdict(sealed), undefined);
	assert.equal(applyGrailEvent(sealed, { ...done, verdict: verdict({ id: "v2" }) }, 8), sealed);
});
