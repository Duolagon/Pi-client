import { AsyncLocalStorage } from "node:async_hooks";
import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession, InputSource, PromptOptions } from "@earendil-works/pi-coding-agent";
import type { ComposerDraftLayout } from "./composer-draft.ts";

interface Delivery {
	desktopDeliveryId: string;
	desktopDraft?: ComposerDraftLayout;
}
type Decode = (text: string) => { text: string; delivery: Delivery } | undefined;
interface Admission {
	agent: Agent;
	delivery?: Delivery;
}

// Pi 1.10's RPC accepts only text and images. Bind the private envelope to
// the actual user message before Pi enqueues it, even if input hooks rewrite
// its text, launch a nested prompt, or race a background notification.
const installed = Symbol.for("pi-desktop.composer-admissions.v1");

export function bindComposerEngine(Session: typeof AgentSession, manager: object, decode: Decode) {
	const prototype = Session.prototype as AgentSession & { [installed]?: WeakMap<object, Decode> };
	if (prototype[installed]) {
		prototype[installed].set(manager, decode);
		return;
	}
	const decoders = new WeakMap<object, Decode>([[manager, decode]]);
	const wrapped = new WeakSet<Agent>();
	const pending = new WeakMap<AgentMessage, Delivery>();
	const writers = new WeakMap<AgentSession["sessionManager"], Set<string>>();
	const admission = new AsyncLocalStorage<Admission | undefined>();
	function attach(agent: Agent, message: AgentMessage | undefined) {
		const active = admission.getStore();
		if (!active?.delivery || active.agent !== agent || message?.role !== "user") return;
		// Preserve object identity: Pi tracks queued messages containing images in a WeakSet.
		pending.set(message, active.delivery);
		active.delivery = undefined;
	}
	// message_end handlers can replace the content. Pi 1.10 updates the
	// original object in place and appends it after all handlers return.
	function wrapWriter(manager: AgentSession["sessionManager"]) {
		const existing = writers.get(manager);
		if (existing) return existing;
		const accepted = new Set<string>();
		// Include inactive branches. Moving the history cursor never makes a
		// previously delivered RPC eligible for another execution.
		for (const entry of manager.getEntries()) {
			if (entry.type === "message" && entry.message.role === "user" &&
				"desktopDeliveryId" in entry.message && typeof entry.message.desktopDeliveryId === "string")
				accepted.add(entry.message.desktopDeliveryId);
		}
		const append = manager.appendMessage.bind(manager);
		manager.appendMessage = message => {
			if (message.role !== "user") return append(message);
			const delivery = pending.get(message);
			if (!delivery) return append(message);
			const id = append({ ...message, ...delivery });
			pending.delete(message);
			return id;
		};
		writers.set(manager, accepted);
		return accepted;
	}
	function wrapAgent(agent: Agent) {
		if (wrapped.has(agent)) return;
		const prompt = agent.prompt.bind(agent);
		agent.prompt = (input: AgentMessage | AgentMessage[] | string, images?: Parameters<Agent["prompt"]>[1]) => {
			if (typeof input === "string") return prompt(input, images);
			attach(agent, Array.isArray(input) ? input.find(m => m.role === "user") : input);
			return prompt(input);
		};
		for (const method of ["steer", "followUp"] as const) {
			const original = agent[method].bind(agent);
			agent[method] = message => {
				attach(agent, message);
				return original(message);
			};
		}
		wrapped.add(agent);
	}
	function receive(session: AgentSession, text: string, source: InputSource | undefined) {
		if (source !== "rpc") return;
		const envelope = decoders.get(session.sessionManager)?.(text);
		if (!envelope) return;
		const accepted = wrapWriter(session.sessionManager);
		const id = envelope.delivery.desktopDeliveryId;
		if (accepted.has(id)) throw new Error("引擎已接收这条指令，未重复执行。");
		accepted.add(id);
		wrapAgent(session.agent);
		return { text: envelope.text, scope: { agent: session.agent, delivery: envelope.delivery } };
	}
	const prompt = prototype.prompt;
	// A prompt arriving during agent_settled is redispatched by Pi with its
	// original options. Keep the admission attached to this call only.
	const deferred = new WeakMap<PromptOptions, Admission>();
	prototype.prompt = async function(text, options) {
		const request = receive(this, text, options?.source);
		const scope = request?.scope ?? (options && deferred.get(options));
		if (request) {
			options = { ...options };
			deferred.set(options, request.scope);
		}
		return admission.run(scope, () => prompt.call(this, request?.text ?? text, options));
	};
	for (const method of ["steer", "followUp"] as const) {
		const original = prototype[method];
		prototype[method] = async function(text, images, options) {
			const request = receive(this, text, options?.source);
			return admission.run(request?.scope, () => original.call(this, request?.text ?? text, images, options));
		};
	}
	Object.defineProperty(prototype, installed, { value: decoders });
}
