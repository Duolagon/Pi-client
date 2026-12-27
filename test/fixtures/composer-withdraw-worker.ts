// Block a real Pi follow-up between its queue pop and history append. Only
// delay clear_queue, so the engine still supplies both the event and reply.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../../src/backend.ts";
import type { ComposerDraft } from "../../src/composer-draft.ts";
import type { QueuedPrompts } from "../../src/queued-prompts.ts";

const [project, entry, payload] = process.argv.slice(2);
const draft: ComposerDraft = JSON.parse(payload);
const source = fileURLToPath(new URL("../../src", import.meta.url));
const marker = join(project, "at-dequeue");
await writeFile(marker, "");
await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "extensions", "withdraw-barrier.js"), `
	import { writeFileSync } from "node:fs";
	export default pi => pi.on("message_start", async ({ message }) => {
		if (message.role === "user" && JSON.stringify(message.content).includes(${JSON.stringify(draft.text)})) {
			writeFileSync(${JSON.stringify(marker)}, "ready");
			await new Promise(() => {});
		}
	});
`);
const service = new DesktopService({
	initialProject: project, entry, executable: process.execPath,
	dataDir: process.env.PI_DESKTOP_DATA_DIR!, env: process.env,
	permissionExtension: join(source, "permission-extension.ts"),
	navigationExtension: join(source, "session-navigation-extension.ts"),
	toolControlExtension: join(source, "tool-control-extension.ts"),
});
const id = (await service.initialize()).active!.id;
const approval = Promise.withResolvers<string>();
service.subscribe(({ event }) => {
	if (event.type === "extension_ui_request" && event.method === "confirm") approval.resolve(event.id);
});
await service.sendComposerPrompt(id, { text: "deny-write", attachments: [] }, undefined, "start");
const requestId = await approval.promise;
assert.equal((await service.sendComposerPrompt(id, draft, "followUp", "first")).disposition, "queued");
const originalId = (await service.snapshot()).queuedPromptGroups!.items!.followUp[0]!.id;

const { agent, userQueue } = (service as unknown as { runtimes: Map<string, {
	agent: { request(command: { type: string }, signal?: AbortSignal): Promise<unknown> };
	userQueue: QueuedPrompts;
}> }).runtimes.get(id)!;
const request = agent.request.bind(agent);
const admitted = Promise.withResolvers<void>();
const popped = Promise.withResolvers<void>();
let clearing = false;
service.subscribe(({ event }) => {
	if (clearing && event.type === "queue_update" && !event.followUp.length) popped.resolve();
});
let sawClear = false;
agent.request = async (command, signal) => {
	if (command.type === "clear_queue") {
		assert.deepEqual(userQueue.preview(), [draft.text]);
		clearing = true;
		// The filesystem marker and stdout queue event cross process boundaries
		// independently. Observe both before releasing the real clear request.
		while (!(await readFile(marker, "utf8"))) await delay(10);
		await popped.promise;
		assert.deepEqual(userQueue.preview(), []);
		sawClear = true;
	}
	const result = await request(command, signal);
	if (command.type === "follow_up") admitted.resolve();
	if (command.type === "clear_queue") assert.deepEqual(result, { steering: [], followUp: [] });
	return result;
};
const response = service.respond({ type: "extension_ui_response", id: requestId, confirmed: false }, id);
await admitted.promise;
const result = await service.actOnQueue(id, "withdraw", "withdraw-first");
assert.equal(sawClear, true);
assert.deepEqual(result.drafts, []);
await response;
await userQueue.flush();
process.send!({ id, originalId });
