import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BUNDLED_SKILLS, SkillRegistry } from "../src/skill-registry.ts";
import { validateJsonSchema } from "../src/workflow-schema.ts";
import { WorkflowService } from "../src/workflow-service.ts";

const here = dirname(fileURLToPath(import.meta.url));
const workerEntryTs = resolve(here, "../src/workflow-worker-entry.ts");

test("a model caller abort revokes the workflow directory hand-off during approval", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-caller-"));
	const caller = new AbortController();
	const cleanup = Promise.withResolvers<void>();
	const service = new WorkflowService({
		dataDir: () => dir,
		callbacks: {
			workerPath: () => workerEntryTs,
			permissionMode: () => "ask",
			cancelWorkflowTasks: () => cleanup.promise,
			runAgentStep: async () => { throw new Error("aborted workflow must not start an agent"); },
		},
	});
	try {
		const workflow = await service.start({
			conversationId: "parent",
			rootConversationId: "parent",
			project: dir,
			input: { script: 'return agent({ prompt: "test" });' },
			callerSignal: caller.signal,
		});
		assert.equal(service.hasWaitingCaller(workflow.id, "parent"), true);
		assert.equal(service.hasWaitingCaller(workflow.id, "another-parent"), false);
		const done = service.wait(workflow.id);
		caller.abort();
		assert.equal(service.hasWaitingCaller(workflow.id, "parent"), false);
		const finished: string[] = [];
		const lateWait = service.wait(workflow.id).then(() => { finished.push("late wait"); });
		const closing = service.close().then(() => { finished.push("close"); });
		void done.then(() => { finished.push("early wait"); });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual(finished, [], "cancellation must settle before wait and close finish");
		cleanup.resolve();
		await Promise.all([lateWait, closing]);
		assert.equal((await done).status, "cancelled");
		assert.equal(service.get(workflow.id)?.pendingApproval, undefined);
		const persisted = JSON.parse(await readFile(join(dir, "workflows", `${workflow.id}.json`), "utf8")).workflow;
		assert.equal(persisted.status, "cancelled");
		assert.equal(persisted.pendingApproval, undefined);
	} finally {
		cleanup.resolve();
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("close joins a workflow that is still saving its initial record", { timeout: 5000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-start-close-"));
	const cancelling = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const service = new WorkflowService({ dataDir: () => dir, callbacks: {
		workerPath: () => workerEntryTs, permissionMode: () => "auto",
		runAgentStep: async () => { throw new Error("no agent should start"); },
		cancelWorkflowTasks: async () => { cancelling.resolve(); await release.promise; },
	} });
	try {
		const started = service.start({ conversationId: "c", rootConversationId: "c", project: dir, input: { script: "return 1;" } });
		let closed = false;
		const closing = service.close().then(() => { closed = true; });
		const wf = await started;
		await cancelling.promise;
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(closed, false);
		release.resolve();
		await closing;
		const saved = JSON.parse(await readFile(join(dir, "workflows", wf.id + ".json"), "utf8")).workflow;
		assert.equal(saved.status, "cancelled");
	} finally {
		release.resolve();
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("Workflow isolated worker runs parallel/pipeline/phase/budget and blocks Date.now, Math.random, require, import, eval", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-sandbox-"));
	try {
		const calls: string[] = [];
		const service = new WorkflowService({
			dataDir: () => dir,
			callbacks: {
				workerPath: () => workerEntryTs,
				permissionMode: () => "auto",
				runAgentStep: async (req) => {
					calls.push(req.stepKey);
					return {
						taskId: `task_${calls.length}`,
						output: `done:${req.prompt}`,
						usage: { totalTokens: 100, cost: 0.01 },
					};
				},
			},
		});

		try {
			// Verify forbidden APIs fail cleanly inside the isolated VM
			for (const badScript of [
				"return Date.now();",
				"return Math.random();",
				"return require('node:fs');",
				"return eval('1+1');",
				"return new Function('return 1')();",
				"return await import('node:fs');",
				"return typeof process;",
			]) {
				const wf = await service.start({
					conversationId: "root-1",
					rootConversationId: "root-1",
					project: dir,
					input: { title: "forbidden-check", script: badScript },
				});
				const done = await service.wait(wf.id);
				if (badScript === "return typeof process;") {
					assert.equal(done.status, "completed");
					assert.equal(done.result, "undefined");
				} else {
					assert.equal(done.status, "failed", `expected failure for ${badScript}`);
				}
			}

			// Valid workflow exercising phase, parallel, pipeline, log, budget, and agent
			const wf = await service.start({
				conversationId: "root-1",
				rootConversationId: "root-1",
				project: dir,
				input: {
					title: "multi-phase",
					budget: { maxAgents: 5, maxTokens: 1000, maxCost: 1 },
					script: `
						const research = await phase("research", async () => {
							log("starting parallel research");
							return await parallel([
								() => agent({ prompt: "scan A" }),
								() => agent({ prompt: "scan B" }),
							]);
						});
						const finalOut = await phase("synth", async () => {
							const b = await budget();
							return await pipeline(
								research.map((r) => r.output).join("|"),
								async (combined) => (await agent({ prompt: "summarize: " + combined })).output,
								(text) => ({ summary: text, agentsUsed: b.spawnedAgents })
							);
						});
						return finalOut;
					`,
				},
			});
			const done = await service.wait(wf.id);
			assert.equal(done.status, "completed");
			assert.deepEqual(done.result, {
				summary: "done:summarize: done:scan A|done:scan B",
				agentsUsed: 2,
			});
			assert.equal(done.budget.spawnedAgents, 3);
			assert.equal(done.budget.spentTokens, 300);
			assert.deepEqual(
				done.phases.map((p) => [p.name, p.status]),
				[
					["research", "completed"],
					["synth", "completed"],
				],
			);
			assert.ok(done.logs.some((l) => l.message.includes("starting parallel research")));
		} finally {
			await service.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("WorkflowService enforces Once/Always/Deny approval, durable journal replay, and StructuredOutput 5-retry validation", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-journal-"));
	try {
		let failSecond = true;
		let structuredAttempt = 0;
		const seenSteps: string[] = [];

		const service = new WorkflowService({
			dataDir: () => dir,
			callbacks: {
				workerPath: () => workerEntryTs,
				permissionMode: () => "ask",
				runAgentStep: async (req) => {
					seenSteps.push(req.stepKey);
					if (req.prompt === "step-two" && failSecond) {
						throw new Error("transient step-two failure");
					}
					if (req.schema !== undefined) {
						return { taskId: "task-struct", output: "not json yet", usage: { totalTokens: 10, cost: 0.001 } };
					}
					return { taskId: `t_${seenSteps.length}`, output: `ok:${req.prompt}`, usage: { totalTokens: 50, cost: 0.005 } };
				},
				resumeStructuredStep: async (taskId) => {
					structuredAttempt += 1;
					if (structuredAttempt < 3) {
						return { taskId, output: JSON.stringify({ count: "wrong-type" }), usage: { totalTokens: 10, cost: 0.001 } };
					}
					return {
						taskId,
						structuredOutput: { status: "ok", count: 42 },
						output: JSON.stringify({ status: "ok", count: 42 }),
						usage: { totalTokens: 10, cost: 0.001 },
					};
				},
			},
		});

		try {
			// 1. Deny cancels cleanly
			const deniedWf = await service.start({
				conversationId: "root-a",
				rootConversationId: "root-a",
				project: dir,
				input: { title: "deny-test", script: `return (await agent({ prompt: "x" })).output;` },
			});
			await new Promise((r) => setTimeout(r, 20));
			const reqDeny = service.get(deniedWf.id)?.pendingApproval;
			assert.ok(reqDeny);
			await service.respondApproval(deniedWf.id, reqDeny.id, "deny");
			assert.equal((await service.wait(deniedWf.id)).status, "cancelled");

			// 2. Once approves single run, step 1 commits to journal, step 2 fails -> resume replays step 1!
			const wf = await service.start({
				conversationId: "root-a",
				rootConversationId: "root-a",
				project: dir,
				input: {
					title: "journal-test",
					script: `
						const a = await agent({ prompt: "step-one" });
						const b = await agent({ prompt: "step-two" });
						return [a.output, b.output];
					`,
				},
			});
			await new Promise((r) => setTimeout(r, 20));
			const reqOnce = service.get(wf.id)?.pendingApproval;
			assert.ok(reqOnce);
			await service.respondApproval(wf.id, reqOnce.id, "once");
			const failed = await service.wait(wf.id);
			assert.equal(failed.status, "failed");
			assert.equal(seenSteps.filter((s) => s.includes("#0")).length, 1);

			// Resume with "always" -> step-one must NOT re-execute!
			failSecond = false;
			await service.resume(wf.id);
			await new Promise((r) => setTimeout(r, 20));
			const reqAlways = service.get(wf.id)?.pendingApproval;
			assert.ok(reqAlways);
			await service.respondApproval(wf.id, reqAlways.id, "always");
			const resumed = await service.wait(wf.id);
			assert.equal(resumed.status, "completed");
			assert.deepEqual(resumed.result, ["ok:step-one", "ok:step-two"]);
			assert.equal(seenSteps.filter((s) => s.includes("#0")).length, 1, "journal replay skipped completed step #0");

			// 3. Subsequent workflow on root-a skips approval (due to "always") and exercises StructuredOutput retries!
			const structWf = await service.start({
				conversationId: "root-a",
				rootConversationId: "root-a",
				project: dir,
				input: {
					title: "structured-output",
					script: `
						const res = await agent({
							prompt: "produce stats",
							schema: {
								type: "object",
								properties: { status: { type: "string" }, count: { type: "integer", minimum: 1 } },
								required: ["status", "count"],
								additionalProperties: false
							}
						});
						return res.structuredOutput;
					`,
				},
			});
		const structDone = await service.wait(structWf.id);
			assert.equal(structDone.status, "completed");
			assert.deepEqual(structDone.result, { status: "ok", count: 42 });
			assert.equal(structuredAttempt, 3);
			assert.equal(structDone.budget.spentTokens, 40);

			// 4. StructuredOutput exceeding max 5 retries fails cleanly
			let alwaysBadCount = 0;
			const failingService = new WorkflowService({
				dataDir: () => dir,
				callbacks: {
					workerPath: () => workerEntryTs,
					permissionMode: () => "auto",
					runAgentStep: async () => ({ taskId: "task-bad", output: "bad", usage: { totalTokens: 5, cost: 0 } }),
					resumeStructuredStep: async (taskId) => {
						alwaysBadCount += 1;
						return { taskId, output: "still bad", usage: { totalTokens: 5, cost: 0 } };
					},
				},
			});
			try {
				const badWf = await failingService.start({
					conversationId: "root-b",
					rootConversationId: "root-b",
					project: dir,
					input: {
						title: "fail-after-5",
						script: `return await agent({ prompt: "x", schema: { type: "object", required: ["ok"] } });`,
					},
				});
				const badDone = await failingService.wait(badWf.id);
				assert.equal(badDone.status, "failed");
				assert.match(badDone.error ?? "", /after 5 retries/);
				assert.equal(alwaysBadCount, 5);
				assert.equal(badDone.budget.spentTokens, 30);
				assert.equal(Object.values(badDone.steps)[0].usage?.totalTokens, 30);
			} finally {
				await failingService.close();
			}
		} finally {
			await service.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("invalid structured results spend the workflow budget before another model call", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-budget-"));
	let calls = 0;
	const attempt = async () => {
		calls++;
		return { taskId: "worker", output: "invalid", usage: { totalTokens: 100, cost: 1 } };
	};
	const service = new WorkflowService({
		dataDir: () => dir,
		callbacks: { workerPath: () => workerEntryTs, permissionMode: () => "auto", runAgentStep: attempt, resumeStructuredStep: attempt },
	});
	try {
		for (const budget of [{ maxTokens: 100 }, { maxCost: 1 }]) {
			calls = 0;
			const wf = await service.start({ conversationId: "root", rootConversationId: "root", project: dir,
				input: { budget, script: 'return agent({ prompt: "status", schema: { type: "object" } });' } });
			const done = await service.wait(wf.id);
			assert.equal(done.status, "failed");
			assert.match(done.error ?? "", /budget exceeded/);
			assert.equal(calls, 1);
			assert.deepEqual([done.budget.spentTokens, done.budget.spentCost], [100, 1]);
			await service.resume(wf.id);
			await service.wait(wf.id);
			assert.equal(calls, 1);
		}
	} finally {
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a workflow with one-time approval can be restored and concurrent resumes launch one step", { timeout: 10000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-restore-"));
	let fail = true;
	let calls = 0;
	const callbacks = {
		workerPath: () => workerEntryTs, permissionMode: () => "ask",
		runAgentStep: async () => {
			calls++;
			if (fail) throw new Error("try again");
			return { taskId: "retry", output: "ok", usage: { totalTokens: 10, cost: 0 } };
		},
	};
	let service = new WorkflowService({ dataDir: () => dir, callbacks });
	function nextApproval() {
		const request = Promise.withResolvers<string>();
		const unsub = service.subscribe(({ workflow }) => {
			if (workflow.pendingApproval) {
				unsub();
				request.resolve(workflow.pendingApproval.id);
			}
		});
		return request.promise;
	}
	try {
		const firstApproval = nextApproval();
		const created = await service.start({ conversationId: "c", rootConversationId: "c", project: dir,
			input: { script: 'return agent({ prompt: "one step" });' } });
		await service.respondApproval(created.id, await firstApproval, "once");
		assert.equal((await service.wait(created.id)).status, "failed");
		await service.close();

		service = new WorkflowService({ dataDir: () => dir, callbacks });
		await service.initialize();
		assert.deepEqual(service.list().map(workflow => workflow.id), [created.id]);
		const approval = nextApproval();
		fail = false;
		const [first, second] = await Promise.all([service.resume(created.id), service.resume(created.id)]);
		assert.equal(first.id, second.id);
		await service.respondApproval(created.id, await approval, "once");
		const result = await service.wait(created.id);
		assert.equal(result.status, "completed");
		assert.equal(calls, 2, "one initial failure and one resumed call");
		assert.equal(result.budget.spentTokens, 10);
	} finally {
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a failing parallel workflow joins outstanding usage and blocks retries before it reports failure", { timeout: 10000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-drain-"));
	const siblingStarted = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const cancelled = Promise.withResolvers<void>();
	let siblingSignal: AbortSignal | undefined;
	let retries = 0;
	const service = new WorkflowService({ dataDir: () => dir, callbacks: {
		workerPath: () => workerEntryTs, permissionMode: () => "auto",
		runAgentStep: async (req, signal) => {
			if (req.prompt === "fail") {
				await siblingStarted.promise;
				throw new Error("first step failed");
			}
			siblingSignal = signal;
			siblingStarted.resolve();
			await release.promise;
			return { taskId: "sibling", output: "invalid", usage: { totalTokens: 10, cost: 0.25 } };
		},
		cancelWorkflowTasks: async () => { cancelled.resolve(); },
		resumeStructuredStep: async () => { retries++; throw new Error("unexpected retry"); },
	} });
	try {
		const wf = await service.start({ conversationId: "c", rootConversationId: "c", project: dir, input: {
			script: 'return parallel([() => agent({ prompt: "fail" }), () => agent({ prompt: "sibling", description: "sibling", schema: { type: "number" } })]);',
		} });
		const finished = service.wait(wf.id);
		assert.equal(await Promise.race([cancelled.promise.then(() => "cancel"), finished.then(() => "finish")]), "cancel");
		assert.ok(siblingSignal?.aborted);
		assert.equal(service.get(wf.id)?.status, "running");
		release.resolve();
		const result = await finished;
		assert.equal(result.status, "failed");
		assert.match(result.error ?? "", /first step failed/);
		assert.equal(retries, 0);
		assert.equal(result.budget.spentCost, 0.25);
		assert.equal(result.budget.spentTokens, 10);
		assert.equal(Object.values(result.steps).find(step => step.label === "sibling")?.usage?.totalTokens, 10);
		assert.ok(Object.values(result.steps).every(step => step.status === "failed"));
		assert.deepEqual(result.journal, {});
		const persisted = JSON.parse(await readFile(join(dir, "workflows", `${wf.id}.json`), "utf8")).workflow;
		assert.equal(persisted.budget.spentTokens, 10);
		assert.equal(persisted.status, "failed");
	} finally {
		release.resolve();
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("StructuredOutput schema validator enforces max 5 retries and /batch bundled skill shadows cleanly", async () => {
	assert.equal(
		validateJsonSchema({ type: "object", properties: { a: { type: "integer" } }, required: ["a"] }, { a: "nope" }).valid,
		false,
	);
	assert.equal(
		validateJsonSchema({ type: "object", properties: { a: { type: "integer" } }, required: ["a"] }, { a: 7 }).valid,
		true,
	);

	const root = await mkdtemp(join(tmpdir(), "pi-bundled-skill-"));
	try {
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		await mkdir(agentDir, { recursive: true });
		await mkdir(projectDir, { recursive: true });

		const registry = new SkillRegistry({ agentDir: () => agentDir });
		const withBundled = await registry.list(projectDir, true);
		const batch = withBundled.find((s) => s.name === "batch");
		assert.equal(batch?.scope, "bundled");
		assert.equal(batch?.editable, false);

		// User skill named batch shadows bundled
		await mkdir(join(agentDir, "skills", "batch"), { recursive: true });
		await writeFile(join(agentDir, "skills", "batch", "SKILL.md"), "---\nname: batch\ndescription: Custom batch\n---\ncustom body\n");
		const shadowed = await registry.list(projectDir, true);
		const matches = shadowed.filter((s) => s.name === "batch");
		assert.equal(matches.length, 1);
		assert.equal(matches[0]?.scope, "user");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("initialize persists the failed status of workflows interrupted by a restart", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-restart-"));
	try {
		const workflowsDir = join(dir, "workflows");
		await mkdir(workflowsDir, { recursive: true });
		await writeFile(join(workflowsDir, "wf_stale.json"), JSON.stringify({
			version: 1,
			workflow: {
				id: "wf_stale", conversationId: "c", rootConversationId: "c", project: dir,
				status: "running", steps: {}, createdAt: 1,
				input: { script: "return 1;" },
			},
		}));
		const service = new WorkflowService({
			dataDir: () => dir,
			callbacks: {
				workerPath: () => workerEntryTs,
				permissionMode: () => "ask",
				runAgentStep: async () => { throw new Error("unreachable"); },
			},
		});
		try {
			await service.initialize();
			assert.equal(service.get("wf_stale")?.status, "failed");
			const persisted = JSON.parse(await readFile(join(workflowsDir, "wf_stale.json"), "utf8")).workflow;
			assert.equal(persisted.status, "failed");
			assert.match(persisted.error, /重启/);
		} finally {
			await service.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the adversarial-review skill's area review rejects vague findings and keeps only unrefuted ones", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-adversarial-"));
	const body = BUNDLED_SKILLS.find((skill) => skill.name === "adversarial-review")!.body;
	const [schemas, , review] = [...body.matchAll(/```js\n([\s\S]*?)```/g)].map((match) => match[1]);
	const finding = (line: number, claim: string, failure: string) =>
		({ file: "/p/a.ts", line, severity: "high", claim, failure_scenario: failure, fix: "guard it" });
	const scenario = "Two callers resume the same session at once and both append the entry, so it is stored twice.";
	const verdicts: Record<string, string> = { race: "CONFIRMED", leak: "PLAUSIBLE", style: "REFUTED" };
	const types: string[] = [];
	let vagueRetried = false;
	const service = new WorkflowService({
		dataDir: () => dir,
		callbacks: {
			workerPath: () => workerEntryTs,
			permissionMode: () => "auto",
			runAgentStep: async (req) => {
				types.push(`${req.stepKey.split("/").at(-1)}:${String(req.subagentType)}`);
				const usage = { totalTokens: 1, cost: 0 };
				if (req.prompt.startsWith("Review only state")) // The first answer has no failure scenario.
					return { taskId: "vague", output: JSON.stringify({ findings: [{ file: "/p/a.ts", line: 1, severity: "high", claim: "race", failure_scenario: "maybe", fix: "x" }] }), usage };
				if (req.prompt.startsWith("Review only secrets"))
					return { taskId: "r2", structuredOutput: { findings: [finding(2, "leak", scenario), finding(3, "style", scenario)] }, output: "", usage };
				const claim = Object.keys(verdicts).find((name) => req.prompt.includes(`"claim":"${name}"`))!;
				return { taskId: `v-${claim}`, structuredOutput: { verdict: verdicts[claim], reason: claim, reproduced: claim === "race" }, output: "", usage };
			},
			resumeStructuredStep: async (taskId, feedback) => {
				assert.equal(taskId, "vague");
				assert.match(feedback, /minLength 40/);
				vagueRetried = true;
				return { taskId, structuredOutput: { findings: [finding(1, "race", scenario)] }, output: "", usage: { totalTokens: 1, cost: 0 } };
			},
		},
	});
	try {
		const prelude = `const RULES = "rules"; const CHANGE = "diff"; const AREAS = [
			{ name: "state", focus: "resume", files: ["/p/a.ts"] }, { name: "secrets", focus: "env", files: ["/p/a.ts"] }];`;
		const wf = await service.start({ conversationId: "root", rootConversationId: "root", project: dir,
			input: { script: schemas + prelude + review } });
		const done = await service.wait(wf.id);
		assert.equal(done.status, "completed", done.error);
		assert.ok(vagueRetried, "a finding without a concrete failure scenario is sent back");
		const result = done.result as { kept: Array<{ claim: string; verdict: string; area: string }>; refuted: Array<{ claim: string }> };
		assert.deepEqual(result.kept.map((item) => [item.claim, item.verdict, item.area]), [["race", "CONFIRMED", "state"], ["leak", "PLAUSIBLE", "secrets"]]);
		assert.deepEqual(result.refuted.map((item) => item.claim), ["style"]);
		// Reviewers are read-only; each finding gets its own refuter that can run a reproduction.
		assert.equal(types.filter((type) => type.endsWith(":Review")).length, 2);
		assert.equal(types.filter((type) => type.endsWith(":general-purpose")).length, 3);
	} finally {
		await service.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("stopping, failing or restarting a workflow settles the phases that were still running", { timeout: 10000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-wf-phase-"));
	const started = Promise.withResolvers<void>();
	const service = new WorkflowService({ dataDir: () => dir, callbacks: {
		workerPath: () => workerEntryTs, permissionMode: () => "auto",
		runAgentStep: async (req, signal) => {
			if (req.prompt === "boom") throw new Error("step failed");
			started.resolve();
			await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
			throw new Error("unreachable");
		},
		cancelWorkflowTasks: async () => {},
	} });
	try {
		const stopped = await service.start({ conversationId: "c", rootConversationId: "c", project: dir, input: {
			script: 'return phase("Read", () => phase("Inner", () => agent({ prompt: "wait", description: "wait" })));',
		} });
		await started.promise;
		assert.deepEqual(service.get(stopped.id)?.phases.map(p => p.status), ["running", "running"]);
		const cancelled = await service.stop(stopped.id);
		assert.equal(cancelled.status, "cancelled");
		assert.deepEqual(cancelled.phases.map(p => [p.name, p.status, p.error]), [["Read", "failed", "工作流已停止。"], ["Inner", "failed", "工作流已停止。"]]);
		assert.ok(cancelled.phases.every(p => typeof p.completedAt === "number"));
		const persisted = JSON.parse(await readFile(join(dir, "workflows", `${stopped.id}.json`), "utf8")).workflow;
		assert.ok(persisted.phases.every((p: { status: string }) => p.status === "failed"));

		// A body that swallows a failure still leaves no phase running once the run settles.
		const failed = await service.start({ conversationId: "c", rootConversationId: "c", project: dir, input: {
			script: 'await phase("Done", () => 1); return phase("Broken", () => agent({ prompt: "boom" }));',
		} });
		const failedResult = await service.wait(failed.id);
		assert.equal(failedResult.status, "failed");
		assert.deepEqual(failedResult.phases.map(p => [p.name, p.status]), [["Done", "completed"], ["Broken", "failed"]]);
	} finally {
		await service.close();
	}
	try {
		const workflowsDir = join(dir, "workflows");
		await writeFile(join(workflowsDir, "wf_phase_stale.json"), JSON.stringify({
			version: 1,
			workflow: {
				id: "wf_phase_stale", conversationId: "c", rootConversationId: "c", project: dir,
				status: "running", steps: {}, createdAt: 1, input: { script: "return 1;" },
				phases: [{ name: "Read", status: "running", startedAt: 1 }, { name: "Old", status: "completed", startedAt: 1, completedAt: 2 }],
			},
		}));
		const restarted = new WorkflowService({ dataDir: () => dir, callbacks: {
			workerPath: () => workerEntryTs, permissionMode: () => "auto",
			runAgentStep: async () => { throw new Error("unreachable"); },
		} });
		try {
			await restarted.initialize();
			assert.deepEqual(restarted.get("wf_phase_stale")?.phases.map(p => [p.name, p.status]), [["Read", "failed"], ["Old", "completed"]]);
		} finally {
			await restarted.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
