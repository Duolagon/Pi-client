import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RpcSessionState } from "@earendil-works/pi-coding-agent";
import type { ExternalAdapter, ExternalSessionOptions, ExternalTurnResult } from "./external-types.ts";
import { AgentProcess } from "./rpc.ts";
import { piWorkerReadTools } from "./permission-types.ts";
import { buildSeatbeltProfile, probeSeatbeltSupport, resolveGitWorktreeWritablePaths } from "./sandbox.ts";

/** Run registered Pi models inside the same checkpoint and notification lifecycle as CLI tasks. */
interface PiWorkerOptions {
	entry: string;
	extension: string;
	directory: string;
	/** Build the worker env; the host writes connection key files under keysDir. */
	environment(keysDir: string): NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>;
	offline?(): boolean;
}
export class PiModelAdapter implements ExternalAdapter {
	private options: PiWorkerOptions;
	constructor(options: PiWorkerOptions) {
		this.options = options;
	}

	async open(options: ExternalSessionOptions) {
		const split = options.model?.indexOf("/") ?? -1;
		if (split < 1 || !options.model?.slice(split + 1)) throw new Error("请选择 Pi 模型及服务商。");
		const provider = options.model.slice(0, split),
			model = options.model.slice(split + 1);
		const sessionId = options.resumeSessionId ?? randomUUID();
		if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(sessionId)) throw new Error("Pi 任务会话标识无效。");
		const directory = join(this.options.directory, sessionId);
		await mkdir(directory, { recursive: true, mode: 0o700 });
		if (options.resumeSessionId && !(await readdir(directory)).some((file) => file.endsWith(".jsonl")))
			throw new Error("原 Pi 子任务会话文件已丢失。");
		const scratch = await mkdtemp(join(directory, "runtime-"));
		let agent: AgentProcess | undefined;
		let resolve: ((result: ExternalTurnResult) => void) | undefined, reject: ((error: Error) => void) | undefined;
		let text = "";
		const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
		const close = async () => {
			await agent?.stop();
			await rm(scratch, { recursive: true, force: true });
		};
		try {
			const readOnly = options.policy.mode === "read" || options.policy.mode === "plan";
			const env = await this.options.environment(join(scratch, "keys"));
			env.PI_DESKTOP_CHILD = "1";
			env.PI_DESKTOP_MODEL_WORKER = options.patchOnly ? "review" : readOnly ? "read" : "write";
			env.PI_DESKTOP_POLICY_FILE = join(scratch, "permissions.json");
			await writeFile(env.PI_DESKTOP_POLICY_FILE, JSON.stringify(options.policy), { mode: 0o600 });
			const tools = [...piWorkerReadTools];
			if (!readOnly) tools.push("write", "edit");
			if (!readOnly && (await probeSeatbeltSupport()).supported) {
				env.PI_DESKTOP_SANDBOX_PROFILE = join(scratch, "sandbox.sb");
				await writeFile(
					env.PI_DESKTOP_SANDBOX_PROFILE,
					buildSeatbeltProfile(
						options.cwd,
						await resolveGitWorktreeWritablePaths(options.cwd),
						this.options.offline?.() ?? false,
						undefined,
						[join(scratch, "keys")],
					),
					{ mode: 0o600 },
				);
				tools.push("bash");
			} else if (!readOnly && !options.policy.sandbox) tools.push("bash");
			agent = new AgentProcess({
				executable: options.executable,
				entry: this.options.entry,
				cwd: options.cwd,
				env,
				args: [
					"--session-dir",
					directory,
					...(options.resumeSessionId ? ["--continue"] : ["--session-id", sessionId]),
					"--no-approve",
					"--no-context-files",
					"--no-skills",
					"--no-prompt-templates",
					...(provider.startsWith("desktop-") &&
					Object.hasOwn(JSON.parse(env.PI_DESKTOP_CONNECTIONS ?? "{}"), provider.slice(8))
						? ["--no-extensions"]
						: []),
					"--extension",
					this.options.extension,
					...(options.patchOnly ? ["--no-tools"] : ["--tools", tools.join(",")]),
					"--provider",
					provider,
					"--model",
					model,
				],
				onEvent(event) {
					if (event.type === "desktop_error") reject?.(new Error(event.message));
					if (event.type === "extension_ui_request" && event.method === "confirm") {
						void (async () => {
							const { toolName, input } = JSON.parse(event.message!);
							const answer = await options.onPermission({
								id: event.id,
								kind: toolName === "bash" ? "command" : ["edit", "write"].includes(toolName) ? "file" : "tool",
								toolName,
								input,
								description: event.title,
							});
							return answer.decision === "allow";
						})()
							.catch(() => false)
							.then((confirmed) => agent?.respond({ type: "extension_ui_response", id: event.id, confirmed }))
							.catch(() => {});
					}
					if (event.type === "tool_execution_start")
						options.onEvent({ type: "tool_start", id: event.toolCallId, name: event.toolName, input: event.args });
					if (event.type === "tool_execution_end")
						options.onEvent({ type: "tool_end", id: event.toolCallId, isError: event.isError });
					if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta")
						options.onEvent({ type: "text_delta", text: event.assistantMessageEvent.delta });
					if (event.type === "message_end" && event.message.role === "assistant") {
						const m = event.message;
						if (
							m.provider !== provider ||
							m.model !== model ||
							m.stopReason === "error" ||
							m.stopReason === "aborted"
						)
							reject?.(new Error(m.errorMessage ?? "Pi 未使用所选模型完成任务。"));
						text = m.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
						usage.inputTokens += m.usage.input;
						usage.outputTokens += m.usage.output;
						usage.cachedInputTokens += m.usage.cacheRead;
						usage.cacheWriteTokens += m.usage.cacheWrite;
						usage.costUsd += m.usage.cost.total;
						options.onEvent({ type: "usage", ...usage });
					}
					if (event.type === "agent_settled") resolve?.({ status: "completed", text, sessionId });
				},
			});
			const proc = agent;
			if (options.effort)
				await proc.request({
					type: "set_thinking_level",
					level: options.effort as RpcSessionState["thinkingLevel"],
				});
			const state = await proc.request<RpcSessionState>({ type: "get_state" });
			if (
				state.model?.provider !== provider ||
				state.model.id !== model ||
				(options.effort && state.thinkingLevel !== options.effort)
			)
				throw new Error("Pi 无法应用所选模型或思考强度。");
			options.onEvent({ type: "diagnostic", message: `Pi · ${provider}/${model} · ${state.thinkingLevel}` });
			return {
				sessionId,
				supportsResume: true,
				close,
				interrupt: async () => {
					await proc.request({ type: "abort" });
				},
				async run(prompt: string, signal?: AbortSignal) {
					signal?.throwIfAborted();
					text = "";
					for (const field of Object.keys(usage) as (keyof typeof usage)[]) usage[field] = 0;
					const complete = new Promise<ExternalTurnResult>((ok, fail) => {
						resolve = ok;
						reject = fail;
					});
					const abort = () => reject?.(new Error("Pi 任务已停止。"));
					signal?.addEventListener("abort", abort, { once: true });
					try {
						const [, result] = await Promise.all([
							proc.request({ type: "prompt", message: prompt }, signal),
							complete,
						]);
						return result;
					} finally {
						signal?.removeEventListener("abort", abort);
						resolve = undefined;
						reject = undefined;
					}
				},
			};
		} catch (error) {
			await close();
			throw error;
		}
	}
}
