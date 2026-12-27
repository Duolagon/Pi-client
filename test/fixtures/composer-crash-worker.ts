// Standalone host for SIGKILL tests. Never let the host shut down cleanly.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../../src/backend.ts";
import type { ComposerDraft } from "../../src/composer-draft.ts";
import type { HeldPrompt } from "../../src/queued-prompts.ts";

const [phase, project, entry, payload] = process.argv.slice(2);
const draft: ComposerDraft = JSON.parse(payload);
const source = fileURLToPath(new URL("../../src", import.meta.url));
const marker = join(project, "engine-at-dequeue");
if (phase === "engine-input") {
	// Kill only Pi before it replies to the RPC. The surviving renderer still
	// owns a submitted IndexedDB draft bearing the matching request ID.
	await writeFile(marker, "");
	await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "extensions", "barrier.js"), `
		import { writeFileSync } from "node:fs";
		export default pi => pi.on("input", async ({ text }) => {
			if (!text.includes(${JSON.stringify(draft.text)})) return;
			writeFileSync(${JSON.stringify(marker)}, "ready");
			await new Promise(() => {});
		});
	`);
} else if (phase === "tail-truncated") {
	// Stop after the user append and before the provider call. The parent
	// can now simulate a torn append without any model side effects.
	await writeFile(marker, "");
	await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "extensions", "barrier.js"), `
		import { writeFileSync } from "node:fs";
		export default pi => pi.on("context", async ({ messages }) => {
			if (!messages.some(m => m.role === "user" && JSON.stringify(m.content).includes(${JSON.stringify(draft.text)}))) return;
			writeFileSync(${JSON.stringify(marker)}, "ready");
			await new Promise(() => {});
		});
	`);
} else if (phase === "dequeued" || phase === "started" || phase === "engine-only") {
	// Native Pi emits queue_update before message_start and appends history after message_end.
	await writeFile(marker, "");
	await writeFile(join(process.env.PI_CODING_AGENT_DIR!, "extensions", "barrier.js"), `
		import { writeFileSync } from "node:fs";
		export default (pi) => {
			pi.on("message_start", async ({ message }) => {
				if (message.role === "user" && JSON.stringify(message.content).includes(${JSON.stringify(draft.text)})) {
					writeFileSync(${JSON.stringify(marker)}, "ready");
					await new Promise(() => {});
				}
			});
		};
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
const runtime = (service as unknown as { runtimes: Map<string, {
	settling?: Promise<void>;
	agent: { child: ChildProcess; request(command: { type: string }, signal?: AbortSignal): Promise<unknown> };
	userQueue: { storage: { save(items: HeldPrompt[]): Promise<void> }; flush(): Promise<void> };
}> }).runtimes.get(id)!;
const { agent, userQueue } = runtime;

async function waitForLog(path: string, value: string) {
	while (!(await readFile(path, "utf8")).includes(value)) await delay(10);
}
const waitForMarker = () => waitForLog(marker, "ready");
const waitForModel = () => waitForLog(process.env.PI_DESKTOP_TEST_LLM_LOG!, draft.text);
const stall = () => new Promise<never>(() => {});

async function stageQueue() {
	const approval = Promise.withResolvers<string>();
	const popped = Promise.withResolvers<void>();
	let waiting = false;
	service.subscribe(({ event }) => {
		if (event.type === "extension_ui_request" && event.method === "confirm") approval.resolve(event.id);
		if (waiting && event.type === "queue_update" && event.followUp.length === 1) popped.resolve();
	});
	await service.sendComposerPrompt(id, { text: "deny-write", attachments: [] }, undefined, "start");
	const requestId = await approval.promise;
	assert.equal((await service.sendComposerPrompt(id, draft, "followUp", "first")).disposition, "queued");
	const save = userQueue.storage.save.bind(userQueue.storage);
	if (phase === "held-before-ack") {
		// Kill after the durable queue rename but before the caller can commit its receipt.
		const persisted = Promise.withResolvers<string[]>();
		userQueue.storage.save = async items => {
			await save(items);
			const twins = items.filter(item => item.draft.text === draft.text);
			if (twins.length === 2) {
				persisted.resolve(twins.map(item => item.id));
				return stall();
			}
		};
		const sending = service.sendComposerPrompt(id, draft, "followUp", "second");
		return Promise.race([persisted.promise, sending.then(() => assert.fail("queued ack escaped barrier"))]);
	}
	assert.equal((await service.sendComposerPrompt(id, draft, "followUp", "second")).disposition, "queued");
	const ids = (await service.snapshot()).queuedPromptGroups!.items!.followUp.map(item => item!.id);
	assert.equal(ids.length, 2);
	assert.notEqual(ids[0], ids[1]);
	// Deliver the second identical draft first. Content matching and insertion order both fail here.
	await service.actOnQueue(id, { action: "up", id: ids[1] });
	if (phase === "engine-native") {
		// Pi is still waiting for the HTTP boundary response, so the first
		// item is native, the other desktop-held, and neither can be consumed.
		const request = agent.request.bind(agent);
		agent.request = async (command, signal) => {
			const reply = await request(command, signal);
			if (command.type === "follow_up") assert.ok(agent.child.kill("SIGKILL"));
			return reply;
		};
		await service.respond({ type: "extension_ui_response", id: requestId, confirmed: false }, id);
		return ids;
	}
	const blocked = Promise.withResolvers<void>();
	if (phase === "consumed" || phase === "host-only") {
		userQueue.storage.save = async items => {
			if (!items.some(item => item.id === ids[1])) {
				blocked.resolve();
				return stall();
			}
			return save(items);
		};
	}
	if (phase !== "held") {
		waiting = true;
		await service.respond({ type: "extension_ui_response", id: requestId, confirmed: false }, id);
		await popped.promise;
		if (phase === "dequeued") {
			await waitForMarker();
			await userQueue.flush();
		} else {
			await blocked.promise;
			await waitForModel();
		}
	}
	return ids;
}

async function stageFirstMessage() {
	if (phase === "before-ack" || phase.startsWith("tail-")) {
		// Pi accepted the RPC, but the desktop has not received its started reply.
		const request = agent.request.bind(agent);
		const blocked = Promise.withResolvers<void>();
		agent.request = async (command, signal) => {
			const reply = await request(command, signal);
			if (command.type === "prompt") {
				blocked.resolve();
				return stall();
			}
			return reply;
		};
		const sending = service.sendComposerPrompt(id, draft, undefined, "first");
		await Promise.race([blocked.promise, sending.then(() => assert.fail("started ack escaped barrier"))]);
		if (phase === "tail-truncated") await waitForMarker();
		else await waitForModel();
		return [];
	}
	assert.equal((await service.sendComposerPrompt(id, draft, undefined, "first")).disposition, "started");
	if (phase === "started" || phase === "engine-only") await waitForMarker();
	else await waitForModel();
	return [];
}

if (phase.startsWith("engine-")) {
	const exit = once(agent.child, "exit");
	const count = phase === "engine-native" ? 2 : 1;
	if (phase === "engine-input") {
		const send = service.sendComposerPrompt(id, draft, undefined, "first");
		await Promise.race([waitForMarker(), send.then(() => assert.fail("input escaped barrier"))]);
		assert.ok(agent.child.kill("SIGKILL"));
		await assert.rejects(send, /尚未确认/);
		// This check must work without reopening the session or guessing by text.
		assert.equal(await service.promptStatus(id, "first"), "queued");
		assert.equal(await service.promptStatus(id, "other"), "absent");
	} else if (count === 1) {
		await stageFirstMessage();
		assert.ok(agent.child.kill("SIGKILL"));
	} else await stageQueue();
	assert.deepEqual(await exit, [null, "SIGKILL"]);
	await runtime.settling;
	const stopped = await service.snapshot();
	assert.equal(stopped.engineStatus, "error");
	assert.deepEqual(stopped.queuedMessages, Array(count).fill(draft.text));
	const groups = stopped.queuedPromptGroups?.items;
	const items = [...(groups?.steering ?? []), ...(groups?.followUp ?? [])];
	assert.equal(items.length, count);
	assert.ok(items.every(item => item?.paused));
	assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, Array(count).fill(draft));
	assert.deepEqual((await service.snapshot()).queuedMessages, []);
	await service.close();
	process.send!({ id, engine: agent.child.pid });
} else {
	const direct = phase.startsWith("tail-") || ["started", "before-ack", "streaming"].includes(phase);
	const ids = direct ? await stageFirstMessage() : await stageQueue();
	process.send!({ id, ids, engine: agent.child.pid });
}
