import type { MeterUsage } from "./model-budget.ts";
import { subscriptionReporter, type SubscriptionReport, type SubscriptionTrace } from "./subscription-trace.ts";
import { randomUUID } from "node:crypto";
import {
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	getCurrentTools,
	type AssistantMessage,
} from "@earendil-works/pi-ai";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import { controllerRecovery } from "./controller-recovery.ts";
import { controllerToolName, controllerArgumentsRetry, controllerTranscript, parseControllerArguments, type ControllerBlock, type ControllerMessage } from "./multi-controller-input.ts";
import { CHATGPT_PROVIDER, subscriptionWindow, type SubscriptionModel } from "./chatgpt-types.ts";
import { CODEX_CONTROLLER } from "./multi-agent.ts";

export type SubscriptionHooks = {
	id: string;
	previousId?: string;
	actualModel?: string;
	contextWindow?: number;
	unconfirmed?: boolean;
	text(delta: string): void;
	usage(receipt: MeterUsage): void;
	commit?: (content: ControllerBlock[]) => void;
};

type Invoke = (
	path: string,
	body: Record<string, unknown>,
	signal?: AbortSignal,
	report?: SubscriptionReport,
	hooks?: SubscriptionHooks,
) => Promise<Record<string, unknown> | undefined>;

function tokenCount(value: unknown): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function nativeControllerProvider(id: string, nativeEffort: string | undefined, invoke: Invoke): ProviderConfig {
	return cliProvider([{ id, efforts: [] }], nativeEffort, invoke, false);
}

export function subscriptionProvider(models: SubscriptionModel[], invoke: Invoke, send?: (sample: SubscriptionTrace) => void, direct = false): ProviderConfig {
	return cliProvider(models, undefined, invoke, true, send, direct);
}

function cliProvider(models: SubscriptionModel[], nativeEffort: string | undefined, invoke: Invoke, subscription: boolean, send?: (sample: SubscriptionTrace) => void, direct = false): ProviderConfig {
	const api = subscription ? "pi-desktop-chatgpt" : "pi-desktop-codex-controller";
	return {
		api,
		apiKey: "local-cli",
		baseUrl: direct ? "local:chatgpt-plan" : "local:codex",
		models: models.map(capability => {
			const { id, efforts } = capability;
			return {
				id,
				name: subscription ? "订阅 · " + id : id + " · Codex CLI",
				reasoning: !subscription || efforts.some(level => level !== "none" && level !== "ultra"),
				thinkingLevelMap: subscription ? Object.fromEntries(
					["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(level => {
						const native = level === "off" ? "none" : level;
						return [level, efforts.includes(native) ? native : null];
					}),
				) : undefined,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: subscription ? subscriptionWindow(capability) : 128000,
				maxTokens: 16384,
			};
		}),
		streamSimple(model, context, options) {
			const stream = createAssistantMessageEventStream();
			const levels = models.find(m => m.id === model.id)?.efforts ?? [];
			const requested = options?.reasoning ?? "none";
			const effort = subscription ? (levels.includes(requested) ? requested : undefined) : nativeEffort;
			const id = subscription ? "sub:" + randomUUID() : undefined;
			let attempt = 0;
			let report: (SubscriptionReport) | undefined;
			let hooks: SubscriptionHooks | undefined;
			let pendingUsage = false, missingUsage = false;
			let preview = "";
			const message: AssistantMessage & { subscriptionUsageUnconfirmed?: boolean; subscriptionReceipts?: MeterUsage[]; subscriptionActualModel?: string; subscriptionContextWindow?: number } = {
				...(id ? { responseId: id, subscriptionUsageUnconfirmed: false } : {}),
				role: "assistant",
				api,
				provider: subscription ? CHATGPT_PROVIDER : CODEX_CONTROLLER,
				model: model.id,
				providerThinkingLevel: effort,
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
			const appendText = (delta: string) => {
				if (!delta) return;
				if (!preview) {
					message.content.push({ type: "text", text: "" });
					stream.push({ type: "text_start", contentIndex: 0, partial: { ...message, content: [...message.content] } });
				}
				preview += delta;
				message.content[0] = { type: "text", text: preview };
				stream.push({ type: "text_delta", contentIndex: 0, delta, partial: { ...message, content: [...message.content] } });
			};
			void (async () => {
				try {
					const tools = getCurrentTools(context.messages);
					const messages = context.messages
						.filter((m) => m.role !== "system")
						.map((m) => {
							// Failed or stopped replies were never confirmed, so their text is not history.
							const unconfirmed = m.role === "assistant" && (m.stopReason === "aborted" || m.stopReason === "error");
							const content = unconfirmed
								? []
								: typeof m.content === "string"
									? m.content
									: m.content.flatMap<ControllerBlock>((block) => {
											if (block.type === "image")
												throw new Error(
													subscription ? "ChatGPT 订阅通道目前仅支持文本。请移除图片或切换模型。" : "Codex CLI 主控仅支持文本，请切换到支持图片的 Pi 主控。",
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
					stream.push({ type: "start", partial: { ...message, content: [] } });
					const checkRecovery = controllerRecovery(messages);
					const ask = async (history: ControllerMessage[]) => {
						if (subscription) {
							options?.signal?.throwIfAborted();
							await options?.onPayload?.({ system: getCurrentSystemPrompt(context.messages), tools, messages: history }, model);
							options?.signal?.throwIfAborted();
						}
						if (id && send) report = subscriptionReporter(id, ++attempt, send);
						let counted = false;
						const account = (usage: MeterUsage) => {
							if (counted) return;
							counted = true;
							const { input, output, cacheRead, cacheWrite } = usage;
							message.usage.input += input;
							message.usage.cacheRead += cacheRead;
							message.usage.cacheWrite += cacheWrite;
							message.usage.output += output;
							message.usage.totalTokens += input + cacheRead + cacheWrite + output;
							if (subscription) (message.subscriptionReceipts ??= []).push(usage);
							pendingUsage = false;
						};
						const previous = context.messages.findLast(m => m.role === "assistant");
						pendingUsage = subscription;
						hooks = id ? {
							id,
							previousId: previous?.role === "assistant" ? previous.responseId : undefined,
							text: delta => {
								if (!options?.signal?.aborted && history === messages) appendText(delta);
							},
							usage: account,
						} : undefined;
						const result = await invoke(
							subscription ? "/chatgpt" : "/multi-controller",
							{
								model: model.id,
								effort,
								...(direct
									? { projection: { system: getCurrentSystemPrompt(context.messages) ?? "", tools, messages: history } }
									: { transcript: controllerTranscript(getCurrentSystemPrompt(context.messages), tools, history) }),
							},
							options?.signal,
							report,
							hooks,
						);
						// Each native invocation has already spent these tokens, even if validation
						// rejects its reply or a later corrective invocation fails.
						const input = tokenCount(result?.input);
						const cached = Math.min(input, tokenCount(result?.cached));
						const output = tokenCount(result?.generated);
						if (input || output) account({ input: input - cached, cacheRead: cached, cacheWrite: 0, output, cost: 0 });
						if (hooks) {
							missingUsage ||= hooks.unconfirmed ?? pendingUsage;
							message.subscriptionUsageUnconfirmed = missingUsage;
							if (hooks.actualModel) message.subscriptionActualModel = hooks.actualModel;
							if (hooks.contextWindow) message.subscriptionContextWindow = hooks.contextWindow;
						}
						options?.signal?.throwIfAborted();
						const reply = result?.reply as
							| { text: string; calls: { name: string; arguments: string; id?: string }[] }
							| undefined;
						if (
							!reply ||
							typeof reply.text !== "string" ||
							!Array.isArray(reply.calls) ||
							(!reply.text.trim() && !reply.calls.length)
						)
							throw new Error("Codex 主控返回了无效的回复。");
						const parsed = reply.calls.map((call) => {
							// getCurrentTools() describes the model projection only. Pi resolves
							// names against the live loadout and records a result for every call.
							if (!controllerToolName(call?.name) ||
								typeof call.arguments !== "string")
								throw new Error("Codex 主控返回了无效的工具调用。");
							return { id: direct ? call.id : undefined, name: call.name, args: parseControllerArguments(call.arguments) };
						});
						return { reply, parsed };
					};
					const first = await ask(messages);
					const invalid = first.parsed.filter((call) => !call.args).map((call) => call.name);
					// Corrections use the original projection and a fresh thread.
					const final = invalid.length
						? await ask([...messages, { role: "user", content: controllerArgumentsRetry(invalid) }])
						: first;
					const { reply } = final;
					const calls = final.parsed.map((call) => {
						if (!call.args) throw new Error("Codex 主控两次返回的工具参数都不是有效的 JSON 对象：" + call.name);
						return { type: "toolCall" as const, id: call.id ?? randomUUID(), name: call.name, arguments: call.args };
					});
					options?.signal?.throwIfAborted();
					checkRecovery(calls);
					report?.("deliver");
					if (reply.text || preview) {
						if (reply.text.startsWith(preview)) appendText(reply.text.slice(preview.length));
						message.content[0] = { type: "text", text: reply.text };
						stream.push({ type: "text_end", contentIndex: 0, content: reply.text, partial: message });
						if (!reply.text) message.content = [];
					}
					for (const call of calls) {
						const index = message.content.push(call) - 1;
						stream.push({ type: "toolcall_start", contentIndex: index, partial: message });
						stream.push({ type: "toolcall_end", contentIndex: index, toolCall: call, partial: message });
					}
					if (!invalid.length) hooks?.commit?.(message.content as ControllerBlock[]);
					message.stopReason = calls.length ? "toolUse" : "stop";
					stream.push({ type: "done", reason: message.stopReason, message });
				} catch (error) {
					report?.("rejected");
					if (subscription) {
						message.subscriptionUsageUnconfirmed = missingUsage || (hooks?.unconfirmed ?? pendingUsage);
						if (hooks?.actualModel) message.subscriptionActualModel = hooks.actualModel;
						if (hooks?.contextWindow) message.subscriptionContextWindow = hooks.contextWindow;
					}
					// A stop keeps the validated text the user already saw, as direct providers do. The next
					// request still projects this message as empty, so thread reuse and history are unchanged.
					if (preview && !options?.signal?.aborted) message.content = [];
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
