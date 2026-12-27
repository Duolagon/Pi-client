import { useEffect, useRef, useState } from "react";
import type { DesktopAPI, DesktopEvent, DesktopTask, RpcExtensionUIRequest, Snapshot } from "../shared.ts";
import { applyEvent, transcript, type Transcript } from "./messages.ts";

type TaskIdentity = Pick<DesktopTask, "id" | "conversationId">;
type TaskSnapshot = Pick<Snapshot, "messages" | "liveTranscript" | "eventSequence" | "pendingUI">;
interface PendingSnapshot {
	events: DesktopEvent[];
	answered: Set<string>;
	droppedThrough?: number;
}
interface TaskView {
	history: Transcript;
	pendingUI: RpcExtensionUIRequest[];
}

const isInteractive = (request: RpcExtensionUIRequest) => ["confirm", "select", "input", "editor"].includes(request.method);

/** Subscribe before fetching the baseline; a snapshot can cross both streamed events and user replies. */
export function watchTaskTranscript(
	task: TaskIdentity,
	source: { snapshot(id: string): Promise<TaskSnapshot>; onEvent: DesktopAPI["onEvent"] },
	publish: (view: TaskView) => void,
	fail: (error: unknown) => void,
) {
	let mounted = true;
	let sequence = 0;
	let view: TaskView = { history: transcript([]), pendingUI: [] };
	let pending: PendingSnapshot | undefined;

	function apply(packet: DesktopEvent) {
		if (packet.sequence !== undefined) {
			if (packet.sequence <= sequence) return;
			sequence = packet.sequence;
		}
		const event = packet.event;
		if (event.type === "extension_ui_request" && isInteractive(event)) {
			if (!view.pendingUI.some(request => request.id === event.id))
				view = { ...view, pendingUI: [...view.pendingUI, event] };
		} else {
			const ended = event.type === "agent_settled" || event.type === "desktop_error";
			view = { history: applyEvent(view.history, event), pendingUI: ended ? [] : view.pendingUI };
		}
	}

	async function load() {
		if (pending || !mounted) return;
		const batch: PendingSnapshot = { events: [], answered: new Set() };
		pending = batch;
		try {
			const snap = await source.snapshot(task.id);
			if (!mounted) return;
			const baseline = snap.eventSequence ?? 0;
			if (batch.droppedThrough !== undefined && baseline < batch.droppedThrough) {
				pending = undefined;
				void load();
				return;
			}
			view = { history: transcript(snap.messages, snap.liveTranscript), pendingUI: snap.pendingUI.filter(isInteractive) };
			sequence = baseline;
		} catch (error) {
			if (!mounted) return;
			fail(error);
		}
		pending = undefined;
		if (batch.events.every(packet => packet.sequence !== undefined))
			batch.events.sort((a, b) => a.sequence! - b.sequence!);
		const settledSinceSnapshot = batch.events.some(packet => packet.event.type === "agent_settled" &&
			(packet.sequence === undefined || packet.sequence > sequence));
		for (const packet of batch.events) apply(packet);
		if (batch.answered.size) view = { ...view, pendingUI: view.pendingUI.filter(request => !batch.answered.has(request.id)) };
		publish(view);
		if (settledSinceSnapshot) void load();
	}

	const unsubscribe = source.onEvent(packet => {
		if (packet.conversationId !== task.conversationId) return;
		if (pending) {
			pending.events.push(packet);
			if (pending.events.length > 512)
				pending.droppedThrough = Math.max(pending.droppedThrough ?? 0, pending.events.shift()?.sequence ?? Infinity);
			return;
		}
		apply(packet);
		publish(view);
		if (packet.event.type === "agent_settled") void load();
	});
	void load();
	return {
		answered(id: string) {
			pending?.answered.add(id);
			view = { ...view, pendingUI: view.pendingUI.filter(request => request.id !== id) };
			publish(view);
		},
		close() { mounted = false; unsubscribe(); },
	};
}

export function useTaskTranscript(api: DesktopAPI, task: TaskIdentity | null, fail: (error: unknown) => void) {
	const [snapshot, setSnapshot] = useState<{ taskId: string; view: TaskView }>();
	const subscription = useRef<ReturnType<typeof watchTaskTranscript> | undefined>(undefined);
	const taskId = task?.id;
	const conversationId = task?.conversationId;
	useEffect(() => {
		if (!taskId || !conversationId) return;
		setSnapshot(undefined);
		void api.tasks.viewing(conversationId, true).catch(() => {});
		const current = watchTaskTranscript({ id: taskId, conversationId }, { snapshot: api.tasks.snapshot, onEvent: api.onEvent },
			view => setSnapshot({ taskId, view }), fail);
		subscription.current = current;
		return () => {
			current.close();
			subscription.current = undefined;
			void api.tasks.viewing(conversationId, false).catch(() => {});
		};
	}, [api, taskId, conversationId, fail]);
	return {
		view: snapshot?.taskId === taskId ? snapshot?.view : undefined,
		respond: async (response: Parameters<DesktopAPI["tasks"]["respond"]>[1]) => {
			if (!taskId) return;
			const current = subscription.current;
			await api.tasks.respond(taskId, response);
			if (current === subscription.current) current?.answered(response.id);
		},
	};
}
