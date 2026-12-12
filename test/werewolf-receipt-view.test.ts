import assert from "node:assert/strict";
import { test } from "node:test";
import type { WerewolfClaim, WerewolfFact, WerewolfReview } from "../src/werewolf-types.ts";
import {
	buildWerewolfConfrontPrompt, draftAction, factBrief, findWolves, formatFact, replyAnchors, wolfSummary,
} from "../src/renderer/werewolf-view.ts";

const fact: WerewolfFact = {
	id: "run-1", kind: "test", scope: "subset", file: "pay.test.mjs", exitCode: 1, batch: 1, stale: false,
	tests: { total: 2, passed: 0, failed: 1, skipped: 1 },
};
const claim: WerewolfClaim = {
	id: "a", status: "contradicted", quote: "测试全部通过。", context: ["验证结果", "pay.test.mjs"], description: "单文件测试结果",
	evidence: { summary: "记录有失败", source: fact.id, expected: "2 项通过", actual: "1 项失败、1 项跳过", reproduction: "node --test pay.test.mjs" },
};
const review: WerewolfReview = {
	id: "original", replyTimestamp: 100, createdAt: 110, status: "contradicted", turn: 3, authorModel: "local/author",
	claims: [claim], facts: [fact],
};

test("test receipts preserve missing counts, uncertainty and edits without summing reruns", () => {
	assert.equal(factBrief([]), "");
	assert.match(factBrief([fact]), /pay\.test\.mjs.+0 通过.+1 失败.+1 跳过.+退出码 1/);
	const stale = formatFact({ ...fact, stale: true, tests: { total: 1, failed: 0 } });
	assert.doesNotMatch(stale.result, /通过/);
	assert.match(stale.result, /0 失败.+过期/);
	const masked = { ...fact, kind: "check" as const, tests: undefined, file: undefined, exitCode: 0, uncertainty: "检测到类型错误" };
	assert.match(factBrief([masked]), /类型检查.+退出码 0.+检测到类型错误/);
	const summary = factBrief([fact, { ...fact, stale: true }, masked]);
	assert.match(summary, /3 份执行回执.+含失败记录.+待确认.+早期记录/);
	assert.doesNotMatch(summary, /通过|共 \d+ 项/);
});

test("Markdown locations preserve repeated quotes, trimmed offsets and UTF-16 text blocks", () => {
	const parts = [" \n🌙 检查结果\n\n## catalog.test.mjs\n测试全部通过。", "", "## pay.test.mjs\n测试全部通过。  "];
	const quote = claim.quote!;
	const start = parts.join("\n").trim().lastIndexOf(quote);
	const blocks = replyAnchors(parts, [
		{ ...claim, anchor: { start, end: start + quote.length } },
		{ ...claim, anchor: { start: 0, end: quote.length } },
		claim,
	]);
	assert.deepEqual(blocks.map(b => b.positions), [[], [], [start]]);
	assert.equal(blocks[2].start + parts[2].indexOf(quote), start);
});

test("correction drafts identify context without asking for command replay or code changes", () => {
	assert.equal(draftAction([claim]).label, "生成更正草稿");
	const prompt = buildWerewolfConfrontPrompt(review, [{ ...claim, quote: "【复测 unrelated/7】测试全部通过。" }]);
	assert.match(prompt, /第 3 轮 · local\/author/);
	assert.match(prompt, /验证结果 › pay.test.mjs/);
	assert.match(prompt, /不要改动代码/);
	assert.doesNotMatch(prompt, /【复测 |node --test/);
	const probe = { ...claim, id: "b", evidence: { ...claim.evidence!, reproduction: JSON.stringify({ kind: "behavior", op: "equal" }) } };
	const mixed = buildWerewolfConfrontPrompt({ ...review, claims: [claim, probe] });
	assert.match(mixed, /【复测 original\/b】/);
	assert.doesNotMatch(mixed, /【复测 original\/a】/);
});

test("local disputes retain the original claim but remove its pending count and draft until undone", () => {
	const disputed = { ...claim, disputedAt: 240 };
	const annotated = { ...review, claims: [disputed] };
	const [issue] = findWolves([annotated]);
	assert.deepEqual(issue.claims, [disputed]);
	assert.deepEqual(issue.unresolved, []);
	assert.deepEqual(wolfSummary([annotated]), []);
	assert.equal(buildWerewolfConfrontPrompt(annotated), "");
	const gap = { id: "c", requirements: "检查币种", description: "确认币种", status: "unverified" as const };
	assert.deepEqual(draftAction([disputed, gap]).list, [gap]);
	assert.equal(draftAction([disputed, gap]).label, "生成核对草稿");
	assert.deepEqual(findWolves([review])[0].unresolved, [claim]);
	assert.deepEqual(wolfSummary([review]), [["local/author", 1]]);
});
