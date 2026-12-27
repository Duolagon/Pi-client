// Fault-injection host for the queue's stop-and-send action. The test kills
// the isolated host and engine together only after a deterministic barrier.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../../src/backend.ts";
import type { ComposerDraft } from "../../src/composer-draft.ts";

const [phase, project, entry, payload] = process.argv.slice(2);
const [first, second, edit]: ComposerDraft[] = JSON.parse(payload);
const source = fileURLToPath(new URL("../../src", import.meta.url));
const marker = join(project, "merged-start");
if (phase === "merged-start") {
	await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "extensions", "barrier.js"), `
		import { writeFileSync } from "node:fs";
		export default pi => pi.on("message_start", async ({ message }) => {
			if (message.role === "user" && JSON.stringify(message.content).includes(${JSON.stringify(edit.text)})) {
				writeFileSync(${JSON.stringify(marker)}, "ready");
				await new Promise(() => {});
			}
		});
	`);
}
const service = new DesktopService({
	initialProject: project, entry, executable: process.execPath,
	dataDir: process.env.PI_DESKTOP_DATA_DIR!, env: process.env,
	permissionExtension: join(source, "permission-extension.ts"),
	navigationExtension: join(source, "session-navigation-extension.ts"),
	toolControlExtension: join(source, "tool-control-extension.ts"),
});
const id = (await service.initialize()).active!.id;
const approval = Promise.withResolvers<void>();
service.subscribe(({ event }) => {
	if (event.type === "extension_ui_request" && event.method === "confirm") approval.resolve();
});
await service.sendComposerPrompt(id, { text: "deny-write", attachments: [] }, undefined, "start");
await approval.promise;
await service.sendComposerPrompt(id, first, "followUp", "first");
await service.sendComposerPrompt(id, second, "followUp", "second");
const items = (await service.snapshot()).queuedPromptGroups!.items!.followUp;
const editedId = items[1]!.id;
await service.actOnQueue(id, { action: "up", id: editedId });
await service.actOnQueue(id, { action: "edit", id: editedId, text: edit.text });
assert.deepEqual((await service.snapshot()).queuedMessages, [edit.text, first.text]);

const barrier = Promise.withResolvers<void>();
function halt(): Promise<never> {
	barrier.resolve();
	return new Promise(() => {});
}
const stop = service.stopCurrentTurn.bind(service);
service.stopCurrentTurn = async (...args) => {
	if (phase === "before-stop") return halt();
	const stopped = await stop(...args);
	if (phase === "after-stop") return halt();
	return stopped;
};
const sending = service.actOnQueue(id, "send");
if (phase === "before-stop" || phase === "after-stop") {
	await Promise.race([barrier.promise, sending.then(() => assert.fail("Missing stop barrier"))]);
} else {
	const result = await sending;
	assert.equal(result.error, undefined);
	const signal = phase === "merged-start" ? marker : process.env.PI_DESKTOP_TEST_LLM_LOG!;
	const token = phase === "merged-start" ? "ready" : edit.text;
	while (!(await readFile(signal, "utf8").catch(() => "")).includes(token)) await delay(10);
}
process.send!({ id, ids: [editedId, items[0]!.id] });
