import assert from "node:assert/strict";
import { test } from "node:test";
import type { DesktopEvent, Message, RpcExtensionUIRequest, Snapshot } from "../src/shared.ts";
import { watchTaskTranscript } from "../src/renderer/useTaskTranscript.ts";

type TaskSnapshot = Pick<Snapshot, "messages" | "pendingUI" | "eventSequence">;
const message = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const approval: RpcExtensionUIRequest = { type: "extension_ui_request", method: "confirm", id: "permit", title: "Approve?", message: "Fixture" };

test("task views replay new messages and approvals once across late snapshots", async () => {
	const requests: PromiseWithResolvers<TaskSnapshot>[] = [];
	let listener: ((packet: DesktopEvent) => void) | undefined;
	let view: Parameters<Parameters<typeof watchTaskTranscript>[2]>[0] | undefined;
	const watch = watchTaskTranscript({ id: "task", conversationId: "child" }, {
		snapshot() {
			assert.ok(listener, "stream must be attached before snapshot");
			const pending = Promise.withResolvers<TaskSnapshot>();
			requests.push(pending);
			return pending.promise;
		},
		onEvent(callback) { listener = callback; return () => { listener = undefined; }; },
	}, next => { view = next; }, assert.fail);
	const send = (sequence: number, event: DesktopEvent["event"], conversationId = "child") =>
		listener?.({ conversationId, sequence, event });
	send(9, { type: "message_end", message: message("covered by baseline") });
	send(15, { type: "message_end", message: message("other conversation") }, "other");
	send(12, { type: "message_end", message: message("newer") });
	send(11, approval);
	send(12, { type: "message_end", message: message("duplicate") });
	requests[0].resolve({ eventSequence: 10, messages: [message("baseline")], pendingUI: [] });
	await requests[0].promise;
	assert.deepEqual(view?.history.messages, [message("baseline"), message("newer")]);
	assert.deepEqual(view?.pendingUI, [approval]);

	send(13, { type: "agent_settled", aborted: false });
	watch.answered(approval.id);
	send(14, { type: "message_end", message: message("follow-up") });
	requests[1].resolve({ eventSequence: 13, messages: [message("finalized")], pendingUI: [approval] });
	await requests[1].promise;
	assert.deepEqual(view?.pendingUI, []);
	assert.deepEqual(view?.history.messages, [message("finalized"), message("follow-up")]);

	send(15, { type: "agent_settled", aborted: false });
	watch.close();
	assert.equal(listener, undefined);
	requests[2].resolve({ eventSequence: 15, messages: [], pendingUI: [] });
	await requests[2].promise;
	assert.deepEqual(view?.history.messages, [message("finalized"), message("follow-up")]);
});

test("a child engine error clears approvals and live tools even across a late snapshot", async () => {
	for (const delayed of [true, false]) {
		const baseline = Promise.withResolvers<TaskSnapshot>();
		let listener: ((packet: DesktopEvent) => void) | undefined;
		let view: Parameters<Parameters<typeof watchTaskTranscript>[2]>[0] | undefined;
		const watch = watchTaskTranscript({ id: "task", conversationId: "child" }, {
			snapshot: () => baseline.promise,
			onEvent(callback) { listener = callback; return () => { listener = undefined; }; },
		}, next => { view = next; }, assert.fail);
		const release = async () => {
			baseline.resolve({ eventSequence: 1, messages: [message("keep")], pendingUI: [] });
			await baseline.promise;
		};
		if (!delayed) await release();
		const send = (sequence: number, event: DesktopEvent["event"]) =>
			listener?.({ conversationId: "child", sequence, event });
		send(2, { type: "tool_execution_start", toolCallId: "file", toolName: "write", args: {} });
		send(3, approval);
		send(4, { type: "desktop_error", message: "Pi exited" });
		if (delayed) await release();
		assert.deepEqual(view?.pendingUI, []);
		assert.deepEqual(view?.history.tools, {});
		assert.deepEqual(view?.history.messages, [message("keep")]);
		watch.close();
	}
});
