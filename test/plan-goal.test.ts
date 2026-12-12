import assert from "node:assert/strict";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { GoalChildren } from "../src/goal-mode.ts";
import type { DesktopEvent } from "../src/shared.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

async function setup() {
	const fixture = await createCoreFixture();
	await cp(
		fileURLToPath(new URL("./fixtures/plan-goal-provider.js", import.meta.url)),
		join(fixture.agentDir, "extensions", "faux-provider.js"),
	);
	const gate = join(fixture.root, "continue-child");
	const options = {
		dataDir: fixture.dataDir,
		executable: process.execPath,
		entry: fixture.entry,
		permissionExtension: fileURLToPath(new URL("../src/permission-extension.ts", import.meta.url)),
		toolControlExtension: fileURLToPath(new URL("../src/tool-control-extension.ts", import.meta.url)),
		initialProject: fixture.project,
		env: { ...fixture.env, HOME: fixture.root, PI_TEST_GOAL_CHILD_GATE: gate },
	};
	const service = new DesktopService(options);
	return { fixture, service, options, gate, close: async () => { await service.close(); await fixture.cleanup(); } };
}

function settled(service: DesktopService, conversationId: string, remaining = 1, expected: "agent_settled" | "goal_stopped" = "agent_settled"): Promise<DesktopEvent> {
	return new Promise((resolve, reject) => {
		const unsubscribe = service.subscribe((event) => {
			if (event.conversationId === conversationId && event.event.type === expected && --remaining === 0) {
				clearTimeout(timer);
				unsubscribe();
				resolve(event);
			}
		});
		const timer = setTimeout(() => { unsubscribe(); reject(new Error(`Expected ${expected}`)); }, 12000);
	});
}

test("Plan tool reports a missing body and can submit the actual per-conversation plan file", { timeout: 20000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const initial = await service.initialize();
		assert.equal(initial.engineStatus, "ready", initial.engineError);
		const id = initial.active!.id;
		const planTool = async () => (await service.listTools(id)).find((tool) => tool.name === "ExitPlanMode");
		assert.equal((await planTool())?.modelVisible, false);
		await service.setConversationPermission(id, "plan");
		const plan = await service.readPlan(id);
		assert.equal(plan.exists, false);
		assert.equal((await planTool())?.modelVisible, true);
		const completed = settled(service, id);
		await service.command({ type: "prompt", message: "PLAN_FILE_FIXTURE" }, id);
		await completed;
		const snapshot = await service.snapshot();
		const outcomes = snapshot.messages.filter((message) => message.role === "toolResult" && message.toolName === "ExitPlanMode");
		assert.equal(outcomes.length, 2);
		assert.equal(outcomes[0].isError, true);
		assert.ok(JSON.stringify(outcomes[0].content).includes(plan.relativePath));
		assert.equal(outcomes[1].isError, false, JSON.stringify(snapshot.messages.filter((message) => message.role === "toolResult")));
		assert.deepEqual(outcomes[1].details, { saved: true, planFile: plan.relativePath, content: "# Checked plan\n\n1. Verify the file." });
		assert.equal((await service.readPlan(id)).content, "# Checked plan\n\n1. Verify the file.");
		await service.writePlan("# Keep the parent plan", id);
		const clone = await service.cloneSession({ conversationId: id });
		assert.equal(clone.cancelled, false);
		assert.ok(clone.conversation);
		const cloneId = clone.conversation.id;
		const cloneTool = async () => (await service.listTools(cloneId)).find((tool) => tool.name === "ExitPlanMode");
		assert.equal((await cloneTool())?.modelVisible, false);
		await service.setConversationPermission(cloneId, "plan");
		assert.equal((await cloneTool())?.modelVisible, true);
		const cloneCompleted = settled(service, cloneId);
		await service.command({ type: "prompt", message: "PLAN_FILE_FIXTURE" }, cloneId);
		await cloneCompleted;
		assert.equal((await service.readPlan(cloneId)).content, "# Checked plan\n\n1. Verify the file.");
		assert.equal((await service.readPlan(id)).content, "# Keep the parent plan");
	} finally {
		await data.close();
	}
});

test("Goal uses its own budget and waits for a background child before continuing", { timeout: 30000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const initial = await service.initialize();
		assert.equal(initial.engineStatus, "ready", initial.engineError);
		const id = initial.active!.id;
		await service.saveSettings({ permission: "auto", theme: "light" });
		const historical = settled(service, id);
		await service.command({ type: "prompt", message: "GOAL_HISTORY_FIXTURE" }, id);
		await historical;
		const past = (await service.snapshot()).stats?.cost ?? 0;
		assert.ok(past > 0.01, `The historical cost must exceed the new goal cap, actual ${past}`);
		const firstTurn = settled(service, id);
		await service.startGoal(id, { objective: "GOAL_WITH_CHILD", maxCostUsd: 0.01, maxTurns: 3 });
		await firstTurn;
		// The old eager follow-up would finish immediately and consume the remaining turns.
		await wait(350);
		const awaiting = await service.snapshot();
		assert.equal(awaiting.active?.goal?.baselineCostUsd, past);
		assert.ok(awaiting.active?.goal?.goalId);
		assert.equal(awaiting.active.goal.spentUsd, 0.002);
		assert.equal(awaiting.active?.goal?.turnsUsed, 1);
		assert.equal(awaiting.active?.goal?.active, true);
		assert.equal((await service.listTasks())[0].status, "running");
		// A separate user prompt may produce a marker while the goal waits. It has no claim to this iteration.
		const unrelated = settled(service, id);
		await service.command({ type: "prompt", message: "GOAL_STANDALONE" }, id);
		await unrelated;
		const stillWaiting = await service.snapshot();
		assert.match(JSON.stringify(stillWaiting.messages.at(-1)), /<goal-achieved\/>/);
		assert.equal(stillWaiting.active?.goal?.active, true);
		assert.equal(stillWaiting.active?.goal?.turnsUsed, 1);
		assert.ok((stillWaiting.stats?.cost ?? 0) - past > 0.01);
		assert.equal(stillWaiting.active?.goal?.spentUsd, 0.002);
		// An independent request may also delegate after the goal has started. Its notification
		// must not advance the goal even if the parent responds with a completion marker.
		const independent = settled(service, id, 2);
		await service.command({ type: "prompt", message: "SEPARATE_REQUEST" }, id);
		await independent;
		const afterOther = await service.snapshot();
		assert.match(JSON.stringify(afterOther.messages.at(-1)), /The separate task finished/);
		assert.equal(afterOther.active?.goal?.status, "running");
		assert.equal(afterOther.active?.goal?.turnsUsed, 1);
		assert.equal(afterOther.active?.goal?.spentUsd, 0.002);
		const finalTurn = settled(service, id);
		await writeFile(data.gate, "");
		await finalTurn;
		const done = await service.snapshot();
		assert.equal(done.active?.goal?.turnsUsed, 2);
		assert.equal(done.active?.goal?.status, "achieved");
		assert.equal(done.active?.goal?.goalId, awaiting.active.goal.goalId);
		// Three parent requests at $0.001 each plus exactly one child receipt at $0.003.
		assert.equal(done.active?.goal?.spentUsd, 0.006);
	} finally {
		await data.close();
	}
});

test("An overspending goal child stops the parent before its next model request", { timeout: 25000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		await service.saveSettings({ permission: "auto", theme: "light" });
		const initial = settled(service, id);
		await service.startGoal(id, { objective: "GOAL_WITH_CHILD_EXPENSIVE", maxTurns: 3, maxCostUsd: 0.01 });
		await initial;
		const stopped = settled(service, id, 1, "goal_stopped");
		await writeFile(data.gate, "");
		await stopped;
		const after = await service.snapshot();
		assert.equal(after.active?.goal?.status, "max_cost");
		assert.equal(after.active?.goal?.spentUsd, 0.015);
		assert.equal(after.active?.goal?.turnsUsed, 1);
		assert.doesNotMatch(JSON.stringify(after.messages), /GOAL_READY/);
	} finally { await data.close(); }
});

test("a late goal receipt is charged once even before cancellation reaches the child", async () => {
	const root = { id: "root", goal: { goalId: "old", active: false, spentUsd: 0.011 } };
	const runtime = { conversationId: "child" };
	const task = { id: "task", conversationId: "child", parentConversationId: root.id, turn: 1, status: "running" };
	const old = new GoalChildren("old");
	old.bind(task.id, 1);
	const goalBindings = new WeakMap([[root, old]]);
	const service = Object.assign(Object.create(DesktopService.prototype), {
		store: { tasks: [task], conversations: [root], settings: {} },
		runtimes: new Map([["child", runtime]]), goalBindings,
	});
	const permit = (at: string) => service.sessionPermit(runtime, { at, spent: 0, anticipated: 0 });
	const receipt = (entryId: string) => service.sessionPermit(runtime, { at: "summary_receipt", spent: 0.003, anticipated: 0, entryId });
	for (const at of ["input", "request", "cache", "summary"]) assert.equal((await permit(at)).customType, "desktop_cancelled");
	await receipt("late");
	await receipt("late");
	assert.ok(Math.abs(root.goal.spentUsd - 0.014) < 1e-12);
	root.goal = { goalId: "new", active: true, spentUsd: 0 };
	goalBindings.set(root, new GoalChildren("new", old));
	await receipt("another");
	assert.equal(root.goal.spentUsd, 0);
	assert.equal((await permit("request")).customType, "desktop_cancelled");
	task.turn++;
	assert.equal(await permit("request"), undefined, "a user resume is an independent turn");
});

for (const mode of ["max_cost", "max_turns", "achieved", "replace"] as const) {
	test(`A parent goal ending by ${mode} revokes child requests before provider dispatch`, { timeout: 25000 }, async () => {
		const data = await setup();
		const { service, gate } = data;
		try {
			const id = (await service.initialize()).active!.id;
			await service.saveSettings({ permission: "auto", theme: "light" });
			const initial = settled(service, id);
			const suffix = mode === "max_cost" ? "_CAP" : mode === "achieved" ? "_FINISH" : "";
			await service.startGoal(id, { objective: "GOAL_WITH_CHILD_HELD" + suffix, maxTurns: mode === "max_turns" ? 1 : 3, maxCostUsd: 0.01 });
			await initial;
			const [child] = await service.listTasks();
			assert.equal(child.prompt, "GOAL_CHILD_HELD");
			if (mode === "replace") {
				assert.equal((await service.snapshot()).active?.goal?.active, true);
				const next = settled(service, id);
				await service.startGoal(id, { objective: "GOAL_PRIOR_COMPLETE", maxTurns: 2 });
				await next;
			}
			const before = (await service.snapshot()).active!.goal!;
			assert.equal(before.status, mode === "replace" ? "achieved" : mode);
			await writeFile(gate, "");
			const end = Date.now() + 9000;
			let task = child;
			while (Date.now() < end && ["queued", "running", "waiting_for_input"].includes(task.status)) {
				await wait(30);
				task = (await service.listTasks()).find(item => item.id === child.id)!;
			}
			assert.equal(await readFile(gate + ".sent", "utf8").catch(error => {
				if (error.code === "ENOENT") return "";
				throw error;
			}), "", "a stopped owner must never be interpreted as an unbounded request");
			assert.equal(task.status, "cancelled");
			assert.equal(task.stopReason, "parent_abort");
			assert.equal((await service.snapshot()).active?.goal?.spentUsd, before.spentUsd);
		} finally {
			await writeFile(gate, "");
			await data.close();
		}
	});
}

test("Truncated and intercepted child turns cannot claim a previous result", { timeout: 30000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const parentConversationId = (await service.initialize()).active!.id;
		const child = await service.startTask({ message: "GOAL_STANDALONE", isolation: "shared" }, {
			parentConversationId, parentToolCallId: "child-check", subagentType: "Explore",
			delegationDepth: 1, readOnly: true, runInBackground: false,
		});
		const afterTurn = async (turn: number) => {
			for (let i = 0; i < 300; i++) {
				const task = (await service.listTasks()).find(item => item.id === child.id)!;
				if ((task.turn ?? 1) === turn && !["queued", "running", "waiting_for_input"].includes(task.status)) return task;
				await wait(30);
			}
			throw new Error(`Timed out waiting for child turn ${turn}`);
		};
		const first = await afterTurn(1);
		assert.equal(first.status, "completed");
		assert.match(first.result?.text ?? "", /<goal-achieved\/>/);
		await service.sendToTask({ taskId: child.id, message: "GOAL_EMPTY_REPLY", notifyParent: false });
		const empty = await afterTurn(2);
		assert.equal(empty.status, "failed");
		assert.equal(empty.result?.text, "");
		await service.sendToTask({ taskId: child.id, message: "GOAL_TRUNCATED", notifyParent: false });
		const truncated = await afterTurn(3);
		assert.equal(truncated.status, "failed");
		assert.match(truncated.error ?? "", /输出上限/);
		assert.match(truncated.result?.text ?? "", /Truncated/);
		await service.sendToTask({ taskId: child.id, message: "TASK_INTERCEPT", notifyParent: false });
		const blocked = await afterTurn(4);
		assert.equal(blocked.status, "failed");
		assert.match(blocked.error ?? "", /未发送/);
		assert.equal(blocked.result, undefined);
	} finally {
		await data.close();
	}
});

test("An exhausted session cannot reuse a previous goal's marker or consume turns without a request", { timeout: 30000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		const completed = settled(service, id);
		await service.startGoal(id, { objective: "GOAL_PRIOR_COMPLETE", maxTurns: 2 });
		await completed;
		const before = await service.snapshot();
		assert.equal(before.active?.goal?.status, "achieved");
		assert.ok((before.stats?.cost ?? 0) > 0.01);
		await service.saveSettings({ permission: "ask", theme: "light", maxCostUsd: 0.01 });
		const events: DesktopEvent["event"][] = [];
		const off = service.subscribe(packet => { if (packet.conversationId === id) events.push(packet.event); });
		const launch = await service.startGoal(id, { objective: "This new goal cannot run", maxTurns: 2 });
		const after = await service.snapshot();
		off();
		assert.equal(events.some(e => e.type === "agent_start"), false);
		assert.deepEqual(after.messages, before.messages);
		assert.deepEqual(launch.active?.goal, after.active?.goal);
		assert.equal(after.active?.goal?.status, "stopped");
		assert.equal(after.active?.goal?.active, false);
		assert.equal(after.active?.goal?.turnsUsed, 0);
		assert.match(after.active?.goal?.stopReason ?? "", /未发送/);
		assert.equal(events.filter(e => e.type === "goal_stopped").length, 1);
		const persisted = JSON.parse(await readFile(join(data.options.dataDir, "desktop.json"), "utf8"));
		assert.equal(persisted.conversations[0].goal.status, "stopped");
		assert.equal(persisted.conversations[0].goal.turnsUsed, 0);
	} finally { await data.close(); }
});

test("A handled continuation stops after one actual goal turn, even without a native settlement", { timeout: 25000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		const events: DesktopEvent["event"][] = [];
		const off = service.subscribe(packet => { if (packet.conversationId === id) events.push(packet.event); });
		const stopped = settled(service, id, 1, "goal_stopped");
		await service.startGoal(id, { objective: "GOAL_INTERCEPT", maxTurns: 4 });
		await stopped;
		const after = await service.snapshot();
		off();
		assert.equal(after.active?.goal?.status, "stopped");
		assert.equal(after.active?.goal?.turnsUsed, 1);
		assert.equal(events.filter(e => e.type === "agent_start").length, 1);
		assert.equal(events.filter(e => e.type === "agent_settled").length, 1);
		assert.equal(events.filter(e => e.type === "goal_stopped").length, 1);
		assert.equal(after.state?.isStreaming, false);
	} finally { await data.close(); }
});

test("A fresh, complete reply is required for goal completion, including after a successful multi-turn run", { timeout: 30000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		const run = async (objective: string, turns = 1) => {
			const complete = settled(service, id, turns);
			await service.startGoal(id, { objective, maxTurns: 2 });
			await complete;
			const state = (await service.snapshot()).active!.goal!;
			assert.equal(state.active, false);
			return state;
		};
		const normal = await run("GOAL_TWO_ROUNDS", 2);
		assert.equal(normal.status, "achieved");
		assert.equal(normal.turnsUsed, 2);
		const empty = await run("GOAL_EMPTY_REPLY");
		assert.equal(empty.status, "stopped");
		assert.equal(empty.turnsUsed, 0);
		const truncated = await run("GOAL_TRUNCATED");
		assert.equal(truncated.status, "stopped");
		assert.match(truncated.stopReason ?? "", /输出上限/);
	} finally { await data.close(); }
});

test("Stopping a waiting goal cancels its child and leaves a concurrent independent prompt running", { timeout: 25000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		await service.saveSettings({ permission: "auto", theme: "light" });
		const initial = settled(service, id);
		await service.startGoal(id, { objective: "GOAL_WITH_CHILD", maxTurns: 3 });
		await initial;
		const child = (await service.listTasks())[0];
		assert.equal(child.status, "running");
		const independent = settled(service, id);
		await service.command({ type: "prompt", message: "GOAL_WAIT_FOR_STOP" }, id);
		const stopped = await service.stopGoal(id);
		assert.equal(stopped.active?.goal?.status, "stopped");
		assert.equal(stopped.turn?.active, true);
		const cancelled = (await service.listTasks()).find(task => task.id === child.id);
		assert.equal(cancelled?.status, "cancelled");
		assert.equal(cancelled?.stopReason, "parent_abort");
		await writeFile(data.gate, "");
		await independent;
		const after = await service.snapshot();
		assert.match(JSON.stringify(after.messages.at(-1)), /GOAL_CHILD_RESULT/);
		assert.equal(after.active?.goal?.status, "stopped");
		assert.equal(after.active?.goal?.turnsUsed, 1);
	} finally { await data.close(); }
});

test("Stopping a live goal prevents its eventual settlement from overwriting the user's stop", { timeout: 25000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const id = (await service.initialize()).active!.id;
		const prior = await service.startTask({ message: "GOAL_CHILD_GATED", isolation: "shared" }, {
			parentConversationId: id, parentToolCallId: "outside-goal", subagentType: "Explore",
			delegationDepth: 1, readOnly: true, runInBackground: false,
		});
		const completion = settled(service, id);
		await service.startGoal(id, { objective: "GOAL_WAIT_FOR_STOP", maxTurns: 3 });
		await service.stopGoal(id);
		await completion;
		const goal = (await service.snapshot()).active!.goal!;
		assert.equal(goal.status, "stopped");
		assert.equal(goal.turnsUsed, 0);
		assert.match(goal.stopReason ?? "", /手动停止/);
		const sameParent = (await service.listTasks()).find(task => task.id === prior.id);
		assert.ok(sameParent && ["queued", "running"].includes(sameParent.status), sameParent?.status);
		await writeFile(data.gate, "");
	} finally { await data.close(); }
});

test("Restart persists the stopped state of an interrupted goal", { timeout: 18000 }, async () => {
	const data = await setup();
	try {
		const { service } = data;
		const initial = await service.initialize();
		await service.close();
		const file = join(data.options.dataDir, "desktop.json");
		const stored = JSON.parse(await readFile(file, "utf8"));
		stored.conversations[0].goal = {
			objective: "Do not auto-resume this objective",
			maxTurns: 4,
			turnsUsed: 1,
			status: "running",
			startedAt: Date.now(),
			active: true,
		};
		await writeFile(file, JSON.stringify(stored));
		const restarted = new DesktopService({ ...data.options, initialProject: undefined });
		try {
			const next = await restarted.initialize();
			assert.equal(next.active?.id, initial.active?.id);
			assert.equal(next.active?.goal?.status, "stopped");
			assert.equal(next.active?.goal?.active, false);
			const persisted = JSON.parse(await readFile(file, "utf8"));
			assert.equal(persisted.conversations[0].goal.status, "stopped");
		} finally { await restarted.close(); }
	} finally { await data.fixture.cleanup(); }
});

test("file references persist across prompts and restart, and sensitive files stay outside the saved message", { timeout: 20000 }, async () => {
	const data = await setup();
	let service = data.service;
	try {
		const { project } = data.fixture;
		await mkdir(join(project, "src"));
		await mkdir(join(project, ".claude", "rules"), { recursive: true });
		await writeFile(join(project, "AGENTS.md"), "NATIVE_INSTRUCTIONS");
		await writeFile(join(project, "CLAUDE.md"), "LARGE_DESKTOP_INSTRUCTION_START\n" + "x".repeat(32 * 1024) + "\nLARGE_DESKTOP_INSTRUCTION_END");
		await writeFile(join(project, ".claude", "rules", "paths.md"), "---\npaths: src/**\n---\nPATH_SCOPED_CONTEXT");
		await writeFile(join(project, "src", "keep.txt"), "FROZEN_FILE_CONTENT");
		await writeFile(join(project, "src", "skip.txt"), "DENIED_FILE_CONTENT");
		const initial = await service.initialize();
		const id = initial.active!.id;
		await service.setProjectTrust({ project: initial.active!.project, decision: "trusted" });
		await service.upsertPermission({ id: "file-reference-deny", scope: "conversation", conversationId: id, action: "deny", tool: "read", path: "src/skip.txt" });
		assert.deepEqual(await service.checkFileReferences(id, ["src/keep.txt", "src/skip.txt"]), ["ready", "unavailable"]);
		const first = settled(service, id);
		await service.command({ type: "prompt", message: "WORKSPACE_CONTEXT_FIRST @src/keep.txt @src/skip.txt" }, id);
		await first;
		const snapshot = await service.snapshot();
		const rawUser = snapshot.messages.findLast((message) => message.role === "user");
		assert.match(JSON.stringify(rawUser), /FROZEN_FILE_CONTENT/);
		assert.doesNotMatch(JSON.stringify(rawUser), /DENIED_FILE_CONTENT/);
		assert.match(JSON.stringify(snapshot.messages.at(-1)), /WORKSPACE_CONTEXT_READY/);
		assert.equal((await service.sessionForkMessages(id)).messages.at(-1)?.text, "WORKSPACE_CONTEXT_FIRST @src/keep.txt @src/skip.txt");
		const report = await service.contextReport(id);
		assert.equal(report.sources.find(({ id }) => id === "AGENTS.md")?.promptState, "native");
		assert.equal(report.sources.find(({ id }) => id === "CLAUDE.md")?.promptState, "truncated");
		assert.equal(report.sources.find(({ id }) => id === ".claude/rules/paths.md")?.promptState, "conditional");
		await writeFile(join(project, "src", "keep.txt"), "FRESH_DISK_CONTENT");
		await service.close();
		service = new DesktopService({ ...data.options, initialProject: undefined });
		await service.initialize();
		const followup = settled(service, id);
		await service.command({ type: "prompt", message: "WORKSPACE_CONTEXT_NEXT" }, id);
		await followup;
		assert.match(JSON.stringify((await service.snapshot()).messages.at(-1)), /WORKSPACE_CONTEXT_PRESERVED/);
	} finally {
		await service.close();
		await data.fixture.cleanup();
	}
});
