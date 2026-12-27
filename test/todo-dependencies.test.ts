import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { TodoService } from "../src/todo-service.ts";

const task = { subject: "Shared prerequisite", description: "Dependency capacity" };
async function fixture(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), "pi-todo-edges-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await mkdir(join(dir, "todos"));
	return { file: join(dir, "todos", "root.json"), open: () => new TodoService({ dataDir: () => dir }) };
}

test("101 separate creates can depend on one task without making the board unreadable", async t => {
	const { open } = await fixture(t);
	const writer = open();
	await writer.create("root", task);
	const ids: string[] = [];
	for (let i = 0; i < 101; i++) ids.push((await writer.create("root", { ...task, blockedBy: ["1"] })).id);
	const reader = open();
	assert.equal((await reader.list("root")).length, 102);
	assert.deepEqual((await reader.get("root", { id: "1" }))?.blocks, ids);
	await reader.update("root", { id: "1", owner: "new owner" });
	assert.deepEqual((await open().get("root", { id: ids[100] }))?.blockedBy, ["1"]);
});

test("updates can accumulate all 499 prerequisites, but each input still accepts only 100", async t => {
	const { open, file } = await fixture(t);
	const items = Array.from({ length: 500 }, (_, i) => ({ ...task, id: String(i + 1), status: "pending" }));
	await writeFile(file, JSON.stringify({ version: 1, nextId: 501, items }));
	const ids = items.slice(1).map(row => row.id);
	const service = open();
	await assert.rejects(service.update("root", { id: "1", addBlockedBy: ids.slice(0, 101) }), /Invalid addBlockedBy/);
	await assert.rejects(service.create("other", { ...task, blocks: ids.slice(0, 101) }), /Invalid blocks/);
	for (let i = 0; i < ids.length; i += 100)
		await service.update("root", { id: "1", addBlockedBy: ids.slice(i, i + 100) });
	const rows = await open().list("root");
	assert.deepEqual(rows[0].blockedBy, ids);
	assert.ok(rows.slice(1).every(row => row.blocks.join() === "1"));
	await service.update("root", { id: "500", status: "deleted" });
	assert.deepEqual((await open().get("root", { id: "1" }))?.blockedBy, ids.slice(0, -1));
});

test("legacy boards with over 100 mirrored edges reopen intact and accept further updates", async t => {
	const { open, file } = await fixture(t);
	const ids = Array.from({ length: 101 }, (_, i) => String(i + 2));
	const items = [
		{ ...task, id: "1", status: "pending", blocks: ids },
		...ids.map(id => ({ ...task, id, status: "pending", blockedBy: ["1"] })),
		{ ...task, id: "103", status: "pending" },
	];
	await writeFile(file, JSON.stringify({ version: 1, nextId: 104, items }));
	await open().update("root", { id: "103", addBlockedBy: ["1"] });
	assert.deepEqual((await open().get("root", { id: "1" }))?.blocks, [...ids, "103"]);
});

test("corrupted dependency graphs reject edits without overwriting the source", async t => {
	const { open, file } = await fixture(t);
	const a = { ...task, id: "1", status: "pending", blocks: ["2"] };
	const b = { ...task, id: "2", status: "pending", blockedBy: ["1"] };
	for (const items of [
		[a], [a, a], [a, { ...b, blockedBy: [] }], [a, { ...b, status: "deleted" }],
		[{ ...a, blockedBy: ["2"] }, { ...b, blocks: ["1"] }], [{ ...a, blocks: ["2", "2"] }, b],
	]) {
		const data = JSON.stringify({ version: 1, nextId: 3, items });
		await writeFile(file, data);
		await assert.rejects(open().update("root", { id: "1", owner: "writer" }), /Invalid/);
		assert.equal(await readFile(file, "utf8"), data);
	}
});
