import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposerDraft } from "../src/composer-draft.ts";
import { QueuedPrompts, type HeldPrompt } from "../src/queued-prompts.ts";

test("a rejected delivery pauses only that draft and leaves other items runnable", async () => {
	const persisted: Array<[string, boolean][]> = [];
	const queue = new QueuedPrompts({
		save: async items => { persisted.push(items.map(item => [item.id, Boolean(item.paused)])); },
		changed() {},
	});
	await queue.hold("steering", { text: "first", attachments: [] }, "a");
	await queue.hold("followUp", { text: "second", attachments: [] }, "b");
	await assert.rejects(queue.deliver(true, async () => { throw new Error("blocked"); }), /blocked/);
	assert.deepEqual(persisted.at(-1), [["a", true], ["b", false]]);
	await assert.rejects(queue.take(async () => assert.fail(), true), /撤回核对/);
	await queue.deliver(true, async item => { assert.equal(item.id, "b"); });
	assert.deepEqual(persisted.at(-1), [["a", true]]);
	await queue.deliver(true, async () => assert.fail("must not redeliver an uncertain prompt"));
	assert.deepEqual(await queue.change({ action: "withdraw", id: "a" }), [{ text: "first", attachments: [] }]);
	assert.deepEqual(persisted.at(-1), []);
});

test("a native queue event is authoritative when the RPC acknowledgement is lost", async () => {
	const queue = new QueuedPrompts();
	const draft = { text: "one", attachments: [] };
	await queue.hold("steering", draft);
	await assert.rejects(queue.deliver(true, async () => {
		queue.update({ steering: ["one"], followUp: [] });
		throw new Error("timeout");
	}), /timeout/);
	assert.equal(queue.count, 1);
	assert.equal(queue.paused, false);
	assert.deepEqual(queue.preview(), ["one"]);
});

test("queue withdrawal retains the later attachment when identical text is consumed", async () => {
	const queue = new QueuedPrompts();
	const draft = (name: string): ComposerDraft => ({
		text: "same caption",
		attachments: [{ name, image: { type: "image", mimeType: "image/png", data: "AA==" } }],
	});
	const earlier = draft("earlier.png");
	const later = draft("later.png");
	await queue.send("steering", earlier, async () => queue.update({ steering: ["same caption"], followUp: [] }));
	await queue.send("steering", later, async () => queue.update({ steering: ["same caption", "same caption"], followUp: [] }));
	const result = await queue.take(async () => {
		// The first pending message entered the run before the RPC cleared the remaining queue.
		queue.update({ steering: ["same caption"], followUp: [] });
		queue.update({ steering: [], followUp: [] });
		return { steering: ["same caption"], followUp: [] };
	});
	assert.deepEqual(result, [later]);
	assert.deepEqual(queue.preview(), []);
});

test("an empty native queue never replays a prompt that has already started", async () => {
	const queue = new QueuedPrompts();
	await queue.send("followUp", { text: "already delivered", attachments: [] }, async () => {
		queue.update({ followUp: ["already delivered"], steering: [] });
	});
	const result = await queue.take(async () => {
		queue.update({ followUp: [], steering: [] });
		return { followUp: [], steering: [] };
	});
	assert.deepEqual(result, []);
});

test("a held prompt crossing into Pi keeps one recoverable copy until consumption", async () => {
	let saved: HeldPrompt[] = [];
	const queue = new QueuedPrompts({ save: async items => { saved = items; }, changed() {} });
	const draft = { text: "/Users/me/project/README.md 请查看", attachments: [{ name: "a.txt", text: "fixture" }] };
	await queue.hold("followUp", draft, "a");
	await queue.change({ action: "edit", id: "a", text: draft.text });
	await assert.rejects(queue.change({ action: "edit", id: "a", text: "/probe" }), /斜杠命令/);
	await queue.hold("steering", { text: "first", attachments: [] }, "b");
	await queue.deliver(true, async () => queue.update({ steering: ["first"], followUp: [] }));
	assert.deepEqual(saved.map(item => [item.id, Boolean(item.paused)]), [["b", true], ["a", false]]);
	queue.update({ steering: [], followUp: [] });
	await queue.deliver(true, async () => queue.update({ steering: [], followUp: ["expanded"] }));
	assert.deepEqual(saved, [{ lane: "followUp", draft, id: "a", paused: true }]);
	const restarted = new QueuedPrompts(undefined, saved);
	await restarted.deliver(true, async () => assert.fail("a recovered prompt must never auto-run"));
	assert.deepEqual(await restarted.change({ action: "withdraw", id: "a" }), [draft]);
	queue.update({ steering: [], followUp: [] });
	await queue.flush();
	assert.deepEqual(saved, []);
});

test("a dequeue during an outstanding recovery write wins before shutdown", async () => {
	const writing = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const saved: string[][] = [];
	const queue = new QueuedPrompts({
		save: async items => {
			writing.resolve();
			await release.promise;
			saved.push(items.map(item => item.draft.text));
		},
		changed() {},
	});
	const sending = queue.send("followUp", { text: "queued", attachments: [] }, async () =>
		queue.update({ followUp: ["queued"], steering: [] }));
	await writing.promise;
	queue.update({ followUp: [], steering: [] });
	release.resolve();
	await sending;
	await queue.flush();
	assert.deepEqual(saved, [["queued"], []]);
});

test("losing the clear acknowledgement does not discard a native draft after its queue event", async () => {
	const draft = { text: "queued", attachments: [{ name: "a.txt", text: "fixture" }] };
	const queue = new QueuedPrompts();
	await queue.send("followUp", draft, async () => queue.update({ followUp: ["expanded"], steering: [] }));
	await assert.rejects(queue.pause(async () => {
		queue.update({ followUp: [], steering: [] });
		throw new Error("timeout");
	}), /timeout/);
	assert.equal(queue.paused, true);
	assert.deepEqual(await queue.take(async () => assert.fail()), [draft]);
});

for (const empty of ["before", "after", "never"]) test("failed stop protects both queues when the empty event arrives " + empty, async () => {
	let saved: HeldPrompt[] = [];
	const queue = new QueuedPrompts({ save: async items => { saved = items; }, changed() {} });
	const a = { text: "A", attachments: [{ name: "a.txt", text: "file" }] };
	const b = { text: "B", attachments: [] };
	await queue.send("followUp", a, async () => queue.update({ followUp: ["A expanded"], steering: [] }));
	await queue.hold("followUp", b);
	await assert.rejects(queue.pause(async () => {
		if (empty === "before") queue.update({ followUp: [], steering: [] });
		throw new Error("timeout");
	}), /timeout/);
	if (empty === "after") queue.update({ followUp: [], steering: [] });
	await queue.flush();
	assert.deepEqual(saved.map(item => [item.draft, item.paused]), [[a, true], [b, true]]);
	await queue.deliver(true, async () => assert.fail("must not send B"));
	if (empty === "never") await assert.rejects(queue.send("followUp", b, async () => assert.fail("must not wake Pi")), /撤回/);
	await assert.rejects(queue.take(async () => assert.fail(), true), /撤回/);
	const drafts = await queue.take(async () => {
		assert.equal(empty, "never");
		queue.update({ followUp: [], steering: [] });
		return { followUp: ["A expanded"], steering: [] };
	});
	assert.deepEqual(drafts, [a, b]);
	assert.deepEqual(saved, []);
});

test("a late queue event after a lost handoff receipt preserves a single image draft", async () => {
	const queue = new QueuedPrompts();
	const draft: ComposerDraft = { text: "A", attachments: [{ name: "test.png", image: { type: "image", data: "AA==", mimeType: "image/png" } }] };
	await queue.hold("followUp", draft);
	await assert.rejects(queue.deliver(true, async () => { throw new Error("timeout"); }), /timeout/);
	queue.update({ followUp: ["A"], steering: [] });
	assert.deepEqual(queue.preview(), ["A"]);
	const drafts = await queue.take(async () => {
		queue.update({ followUp: [], steering: [] });
		return { followUp: ["A"], steering: [] };
	});
	assert.deepEqual(drafts, [draft]);
});

test("a late empty event during the failed-clear recovery write reclaims the draft exactly once", async () => {
	let saved: HeldPrompt[] = [];
	let fail = false;
	const writing = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const queue = new QueuedPrompts({
		save: async items => {
			if (fail) {
				writing.resolve();
				await release.promise;
			}
			saved = items;
		},
		changed() {},
	});
	const native = { text: "native", attachments: [{ name: "file.txt", text: "fixture" }] };
	const held = { text: "held", attachments: [] };
	await queue.send("followUp", native, async () => queue.update({ followUp: ["expanded"], steering: [] }));
	await queue.hold("followUp", held);
	fail = true;
	const stopping = queue.pause(async () => { throw new Error("timeout"); });
	await writing.promise;
	queue.update({ followUp: [], steering: [] });
	release.resolve();
	await assert.rejects(stopping, /timeout/);
	await queue.flush();
	assert.deepEqual(saved.map(item => item.draft), [native, held]);
	assert.ok(saved.every(item => item.paused));
	assert.deepEqual(await queue.take(async () => assert.fail("already empty")), [native, held]);
});

test("acknowledged withdrawal removes only the saved transfer and is safe to replay", async () => {
	let disk: HeldPrompt[] = [];
	const store = { async save(items: HeldPrompt[]) { disk = structuredClone(items); }, changed() {} };
	const queue = new QueuedPrompts(store);
	const draft = { text: "same", attachments: [{ name: "evidence", text: "hello" }] };
	await queue.hold("followUp", draft, "a");
	await queue.hold("followUp", draft, "b");
	assert.deepEqual(await queue.change({ action: "withdraw", id: "a" }, "transfer-a"), [draft]);
	assert.equal(disk.length, 2);
	assert.equal(disk[0].paused, true);
	const recovered = new QueuedPrompts(store, disk);
	await recovered.confirmWithdrawal("transfer-a");
	await recovered.confirmWithdrawal("transfer-a");
	assert.deepEqual(disk.map(item => item.id), ["b"]);
	assert.deepEqual(await recovered.take(async () => assert.fail(), false, undefined, "transfer-b"), [draft]);
	await recovered.change({ action: "edit", id: "b", text: "edited" });
	await recovered.confirmWithdrawal("transfer-b");
	assert.equal(disk[0].draft.text, "edited");
	await recovered.take(async () => assert.fail(), false, undefined, "transfer-c");
	await new QueuedPrompts(store, disk).confirmWithdrawal("transfer-c");
	assert.deepEqual(disk, []);
});
