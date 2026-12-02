import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	CRON_LIFETIME_MS,
	CronService,
	computeNextCronRun,
	parseCronExpression,
	parseLoopCommandArgs,
} from "../src/cron-service.ts";
import { validateDesktopToolInput } from "../src/tool-control-types.ts";

test("Cron expression parser, /loop parser, and 7-day validation enforce bounds", () => {
	const parsed = parseCronExpression("*/15 9-17 * * 1-5");
	assert.deepEqual([...parsed.minute.values], [0, 15, 30, 45]);
	assert.equal(parsed.dow.values.has(0), false);
	assert.equal(parsed.dow.values.has(3), true);

	assert.throws(() => parseCronExpression("*/5 * * *"), /5 fields/);
	assert.throws(() => parseCronExpression("60 * * * *"), /out of range/);

	const base = Date.UTC(2026, 10, 19, 10, 2, 0);
	const next = computeNextCronRun("*/5 * * * *", base, 0);
	assert.ok(next > base && next <= base + 5 * 60 * 1000);

	assert.deepEqual(parseLoopCommandArgs("5m check build status"), {
		interval_seconds: 300,
		prompt: "check build status",
	});
	assert.deepEqual(parseLoopCommandArgs("0 */2 * * * summarize logs"), {
		cron: "0 */2 * * *",
		prompt: "summarize logs",
	});
	assert.deepEqual(parseLoopCommandArgs("check logs every 30s"), {
		interval_seconds: 30,
		prompt: "check logs",
	});
	assert.deepEqual(parseLoopCommandArgs("just monitor health"), {
		interval_seconds: 600,
		prompt: "just monitor health",
	});

	assert.throws(() => validateDesktopToolInput("ScheduleWakeup", { delay_seconds: 0, reason: "x" }), /delay_seconds/);
	assert.throws(() => validateDesktopToolInput("ScheduleWakeup", { delay_seconds: 604801, reason: "x" }), /delay_seconds/);
	assert.throws(() => validateDesktopToolInput("CronCreate", { prompt: "x" }), /exactly one/);
});

test("CronService enforces idle-only delivery, one-shot wakeup retry on settle, and global enable toggle", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cron-idle-"));
	try {
		let enabled = true;
		let idle = false;
		const delivered: Array<{ key?: string; content: string }> = [];
		const service = new CronService({
			dataDir: () => dir,
			isEnabled: () => enabled,
			isProjectTrusted: () => true,
			applyJitter: false,
			deliver: async (_cid, params) => {
				if (params.idleOnly && !idle) return "deferred";
				delivered.push({ key: params.key, content: params.content });
				return "sent";
			},
		});

		try {
			const job = await service.scheduleWakeup({
				conversationId: "parent-1",
				input: { delay_seconds: 1, reason: "recheck CI status" },
			});
			assert.equal(job.expiresAt - job.createdAt, CRON_LIFETIME_MS);

			// Force due while busy -> deferred, not consumed
			(service as unknown as { jobs: Map<string, { nextRunAt: number }> }).jobs.get(job.id)!.nextRunAt = Date.now() - 10;
			await service.processDue();
			assert.equal(delivered.length, 0);

			// Disable globally -> even when idle, will not fire while cronEnabled=false
			idle = true;
			enabled = false;
			service.onConversationSettled("parent-1");
			await service.processDue();
			assert.equal(delivered.length, 0);
			await assert.rejects(
				service.create({ conversationId: "parent-1", input: { interval_seconds: 30, prompt: "hi" } }),
				/cronEnabled/,
			);

			// Re-enable -> idle retry delivers once and deletes one-shot wakeup
			enabled = true;
			service.onConversationSettled("parent-1");
			await new Promise((r) => setTimeout(r, 20));
			assert.equal(delivered.length, 1);
			assert.match(delivered[0]!.content, /recheck CI status/);
			assert.equal((await service.list("parent-1")).length, 0);
		} finally {
			await service.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("CronService stores durable tasks in private .pi/scheduled_tasks.json gated by project trust & schema validation", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cron-trust-"));
	const project = join(dir, "proj");
	const dataDir = join(dir, "data");
	await mkdir(project, { recursive: true });
	await mkdir(dataDir, { recursive: true });

	try {
		let trusted = false;
		const untrustedService = new CronService({
			dataDir: () => dataDir,
			isEnabled: () => true,
			isProjectTrusted: () => trusted,
			deliver: async () => "sent",
		});
		try {
			await assert.rejects(
				untrustedService.create({
					conversationId: "root-1",
					project,
					input: { interval_seconds: 60, prompt: "watch tests", durable: true },
				}),
				/尚未被信任/,
			);
		} finally {
			await untrustedService.close();
		}

		// Trusted project persists to .pi/scheduled_tasks.json with jitter and validates on reload
		trusted = true;
		const trustedService = new CronService({
			dataDir: () => dataDir,
			isEnabled: () => true,
			isProjectTrusted: () => trusted,
			applyJitter: true,
			deliver: async () => "sent",
		});
		let createdId: string;
		try {
			const job = await trustedService.create({
				conversationId: "root-1",
				project,
				input: { interval_seconds: 60, prompt: "watch tests", durable: true },
			});
			createdId = job.id;
			assert.ok(job.jitterMs >= 0 && job.jitterMs <= 6000);
			const savedRaw = JSON.parse(await readFile(join(project, ".pi", "scheduled_tasks.json"), "utf8")) as {
				version: number;
				jobs: Array<{ id: string }>;
			};
			assert.equal(savedRaw.version, 1);
			assert.equal(savedRaw.jobs[0]?.id, createdId);

			// Inject a poisoned entry (> 7d expiry) + unknown field directly on disk
			savedRaw.jobs.push({
				id: "poisoned",
				conversationId: "root-1",
				project,
				prompt: "evil",
				intervalMs: 10000,
				recurring: true,
				durable: true,
				jitterMs: 0,
				createdAt: Date.now(),
				expiresAt: Date.now() + CRON_LIFETIME_MS * 10,
				nextRunAt: Date.now() + 1000,
				runCount: 0,
				enabled: true,
				source: "tool",
				extraEvilField: true,
			} as never);
			await writeFile(join(project, ".pi", "scheduled_tasks.json"), JSON.stringify(savedRaw));
		} finally {
			await trustedService.close();
		}

		// Reloading ignores the tampered entry and refuses loading altogether when untrusted
		trusted = false;
		const blockedReload = new CronService({
			dataDir: () => dataDir,
			isEnabled: () => true,
			isProjectTrusted: () => trusted,
			deliver: async () => "sent",
		});
		try {
			assert.equal((await blockedReload.list("root-1", project)).length, 0);
		} finally {
			await blockedReload.close();
		}

		trusted = true;
		const cleanReload = new CronService({
			dataDir: () => dataDir,
			isEnabled: () => true,
			isProjectTrusted: () => trusted,
			deliver: async () => "sent",
		});
		try {
			const loaded = await cleanReload.list("root-1", project);
			assert.deepEqual(loaded.map((j) => j.id), [createdId!]);
		} finally {
			await cleanReload.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the first wakeup after restart preserves the project's existing schedules", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-cron-reload-"));
	const project = join(root, "project");
	await mkdir(project);
	const open = () => new CronService({ dataDir: () => root, isEnabled: () => true, isProjectTrusted: () => true, deliver: async () => "sent" });
	let service = open();
	const file = join(project, ".pi", "scheduled_tasks.json");
	try {
		const first = await service.create({ conversationId: "first", project, input: { prompt: "first job", interval_seconds: 600 } });
		await service.close();
		service = open();
		await service.loadGlobal();
		const second = await service.scheduleWakeup({ conversationId: "second", project, input: { delay_seconds: 600, reason: "second job" } });
		assert.deepEqual(JSON.parse(await readFile(file, "utf8")).jobs.map((job: { id: string }) => job.id), [first.id, second.id]);
		await service.close();
		service = open();
		await writeFile(file, "{");
		await service.loadProject(project);
		await assert.rejects(service.scheduleWakeup({ conversationId: "second", project, input: { delay_seconds: 60, reason: "retry" } }));
		assert.equal(await readFile(file, "utf8"), "{");
	} finally {
		await service.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("closing during a delivery persists its receipt and leaves later project schedules intact", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-cron-shutdown-"));
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const entered = Promise.withResolvers<void>();
	const receipt = Promise.withResolvers<"sent">();
	const calls: string[] = [];
	const options = {
		dataDir: () => dir, isEnabled: () => true, isProjectTrusted: () => true, applyJitter: false,
		deliver: async (conversation: string) => { calls.push(conversation); entered.resolve(); return receipt.promise; },
	};
	const scheduler = new CronService(options);
	const restored = new CronService(options);
	try {
		const create = (conversationId: string, interval_seconds: number) => scheduler.create({
			conversationId, project: dir, input: { prompt: "check", interval_seconds, recurring: false },
		});
		const due = await create("first", 10);
		const queued = await create("second", 10);
		const future = await create("later", 3600);
		now = due.nextRunAt;
		const processing = scheduler.processDue();
		await entered.promise;
		let closed = false;
		const stopping = scheduler.close().then(() => { closed = true; });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(closed, false);
		receipt.resolve("sent");
		await Promise.all([processing, stopping]);
		assert.deepEqual(calls, ["first"]);
		assert.deepEqual((await restored.list(undefined, dir)).map(job => job.id), [queued.id, future.id]);
	} finally {
		receipt.resolve("sent");
		await scheduler.close();
		await restored.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test("seven-day intervals and wakeups fire exactly once when the final timer is a little late", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-cron-boundary-"));
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const calls: string[] = [];
	const service = new CronService({
		dataDir: () => root, isEnabled: () => true, isProjectTrusted: () => true,
		deliver: async (id) => { calls.push(id); return "sent"; },
	});
	try {
		const interval = await service.create({ conversationId: "interval", input: { prompt: "once a week", interval_seconds: 604800, durable: false } });
		const wakeup = await service.scheduleWakeup({ conversationId: "wakeup", input: { delay_seconds: 604800, reason: "full delay" } });
		assert.equal(interval.nextRunAt, now + CRON_LIFETIME_MS);
		assert.equal(wakeup.nextRunAt, interval.nextRunAt);
		now = interval.nextRunAt - 1;
		await service.processDue();
		assert.deepEqual(calls, []);
		now += 10;
		await service.processDue();
		await service.processDue();
		assert.deepEqual(calls, ["interval", "wakeup"]);
		assert.deepEqual(await service.list(), []);
		const old = await service.scheduleWakeup({ conversationId: "expired", input: { delay_seconds: 604800, reason: "old" } });
		now = old.expiresAt + 86400000;
		await service.processDue();
		assert.deepEqual(calls, ["interval", "wakeup"]);
	} finally {
		await service.close();
		await rm(root, { recursive: true, force: true });
	}
});
