import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DesktopService, type ServiceOptions } from "../src/backend.ts";
import type { DesktopEvent, Message, Snapshot } from "../src/shared.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

async function setup(trashItem?: ServiceOptions["trashItem"]) {
	const fixture = await createCoreFixture();
	const options: ServiceOptions = {
		trashItem,
		dataDir: fixture.dataDir,
		executable: process.execPath,
		entry: fixture.entry,
		permissionExtension: join(source, "permission-extension.ts"),
		navigationExtension: join(source, "session-navigation-extension.ts"),
		historyEntry: join(source, "session-history-entry.ts"),
		env: fixture.env,
		initialProject: fixture.project,
	};
	const service = new DesktopService(options);
	const events: DesktopEvent[] = [];
	service.subscribe((event) => events.push(event));
	const initial = await service.initialize();
	assert.equal(initial.engineStatus, "ready", initial.engineError);
	assert.ok(initial.active);
	return { fixture, options, service, events, id: initial.active.id };
}

async function until(check: () => boolean, label: string): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < 15000) {
		if (check()) return;
		await delay(10);
	}
	assert.fail(`Timed out waiting for ${label}`);
}

async function prompt(service: DesktopService, events: DesktopEvent[], id: string, message: string): Promise<void> {
	const mark = events.length;
	await service.command({ type: "prompt", message }, id);
	await until(
		() => events.slice(mark).some((packet) => packet.conversationId === id && packet.event.type === "agent_settled"),
		"prompt settlement",
	);
}

function text(message: Message): string {
	if (!("content" in message)) return "";
	return typeof message.content === "string"
		? message.content
		: message.content
				.filter((part) => part.type === "text")
				.map((part) => part.text)
				.join("");
}

function users(snapshot: Snapshot): string[] {
	return snapshot.messages.filter((message) => message.role === "user").map(text);
}

test("closing a streaming continuation preserves its selected branch after restart", { timeout: 45000 }, async () => {
	const data = await setup();
	let current = data.service;
	try {
		await prompt(current, data.events, data.id, "retained branch prefix");
		await prompt(current, data.events, data.id, "abandoned branch tail");
		const before = await current.sessionEntries({ conversationId: data.id });
		const target = before.entries.find(
			(entry) =>
				entry.type === "message" &&
				entry.message.role === "user" &&
				text(entry.message) === "abandoned branch tail",
		);
		assert.ok(target);
		const navigated = await current.navigateSession({ conversationId: data.id, targetId: target.id });
		const mark = data.events.length;
		await current.command({ type: "prompt", message: "slow-stream interrupted continuation" }, data.id);
		await until(
			() =>
				data.events
					.slice(mark)
					.some((packet) => packet.conversationId === data.id && packet.event.type === "message_update"),
			"partial response",
		);
		await current.close();
		current = new DesktopService({ ...data.options, initialProject: undefined });
		const restarted = await current.initialize();
		assert.equal(restarted.engineStatus, "ready", restarted.engineError);
		assert.deepEqual(users(restarted), ["retained branch prefix", "slow-stream interrupted continuation"]);
		const restored = await current.sessionEntries({ conversationId: data.id });
		assert.notEqual(restored.leafId, navigated.leafId);
		assert.ok(restored.entries.some((entry) => entry.id === target.id));
	} finally {
		await current.close();
		await data.fixture.cleanup();
	}
});

for (const cancelled of [false, true]) {
	test(
		`before-fork parent rename remains on the parent when replacement is ${cancelled ? "cancelled" : "successful"}`,
		{ timeout: 45000 },
		async () => {
			const data = await setup();
			try {
				await prompt(data.service, data.events, data.id, "parent hook fixture context");
				const parent = structuredClone((await data.service.snapshot()).active!);
				assert.ok(parent.sessionFile);
				await writeFile(
					join(data.fixture.agentDir, "extensions", "parent-name.js"),
					`export default function(pi) { pi.on("session_before_fork", () => { pi.setSessionName("parent renamed by hook"); return { cancel: ${cancelled} }; }); }`,
				);
				await data.service.saveSettings({ permission: "auto", theme: "light", agentDir: data.fixture.agentDir });
				const result = await data.service.cloneSession({ conversationId: data.id, title: "explicit child title" });
				assert.equal(result.cancelled, cancelled);
				assert.equal(
					result.snapshot.conversations.find((conversation) => conversation.id === data.id)?.title,
					"parent renamed by hook",
				);
				const records = (await readFile(parent.sessionFile, "utf8"))
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line) as { type: string; name?: string });
				assert.equal(
					records.filter((entry) => entry.type === "session_info").at(-1)?.name,
					"parent renamed by hook",
				);
				if (cancelled) {
					assert.equal(result.conversation, undefined);
					assert.equal(result.snapshot.active?.id, data.id);
					assert.equal(result.snapshot.conversations.length, 1);
				} else {
					assert.ok(result.conversation);
					assert.notEqual(result.conversation.id, data.id);
					assert.equal(result.conversation.title, "explicit child title");
					assert.equal(result.snapshot.state?.sessionId, result.conversation.id);
					const original = await data.service.selectConversation(data.id);
					assert.equal(original.engineStatus, "ready", original.engineError);
					assert.equal(original.active?.title, "parent renamed by hook");
					assert.equal(original.state?.sessionId, data.id);
				}
			} finally {
				await data.service.close();
				await data.fixture.cleanup();
			}
		},
	);
}

test(
	"renaming and configuring an empty conversation survives restart before its first message",
	{ timeout: 45000 },
	async () => {
		const data = await setup();
		let current = data.service;
		try {
			await current.renameConversation(data.id, "renamed empty conversation");
			await current.command({ type: "set_model", provider: "desktop-test", modelId: "desktop-test-2" }, data.id);
			await current.close();
			current = new DesktopService({ ...data.options, initialProject: undefined });
			const restarted = await current.initialize();
			assert.equal(restarted.engineStatus, "ready", restarted.engineError);
			assert.equal(restarted.active?.id, data.id);
			assert.equal(restarted.active.title, "renamed empty conversation");
			assert.equal(restarted.state?.model?.id, "desktop-test-2");
			assert.deepEqual(restarted.messages, []);
			const events: DesktopEvent[] = [];
			current.subscribe((event) => events.push(event));
			await prompt(current, events, data.id, "first message after empty restart");
			assert.deepEqual(users(await current.snapshot()), ["first message after empty restart"]);
		} finally {
			await current.close();
			await data.fixture.cleanup();
		}
	},
);

test("removing conversations keeps one active and survives restart", { timeout: 45000 }, async () => {
	const data = await setup();
	let current = data.service;
	try {
		const second = await current.newConversation();
		const secondId = second.active!.id;
		assert.notEqual(secondId, data.id);
		const afterInactive = await current.removeConversation(data.id);
		assert.equal(afterInactive.active?.id, secondId);
		assert.deepEqual(afterInactive.conversations.map((item) => item.id), [secondId]);
		const afterActive = await current.removeConversation(secondId);
		assert.equal(afterActive.conversations.length, 1);
		assert.ok(afterActive.active);
		assert.notEqual(afterActive.active.id, secondId);
		await assert.rejects(current.removeConversation(secondId), /会话不存在/);
		const keptId = afterActive.active.id;
		await current.close();
		current = new DesktopService({ ...data.options, initialProject: undefined });
		const restarted = await current.initialize();
		assert.deepEqual(restarted.conversations.map((item) => item.id), [keptId]);
	} finally {
		await current.close();
		await data.fixture.cleanup();
	}
});

test("batch removal validates IDs, skips stale selections, and activates one remaining chat", { timeout: 45000 }, async () => {
	const data = await setup();
	let current = data.service;
	try {
		const archived = (await current.newConversation()).active!.id;
		const active = (await current.newConversation()).active!.id;
		await current.updateConversationMeta(archived, { archived: true });
		await assert.rejects(current.removeConversations([data.id, ""]), /请选择/);
		await assert.rejects(current.removeConversations([]), /请选择/);
		await assert.rejects(current.removeConversation(""), /无效/);
		const partial = await current.removeConversations([data.id, "missing", data.id]);
		assert.deepEqual(partial.removed, [data.id]);
		assert.equal(partial.skipped[0].id, "missing");
		assert.equal(partial.snapshot.active?.id, active);
		const next = await current.newConversation();
		const result = await current.removeConversations([next.active!.id, active]);
		assert.equal(result.removed.length, 2);
		assert.deepEqual(result.skipped, []);
		const replacement = result.snapshot.active!;
		assert.ok(![active, archived, next.active!.id].includes(replacement.id));
		assert.equal(result.snapshot.conversations.length, 2);
		await current.close();
		current = new DesktopService({ ...data.options, initialProject: undefined });
		const restored = await current.initialize();
		assert.equal(restored.active?.id, replacement.id);
		assert.deepEqual(restored.conversations.map(c => c.id).sort(), [replacement.id, archived].sort());
	} finally {
		await current.close();
		await data.fixture.cleanup();
	}
});

test("batch removal keeps a chat when Trash refuses its session file", { timeout: 45000 }, async () => {
	const data = await setup(async () => { throw new Error("Trash unavailable"); });
	try {
		await prompt(data.service, data.events, data.id, "keep this history");
		const other = (await data.service.newConversation()).active!.id;
		await data.service.selectConversation(data.id);
		const result = await data.service.removeConversations([data.id, other]);
		assert.deepEqual(result.removed, [other]);
		assert.deepEqual(result.skipped, [{ id: data.id, reason: "Trash unavailable" }]);
		assert.equal(result.snapshot.active?.id, data.id);
		assert.equal(result.snapshot.engineStatus, "ready");
		assert.deepEqual(users(result.snapshot), ["keep this history"]);
	} finally {
		await data.service.close();
		await data.fixture.cleanup();
	}
});

test("a shared session file reaches Trash once, only after its final reference is removed", { timeout: 45000 }, async () => {
	const data = await setup();
	let current = data.service;
	try {
		await prompt(current, data.events, data.id, "shared history");
		const session = (await current.snapshot()).active!.sessionFile!;
		assert.ok(session);
		const other = (await current.newConversation()).active!.id;
		await current.newConversation();
		await current.close();
		// Model a second history entry referencing the same native Pi session.
		const path = join(data.fixture.dataDir, "desktop.json");
		const saved = JSON.parse(await readFile(path, "utf8"));
		saved.conversations.find((item: { id: string }) => item.id === other).sessionFile = session;
		await writeFile(path, JSON.stringify(saved));
		current = new DesktopService({ ...data.options, initialProject: undefined });
		await current.initialize();
		const contents = await readFile(session, "utf8");
		assert.deepEqual((await current.removeConversations([data.id])).removed, [data.id]);
		assert.equal(await readFile(session, "utf8"), contents);
		assert.deepEqual((await current.removeConversations([other, other])).removed, [other]);
		await assert.rejects(readFile(session), { code: "ENOENT" });
		const trash = join(data.fixture.dataDir, "trash");
		const copies = (await readdir(trash)).filter(file => file.endsWith(basename(session)));
		assert.equal(copies.length, 1);
		assert.equal(await readFile(join(trash, copies[0]), "utf8"), contents);
	} finally {
		await current.close();
		await data.fixture.cleanup();
	}
});

test("conversation metadata masks credentials on rename, search and loading an older profile without changing the prompt", { timeout: 45000 }, async () => {
	const data = await setup();
	let service = data.service;
	try {
		const raw = "登录 密码 DEMO123";
		await prompt(service, data.events, data.id, raw);
		const active = await service.snapshot();
		assert.deepEqual(users(active), [raw]);
		assert.doesNotMatch(active.active!.title, /DEMO123/);
		const search = await service.searchConversations("登录");
		assert.ok(search.matches.some(row => row.conversationId === data.id));
		assert.doesNotMatch(JSON.stringify(search.matches), /DEMO123/);
		const renamed = await service.renameConversation(data.id, "部署 密码：DEMO456");
		assert.doesNotMatch(renamed.active!.title, /DEMO456/);
		assert.doesNotMatch(JSON.stringify(data.events.filter(p => p.event.type === "session_info_changed")), /DEMO/);
		await service.close();
		const file = join(data.fixture.dataDir, "desktop.json");
		const stored = JSON.parse(await readFile(file, "utf8"));
		const row = stored.conversations.find((item: { id: string }) => item.id === data.id);
		assert.doesNotMatch(row.title, /DEMO/);
		row.title = "登陆到192.0.2.1 ll 246813579";
		await writeFile(file, JSON.stringify(stored));
		service = new DesktopService({ ...data.options, initialProject: undefined });
		const restored = await service.initialize();
		assert.equal(restored.active?.id, data.id);
		assert.doesNotMatch(restored.active!.title, /192\.0|24681/);
		assert.doesNotMatch(JSON.stringify(restored.conversations), /192\.0\.2\.1|246813579/);
		assert.deepEqual(users(restored), [raw]);
	} finally {
		await service.close();
		await data.fixture.cleanup();
	}
});
