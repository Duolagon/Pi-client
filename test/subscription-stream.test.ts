import test from "node:test";
import assert from "node:assert/strict";
import { subscriptionProvider } from "../src/multi-controller-provider.ts";
import { SubscriptionText } from "../src/subscription-output.ts";
import type { TranscriptContext, AssistantMessageEvent } from "@earendil-works/pi-ai";

const ctx = { messages: [
	{ role: "system", content: "fixture", toolsAdded: [{ name: "read", description: "fixture", parameters: { type: "object" } }], timestamp: 1 },
	{ role: "user", content: "test", timestamp: 2 }
]} as unknown as TranscriptContext;
function start(invoke: Parameters<typeof subscriptionProvider>[1], signal?: AbortSignal) {
	const provider = subscriptionProvider([{ id: "test-model", efforts: ["high"] }], invoke);
	return provider.streamSimple!(provider.models![0] as never, ctx, { signal });
}
test("text is delivered before completion and the final message never repeats a prefix", async () => {
	let release!: () => void;
	const barrier = new Promise<void>(resolve => { release = resolve; });
	const stream = start(async (_path, _body, _signal, _trace, hooks) => {
		hooks?.text("前半");
		await barrier;
		return { reply: { text: "前半后半", calls: [] }, input: 11, generated: 3 };
	});
	const events: AssistantMessageEvent[] = [];
	let shown!: () => void, missing!: (err: Error) => void;
	const preview = new Promise<void>((ok, fail) => { shown = ok; missing = fail; });
	const drain = (async () => {
		for await (const event of stream) {
			events.push(event);
			if (event.type === "text_delta") shown();
		}
	})();
	const timeout = setTimeout(() => missing(new Error("missing preview")), 2000);
	try {
		await preview;
		assert.deepEqual(events.map(e => e.type), ["start", "text_start", "text_delta"]);
	} finally {
		clearTimeout(timeout);
		release();
		await drain;
	}
	assert.equal(events.filter(e => e.type === "text_delta").map(e => e.delta).join(""), "前半后半");
	const end = events.at(-1);
	assert.ok(end?.type === "done");
	assert.deepEqual(end.message.content, [{ type: "text", text: "前半后半" }]);
});

test("cancellation preserves confirmed usage without permitting even one tool", async () => {
	const abort = new AbortController();
	const stream = start(async (_path, _body, _signal, _trace, hooks) => {
		hooks?.usage({ input: 7, cacheRead: 3, output: 5, cost: 0, cacheWrite: 0 });
		abort.abort();
		throw abort.signal.reason;
	}, abort.signal);
	const events = [];
	for await (const e of stream) events.push(e);
	assert.deepEqual(events.map(e => e.type), ["start", "error"]);
	const end = events.at(-1);
	assert.ok(end?.type === "error");
	assert.equal(end.error.usage.totalTokens, 15);
	assert.equal(end.error.stopReason, "aborted");
});

test("the JSON preview preserves every escape and Unicode boundary and hides tool arguments", () => {
	const data = String.raw` {"text" : "行一\n\t\"\\\/\uD83D\uDE80行二🌱","calls":[{"name":"read","arguments":"private"}]}`;
	const expected = JSON.parse(data).text;
	for (let i = 0; i <= data.length; i++) {
		const preview = new SubscriptionText();
		const first = preview.push(data.slice(0, i));
		assert.doesNotMatch(first, /[\uD800-\uDBFF]$/);
		assert.equal(first + preview.push(data.slice(i)), expected);
	}
	const preview = new SubscriptionText();
	assert.equal(data.split("").map(c => preview.push(c)).join(""), expected);
	for (const raw of ['{"calls":[{"text":"hidden"}],"text":"visible"}', '{"reasoning":{"text":"hidden"}}', 'malformed', '{"text":"\\qhidden"}'])
		assert.equal(new SubscriptionText().push(raw), "");
});

test("no tool call is published during a preview, even if a later cancellation races with the valid result", async () => {
	const abort = new AbortController();
	const stream = start(async (_path, _body, _signal, _trace, hooks) => {
		hooks?.text("preview");
		abort.abort();
		return { reply: { text: "preview", calls: [{ name: "read", arguments: "{}" }] } };
	}, abort.signal);
	const events = [];
	for await (const e of stream) events.push(e);
	assert.deepEqual(events.map(e => e.type), ["start", "text_start", "text_delta", "error"]);
	const end = events.at(-1);
	assert.ok(end?.type === "error");
	assert.deepEqual(end.error.content, []);
	assert.ok("subscriptionUsageUnconfirmed" in end.error && end.error.subscriptionUsageUnconfirmed === true);
});

test("validated partial text streams before final text and reconciles repeated or divergent prefixes", async () => {
	const { SubscriptionItems } = await import("../src/subscription-items.ts");
	for (const [text, expected] of [["前文继续", "前文继续"], ["前缀不同", "前文\n\n前缀不同"], ["前", "前文\n\n前"]]) {
		const items = new SubscriptionItems();
		const partial = { type: "agentMessage", phase: "partial_answer", id: "a", text: JSON.stringify({text:"前文", calls:[]}) };
		assert.ok(items.item(partial, true));
		assert.equal(items.takePartial(), "前文");
		assert.ok(items.item(partial, true));
		assert.equal(items.takePartial(), "");
		const final = { type: "agentMessage", phase: "final_answer", id: "b", text: JSON.stringify({text, calls:[]}) };
		assert.ok(items.item(final, false));
		const preview = [...final.text].map(chunk => items.delta("b", chunk)).join("");
		const result = items.finish([partial, final]);
		assert.equal(result?.reply.text, expected);
		assert.equal("前文" + preview + result?.rest, expected);
	}
});

test("only a structural calls array signals tool preparation across all chunk boundaries", () => {
	for (const calls of [[], [{ name:"read", arguments:"private" }]]) {
		const text = '普通正文含有 "calls":[{';
		const raw = JSON.stringify({text, calls});
		for (let i = 0; i <= raw.length; i++) {
			const decoder = new SubscriptionText();
			assert.equal(decoder.push(raw.slice(0, i)) + decoder.push(raw.slice(i)), text);
			assert.equal(decoder.preparingTool, calls.length > 0);
		}
	}
});
