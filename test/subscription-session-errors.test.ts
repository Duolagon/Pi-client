import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { MeterUsage } from "../src/model-budget.ts";
import { controllerTranscript, type ControllerMessage } from "../src/multi-controller-input.ts";
import type { SubscriptionHooks } from "../src/multi-controller-provider.ts";
import { SubscriptionSession } from "../src/subscription-session.ts";
import type { SubscriptionStage } from "../src/subscription-trace.ts";

// Keep the process and its pipes open after an incomplete exchange. A client
// that only reacts to EOF would otherwise pass the missing-notification cases.
const server = `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = entry => appendFileSync(new URL("events", import.meta.url), entry + "\\n");
if (process.argv[2] === "exec") {
    log("exec");
    for await (const _chunk of process.stdin) {}
    writeFileSync(process.argv[process.argv.indexOf("-o") + 1], JSON.stringify({ text: "legacy", calls: [] }));
    const model = process.argv[process.argv.indexOf("--model") + 1];
    const tokens = { input_tokens: 40, cached_input_tokens: 10, output_tokens: 5 };
    if (model === "legacy-cache") tokens.cache_write_input_tokens = 6;
    if (model === "legacy-invalid") tokens.cache_write_input_tokens = 80;
    if (model === "legacy-zero") Object.assign(tokens, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
    if (model === "legacy-failure") {
        console.log(JSON.stringify({ type: "turn.failed", error: { message: "stream disconnected" } }));
        process.exit(1);
    }
    if (model !== "legacy-absent") console.log(JSON.stringify({ type: "turn.completed", usage: tokens }));
    process.exit(0);
}
if (process.argv[2] !== "app-server") { log("unexpected " + process.argv[2]); process.exit(1); }
const threadId = "thread-" + process.pid;
const error = { message: "stream disconnected private@example.invalid", codexErrorInfo: "responseStreamDisconnected" };
const usage = (inputTokens, cachedInputTokens, outputTokens) =>
    ({ inputTokens, cachedInputTokens, outputTokens, totalTokens: inputTokens + outputTokens });
let turns = 0, active;
const post = (method, data) => console.log(JSON.stringify({ method, params: { threadId, ...data } }));
const proof = usage(40, 10, 5);
const receipt = turnId => post("thread/tokenUsage/updated", { turnId, tokenUsage: { total: proof, last: proof } });
for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id == null) continue;
    const reply = result => console.log(JSON.stringify({ id, result }));
    if (method === "account/read") reply({ account: { type: "chatgpt" } });
    else if (method === "thread/read") {
        if (active?.mode === "close-before-reuse") post("thread/closed", {});
        reply({ thread:{ id: threadId, ephemeral:true } });
    }
    else if (method === "thread/start") {
        log("thread");
        if (params.model === "malformed") { reply({ error }); continue; }
        if (params.model.startsWith("legacy")) { reply({}); continue; }
        if (["offline", "invalid-model", "unsupported"].includes(params.model)) {
            const message = params.model === "offline" ? error.message : params.model === "invalid-model" ?
                "model_not_found" : "unknown field isolatedDynamicTools";
            console.log(JSON.stringify({ id, error: { code: -32602, message } }));
            continue;
        }
        reply({ model: params.model, modelProvider: "openai", approvalPolicy: "never",
            isolatedDynamicTools: true, thread: { id: threadId, ephemeral: true },
            sandbox: { type: "readOnly", networkAccess: params.model === "unsafe" }, instructionSources: [] });
    } else if (method === "turn/interrupt") {
        reply({});
        if (active?.mode === "cancel-ack" && active.turn.id === params.turnId) {
            log("interrupt");
            setTimeout(() => {
                log("interrupted");
                post("turn/completed", { turn: { ...active.turn, status: "interrupted" } });
            }, 100);
            setTimeout(() => receipt(params.turnId), 250);
        }
    } else if (method === "thread/turns/list") {
        if (active?.mode === "reconcile") {
            log("checked");
            reply({ data: [{ ...active.turn, status: "completed", items: [active.item] }] });
        } else reply({ data: [] });
    } else if (method === "turn/start") {
        const input = JSON.parse(params.input[0].text);
        const mode = input.messages.at(-1).content;
        log(mode + " " + (input.system ? "full " : "delta ") + input.messages.length);
        if (mode === "csv" || mode === "继续") log("bytes " + Buffer.byteLength(params.input[0].text));
        const turnId = "t" + ++turns;
        const notify = (method, data) => console.log(JSON.stringify({ method, params: { threadId, turnId, ...data } }));
        if (mode === "closed-before-ack") { post("thread/closed", {}); continue; }
        if (mode === "failed-start") {
            reply({ turn: { id: turnId, status: "failed", error, items: [] } });
            continue;
        }
        const turn = { id: turnId, status: "inProgress", error: null, items: [] };
        active = { mode, turn };
        if (mode === "early") {
            const fake = { type: "agentMessage", id: "foreign", phase: "final_answer" };
            notify("item/started", { item: fake, threadId: "wrong" });
            notify("item/started", { item: fake, turnId: "wrong" });
            notify("item/started", { item: { ...fake, phase: "commentary" } });
            notify("item/agentMessage/delta", { itemId: fake.id, delta: JSON.stringify({ text: "secret" }) });
            notify("item/started", { item: { ...fake, id: "item-" + turns } });
            notify("item/agentMessage/delta", { itemId: "item-" + turns, delta: JSON.stringify({ text: "ok", calls: [] }) });
        }
        reply({ turn });
        notify("turn/started", { turn });
        if (mode === "error-only" || mode === "contradiction") {
            notify("error", { willRetry: false, error });
            if (mode === "error-only") continue;
        }
        if (mode === "quotas") {
            post("account/updated", { authMode: "chatgpt", reason: "workspaceRoutingReady" });
            post("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: -1 } } });
            post("account/rateLimits/updated", {
                accountId: "hidden", rateLimits: { limitId: "codex", limitName: "private@example.invalid",
                    primary: { usedPercent: 25, windowDurationMins: 300, account: "hidden" } },
            });
        }
        if (mode === "logged-out" || mode === "account-changed") {
            post("account/updated", { authMode: mode === "logged-out" ? null : "apikey" });
            post("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 72 } } });
        }
        if (mode === "thread-closed") { post("thread/closed", {}); continue; }
        if (mode === "system-error") { post("thread/status/changed", { status: { type: "systemError" } }); continue; }
        if (mode === "late-failure") {
            notify("error", { willRetry: false, error });
            setTimeout(() => receipt(turnId), 250);
            continue;
        }
        if (mode === "reroute") {
            notify("model/rerouted", { fromModel: "fixture", toModel: "other" });
            notify("model/verification", { verifications: ["trustedAccessForCyber"] });
            notify("model/safetyBuffering/updated", { model: "other", showBufferingUi: true });
            notify("model/safetyBuffering/updated", { model: "other", showBufferingUi: false });
        }
        if (["unknown", "partial", "partial-text", "partial-tool"].includes(mode)) {
            const intro = { type: "agentMessage", id: "prev", phase: mode === "unknown" ? null : "partial_answer", text: "" };
            notify("item/started", { item: intro });
            intro.text = mode === "partial-text" ? JSON.stringify({ text: "intro", calls: [] }) :
                mode === "partial-tool" ? JSON.stringify({ text: "", calls: [{ name: "write", arguments: "{}" }] }) : "intro";
            notify("item/agentMessage/delta", { itemId: intro.id, delta: intro.text });
            notify("item/completed", { item: intro });
        }
        if (mode === "duplicate") notify("error", { willRetry: true, error });
        const item = { type: "agentMessage", id: "item-" + turns, phase: "final_answer", text: "" };
        active.item = item;
        if (mode === "legacy-phase") item.phase = null;
        if (mode === "foreign-close") post("thread/closed", { threadId: "not-ours" });
        notify("item/started", { item });
        item.text = JSON.stringify({ text: "ok", calls: [] });
        if (mode === "csv") {
            const text = Array.from({length:180}, (_, i) => (i+1) + ",示例").join("\\n");
            item.text = JSON.stringify({ text, calls: [] });
            for (let i = 0; i < item.text.length; i += 9)
                notify("item/agentMessage/delta", { itemId: item.id, delta: item.text.slice(i, i + 9) });
        } else if (mode !== "early") notify("item/agentMessage/delta", { itemId: item.id, delta: item.text });
        if (mode.startsWith("cancel")) continue;
        if (mode === "changed") item.text = JSON.stringify({ text: "ok", calls: [{ name: "write", arguments: "{}" }] });
        notify("item/completed", { item });
        const last = turns === 2 || mode === "follow-up" ? usage(60, 30, 7) : usage(40, 10, 5);
        // A reused thread includes the previous 45 tokens in its new aggregate.
        const total = mode === "last-only" ? undefined : turns === 1 ? last : usage(100, 40, 12);
        const tokenUsage = { total, last };
        if (mode === "slow-confirm" || mode === "reconcile") {
            receipt(turnId);
            if (mode === "slow-confirm") setTimeout(() =>
                notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } }), 3300);
            continue;
        }
        if (mode === "late-usage" || mode === "absent") {
            notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } });
            if (mode === "late-usage") setTimeout(() => { receipt(turnId); receipt(turnId); }, 250);
            continue;
        }
        if (mode === "reroute") {
            last.cacheWriteInputTokens = 4;
            tokenUsage.modelContextWindow = 828400;
        }
        if (mode === "stale-before" || mode === "stale-after") {
            const prior = usage(40, 10, 5);
            const replay = () => notify("thread/tokenUsage/updated", { tokenUsage: { total: prior, last: prior } });
            if (mode === "stale-before") replay();
            notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } });
            if (mode === "stale-after") replay();
            setTimeout(() => notify("thread/tokenUsage/updated", { tokenUsage }), 25);
            continue;
        }
        notify("thread/tokenUsage/updated", { tokenUsage });
        if (mode === "duplicate") notify("thread/tokenUsage/updated", { tokenUsage });
        if (mode === "after-close") {
            notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } });
            post("thread/closed", {});
            continue;
        }
        if (mode !== "missing-end")
            notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } });
    } else reply({});
}
`;

async function fixture(t: TestContext, messages: ControllerMessage[] = []) {
	const root = await mkdtemp(join(tmpdir(), "pi-native-errors-"));
	const updates: unknown[] = [];
	const session = new SubscriptionSession((params: unknown) => { updates.push(params); });
	t.after(async () => {
		await session.close();
		await rm(root, { recursive: true, force: true });
	});
	const executable = join(root, "codex.mjs");
	await writeFile(executable, server, { mode: 0o700 });
	const receipts: MeterUsage[] = [];
	const stages: SubscriptionStage[] = [];
	const cancel = new AbortController();
	let previousId: string | undefined;
	const previews: string[] = [];
	const attempts: SubscriptionHooks[] = [];
	const run = async (mode: string, change = "") => {
		if (change === "history") messages[0].content = "edited";
		messages.push({ role: "user", content: mode });
		const hooks: SubscriptionHooks = { id: mode, previousId: change === "branch" ? "other" : previousId, text(delta) { previews.push(delta); if (mode.startsWith("cancel")) cancel.abort(); }, usage() {} };
		attempts.push(hooks);
		const result = await session.run({
			executable, model: change === "model" ? "other" : change.startsWith("legacy") || ["unsafe", "offline", "invalid-model", "unsupported", "malformed"].includes(change) ? change : "fixture",
			effort: change === "effort" ? "high" : undefined, windowOverride: change === "window" ? 872000 : undefined,
			env: { PATH: process.env.PATH, HOME: root }, hooks,
			transcript: controllerTranscript(change === "system" ? "new" : "offline", change === "tools" ? [{ name: "read" }] : [], messages),
			signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(mode === "missing-end" ? 16000 : 7500)]),
			record: async usage => { receipts.push(usage); },
			report: stage => stages.push(stage),
		});
		const content = [{ type: "text" as const, text: result.reply.text }];
		hooks.commit?.(content);
		messages.push({ role: "assistant", content });
		previousId = hooks.id;
		return result.reply.text;
	};
	const events = async () => (await readFile(join(root, "events"), "utf8")).trim().split("\n");
	return { run, receipts, stages, events, previews, attempts, updates };
}

const first = { input: 30, cacheRead: 10, output: 5, cacheWrite: 0, cost: 0 };
const second = { input: 30, cacheRead: 30, output: 7, cacheWrite: 0, cost: 0 };

describe("native subscription terminal events and accounting", { concurrency: true }, () => {
	for (const mode of ["error-only", "failed-start", "contradiction"]) {
		test(mode + " rejects without waiting for EOF, disclosing the diagnostic or replaying via exec", async t => {
			const { run, events, stages } = await fixture(t);
			await assert.rejects(run(mode), (error: Error) => {
				assert.match(error.message, /网络.*未切换至 API/);
				assert.doesNotMatch(error.message, /private@example|stream disconnected/);
				return true;
			});
			assert.ok(!stages.includes("cancel") && !stages.includes("parsed"));
			assert.deepEqual(await events(), ["thread", mode + " full 1"]);
		});
	}

	test("a final item without turn/completed has a bounded confirmation wait and keeps the receipt", async t => {
		const { run, receipts, stages, events } = await fixture(t);
		const start = performance.now();
		await assert.rejects(run("missing-end"), /回复缺失或无效.*未切换至 API/);
		assert.ok(performance.now() - start >= 2900, "allow the server time to confirm completion");
		assert.ok(stages.includes("firstText") && !stages.includes("parsed") && !stages.includes("cancel"));
		assert.deepEqual(receipts, [first]);
		assert.deepEqual(await events(), ["thread", "missing-end full 1"]);
	});

	test("last-only usage retires the thread so its next aggregate cannot charge the same tokens twice", async t => {
		const { run, receipts, events } = await fixture(t);
		assert.equal(await run("last-only"), "ok");
		assert.equal(await run("follow-up"), "ok");
		assert.deepEqual(receipts, [first, second]);
		assert.deepEqual(await events(), ["thread", "last-only full 1", "thread", "follow-up full 3"]);
	});

	test("a retryable notification and duplicate usage still yield one receipt per turn", async t => {
		const { run, receipts, stages, events } = await fixture(t);
		assert.equal(await run("duplicate"), "ok");
		assert.deepEqual(receipts, [first]);
		assert.ok(stages.includes("retry"));
		assert.equal(await run("follow-up"), "ok");
		assert.deepEqual(receipts, [first, second]);
		assert.deepEqual(await events(), ["thread", "duplicate full 1", "follow-up delta 1"]);
	});

	for (const mode of ["stale-before", "stale-after"]) {
		test(mode + " completion: a replayed baseline cannot suppress the next receipt", async t => {
			const { run, receipts, events } = await fixture(t);
			assert.equal(await run("initial"), "ok");
			assert.equal(await run(mode), "ok");
			assert.deepEqual(await events(), ["thread", "initial full 1", mode + " delta 1"]);
			assert.deepEqual(receipts, [first, second]);
		});
	}
});

test("a stale branch, edited history or changed controller settings never inherit the preceding thread", async t => {
	for (const change of ["branch", "history", "system", "tools", "model", "effort", "window"]) {
		const { run, events } = await fixture(t);
		await run("initial");
		await run("follow-up", change);
		assert.deepEqual(await events(), ["thread", "initial full 1", "thread", "follow-up full 3"], change);
	}
});

test("early delta is bound to its acknowledged turn and commentary stays private", async t => {
	const { run, previews } = await fixture(t);
	assert.equal(await run("early"), "ok");
	assert.deepEqual(previews, ["ok"]);
});

test("a different final tool payload is rejected even when its visible text matches", async t => {
	const { run, events } = await fixture(t);
	await assert.rejects(run("changed"), /回复缺失或无效/);
	assert.deepEqual(await events(), ["thread", "changed full 1"]);
});

test("a thread with network access cannot receive the transcript or fall back to exec", async t => {
	const { run, events } = await fixture(t);
	await assert.rejects(run("initial", "unsafe"), /回复缺失或无效/);
	assert.deepEqual(await events(), ["thread"]);
});

test("180 CSV rows stream without duplication and a two-character follow-up omits the entire long prefix", async t => {
	const { run, previews, stages, events } = await fixture(t, [
		{ role: "user", content: "history ".repeat(48_000) },
		{ role: "assistant", content: "ready" },
	]);
	const output = await run("csv");
	assert.equal(output.split("\n").length, 180);
	assert.ok(previews.length > 100);
	assert.equal(previews.join(""), output);
	assert.ok(stages.indexOf("firstText") < stages.indexOf("completed"));
	await run("继续");
	const log = await events();
	assert.equal(log[1], "csv full 3");
	assert.ok(Number(log[2].slice(6)) > 384000);
	assert.equal(log[3], "继续 delta 1");
	assert.equal(Number(log[4].slice(6)), Buffer.byteLength(JSON.stringify({ messages: [{ role: "user", content: "继续" }] })));
});

test("abort on the first visible native delta never waits for a terminal item or resends the request", async t => {
	const { run, stages, previews, events, receipts } = await fixture(t);
	await assert.rejects(run("cancel"), { name: "AbortError" });
	assert.deepEqual(previews, ["ok"]);
	assert.deepEqual(receipts, []);
	assert.ok(stages.includes("cancel") && stages.includes("interruptUnconfirmed") && !stages.includes("interruptConfirmed"));
	assert.deepEqual(await events(), ["thread", "cancel full 1"]);
});

describe("native subscription compatibility boundaries", { concurrency: 6 }, () => {
	for (const mode of ["thread-closed", "system-error", "closed-before-ack"]) {
		test(mode + " without turn ID stops an active request and never resends it", async t => {
			const f = await fixture(t);
			await assert.rejects(f.run(mode), /未切换至 API/);
			assert.ok(!f.stages.includes("cancel") && !f.stages.includes("legacy"));
			assert.equal(f.attempts[0].unconfirmed, true);
			assert.deepEqual(await f.events(), ["thread", mode + " full 1"]);
		});
	}

	test("a valid late completion still authorizes a visible answer", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("slow-confirm"), "ok");
		assert.ok(f.stages.includes("confirming"));
		assert.deepEqual(f.receipts, [first]);
	});

	test("reconcile only the acknowledged turn when the terminal notification is lost", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("reconcile"), "ok");
		assert.ok((await f.events()).includes("checked"));
		assert.deepEqual(f.receipts, [first]);
	});

	for (const mode of ["unknown", "partial", "partial-text", "partial-tool", "legacy-phase"]) {
		test(mode + " exposes only validated answer text and never partial tool payloads", async t => {
			const f = await fixture(t);
			const output = await f.run(mode);
			assert.equal(output, mode === "partial-text" ? "intro\n\nok" : "ok");
			assert.equal(f.previews.join(""), output);
			if (mode.startsWith("partial")) assert.ok(f.stages.includes("partial"));
		});
	}

	test("routing, buffering and verification remain observable and cache writes are not double counted", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("reroute"), "ok");
		for (const stage of ["rerouted", "buffering", "buffered", "verification"] as const) assert.ok(f.stages.includes(stage));
		assert.equal(f.attempts[0].actualModel, "other");
		assert.equal(f.attempts[0].contextWindow, 828400);
		assert.deepEqual(f.receipts, [{ ...first, input: 26, cacheWrite: 4, actualModel: "other" }]);
	});

	test("one late receipt is retained on success and on failure", async t => {
		for (const mode of ["late-usage", "late-failure"]) {
			const f = await fixture(t);
			if (mode === "late-usage") assert.equal(await f.run(mode), "ok");
			else await assert.rejects(f.run(mode), /网络/);
			assert.deepEqual(f.receipts, [first]);
			assert.ok(!f.attempts[0].unconfirmed);
		}
	});

	test("success without a receipt has explicitly unknown usage", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("absent"), "ok");
		assert.equal(f.attempts[0].unconfirmed, true);
		assert.deepEqual(f.receipts, []);
	});

	test("cancellation requires an interrupted event to confirm and still accepts the late receipt", async t => {
		const f = await fixture(t);
		await assert.rejects(f.run("cancel-ack"), { name: "AbortError" });
		assert.deepEqual(await f.events(), ["thread", "cancel-ack full 1", "interrupt", "interrupted"]);
		assert.ok(f.stages.includes("interruptConfirmed") && !f.stages.includes("interruptUnconfirmed"));
		assert.deepEqual(f.receipts, [first]);
	});

	test("the compatibility mode records only explicit capability downgrade reasons", async t => {
		for (const [model, reason] of [["legacy", "legacyUnsupported"], ["unsupported", "legacyMethod"]] as const) {
			const f = await fixture(t);
			assert.equal(await f.run("initial", model), "legacy");
			assert.ok(f.stages.includes(reason) && f.stages.includes("legacy"));
			assert.deepEqual(await f.events(), ["thread", "exec"]);
		}
	});

	test("foreign closures are ignored and a valid answer survives closure without reusing a retired thread", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("foreign-close"), "ok");
		assert.equal(await f.run("after-close"), "ok");
		assert.equal(await f.run("follow-up"), "ok");
		assert.deepEqual(await f.events(), ["thread", "foreign-close full 1", "after-close delta 1", "thread", "follow-up full 5"]);
	});

	test("a queued close between delivery and reuse retires the thread before any new turn", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("close-before-reuse"), "ok");
		assert.equal(await f.run("follow-up"), "ok");
		assert.deepEqual(await f.events(), ["thread", "close-before-reuse full 1", "thread", "follow-up full 3"]);
	});

	test("non-capability startup errors never downgrade to exec", async t => {
		for (const [model, error] of [["offline", /网络/], ["invalid-model", /模型/], ["malformed", /回复缺失或无效/]] as const) {
			const f = await fixture(t);
			await assert.rejects(f.run("initial", model), error);
			assert.deepEqual(await f.events(), ["thread"]);
			assert.ok(!f.stages.includes("legacy"));
		}
	});
});

describe("legacy receipts and app-server account notifications", { concurrency: 4 }, () => {
	test("legacy input includes both cache reads and writes without duplicating tokens", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("initial", "legacy-cache"), "legacy");
		assert.deepEqual(f.receipts, [{ ...first, input: 24, cacheWrite: 6 }]);
		assert.ok(!f.attempts[0].unconfirmed);
	});

	test("a confirmed zero receipt stays distinct from missing usage", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("initial", "legacy-zero"), "legacy");
		assert.deepEqual(f.receipts, [{ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }]);
		assert.ok(!f.attempts[0].unconfirmed);
	});

	for (const model of ["legacy-absent", "legacy-invalid", "legacy-failure"]) {
		test(model + " leaves usage unconfirmed and does not emit a guessed receipt", async t => {
			const f = await fixture(t);
			if (model === "legacy-failure") await assert.rejects(f.run("initial", model), /网络/);
			else assert.equal(await f.run("initial", model), "legacy");
			assert.equal(f.attempts[0].unconfirmed, true);
			assert.deepEqual(f.receipts, []);
			assert.ok(f.stages.includes("unconfirmed"));
		});
	}

	test("the native session forwards only sanitized live quota updates", async t => {
		const f = await fixture(t);
		assert.equal(await f.run("quotas"), "ok");
		assert.deepEqual(f.updates, [{ rateLimits: { limitId: "codex", primary: { usedPercent: 25, windowDurationMins: 300 } } }]);
		assert.equal(await f.run("follow-up"), "ok");
		assert.ok(f.stages.includes("reuse"));
	});

	for (const mode of ["logged-out", "account-changed"]) {
		test(mode + " invalidates the active thread and ignores any following reply and quota frames", async t => {
			const f = await fixture(t);
			await assert.rejects(f.run(mode), /登录/);
			assert.deepEqual(f.updates, []);
			assert.deepEqual(f.previews, []);
			assert.equal(await f.run("follow-up"), "ok");
			assert.deepEqual(await f.events(), ["thread", mode + " full 1", "thread", "follow-up full 2"]);
		});
	}
});
