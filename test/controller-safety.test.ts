import assert from "node:assert/strict";
import test from "node:test";
import { runAgentLoop } from "@earendil-works/pi-agent-core";
import type { Message, Model } from "@earendil-works/pi-ai";
import { nativeControllerProvider, subscriptionProvider } from "../src/multi-controller-provider.ts";
import { SiwcResponses, type PlanRequest, type PlanTurn } from "../src/siwc-responses.ts";

const signal = new AbortController().signal;
const turn: PlanTurn = { model: "fixture", projection: { messages: [{ role: "user", content: "test" }], tools: [] } };
const tool = (name = "write", id = "1", args = {}) => ({
	type: "function_call", namespace: "pi", name, call_id: "call_" + id, id: "fc_" + id,
	status: "completed", arguments: JSON.stringify(args),
});
const text = { type: "message", content: [{ type: "output_text", text: "finished" }] };
const event = (step: string, item: unknown, output_index = 0) => ({ type: "response.output_item." + step, item, output_index });
const start = (item = tool()) => event("added", { ...item, arguments: "", status: "in_progress" });
const delta = { type: "response.function_call_arguments.delta", output_index: 0, item_id: "fc_1", delta: "{}" };
function response(id: string, output: unknown[], before: unknown[] = []) {
	const frames = [{ type: "response.created", response: { id, status: "in_progress" } }, ...before,
		{ type: "response.completed", response: { id, status: "completed", output, usage: { input_tokens: 20, output_tokens: 3 } } }];
	return new Response(frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
}

for (const full of [false, true]) {
	test("one delivery per response even concurrently, full stream = " + full, async () => {
		const bridge = new SiwcResponses();
		const run = (id: string, runner = bridge) => runner.run(turn, async () =>
			response(id, [tool()], full ? [start(), delta, event("done", tool())] : []), signal, () => {});
		const pair = await Promise.all([run("same"), run("same")]);
		assert.equal(pair.filter(r => r.reply).length, 1);
		assert.match(pair.find(r => r.error)?.error ?? "", /重复/);
		assert.ok((await run("different")).reply, "new response may reuse a call id");
		assert.ok((await run("same", new SiwcResponses())).reply, "independent engine");
		assert.ok((await run("same")).error);
	});
}

for (const [label, before] of Object.entries({
	"added read, no done, final write": [start(tool("read")), delta],
	"added read, done and final write": [start(tool("read")), delta, event("done", tool())],
	"done read, final write": [event("done", tool("read"))],
	"changed namespace": [start({ ...tool(), namespace: "other" }), event("done", tool())],
	"changed call": [start({ ...tool(), call_id: "other" }), event("done", tool())],
	"changed item": [start({ ...tool(), id: "other" }), event("done", tool())],
	"misdirected arguments": [start(), { ...delta, item_id: "other" }, event("done", tool())],
	"argument replacement": [start(), { ...delta, delta: '{"x":1}' }, event("done", tool())],
	"argument done replacement": [start(), { ...delta, type: "response.function_call_arguments.done", arguments: '{"x":1}' }, event("done", tool())],
	"duplicate index": [start(tool("read")), start(), event("done", tool())],
	"moved tool": [event("added", tool("read"), 2)],
	"unfinished tool": [start(), delta],
	"changed item type": [event("added", { type: "message", id: "fc_1" }), event("done", tool())],
})) {
	test("reject entire batch and retain usage on " + label, async () => {
		const result = await new SiwcResponses().run(turn, async () => response("r", [tool(), tool("read","2")], before), signal, () => {});
		assert.equal(result.reply, undefined);
		assert.ok(result.error);
		assert.equal(result.usage?.output, 3);
	});
}

const names = ["查询", "docs.search", "docs_search", "M".repeat(120)];
test("historical dotted tool and result survive a switch to a subscription without live tools", async () => {
	const messages = [...turn.projection.messages, { role: "assistant", content: [{ type: "toolCall", name: "docs.search", id: "old", arguments: {} }] },
		{ role: "toolResult", toolCallId: "old", content: "done" }, { role: "user", content: "continue" }];
	let sent: PlanRequest | undefined;
	const result = await new SiwcResponses().run({ ...turn, projection: { tools: [], messages } }, async req => {
		sent = req;
		return response("r", [text]);
	}, signal, () => {});
	assert.ok(sent);
	assert.ok(result.reply);
	assert.equal(sent.tools.length, 0);
	assert.match(String(sent.input[1].name), /^[\w-]{1,64}$/);
	assert.equal(sent.input[1].call_id, sent.input[2].call_id);
	assert.equal(sent.input[2].output, "done");
});

type Route = "cli" | "subscription" | "direct";
async function exercise(route: Route, next: (n: number, declared: string[]) => ReturnType<typeof tool>[], available = ["write", "read"], same = false) {
	const executed: string[] = [], requests: PlanRequest[] = [];
	const bridge = new SiwcResponses();
	let count = 0;
	const invoke = async (_: string, body: Record<string, unknown>) => {
		const n = ++count;
		if (n > 14) throw Error("fixture ceiling");
		if (route !== "direct") {
			const calls = next(n, JSON.parse(String(body.transcript)).tools.map((t: { name: string }) => t.name));
			return { reply: { text: calls.length ? "" : "finished", calls } };
		}
		const result = await bridge.run(body as PlanTurn, async req => {
			requests.push(req);
			const calls = next(n, req.tools[0].tools.map(t => String(t.name)));
			return response(same ? "same" : "r_" + n, calls.length ? calls : [text]);
		}, signal, () => {});
		if (result.error) throw Error(result.error);
		return { reply: result.reply };
	};
	const provider = route === "cli" ? nativeControllerProvider("fixture", undefined, invoke) :
		subscriptionProvider([{ id: "fixture", efforts: [] }], invoke, undefined, route === "direct");
	const tools = available.map(name => ({ name, label: name, description: name, parameters: { type: "object", properties: {}, additionalProperties: true },
		async execute() { executed.push(name); return { content: [{ type: "text" as const, text: "ok" }], details: {} }; } }));
	const messages = await runAgentLoop([{ role: "user", timestamp: 1, content: "test" }], { messages: [], tools },
		{ model: provider.models![0] as Model<string>, convertToLlm: m => m as Message[] }, () => {}, undefined, provider.streamSimple!);
	const last = messages.at(-1);
	assert.ok(last?.role === "assistant");
	return { executed, count, last, requests, errors: messages.filter(m => m.role === "toolResult" && m.isError).length };
}

test("terminal-only replay cannot execute a second write through Pi", async () => {
	const result = await exercise("direct", n => n <= 2 ? [tool()] : [], undefined, true);
	assert.deepEqual(result.executed, ["write"]);
	assert.equal(result.count, 2);
	assert.match(result.last.errorMessage!, /重复/);
});
for (const route of ["cli", "subscription", "direct"] as const) {
	test(route + " bounds missing-tool attempts even when ids change", async () => {
		const result = await exercise(route, n => n <= 12 ? [tool("Missing", String(n))] : []);
		assert.equal(result.count, 2);
		assert.equal(result.errors, 2);
		assert.match(result.last.errorMessage!, /连续/);
	});
	test(route + " blocks repeated mixed batches with new ids, reordered calls and keys", async () => {
		const result = await exercise(route, n => {
			const missing = tool("Missing", "m" + n);
			const write = tool("write", String(n), n === 1 ? { x: 1, y: 2 } : { y: 2, x: 1 });
			return n === 1 ? [write, missing] : n <= 3 ? [missing, write] : [];
		});
		assert.deepEqual(result.executed, ["write"]);
		assert.equal(result.count, 2);
		assert.match(result.last.errorMessage!, /重复/);
	});
	test(route + " allows a repair, then legitimate repeated work", async () => {
		const result = await exercise(route, n => n === 1 ? [tool("Missing")] : n <= 4 ? [tool("read", String(n))] : []);
		assert.equal(result.last.stopReason, "stop", result.last.errorMessage);
		assert.deepEqual(result.executed, ["read", "read", "read"]);
	});
	test(route + " round trips Unicode, punctuation and long names through Pi", async () => {
		const result = await exercise(route, (n, declared) => n === 1 ? declared.map((name, i) => tool(name, String(i))) : [], names);
		assert.equal(result.last.stopReason, "stop", result.last.errorMessage);
		assert.deepEqual(result.executed, names);
		if (route === "direct") {
			const wire = result.requests[0].tools[0].tools.map(t => t.name);
			assert.equal(new Set(wire).size, names.length);
			for (const name of wire) assert.match(String(name), /^[\w-]{1,64}$/);
			assert.deepEqual(result.requests[1].input.filter(t => t.type === "function_call").map(t => t.name), wire);
		}
	});
}

test("recovery remembers earlier successful members across intervening failures", async () => {
	const result = await exercise("direct", n => n === 1 ? [tool(), tool("Missing", "2")] :
		n === 2 ? [tool("Alternate", "3")] : n === 3 ? [tool("write", "4")] : []);
	assert.deepEqual(result.executed, ["write"]);
	assert.match(result.last.errorMessage!, /重复/);
});

test("changing argument values or cycling missing names cannot loop indefinitely", async () => {
	for (const cycle of [false, true]) {
		const result = await exercise("direct", n => n <= 12 ?
			[tool(cycle && n % 2 ? "Alternate" : "Missing", String(n), { attempt: n })] : []);
		assert.ok(result.count <= 6);
		assert.match(result.last.errorMessage!, /连续/);
	}
});

test("aliases cannot collide with real names or leak into a different request", async () => {
	const bridge = new SiwcResponses();
	const run = async (tools: string[]) => {
		let aliases: string[] = [];
		const result = await bridge.run({ ...turn, projection: { ...turn.projection, tools: tools.map(name => ({ name, parameters: {} })) } },
			async req => {
				aliases = req.tools[0].tools.map(t => t.name);
				return response("r_" + tools.length, aliases.map((alias, i) => tool(alias, String(i))));
			}, signal, () => {});
		assert.deepEqual(result.reply?.calls.map(c => c.name), tools);
		return aliases;
	};
	const [alias] = await run(["查询"]);
	const both = await run([alias, "查询"]);
	assert.equal(both[1], alias);
	assert.notEqual(both[0], alias);
	const unknown = await bridge.run(turn, async () => response("other", [tool(alias)]), signal, () => {});
	assert.equal(unknown.reply, undefined);
});

test("only completed, consistently identified tool calls can execute", async () => {
	for (const before of [
		[{ ...start(tool("read")), output_index: -1 }],
		[{ ...start(tool("read")), output_index: undefined }],
		[start(), event("done", tool()), delta],
		[start(), event("done", tool()), event("done", tool())],
		[{ ...start(), sequence_number: 1 }, { ...event("done", tool("read")), sequence_number: 1 }, event("done", tool())],
	]) {
		const result = await new SiwcResponses().run(turn, async () => response("r", [tool()], before), signal, () => {});
		assert.equal(result.reply, undefined);
		assert.equal(result.usage?.input, 20);
	}
});

test("parallel interleaved tool streams keep their arguments and identities", async () => {
	const a = tool("read", "1", { path: "甲" }), b = tool("write", "2", { path: "乙" });
	const result = await new SiwcResponses().run(turn, async () => response("r", [a, b], [
		start(a), { ...start(b), output_index: 1 }, { ...delta, delta: a.arguments.slice(0, 4) },
		{ ...delta, item_id: b.id, output_index: 1, delta: b.arguments }, event("done", b, 1),
		{ ...delta, delta: a.arguments.slice(4) },
		{ ...delta, type: "response.function_call_arguments.done", arguments: a.arguments }, event("done", a),
	]), signal, () => {});
	assert.deepEqual(result.reply?.calls.map(c => [c.name, c.arguments]), [[a.name, a.arguments], [b.name, b.arguments]]);
});

test("original mixed write and missing batches stop before a second effect", async () => {
	const result = await exercise("direct", n => n <= 3 ? [tool("write", "new_" + n), tool("Missing", "unknown_" + n)] : []);
	assert.equal(result.count, 2);
	assert.deepEqual(result.executed, ["write"]);
	assert.equal(result.errors, 1);
	assert.match(result.last.errorMessage!, /重复/);
});

test("a new response can request the same write independently after success", async () => {
	const result = await exercise("direct", n => n <= 2 ? [tool()] : []);
	assert.equal(result.count, 3);
	assert.deepEqual(result.executed, ["write", "write"]);
	assert.equal(result.last.stopReason, "stop");
});

test("missing identity, reused item or call ids never release a partial batch", async () => {
	for (const [id, calls] of [
		["", [tool()]],
		["valid", [tool(), { ...tool("read", "2"), id: "fc_1" }]],
		["valid", [tool(), { ...tool("read", "2"), call_id: "call_1" }]],
	] as const) {
		const result = await new SiwcResponses().run(turn, async () => response(id, [...calls]), signal, () => {});
		assert.equal(result.reply, undefined);
		assert.equal(result.usage?.output, 3);
	}
});

test("replay protection outlives reasoning cache rollover and a text reply", async () => {
	const bridge = new SiwcResponses();
	const run = (id: string, output: unknown[]) => bridge.run(turn, async () => response(id, output), signal, () => {});
	for (let i = 0; i < 128; i++) assert.ok((await run("response_" + i, [tool()])).reply);
	assert.ok((await run("finish", [text])).reply);
	assert.equal((await run("response_0", [tool("read", "new_id")])).replayed, true);
});
