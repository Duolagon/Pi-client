import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { DesktopService } from "../src/backend.ts";
import { buildSubagentPanelState } from "../src/renderer/subagent-panel-state.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

/** Count requests at the HTTP boundary. A parent notification is a separate run. */
async function setup(t: TestContext) {
	const fixture = await createCoreFixture();
	let calls = 0;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		const messages = JSON.parse(body).messages;
		const user = messages.findLast((entry: { role: string }) => entry.role === "user")?.content;
		const child = JSON.stringify(user ?? "").includes("local-cancel-probe") && !body.includes("<task-notification");
		if (child) calls++;
		const step = !child ? undefined : calls === 1 ? ["read", { path: "seed.txt" }]
			: calls === 2 ? ["write", { path: "unexpected.txt", content: "synthetic" }] : undefined;
		const delta = step ? { tool_calls: [{ index: 0, id: "local-" + calls, type: "function",
			function: { name: step[0], arguments: JSON.stringify(step[1]) } }] } : { content: "finished" };
		res.writeHead(200, { "content-type": "text/event-stream" });
		for (const chunk of [
			{ choices: [{ index: 0, delta }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: step ? "tool_calls" : "stop" }],
				usage: { prompt_tokens: 11, completion_tokens: 7 } },
		]) res.write("data: " + JSON.stringify({ id: "response-" + calls, ...chunk }) + "\n\n");
		res.end("data: [DONE]\n\n");
	});
	let host: DesktopService | undefined;
	t.after(async () => {
		try {
			await host?.close();
		} finally {
			server.closeAllConnections();
			server.close();
			await fixture.cleanup();
		}
	});
	await new Promise<void>((done, fail) => {
		server.once("error", fail);
		server.listen(0, "127.0.0.1", done);
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const origin = "http://127.0.0.1:" + address.port;
	const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: fixture.project,
		env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
	await git("init", "-q");
	await git("add", "--", "seed.txt");
	await git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Fixture");
	const service = host = new DesktopService({
		dataDir: fixture.dataDir, initialProject: fixture.project, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root },
		providerBaseUrls: { deepseek: origin }, balanceOrigin: origin,
		encrypt: value => Buffer.from(value).toString("base64"), decrypt: value => Buffer.from(value, "base64").toString(),
	});
	await service.initialize();
	const { active } = await service.saveSettings({ permission: "ask", theme: "light", provider: "deepseek", apiKey: "fixture-only" });
	assert.ok(active);
	await service.setWerewolfEnabled(active.id, false);
	const task = await service.startTask({ message: "local-cancel-probe", isolation: "worktree" }, {
		parentConversationId: active.id, parentToolCallId: "local-call", subagentType: "general-purpose",
		delegationDepth: 1, readOnly: false, runInBackground: true,
	});
	return { service, task, parent: active.id, calls: () => calls };
}

for (const stage of ["write started", "approval visible"]) {
	test("task cancellation waits for acknowledgement and stops HTTP calls at " + stage, { timeout: 25000 }, async t => {
		const { service, task, parent, calls } = await setup(t);
		const acknowledged = Promise.withResolvers<void>();
		const settled = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const statuses: string[] = [];
		const approvals: string[] = [];
		let aborts = 0;
		let stopped: Promise<unknown> | undefined;
		service.subscribeTasks(packet => {
			if (packet.type === "task_updated" && packet.task.id === task.id) statuses.push(packet.task.status);
		});
		// Delay only the return of the real RPC acknowledgement to the host.
		const internals = service as unknown as {
			runtimes: Map<string, {
				agent: { request(command: { type: string }): Promise<unknown> };
				busy: boolean; pendingUI: Map<string, unknown>;
			}>;
			onEvent(runtime: unknown, event: unknown): void;
		};
		service.subscribe(({ conversationId, event }) => {
			if (conversationId !== task.conversationId) return;
			if (event.type === "agent_settled") settled.resolve();
			const approval = event.type === "extension_ui_request" && event.method === "confirm";
			if (approval) approvals.push(event.id);
			const write = event.type === "tool_execution_start" && event.toolName === "write";
			if (stopped || !(stage === "write started" ? write : approval)) return;
			const agent = internals.runtimes.get(task.conversationId)!.agent;
			const request = agent.request.bind(agent);
			agent.request = async command => {
				if (command.type !== "abort") return request(command);
				aborts++;
				const result = await request(command);
				acknowledged.resolve();
				await release.promise;
				return result;
			};
			stopped = stage === "write started" ? service.stopAllTasks(parent)
				: Promise.all([service.cancelTask(task.id), service.cancelTask(task.id)]);
			void stopped.catch(acknowledged.reject);
		});
		try {
			await Promise.race([Promise.all([acknowledged.promise, settled.promise]), delay(10000, undefined, { ref: false }).then(() => {
				throw new Error("abort blocked by a late approval");
			})]);
			// A stale request already queued in the RPC stream must not revive the dialog,
			// even when the extension normally suppresses it via its own abort signal.
			internals.onEvent(internals.runtimes.get(task.conversationId), {
				type: "extension_ui_request", method: "confirm", id: "late", title: "late", message: "late",
			});
			assert.ok(!approvals.includes("late"));
			assert.equal(statuses.includes("cancelled"), false, "a stop request is not a terminal acknowledgement");
			const pending = (await service.listTasks()).find(item => item.id === task.id)!;
			assert.equal(pending.cancelState, "stopping");
			assert.equal(pending.pendingApprovals, undefined);
			const [row] = buildSubagentPanelState([pending], [], {}, parent, Date.now()).rows;
			assert.equal(row.cancelState, "stopping");
			assert.equal(row.waitingForApproval, false);
			await assert.rejects(service.sendToTask({ taskId: task.id, message: "too early" }), /正在停止/);
			assert.equal(calls(), 2, "rejecting a dialog must not start another provider request");
		} finally {
			release.resolve();
		}
		await stopped;
		assert.equal(aborts, 1);
		assert.equal(approvals.length, stage === "write started" ? 0 : 1);
		assert.deepEqual(statuses.filter(s => ["completed", "cancelled", "failed"].includes(s)), ["cancelled"]);
		const final = (await service.listTasks()).find(item => item.id === task.id)!;
		assert.equal(final.stopReason, "user_stop");
		assert.equal(final.cancelState, undefined);
		assert.equal(final.pendingApprovals, undefined);
		assert.equal(final.stats?.tokens.total, 36);
		assert.equal(internals.runtimes.get(task.conversationId)?.busy, false);
		assert.equal(internals.runtimes.get(task.conversationId)?.pendingUI.size, 0);
		assert.equal(calls(), 2);
		await assert.rejects(access(join(task.workingDirectory, "unexpected.txt")), { code: "ENOENT" });
		if (stage === "approval visible") {
			const resumed = Promise.withResolvers<void>();
			const unsubscribe = service.subscribeTasks(packet => {
				if (packet.type !== "task_updated" || packet.task.id !== task.id || packet.task.turn !== 2) return;
				if (packet.task.status === "completed") resumed.resolve();
				if (["failed", "cancelled"].includes(packet.task.status)) resumed.reject(new Error(packet.task.error || packet.task.status));
			});
			try {
				await service.sendToTask({ taskId: task.id, message: "local-cancel-probe resume" });
				await resumed.promise;
				assert.equal(calls(), 3, "one new request is allowed after an explicit resume");
			} finally {
				unsubscribe();
			}
		}
	});
}

test("failed stop writes cannot announce cancellation, accept the old approval or steer the child", { timeout: 25000 }, async t => {
	const { service, task, calls } = await setup(t);
	const approval = Promise.withResolvers<string>();
	service.subscribe(({ conversationId, event }) => {
		if (conversationId === task.conversationId && event.type === "extension_ui_request" && event.method === "confirm")
			approval.resolve(event.id);
	});
	const id = await approval.promise;
	const { agent } = (service as unknown as { runtimes: Map<string, {
		agent: { request(command: { type: string }): Promise<unknown>; respond(response: unknown): Promise<void> };
	}> }).runtimes.get(task.conversationId)!;
	const writeFailed = async (): Promise<never> => { throw new Error("fixture RPC write failed"); };
	// Keep the real native write tool parked at its prompt until the retry.
	const abort = t.mock.method(agent, "request", writeFailed);
	const reply = t.mock.method(agent, "respond", writeFailed);
	try {
		await assert.rejects(service.cancelTask(task.id), /fixture RPC write failed/);
	} finally {
		abort.mock.restore();
		reply.mock.restore();
	}
	const live = (await service.listTasks()).find(item => item.id === task.id)!;
	assert.equal(live.cancelState, "retry", "the user must be able to retry");
	assert.equal(live.status, "waiting_for_input");
	assert.equal(live.pendingApprovals, undefined);
	await assert.rejects(service.respond({ type: "extension_ui_response", id, confirmed: true }, task.conversationId), /已失效/);
	await assert.rejects(service.sendToTask({ taskId: task.id, message: "too early" }), /正在停止/);
	assert.equal((await service.cancelTask(task.id)).status, "cancelled");
	assert.equal(calls(), 2);
	await assert.rejects(access(join(task.workingDirectory, "unexpected.txt")), { code: "ENOENT" });
});
