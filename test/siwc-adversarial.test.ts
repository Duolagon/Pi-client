import assert from "node:assert/strict";
import test from "node:test";
import { planHandler, type PlanAuth } from "../src/siwc-gateway.ts";
import { SiwcResponses, type PlanTurn } from "../src/siwc-responses.ts";

const model = "fixture";
const turn = (system = "demo"): PlanTurn => ({ model, effort: "high", projection: {
	system, tools: [{ name: "read", parameters: { type: "object" } }],
	messages: [{ role: "user", content: "test" }],
} });
const call = { type: "function_call", namespace: "pi", id: "fc_1", name: "read", call_id: "call_1", arguments: '{"path":"b"}', status: "completed" };
const msg = { type: "message", role: "assistant", phase: "final_answer", id: "m", content: [{ type: "output_text", text: "ok" }] };
const added = { type: "response.output_item.added", output_index: 0, item: { ...msg, content: [], status: "in_progress" } };
const delta = { type: "response.output_text.delta", item_id: msg.id, output_index: 0, content_index: 0, delta: "ok" };
const done = (...output: unknown[]) => ({ type: "response.completed", response: {
	id: "response", model, status: "completed", output, usage: { input_tokens: 20, output_tokens: 1 },
} });
// Deliberately place all events in one chunk, including the one after cancellation.
const sse = (...frames: unknown[]) => new Response(frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join(""),
	{ headers: { "content-type": "text/event-stream" } });
const session = () => new AbortController();
const run = (events: unknown[], publish: (text: string) => void = () => {}) =>
	new SiwcResponses().run(turn(), async () => sse(...events), session().signal, publish);

function bridge(network: typeof fetch) {
	const life = session();
	let active = true;
	const auth = {
		access: async (_signal?: AbortSignal, rejected?: string) => ({
			token: rejected ? "fake-renewed" : "fake-initial", accountId: "demo",
			models: [{ slug: model, displayName: model }], signal: life.signal,
		}),
	} as PlanAuth;
	const handle = planHandler(auth, "demo", [{ id: model, efforts: ["high"] }], () => active, network);
	return { handle, deactivate() { active = false; }, life };
}

test("an account change while obtaining a permit prevents dispatch", async () => {
	let sends = 0;
	const host = bridge(async () => { sends++; return sse(done(call)); });
	const result = await host.handle(turn(), async () => { host.deactivate(); return undefined; }, session().signal, () => {});
	assert.equal(sends, 0);
	assert.equal(result.notSent, true);
	assert.equal(result.reply, undefined);
});

test("a refreshed credential cannot resend a request after a new permit denial", async () => {
	let sends = 0, checks = 0;
	const host = bridge(async () => ++sends === 1 ? new Response(null, { status: 401 }) : sse(done(call)));
	const result = await host.handle(turn(), async check => {
		if (check.at === "request" && ++checks === 2) return { customType: "desktop_cancelled", content: "stopped" };
		return undefined;
	}, session().signal, () => {});
	assert.equal(checks, 2);
	assert.equal(sends, 1);
	assert.equal(result.reply, undefined);
});

test("account revocation during a delta prevents tool release even within the same chunk", async () => {
	const host = bridge(async () => sse(added, delta, done(msg, call)));
	const visible: string[] = [];
	const result = await host.handle(turn(), async () => undefined, session().signal, text => {
		visible.push(text);
		host.life.abort();
	});
	assert.deepEqual(visible, ["ok"]);
	assert.equal(result.reply, undefined);
	assert.ok(result.error);
});

test("an account switch during settlement preserves the receipt but suppresses the tool", async () => {
	const host = bridge(async () => sse(done(call)));
	const result = await host.handle(turn(), async check => {
		if (check.at === "model") host.deactivate();
		return undefined;
	}, session().signal, () => {});
	assert.equal(result.usage?.input, 20);
	assert.equal(result.reply, undefined);
	assert.ok(result.error);
});

test("a refusal never authorizes a simultaneous tool call", async () => {
	const refusal = { ...msg, content: [{ type: "refusal", refusal: "declined" }] };
	const result = await run([done(refusal, call)]);
	assert.equal(result.reply?.calls.length ?? 0, 0);
	assert.equal(result.usage?.output, 1);
});

test("a changed tool payload after output_item.done cannot reach execution", async () => {
	const result = await run([
		{ type: "response.output_item.added", output_index: 0, item: { ...call, status: "in_progress", arguments: "" } },
		{ type: "response.output_item.done", output_index: 0, item: { ...call, arguments: '{"path":"a"}' } },
		done(call),
	]);
	assert.equal(result.reply, undefined);
	assert.ok(result.error);
	assert.equal(result.usage?.output, 1);
});

test("unbound and commentary deltas stay out of the preview", async () => {
	const commentary = { ...msg, phase: "commentary" };
	for (const prefix of [[], [{ ...added, item: { ...added.item, phase: "commentary" } }]]) {
		const visible: string[] = [];
		await run([...prefix, delta, done(commentary)], text => visible.push(text));
		assert.deepEqual(visible, []);
	}
});

test("a stateless reasoning turn requests the encrypted continuation field", async () => {
	let included: unknown;
	await new SiwcResponses().run(turn(), async request => {
		included = "include" in request ? request.include : undefined;
		return sse(done(msg));
	}, session().signal, () => {});
	assert.ok(Array.isArray(included) && included.includes("reasoning.encrypted_content"));
});

for (const system of ["demo", ""]) {
	test("consecutive tool turns retain their immediate reasoning with " + (system ? "nonempty" : "empty") + " instructions", async () => {
		const responses = new SiwcResponses();
		const request = turn(system);
		const replay: boolean[] = [];
		for (let i = 1; i <= 5; i++) {
			const item = { ...call, id: "fc_" + i, call_id: "call_" + i };
			const result = await responses.run(request, async body => {
				replay.push(body.input.some(part => part.type === "reasoning" && part.encrypted_content === "opaque_" + (i - 1)));
				const completed = done({ type: "reasoning", encrypted_content: "opaque_" + i, summary: [] }, item);
				completed.response.id = "response_" + i;
				return sse(completed);
			}, session().signal, () => {});
			assert.equal(result.reply?.calls[0]?.id, item.call_id);
			assert.doesNotMatch(JSON.stringify(result), /opaque_/);
			request.projection.messages.push(
				{ role: "assistant", content: [{ type: "toolCall", id: item.call_id, name: item.name, arguments: { path: "b" } }] },
				{ role: "toolResult", toolCallId: item.call_id, content: "ok" },
			);
		}
		assert.deepEqual(replay, [false, true, true, true, true]);
	});
}

test("a duplicate arriving during settlement cannot be delivered or metered twice", async () => {
	const host = bridge(async () => sse(done(call)));
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let settlements = 0;
	const run = () => host.handle(turn(), async check => {
		if (check.at === "model" && ++settlements === 1) {
			entered.resolve();
			await release.promise;
		}
	}, session().signal, () => {});
	const first = run();
	await entered.promise;
	const second = await run();
	release.resolve();
	assert.equal((await first).reply?.calls.length, 1);
	assert.equal(second.reply, undefined);
	assert.equal(second.replayed, true);
	assert.equal(settlements, 1);
	host.handle.close?.();
});
