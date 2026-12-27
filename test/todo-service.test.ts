import assert from "node:assert/strict";
import fs, { mkdtemp, realpath, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TodoService } from "../src/todo-service.ts";
import type { TodoEvent } from "../src/todo-types.ts";
import { validateDesktopToolInput } from "../src/tool-control-types.ts";

test("TodoService persists shared checklist items, maintains bidirectional dependencies, and rejects cycles", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-todo-service-"));
	try {
		const service = new TodoService({ dataDir: () => dir });
		const events: TodoEvent[] = [];
		const unsub = service.subscribe((event) => events.push(event));

		const t1 = await service.create("root-1", {
			subject: "Design schema",
			description: "Define persistent todo schema and validation rules",
			activeForm: "Designing schema",
			owner: "architect",
			metadata: { phase: "p8", priority: 1 },
		});
		assert.equal(t1.id, "1");
		assert.equal(t1.status, "pending");
		assert.equal(t1.owner, "architect");

		const t2 = await service.create("root-1", {
			subject: "Implement service",
			description: "Build TodoService with atomic writes",
			blockedBy: ["1"],
		});
		assert.equal(t2.id, "2");
		assert.deepEqual(t2.blockedBy, ["1"]);

		// Bidirectional link added onto t1.blocks automatically
		const fetchedT1 = await service.get("root-1", { id: "1" });
		assert.deepEqual(fetchedT1?.blocks, ["2"]);

		// Creating or adding a cycle is rejected
		await assert.rejects(
			service.update("root-1", { id: "1", addBlockedBy: ["2"] }),
			/cycle/,
		);
		await assert.rejects(
			service.update("root-1", { id: "1", addBlockedBy: ["1"] }),
			/itself/,
		);

		// Metadata merge + null key removal + status update
		const updated = await service.update("root-1", {
			id: "1",
			status: "in_progress",
			metadata: { priority: null, reviewed: true },
		});
		assert.equal(updated.status, "in_progress");
		assert.deepEqual(updated.metadata, { phase: "p8", reviewed: true });

		// Reload from disk via fresh TodoService instance (persistence across restarts)
		const reloaded = new TodoService({ dataDir: () => dir });
		const listed = await reloaded.list("root-1");
		assert.equal(listed.length, 2);
		assert.equal(listed[0].status, "in_progress");

		// Deleting t1 clears it from list and removes dangling edges on t2
		await reloaded.update("root-1", { id: "1", status: "deleted" });
		const afterDelete = await reloaded.list("root-1");
		assert.equal(afterDelete.length, 1);
		assert.equal(afterDelete[0].id, "2");
		assert.deepEqual(afterDelete[0].blockedBy, []);
		assert.equal(await reloaded.get("root-1", { id: "1" }), null);

		unsub();
		assert.equal(events.length, 3);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("TodoService enforces root isolation and Todo* desktop input validation", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-todo-iso-"));
	try {
		const service = new TodoService({ dataDir: () => dir });
		await service.create("conv-a", { subject: "Task A", description: "Only in conv-a" });
		await service.create("conv-b", { subject: "Task B", description: "Only in conv-b" });
		assert.deepEqual((await service.list("conv-a")).map((t) => t.subject), ["Task A"]);
		assert.deepEqual((await service.list("conv-b")).map((t) => t.subject), ["Task B"]);

		assert.throws(() => validateDesktopToolInput("TodoCreate", { subject: "", description: "ok" }), /Invalid subject/);
		assert.throws(() => validateDesktopToolInput("TodoUpdate", { id: "1", status: "unknown" }), /Invalid todo status/);
		assert.throws(() => validateDesktopToolInput("TodoGet", { id: "1", extra: true }), /Unknown tool input field/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("two conversations can create their first todo concurrently in an empty data directory", { timeout: 5000 }, async (t) => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pi-todo-concurrent-")));
	const target = join(dir, "todos");
	const mkdir = fs.mkdir;
	const ready = Promise.withResolvers<void>();
	let attempts = 0;
	const mock = t.mock.method(fs, "mkdir", async (...args: Parameters<typeof fs.mkdir>) => {
		if (args[0] === target) {
			// Both writers must observe the missing directory before either can create it.
			if (++attempts === 2) ready.resolve();
			await ready.promise;
		}
		return mkdir(...args);
	});
	syncBuiltinESMExports();
	try {
		const service = new TodoService({ dataDir: () => dir });
		const roots = ["conv-a", "conv-b"];
		const results = await Promise.allSettled(roots.map(root =>
			service.create(root, { subject: root, description: "first todo" })));
		assert.equal(attempts, 2);
		assert.deepEqual(results.map(result => result.status), ["fulfilled", "fulfilled"]);
		const reopened = new TodoService({ dataDir: () => dir });
		for (const root of roots)
			assert.deepEqual((await reopened.list(root)).map(todo => [todo.id, todo.subject]), [["1", root]]);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
		await rm(dir, { recursive: true, force: true });
	}
});

test("only explicit in_progress writes confirm a shared task can resume after a pause", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-todo-resume-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const service = new TodoService({ dataDir: () => dir });
	const { id } = await service.create("root", { subject: "check", description: "test" });
	const first = await service.update("root", { id, status: "in_progress" });
	assert.equal(first.lastInProgressAt, first.startedAt);
	const edited = await service.update("root", { id, description: "different", owner: "other" });
	assert.equal(edited.lastInProgressAt, first.lastInProgressAt);
	const resumed = await service.update("root", { id, status: "in_progress" });
	assert.ok(resumed.lastInProgressAt && resumed.lastInProgressAt >= first.startedAt!);
	const reloaded = new TodoService({ dataDir: () => dir });
	assert.equal((await reloaded.get("root", { id }))?.lastInProgressAt, resumed.lastInProgressAt);
});
