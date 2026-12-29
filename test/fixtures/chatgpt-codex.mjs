#!/usr/bin/env node
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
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
	for await (const line of createInterface({ input: process.stdin })) {
		const { id, method } = JSON.parse(line);
		if (id == null) continue;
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
