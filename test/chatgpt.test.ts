import assert from "node:assert/strict";
import { chmod, cp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { DesktopService } from "../src/backend.ts";
import { subscriptionEnvironment } from "../src/chatgpt-account.ts";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

async function prompt(service: DesktopService, message: string) {
	const { promise, resolve } = Promise.withResolvers<void>();
	const unsubscribe = service.subscribe(({ event }) => { if (event.type === "agent_settled") resolve(); });
	const signal = AbortSignal.timeout(20000);
	signal.addEventListener("abort", () => resolve(), { once: true });
	try {
		await service.command({ type: "prompt", message });
		await promise;
		signal.throwIfAborted();
		return (await service.snapshot()).messages.at(-1);
	} finally { unsubscribe(); }
}

test("ordinary ChatGPT subscription uses Pi tools, survives restart and never falls back to API", { timeout: 90000 }, async t => {
	const fixture = await createCoreFixture();
	const executable = join(fixture.root, "codex.mjs");
	await cp(resolve(import.meta.dirname, "fixtures/chatgpt-codex.mjs"), executable);
	await chmod(executable, 0o755);
	const create = () => new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root }, initialProject: fixture.project,
	});
	let service = create();
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	await service.initialize();
	await service.configureExternal({ id: "codex", executable, enabled: true });
	assert.equal((await service.chatgptStatus()).state, "apiKey");
	const settings = { permission: "ask", theme: "light", chatgptModel: "gpt-fixture" } as const;
	await assert.rejects(service.saveSettings(settings), /订阅登录/);
	const status = await service.chatgptStatus(true);
	assert.equal(status.state, "ready");
	assert.doesNotMatch(JSON.stringify(status), /private/);
	assert.deepEqual(status.models, [
		{ id: "gpt-fixture", efforts: ["high"], contextSource: "catalog", contextWindow: 272000 },
		{ id: "gpt-fixture-2", efforts: [], contextSource: "catalog", contextWindow: 500000, effectiveContextWindowPercent: 95, maxContextWindow: 872000 },
	]);
	const reset = status.limits?.[0]?.resetsAt;
	assert.ok(reset && reset > Date.now() + 5 * 86400000 && reset <= Date.now() + 6 * 86400000);
	assert.deepEqual(status.limits, [{ remaining: 76, minutes: 10080, resetsAt: reset }]);
	const api = { provider: "desktop-test", id: "desktop-test-1" };
	const saved = await service.saveSettings({ ...settings, fallbackModel: api, autoRoute: true, modelRouting: { explore: api } });
	assert.equal(saved.state?.model?.provider, CHATGPT_PROVIDER, saved.engineError);
	assert.deepEqual(saved.models.find(m => m.id === "gpt-fixture")?.thinkingLevels, ["high"]);
	assert.equal(saved.state?.model?.contextWindow, 272000);
	assert.equal(saved.models.find(m => m.id === "gpt-fixture-2")?.contextWindow, 475000);
	const read = await prompt(service, "查看 READ_SEED");
	assert.match(JSON.stringify(read), /SUB_READ_OK/);
	assert.ok(read?.role === "assistant");
	assert.equal(read.provider, CHATGPT_PROVIDER);
	assert.equal(read?.usage?.totalTokens, 45);
	assert.equal(read?.usage?.cost?.total, 0);
	assert.equal(await readFile(join(fixture.root, "quota-count"), "utf8"), "x");
	assert.equal((await service.snapshot()).modelUsage?.[0]?.tokens, 90);
	await service.close();
	service = create();
	assert.equal((await service.initialize()).state?.model?.provider, CHATGPT_PROVIDER);
	assert.equal((await service.snapshot()).state?.model?.contextWindow, 272000);
	assert.match(JSON.stringify(await service.askBtw("hello")), /SUB_REPLY_OK/);
	const policy = { provider: CHATGPT_PROVIDER, id: "gpt-fixture", rates: { input: 2, cacheRead: 0.2, output: 10 } };
	const configure = (rule: { usd?: number; tokens?: number }) =>
		service.saveSettings({ permission: "ask", theme: "light", modelBudgets: [{ ...policy, ...rule }] });
	const snapshot = await configure({ tokens: 135 });
	assert.equal(snapshot.modelUsage?.[0].tokens, 135);
	assert.equal(snapshot.modelUsage?.[0].equivalent, 0.000336);
	assert.equal(snapshot.modelUsage?.[0].cost, 0);
	assert.equal((await service.usageStats()).subscription?.tokens, 135);
	assert.equal(snapshot.latestTaskUsage?.tokens, 90);
	assert.equal(snapshot.latestTaskUsage?.equivalent, 0.000224);
	assert.equal((await service.usageStats()).calendar?.today.tokens, 135);
	assert.equal((await prompt(service, "past token limit"))?.stopReason, "aborted");
	await configure({ usd: 0.000336 });
	assert.equal((await prompt(service, "past dollar limit"))?.stopReason, "aborted");
	assert.equal(await readFile(join(fixture.root, "exec-count"), "utf8"), "xxx");
	await configure({});
	const exhausted = await prompt(service, "EXHAUSTED");
	assert.match(JSON.stringify(exhausted), /额度不足/);
	assert.doesNotMatch(JSON.stringify(exhausted), /private/);
	await writeFile(join(fixture.root, "login-mode"), "blocked");
	const warnings: string[] = [];
	service.subscribe(({event}) => {
		if (event.type === "extension_ui_request" && event.method === "notify") warnings.push(event.message);
	});
	await prompt(service, "no extra credits");
	assert.match(warnings.join(" "), /普通订阅额度不可用/);
	await writeFile(join(fixture.root, "login-mode"), "apiKey");
	await service.chatgptStatus(false, true);
	await prompt(service, "expired");
	assert.match(warnings.join(" "), /未检测到 ChatGPT 登录/);
	assert.equal(await readFile(join(fixture.root, "exec-count"), "utf8"), "xxxx");
	const off = await service.saveSettings({ ...settings, chatgptModel: null });
	assert.equal(off.models.some(m => m.provider === CHATGPT_PROVIDER), false);
});

test("subscription subprocesses inherit no API credentials or Pi internals", () => {
	const keep = { HOME: "/test", CODEX_HOME: "/codex", PATH: "/bin", HTTPS_PROXY: "http://localhost:8080" };
	assert.deepEqual(subscriptionEnvironment({ ...keep, OPENAI_API_KEY: "secret", CODEX_API_KEY: "secret",
		OPENAI_BASE_URL: "invalid", GH_TOKEN: "secret", PI_DESKTOP_HOST_TOKEN: "secret",
		NODE_OPTIONS: "invalid", LANGFUSE_SECRET_KEY: "secret" }), keep);
});

test("first connection needs no API provider and withdrawn subscription models cannot fall back on resume", { timeout: 60000 }, async t => {
	const fixture = await createCoreFixture();
	await rm(join(fixture.agentDir, "extensions"), { recursive: true });
	await rm(join(fixture.agentDir, "settings.json"));
	const executable = join(fixture.root, "codex.mjs");
	await cp(resolve(import.meta.dirname, "fixtures/chatgpt-codex.mjs"), executable);
	await chmod(executable, 0o755);
	const service = new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root }, initialProject: fixture.project,
	});
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	assert.equal((await service.initialize()).models.length, 0);
	await service.configureExternal({ id: "codex", executable, enabled: true });
	await writeFile(join(fixture.root, "login-mode"), "none");
	assert.equal((await service.chatgptStatus()).state, "login");
	await service.chatgptStatus(true);
	const settings = { permission: "ask", theme: "light", chatgptModel: "gpt-fixture" } as const;
	const start = await service.saveSettings(settings);
	const first = start.active!.id;
	assert.equal(start.state?.model?.provider, CHATGPT_PROVIDER);
	assert.match(JSON.stringify(await prompt(service, "first")), /SUB_REPLY_OK/);
	const second = await service.newConversation();
	assert.equal(second.state?.model?.provider, CHATGPT_PROVIDER);
	await writeFile(join(fixture.root, "login-mode"), "retired");
	await service.chatgptStatus(false, true);
	const updated = await service.saveSettings({ ...settings, chatgptModel: "gpt-fixture-2" });
	assert.deepEqual(updated.models.map(m => m.id), ["gpt-fixture-2"]);
	const resumed = await service.selectConversation(first);
	assert.equal(resumed.state?.model?.id, "gpt-fixture");
	assert.match(JSON.stringify(await prompt(service, "retired")), /aborted|重新选择订阅模型/);
	assert.equal(await readFile(join(fixture.root, "exec-count"), "utf8"), "x");
});

test("a legacy connection obtains the current CLI window on restart without logging in or polling quota", { timeout: 60000 }, async t => {
	const fixture = await createCoreFixture();
	const executable = join(fixture.root, "codex.mjs");
	const cli = await readFile(resolve(import.meta.dirname, "fixtures/chatgpt-codex.mjs"), "utf8");
	await writeFile(executable, cli.replace("contextWindow: 272000,", ""), { mode: 0o755 });
	const create = () => new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root }, initialProject: fixture.project,
	});
	let service = create();
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	await service.initialize();
	await service.configureExternal({ id: "codex", executable, enabled: true });
	await service.chatgptStatus(true);
	const before = await service.saveSettings({ permission: "ask", theme: "light", chatgptModel: "gpt-fixture" });
	assert.equal(before.state?.model?.contextWindow, 128000);
	await prompt(service, "resume with the same model");
	await service.close();
	await writeFile(join(fixture.root, "models_cache.json"), JSON.stringify({ models: [
		{ slug: "gpt-fixture", context_window: 272000, effective_context_window_percent: 95, max_context_window: 872000 },
	] }));
	service = create();
	const resumed = await service.initialize();
	assert.equal(resumed.state?.model?.provider, CHATGPT_PROVIDER);
	assert.equal(resumed.state?.model?.contextWindow, 258400);
	assert.equal(resumed.stats?.contextUsage?.contextWindow, 258400);
	assert.equal(await readFile(join(fixture.root, "quota-count"), "utf8"), "x");
	const base = { permission: "ask", theme: "light", chatgptModel: "gpt-fixture" } as const;
	for (const invalid of [0, -1, 872001, 1050000, 828400]) {
		await assert.rejects(service.saveSettings({ ...base, chatgptWindow: invalid }), /不支持所选上下文/);
	}
	const expanded = await service.saveSettings({ ...base, chatgptWindow: 872000 });
	assert.equal(expanded.state?.model?.contextWindow, 828400);
	assert.equal(expanded.models.find(m => m.id === "gpt-fixture-2")?.contextWindow, 475000);
	assert.match(JSON.stringify(await prompt(service, "test long window")), /SUB_REPLY_OK/);
	await service.close();
	service = create();
	const reboot = await service.initialize();
	assert.equal(reboot.state?.model?.contextWindow, 828400);
	assert.equal(reboot.settings.chatgpt?.models[0].windowOverride, 872000);
	assert.match(JSON.stringify(await prompt(service, "after reboot")), /SUB_REPLY_OK/);
	const medium = await service.saveSettings({ ...base, chatgptWindow: 500000 });
	assert.equal(medium.state?.model?.contextWindow, 475000);
	assert.match(JSON.stringify(await prompt(service, "medium")), /SUB_REPLY_OK/);
	const reset = await service.saveSettings({ ...base, chatgptWindow: null });
	assert.equal(reset.state?.model?.contextWindow, 258400);
	assert.match(JSON.stringify(await prompt(service, "default")), /SUB_REPLY_OK/);
	assert.deepEqual((await readFile(join(fixture.root, "window-args"), "utf8")).trim().split("\n"), [
		"gpt-fixture", "gpt-fixture model_context_window=872000", "gpt-fixture model_context_window=872000",
		"gpt-fixture model_context_window=500000", "gpt-fixture",
	]);
});
