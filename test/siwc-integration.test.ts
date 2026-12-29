import assert from "node:assert/strict";
import { chmod, cp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { DesktopService } from "../src/backend.ts";
import { CHATGPT_PROVIDER } from "../src/chatgpt-types.ts";
import { SiwcAuth } from "../src/siwc-auth.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";
import { createSiwcMock } from "./fixtures/siwc-auth-mock.ts";

test("direct subscription rechecks the catalog after restart, not on every send", { timeout: 90000 }, async t => {
	const fixture = await createCoreFixture();
	const mock = createSiwcMock();
	let catalogs = 0, calls = 0;
	const create = () => new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root }, initialProject: fixture.project,
		planAuth: new SiwcAuth({
			dataDir: fixture.dataDir, openExternal: mock.openExternal,
			encrypt: s => Buffer.from(s).reverse(), decrypt: b => Buffer.from(b).reverse().toString(),
			fetch: async (url, opts) => {
				if (String(url).endsWith("/models")) catalogs++;
				return mock.fetch(url, opts);
			},
		}),
		planFetch: async (url, opts) => {
			assert.equal(String(url), "https://api.openai.com/v1/responses");
			assert.equal(new Headers(opts?.headers).get("authorization"), "Bearer mock-access-1");
			calls++;
			if (calls === 2) return Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded" } }, { status: 429 });
			const response = { status: "completed", model: "gpt-6.3-astra", usage: { input_tokens: 25, output_tokens: 8 },
				output: [{ type: "message", content: [{ type: "output_text", text: "DIRECT_RESUMED" }] }] };
			return new Response("data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n",
				{ headers: { "Content-Type": "text/event-stream" } });
		},
	});
	let service = create();
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	await service.initialize();
	const settings = { permission: "ask", theme: "light", chatgptTransport: "direct" } as const;
	assert.equal((await service.chatgptStatus(true)).state, "ready");
	const saved = await service.saveSettings({ ...settings, chatgptModel: "gpt-6.3-astra" });
	assert.equal(saved.state?.model?.provider, CHATGPT_PROVIDER, saved.engineError);
	assert.doesNotMatch(JSON.stringify(saved), /mock-access|mock-refresh|oaiapp_fixture/);
	assert.equal(catalogs, 1);
	await service.close();
	service = create();
	assert.equal((await service.initialize()).state?.model?.provider, CHATGPT_PROVIDER);
	assert.match(JSON.stringify(await service.askBtw("hello")), /DIRECT_RESUMED/);
	assert.equal((await service.chatgptStatus()).state, "ready");
	assert.equal(catalogs, 2);
	assert.equal(calls, 1);
	const question = async () => service.askBtw("check").catch(() => undefined);
	await question();
	assert.equal((await service.chatgptStatus()).blocked, true);
	await question();
	assert.equal(calls, 2);
	assert.equal((await service.chatgptStatus(false, true)).blocked, undefined);
	assert.match(JSON.stringify(await question()), /DIRECT_RESUMED/);
	assert.equal(calls, 3);
	await service.saveSettings({ ...settings, chatgptModel: null });
	assert.equal(mock.revocations.length, 1);
	assert.equal((await service.chatgptStatus(true)).state, "ready");
	assert.equal(mock.logins[1].searchParams.get("client_id"), mock.settings.clientId);
});

test("removing a pending Pi grant preserves a saved Codex connection", { timeout: 90000 }, async t => {
	const fixture = await createCoreFixture();
	const mock = createSiwcMock();
	const executable = join(fixture.root, "codex.mjs");
	await cp(resolve(import.meta.dirname, "fixtures/chatgpt-codex.mjs"), executable);
	await chmod(executable, 0o755);
	const service = new DesktopService({
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(import.meta.dirname, "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root, CODEX_HOME: fixture.root }, initialProject: fixture.project,
		planAuth: new SiwcAuth({ dataDir: fixture.dataDir, ...mock,
			encrypt: s => Buffer.from(s).reverse(), decrypt: b => Buffer.from(b).reverse().toString() }),
	});
	t.after(async () => { try { await service.close(); } finally { await fixture.cleanup(); } });
	await service.initialize();
	await service.configureExternal({ id: "codex", executable, enabled: true });
	const settings = { permission: "ask", theme: "light" } as const;
	assert.equal((await service.chatgptStatus(true, true, "codex")).state, "ready");
	const before = await service.saveSettings({ ...settings, chatgptModel: "gpt-fixture", chatgptTransport: "codex" });
	assert.equal((await service.chatgptStatus(true, true, "direct")).state, "ready");
	const after = await service.saveSettings({ ...settings, chatgptModel: null, chatgptTransport: "direct" });
	assert.equal(mock.revocations.length, 1);
	assert.deepEqual(after.settings.chatgpt, before.settings.chatgpt);
	assert.deepEqual(after.settings.defaultModel, before.settings.defaultModel);
	assert.equal((await service.chatgptStatus()).state, "ready");
});

test("long direct previews cross 10,000 frames without granting another tool session inference", async t => {
	const { ToolHostServer } = await import("../src/tool-host-server.ts");
	const { postLoopbackNdjson } = await import("../src/loopback-request.ts");
	const server = new ToolHostServer({ handle: async () => assert.fail() });
	t.after(() => server.close());
	const env: NodeJS.ProcessEnv = {};
	const release = await server.bindPermit(env, "chat", async () => undefined);
	const origin = env.PI_DESKTOP_PERMIT_URL!;
	const token = env.PI_DESKTOP_PERMIT_TOKEN!;
	server.bindPlan(env, async (_body, _permit, _signal, emit) => {
		for (let i = 0; i < 10001; i++) emit("字");
		return { reply: { text: "字".repeat(10001), calls: [] } };
	});
	const other = server.register("chat");
	assert.equal((await postLoopbackNdjson(origin, "/plan-response", other.token, {})).status, 403);
	let preview = "";
	assert.equal((await postLoopbackNdjson(origin, "/plan-response", token, {}, text => { preview += text; })).status, 200);
	release();
	assert.equal((await postLoopbackNdjson(origin, "/plan-response", token, {})).status, 401);
	assert.equal(preview.length, 10001);
});

test("plan traffic uses the configured proxy without exposing the token in the CONNECT request", async t => {
	const { createServer } = await import("node:http");
	const server = createServer();
	let tunnel = "", headers = "";
	server.on("connect", (req, socket) => {
		tunnel = req.url ?? "";
		headers = JSON.stringify(req.headers);
		socket.end("HTTP/1.1 403 Blocked\r\nConnection: close\r\n\r\n");
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const fixture = await createCoreFixture();
	const service = new DesktopService({ dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		env: { ...fixture.env, HOME: fixture.root }, initialProject: fixture.project });
	t.after(async () => { server.close(); try { await service.close(); } finally { await fixture.cleanup(); } });
	await service.initialize();
	await service.saveSettings({ permission:"ask", theme:"light", proxy: "http://127.0.0.1:" + address.port, noProxy: "localhost" });
	await assert.rejects(service.planNetwork("https://fixture.invalid/v1/models",
		{ headers: { Authorization: "Bearer mock-private" }, signal: AbortSignal.timeout(5000) }));
	assert.equal(tunnel, "fixture.invalid:443");
	assert.doesNotMatch(headers, /mock-private/);
});

test("native extension is single-use, bound to its request and owning permit, and revoked on shutdown", async t => {
	const { ToolHostServer } = await import("../src/tool-host-server.ts");
	const { postLoopbackJson } = await import("../src/loopback-request.ts");
	const server = new ToolHostServer({ handle: async () => assert.fail() });
	t.after(() => server.close());
	const env: NodeJS.ProcessEnv = {};
	const release = await server.bindPermit(env, "owned", async () => undefined);
	const origin = env.PI_DESKTOP_PERMIT_URL!;
	const token = env.PI_DESKTOP_PERMIT_TOKEN!;
	const id = "sub:10000000-1000-4000-a000-000000000023";
	const other = server.register("owned");
	const post = (key: string, value: string) => postLoopbackJson(origin, "/subscription-wait", key, { id: value });
	assert.equal((await post(other.token, id)).status, 403);
	assert.equal((await post(token, "unknown")).status, 409);
	const first = post(token, id);
	await post(token, "barrier");
	assert.equal(server.extendPlan("other", id), false);
	assert.equal(server.extendPlan("owned", id.slice(0,-1) + "4"), false);
	assert.equal(server.extendPlan("owned", id), true);
	assert.equal((await first).status, 200);
	assert.equal(server.extendPlan("owned", id), false);
	const closed = assert.rejects(post(token, id));
	await post(token, "barrier");
	release();
	await closed;
	assert.equal(server.extendPlan("owned", id), false);
});
