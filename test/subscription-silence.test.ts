import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeTurn } from "../src/subscription-session.ts";
import { subscriptionReporter, type SubscriptionTrace } from "../src/subscription-trace.ts";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/compat";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
async function turn(t: TestContext) {
	const start = 1_700_000_000_000;
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
	t.mock.method(performance, "now", () => Date.now() - start);
	const dir = mkdtempSync(join(tmpdir(), "pi-silence-"));
	const receipts: unknown[] = [];
	let extend: (() => boolean) | undefined;
	const samples: SubscriptionTrace[] = [],
		calls: string[] = [];
	const ctrl = new AbortController();
	let text = "",
		stopped = false;
	const connection = {
		dir,
		thread: "thread",
		unguard() {},
		packet: undefined as undefined | ((method: string, p: unknown) => void),
		rpc: {
			close: async () => {},
			request: async (method: string) => {
				calls.push(method);
				return { turn: { id: "turn", status: "inProgress" } };
			},
		},
	};
	const id = "sub:10000000-1000-4000-a000-000000000001";
	const hooks = {
		id,
		text: (d: string) => {
			text += d;
		},
		usage() {},
	};
	const result = nativeTurn(connection as never, "synthetic", {
		signal: ctrl.signal,
		hooks,
		report: subscriptionReporter(id, 1, (s) => samples.push(s)),
		record: async (r: unknown) => {
			receipts.push(r);
		},
		bindWait: (fn: () => boolean) => {
			extend = fn;
			return () => {
				extend = undefined;
			};
		},
	} as never)
		.catch((e) => e)
		.finally(() => {
			stopped = true;
		});
	const tick = async (ms: number) => {
		t.mock.timers.tick(ms);
		await flush();
	};
	t.after(async () => {
		ctrl.abort();
		await flush();
		await tick(1600);
		await result;
		rmSync(dir, { recursive: true, force: true });
	});
	const send = (method: string, args: object) =>
		connection.packet?.(method, { threadId: "thread", turnId: "turn", ...args });
	const item = { id: "a", type: "agentMessage", phase: "final_answer" };
	const delta = (delta: string) => send("item/agentMessage/delta", { itemId: "a", delta });
	await flush();
	await tick(2112);
	for (const name of ["r1", "r2"]) {
		for (const method of ["item/started", "item/completed"]) send(method, { item: { id: name, type: "reasoning" } });
	}
	await tick(6307);
	send("item/started", { item });
	await tick(1);
	delta('{"text":"开始处理');
	return {
		result,
		receipts,
		extend: () => extend?.(),
		send,
		delta,
		tick,
		samples,
		item,
		hooks,
		calls,
		text: () => text,
		stopped: () => stopped,
	};
}
for (const kind of [
	"disconnect",
	"spaces",
	"trailing",
	"tool",
	"repeat",
	"alternating",
	"tool replay",
	"item noise",
	"invisible",
	"variation",
]) {
	test("603s native stall after five events and first text: " + kind, async (t) => {
		const f = await turn(t);
		if (kind === "trailing") f.delta('","calls":[]}');
		if (kind.startsWith("tool")) f.delta('","calls":[{"name":"write","arguments":"');
		for (let i = 0; i < 60 && !f.stopped(); i++) {
			await f.tick(10000);
			if (kind === "item noise") f.send("item/started", { item: { type: "reasoning", id: "new" + i } });
			else if (kind !== "disconnect")
				f.delta(
					kind === "tool"
						? "PRIVATE" + i
						: kind === "variation"
						? "\ufe0f"
						: kind === "invisible"
						? "\u200b"
						: kind === "alternating"
						? i % 2
							? "again"
							: "loop"
						: kind.includes("repeat") || kind === "tool replay"
						? "repeat"
						: " "
				);
		}
		assert.ok(f.stopped(), "must not still be waiting at 603 seconds");
		const error = await f.result;
		assert.equal(error.name, "TimeoutError");
		assert.equal(isRetryableAssistantError({ stopReason: "error", errorMessage: error.message }), false);
		assert.equal(f.calls.filter((c) => c === "turn/start").length, 1);
		assert.equal(f.calls.filter((c) => c === "turn/interrupt").length, 1);
		assert.ok(!f.samples.some((s) => s.stage === "parsed"));
		assert.doesNotMatch(JSON.stringify(f.samples), /PRIVATE|开始处理|arguments/);
		const end = f.samples.find((s) => s.stage === "timeout")!;
		assert.ok(end.elapsedMs <= 188420);
		if (kind === "tool") {
			assert.equal(end.progress?.tool, "write");
			assert.ok(end.progress!.toolChars > 0);
			assert.equal(f.text(), "开始处理");
		}
	});
}
test("a final item without turn completion uses the 10s confirmation deadline", async (t) => {
	const f = await turn(t);
	f.send("item/completed", { item: { ...f.item, text: '{"text":"开始处理","calls":[]}' } });
	await f.tick(9999);
	assert.ok(!f.samples.some((s) => s.stage === "protocol"));
	await f.tick(1);
	assert.ok(f.samples.some((s) => s.stage === "protocol"));
	assert.equal(f.calls.filter((c) => c === "thread/turns/list").length, 1);
});
test("useful text streams past ten minutes without a retry or early tool delivery", async (t) => {
	const f = await turn(t);
	for (let n = 0; n < 10; n++) {
		await f.tick(70000);
		f.delta(String(n));
		assert.ok(!f.stopped());
	}
	f.delta('","calls":[]}');
	const item = { ...f.item, text: '{"text":"开始处理0123456789","calls":[]}' };
	f.send("item/completed", { item });
	f.send("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 12, outputTokens: 8 } } });
	f.send("turn/completed", { turn: { id: "turn", status: "completed", items: [item] } });
	await flush();
	await f.tick(1501);
	assert.equal((await f.result).reply.text, f.text());
	assert.equal(f.calls.filter((c) => c === "turn/start").length, 1);
});

test("a user may extend once after a preview, without restarting the request or its timers", async (t) => {
	const f = await turn(t);
	await f.tick(59999);
	assert.equal(f.extend(), false);
	await f.tick(1);
	assert.equal(f.extend(), true);
	assert.equal(f.extend(), false);
	await f.tick(179999);
	assert.equal(f.calls.includes("turn/interrupt"), false);
	await f.tick(1);
	assert.equal(f.extend(), undefined);
	assert.equal(f.calls.filter((s) => s === "turn/interrupt").length, 1);
	f.delta("must not publish");
	f.send("turn/completed", { turn: { id: "turn", status: "interrupted" } });
	const receipt = { tokenUsage: { total: { inputTokens: 12, outputTokens: 8 } } };
	f.send("thread/tokenUsage/updated", receipt);
	f.send("thread/tokenUsage/updated", receipt);
	assert.match((await f.result).message, /已延长/);
	assert.equal(f.text(), "开始处理");
	assert.deepEqual(f.receipts, [{ input: 12, output: 8, cacheRead: 0, cacheWrite: 0, cost: 0 }]);
	assert.ok(f.samples.some((s) => s.stage === "interruptConfirmed"));
	assert.equal(f.calls.filter((s) => s === "turn/start").length, 1);
});

test("fresh body ends extension, another gap gets only the ordinary deadline", async (t) => {
	const f = await turn(t);
	await f.tick(61000);
	assert.equal(f.extend(), true);
	await f.tick(125000);
	f.delta("新的正文");
	await f.tick(119999);
	assert.equal(f.extend(), false);
	assert.equal(f.calls.includes("turn/interrupt"), false);
	await f.tick(1);
	await f.tick(1501);
	assert.equal((await f.result).name, "TimeoutError");
	assert.ok(f.samples.some((s) => s.stage === "interruptUnconfirmed"));
	assert.equal(f.receipts.length, 0);
});

test("escaped quotes and split tool headers can only expose approved counters", async () => {
	const { SubscriptionText } = await import("../src/subscription-output.ts");
	const { parseSubscriptionTrace } = await import("../src/subscription-trace.ts");
	const decoder = new SubscriptionText();
	const calls = [
		{ name: "write", arguments: JSON.stringify({ content: 'a"\\中' }) },
		{ name: "PRIVATE", arguments: '"hidden"' },
	];
	let text = "",
		args = "";
	for (const ch of JSON.stringify({ text: "正文", calls })) {
		text += decoder.push(ch);
		args += decoder.argumentDelta;
	}
	assert.equal(text, "正文");
	assert.equal(args, calls.map((c) => JSON.stringify(c.arguments).slice(1, -1)).join(""));
	assert.equal(decoder.toolName, undefined);
	const id = "sub:10000000-1000-4000-a000-000000000001";
	const progress = {
		start: 1,
		packetAt: 8,
		activeAt: 7,
		toolAt: 7,
		bodyAt: 2,
		extension: "available",
		bodyChars: 2,
		toolChars: 7,
		tool: "PRIVATE",
		arguments: "hidden",
	};
	const trace = { id, attempt: 1, stage: "nativeTool", items: 0, lastItemMs: 0, retries: 0, elapsedMs: 8, progress };
	const sample = parseSubscriptionTrace(JSON.stringify(trace));
	assert.equal(sample?.progress?.toolChars, 7);
	assert.doesNotMatch(JSON.stringify(sample), /PRIVATE|hidden/);
	for (const invalid of [{ activeAt: 9 }, { bodyAt: 8 }, { toolChars: -1 }, { extension: 1 }, { toolAt: 0 }]) {
		assert.equal(
			parseSubscriptionTrace(JSON.stringify({ ...trace, progress: { ...progress, ...invalid } })),
			undefined
		);
	}
});
