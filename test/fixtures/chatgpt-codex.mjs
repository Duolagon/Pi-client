#!/usr/bin/env node
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const root = dirname(process.argv[1]);
const account = join(root, "login-mode");
let mode;
try { mode = readFileSync(account, "utf8"); } catch { mode = "apiKey"; }
if (args[0] === "--version") console.log("codex-cli 0.140.0");
else if (args[0] === "login") {
	if (!args[1]) writeFileSync(account, "chatgpt");
	else console.error(mode === "chatgpt" ? "Logged in using ChatGPT" : "Logged in using an API key");
} else if (args.includes("--help")) {
	console.log("--ignore-user-config --ignore-rules --ephemeral --output-schema --listen stdio://");
} else if (args[0] === "app-server") {
	const stream = existsSync(join(root, "subscription-stream"));
	const threadId = "pi-fixture-thread";
	let turns = 0;
	const notify = (method, params) => console.log(JSON.stringify({ method, params: { threadId, ...params } }));
	for await (const line of createInterface({ input: process.stdin })) {
		const { id, method, params } = JSON.parse(line);
		if (id == null) continue;
		if (stream && method === "thread/read") {
			console.log(JSON.stringify({ id, result: { thread: { id: threadId, ephemeral: true } } }));
			continue;
		}
		if (stream && method === "thread/start") {
			assert.equal(mode, "chatgpt");
			assert.equal(process.env.OPENAI_API_KEY, undefined);
			assert.equal(process.env.PI_DESKTOP_CONNECTIONS, undefined);
			assert.ok(args.includes("--forced-login-method") && args[args.indexOf("--forced-login-method") + 1] === "chatgpt");
			assert.equal(params.model, "gpt-fixture-2");
			assert.equal(params.modelProvider, "openai");
			assert.equal(params.approvalPolicy, "never");
			assert.equal(params.sandbox, "read-only");
			assert.equal(params.ephemeral, true);
			assert.equal(params.isolatedDynamicTools, true);
			assert.deepEqual(params.dynamicTools, []);
			assert.deepEqual(params.environments, []);
			assert.equal(params.config.web_search, "disabled");
			assert.equal(params.config.model_context_window, 872000);
			appendFileSync(join(root, "stream-events"), "thread\n");
			console.log(JSON.stringify({ id, result: {
				isolatedDynamicTools: true, model: params.model, modelProvider: "openai", approvalPolicy: "never",
				sandbox: { type: "readOnly", networkAccess: false }, thread: { id: threadId, ephemeral: true }, instructionSources: [],
			} }));
			continue;
		}
		if (stream && method === "turn/start") {
			assert.equal(params.threadId, threadId);
			assert.equal(params.input.length, 1);
			assert.equal(params.input[0].type, "text");
			assert.ok(params.outputSchema?.properties?.text && params.outputSchema?.properties?.calls);
			const input = params.input[0].text;
			const payload = JSON.parse(input);
			turns++;
			const steps = join(root, "process-steps");
			if (existsSync(steps)) {
				// A tool declaration change can start a new isolated thread. Count
				// fixture steps across threads, without relying on thread reuse.
				const step = readFileSync(steps, "utf8").split("\n").length;
				const last = payload.messages.at(-1);
				assert.equal(last.role, [null, "user", "toolResult", "toolResult", "user", "toolResult", "toolResult"][step]);
				if (step === 4) assert.match(JSON.stringify(last), /要/);
				if (step >= 2 && payload.tools) assert.ok(payload.tools.some(t => t.name === "ProcessQuery"));
				const query = { name: "ProcessQuery", arguments: '{"pid":1}' };
				const reply = [
					null,
					{ text: "", calls: [{ name: "ToolSearch", arguments: '{"query":"select:ProcessQuery"}' }] },
					{ text: "", calls: [query] },
					{ text: "是否复测？", calls: [] },
					{ text: "完成后复测负载。", calls: [{ name: "read", arguments: '{"path":"operation.txt"}' }] },
					{ text: "", calls: [query] },
					{ text: "复测完成", calls: [] },
				][step];
				appendFileSync(steps, step + "\n");
				const turnId = "turn-" + turns;
				const turn = { id: turnId, status: "inProgress", items: [], error: null };
				console.log(JSON.stringify({ id, result: { turn } }));
				const item = { id: "m-" + turns, type: "agentMessage", phase: "final_answer", text: JSON.stringify(reply) };
				notify("item/started", { turnId, item: { ...item, text: "" } });
				notify("item/completed", { turnId, item });
				notify("thread/tokenUsage/updated", { turnId, tokenUsage: {
					total: { inputTokens: 40 * turns, cachedInputTokens: 0, outputTokens: 5 * turns, totalTokens: 45 * turns },
				} });
				notify("turn/completed", { turn: { ...turn, status: "completed", items: [item] } });
				continue;
			}
			if (turns === 1) {
				assert.ok(payload.system && payload.tools?.length);
				assert.match(JSON.stringify(payload.messages.at(-1)), /SUB_FIRST/);
			} else {
				assert.ok(turns === 2 || turns === 3);
				assert.deepEqual(Object.keys(payload), ["messages"]);
				assert.equal(payload.messages.length, 1);
				assert.equal(payload.messages[0].role, "user");
				assert.match(JSON.stringify(payload.messages[0]), turns === 2 ? /SUB_NEXT/ : /SUB_TOOL/);
				assert.doesNotMatch(input, /SUB_FIRST|实时片段甲/);
			}
			appendFileSync(join(root, "stream-events"), "turn" + turns + "\n");
			const turnId = "turn-" + turns, itemId = "message-" + turns;
			const turn = { id: turnId, status: "inProgress", items: [], error: null };
			const item = { id: itemId, type: "agentMessage", phase: "final_answer", text: "" };
			console.log(JSON.stringify({ id, result: { turn } }));
			notify("turn/started", { turn });
			if (turns === 2) {
				const intro = { ...item, id: "partial", phase: "partial_answer" };
				notify("item/started", { turnId, item: intro });
				notify("item/completed", { turnId, item: { ...intro, text: JSON.stringify({ text: "后续", calls: [] }) } });
				const deadline = Date.now() + 15000;
				while (!existsSync(join(root, "resume-partial"))) {
					assert.ok(Date.now() < deadline, "validated partial did not reach UI");
					await delay(25);
				}
			}
			notify("item/started", { turnId, item });
			if (turns === 3) {
				for (const delta of ['{"text":"检查文件","ca', 'lls":[{', '"name":"write","arguments":"PRIVATE_TOOL_DATA']) {
					notify("item/agentMessage/delta", { turnId, itemId, delta });
				}
				continue;
			}
			const text = turns === 1 ? "实时片段甲和完整回复乙" : "后续正文丙";
			const output = JSON.stringify({ text, calls: [] });
			const delta = chunk => notify("item/agentMessage/delta", { turnId, itemId, delta: chunk });
			if (turns === 1) {
				const offset = output.indexOf("和完整回复乙");
				delta(output.slice(0, offset));
				// Completion is impossible until the renderer proves that the prefix
				// has reached the transcript and survived a window reload.
				const deadline = Date.now() + 30000;
				while (!existsSync(join(root, "resume-stream"))) {
					assert.ok(Date.now() < deadline, "the partial answer never reached the UI");
					await delay(25);
				}
				delta(output.slice(offset));
			} else delta(output);
			const final = { ...item, text: output };
			notify("item/completed", { turnId, item: final });
			const usage = (inputTokens, cachedInputTokens, outputTokens) => ({
				inputTokens, cachedInputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
				reasoningOutputTokens: 0, cacheWriteInputTokens: 0,
			});
			const last = turns === 1 ? usage(40, 10, 5) : usage(60, 30, 7);
			notify("thread/tokenUsage/updated", { turnId, tokenUsage: {
				last, total: turns === 1 ? last : usage(100, 40, 12), modelContextWindow: 828400,
			} });
			notify("turn/completed", { turn: { ...turn, status: "completed", items: [final] } });
			continue;
		}
		if (method === "account/rateLimits/read") appendFileSync(join(root, "quota-count"), "x");
		const result = {
			initialize: {},
			"account/read": { account: mode === "none" ? null : { type: ["blocked", "retired"].includes(mode) ? "chatgpt" : mode, email: "private@example.invalid" } },
			"model/list": { data: [
				{ model: "gpt-fixture", contextWindow: 272000, hidden: mode === "retired", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "high" }] },
				{ model: "gpt-hidden", hidden: true }, { id: "bad id" }, { id: "gpt-fixture-2", context_window: 500000, effective_context_window_percent: 95, max_context_window: 872000 },
			] },
			"account/rateLimits/read": { ordinaryUsageAllowed: mode !== "blocked", rateLimits: { primary: { usedPercent: 24, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 6 * 86400 } } },
		}[method] ?? {};
		console.log(JSON.stringify({ id, result }));
	}
} else if (args[0] === "exec") {
	appendFileSync(join(root, "exec-count"), "x");
	assert.equal(mode, "chatgpt");
	assert.equal(process.env.OPENAI_API_KEY, undefined);
	assert.equal(process.env.PI_DESKTOP_CONNECTIONS, undefined);
	for (const arg of ['forced_login_method="chatgpt"', 'model_provider="openai"', "--ephemeral", "read-only", "--ignore-user-config", "shell_tool"])
		assert.ok(args.includes(arg), arg);
	const model = args[args.indexOf("--model") + 1];
	assert.ok(["gpt-fixture", "gpt-fixture-2"].includes(model));
	const overrides = args.filter(a => a.startsWith("model_context_window="));
	assert.ok(overrides.length <= 1);
	if (overrides.length) assert.equal(args[args.indexOf(overrides[0]) - 1], "-c");
	appendFileSync(join(root, "window-args"), [model, ...overrides].join(" ") + "\n");
	let input = "";
	process.stdin.setEncoding("utf8");
	for await (const part of process.stdin) input += part;
	const { messages, tools } = JSON.parse(input.slice(input.indexOf("\n") + 1));
	const last = messages.at(-1);
	if (JSON.stringify(last).includes("SUB_WAIT")) {
		console.log(JSON.stringify({type: "turn.started"}));
		writeFileSync(join(root, "wait-cli"), String(process.pid));
		await new Promise(resolve => setTimeout(resolve, 75000));
	}
	if (JSON.stringify(last).includes("SUB_OFFLINE")) {
		await new Promise(resolve => process.stdout.write(JSON.stringify({
			type: "turn.failed", error: { message: "stream disconnected private@example.invalid" },
		}) + "\n", resolve));
		process.exit(1);
	} else if (JSON.stringify(last).includes("EXHAUSTED")) {
		console.error("usage limit private@example.invalid");
		process.exit(1);
	}
	const stuck = JSON.stringify(last).includes("SUB_STUCK");
	if (stuck) {
		console.log(JSON.stringify({ type: "turn.started" }));
		console.log(JSON.stringify({ type: "item.completed", item: { id: "i1", type: "reasoning", text: "private@example.invalid" } }));
		writeFileSync(join(root, "stuck-cli"), String(process.pid));
		await new Promise(resolve => setTimeout(resolve, 1200));
	}
	const read = tools.length > 0 && JSON.stringify(last).includes("READ_SEED");
	writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify({
		text: stuck ? "SUB_STUCK_DELIVERED" : read ? "" : last.role === "toolResult" && JSON.stringify(last).includes("seed-content") ? "SUB_READ_OK" : "SUB_REPLY_OK",
		calls: read ? [{ name: "read", arguments: JSON.stringify({ path: "seed.txt" }) }] : [],
	}));
	console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 40, cached_input_tokens: 10, output_tokens: 5 } }));
	if (stuck) await new Promise(resolve => setTimeout(resolve, 75000));
} else process.exit(2);
