import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentProcess } from "./rpc.ts";

/** Probe registered Pi routes, including models supplied by the user's provider extensions. */
export async function probePiRoute(
	provider: string,
	model: string,
	executable: string,
	entry: string,
	env: NodeJS.ProcessEnv,
	signal: AbortSignal,
) {
	const cwd = await mkdtemp(join(tmpdir(), "pi-model-check-"));
	let agent: AgentProcess | undefined;
	try {
		signal.throwIfAborted();
		await new Promise<void>((resolve, reject) => {
			let answered = false;
			const abort = () => reject(new Error("Pi 模型检测已停止或超时。"));
			signal.addEventListener("abort", abort, { once: true });
			agent = new AgentProcess({
				cwd,
				executable,
				entry,
				env,
				args: [
					"--no-session",
					"--no-tools",
					"--no-skills",
					"--no-prompt-templates",
					"--no-context-files",
					"--no-approve",
					"--provider",
					provider,
					"--model",
					model,
				],
				onEvent(event) {
					if (event.type === "desktop_error") reject(new Error(event.message));
					if (event.type === "message_end" && event.message.role === "assistant") {
						const m = event.message;
						if (m.stopReason === "error" || m.stopReason === "aborted")
							reject(new Error(m.errorMessage ?? "Pi 请求失败。"));
						answered =
							m.provider === provider &&
							m.model === model &&
							m.content.some((v) => v.type === "text" && v.text.trim());
					}
					if (event.type === "agent_settled") {
						signal.removeEventListener("abort", abort);
						if (answered) resolve();
						else reject(new Error("Pi 未收到指定模型的有效回复。"));
					}
				},
			});
			void agent.request({ type: "prompt", message: "Reply with OK only. Do not use tools." }).catch(reject);
		});
	} finally {
		await agent?.stop();
		await rm(cwd, { recursive: true, force: true });
	}
}
