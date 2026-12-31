import { PlanSockets, type Connect } from "./siwc-socket.ts";
import type { PlanStage } from "./subscription-trace.ts";
import type { SiwcAuth } from "./siwc-auth.ts";
import { SiwcResponses, type PlanOutcome, type PlanTurn } from "./siwc-responses.ts";
import { CHATGPT_PROVIDER, subscriptionModels, type SubscriptionModel, type SubscriptionStatus } from "./chatgpt-types.ts";
import type { Permit } from "./request-authorization.ts";

export type PlanAuth = Pick<SiwcAuth, "connect" | "status" | "refreshModels" | "access" | "disconnect" | "close">;

export async function planStatus(auth: PlanAuth, login: boolean, signal?: AbortSignal, existing?: string): Promise<SubscriptionStatus> {
	let status = login ? await auth.connect(existing, signal) : await auth.status();
	if (!login && status.accountId && !status.warning) status = await auth.refreshModels(signal);
	if (!status.connected || !status.accountId) return { transport: "direct", state: "login", models: [], notice: status.warning, profiles: status.accounts, pendingGrant: !!status.accountId };
	const models = subscriptionModels(status.models.map(m => ({ ...m, id: m.slug })));
	return { transport: "direct", state: models.length ? "ready" : "unavailable", models,
		preferred: models[0]?.id, notice: status.warning, label: status.accounts.find(a => a.id === status.accountId)?.label };
}

export type PlanHandler = ((input: unknown, permit: Permit, signal: AbortSignal, emit: (text: string) => void,
	stage?: (value: PlanStage, progress?: import("./subscription-trace.ts").SubscriptionProgress) => void) => Promise<PlanOutcome>) & { close?(): void; extend?(id: string): boolean };
const disconnected = "Pi 的 ChatGPT 授权已变化，请在设置中重新连接。";
export function planHandler(auth: PlanAuth, account: string, models: SubscriptionModel[], isActive: () => boolean,
	network: typeof fetch = (...args) => fetch(...args), pause?: () => void, connect?: Connect): PlanHandler {
	const responses = new SiwcResponses();
	const sockets = new PlanSockets();
	const handle: PlanHandler = async (raw, permit, signal, emit, stage) => {
		const body = raw as PlanTurn;
		const model = models.find(m => m.id === body?.model);
		if (!isActive() || !model || !Array.isArray(body.projection?.messages) || !Array.isArray(body.projection.tools) ||
			(body.projection.system !== undefined && typeof body.projection.system !== "string") ||
			(body.effort !== undefined && !model.efforts.includes(body.effort))) return { error: disconnected, notSent: true };
		const ref = { provider: CHATGPT_PROVIDER, id: model.id };
		let session;
		try { session = await auth.access(signal, undefined, account); }
		catch { return { error: disconnected, notSent: true }; }
		if (!isActive() || session.accountId !== account || !session.models.some(m => m.slug === model.id))
			return { error: disconnected, notSent: true };
		const stop = await permit({ at: "request", meter: ref, spent: 0, anticipated: 0 });
		if (stop) return { error: stop.content, notSent: true };
		const scope = AbortSignal.any([signal, session.signal]);
		if (scope.aborted || !isActive()) return { error: disconnected, notSent: true };
		// Never forward an upstream body, headers, URL or credentials across the worker bridge.
		let denied: string | undefined;
		let exchange: Awaited<ReturnType<PlanSockets["begin"]>>;
		const outcome = await responses.run(body, async (request, abort) => {
			if (connect) {
				exchange = await sockets.begin(connect, session.token, session.signal, abort, body, request, stage);
				if (exchange) return exchange.response;
				abort.throwIfAborted();
				if (!isActive()) throw Error("Subscription changed");
			}
			const send = (token: string, tokenSignal: AbortSignal) => network("https://api.openai.com/v1/responses", {
				method: "POST", redirect: "error", signal: AbortSignal.any([abort, tokenSignal]),
				headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "text/event-stream" },
				body: JSON.stringify(request),
			});
			const result = await send(session.token, session.signal);
			if (result.status !== 401) return result;
			// A rejected credential is the only retry, before any successful HTTP response.
			void result.body?.cancel().catch(() => {});
			const fresh = await auth.access(abort, session.token, account).catch(() => undefined);
			if (!fresh || !isActive() || fresh.accountId !== account || !fresh.models.some(m => m.slug === model.id))
				return new Response(null, { status: 401 });
			const second = await permit({ at: "request", meter: ref, spent: 0, anticipated: 0 });
			if (second || !isActive() || abort.aborted || fresh.signal.aborted) {
				denied = second?.content ?? disconnected;
				return new Response(null, { status: 401 });
			}
			return send(fresh.token, fresh.signal);
		}, scope, emit, stage);
		let delivered = false;
		try {
			if (denied) return { error: denied, notSent: true };
			if (outcome.limited && isActive()) pause?.();
			if (!outcome.notSent && !outcome.replayed) {
				const usage = outcome.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unconfirmed: true as const };
				const stop = await permit({ at: "model", meter: { ...ref, usage }, spent: 0, anticipated: 0 });
				if (stop) return { ...outcome, reply: undefined, error: stop.content };
			}
			if (scope.aborted || !isActive()) return { ...outcome, reply: undefined, error: disconnected };
			delivered = true;
			return outcome;
		} finally {
			exchange?.finish(delivered ? outcome : {});
		}
	};
	handle.close = () => sockets.close();
	handle.extend = id => isActive() && responses.extend(id);
	return handle;
}
