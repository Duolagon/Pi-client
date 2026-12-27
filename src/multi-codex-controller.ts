import type { MeterUsage } from "./model-budget.ts";
import { controllerPrompt } from "./multi-controller-input.ts";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subscriptionEnvironment } from "./chatgpt-account.ts";
import { createInterface } from "node:readline";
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
		const proc = spawn(executable, args, {
			cwd: dir,
			env: clean,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]);
		const abort = () => {
			proc.kill("SIGKILL");
		};
		deadline.addEventListener("abort", abort, { once: true });
		if (deadline.aborted) abort();
		let tail = "",
			input = 0,
			cached = 0,
			generated = 0;
		proc.stderr.on("data", (bytes) => {
			tail = (tail + bytes.toString()).slice(-8000);
		});
		const lines = createInterface({ input: proc.stdout });
		lines.on("line", (line) => {
			try {
				const event = JSON.parse(line);
				if (event.type === "turn.completed" && event.usage) {
					const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
					const tokens = count(event.usage.input_tokens);
					input += tokens;
					cached += Math.min(tokens, count(event.usage.cached_input_tokens));
					generated += count(event.usage.output_tokens);
				}
				if (event.type === "error") tail = (tail + " " + String(event.message)).slice(-8000);
			} catch {
				/* The authoritative reply is written separately. */
			}
		});
		const completion = new Promise<void>((resolve, reject) => {
			proc.once("error", reject);
			proc.once("close", (code) =>
				code === 0
					? resolve()
					: reject(new Error(subscription
						? /usage.?limit|quota|rate.?limit|out of credits|429|exceeded your/i.test(tail)
							? "ChatGPT 订阅额度不足或已限流。请查看订阅用量，稍后再试。未切换至 API。"
							: "ChatGPT 订阅请求失败。请检查 Codex 登录、网络和所选模型，未切换至 API。"
						: "Codex 主控调用失败：" + redactDiagnostic(tail, env).slice(-1000))),
			);
		});
		proc.stdin.on("error", () => {}); // An early CLI exit is reported with its native diagnostic.
		proc.stdin.end(prompt);
		try {
			await completion;
		} finally {
			deadline.removeEventListener("abort", abort);
			lines.close();
			if (record && (input || generated)) await record({ input: input - cached, cacheRead: cached, output: generated, cacheWrite: 0, cost: 0 });
		}
		deadline.throwIfAborted();
		return { reply: JSON.parse(await readFile(output, "utf8")), input, cached, generated };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
