import type { MeterUsage } from "./model-budget.ts";
import { controllerPrompt } from "./multi-controller-input.ts";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subscriptionEnvironment } from "./chatgpt-account.ts";
import { createInterface } from "node:readline";
import { killProcessGroup } from "./host-guard.ts";
import { subscriptionFailure, subscriptionFailureKind } from "./subscription-failure.ts";
import { redactDiagnostic } from "./external-errors.ts";

// The native process only chooses Pi actions. Pi executes them with its normal tool permissions.
const schema = {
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
) {
	signal.throwIfAborted();
	const prompt = controllerPrompt(transcript);
	const dir = await mkdtemp(join(tmpdir(), "pi-controller-"));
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
		let tail = "", input = 0, cached = 0, generated = 0;
		let terminal: ReturnType<typeof subscriptionFailureKind> | undefined;
		let lastError: ReturnType<typeof subscriptionFailureKind> | undefined;
		let stopped: "cancel" | "timeout" | undefined;
		// A reasoning turn may emit no incremental text before the final JSON.
		// Allow long silent turns. Never extend the deadline on retries or stderr.
		const minutes = subscription ? 30 : 10;
		const kill = () => {
			if (!proc.pid) return;
			if (proc.exitCode === null && proc.signalCode === null) killProcessGroup(proc.pid);
			else if (process.platform !== "win32") {
				// The leader exited. Only target its isolated group, never a reused PID.
				try { process.kill(-proc.pid, "SIGKILL"); } catch { /* Group already gone. */ }
			}
		};
		const release = () => {
			kill();
			proc.stdin.destroy();
			proc.stdout.destroy();
			proc.stderr.destroy();
		};
		const stop = (reason: "cancel" | "timeout") => {
			if (stopped) return;
			stopped = reason;
			release();
		};
		const cancel = () => stop("cancel");
		const arm = () => setTimeout(() => stop("timeout"), minutes * 60_000);
		let timer = arm();
		let exiting = false;
		let turnStarted = false;
		proc.once("exit", () => {
			exiting = true;
			clearTimeout(timer);
			// Descendants may inherit stdout. Drain pending JSONL briefly, then
			// close inherited pipes without treating a completed turn as a timeout.
			if (!stopped) timer = setTimeout(release, 1000);
		});
		proc.stderr.on("data", bytes => {
			tail = (tail + bytes.toString()).slice(-8000);
		});
		const lines = createInterface({ input: proc.stdout });
		lines.on("line", (line) => {
			try {
				const event = JSON.parse(line);
				const started = event.type === "turn.started" && !turnStarted;
				if (started) turnStarted = true;
				const item = event.item && typeof event.item.id === "string" && /^item\.(?:started|updated|completed)$/.test(event.type);
				if (subscription && !stopped && !exiting && (started || item)) {
					clearTimeout(timer);
					timer = arm();
				}
				if (event.type === "turn.completed" && event.usage) {
					const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
					const tokens = count(event.usage.input_tokens);
					input += tokens;
					cached += Math.min(tokens, count(event.usage.cached_input_tokens));
					generated += count(event.usage.output_tokens);
				}
				if (event.type === "turn.failed" || event.type === "error") {
					const message = String(event.error?.message ?? event.message ?? event.error ?? "");
					const kind = subscriptionFailureKind(message, event.error?.codexErrorInfo ?? event.codexErrorInfo);
					if (event.type === "turn.failed") terminal = kind;
					else if (kind !== "other") lastError = kind;
					if (!subscription) tail = (tail + " " + message).slice(-8000);
				}
			} catch {
				/* The authoritative reply is written separately. */
			}
		});
		const completion = new Promise<void>((resolve, reject) => {
			proc.once("error", error => reject(subscription ? subscriptionFailure("launch") : error));
			proc.once("close", (code, exitSignal) => {
				if (stopped === "cancel") return reject(signal.reason);
				if (stopped === "timeout") {
					const message = subscription
						? `ChatGPT 订阅请求超时，连续 ${minutes} 分钟未收到新进展，已停止本次等待。请检查任务状态后手动重试。未切换至 API。`
						: "Codex 主控调用超过 10 分钟，已停止。";
					return reject(new DOMException(message, "TimeoutError"));
				}
				if (code === 0 && terminal === undefined) return resolve();
				if (!subscription) return reject(new Error("Codex 主控调用失败：" + redactDiagnostic(tail, env).slice(-1000)));
				const kind = terminal && terminal !== "other" ? terminal
					: exitSignal ? "interrupted" : lastError ?? subscriptionFailureKind(tail);
				reject(subscriptionFailure(kind));
			});
		});
		proc.stdin.on("error", () => {}); // An early CLI exit is reported with its native diagnostic.
		process.once("exit", kill);
		signal.addEventListener("abort", cancel, { once: true });
		try {
			if (signal.aborted) cancel();
			else proc.stdin.end(prompt);
			await completion;
		} finally {
			clearTimeout(timer);
			process.removeListener("exit", kill);
			signal.removeEventListener("abort", cancel);
			lines.close();
			if (record && (input || generated)) await record({ input: input - cached, cacheRead: cached, output: generated, cacheWrite: 0, cost: 0 });
		}
		signal.throwIfAborted();
		let reply;
		try {
			reply = JSON.parse(await readFile(output, "utf8"));
		} catch (error) {
			throw subscription ? subscriptionFailure("protocol") : error;
		}
		signal.throwIfAborted();
		return { reply, input, cached, generated };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
