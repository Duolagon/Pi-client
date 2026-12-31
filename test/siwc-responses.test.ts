import assert from "node:assert/strict";
import test from "node:test";
import { SiwcResponses } from "../src/siwc-responses.ts";

const base = { model: "gpt-6.3-astra", effort: "high", projection: {
	system: "Use Pi", tools: [{ name: "read", description: "read", parameters: { type: "object" } }],
	messages: [{ role: "user", content: "hello" }],
} };
const usage = { input_tokens: 300000, input_tokens_details: { cached_tokens: 25000, cache_write_tokens: 2000 }, output_tokens: 100 };
const added = { type: "response.output_item.added", item: { type: "message", id: "msg_a" }, output_index: 0 };
const delta = { type: "response.output_text.delta", delta: "你好", item_id: "msg_a", output_index: 0 };
const output = [{ type: "message", id: "msg_a", content: [{ type: "output_text", text: "你好!" }] }];
const done = { type: "response.completed", response: { id: "r", status: "completed", model: base.model, output, usage } };
const packet = (data: unknown) => "data: " + JSON.stringify(data) + "\r\n\r\n";
const sse = (...events: unknown[]) => new Response(events.map(packet).join(""), { headers: { "content-type": "text/event-stream" } });
const run = async (events: unknown[]) => {
	const parts: string[] = [];
	const result = await new SiwcResponses().run(base, async () => sse(...events), new AbortController().signal, text => parts.push(text));
	return { parts, ...result };
};
test("direct streaming publishes text before success and only sends the user's authorized model and tools", async () => {
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
	const bytes = Buffer.from(packet(added) + packet(delta));
	for (const b of bytes) controller.enqueue(Uint8Array.of(b));
	const reply = await new SiwcResponses().run(base, async request => {
		assert.deepEqual(request.input, [{ role: "user", content: "hello" }]);
		assert.equal(request.instructions, "Use Pi");
		assert.equal(request.stream, true);
		assert.equal(request.store, false);
		assert.equal(request.tools[0].type, "namespace");
		assert.equal(request.tools[0].name, "pi");
		assert.equal(request.tools[0].tools[0].type, "function");
		assert.equal(request.tools[0].tools[0].name, "read");
		return new Response(stream, { headers: { "content-type": "text/event-stream" } });
	}, AbortSignal.timeout(2000), text => {
		assert.equal(text, "你好");
		controller.enqueue(Buffer.from(packet(done)));
	});
	assert.equal(reply.reply?.text, "你好!");
	assert.deepEqual(reply.usage, { input: 273000, cacheRead: 25000, cacheWrite: 2000, output: 100, cost: 0 });
});
test("EOF, incomplete output, late limit and interrupted streams never release tools or diagnostics", async () => {
	for (const last of [undefined, { type: "response.incomplete", response: { usage } },
		{ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "private" }, usage } },
		{ type: "error", message: "private" }]) {
		const result = await run(last ? [delta, last] : [delta]);
		assert.equal(result.reply, undefined);
		assert.doesNotMatch(result.error!, /private/);
		if (last?.type === "response.failed") assert.match(result.error!, /额度/);
		if (last?.response?.usage) assert.equal(result.usage?.output, 100);
	}
});
test("only a terminal validated call is replayed with encrypted reasoning, never raw arguments in previews", async () => {
	const bridge = new SiwcResponses();
	const call = { type: "function_call", namespace: "pi", call_id: "call_1", name: "read", arguments: '{"path":"x"}' };
	const reasoning = { type: "reasoning", encrypted_content: "ciphertext", summary: [] };
	const result = await bridge.run(base, async () => sse({ type: "response.function_call_arguments.delta", delta: call.arguments },
		{ ...done, response: { ...done.response, output: [reasoning, call] } }), AbortSignal.timeout(1000), () => assert.fail());
	assert.equal(result.reply?.calls[0].id, call.call_id);
	let input;
	await bridge.run({ ...base, projection: { ...base.projection, messages: [...base.projection.messages,
		{ role: "assistant", content: [{type:"toolCall", id:call.call_id, name:"read", arguments:{path:"x"}}] },
		{ role:"toolResult", toolCallId:call.call_id, content:"result" }] } }, async req => {
			input = req.input;
			return sse(done);
		}, AbortSignal.timeout(2000), () => {});
	assert.deepEqual(input, [...base.projection.messages, reasoning, call, { type:"function_call_output",call_id:"call_1",output:"result" }]);
	// Unregistered names are rejected by Pi (native-controller-loop.test.ts).
	// Wire errors, including malformed names, still reject the entire response.
	for (const bad of [{...call,name:"invalid name"}, {...call,arguments:'{"a":1'}, {...call,arguments:'[]'}]) {
		const res = await run([{ ...done, response: { ...done.response, output: [bad] } }]);
		assert.equal(res.reply, undefined);
		assert.ok(res.error);
		assert.equal(res.usage?.output, 100);
	}
});

test("stream receipts separate 12-hour writes and reject inconsistent TTL totals", async () => {
	const sample = (long: number) => run([{ ...done, response: { ...done.response, usage: { ...usage,
		input_tokens_details: { ...usage.input_tokens_details, cache_write_tokens_details: { ttl_30m_tokens: 700, ttl_12h_tokens: long } },
	} } }]);
	assert.deepEqual((await sample(1300)).usage, { input: 273000, cacheRead: 25000, cacheWrite: 2000, cacheWrite12h: 1300, output: 100, cost: 0 });
	assert.equal((await sample(1301)).usage, undefined);
});

test("stalled direct stream ends after two minutes even with keepalives and empty progress", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const started = Promise.withResolvers<void>();
	const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
	controller.enqueue(Buffer.from(packet(added) + packet(delta)));
	const cancel = new AbortController();
	const task = new SiwcResponses().run(base, async () =>
		new Response(stream, { headers: { "content-type": "text/event-stream" } }), cancel.signal, () => started.resolve());
	await started.promise;
	t.mock.timers.tick(100_000);
	controller.enqueue(Buffer.from(": ping\n\n" + packet({ type: "response.function_call_arguments.delta", delta: "" })));
	await new Promise(resolve => setImmediate(resolve));
	t.mock.timers.tick(20_001);
	await new Promise(resolve => setImmediate(resolve));
	cancel.abort();
	assert.match((await task).error!, /两分钟/);
});

test("a foreign or absent tool namespace cannot dispatch a Pi function", async () => {
	for (const namespace of ["other", undefined]) {
		const call = { type:"function_call", namespace, name:"read", call_id:"call_x", arguments:"{}" };
		const result = await run([{ ...done, response: { ...done.response, output: [call] } }]);
		assert.equal(result.reply, undefined);
		assert.ok(result.error);
	}
});

test("usage limit, temporary outage, missing eligibility and unsupported capabilities have distinct recovery", async () => {
	for (const [code, status, pattern, paused] of [
		["subscription_sharing_usage_limit_exceeded", 429, /额度已达上限/, true],
		["subscription_sharing_usage_unavailable", 503, /暂时/, false],
		["subscription_sharing_user_not_eligible", 403, /工作区/, false],
		["subscription_sharing_unsupported_capability", 400, /不支持/, false],
	] as const) {
		const result = await new SiwcResponses().run(base, async () => Response.json({error:{code, message:"private"}},
			{status, headers: {"x-request-id":"req_1234567890"}}), new AbortController().signal, () => {});
		assert.match(result.error!, pattern);
		assert.doesNotMatch(result.error!, /private/);
		assert.match(result.error!, /req_1234567890/);
		assert.equal(!!result.limited, paused);
	}
});

test("a short follow-up after a million characters uses full native history and omits unsupported HTTP fields", async () => {
	const transcript = "开头" + "a".repeat(1_100_000) + "结尾";
	const messages = [ ...base.projection.messages, { role: "assistant", content: transcript }, { role: "user", content: "继续" } ];
	const outcome = await new SiwcResponses().run({ ...base, projection: { ...base.projection, messages } }, async request => {
		assert.deepEqual(request.input, messages);
		assert.deepEqual(Object.keys(request).sort(), ["include","input","instructions","model","reasoning","store","stream","tools"]);
		return sse(done);
	}, AbortSignal.timeout(3000), () => {});
	assert.equal(outcome.reply?.text, "你好!");
});
