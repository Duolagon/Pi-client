import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { QueuedPrompts, type HeldPrompt } from "../src/queued-prompts.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const draft = (name: string) => ({ text: "withdraw race", attachments: [{ name, text: name + " contents" }] });
const empty = { steering: [], followUp: [] };

async function twins() {
	let saved: HeldPrompt[] = [];
	const queue = new QueuedPrompts({ save: async items => { saved = structuredClone(items); }, changed() {} });
	await queue.send("followUp", draft("a"), async () => queue.update({ ...empty, followUp: ["same"] }), "a");
	await queue.send("followUp", draft("b"), async () => queue.update({ ...empty, followUp: ["same", "same"] }), "b");
	return { queue, ids: () => saved.map(item => item.id) };
}

test("partial clear returns only the later twin, conserving the first until its own receipt", async () => {
	const { queue, ids } = await twins();
	await queue.send("steering", draft("c"), async () => queue.update({ steering: ["same"], followUp: ["same", "same"] }), "c");
	const rest = { steering: ["same"], followUp: ["same"] };
	const taken = await queue.take(async () => {
		queue.update(rest);
		queue.update(empty);
		return rest;
	}, false, undefined, "transfer");
	assert.deepEqual(taken, [draft("c"), draft("b")]);
	assert.deepEqual(ids(), ["a", "c", "b"]);
	await queue.confirmWithdrawal("transfer");
	assert.deepEqual(ids(), ["a"]);
	assert.deepEqual(queue.preview(), []);
	await queue.reconcile(async () => new Set(["a"]), true);
	assert.deepEqual(ids(), []);
	assert.deepEqual(queue.preview(), []);
});

for (const timing of ["before", "after", "retry"]) {
	test("a pop during failed live withdrawal waits for history when the empty event arrives " + timing, async () => {
		const { queue, ids } = await twins();
		await assert.rejects(queue.take(async () => {
			queue.update({ ...empty, followUp: ["same"] });
			if (timing === "before") queue.update(empty);
			throw new Error("timeout");
		}, false, undefined, "lost"), /timeout/);
		if (timing === "after") queue.update(empty);
		if (timing === "retry") {
			assert.equal(queue.isolated, true);
			assert.deepEqual(await queue.take(async () => {
				queue.update(empty);
				return empty;
			}, false, undefined, "retry"), []);
		}
		await queue.flush();
		assert.deepEqual(ids(), ["a", "b"]);
		assert.deepEqual(queue.preview(), []);
		await queue.reconcile(async () => new Set(["b"]), true);
		assert.deepEqual(ids(), ["a"]);
		assert.equal(queue.paused, true);
		assert.deepEqual(await queue.take(async () => assert.fail()), [draft("a")]);
		assert.deepEqual(ids(), []);
	});
}

test("a clear reply preceding the empty event returns only the last remaining twin", async () => {
	const { queue, ids } = await twins();
	const taken = await queue.take(async () => ({ ...empty, followUp: ["same"] }), false, undefined, "transfer");
	assert.deepEqual(taken, [draft("b")]);
	queue.update(empty);
	await queue.confirmWithdrawal("transfer");
	assert.deepEqual(ids(), ["a"]);
	await queue.reconcile(async () => new Set(), true);
	assert.deepEqual(await queue.take(async () => assert.fail()), [draft("a")]);
});

test("a late empty event after a settled stop timeout restores both tracked entries only once", async () => {
	const { queue, ids } = await twins();
	await queue.reconcile(async () => new Set(), true);
	await assert.rejects(queue.pause(async () => { throw new Error("timeout"); }), /timeout/);
	queue.update(empty);
	await queue.flush();
	assert.deepEqual(ids(), ["a", "b"]);
	assert.deepEqual(await queue.take(async () => assert.fail()), [draft("a"), draft("b")]);
	assert.deepEqual(ids(), []);
});

for (const edit of [false, true]) {
	test(`a late receipt after timeout and clear removes only its original copy (edited=${edit})`, async () => {
		let saved: HeldPrompt[] = [];
		const queue = new QueuedPrompts({ save: async items => { saved = structuredClone(items); }, changed() {} });
		await assert.rejects(queue.send("followUp", draft("x"), async () => { throw new Error("timeout"); }, "x"), /timeout/);
		await queue.reconcile(async () => new Set(), true);
		await queue.pause(async () => {
			queue.update(empty);
			return empty;
		});
		assert.deepEqual(queue.preview(), [draft("x").text]);
		if (edit) await queue.change({ action: "edit", id: "x", text: "edited" });
		await queue.reconcile(async () => new Set(["x"]));
		assert.deepEqual(queue.preview(), edit ? ["edited"] : []);
		assert.deepEqual(saved.map(item => item.draft.text), edit ? ["edited"] : []);
	});
}

test("SIGKILL after an empty withdrawal raced with Pi dequeue preserves the pending draft across two starts", {
	timeout: 45000, skip: process.platform === "win32" && "requires POSIX process groups",
}, async t => {
	const f = await createCoreFixture();
	const source = fileURLToPath(new URL("../src", import.meta.url));
	const input = draft("original.txt");
	const log = join(f.root, "calls.log");
	await writeFile(log, "");
	const env = { ...f.env, HOME: f.root, PI_DESKTOP_TEST_LLM_LOG: log };
	const host = fork(new URL("./fixtures/composer-withdraw-worker.ts", import.meta.url),
		[f.project, f.entry, JSON.stringify(input)], { env, detached: true, execArgv: [] });
	const exited = once(host, "exit");
	const kill = () => {
		if (host.pid && host.exitCode === null && host.signalCode === null) process.kill(-host.pid, "SIGKILL");
	};
	t.after(async () => {
		kill();
		await exited;
		await f.cleanup();
	});
	const [{ id, originalId }] = await Promise.race([
		once(host, "message", { signal: t.signal }),
		exited.then(([code, signal]) => { throw new Error(`host exited before crash point: ${code} ${signal}`); }),
	]);
	kill();
	assert.deepEqual(await exited, [null, "SIGKILL"]);
	await rm(join(f.agentDir, "extensions", "withdraw-barrier.js"));
	for (let attempt = 0; attempt < 2; attempt++) {
		const service = new DesktopService({
			dataDir: f.dataDir, entry: f.entry, initialProject: f.project, env, executable: process.execPath,
			permissionExtension: join(source, "permission-extension.ts"),
			navigationExtension: join(source, "session-navigation-extension.ts"),
			toolControlExtension: join(source, "tool-control-extension.ts"),
		});
		try {
			const snapshot = await service.initialize();
			assert.equal(snapshot.active?.id, id);
			assert.deepEqual(snapshot.queuedMessages, [input.text]);
			const item = snapshot.queuedPromptGroups?.items?.followUp[0];
			assert.equal(item?.id, originalId);
			assert.equal(item?.paused, true);
			assert.equal(snapshot.messages.some(m => m.role === "user" && JSON.stringify(m.content).includes(input.text)), false);
			assert.equal((await service.sendComposerPrompt(id, input, "followUp", "first")).disposition, "queued");
			assert.deepEqual((await service.snapshot()).queuedMessages, [input.text]);
			if (attempt) assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, [input]);
		} finally { await service.close(); }
	}
	assert.equal((await readFile(log, "utf8")).includes(input.text), false);
});
