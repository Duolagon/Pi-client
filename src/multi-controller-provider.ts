import { randomUUID } from "node:crypto";
import {
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	getCurrentTools,
	type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { controllerTranscript, type ControllerBlock } from "./multi-controller-input.ts";
import { CODEX_CONTROLLER } from "./multi-agent.ts";

type Invoke = (
	path: string,
	body: Record<string, unknown>,
	signal?: AbortSignal,
) => Promise<Record<string, unknown> | undefined>;
export function nativeControllerProvider(id: string, nativeEffort: string | undefined, invoke: Invoke): ProviderConfig {
	const api = "pi-desktop-codex-controller";
	return {
		api,
		apiKey: "local-cli",
		baseUrl: "local:codex",
		models: [
			{
				id,
				name: id + " · Codex CLI",
				reasoning: true,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 128000,
				maxTokens: 16384,
			},
		],
		streamSimple(model, context, options) {
			const stream = createAssistantMessageEventStream();
			const message: AssistantMessage = {
				role: "assistant",
				api,
				provider: CODEX_CONTROLLER,
				model: model.id,
				providerThinkingLevel: nativeEffort,
				content: [],
				timestamp: Date.now(),
				stopReason: "stop",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			};
			void (async () => {
				try {
					const tools = getCurrentTools(context.messages);
					const messages = context.messages
						.filter((m) => m.role !== "system")
						.map((m) => {
							const content =
								typeof m.content === "string"
									? m.content
									: m.content.flatMap<ControllerBlock>((block) => {
											if (block.type === "image")
												throw new Error(
													"Codex CLI 主控仅支持文本，请切换到支持图片的 Pi 主控。",
												);
											if (block.type === "text")
												return [{ type: "text", text: block.text }];
											if (block.type === "toolCall")
												return [
													{
														type: "toolCall",
														id: block.id,
														name: block.name,
														arguments: block.arguments,
													},
												];
											return [];
										});
							return {
								role: m.role,
								content,
								...(m.role === "toolResult"
									? { toolCallId: m.toolCallId, toolName: m.toolName, isError: m.isError }
									: {}),
							};
						});
					stream.push({ type: "start", partial: message });
					const result = await invoke(
						"/multi-controller",
						{
							model: model.id,
							effort: nativeEffort,
							transcript: controllerTranscript(getCurrentSystemPrompt(context.messages), tools, messages),
						},
						options?.signal,
					);
					const reply = result?.reply as
						| { text: string; calls: { name: string; arguments: string }[] }
						| undefined;
					if (
						!reply ||
						typeof reply.text !== "string" ||
						!Array.isArray(reply.calls) ||
						(!reply.text.trim() && !reply.calls.length)
					)
						throw new Error("Codex 主控返回了无效的回复。");
					const calls = reply.calls.map((call) => {
						if (!tools.some((tool) => tool.name === call.name))
							throw new Error("主控请求了当前不可用的工具：" + call.name);
						const args = JSON.parse(call.arguments);
						if (!args || typeof args !== "object" || Array.isArray(args))
							throw new Error("主控工具参数无效。");
						return { type: "toolCall" as const, id: randomUUID(), name: call.name, arguments: args };
					});
					if (reply.text) {
						message.content.push({ type: "text", text: reply.text });
						stream.push({ type: "text_start", contentIndex: 0, partial: message });
						stream.push({ type: "text_delta", contentIndex: 0, delta: reply.text, partial: message });
						stream.push({ type: "text_end", contentIndex: 0, content: reply.text, partial: message });
					}
					for (const call of calls) {
						const index = message.content.push(call) - 1;
						stream.push({ type: "toolcall_start", contentIndex: index, partial: message });
						stream.push({ type: "toolcall_end", contentIndex: index, toolCall: call, partial: message });
					}
					message.stopReason = calls.length ? "toolUse" : "stop";
					const cached = Number(result?.cached) || 0,
						input = Number(result?.input) || 0,
						output = Number(result?.generated) || 0;
					Object.assign(message.usage, {
						input: Math.max(0, input - cached),
						cacheRead: cached,
						output,
						totalTokens: input + output,
					});
					stream.push({ type: "done", reason: message.stopReason, message });
				} catch (error) {
					message.stopReason = options?.signal?.aborted ? "aborted" : "error";
					message.errorMessage = error instanceof Error ? error.message : String(error);
					stream.push({ type: "error", reason: message.stopReason, error: message });
				} finally {
					stream.end();
				}
			})();
			return stream;
		},
	};
}
