import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../src/shared.ts";
import type { WerewolfReview } from "../src/werewolf-types.ts";
import { wrapDesktopWorkspaceContext } from "../src/file-references.ts";
import { answerTime, findTranscript, reviewRow, subscriptionHistory, transcriptRows, updateReadingMark } from "../src/renderer/transcript-index.ts";

const assistant = (timestamp: number, text: string): Message => ({
	role: "assistant", stopReason: "stop", content: [{ type: "text", text }], timestamp,
} as Message);

test("search locates whole turns by stable keys outside a small rendering window", () => {
	const messages: Message[] = [];
	for (let i = 1; i <= 1000; i++) {
		messages.push({ role: "user", content: `prompt ${i}`, timestamp: i });
		messages.push(assistant(i, i === 1 ? "Earliest answer: earliest" : `answer ${i}`));
	}
	const rows = transcriptRows(messages);
	const match = findTranscript(rows, messages, "EARLIEST");
	assert.equal(rows.length, 2000);
	assert.deepEqual(match, { hits: [rows[1].key], occurrences: 2 });
	assert.equal(new Set(rows.map(row => row.key)).size, 2000);
	assert.equal(findTranscript(rows, messages, "answer").hits.length, 1000);
	assert.deepEqual(findTranscript(rows, messages, " "), { hits: [], occurrences: 0 });
});

test("search groups hidden tool results with their calling turn and excludes private appendices and attachments", () => {
	const messages = [
		{ role: "user", timestamp: 10, content: [{ type: "text", text: "stage" },
			{ type: "text", text: wrapDesktopWorkspaceContext("SECRET") }, { type: "image", data: "SECRET" }] },
		{ role: "assistant", timestamp: 11, stopReason: "toolUse", content: [
			{ type: "thinking", redacted: true, thinking: "SECRET" },
			{ type: "toolCall", id: "t", name: "bash", arguments: { command: "echo STAGE" } },
		] },
		{ role: "toolResult", toolCallId: "t", content: [{ type: "text", text: "STAGE" }, { type: "image", data: "SECRET" }] },
		{ role: "system", content: "SECRET" },
		{ role: "custom", display: false, content: "SECRET" },
		assistant(12, "finished stage"),
		{ role: "bashExecution", timestamp: 13, command: "list", output: "redis" },
		{ role: "compactionSummary", timestamp: 14, summary: "redis" },
	] as Message[];
	const rows = transcriptRows(messages);
	assert.deepEqual(rows.map(row => row.kind), ["user", "turn", "bash", "summary"]);
	assert.deepEqual(findTranscript(rows, messages, "secret").hits, []);
	assert.deepEqual(findTranscript(rows, messages, "stage"), { hits: [rows[0].key, rows[1].key], occurrences: 4 });
	assert.deepEqual(findTranscript(rows, messages, "redis").hits, [rows[2].key, rows[3].key]);
});

test("werewolf lookup uses the final assistant entry, never another branch with the same timestamp", () => {
	const rows = transcriptRows([assistant(1, "step"), assistant(2, "final"),
		{ role: "user", content: "next", timestamp: 2 }, assistant(2, "other")]);
	const reviews = [
		{ id: "first", replyEntryId: "a", replyTimestamp: 2 }, { id: "other", replyEntryId: "b", replyTimestamp: 2 },
	] as WerewolfReview[];
	assert.equal(reviewRow(rows, { 1: "a", 3: "b" }, reviews, "other"), rows[2]);
	assert.equal(reviewRow(rows, { 1: "a", 3: "c" }, reviews, "other"), undefined);
	assert.equal(reviewRow(rows, undefined, reviews, "first"), undefined);
});

test("reading marks advance only on final answers and never regress after stale or replayed events", () => {
	assert.equal(answerTime({ role: "user", timestamp: 3, content: "user" }), undefined);
	assert.equal(answerTime({ ...assistant(3, "progress"), stopReason: "toolUse" } as Message), undefined);
	assert.equal(answerTime({ ...assistant(3, "partial"), stopReason: "aborted" } as Message), undefined);
	assert.equal(answerTime(assistant(3, "")), undefined);
	assert.equal(answerTime(assistant(4, "done")), 4);
	const pending = updateReadingMark(undefined, 4, false);
	assert.deepEqual(pending, { received: 4, seen: 0 });
	const earlier = updateReadingMark(pending, 3, true);
	assert.deepEqual(earlier, { received: 4, seen: 3 });
	const read = updateReadingMark(earlier, 4, true);
	assert.deepEqual(read, { received: 4, seen: 4 });
	assert.equal(updateReadingMark(read, 4, false), read);
	assert.equal(updateReadingMark(read, 1, true), read);
	assert.equal(updateReadingMark(read, NaN, true), read);
});

test("only later completed subscription text confirms recovery, across reloads and outside the viewport", () => {
	const failed = { ...assistant(23, ""), provider: "desktop-chatgpt", stopReason: "error", errorMessage: "订阅请求失败" } as Message;
	const retry = { role: "user", timestamp: 24, content: "重试" } as Message;
	const ok = { ...assistant(25, "成功"), provider: "desktop-chatgpt" } as Message;
	const state = (messages: Message[], streaming: number | null = null) =>
		subscriptionHistory(transcriptRows(messages), streaming).get(0);
	assert.equal(state([failed]), undefined);
	assert.equal(state([failed, retry, ok], 2), undefined);
	assert.equal(state([failed, retry, ok]), "recovered");
	assert.equal(state([failed, retry, assistant(25, "API")]), "previous");
	for (const stopReason of ["aborted", "length", "error"]) {
		assert.equal(state([failed, retry, { ...ok, stopReason } as Message]), "previous");
	}
	assert.equal(state([failed, retry, { ...ok, content: [] } as Message]), "previous");
	assert.equal(state([failed, retry, { ...ok, stopReason: "toolUse" } as Message]), undefined);
	const long = [failed, retry, ok, ...Array.from({length:200}, () => retry), failed];
	const result = subscriptionHistory(transcriptRows(structuredClone(long)), null);
	assert.equal(result.get(0), "recovered");
	assert.equal(result.get(long.length - 1), undefined);
	assert.equal(state([{ ...failed, provider: "other" } as Message, retry, ok]), undefined);
});
