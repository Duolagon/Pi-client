import assert from "node:assert/strict";
import { test } from "node:test";
import { updateBtwCards, type BtwCards } from "../src/renderer/btw-state.ts";

const a = { conversationId: "a", question: "相同的问题" };
const b = { ...a, conversationId: "b" };
const result = { question: a.question, answer: "答复", model: "local", latencyMs: 1 };
const start = (request = a, cards: BtwCards = new Map()) => updateBtwCards(cards, { type: "ask", request });

test("switching conversations keeps pending and completed side answers in their original cards", () => {
	let cards = start();
	assert.equal(cards.get("b"), undefined);
	cards = start(b, cards);
	cards = updateBtwCards(cards, { type: "answer", request: a, result });
	assert.equal(cards.get("a")?.answer, "答复");
	assert.equal(cards.get("b")?.loading, true);
	cards = updateBtwCards(cards, { type: "error", request: b, message: "连接失败" });
	assert.equal(cards.get("b")?.error, "连接失败");
	assert.equal(cards.get("a")?.error, undefined);
});

test("closing a side question rejects both late answers and late errors, even after resubmission", () => {
	const closed = updateBtwCards(start(), { type: "close", request: a });
	assert.equal(closed.size, 0);
	const repeated = { ...a };
	const pending = start(repeated, closed);
	const completed = updateBtwCards(pending, { type: "answer", request: repeated, result });
	for (const cards of [closed, pending, completed]) {
		assert.equal(updateBtwCards(cards, { type: "answer", request: a, result }), cards);
		assert.equal(updateBtwCards(cards, { type: "error", request: a, message: "迟到的错误" }), cards);
	}
});

test("a previous response cannot overwrite a later answer to the same question", () => {
	const repeated = { ...a };
	let cards = start(repeated, start());
	cards = updateBtwCards(cards, { type: "answer", request: repeated, result });
	cards = updateBtwCards(cards, { type: "answer", request: a, result: { ...result, answer: "旧回复" } });
	assert.equal(cards.get("a")?.answer, "答复");
});

test("truncated side answers distinguish missing text from a usable fragment and never leave a blank card", () => {
	for (const [answer, truncated, notice] of [
		["   ", true, "已达到输出上限，尚未生成正文。"],
		["正文片段", true, "已达到输出上限，回复不完整。"],
		["答复", false, undefined],
	] as const) {
		const cards = updateBtwCards(start(), { type: "answer", request: a, result: { ...result, answer, truncated } });
		assert.equal(cards.get("a")?.answer, answer.trim());
		assert.equal(cards.get("a")?.notice, notice);
	}
	const empty = updateBtwCards(start(), { type: "answer", request: a, result: { ...result, answer: "" } });
	assert.match(empty.get("a")?.error ?? "", /未返回正文/);
});
