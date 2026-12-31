import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { planHandler, type PlanAuth } from "../src/siwc-gateway.ts";
import type { WebSocket } from "undici";

const model = "gpt-6.3-astra",
	large = "1".repeat(235659);
const id = () => "sub:" + randomUUID();
type Payload = { input: { role: string; content: string }[]; previous_response_id?: string; store: boolean };
type FakeSocket = {
	readyState: number;
	close(): void;
	onmessage?: ((event: { data: string }) => void) | null;
	onclose?: (() => void) | null;
	send(data: string): void;
};
function harness(mode = "ok") {
	const replay = { type: "response.completed", response: { id: "resp_1", model, status: "completed",
		output: [{ type: "function_call", namespace: "pi", name: "read", call_id: "same", arguments: "{}" }],
		usage: { input_tokens: 20, output_tokens: 1 } } };
	const sent: Payload[] = [],
		sockets: FakeSocket[] = [],
		http: Payload[] = [];
	const life = new AbortController();
	let token = "synthetic";
	const auth = { access: async () => ({ token, accountId: "a", signal: life.signal, models: [{ slug: model }] }) } as PlanAuth;
	const handler = planHandler(
		auth,
		"a",
		[{ id: model, efforts: ["high"] }],
		() => true,
		async (_, init) => {
			http.push(JSON.parse(String(init?.body)));
			if (mode === "replay") return new Response("data: " + JSON.stringify(replay) + "\n\n",
				{ headers: { "content-type": "text/event-stream" } });
			return new Response(null, { status: 503 });
		},
		undefined,
		async () => {
			if (mode === "unavailable") throw Error("cannot connect");
			const socket: FakeSocket = {
				readyState: 1,
				close() {
					this.readyState = 3;
					this.onclose?.();
				},
				send(data: string) {
					sent.push(JSON.parse(data));
					if (mode === "interrupted") return this.close();
					if (mode === "hang") return;
					const response = { id: "resp_" + sent.length, model };
					const emit = (event: unknown) => this.onmessage?.({ data: JSON.stringify(event) });
					emit({ type: "codex.response.metadata", metadata: { opaque: "never published" } });
					emit({ type: "response.created", response: { ...response, status: "in_progress" } });
					if (mode === "replay") return emit(replay);
					emit({
						type: "response.completed",
						response: {
							...response,
							...(mode === "missing-id" ? { id: undefined } : {}),
							status: "completed",
							output: [{ type: "message", content: [{ type: "output_text", text: "yes" }] }],
							usage: mode === "unmetered" ? undefined : { input_tokens: 94215, output_tokens: 13 },
						},
					});
				},
			};
			sockets.push(socket);
			return socket as unknown as WebSocket;
		},
	);
	const first = id();
	const ask = (priorId?: string, text = large, signal = new AbortController().signal) =>
		handler(
			{
				model,
				localId: priorId ? id() : first,
				priorId,
				projection: {
					system: mode === "settings" && priorId ? "updated" : undefined,
					tools: [],
					messages: [
						{ role: "user", content: text },
						...(priorId
							? [
									{ role: "assistant", content: "yes" },
									{ role: "user", content: "继续" },
								]
							: []),
					],
				},
			},
			async (check) => (mode === "blocked" && check.at === "model" ? { customType: "desktop_cancelled", content: "stop" } : undefined),
			signal,
			() => {},
		);
	return {
		ask,
		first,
		life,
		sent,
		sockets,
		http,
		rotate() {
			token += "2";
		},
		handler,
	};
}
for (const httpFirst of [true, false]) {
	test("tool replay stays blocked across transport changes, HTTP first = " + httpFirst, async () => {
		const h = harness("replay");
		const first = await h.ask(undefined, httpFirst ? "short" : large);
		const second = await h.ask(h.first, httpFirst ? large : "short");
		assert.equal(first.reply?.calls[0]?.id, "same");
		assert.equal(second.reply, undefined);
		assert.equal(second.replayed, true);
		assert.equal(h.sent.length, 1);
		assert.equal(h.http.length, 1);
		assert.equal(h.sockets[0].readyState, 3);
		h.handler.close?.();
	});
}

test("235659 characters followed by two characters use one authenticated socket and just the suffix", async () => {
	const h = harness();
	assert.equal((await h.ask()).reply?.text, "yes");
	assert.equal((await h.ask(h.first)).usage?.input, 94215);
	assert.equal(h.sockets.length, 1);
	assert.equal(h.sent[0].store, false);
	assert.equal(h.sent[0].input[0].content, large);
	assert.deepEqual(h.sent[1].input, [{ role: "user", content: "继续" }]);
	assert.equal(h.sent[1].previous_response_id, "resp_1");
	assert.ok(JSON.stringify(h.sent[1]).length < 1000);
	h.life.abort();
	assert.equal(h.sockets[0].readyState, 3);
});
for (const change of ["history", "id", "token", "closed", "settings"])
	test("no stale continuation after " + change, async () => {
		const h = harness(change);
		await h.ask();
		if (change === "token") h.rotate();
		if (change === "closed") h.sockets[0].close();
		await h.ask(change === "id" ? id() : h.first, change === "history" ? large + "x" : large);
		assert.equal(h.sent[1].previous_response_id, undefined);
		assert.equal(h.sent[1].input.length, 3);
		h.handler.close?.();
		assert.ok(h.sockets.every((s) => s.readyState === 3));
	});
test("only a pre-send socket failure may use full HTTP input", async () => {
	const h = harness("unavailable");
	await h.ask();
	assert.equal(h.http.length, 1);
	assert.equal(h.http[0].input[0].content, large);
	assert.equal(h.http[0].previous_response_id, undefined);
	const cut = harness("interrupted");
	assert.ok((await cut.ask()).error);
	assert.equal(cut.sent.length, 1);
	assert.equal(cut.http.length, 0);
});
test("interrupting a socket turn closes it without an HTTP retry", async () => {
	const h = harness("hang");
	const ac = new AbortController();
	const task = h.ask(undefined, large, ac.signal);
	await new Promise((r) => setImmediate(r));
	ac.abort();
	assert.ok((await task).error);
	assert.equal(h.sockets[0].readyState, 3);
	assert.equal(h.http.length, 0);
});

test("a socket terminal without its creation id cannot deliver output or issue a cursor", async () => {
	const h = harness("missing-id");
	const response = await h.ask();
	assert.equal(response.reply, undefined);
	assert.equal(response.usage, undefined);
	assert.equal(h.sockets[0].readyState, 3);
	assert.equal(h.http.length, 0);
});

for (const mode of ["unmetered", "blocked"])
	test("no socket cursor after " + mode + " settlement", async () => {
		const h = harness(mode);
		const outcome = await h.ask();
		if (mode === "blocked") {
			assert.equal(outcome.reply, undefined);
			assert.equal(outcome.usage?.input, 94215);
		} else {
			assert.equal(outcome.reply?.text, "yes");
			assert.equal(outcome.usage, undefined);
		}
		assert.equal(h.sockets[0].readyState, 3);
		await h.ask(h.first);
		assert.equal(h.sent[1].previous_response_id, undefined);
	});

for (const mode of ["no-frame", "metadata", "space", "tool", "completion"]) {
	test("socket after first visible text, 30s packet cadence: " + mode, async t => {
		t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
		const h = harness("hang");
		const flush = () => new Promise(resolve => setImmediate(resolve));
		let settled = false;
		const task = h.ask().then(result => { settled = true; return result; });
		await flush();
		const socket = h.sockets[0];
		const emit = (event: object) => socket.onmessage!({ data: JSON.stringify(event) });
		const response = { id: "resp_test", model, status: "in_progress" };
		const message = { id: "msg", type: "message" };
		const delta = { type: "response.output_text.delta", output_index: 0, item_id: message.id };
		emit({ type: "response.created", response });
		emit({ type: "response.output_item.added", output_index: 0, item: message });
		emit({ ...delta, delta: "start" });
		await flush();
		if (mode === "completion") {
			emit({ type: "response.completed", response: { ...response, status: "completed",
				output: [{ ...message, content: [{ type: "output_text", text: "start" }] }],
				usage: { input_tokens: 10, output_tokens: 1 } } });
			assert.equal((await task).reply?.text, "start");
			h.handler.close?.();
		} else {
			if (mode === "tool") emit({ type: "response.output_item.added", output_index: 1,
				item: { type: "function_call", id: "f", name: "read", call_id: "call_1", namespace: "pi" } });
			const deadline = mode === "tool" ? 180000 : 120000;
			for (let ms = 30000; ms < deadline; ms += 30000) {
				t.mock.timers.tick(30000);
				if (mode === "metadata") emit({ type: "response.in_progress", response });
				if (mode === "space") emit({ ...delta, delta: " " });
				if (mode === "tool") emit({ type: "response.function_call_arguments.delta", output_index: 1, delta: "fragment" + ms });
				await flush();
			}
			t.mock.timers.tick(29999);
			await flush();
			assert.equal(settled, false);
			t.mock.timers.tick(1);
			await flush();
			assert.equal(settled, true);
			const result = await task;
			assert.equal(result.timeout?.bodyChars, 5);
			assert.equal(result.reply, undefined);
			assert.match(result.error!, mode === "tool" ? /三分钟/ : /两分钟/);
			assert.equal(socket.readyState, 3);
			t.mock.timers.tick(603000 - deadline);
		}
		assert.equal(h.sent.length, 1);
		assert.equal(h.http.length, 0);
	});
}
