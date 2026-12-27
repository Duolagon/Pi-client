import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const source = fileURLToPath(new URL("../src", import.meta.url));

// SIGKILL cannot reliably interrupt one specific write syscall. Cut the
// isolated session at the two byte boundaries Pi's JSONL reader distinguishes.
async function cutSessionTail(dataDir: string, id: string, incomplete: boolean) {
	const dir = join(dataDir, "sessions");
	const file = (await readdir(dir)).find(name => name.endsWith("_" + id + ".jsonl"));
	assert.ok(file);
	const path = join(dir, file);
	const content = await readFile(path, "utf8");
	const key = content.indexOf('"desktopDeliveryId"');
	assert.ok(key >= 0);
	const end = content.indexOf("\n", key);
	assert.ok(end > key);
	const entry = JSON.parse(content.slice(content.lastIndexOf("\n", key) + 1, end));
	assert.equal(entry.message.role, "user");
	const value = content.indexOf(entry.message.desktopDeliveryId, key);
	assert.ok(value > key && value + 12 < end);
	const cut = incomplete ? value + 12 : end;
	await truncate(path, Buffer.byteLength(content.slice(0, cut)));
}

for (const phase of [
	"started", "before-ack", "streaming", "held-before-ack", "held",
	"dequeued", "consumed", "host-only", "engine-only", "engine-input", "engine-native", "tail-valid", "tail-truncated",
]) {
	test(`SIGKILL at ${phase} recovers exactly the unconsumed drafts across two starts`, {
		timeout: 45000, skip: process.platform === "win32" && "requires POSIX process groups",
	}, async t => {
		const engineOnly = phase.startsWith("engine-");
		const direct = phase.startsWith("tail-") || ["started", "before-ack", "streaming", "engine-only", "engine-input"].includes(phase);
		const consumed = ["consumed", "before-ack", "streaming", "host-only", "tail-valid"].includes(phase);
		const text = "SIGKILL " + (direct ? "slow-stream" : "follow-up");
		const draft = { text, attachments: [{ name: "note.txt", text: "fixture contents" }] };
		const fixture = await createCoreFixture();
		const log = join(fixture.root, "calls.log");
		await writeFile(log, "");
		const env = { ...fixture.env, HOME: fixture.root, PI_DESKTOP_TEST_LLM_LOG: log };
		const host = fork(new URL("./fixtures/composer-crash-worker.ts", import.meta.url),
			[phase, fixture.project, fixture.entry, JSON.stringify(draft)], { env, detached: true, execArgv: [] });
		const exited = once(host, "exit");
		// The detached worker is its own group leader. Kill only that disposable host
		// and the Pi engine it spawned. No graceful close, abort or shutdown flush.
		let waitingForOrphan = false;
		const kill = () => {
			if (!host.pid || !waitingForOrphan && (host.exitCode !== null || host.signalCode !== null)) return;
			try { process.kill(-host.pid, "SIGKILL"); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
		};
		t.after(async () => {
			kill();
			await exited;
			await fixture.cleanup();
		});
		const [{ id, ids, engine }] = await Promise.race([
			once(host, "message", { signal: t.signal }),
			exited.then(([code, signal]) => { throw new Error(`host exited before crash point: ${code} ${signal}`); }),
		]);
		assert.ok(Number.isInteger(engine) && engine > 1 && engine !== host.pid);
		if (engineOnly) {
			// The worker already withdrew the draft with Pi dead and the host still up.
			assert.deepEqual(await exited, [0, null]);
		} else {
			if (phase === "host-only") {
				waitingForOrphan = true;
				assert.ok(host.kill("SIGKILL"));
			} else kill();
			assert.deepEqual(await exited, [null, "SIGKILL"]);
		}
		await rm(join(fixture.agentDir, "extensions", "barrier.js"), { force: true });
		if (phase.startsWith("tail-")) await cutSessionTail(fixture.dataDir, id, phase === "tail-truncated");
		const expected = engineOnly ? 0 : (direct ? 1 : 2) - Number(consumed);
		for (let attempt = 0; attempt < 2; attempt++) {
			const service = new DesktopService({
				dataDir: fixture.dataDir, entry: fixture.entry, initialProject: fixture.project, env, executable: process.execPath,
				permissionExtension: join(source, "permission-extension.ts"),
				navigationExtension: join(source, "session-navigation-extension.ts"),
				toolControlExtension: join(source, "tool-control-extension.ts"),
			});
			try {
				const snapshot = await service.initialize();
				assert.equal(snapshot.active?.id, id);
				assert.equal(snapshot.engineStatus, "ready");
				if (waitingForOrphan) {
					// No sleep between killing the host and opening its successor.
					assert.throws(() => process.kill(engine, 0), { code: "ESRCH" });
					waitingForOrphan = false;
				}
				const groups = snapshot.queuedPromptGroups?.items;
				const items = [...(groups?.steering ?? []), ...(groups?.followUp ?? [])];
				assert.equal(items.length, expected);
				if (!direct && !engineOnly) {
					const order = phase === "held-before-ack" ? ids : [ids[1], ids[0]];
					assert.deepEqual(items.map(item => item!.id), consumed ? [ids[0]] : order);
				}
				assert.ok(items.every(item => item?.paused));
				assert.equal(snapshot.state?.pendingMessageCount, expected);
				const users = snapshot.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes(text));
				assert.equal(users.length, Number(consumed));
				assert.doesNotMatch(JSON.stringify(users), /pi-desktop-delivery:/);
				const disposition = direct && phase !== "engine-input" ? "started" : "queued";
				for (const key of direct ? ["first"] : ["first", "second"]) {
					assert.equal(await service.promptStatus(id, key), disposition);
					const result = await service.sendComposerPrompt(id, draft, direct ? undefined : "followUp", key);
					assert.equal(result.disposition, disposition);
				}
				const retried = await service.snapshot();
				assert.ok(!retried.turn?.active);
				assert.deepEqual(retried.queuedMessages, Array(expected).fill(text));
				if (attempt) assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, Array(expected).fill(draft));
			} finally {
				await service.close();
			}
		}
		const calls = await readFile(log, "utf8");
		assert.doesNotMatch(calls, /pi-desktop-delivery:/);
		assert.equal(calls.split("\n").filter(line => line.includes(text)).length, Number(consumed));
	});
}
