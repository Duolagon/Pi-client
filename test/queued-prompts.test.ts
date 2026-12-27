import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposerDraft } from "../src/composer-draft.ts";
import { QueuedPrompts, type HeldPrompt } from "../src/queued-prompts.ts";

test("uncertain delivery updates the durable queue and leaves other items runnable", async () => {
	const persisted: Array<[string, boolean][]> = [];
	const queue = new QueuedPrompts({
		save: async items => { persisted.push(items.map(item => [item.id, Boolean(item.paused)])); },
		changed() {},
	});
	await queue.hold("steering", { text: "first", attachments: [] }, "a");
	await queue.hold("followUp", { text: "second", attachments: [] }, "b");
	await assert.rejects(queue.deliver(true, async () => { throw new Error("timeout"); }), /timeout/);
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
