import { SubscriptionWatch, visibleDelta, type WaitBinding } from "./subscription-watch.ts";
import type { SubscriptionReport } from "./subscription-trace.ts";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { JsonLineProcess } from "./external-rpc.ts";
import { sanitizeRateLimitUpdate, subscriptionEnvironment } from "./chatgpt-account.ts";
import { SubscriptionError, subscriptionFailure, subscriptionFailureKind } from "./subscription-failure.ts";
import { onCodexHostExit, parseCodexReply } from "./codex-turn.ts";
import { controllerInstructions, type ControllerMessage } from "./multi-controller-input.ts";
import { runCodexController, schema } from "./multi-codex-controller.ts";
import type { SubscriptionHooks } from "./multi-controller-provider.ts";
import type { MeterUsage } from "./model-budget.ts";
import { SubscriptionItems } from "./subscription-items.ts";
import { isExternalModelId } from "./external-model-options.ts";
import { ExternalRpcError } from "./external-errors.ts";

type Request = {
	executable: string; model: string; effort?: string; windowOverride?: number; transcript: string;
	env: NodeJS.ProcessEnv; signal: AbortSignal; hooks: SubscriptionHooks;
	record: (usage: MeterUsage) => Promise<void>; report?: SubscriptionReport; bindWait?: WaitBinding;
};
type Projection = { system: string; tools: unknown[]; messages: ControllerMessage[]; historyNotice?: string };
type Tokens = { input: number; cached: number; cacheWrite: number; generated: number };
type Packet = Record<string, any>;
const fingerprint = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const validId = (v: unknown): v is string => typeof v === "string" && !!v && v.length < 512;
const counter = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
function tokens(v?: Packet): Tokens | undefined {
	if (!v || !counter(v.inputTokens) || !counter(v.outputTokens) ||
		!counter(v.cachedInputTokens ?? 0) || !counter(v.cacheWriteInputTokens ?? 0)) return;
	const cached = v.cachedInputTokens ?? 0, cacheWrite = v.cacheWriteInputTokens ?? 0;
	if (cached + cacheWrite > v.inputTokens || !Number.isSafeInteger(v.inputTokens + v.outputTokens)) return;
	return { input: v.inputTokens, cached, cacheWrite, generated: v.outputTokens };
}

function closedThread(method: string, p: Packet) {
	return method === "thread/closed" || (method === "thread/status/changed" &&
		(p.status?.type === "notLoaded" || p.status?.type === "systemError"));
}

type Connection = {
	rpc: JsonLineProcess;
	dir: string;
	thread: string;
	key: string;
	failed: boolean;
	authChanged?: boolean;
	unguard: () => void;
	close?: Promise<void>;
	previous?: { id: string; size: number; digest: string };
	total?: Tokens;
	packet?: (method: string, params: Packet) => void;
	fail?: () => void;
};
function dispose(c: Connection) {
	c.failed = true;
	return c.close ??= c.rpc.close().finally(() => rm(c.dir, { recursive: true, force: true, maxRetries: 3 })).finally(c.unguard).catch(() => {});
}

// A single Pi engine owns the native thread. Retain only an exact projection
// fingerprint between calls. A different branch, prompt, tool set or model
// must never inherit context that Pi has removed.
export class SubscriptionSession {
	private readonly onRateLimits?: (params: unknown) => void;
	private idle?: Connection;
	private expiry?: NodeJS.Timeout;
	private active = new Set<Connection>();
	private legacy?: { executable: string; reason: "legacyUnsupported" | "legacyMethod" };
	private closed = false;

	constructor(onRateLimits?: (params: unknown) => void) {
		this.onRateLimits = onRateLimits;
	}

	private invalidateAccount() {
		const connections = new Set(this.active);
		if (this.idle) connections.add(this.idle);
		this.idle = this.legacy = undefined;
		clearTimeout(this.expiry);
		for (const c of connections) {
			c.authChanged = true;
			c.fail?.();
			void dispose(c);
		}
	}

	async close() {
		this.closed = true;
		clearTimeout(this.expiry);
		const connections = [...this.active];
		if (this.idle) connections.push(this.idle);
		this.idle = undefined;
		await Promise.all(connections.map(c => { c.fail?.(); return dispose(c); }));
	}

	async run(request: Request) {
		const { signal, executable, model, effort, transcript, env, record, windowOverride, report, hooks } = request;
		signal.throwIfAborted();
		if (this.closed) throw subscriptionFailure("interrupted");
		const projection: Projection = JSON.parse(transcript);
		const key = fingerprint([executable, model, effort, windowOverride]);
		let conn = this.idle;
		this.idle = undefined;
		clearTimeout(this.expiry);
		let text = transcript;
		if (conn) {
			const prior = conn.previous;
			if (!conn.failed && conn.key === key && prior && hooks.previousId === prior.id && !projection.historyNotice &&
				projection.messages.length > prior.size &&
				fingerprint({ ...projection, messages: projection.messages.slice(0, prior.size) }) === prior.digest) {
				// A closure may be in the next stdout chunk after turn/completed.
				// Synchronize with the owner before sending any incremental input.
				this.active.add(conn);
				const check = await conn.rpc.request<Packet>("thread/read",
					{ threadId: conn.thread, includeTurns: false }, 2000).catch(() => undefined);
				this.active.delete(conn);
				if (signal.aborted || conn.authChanged || this.closed) {
					void dispose(conn);
					signal.throwIfAborted();
					throw subscriptionFailure(conn.authChanged ? "auth" : "interrupted");
				}
				if (!conn.failed && check?.thread?.id === conn.thread && check.thread.ephemeral === true) {
					text = JSON.stringify({ messages: projection.messages.slice(prior.size) });
					report?.("reuse");
				} else {
					void dispose(conn);
					conn = undefined;
				}
			} else {
				void dispose(conn);
				conn = undefined;
			}
		}
		if (!conn && this.legacy?.executable !== executable) {
			conn = await this.open(request, key);
		}
		if (this.closed || signal.aborted) {
			if (conn) void dispose(conn);
			signal.throwIfAborted();
			throw subscriptionFailure("interrupted");
		}
		if (!conn) {
			// Capability fallback is only possible BEFORE the first turn/start.
			if (!this.legacy || this.legacy.executable !== executable) throw subscriptionFailure("protocol");
			report?.(this.legacy.reason);
			report?.("legacy");
			let confirmed = false;
			try {
				return await runCodexController(executable, model, effort, transcript, env, signal, true, async usage => {
					confirmed = true;
					await record(usage);
				}, windowOverride, report, request.bindWait);
			} finally {
				if (!confirmed) {
					hooks.unconfirmed = true;
					report?.("unconfirmed");
				}
			}
		}
		const current = conn;
		this.active.add(current);
		try {
			const result = await nativeTurn(current, text, request);
			signal.throwIfAborted();
			if (current.authChanged) throw subscriptionFailure("auth");
			if (this.closed) throw subscriptionFailure("interrupted");
			current.previous = undefined;
			if (current.total && !hooks.actualModel && !projection.historyNotice && !current.failed && !this.idle) {
				this.idle = current;
				hooks.commit = content => {
					if (this.idle !== current) return;
					const messages = [...projection.messages, { role: "assistant", content }];
					current.previous = { id: hooks.id, size: messages.length, digest: fingerprint({ ...projection, messages }) };
				};
				this.expiry = setTimeout(() => { this.idle = undefined; void dispose(current); }, 300_000);
				this.expiry.unref();
			}
			return result;
		} finally {
			this.active.delete(current);
			if (this.idle !== current) void dispose(current);
		}
	}

	private async open(r: Request, key: string): Promise<Connection | undefined> {
		const dir = await mkdtemp(join(tmpdir(), "pi-subscription-"));
		let c: Connection | undefined;
		let startingThread = false;
		let closedId: string | undefined;
		const abort = () => { if (c) void dispose(c); };
		try {
			r.signal.throwIfAborted();
			if (this.closed) throw subscriptionFailure("interrupted");
			r.report?.("spawn");
			const rpc = new JsonLineProcess({
				executable: r.executable, cwd: dir, env: subscriptionEnvironment(r.env),
				args: ["app-server", "--listen", "stdio://", "--forced-login-method", "chatgpt",
					"-c", 'model_provider="openai"', ...["apps", "plugins", "hooks", "shell_tool", "unified_exec"].flatMap(f => ["--disable", f])],
				onNotification: (method, params) => {
					if (!c || c.failed || !params || typeof params !== "object") return;
					const data = params as Packet;
					if (method === "account/updated") {
						if (data.authMode !== "chatgpt") this.invalidateAccount();
						return;
					}
					if (method === "account/rateLimits/updated") {
						const update = sanitizeRateLimitUpdate(data);
						if (update) {
							try { this.onRateLimits?.(update); } catch { /* Quota display is advisory. */ }
						}
						return;
					}
					if (c.packet) c.packet(method, data);
					else if (closedThread(method, data) && validId(data.threadId)) {
						if (!c.thread) closedId = data.threadId;
						else if (c.thread === data.threadId) void dispose(c);
					}
				},
				onRequest: async () => { throw new Error("Native tools disabled"); },
				onFailure: () => { if (c) { c.fail?.(); void dispose(c); } },
			});
			c = { rpc, dir, key, thread: "", failed: false,
				unguard: onCodexHostExit(() => {
					void rpc.close();
					try { rmSync(dir, { recursive: true, force: true }); } catch { /* Host is exiting. */ }
				}) };
			this.active.add(c);
			r.signal.addEventListener("abort", abort, { once: true });
			await rpc.request("initialize", { clientInfo: { name: "pi_desktop", version: "0.2.0" }, capabilities: { experimentalApi: true } }, 6000);
			await rpc.notify("initialized", {});
			const account = await rpc.request<Packet>("account/read", { refreshToken: false }, 5000);
			if (account?.account?.type !== "chatgpt") throw subscriptionFailure("auth");
			startingThread = true;
			const info = await rpc.request<Packet>("thread/start", {
				cwd: dir, approvalPolicy: "never", sandbox: "read-only", model: r.model, modelProvider: "openai",
				ephemeral: true, isolatedDynamicTools: true, dynamicTools: [], environments: [],
				baseInstructions: controllerInstructions,
				developerInstructions: "Input is a Pi transcript as JSON. Subsequent messages extend the previous transcript. Only suggest Pi actions in calls. Never execute tools yourself.",
				config: { web_search: "disabled", ...(r.windowOverride ? { model_context_window: r.windowOverride } : {}) },
			}, 8000);
			if (c.authChanged) throw subscriptionFailure("auth");
			if (!info || typeof info !== "object" || Array.isArray(info) || info.error)
				throw subscriptionFailure("protocol");
			if (info.isolatedDynamicTools === undefined || info.isolatedDynamicTools === false) {
				// Older servers acknowledge an unsupported method with {} or a
				// thread response that omits experimental fields. Other malformed
				// responses are not evidence of an unsupported capability.
				if (info.isolatedDynamicTools === undefined && Object.keys(info).length && !validId(info.thread?.id))
					throw subscriptionFailure("protocol");
				this.legacy = { executable: r.executable, reason: "legacyUnsupported" };
				return;
			}
			if (info.isolatedDynamicTools !== true || info.thread?.ephemeral !== true || !validId(info.thread.id) ||
				info.model !== r.model || info.modelProvider !== "openai" || info.approvalPolicy !== "never" ||
				info.sandbox?.type !== "readOnly" || info.sandbox.networkAccess !== false ||
				!Array.isArray(info.instructionSources) || info.instructionSources.length) throw subscriptionFailure("protocol");
			if (closedId === info.thread.id || c.failed) throw subscriptionFailure("interrupted");
			c.thread = info.thread.id;
			return c;
		} catch (error) {
			r.signal.throwIfAborted();
			if (c?.authChanged) throw subscriptionFailure("auth");
			if (error instanceof SubscriptionError) throw error;
			// Reject transient, login and policy failures. A retry through exec is
			// only appropriate for a server that explicitly lacks this capability.
			if (startingThread && error instanceof ExternalRpcError && (error.code === -32601 ||
				(error.code === -32602 && /unknown field|unsupported (?:field|parameter)/i.test(error.message) &&
					/isolatedDynamicTools|dynamicTools|environments/i.test(error.message)))) {
				this.legacy = { executable: r.executable, reason: "legacyMethod" };
				return;
			}
			const message = error instanceof Error ? error.message : "";
			throw subscriptionFailure(/could not start/i.test(message) ? "launch" : subscriptionFailureKind(message));
		} finally {
			r.signal.removeEventListener("abort", abort);
			if (c) {
				this.active.delete(c);
				if (!c.thread) void dispose(c);
			} else await rm(dir, { recursive: true, force: true });
		}
	}
}

export async function nativeTurn(c: Connection, text: string, request: Request) {
	const { signal, report, hooks } = request;
	const items = new SubscriptionItems();
	const seen = new Set<string>();
	let id: string | undefined, visible = false, finished = false, disconnected = false;
	let cancelling = false, interrupted = false, requestedInterrupt = false;
	let total: Tokens | undefined, last: Tokens | undefined;
	const prior = c.total ?? { input: 0, cached: 0, cacheWrite: 0, generated: 0 };
	let completion: NodeJS.Timeout | undefined, probe: NodeJS.Timeout | undefined;
	let flush: (() => void) | undefined;
	type Reply = NonNullable<ReturnType<typeof parseCodexReply>>;
	let succeed!: (reply: Reply) => void;
	let reject!: (error: unknown) => void;
	const result = new Promise<Reply>((ok, fail) => {
		succeed = ok;
		reject = fail;
	});
	const fail = (error: unknown) => {
		if (finished) return;
		finished = true;
		reject(error);
	};
	const invalid = () => { report?.("protocol"); fail(subscriptionFailure("protocol")); };
	const failedTurn = (error?: Packet) => fail(subscriptionFailure(
		subscriptionFailureKind(typeof error?.message === "string" ? error.message : "", error?.codexErrorInfo)));
	const watch = new SubscriptionWatch(reason => {
		if (finished) return;
		report?.("timeout", watch.progress);
		cancelling = true;
		interrupt();
		fail(new DOMException(reason + "未切换至 API。","TimeoutError"));
	}, request.bindWait && (extend => request.bindWait!(() => {
		if (finished || !extend()) return false;
		report?.("nativeExtended",watch.progress);
		return true;
	})));
	function interrupt() {
		if (!id || requestedInterrupt || disconnected) return;
		requestedInterrupt = true;
		void c.rpc.request("turn/interrupt", { threadId: c.thread, turnId: id }, 1200).catch(() => {});
	}
	const cancel = () => {
		if (finished) return;
		cancelling = true;
		report?.("cancel");
		interrupt();
		fail(signal.reason);
	};
	function preview(piece: string) {
		if (!piece || signal.aborted || finished) return;
		watch.delta("body", piece);
		if (!visible && visibleDelta(piece)) {
			report?.("firstText",watch.progress);
			visible = true;
		}
		hooks.text(piece);
	}
	function confirm() {
		if (completion || finished) return;
		watch.close();
		report?.("confirming",watch.progress);
		// A complete item never authorizes tools. Reconcile a lost terminal
		// notification from the latest turn on the same isolated connection.
		probe = setTimeout(() => {
			void c.rpc.request<Packet>("thread/turns/list", {
				threadId: c.thread, limit: 1, sortDirection: "desc", itemsView: "full",
			}, 2500).then(page => {
				const turn = page?.data?.[0];
				if (!finished && turn?.id === id && turn.status !== "inProgress")
					receive("turn/completed", { threadId: c.thread, turn });
			}).catch(() => { /* Ephemeral threads may have no recorded turn history. */ });
		}, 3000);
		completion = setTimeout(invalid, 10000);
	}
	function usage(value?: Packet) {
		const window = value?.modelContextWindow;
		if (counter(window) && window > 0 && window <= 10_000_000) hooks.contextWindow = window;
		const next = tokens(value?.total);
		const base = total ?? prior;
		if (next) {
			// Never count a replay, including an old snapshot under a new turn ID.
			if (next.input < base.input || next.generated < base.generated || next.cached < base.cached ||
				next.cacheWrite < base.cacheWrite || next.input - base.input < next.cached - base.cached + next.cacheWrite - base.cacheWrite ||
				(next.input === base.input && next.generated === base.generated)) return;
			total = next;
		} else if (!total) last = tokens(value?.last) ?? last;
		flush?.();
	}
	function receive(method: string, p: Packet) {
		if (p.threadId !== c.thread || disconnected) return;
		if (closedThread(method, p)) {
			c.failed = disconnected = true;
			fail(subscriptionFailure(p.status?.type === "systemError" ? "service" : "interrupted"));
			flush?.();
			return;
		}
		if (!id) return;
		const turnEvent = method === "turn/completed" || method === "turn/started";
		if ((turnEvent ? p.turn?.id : p.turnId) !== id) return;
		if (method === "thread/tokenUsage/updated") return usage(p.tokenUsage);
		if (cancelling && method === "turn/completed" && p.turn.status === "interrupted") {
			interrupted = true;
			flush?.();
			return;
		}
		if (finished || signal.aborted) return;
		watch.packet();
		if (method === "turn/started" && (p.turn.error || p.turn.status === "failed")) return failedTurn(p.turn.error);
		if (method === "model/rerouted") {
			if (isExternalModelId(p.toModel) && !p.toModel.includes("@")) hooks.actualModel = p.toModel;
			report?.("rerouted");
		} else if (method === "model/safetyBuffering/updated" && typeof p.showBufferingUi === "boolean") {
			report?.(p.showBufferingUi ? "buffering" : "buffered");
		} else if (method === "model/verification") {
			report?.("verification");
		} else if (method === "error") {
			if (p.willRetry === true) report?.("retry");
			else failedTurn(p.error);
		} else if (method === "item/started" || method === "item/completed") {
			const item = p.item;
			if (!validId(item?.id)) return;
			const key = method + ":" + item.id;
			if (!seen.has(key) && seen.size < 4096) {
				seen.add(key);
				watch.activity();
				report?.("item",watch.progress);
			}
			if (item.type === "reasoning" && method === "item/started") report?.("nativeReasoning",watch.progress);
			if (item.type !== "agentMessage") return;
			const complete = method === "item/completed";
			if (!items.item(item, complete)) return invalid();
			if (item.phase === "partial_answer") {
				report?.("partial");
				if (complete) preview(items.takePartial());
			}
			if (complete && (item.phase === "final_answer" || (item.phase == null && parseCodexReply(item.text)))) confirm();
		} else if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
			if (typeof p.delta === "string" && p.delta) {
				watch.delta("reasoning", p.delta);
				report?.("nativeReasoning",watch.progress);
			}
		} else if (method === "item/agentMessage/delta") {
			if (typeof p.delta !== "string" || !p.delta) return;
			const piece = items.delta(p.itemId, p.delta);
			if (piece === undefined) return invalid();
			if (piece) preview(piece);
			if (items.argumentDelta) watch.delta("tool",items.argumentDelta,items.toolName);
			if (items.preparingTool) report?.("nativeTool",watch.progress);
			else if (piece && visible) report?.("nativeText",watch.progress);
			else if (!visible) report?.("nativeOutput",watch.progress);
		} else if (method === "turn/completed") {
			const turn = p.turn;
			if (turn.status === "interrupted") return fail(subscriptionFailure("interrupted"));
			if (turn.status !== "completed" || turn.error) return failedTurn(turn.error);
			report?.("completed");
			const output = items.finish(turn.items);
			if (!output) return invalid();
			preview(output.rest);
			if (finished) return;
			report?.("parsed");
			finished = true;
			succeed(output.reply);
		}
	}
	// The start response and notifications may share a stdout chunk. Bind
	// notifications to the acknowledged turn before displaying or billing.
	const early: [string, Packet][] = [];
	c.packet = (method, p) => {
		if (p.threadId !== c.thread) return;
		if (id) return receive(method, p);
		if (early.length >= 256) return invalid();
		early.push([method, p]);
		if (closedThread(method, p)) {
			// Preserve wire order when the start reply, completed turn and
			// closure arrive together. Do not wait for an ACK that never arrives.
			setImmediate(() => { if (!id) receive(method, p); });
		}
	};
	c.fail = () => {
		disconnected = true;
		fail(subscriptionFailure(c.authChanged ? "auth" : "interrupted"));
		flush?.();
	};
	signal.addEventListener("abort", cancel, { once: true });
	report?.("native",watch.progress);
	if (signal.aborted) cancel();
	else void c.rpc.request<Packet>("turn/start", {
		threadId: c.thread, input: [{ type: "text", text, text_elements: [] }],
		...(request.effort ? { effort: request.effort } : {}), outputSchema: schema,
	}, 30000).then(response => {
		if (disconnected || (finished && !cancelling)) return;
		if (!validId(response?.turn?.id)) return invalid();
		id = response.turn.id;
		if (cancelling) interrupt();
		else { watch.activity(); report?.("started",watch.progress); }
		if (response.turn.status === "failed" || response.turn.status === "interrupted" || response.turn.error)
			receive("turn/completed", { threadId: c.thread, turn: response.turn });
		for (const [method, params] of early) receive(method, params);
		early.length = 0;
		if (!finished && response.turn.status === "completed")
			receive("turn/completed", { threadId: c.thread, turn: response.turn });
	}).catch(e => fail(subscriptionFailure(subscriptionFailureKind(e instanceof Error ? e.message : ""))));
	let counts: Tokens = { input: 0, cached: 0, cacheWrite: 0, generated: 0 };
	let reply;
	try {
		reply = await result;
	} catch (error) {
		if (!signal.aborted) report?.("failed");
		throw error;
	} finally {
		watch.close();
		clearTimeout(completion);
		clearTimeout(probe);
		signal.removeEventListener("abort", cancel);
		// Terminal status and usage are independent notifications. Stop local
		// publication immediately but retain a bounded window for both before
		// the message is persisted. An empty interrupt RPC result is not proof.
		const drained = () => disconnected || (!!total && (!cancelling || interrupted));
		if (!drained() && (id || cancelling)) await new Promise<void>(done => {
			const limit = setTimeout(done, 1500);
			flush = () => { if (drained()) { clearTimeout(limit); done(); } };
		});
		c.packet = undefined;
		c.fail = undefined;
		if (cancelling) report?.(interrupted ? "interruptConfirmed" : "interruptUnconfirmed");
		if (!reply) void dispose(c);
		if (total) {
			counts = { input: total.input - prior.input, cached: total.cached - prior.cached,
				cacheWrite: total.cacheWrite - prior.cacheWrite, generated: total.generated - prior.generated };
		} else if (last) counts = last;
		c.total = total;
		if (counts.input || counts.generated) {
			await request.record({ input: counts.input - counts.cached - counts.cacheWrite, cacheRead: counts.cached,
				cacheWrite: counts.cacheWrite, output: counts.generated, cost: 0,
				...(hooks.actualModel ? { actualModel: hooks.actualModel } : {}) });
			report?.("metered");
		} else {
			hooks.unconfirmed = true;
			report?.("unconfirmed");
		}
	}
	return { reply, ...counts };
}
