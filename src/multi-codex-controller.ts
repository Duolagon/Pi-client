import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
) {
	signal.throwIfAborted();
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
		const clean = Object.fromEntries(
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
					input = event.usage.input_tokens ?? 0;
					cached = event.usage.cached_input_tokens ?? 0;
					generated = event.usage.output_tokens ?? 0;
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
					: reject(new Error("Codex 主控调用失败：" + redactDiagnostic(tail, env).slice(-1000))),
			);
		});
		proc.stdin.on("error", () => {}); // An early CLI exit is reported with its native diagnostic.
		proc.stdin.end(
			"Act as the main Pi Desktop controller. Use the system instructions and tool declarations in the supplied transcript. Return the next assistant turn. To use Pi tools, return calls with exact tool names and JSON object arguments encoded as strings. Pi will execute and return their results. Use no local Codex tools. Return an empty calls array for a final response.\n" +
				transcript,
		);
		try {
			await completion;
		} finally {
			deadline.removeEventListener("abort", abort);
			lines.close();
		}
		deadline.throwIfAborted();
		return { reply: JSON.parse(await readFile(output, "utf8")), input, cached, generated };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
