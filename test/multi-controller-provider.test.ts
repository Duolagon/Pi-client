import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { nativeControllerProvider } from "../src/multi-controller-provider.ts";

const context = {
	messages: [
		{ role: "system", content: "Follow project instructions.", toolsAdded: [{ name: "grep", description: "Search", parameters: { type: "object" } }], timestamp: 1 },
		{ role: "user", content: "find digits", timestamp: 2 },
	],
} as unknown as Context;

async function run(replies: Array<Record<string, unknown> | Error>) {
	const transcripts: string[] = [];
	const provider = nativeControllerProvider("fixture-model", undefined, async (_path, body) => {
		transcripts.push(String(body.transcript));
		const result = replies.shift();
		if (result instanceof Error) throw result;
		return result;
	});
	const stream = provider.streamSimple!(provider.models![0] as unknown as Model<string>, context, {});
	let final: AssistantMessage | undefined;
	for await (const event of stream) if (event.type === "done") final = event.message; else if (event.type === "error") final = event.error;
	return { final: final!, transcripts };
}

test("a lone backslash in controller tool arguments is repaired without another native call", async () => {
	const { final, transcripts } = await run([{ reply: { text: "", calls: [{ name: "grep", arguments: '{"pattern":"\\d+"}' }] }, input: 10, cached: 4, generated: 2 }]);
	assert.equal(final.stopReason, "toolUse");
	assert.deepEqual(final.content.map((block) => block.type === "toolCall" ? block.arguments : undefined), [{ pattern: "\\d+" }]);
	assert.equal(transcripts.length, 1);
});

test("unparsable controller tool arguments get one corrective round trip and both calls are accounted", async () => {
	const { final, transcripts } = await run([
		{ reply: { text: "", calls: [{ name: "grep", arguments: '{"pattern":' }] }, input: 10, cached: 4, generated: 2 },
		{ reply: { text: "", calls: [{ name: "grep", arguments: '{"pattern":"x"}' }] }, input: 12, cached: 5, generated: 3 },
	]);
	assert.equal(final.stopReason, "toolUse");
	assert.equal(transcripts.length, 2);
	assert.match(transcripts[1], /could not parse the arguments of your previous tool calls \(grep\)/);
	assert.equal(final.usage.cacheRead, 9);
	assert.equal(final.usage.output, 5);
	assert.equal(final.usage.input, 13);
});

test("a second invalid reply stops the turn with a clear error", async () => {
	const bad = { reply: { text: "", calls: [{ name: "grep", arguments: "[]" }] }, input: 10, cached: 4, generated: 2 };
	const { final, transcripts } = await run([bad, { ...bad, input: 12, cached: 5, generated: 3 }]);
	assert.equal(final.stopReason, "error");
	assert.match(final.errorMessage ?? "", /两次返回的工具参数都不是有效的 JSON 对象：grep/);
	assert.equal(transcripts.length, 2);
	assert.equal(final.usage.totalTokens, 27);
	assert.equal(final.usage.input, 13);
	assert.equal(final.usage.cacheRead, 9);
	assert.equal(final.usage.output, 5);
});

test("controller usage survives a corrective call throwing or an unusable first reply", async () => {
	const bad = { reply: { text: "", calls: [{ name: "grep", arguments: "[]" }] }, input: 10, cached: 4, generated: 2 };
	const retry = await run([bad, new Error("fixture timeout")]);
	assert.equal(retry.final.stopReason, "error");
	assert.equal(retry.final.usage.totalTokens, 12);
	assert.equal(retry.final.usage.input, 6);
	const invalid = await run([{ ...bad, reply: undefined }]);
	assert.equal(invalid.final.stopReason, "error");
	assert.equal(invalid.final.usage.totalTokens, 12);
});
