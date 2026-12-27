import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const source = fileURLToPath(new URL("../src", import.meta.url));
const first = { text: "second in order", attachments: [{ name: "A", text: "first payload" }] };
const second = { text: "to be edited", attachments: [{ name: "B", text: "second payload" }] };
const edit = { ...second, text: "resend slow-stream" };
const merged = { text: edit.text + "\n\n" + first.text, attachments: [...edit.attachments, ...first.attachments] };

for (const phase of ["before-stop", "after-stop", "merged-start", "merged-consumed", "merged-rejected", "merged-lost-ack"]) {
	test(`SIGKILL during stop-and-send at ${phase} preserves edited order without replay`, {
		timeout: 45000, skip: process.platform === "win32" && "requires POSIX process groups",
	}, async t => {
		const fixture = await createCoreFixture();
		const log = join(fixture.root, "calls.log");
		await writeFile(log, "");
		const env = { ...fixture.env, HOME: fixture.root, PI_DESKTOP_TEST_LLM_LOG: log };
		const host = fork(new URL("./fixtures/composer-resend-worker.ts", import.meta.url),
			[phase, fixture.project, fixture.entry, JSON.stringify([first, second, edit])], { env, detached: true, execArgv: [] });
		const exited = once(host, "exit");
		const kill = () => {
			if (host.pid && host.exitCode === null && host.signalCode === null) process.kill(-host.pid, "SIGKILL");
		};
		t.after(async () => {
			kill();
			await exited;
			await fixture.cleanup();
		});
		const [{ id, ids, returnedDrafts }] = await Promise.race([
			once(host, "message", { signal: t.signal }),
			exited.then(([code, signal]) => { throw new Error(`host exited before crash point: ${code} ${signal}`); }),
		]);
		kill();
		assert.deepEqual(await exited, [null, "SIGKILL"]);
		await rm(join(fixture.agentDir, "extensions", "barrier.js"), { force: true });
		const consumed = phase === "merged-consumed" || phase === "merged-lost-ack";
		const recovered = consumed ? [] : phase === "merged-start" ? [merged] : [edit, first];
		const service = new DesktopService({
			dataDir: fixture.dataDir, entry: fixture.entry, initialProject: fixture.project, env, executable: process.execPath,
			permissionExtension: join(source, "permission-extension.ts"),
			navigationExtension: join(source, "session-navigation-extension.ts"),
			toolControlExtension: join(source, "tool-control-extension.ts"),
		});
		try {
			const snapshot = await service.initialize();
			assert.equal(snapshot.active?.id, id);
			assert.deepEqual(snapshot.queuedMessages, recovered.map(item => item.text));
			assert.deepEqual(returnedDrafts, [], "the renderer must not also restore a copy on failure");
			const groups = snapshot.queuedPromptGroups?.items;
			const items = [...(groups?.steering ?? []), ...(groups?.followUp ?? [])];
			assert.equal(items.length, recovered.length);
			assert.ok(items.every(item => item?.paused));
			if (recovered.length === 2) assert.deepEqual(items.map(item => item!.id), ids);
			const users = snapshot.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes(edit.text));
			assert.equal(users.length, Number(consumed));
			if (consumed) {
				assert.equal(users[0].role, "user");
				const content = JSON.stringify(users[0].content);
				for (const value of [first.text, "first payload", "second payload"]) assert.ok(content.includes(value));
				assert.ok(!content.includes(second.text));
			}
			for (const [key, draft] of [["first", first], ["second", second]] as const) {
				assert.equal((await service.sendComposerPrompt(id, draft, "followUp", key)).disposition, "queued");
			}
			assert.deepEqual((await service.actOnQueue(id, "withdraw")).drafts, recovered);
		} finally {
			await service.close();
		}
		const calls = (await readFile(log, "utf8")).split("\n").filter(line => line.includes(edit.text));
		assert.equal(calls.length, Number(consumed));
	});
}
