import assert from "node:assert/strict";
import test from "node:test";
import type { Model, Message } from "@earendil-works/pi-ai";
import { runAgentLoop } from "@earendil-works/pi-agent-core";
import { nativeControllerProvider, subscriptionProvider } from "../src/multi-controller-provider.ts";
import { SiwcResponses } from "../src/siwc-responses.ts";

// Use Pi's actual dispatcher, including its schema check, beforeToolCall and the
// next model request. Only the external transport and the tool effects are fake.
for (const route of ["cli", "subscription", "direct"]) {
	test(route + " hands projected, hidden, unavailable and denied calls to Pi once", async () => {
		const executed: string[] = [];
		type Projection = {
			tools: { name: string }[];
			messages: { role: string; toolName?: string; toolCallId?: string; isError?: boolean; content: { text: string }[] }[];
		};
		const histories: Projection[] = [];
		const bridge = new SiwcResponses();
		const batch = [
			["write", {}], ["ProcessQuery", {}], ["unauthorized", {}],
			["WorktreeList", {}], ["ProcessQuery", { pid: "invalid" }],
		] as const;
		const invoke = async (_: string, body: Record<string, unknown>) => {
			const projection = body.projection ?? JSON.parse(String(body.transcript));
			histories.push(projection);
			if (histories.length > 2) throw Error("unexpected replay");
			const calls = histories.length === 1 ? batch.map(([name, args], i) =>
				({ name, arguments: JSON.stringify(args), id: "call_" + i })) : [];
			const text = calls.length ? "" : "finished";
			if (route !== "direct") return { reply: { text, calls } };
			const result = await bridge.run({ model: "fixture", projection }, async request => {
				if (histories.length === 2) {
					const receipts = request.input.filter(item => item.type === "function_call_output");
					assert.equal(receipts.length, batch.length);
					assert.match(String(receipts[2].output), /^\[Pi tool error\]\n.*unauthorized.*not found/);
					assert.equal(receipts[0].output, "mock");
				}
				const output = calls.length ? calls.map(({ id, ...call }) =>
					({ type: "function_call", namespace: "pi", call_id: id, ...call })) :
					[{ type: "message", content: [{ type: "output_text", text }] }];
				const event = { type: "response.completed", response: { id: "r", status: "completed", model: "fixture",
					usage: { input_tokens: 10, output_tokens: 2 }, output } };
				return new Response("data: " + JSON.stringify(event) + "\n\n", { headers: { "content-type": "text/event-stream" } });
			}, new AbortController().signal, () => {});
			if (result.error) throw Error(result.error);
			return { reply: result.reply };
		};
		const provider = route === "cli" ? nativeControllerProvider("fixture", undefined, invoke) :
			subscriptionProvider([{ id: "fixture", efforts: [] }], invoke, undefined, route === "direct");
		const tools = ["write", "ProcessQuery", "WorktreeList"].map(name => ({
			name, label: name, description: name,
			parameters: { type: "object", properties: { pid: { type: "integer" } } },
			async execute() {
				executed.push(name);
				return { content: [{ type: "text" as const, text: "mock" }], details: {} };
			},
		}));
		const output = await runAgentLoop([{ role: "user", content: "要", timestamp: 1 }], { messages: [], tools }, {
			model: provider.models![0] as Model<string>, convertToLlm: m => m as Message[],
			transformContext: async messages => messages.map(m => m.role === "system" ?
				{ ...m, toolsAdded: m.toolsAdded?.filter(t => t.name === "write") } : m),
			beforeToolCall: async ({ toolCall }) => toolCall.name === "WorktreeList" ? { block: true, reason: "revoked" } : undefined,
		}, () => {}, undefined, provider.streamSimple!);
		const last = output.at(-1);
		assert.ok(last?.role === "assistant");
		assert.equal(last.stopReason, "stop", last.errorMessage);
		assert.deepEqual(executed, ["write", "ProcessQuery"]);
		assert.deepEqual(histories[0].tools.map(t => t.name), ["write"]);
		assert.equal(histories.length, 2);
		const results = histories[1].messages.filter(m => m.role === "toolResult");
		assert.deepEqual(results.map(m => [m.toolName, m.isError]), batch.map(([name], i) => [name, i >= 2]));
		assert.match(results[2].content[0].text, /not found/);
		assert.match(results[3].content[0].text, /revoked/);
		assert.equal(new Set(results.map(m => m.toolCallId)).size, batch.length);
	});
}
