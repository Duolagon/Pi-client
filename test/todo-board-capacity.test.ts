import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { TodoService } from "../src/todo-service.ts";

const task = { subject: "Task", description: "Capacity test" };

async function seedBoard(t: TestContext, deleted: number, active: number) {
	const dir = await mkdtemp(join(tmpdir(), "pi-todo-capacity-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await mkdir(join(dir, "todos"));
	const file = join(dir, "todos", "root.json");
	const items = Array.from({ length: deleted + active }, (_, i) => ({
		...task,
		id: String(i + 1),
		status: i < deleted ? "deleted" : i === deleted ? "completed" : "pending",
	}));
	const board = { version: 1, nextId: items.length + 1, items };
	await writeFile(file, JSON.stringify(board));
	return { file, board, service: () => new TodoService({ dataDir: () => dir }) };
}

test("a deleted task does not evict the 500th live task on reload or a subsequent write", async (t) => {
	const { service, file } = await seedBoard(t, 1, 499);
	const last = await service().create("root", { ...task, blockedBy: ["500"] });
	assert.equal(last.id, "501");
	const reloaded = service();
	assert.equal((await reloaded.list("root")).length, 500);
	assert.deepEqual(await reloaded.get("root", { id: last.id }), last);
	await assert.rejects(reloaded.create("root", task), /Todo limit \(500\)/);
	await reloaded.update("root", { id: "500", subject: "Updated" });
	assert.deepEqual((await service().get("root", { id: "500" }))?.blocks, ["501"]);
	assert.deepEqual((await service().get("root", { id: "501" }))?.blockedBy, ["500"]);
	const saved = JSON.parse(await readFile(file, "utf8"));
	assert.equal(saved.items.length, 501);
	assert.equal(saved.items[0].status, "deleted");
});

test("the 1000th stored record is preserved and the next create compacts only deleted records", async (t) => {
	const { service, file, board } = await seedBoard(t, 501, 499);
	const liveIds = board.items.slice(501).map(item => item.id);
	assert.deepEqual((await service().list("root")).map(item => item.id), liveIds);
	const last = await service().create("root", task);
	assert.equal(last.id, "1001");
	const saved = JSON.parse(await readFile(file, "utf8"));
	assert.equal(saved.nextId, 1002);
	assert.equal(saved.items.length, 500);
	assert.deepEqual((await service().list("root")).map(item => item.id), [...liveIds, last.id]);
});

test("invalid or oversized boards cannot be silently truncated on write", async (t) => {
	for (const [deleted, active, invalid] of [[0, 501, false], [502, 499, false], [1, 500, true]] as const) {
		const { file, board, service } = await seedBoard(t, deleted, active);
		if (invalid) board.items[500].status = "invalid";
		const original = JSON.stringify(board);
		await writeFile(file, original);
		await assert.rejects(service().update("root", { id: String(deleted + 1), subject: "Changed" }),
			invalid ? /Invalid stored todo status/ : /Invalid todo board/);
		assert.equal(await readFile(file, "utf8"), original);
	}
});
