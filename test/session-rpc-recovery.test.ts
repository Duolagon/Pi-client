import assert from "node:assert/strict";
import { test } from "node:test";
import { DesktopService } from "../src/backend.ts";
import { AgentProcess } from "../src/rpc.ts";
import type { Command } from "../src/shared.ts";
import { transcript } from "../src/transcript.ts";

const response = { type: "extension_ui_response", id: "approve", confirmed: true } as const;
const prompt = { role: "user", content: "local fixture", timestamp: 123 };

// Drive the real service methods without starting a child, opening personal files or loading credentials.
function fixture() {
	const calls: string[] = [];
	const approvals: string[][] = [];
	const fail = new Set<string>();
	const agent = {
		beforeRequest: (_type: string) => {},
		async respond() { calls.push("respond"); },
		async request({ type }: Command) {
			calls.push(type);
			agent.beforeRequest(type);
			if (fail.has(type)) throw new Error("simulated request rejection");
			switch (type) {
				case "get_session_stats": return { toolCalls: 1 };
				case "get_available_thinking_levels": return { levels: ["low"] };
				case "get_commands": return { commands: [{ name: "demo" }] };
				case "get_state": return { isStreaming: true };
				case "get_messages": return { messages: [prompt] };
				default: throw new Error("unexpected command " + type);
			}
		},
	};
	const runtime = {
		conversationId: "chat", agent, engineStatus: "ready", engineError: undefined as string | undefined,
		busy: true, state: { isStreaming: true }, eventSequence: 11, transcriptRevision: 2,
		liveTranscript: { tools: {}, assistant: { role: "assistant", content: [{ type: "text", text: "partial" }] } },
		pendingUI: new Map([[response.id, { id: response.id, type: "extension_ui_request", method: "confirm" }]]),
		answeredUI: new Set<string>(),
	};
	const service: DesktopService = Object.assign(Object.create(DesktopService.prototype), {
		options: { tracing: { approvalResponse(...event: string[]) { approvals.push(event); } } },
		store: {
			tasks: [], projects: [], settings: { agentDir: "fixture" }, activeId: "chat",
			conversations: [{ id: "chat", project: "fixture", sessionFile: "fixture.jsonl", sessionLeafId: "active-leaf" }],
		},
		runtimes: new Map([["chat", runtime]]),
		costReservations: new Map([
			["active-review", { owner: "chat", amount: 0.05 }],
			["other-review", { owner: "other", amount: 0.25 }],
		]),
		projectAvailable: async () => true,
		projectTrustState: async () => ({}),
		auxiliaryCosts: async () => ({ btw: 0, commit: 0 }),
		providerAuthenticated: () => false,
		heldNotificationCount: () => 0,
		historyAvailable: true,
		history: { async inspect(input: unknown) {
			assert.deepEqual(input, { sessionFile: "fixture.jsonl", leafId: "active-leaf" });
			calls.push("history");
			return { messages: [prompt] };
		} },
	});
	return { service, runtime, calls, fail, approvals };
}

test("a failed in-flight approval remains visible and a retry is delivered exactly once", async () => {
	const { service, runtime, approvals } = fixture();
	let rejectWrite!: (error: Error) => void;
	const first = new Promise<void>((_, reject) => { rejectWrite = reject; });
	let attempts = 0;
	runtime.agent.respond = async () => { if (++attempts === 1) await first; };
	const original = service.respond(response, "chat");
	const duplicate = service.respond(response);
	assert.equal((await service.snapshot()).pendingUI.length, 1);
	assert.equal(attempts, 1);
	rejectWrite(new Error("write failed"));
	await Promise.all([assert.rejects(original, /write failed/), assert.rejects(duplicate, /write failed/)]);
	assert.equal((await service.snapshot()).pendingUI.length, 1);
	assert.equal(runtime.answeredUI.size, 0);
	assert.deepEqual(approvals, []);
	await Promise.all([service.respond(response), service.respond(response, "chat")]);
	await service.respond(response, "chat");
	assert.equal(attempts, 2);
	assert.deepEqual(approvals, [["chat", "approve", "approved"]]);
	assert.equal((await service.snapshot()).pendingUI.length, 0);
	assert.ok(runtime.answeredUI.has(response.id));
});

test("an individual write failure does not poison the pipe, while a terminal failure rejects future writes", async () => {
	let writes = 0;
	const agent: AgentProcess = Object.assign(Object.create(AgentProcess.prototype), {
		writes: Promise.resolve(),
		child: { stdin: { write(_data: string, done: (error?: Error) => void) {
			done(++writes === 1 ? new Error("temporary failure") : undefined);
		} } },
	});
	await assert.rejects(agent.respond(response), /temporary failure/);
	await agent.respond(response);
	Object.assign(agent, { failure: new Error("process exited") });
	await assert.rejects(agent.respond(response), /process exited/);
	assert.equal(writes, 2);
});

test("an unavailable agent cannot consume a pending approval", async () => {
	const { service, runtime, calls } = fixture();
	runtime.engineStatus = "starting";
	await assert.rejects(service.respond(response, "chat"), /尚未就绪/);
	assert.equal(runtime.pendingUI.size, 1);
	assert.equal(runtime.answeredUI.size, 0);
	runtime.engineStatus = "ready";
	await service.respond(response, "chat");
	assert.deepEqual(calls, ["respond"]);
});

test("partial snapshot RPC failures preserve the transcript, replay cursor and active approval", async () => {
	for (const type of ["get_session_stats", "get_commands", "get_available_thinking_levels", "get_state"]) {
		const { service, runtime, calls, fail } = fixture();
		fail.add(type);
		const partial = await service.snapshot();
		assert.equal(partial.engineStatus, "ready");
		assert.equal(partial.engineError, undefined);
		assert.equal(partial.snapshotWarning, "metadata");
		assert.equal(partial.reservedCostUsd, 0.05, "only this conversation's live hold survives partial metadata");
		assert.equal(partial.eventSequence, 11);
		assert.equal(partial.state?.isStreaming, true);
		assert.equal(transcript(partial.messages, partial.liveTranscript).messages.length, 2);
		assert.equal(partial.pendingUI.length, 1);
		assert.equal(calls.includes("history"), false);
		await service.respond(response, "chat");
		assert.ok(calls.includes("respond"));
		fail.clear();
		const restored = await service.snapshot();
		assert.equal(restored.engineError, undefined);
		assert.equal(restored.snapshotWarning, undefined);
		assert.equal(restored.pendingUI.length, 0);
		assert.equal(runtime.engineStatus, "ready");
		assert.equal(calls.filter(item => item === type).length, 2);
	}
});

test("a transient message read failure is retried before reading older history", async () => {
	const { service, runtime, calls } = fixture();
	runtime.agent.beforeRequest = type => {
		if (type === "get_messages" && calls.filter(item => item === type).length === 1) throw new Error("read interrupted");
	};
	const recovered = await service.snapshot();
	assert.equal(recovered.engineError, undefined);
	assert.equal(recovered.snapshotWarning, undefined);
	assert.deepEqual(recovered.messages, [prompt]);
	assert.equal(calls.filter(item => item === "get_messages").length, 2);
	assert.equal(calls.includes("history"), false);
});

test("an unavailable message list recovers the current branch plus the live assistant and resumes RPC on refresh", async () => {
	const { service, calls, fail } = fixture();
	fail.add("get_messages");
	const fallback = await service.snapshot();
	assert.equal(fallback.engineStatus, "ready");
	assert.equal(fallback.engineError, undefined);
	assert.equal(fallback.snapshotWarning, "messages");
	assert.deepEqual(fallback.messages, [prompt]);
	assert.equal(fallback.liveTranscript?.assistant?.role, "assistant");
	assert.equal(fallback.eventSequence, 11);
	assert.equal(fallback.pendingUI.length, 1);
	assert.equal(calls.filter(item => item === "get_messages").length, 2);
	assert.equal(calls.filter(item => item === "history").length, 1);
	fail.clear();
	assert.equal((await service.snapshot()).snapshotWarning, undefined);
	assert.equal(calls.at(-1), "get_messages");
});

test("an exit during a snapshot takes precedence over a late streaming state", async () => {
	const { service, runtime } = fixture();
	runtime.agent.beforeRequest = type => {
		if (type === "get_messages") {
			runtime.engineStatus = "error";
			runtime.engineError = "process exited";
			runtime.pendingUI.clear();
			throw new Error("read interrupted");
		}
	};
	const ended = await service.snapshot();
	assert.equal(ended.engineStatus, "error");
	assert.equal(ended.engineError, "process exited");
	assert.equal(ended.snapshotWarning, undefined);
	assert.equal(ended.state?.isStreaming, false);
	assert.equal(ended.pendingUI.length, 0);
	assert.equal(ended.liveTranscript, undefined);
	assert.deepEqual(ended.messages, [prompt]);
});

test("a terminated process remains failed and restores saved history without issuing RPCs", async () => {
	const { service, runtime, calls } = fixture();
	runtime.engineStatus = "error";
	runtime.engineError = "process exited";
	runtime.pendingUI.clear();
	const ended = await service.snapshot();
	assert.equal(ended.engineStatus, "error");
	assert.equal(ended.engineError, "process exited");
	assert.equal(ended.state?.isStreaming, false);
	assert.deepEqual(ended.messages, [prompt]);
	assert.deepEqual(calls, ["history"]);
});

test("continuous finalized messages cannot starve the approval snapshot", async () => {
	const { service, runtime, calls } = fixture();
	runtime.agent.beforeRequest = type => {
		if (type === "get_messages") runtime.transcriptRevision++;
	};
	const partial = await service.snapshot();
	assert.equal(calls.filter(type => type === "get_messages").length, 3);
	assert.equal(partial.snapshotWarning, "messages");
	assert.equal(partial.engineStatus, "ready");
	assert.equal(partial.pendingUI.length, 1);
	assert.deepEqual(partial.messages, [prompt]);
	runtime.agent.beforeRequest = () => {};
	assert.equal((await service.snapshot()).snapshotWarning, undefined);
});

for (const key of ["projectTrustState","auxiliaryCosts"]) test("a queued user turn settling during "+key+" cannot leave idle state with stale messages", async () => {
	const { service, runtime } = fixture();
	const final = { ...prompt, content: "last queued user message" };
	let settled = false;
	const request = runtime.agent.request.bind(runtime.agent);
	Object.assign(runtime.agent, { request(command: Command) {
		if (command.type === "get_state") return Promise.resolve({ isStreaming: !settled });
		if (command.type === "get_messages") return Promise.resolve({ messages: settled ? [prompt, final] : [prompt] });
		return request(command);
	}});
	Object.assign(service, { [key]: async () => {
		settled = true;
		runtime.transcriptRevision++;
		runtime.eventSequence++;
		runtime.state = {isStreaming:false};
		runtime.busy = false;
		runtime.pendingUI.clear();
		return undefined;
	}});
	const result = await service.snapshot();
	assert.equal(result.state?.isStreaming, false);
	assert.equal(result.eventSequence, runtime.eventSequence);
	assert.deepEqual(result.messages,[prompt,final]);
});
