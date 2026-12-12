import assert from "node:assert/strict";
import { test } from "node:test";
import type { ComposerDraft } from "../src/composer-draft.ts";
import { QueuedPrompts } from "../src/queued-prompts.ts";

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
