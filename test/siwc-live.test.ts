import assert from "node:assert/strict";
import test from "node:test";
import { SiwcResponses } from "../src/siwc-responses.ts";

const model = "gpt-6.3-astra";
const turn = { model, projection: { messages: [{ role: "user", content: "hello" }], tools: [] } };
const response = { model, id: "resp_one", status: "in_progress" };
const created = { type: "response.created", response, sequence_number: 0 };
const added = { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "m" } };
const delta = { type: "response.output_text.delta", output_index: 0, item_id: "m", delta: "好" };
const done = {
	type: "response.completed",
	response: {
		...response,
		status: "completed",
		output: [{ type: "message", content: [{ type: "output_text", text: "好".repeat(9) }] }],
		usage: { input_tokens: 14631, output_tokens: 13 },
	},
};
const packet = (x: unknown) => Buffer.from("data: " + JSON.stringify(x) + "\r\n\r\n");
const frames = [created, added, ...Array(9).fill(delta), done];
const run = async (list: unknown[], type?: string, url = "https://api.openai.com/v1/responses") => {
	const visible: string[] = [];
	const r = new Response(Buffer.concat(list.map(packet)), { headers: type == null ? {} : { "Content-Type": type } });
	Object.defineProperty(r, "url", { value: url });
	const outcome = await new SiwcResponses().run(
		turn,
		async () => r,
		new AbortController().signal,
		(s) => visible.push(s),
	);
	return { ...outcome, visible };
};

test("live 200 without MIME: nine deltas and the full 14644 receipt survive", async () => {
	for (const type of [undefined, "Text/Event-Stream; charset=utf-8"]) {
		const r = await run(frames, type);
		assert.equal(r.reply?.text, "好".repeat(9));
		assert.equal(r.visible.length, 9);
		assert.equal(r.usage?.input, 14631);
		assert.equal(r.usage?.output, 13);
	}
});
test("missing MIME requires the exact origin and a matching created frame before publishing", async () => {
	for (const bad of [
		await run(frames, "text/event-stream-no"),
		await run(frames, "text/html"),
		await run(frames, undefined, "https://example.invalid/v1/responses"),
		await run(frames.slice(1)),
		await run([{ ...created, response: { ...response, model: "other" } }, ...frames.slice(1)]),
		await run([{ ...created, response: { ...response, status: "completed" } }, ...frames.slice(1)]),
	]) {
		assert.ok(bad.error);
		assert.equal(bad.reply, undefined);
		assert.deepEqual(bad.visible, []);
	}
	const mixed = await run([created, { ...done, response: { ...done.response, id: "other" } }]);
	assert.equal(mixed.usage, undefined);
	assert.equal(mixed.reply, undefined);
});
test("a rejected answer retains trusted terminal usage even on a headerless stream", async () => {
	const bad = await run([created, added, { ...delta, delta: "different" }, done]);
	assert.ok(bad.error);
	assert.equal(bad.reply, undefined);
	assert.equal(bad.usage?.input, 14631);
	assert.equal((await run([created, added, delta])).usage, undefined);
});
const flush = () => new Promise((resolve) => setImmediate(resolve));
for (const kind of [
	"response.function_call_arguments.delta",
	"response.reasoning_summary_text.delta",
	"response.output_item.done",
	"whitespace",
	"after-preview",
]) {
	test("603s silent reproduction: " + kind + " cannot keep waiting alive", async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		let controller!: ReadableStreamDefaultController<Uint8Array>;
		const stream = new ReadableStream<Uint8Array>({
			start(c) {
				controller = c;
			},
		});
		const abort = new AbortController();
		let ended = false;
		const task = new SiwcResponses()
			.run(
				turn,
				async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
				abort.signal,
				() => {},
			)
			.finally(() => {
				ended = true;
			});
		controller.enqueue(packet(added));
		if (kind === "after-preview") controller.enqueue(packet(delta));
		await flush();
		for (let i = 0; i < 6 && !ended; i++) {
			t.mock.timers.tick(100000);
			await flush();
			if (ended) break;
			controller.enqueue(
				packet(
					kind === "whitespace"
						? { ...delta, delta: "  " }
						: {
								type: kind === "after-preview" ? "response.reasoning_summary_text.delta" : kind,
								output_index: i,
								item: { type: "reasoning" },
								delta: "x",
							},
				),
			);
			await flush();
		}
		t.mock.timers.tick(3000);
		await flush();
		const timedOut = ended;
		abort.abort();
		const result = await task;
		assert.ok(timedOut);
		assert.match(result.error!, /正文|两分钟/);
		assert.equal(result.reply, undefined);
	});
}

test("an explicit extension adds two minutes once, does not replay, and expires with its request", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
	const bridge = new SiwcResponses();
	const stages: string[] = [];
	const localId = "local",
		controller = new AbortController();
	let sends = 0,
		ended = false;
	const task = bridge
		.run(
			{ ...turn, localId },
			async () => {
				sends++;
				return new Promise<Response>(() => {});
			},
			controller.signal,
			() => {},
			(s) => stages.push(s),
		)
		.finally(() => {
			ended = true;
		});
	assert.equal(bridge.extend(localId), false);
	t.mock.timers.tick(65_000);
	assert.equal(bridge.extend("other"), false);
	assert.equal(bridge.extend(localId), true);
	assert.equal(bridge.extend(localId), false);
	t.mock.timers.tick(174_999);
	await flush();
	assert.equal(ended, false);
	t.mock.timers.tick(2);
	await flush();
	assert.equal(ended, true);
	assert.match((await task).error!, /已延长/);
	assert.equal(bridge.extend(localId), false);
	assert.equal(sends, 1);
	assert.deepEqual(stages, ["directExtended"]);
});

test("useful visible text continues through long generations, not just the first three minutes", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const bridge = new SiwcResponses();
	let ch!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			ch = c;
		},
	});
	const task = bridge.run(
		{ ...turn, localId: "reply" },
		async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }),
		new AbortController().signal,
		() => {},
	);
	ch.enqueue(packet(added));
	for (let i = 0; i < 9; i++) {
		t.mock.timers.tick(70_000);
		ch.enqueue(packet({ ...delta, delta: String(i) }));
		await flush();
		assert.equal(bridge.extend("reply"), false);
	}
	const text = "012345678";
	ch.enqueue(packet({ ...done, response: { ...done.response, output: [{type:"message",content:[{type:"output_text",text}]}] } }));
	assert.equal((await task).reply?.text, text);
});

test("bare HTML, JSON and an oversized opening are rejected even before a valid event sequence", async () => {
	for (const prefix of ["<html>bad</html>\n", '{"error":true}\n', ":".repeat(530000) + "\n"]) {
		const r = new Response(Buffer.concat([Buffer.from(prefix), ...frames.map(packet)]));
		Object.defineProperty(r, "url", { value: "https://api.openai.com/v1/responses" });
		const out = await new SiwcResponses().run(
			turn,
			async () => r,
			new AbortController().signal,
			() => assert.fail(),
		);
		assert.equal(out.reply, undefined);
		assert.equal(out.usage, undefined);
	}
});

for (const kind of ["repeat", "blank", "tool", "reasoning", "alternating"]) {
	test("direct stream bounds silence after visible text: " + kind, async (t) => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
		let source!: ReadableStreamDefaultController<Uint8Array>;
		const stream = new ReadableStream<Uint8Array>({ start(c) { source = c; } });
		let sends = 0;
		const phases: unknown[] = [];
		const bridge = new SiwcResponses();
		const task = bridge.run({ ...turn, localId: "wait" }, async () => {
			sends++;
			return new Response(stream, { headers: { "content-type": "text/event-stream" } });
		}, new AbortController().signal, () => {}, (stage, progress) => phases.push({stage, progress}));
		for (const event of [created, added, delta]) source.enqueue(packet(event));
		if (kind === "tool") source.enqueue(packet({ ...added, output_index: 1, item: { type: "function_call", id: "f", name: "write" } }));
		await flush();
		let settled = false;
		void task.then(() => { settled = true; });
		const active = kind === "tool" || kind === "reasoning";
		const limit = active ? 180_000 : kind === "alternating" ? 130_000 : 120_000;
		for (let elapsed = 10000; elapsed < limit; elapsed += 10000) {
			t.mock.timers.tick(10000);
			source.enqueue(packet(active ? {
				type: kind === "tool" ? "response.function_call_arguments.delta" : "response.reasoning_summary_text.delta",
				output_index: 1, delta: "PRIVATE" + elapsed,
			} : { ...delta, delta: kind === "blank" ? " \u200b" : kind === "alternating" && elapsed % 20000 ? "再" : "好" }));
			await flush();
		}
		t.mock.timers.tick(9999);
		await flush();
		assert.equal(settled, false);
		t.mock.timers.tick(1);
		const result = await task;
		assert.equal(result.timeout?.bodyAt, kind === "alternating" ? 10000 : 0);
		assert.match(result.error!, active ? /三分钟/ : /两分钟/);
		assert.equal(sends, 1);
		assert.equal(result.reply, undefined);
		assert.equal(bridge.extend("wait"), false);
		assert.doesNotMatch(JSON.stringify(phases), /PRIVATE/);
		if (kind === "tool") assert.match(JSON.stringify(phases), /"tool":"write"/);
	});
}
