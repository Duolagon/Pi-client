import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import permissions from "../src/permission-extension.ts";
import { ToolHostServer } from "../src/tool-host-server.ts";

test("host commands require fresh explicit approval after hooks even in auto mode", async t => {
	const project = await realpath(await mkdtemp(join(tmpdir(), "pi-host-confirm-")));
	const path = join(project, "policy.json");
	const original = { ...process.env };
	let hookUpdate: Record<string, unknown> | undefined;
	const host = new ToolHostServer({
		handle: async () => ({}),
		handleHook: async () => ({ blocked: false, permissionDecision: "allow", updatedInput: hookUpdate }),
	});
	t.after(async () => {
		await host.close();
		for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
		Object.assign(process.env, original);
		await rm(project, { force: true, recursive: true });
	});
	await host.start();
	const { url, token } = host.register("host-approval");
	Object.assign(process.env, { PI_DESKTOP_HOST_URL: url, PI_DESKTOP_HOST_TOKEN: token, PI_DESKTOP_POLICY_FILE: path,
		PI_DESKTOP_SANDBOX_PROFILE: join(project, "test.sb"), PI_DESKTOP_HOST_APPROVAL: "1" });
	const policy = (extra = {}) => writeFile(path, JSON.stringify({ project, version: 1, mode: "auto", rules: [], disabledTools: [], sandbox: true, ...extra }));
	await policy();
	let settings = {};
	const load = () => {
		let handler!: (event: unknown, ctx: unknown) => Promise<{ block: boolean; reason: string } | undefined>;
		permissions({ getSettings: () => settings, registerTool() {}, registerProvider() {},
			on(name: string, fn: typeof handler) { if (name === "tool_call") handler = fn; } } as unknown as ExtensionAPI);
		return handler;
	};
	const calls: string[] = [];
	const bash = { command: "/usr/bin/printf demo", outside_sandbox_reason: "核对系统状态" };
	let confirm = async () => true;
	let handler = load();
	const invoke = (input: Record<string, unknown>, signal?: AbortSignal) =>
		handler({ toolName: "bash", toolCallId: "host-test", input }, { signal,
			ui: { confirm: async (title: string, body: string) => {
				assert.match(title, /沙箱外，仅本次/);
				assert.match(body, /核对系统状态/);
				assert.ok(body.includes(String(input.command)));
				calls.push(title);
				return confirm();
			} } });
	const plain = { command: bash.command };
	assert.equal(await invoke(plain), undefined);
	assert.match(plain.command, /^\/usr\/bin\/sandbox-exec/);
	assert.equal(calls.length, 0);
	const once = { ...bash };
	assert.equal(await invoke(once), undefined);
	assert.deepEqual(once, bash);
	confirm = async () => false;
	assert.equal((await invoke({ ...bash }))?.block, true);
	assert.equal(calls.length, 2);
	const controller = new AbortController();
	confirm = async () => { controller.abort(); return true; };
	assert.equal((await invoke({ ...bash }, controller.signal))?.block, true);
	confirm = async () => { await policy({ disabledTools: ["bash"] }); return true; };
	assert.equal((await invoke({ ...bash }))?.block, true);
	await policy();
	confirm = async () => true;
	const mutable = { ...bash, run_in_background: false };
	confirm = async () => { mutable.run_in_background = true; return true; };
	assert.equal((await invoke(mutable))?.block, true);
	confirm = async () => { settings = { shellCommandPrefix: "echo changed" }; return true; };
	assert.equal((await invoke({ ...bash }))?.block, true);
	settings = {};
	confirm = async () => true;
	const previous = calls.length;
	for (const change of [{ run_in_background: true }, { command: "foo\nbar" }, { outside_sandbox_reason: "  " },
		{ command: "echo \u202edemo" }]) assert.equal((await invoke({ ...bash, ...change }))?.block, true);
	for (const command of ["/bin/sleep 1 &", "/bin/ps; /bin/ps", "/bin/ps | head", "/bin/ps > log", "/bin/ps $(pwd)",
		"/bin/sh -c 'true'", "/bin/Sh -c true", "/usr/bin/NoHup /bin/ps", "/usr/bin/nohup /bin/ps", "ps -A", "/usr/bin/printf foo && true"])
		assert.equal((await invoke({ ...bash, command }))?.block, true, command);
	await policy({ dontAsk: true });
	assert.equal((await invoke({ ...bash }))?.block, true);
	await policy();
	settings = { shellCommandPrefix: "echo prefix" };
	assert.equal((await invoke({ ...bash }))?.block, true);
	settings = {};
	hookUpdate = { outside_sandbox_reason: "injected" };
	assert.equal((await invoke({ command: "/usr/bin/printf demo" }))?.block, true);
	hookUpdate = undefined;
	process.env.PI_DESKTOP_HOST_APPROVAL = "0";
	assert.equal((await invoke({ ...bash }))?.block, true);
	process.env.PI_DESKTOP_HOST_APPROVAL = "1";
	process.env.PI_DESKTOP_CHILD = "1";
	handler = load();
	assert.equal((await invoke({ ...bash }))?.block, true);
	assert.equal(calls.length, previous);
});
