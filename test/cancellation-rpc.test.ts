import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { DesktopService, type ServiceOptions } from "../src/backend.ts";
import { sessionUsage } from "../src/session-usage.ts";
import { buildSubagentPanelState } from "../src/renderer/subagent-panel-state.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

/** Count requests at the HTTP boundary. A parent notification is a separate run. */
async function setup(t: TestContext, budget?: { maxCostUsd: number; writePromptTokens: number; foreground?: boolean }) {
	const fixture = await createCoreFixture();
	let calls = 0;
	let parentCalls = 0;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		const messages = JSON.parse(body).messages;
		const user = messages.findLast((entry: { role: string }) => entry.role === "user")?.content;
		const child = JSON.stringify(user ?? "").includes("local-cancel-probe") && !body.includes("<task-notification");
		if (child) calls++;
		else parentCalls++;
		const delegate = budget?.foreground && parentCalls === 1 ? ["Agent", {
			prompt: "local-cancel-probe", description: "Foreground probe", subagent_type: "general-purpose",
			isolation: "worktree", run_in_background: false,
		}] : undefined;
		const step = !child ? delegate : calls === 1 ? ["read", { path: "seed.txt" }]
			: calls === 2 ? ["write", { path: "unexpected.txt", content: "synthetic" }] : undefined;
		const delta = step ? { tool_calls: [{ index: 0, id: "local-" + calls, type: "function",
			function: { name: step[0], arguments: JSON.stringify(step[1]) } }] } : { content: "finished" };
		res.writeHead(200, { "content-type": "text/event-stream" });
		for (const chunk of [
			{ choices: [{ index: 0, delta }] },
			{ choices: [{ index: 0, delta: {}, finish_reason: step ? "tool_calls" : "stop" }],
				usage: { prompt_tokens: child && calls === 2 && budget ? budget.writePromptTokens : 11, completion_tokens: 7 } },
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
	const options: ServiceOptions = {
		dataDir: fixture.dataDir, initialProject: fixture.project, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		...(budget?.foreground ? { toolControlExtension: resolve(import.meta.dirname, "../src/tool-control-extension.ts") } : {}),
		env: { ...fixture.env, HOME: fixture.root },
		providerBaseUrls: { deepseek: origin }, balanceOrigin: origin,
		encrypt: value => Buffer.from(value).toString("base64"), decrypt: value => Buffer.from(value, "base64").toString(),
	};
	const service = host = new DesktopService(options);
	const restart = async () => {
		await host!.close();
		host = new DesktopService({ ...options, initialProject: undefined });
		await host.initialize();
		return host;
	};
	await service.initialize();
	const { active } = await service.saveSettings({
		permission: "ask", theme: "light", provider: "deepseek", apiKey: "fixture-only", maxCostUsd: budget?.maxCostUsd,
	});
	assert.ok(active);
	await service.setWerewolfEnabled(active.id, false);
	const approval = Promise.withResolvers<void>();
	const unsubscribe = service.subscribe(({ conversationId, event }) => {
		if (budget?.foreground && conversationId === active.id && event.type === "extension_ui_request" && event.method === "confirm")
			void service.respond({ type: "extension_ui_response", id: event.id, confirmed: true }, conversationId);
		if (conversationId !== active.id && event.type === "extension_ui_request" && event.method === "confirm") {
			unsubscribe();
			approval.resolve();
		}
	});
	if (budget?.foreground) {
		await service.command({ type: "prompt", message: "Start a foreground agent." }, active.id);
		await approval.promise;
		const [task] = await service.listTasks();
		return { service, task, parent: active.id, calls: () => calls, parentCalls: () => parentCalls, approval: approval.promise, restart };
	}
	const task = await service.startTask({ message: "local-cancel-probe", isolation: "worktree" }, {
		parentConversationId: active.id, parentToolCallId: "local-call", subagentType: "general-purpose",
		delegationDepth: 1, readOnly: false, runInBackground: true,
	});
	return { service, task, parent: active.id, calls: () => calls, parentCalls: () => parentCalls, approval: approval.promise, restart };
}

for (const stop of ["parent", "child"] as const) {
	test("foreground approval keeps a single charge through stop and restart: " + stop, { timeout: 30000 }, async t => {
		const { service, task, parent, calls, parentCalls, restart } = await setup(t, {
			maxCostUsd: 0.01, writePromptTokens: 40_000, foreground: true,
		});
		assert.equal(task.status, "waiting_for_input");
		assert.equal(task.runInBackground, false);
		const before = await service.snapshot();
		const spent = (await service.usageStats()).totals.cost;
		assert.ok(spent > 0.01);
		assert.equal(before.pendingTaskUsage?.cost, task.stats?.cost);
		assert.equal(before.pendingTaskUsage?.tokens.total, 40_025);
		assert.equal(sessionUsage(before).cost, spent);
		assert.equal(sessionUsage(before).tokens.total, 40_043);
		if (stop === "parent") await service.command({ type: "abort" }, parent);
		else await service.cancelTask(task.id);
		// Cancelling just the child leaves the parent waiting for its native tool result.
		for (let n = 0; n < 200; n++) {
			const [latest] = await service.listTasks();
			if (latest.status === "cancelled" && !(await service.snapshot()).state?.isStreaming) break;
			await delay(25);
		}
		const [cancelled] = await service.listTasks();
		assert.equal(cancelled.stopReason, stop === "parent" ? "parent_abort" : "user_stop");
		const check = async (current: DesktopService) => {
			const after = await current.snapshot();
			assert.equal(after.pendingTaskUsage?.cost, stop === "parent" ? task.stats?.cost : undefined);
			assert.equal(after.stats?.cost, stop === "parent" ? before.stats?.cost : spent);
			assert.equal(sessionUsage(after).cost, spent);
			assert.equal(sessionUsage(after).tokens.total, 40_043);
			await assert.rejects(current.askBtw("side after stop", parent), /费用额度/);
			assert.equal(calls(), 2);
			assert.equal(parentCalls(), 1, "the guard must prevent another HTTP call");
		};
		await check(service);
		const reopened = await restart();
		await check(reopened);
		const reply = await reopened.command({ type: "prompt", message: "main after restart" }, parent);
		assert.equal((reply as { disposition: string }).disposition, "handled");
		assert.equal(parentCalls(), 1);
	});
}

test("restarting during a foreground approval retains usage after a silent resume", { timeout: 30000 }, async t => {
	const { service, task, parent, parentCalls, restart } = await setup(t, {
		maxCostUsd: 0.01, writePromptTokens: 40_000, foreground: true,
	});
	const before = sessionUsage(await service.snapshot());
	const reopened = await restart();
	assert.equal(sessionUsage(await reopened.snapshot()).cost, before.cost);
	await assert.rejects(reopened.askBtw("side after interruption", parent), /费用额度/);
	assert.equal(parentCalls(), 1);
	await reopened.saveSettings({ permission: "ask", theme: "light", provider: "deepseek", maxCostUsd: 0.1 });
	await reopened.sendToTask({ taskId: task.id, message: "continue local-cancel-probe", notifyParent: false });
	for (let n = 0; n < 300; n++) {
		if ((await reopened.listTasks())[0].status === "completed") break;
		await delay(25);
	}
	const [resumed] = await reopened.listTasks();
	assert.equal(resumed.status, "completed");
	assert.equal(resumed.turn, 2);
	assert.equal(resumed.priorSilentCostUsd, task.stats?.cost);
	assert.deepEqual(resumed.priorSilentTokens, task.stats?.tokens);
	const again = await restart();
	const restored = sessionUsage(await again.snapshot());
	assert.ok(Math.abs(restored.cost - before.cost - resumed.stats!.cost) < 1e-12);
	assert.equal(restored.tokens.total, before.tokens.total + resumed.stats!.tokens.total);
	assert.equal(parentCalls(), 1, "a silent turn must not wake the stopped parent");
});

test("a foreground tool handoff just below the cap lets the parent finish without a double deduction", { timeout: 30000 }, async t => {
	const { service, task, parentCalls } = await setup(t, {
		maxCostUsd: 0.01, writePromptTokens: 30_000, foreground: true,
	});
	const before = await service.snapshot();
	assert.ok(before.pendingTaskUsage!.cost > 0.008 && sessionUsage(before).cost < 0.01);
	const settled = Promise.withResolvers<void>();
	service.subscribe(({ conversationId, event }) => {
		if (conversationId === before.active!.id && event.type === "agent_settled") settled.resolve();
	});
	await service.cancelTask(task.id);
	await settled.promise;
	const after = await service.snapshot();
	assert.equal(parentCalls(), 2, "the parent should receive the delivered result and complete its response");
	assert.equal(after.pendingTaskUsage, undefined);
	assert.ok(sessionUsage(after).cost > sessionUsage(before).cost && sessionUsage(after).cost < 0.01);
	assert.equal(sessionUsage(after).tokens.total, 30_061);
});

for (const path of ["side", "main", "below"] as const) {
	test("pending approval charges child receipts to the parent budget: " + path, { timeout: 30000 }, async t => {
		const maxCostUsd = 0.01;
		const { service, task, parent, calls, parentCalls, approval } = await setup(t, {
			maxCostUsd, writePromptTokens: path === "below" ? 30_000 : 40_000,
		});
		await approval;
		assert.equal(calls(), 2);
		const snapshot = await service.snapshot();
		assert.equal(snapshot.childApprovals?.length, 1);
		const spent = (await service.usageStats()).totals.cost;
		assert.equal(sessionUsage(snapshot).cost, spent);
		assert.ok(spent > 0.008, "the receipt exceeds the initial child reservation");
		assert.equal(spent > maxCostUsd, path !== "below");
		const pending = (await service.listTasks()).find(item => item.id === task.id);
		assert.equal(pending?.status, "waiting_for_input");
		assert.equal(pending.stats?.cost, spent, "the approval must show the same spend the guard checks");
		if (path === "below") {
			assert.equal((await service.askBtw("side before cancellation", parent)).answer, "finished");
			assert.equal(parentCalls(), 1, "do not subtract both the reservation and the receipt");
		} else if (path === "side") {
			await assert.rejects(service.askBtw("side before cancellation", parent), /费用额度/);
		} else {
			const reply = await service.command({ type: "prompt", message: "parent before cancellation" }, parent);
			assert.equal((reply as { disposition: string }).disposition, "handled");
		}
		if (path !== "below") assert.equal(parentCalls(), 0, "no request while the child waits for approval");
		const cancelled = await service.cancelTask(task.id);
		assert.equal(cancelled.status, "cancelled");
		assert.ok(Math.abs(cancelled.stats!.cost - spent) < 1e-12);
		assert.equal(calls(), 2);
		if (path === "below") {
			assert.equal((await service.askBtw("side after cancellation", parent)).answer, "finished");
		} else {
			await assert.rejects(service.askBtw("side after cancellation", parent), /费用额度/);
			assert.equal(parentCalls(), 0, "cancellation must not erase the charge");
		}
	});
}

test("pending approval accounts for summary and cache receipts once per native entry", { timeout: 30000 }, async t => {
	const { service, task, parent, parentCalls, approval } = await setup(t, { maxCostUsd: 0.01, writePromptTokens: 11 });
	await approval;
	const host = service as unknown as {
		runtimes: Map<string, { progress: { cost: number } }>;
		sessionPermit(runtime: unknown, check: unknown): Promise<{ customType: string } | undefined>;
		onEvent(runtime: unknown, event: unknown): void;
	};
	const runtime = host.runtimes.get(task.conversationId)!;
	const direct = runtime.progress.cost;
	const waiting = await service.snapshot();
	assert.ok(waiting.reservedCostUsd && waiting.reservedCostUsd > 0);
	assert.equal(sessionUsage(waiting).cost, direct, "an unused reservation is not a bill");
	const append = (id: string, total: number) => host.onEvent(runtime, {
		type: "entry_appended", entry: { id, type: "usage", usage: { cost: { total } } },
	});
	await host.sessionPermit(runtime, { at: "summary_receipt", entryId: "summary", spent: 0.006, anticipated: 0 });
	assert.ok(Math.abs(runtime.progress.cost - direct - 0.006) < 1e-12);
	append("summary", 0.006);
	assert.ok(Math.abs(runtime.progress.cost - direct - 0.006) < 1e-12);
	append("cache", 0.004);
	assert.equal((await service.snapshot()).reservedCostUsd, undefined, "measured receipts have replaced the hold");
	const stop = await host.sessionPermit(runtime, { at: "request", spent: direct, anticipated: 0 });
	assert.equal(stop?.customType, "desktop_max_cost", "a lagging caller snapshot cannot bypass its own receipt");
	await assert.rejects(service.askBtw("side after cache receipt", parent), /费用额度/);
	assert.equal(parentCalls(), 0);
	const cancelled = await service.cancelTask(task.id);
	assert.ok(Math.abs(cancelled.stats!.cost - direct - 0.01) < 1e-12);
});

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
