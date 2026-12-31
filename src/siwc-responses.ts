import { convertResponsesTools } from "@earendil-works/pi-ai/api/openai-responses-shared";
import type { Tool } from "@earendil-works/pi-ai";
import { PlanToolNames, PlanToolStream } from "./siwc-tools.ts";
import { SubscriptionWatch, visibleDelta } from "./subscription-watch.ts";
import type { MeterUsage } from "./model-budget.ts";
import { isExternalModelId } from "./external-model-options.ts";
import { createHash } from "node:crypto";

import { publicTool, type PlanStage, type SubscriptionProgress } from "./subscription-trace.ts";
export type PlanTurn = { localId?: string; priorId?: string; model: string; effort?: string; projection: { system?: string; tools: unknown[]; messages: unknown[] } };
type Row = Record<string, unknown>;
type PlanFunction = Extract<ReturnType<typeof convertResponsesTools>[number], { type: "function" }>;
export type PlanRequest = { model: string; instructions?: string; stream: true; store: false; include: string[]; input: Row[]; tools: { type: "namespace"; name: string; description: string; tools: PlanFunction[] }[]; reasoning?: { effort: string } };
type Call = { id: string; name: string; arguments: string };
export type PlanOutcome = {
	timeout?: SubscriptionProgress;
	reply?: { text: string; calls: Call[] };
	usage?: MeterUsage;
	actualModel?: string;
	error?: string;
	limited?: boolean;
	notSent?: boolean;
	replayed?: boolean;
};
const invalid = "订阅回复格式异常，未执行工具。";
const interrupted = "订阅流提前中断，未确认完成。请检查网络后手动重试。";
function row(v: unknown): v is Row { return !!v && typeof v === "object" && !Array.isArray(v); }
function validId(v: unknown): v is string { return typeof v === "string" && /^[\w-]{1,128}$/.test(v); }
function count(v: unknown): v is number { return Number.isSafeInteger(v) && Number(v) >= 0; }

function receipt(value: unknown, actualModel?: string): MeterUsage | undefined {
	if (!row(value) || !count(value.input_tokens) || !count(value.output_tokens)) return;
	const details = row(value.input_tokens_details) ? value.input_tokens_details : {};
	const cacheRead = details.cached_tokens ?? 0, cacheWrite = details.cache_write_tokens ?? 0;
	if (!count(cacheRead) || !count(cacheWrite) || cacheRead + cacheWrite > value.input_tokens) return;
	const ttl = details.cache_write_tokens_details;
	let cacheWrite12h = 0;
	if (ttl != null) {
		if (!row(ttl) || !count(ttl.ttl_30m_tokens) || !count(ttl.ttl_12h_tokens) ||
			ttl.ttl_30m_tokens + ttl.ttl_12h_tokens !== cacheWrite) return;
		cacheWrite12h = ttl.ttl_12h_tokens;
	}
	return { input: value.input_tokens - cacheRead - cacheWrite, ...(cacheWrite12h && { cacheWrite12h }), output: value.output_tokens, cacheRead, cacheWrite, cost: 0,
		...(actualModel && { actualModel }) };
}

function planFailure(status: number, code: unknown, headers: Headers): PlanOutcome {
	const failure = recovery(status, code);
	const id = headers.get("x-request-id");
	const known = typeof code === "string" && /^(?:subscription_sharing|chatpass_v2)_[a-z_]{1,48}$/.test(code) ? code : undefined;
	const fields = [status && "HTTP " + status, known, id && /^req_[a-zA-Z0-9_-]{6,96}$/.test(id) && id].filter(Boolean);
	return fields.length ? { ...failure, error: failure.error + "（" + fields.join(" · ") + "）" } : failure;
}

function recovery(status: number, code: unknown): PlanOutcome {
	if (code === "subscription_sharing_usage_limit_exceeded" || code === "insufficient_quota")
		return { error: "ChatGPT 订阅额度已达上限，已暂停请求。请检查套餐或 Pi 的用量限制。", limited: true };
	if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable" || status === 503)
		return { error: "ChatGPT 套餐服务暂时不可用，已保留登录，请稍后重试。" };
	if (code === "subscription_sharing_user_not_eligible")
		return { error: "当前账户或工作区不支持套餐共享，请检查工作区策略。" };
	if (code === "subscription_sharing_unsupported_capability")
		return { error: "ChatGPT 套餐不支持此次请求的模型、输入或工具，请调整后重试。" };
	if (code === "subscription_sharing_route_not_supported")
		return { error: "当前 ChatGPT 套餐不支持此请求路径，请检查客户端版本。" };
	if (code === "subscription_sharing_invalid_user" || code === "chatpass_v2_scope_not_authorized" || code === "chatpass_v2_invalid_authorization_context")
		return { error: "无法验证 ChatGPT 套餐权限，请检查 Pi 的授权和工作区。" };
	if (status === 401) return { error: "Pi 的 ChatGPT 授权已失效，请重新登录。" };
	if (status === 403 || code === "model_not_found") return { error: "当前 ChatGPT 授权无法使用该模型，请刷新模型列表。" };
	if (status === 429) return { error: "ChatGPT 订阅请求受限，请稍后手动重试。" };
	if (code === "context_length_exceeded" || code === "context_window_exceeded") return { error: "超出订阅模型上下文，请压缩对话后重试。" };
	return { error: "ChatGPT 订阅请求失败，请检查模型、工具配置或网络后手动重试。" };
}

// Parse SSE frames across arbitrary UTF-8/CRLF boundaries. Pings are not model progress.
async function* events(body: ReadableStream<Uint8Array>, signal: AbortSignal, checkOpening: boolean): AsyncGenerator<Row> {
	const reader = body.getReader();
	const stop = () => { void reader.cancel().catch(() => {}); };
	signal.addEventListener("abort", stop, { once: true });
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let buffer = "", lines: string[] = [], size = 0, openingBytes = 0;
	try {
		for (;;) {
			signal.throwIfAborted();
			const { value, done } = await reader.read();
			signal.throwIfAborted();
			if (done) return;
			if (checkOpening && (openingBytes += value.byteLength) > 512 * 1024) throw Error();
			buffer += decoder.decode(value, { stream: true });
			let i;
			while ((i = buffer.indexOf("\n")) !== -1) {
				const line = buffer.slice(0, i).replace(/\r$/, "");
				buffer = buffer.slice(i + 1);
				if (!line && lines.length) {
					const text = lines.join("\n");
					lines = []; size = 0;
					if (text === "[DONE]") return;
					const data: unknown = JSON.parse(text);
					if (!row(data) || typeof data.type !== "string") throw Error();
					checkOpening = false;
					yield data;
				} else if (checkOpening && line && !/^(?:data:|:|event: *response\.created$)/.test(line)) {
					throw Error();
				} else if (line.startsWith("data:")) {
					size += line.length;
					if (size > 16 * 1024 * 1024) throw Error();
					lines.push(line.slice(5).replace(/^ /, ""));
				}
			}
			if (buffer.length > 16 * 1024 * 1024) throw Error();
		}
	} finally {
		signal.removeEventListener("abort", stop);
		stop();
		reader.releaseLock();
	}
}

function plain(content: unknown) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) throw Error();
	return content.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n");
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// One instance per engine authorization. Only encrypted reasoning is retained, scoped
// to the immediately preceding tool exchange. Never persist it in the Pi transcript.
export class SiwcResponses {
	private readonly waits = new Map<string, () => boolean>();

	extend(id: string) {
		return this.waits.get(id)?.() ?? false;
	}

	private replay = new Map<string, { key: string; items: Row[] }>();
	// Separate from the short-lived reasoning cache. Only one engine grant
	// owns this set. Claim a response before yielding to async settlement.
	private readonly delivered = new Set<string>();
	private request({ model, effort, projection }: PlanTurn, names: PlanToolNames): PlanRequest {
		const functions = convertResponsesTools(projection.tools.map(t => {
			if (!row(t) || !row(t.parameters)) throw Error();
			return { name: names.encode(t.name), description: typeof t.description === "string" ? t.description : "",
				parameters: t.parameters as Tool["parameters"] };
		}));
		if (!functions.every(t => t.type === "function")) throw Error();
		const tools: PlanRequest["tools"] = functions.length ? [{
			type: "namespace", name: "pi", description: "Tools executed locally by Pi Desktop under the user's permission settings.", tools: functions,
		}] : [];
		const input: Row[] = [];
		const calls = new Map<string, string>();
		let k = 0;
		for (const m of projection.messages) {
			if (!row(m)) throw Error();
			if (m.role === "user") input.push({ role: "user", content: plain(m.content) });
			else if (m.role === "assistant") {
				const text = plain(m.content);
				const blocks = Array.isArray(m.content) ? m.content.filter(b => b?.type === "toolCall") : [];
				const exchange = blocks.map(b => {
					if (typeof b.id !== "string" || !row(b.arguments)) throw Error();
					const id = validId(b.id) ? b.id : "call_pi_" + ++k;
					calls.set(b.id, id);
					return { type: "function_call", namespace: "pi", call_id: id, name: names.encode(b.name), arguments: JSON.stringify(b.arguments) };
				});
				const prior = exchange.length ? this.replay.get(exchange[0].call_id) : undefined;
				if (prior && prior.key === digest([model, projection.system || undefined, tools, input, text, exchange])) {
					input.push(...prior.items);
				} else {
					if (text) input.push({ role: "assistant", content: text });
					input.push(...exchange);
				}
			} else if (m.role === "toolResult" && typeof m.toolCallId === "string") {
				const id = calls.get(m.toolCallId);
				// Responses has no isError field. Keep Pi's failure signal in the
				// output so a failed call cannot look like a successful empty read.
				const output = (m.isError === true ? "[Pi tool error]\n" : "") + plain(m.content);
				if (id) input.push({ type: "function_call_output", call_id: id, output });
				else input.push({ role: "user", content: "[Earlier tool result]\n" + output });
			} else throw Error();
		}
		if (!input.length) throw Error();
		return { model, stream: true, store: false, include: ["reasoning.encrypted_content"], tools, input,
			...(projection.system ? { instructions: projection.system } : {}),
			...(effort ? { reasoning: { effort } } : {}) };
	}

	private complete(request: PlanRequest, output: unknown, preview: string, names: PlanToolNames, responseId?: string) {
		if (!Array.isArray(output)) throw Error();
		let text = "", refused = false;
		const itemIds = new Set<string>();
		const calls: Call[] = [], replay: Row[] = [], exchange: Row[] = [];
		for (const item of output) {
			if (!row(item) || (item.status != null && item.status !== "completed")) throw Error();
			if (item.type === "reasoning") {
				if (typeof item.encrypted_content === "string") replay.push({ type: "reasoning", encrypted_content: item.encrypted_content, summary: [] });
			} else if (item.type === "message") {
				if (!Array.isArray(item.content)) throw Error();
				if (item.phase === "commentary") continue;
				let content = "";
				for (const part of item.content) {
					if (part?.type === "output_text" && typeof part.text === "string") content += part.text;
					else if (part?.type === "refusal" && typeof part.refusal === "string") { refused = true; content += part.refusal; }
					else throw Error();
				}
				text += content;
				if (content) replay.push({ role: "assistant", content });
			} else if (item.type === "function_call") {
				// Validate the wire envelope here. The Pi loop owns availability,
				// argument schema, permission hooks and per-call error results.
				const { name, call_id, arguments: args } = item;
				if (item.id !== undefined) {
					if (!validId(item.id) || itemIds.has(item.id)) throw Error();
					itemIds.add(item.id);
				}
				if (!validId(call_id) || item.namespace !== "pi" ||
					typeof args !== "string" || calls.some(c => c.id === call_id)) throw Error();
				const parsed: unknown = JSON.parse(args);
				if (!row(parsed)) throw Error();
				calls.push({ id: call_id, name: names.decode(name), arguments: args });
				const wire = { type: "function_call", namespace: "pi", call_id, name, arguments: JSON.stringify(parsed) };
				replay.push(wire);
				exchange.push(wire);
			} else throw Error();
		}
		if ((!text.trim() && !calls.length) || !text.startsWith(preview)) throw Error();
		if (refused && calls.length) throw Error();
		if (calls.length) {
			if (!validId(responseId)) throw Error();
			this.delivered.add(responseId);
			if (this.replay.size >= 64) this.replay.clear();
			this.replay.set(calls[0].id, { key: digest([request.model, request.instructions, request.tools, request.input, text, exchange]), items: replay });
		} else this.replay.clear();
		return { text, calls };
	}

	async run(turn: PlanTurn, dispatch: (request: PlanRequest, signal: AbortSignal) => Promise<Response>,
		signal: AbortSignal, publish: (text: string) => void, stage?: (value: PlanStage, progress?: SubscriptionProgress) => void): Promise<PlanOutcome> {
		let request: PlanRequest;
		const names = new PlanToolNames();
		try { request = this.request(turn, names); }
		catch { return { error: "订阅输入或工具定义无效，请检查会话。", notSent: true }; }
		const timeout = new AbortController();
		const combined = AbortSignal.any([signal, timeout.signal]);
		let timeoutMessage: string | undefined;
		const watch = new SubscriptionWatch(reason => {
			timeoutMessage = reason;
			timeout.abort();
		});
		let phase: PlanStage | undefined;
		let lastReport = 0;
		const progress = (next: PlanStage) => {
			if (phase === next && Date.now() - lastReport < 3000) return;
			phase = next;
			lastReport = Date.now();
			stage?.(next,watch.progress);
		};
		const extend = () => {
			if (combined.aborted || !watch.extend()) return false;
			progress("directExtended");
			return true;
		};
		if (turn.localId) this.waits.set(turn.localId, extend);
		let stop!: () => void;
		const cancel = new Promise<never>((_, reject) => { stop = () => reject(combined.reason); });
		combined.addEventListener("abort", stop, { once: true });
		try {
			combined.throwIfAborted();
			const response = await Promise.race([dispatch(request, combined), cancel]);
			combined.throwIfAborted();
			if (!response.ok) {
				const failure = await Promise.race([response.json().catch(() => ({})), cancel]) as { error?: { code?: string } };
				return planFailure(response.status, failure?.error?.code, response.headers);
			}
			const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
			const missing = mime === undefined;
			// Never sniff an explicitly different media type or an untrusted source.
			if (!response.body || response.status !== 200 || (missing
				? response.redirected || response.url !== "https://api.openai.com/v1/responses"
				: mime !== "text/event-stream")) {
				void response.body?.cancel().catch(() => {});
				return { error: invalid };
			}
			let preview = "", responseId: string | undefined;
			const visible = new Map<string, number>();
			const tools = new PlanToolStream();
			let lastSequenced: Row | undefined;
			let sequence = -1;
			let opening = missing;
			for await (const event of events(response.body, combined, missing)) {
				combined.throwIfAborted();
				const data = row(event.response) ? event.response : {};
				if (opening) {
					if (event.type !== "response.created" || !validId(data.id) || data.status !== "in_progress" ||
						data.model !== request.model || data.error) return { error: invalid };
					opening = false;
				} else if (missing && event.type === "response.created") return { error: invalid };
				watch.packet();
				if (count(event.sequence_number)) {
					if (event.sequence_number <= sequence) {
						if (event.sequence_number !== sequence || digest(event) !== digest(lastSequenced)) tools.reject();
						continue;
					}
					lastSequenced = event;
					sequence = event.sequence_number;
				}
				if (event.type === "response.created") progress("directStream");
				if (event.type === "response.output_item.added" || event.type === "response.output_item.done" ||
					event.type === "response.function_call_arguments.delta" || event.type === "response.function_call_arguments.done") {
					const item = row(event.item) ? event.item : undefined;
					if (count(event.output_index)) {
						if (event.type === "response.output_item.done" && !tools.finished(event.output_index) && typeof item?.type === "string")
							watch.activity();
						tools.observe(event, event.output_index, item);
					} else if (item?.type === "function_call" || event.item_id !== undefined || event.output_index !== undefined ||
						event.type === "response.function_call_arguments.done") tools.reject();
				}
				if (typeof data.id === "string") {
					if (responseId && responseId !== data.id) return { error: invalid };
					responseId = data.id;
				}
				if (event.type === "response.output_item.added" && row(event.item) && count(event.output_index) &&
					event.item.type === "message" && typeof event.item.id === "string" &&
					(event.item.phase == null || event.item.phase === "partial_answer" || event.item.phase === "final_answer"))
					visible.set(event.item.id, event.output_index);
				if (event.type === "response.output_item.done" && row(event.item) && typeof event.item.id === "string")
					visible.delete(event.item.id);
				if (event.type === "response.output_text.delta" && typeof event.delta === "string" && event.delta) {
					if (!count(event.output_index) || typeof event.item_id !== "string" || visible.get(event.item_id) !== event.output_index) continue;
					preview += event.delta;
					if (preview.length > 8 * 1024 * 1024) return { error: invalid };
					watch.delta("body",event.delta);
					if (visibleDelta(event.delta)) progress("directText");
					publish(event.delta);
				} else if ((event.type === "response.function_call_arguments.delta" || event.type === "response.reasoning_summary_text.delta") &&
					typeof event.delta === "string" && event.delta.length > 0) {
					const tool = event.type === "response.function_call_arguments.delta";
					if (tool && count(event.output_index) && tools.finished(event.output_index)) continue;
					watch.delta(tool ? "tool" : "reasoning", event.delta, tool && count(event.output_index) ? publicTool(tools.name(event.output_index)) : undefined);
					progress(tool ? "directTool" : "directReasoning");
				}
				if (!["response.completed", "response.failed", "response.incomplete", "response.cancelled", "error"].includes(String(event.type))) continue;
				if (missing && event.type !== "error" && data.id !== responseId) return { error: invalid };
				const actualModel = data.model !== request.model && isExternalModelId(data.model, "codex") && !data.model.includes("@") ? data.model : undefined;
				const measured = { usage: receipt(data.usage, actualModel), actualModel };
				if (missing && event.type === "response.completed" && data.model !== request.model)
					return { ...measured, error: invalid };
				if (event.type === "response.incomplete") return { ...measured, error: "订阅输出未完成，请缩短输入或拆分任务。" };
				if (event.type === "response.cancelled") return { ...measured, error: "订阅生成已中断。" };
				if (event.type !== "response.completed" || data.status !== "completed" || data.error)
					return { ...measured, ...planFailure(response.status, row(data.error) ? data.error.code : event.code, response.headers) };
				if (!tools.matches(data.output)) return { ...measured, error: invalid };
				if (responseId && this.delivered.has(responseId) && Array.isArray(data.output) &&
					data.output.some(item => item?.type === "function_call"))
					return { error: "收到重复的订阅响应，已阻止再次执行工具。请先核对上一次操作。", replayed: true };
				try { return { ...measured, reply: this.complete(request, data.output, preview, names, responseId) }; }
				catch { return { ...measured, error: invalid }; }
			}
			return { error: interrupted };
		} catch {
			return timeoutMessage ? { error: timeoutMessage, timeout: watch.progress } : { error: interrupted };
		} finally {
			if (turn.localId && this.waits.get(turn.localId) === extend) this.waits.delete(turn.localId);
			combined.removeEventListener("abort", stop);
			watch.close();
		}
	}
}
