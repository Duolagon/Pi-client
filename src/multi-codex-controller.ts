import type { SubscriptionReport } from "./subscription-trace.ts";
import type { MeterUsage } from "./model-budget.ts";
import { controllerPrompt } from "./multi-controller-input.ts";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subscriptionEnvironment } from "./chatgpt-account.ts";
import { collectCodexTurn, onCodexHostExit } from "./codex-turn.ts";
import type { SubscriptionStage } from "./subscription-trace.ts";

// The native process only chooses Pi actions. Pi executes them with its normal tool permissions.
export const schema = {
	type: "object",
	additionalProperties: false,
	required: ["text", "calls"],
	properties: {
		text: { type: "string" },
		calls: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["name", "arguments"],
				properties: { name: { type: "string" }, arguments: { type: "string" } },
			},
		},
	},
};

export async function runCodexController(
	executable: string,
	model: string,
	effort: string | undefined,
	transcript: string,
	env: NodeJS.ProcessEnv,
	signal: AbortSignal,
	subscription = false,
	record?: (usage: MeterUsage) => Promise<void>,
	windowOverride?: number,
	report?: SubscriptionReport,
	bindWait?: import("./subscription-watch.ts").WaitBinding,
) {
	signal.throwIfAborted();
	const prompt = controllerPrompt(transcript);
	const dir = await mkdtemp(join(tmpdir(), "pi-controller-"));
	const removeWorkspace = () => rm(dir, { recursive: true, force: true, maxRetries: 3 });
	let deferred = false;
	try {
		const output = join(dir, "response.json"),
			format = join(dir, "schema.json");
		await writeFile(format, JSON.stringify(schema), { mode: 0o600 });
		const args = [
			"exec",
			"--ignore-user-config",
			"--ignore-rules",
			"--ephemeral",
			"--skip-git-repo-check",
			"--sandbox",
			"read-only",
			"--disable",
			"shell_tool",
			"--disable",
			"unified_exec",
			"--disable",
			"apps",
			"--disable",
			"plugins",
			"--disable",
			"hooks",
			"-c",
			'web_search="disabled"',
			"-c",
			'forced_login_method="chatgpt"',
			...(subscription ? ["-c", 'model_provider="openai"'] : []),
			// Pass the nominal limit once. Codex applies its own usable percentage.
			...(subscription && windowOverride ? ["-c", "model_context_window=" + windowOverride] : []),
			"--model",
			model,
			...(effort ? ["-c", "model_reasoning_effort=" + JSON.stringify(effort)] : []),
			"--json",
			"--output-schema",
			format,
			"-o",
			output,
			"-",
		];
		const clean = subscription ? subscriptionEnvironment(env) : Object.fromEntries(
			Object.entries(env).filter(([key]) => !key.startsWith("PI_") && key !== "ELECTRON_RUN_AS_NODE"),
		);
		signal.throwIfAborted();
		const proc = spawn(executable, args, {
			cwd: dir,
			env: clean,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
			detached: process.platform !== "win32",
		});
		const result = collectCodexTurn(proc, output, env, signal, subscription, record, report, drained => {
			// Keep the workspace through the CLI's final flush. process.exit()
			// cannot await async removal, so guard it after the process group.
			deferred = true;
			const onExit = () => {
				try { rmSync(dir, { recursive: true, force: true }); } catch { /* Best effort during shutdown. */ }
			};
			const removeGuard = onCodexHostExit(onExit);
			void drained.then(removeWorkspace).catch(onExit).finally(removeGuard);
		}, bindWait);
		if (!signal.aborted) proc.stdin.end(prompt);
		return await result;
	} finally {
		if (!deferred) await removeWorkspace();
	}
}
