#!/usr/bin/env node
// Minimal stream-json peer for the real packaged Claude SDK helper.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { messageText, patchToken } from "./helpers/multi-role-wire.mjs";

if (process.argv.includes("--version")) { console.log("Claude Code 2.1.0"); process.exit(0); }
const session = randomUUID();
const flag = key => {
	const paired = process.argv.find(arg => arg.startsWith(key + "="));
	if (paired) return paired.slice(key.length + 1);
	const index = process.argv.indexOf(key);
	return index >= 0 ? process.argv[index + 1] : undefined;
};
for await (const line of createInterface({ input: process.stdin })) {
	const message = JSON.parse(line);
	if (message.type === "control_request") {
		console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id,
			response: { models: [], commands: [], agents: [], account: {} } } }));
		continue;
	}
	if (message.type !== "user") continue;
	const prompt = messageText(message.message);
	const mode = flag("--permission-mode");
	const model = flag("--model"), effort = flag("--effort");
	let result;
	if (mode === "default" && prompt.startsWith("ROLE_WRITE ")) {
		const token = prompt.split(" ")[1];
		writeFileSync("multi-role.txt", `role-patch-${token}\n`);
		result = `wrote:${token}:${model}:${effort}`;
	} else if (mode === "plan" && prompt.startsWith("Review this patch independently")) {
		result = `reviewed:${patchToken(prompt)}:${model}:${effort}`;
	} else throw new Error("Unexpected Claude prompt or permission mode: " + mode);
	console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: session,
		uuid: randomUUID(), result, stop_reason: "end_turn", total_cost_usd: 0, usage: { input_tokens: 5, output_tokens: 2 } }));
}
