import { createHash } from "node:crypto";
import { WebSocket, type Dispatcher } from "undici";
import type { PlanOutcome, PlanRequest, PlanTurn } from "./siwc-responses.ts";
import { subscriptionId, type PlanStage } from "./subscription-trace.ts";

export type Connect = (token: string, signal: AbortSignal) => Promise<WebSocket>;

export function connectPlanSocket(token: string, signal: AbortSignal, dispatcher?: Dispatcher) {
	return new Promise<WebSocket>((resolve, reject) => {
		signal.throwIfAborted();
		const ws = new WebSocket("wss://api.openai.com/v1/responses", {
			dispatcher, headers: { Authorization: "Bearer " + token },
		});
		const fail = () => {
			clear();
			ws.close();
			reject(Error("Subscription connection unavailable"));
		};
		const clear = () => {
			signal.removeEventListener("abort", fail);
			ws.onopen = ws.onerror = ws.onclose = null;
		};
		ws.onopen = () => { clear(); resolve(ws); };
		ws.onclose = ws.onerror = fail;
		signal.addEventListener("abort", fail, { once: true });
		ws.addEventListener("close", () => { void dispatcher?.destroy().catch(() => {}); }, { once: true });
	});
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Cursor = { socket: WebSocket; key: string; priorId: string; responseId: string; release(close?: boolean): void };
type Exchange = { response: Response; finish(outcome: PlanOutcome): void };

// A cursor is local to one engine permit. Consume it before any await so even
// simultaneous requests cannot share a live inference or a stale response ID.
export class PlanSockets {
	private idle?: Cursor;
	private generation = 0;
	private cooldown = 0;
	close() {
		this.generation++;
		this.idle?.release();
		this.idle = undefined;
	}

	async begin(connect: Connect, token: string, session: AbortSignal, abort: AbortSignal, turn: PlanTurn,
		request: PlanRequest, stage?: (value: PlanStage) => void): Promise<Exchange | undefined> {
		const generation = ++this.generation;
		const cursor = this.idle;
		this.idle = undefined;
		const { input, stream: _stream, ...settings } = request;
		const localId = turn.localId;
		if (!subscriptionId(localId) || Date.now() < this.cooldown || JSON.stringify(input).length < 65536) {
			cursor?.release();
			return;
		}
		const credential = hash(token);
		const key = (history: unknown[]) => hash([credential, settings, history]);
		const reuse = cursor && cursor.socket.readyState === 1 && cursor.priorId === turn.priorId &&
			input.at(-1)?.role === "user" && cursor.key === key(input.slice(0,-1)) ? cursor : undefined;
		let socket: WebSocket;
		if (reuse) {
			socket = reuse.socket;
			reuse.release(false);
		} else {
			cursor?.release();
			try {
				socket = await connect(token, AbortSignal.any([abort, AbortSignal.timeout(5000)]));
			} catch {
				abort.throwIfAborted();
				this.cooldown = Date.now() + 60_000;
				stage?.("directFallback");
				return;
			}
		}
		if (abort.aborted || session.aborted || generation !== this.generation) {
			socket.close();
			throw Error("Stale subscription");
		}
		const payload = JSON.stringify({ type: "response.create", ...settings,
			...(reuse ? { previous_response_id: reuse.responseId, input: input.slice(-1) } : { input }) });
		let terminal = false, responseId: string | undefined, complete = false;
		let controller!: ReadableStreamDefaultController<Uint8Array>;
		const detach = () => {
			socket.onmessage = socket.onerror = socket.onclose = null;
			abort.removeEventListener("abort", fail);
		};
		const fail = () => {
			if (!terminal) controller.error(Error("Subscription stream interrupted"));
			detach();
			socket.close();
		};
		const body = new ReadableStream<Uint8Array>({
			start(c) { controller = c; },
			cancel() { if (!terminal) fail(); },
		});
		abort.addEventListener("abort", fail, { once: true });
		socket.onerror = socket.onclose = fail;
		socket.onmessage = event => {
			try {
				if (typeof event.data !== "string" || event.data.length > 16 * 1024 * 1024) return fail();
				const frame = JSON.parse(event.data);
				// Subscription sockets send control metadata before response.created.
				// It cannot start a turn, reset a deadline or release content.
				if (frame.type === "codex.response.metadata" || frame.type === "codex.rate_limits" ||
					frame.type === "rate_limits.updated") return;
				const data = frame.response;
				if (frame.type === "response.created") {
					if (responseId || typeof data?.id !== "string" || !/^[\w-]{1,256}$/.test(data.id) ||
						data.id === reuse?.responseId || data.status !== "in_progress") return fail();
					responseId = data.id;
				}
				if (frame.type !== "error" && frame.type !== "response.failed" && !responseId) return fail();
				if (frame.type === "response.completed" && data?.id !== responseId) return fail();
				// Feed one canonical frame to the same validation and metering path as HTTP.
				controller.enqueue(Buffer.from("data: " + JSON.stringify(frame) + "\n\n"));
				if (["error","response.completed","response.incomplete","response.failed","response.cancelled"].includes(frame.type)) {
					terminal = true;
					complete = frame.type === "response.completed" && data?.id === responseId && data?.model === request.model;
					detach();
					controller.close();
				}
			} catch { fail(); }
		};
		stage?.(reuse ? "directReuse" : "directSocket");
		// No fallbacks beyond this point, even on an ambiguous send failure.
		try { socket.send(payload); } catch { fail(); throw Error("Subscription send failed"); }
		return {
			response: new Response(body, { headers: { "content-type": "text/event-stream" } }),
			finish: outcome => {
				detach();
				if (!complete || !responseId || !outcome.reply || outcome.reply.calls.length || !outcome.usage ||
					session.aborted || abort.aborted || generation !== this.generation || socket.readyState !== 1) {
					socket.close();
					return;
				}
				const expire = () => release();
				const timer = setTimeout(expire, 300_000);
				timer.unref();
				const release = (close = true) => {
					clearTimeout(timer);
					session.removeEventListener("abort", expire);
					socket.onclose = socket.onerror = socket.onmessage = null;
					if (this.idle?.socket === socket) this.idle = undefined;
					if (close) socket.close();
				};
				socket.onclose = socket.onerror = socket.onmessage = expire;
				session.addEventListener("abort", expire, { once: true });
				this.idle = { socket, key: key([...input, {role:"assistant",content:outcome.reply.text}]), priorId: localId, responseId, release };
			},
		};
	}
}
