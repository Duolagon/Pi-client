import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DesktopService } from "../src/backend.ts";
import { promptRole, reviewRoutes, ROUTER_PROVIDER } from "../src/model-routing.ts";
import { wrapDesktopWorkspaceContext } from "../src/file-references.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";
import { createTurnRouter } from "../src/turn-router.ts";
import { ReviewLedger } from "../src/review-usage.ts";
import type { ExtensionAPI, ExtensionContext, VirtualModelDefinition } from "@earendil-works/pi-coding-agent";

const first = { provider: "desktop-test", id: "desktop-test-1" };
const second = { provider: "desktop-test", id: "desktop-test-2" };
const review = { provider: "another", id: "reviewer" };
const models = [first, second, review];

test("only explicit single-role prompts are routed without an extra model request", () => {
	assert.equal(promptRole("查看入口在哪里？\n" + wrapDesktopWorkspaceContext("修复、设计")), "explore");
	assert.equal(promptRole("请给出登录流程的架构方案"), "plan");
	assert.equal(promptRole("Review the latest patch"), "review");
	assert.equal(promptRole("Review and fix this"), undefined);
	assert.equal(promptRole("查找并修改这个组件"), undefined);
	assert.equal(promptRole("/compact 请规划这个组件"), undefined);
	assert.equal(promptRole("继续\n\n[Hook Context]\naudit"), undefined);
});

test("quality stages keep explicit reviewer choices and ignore unavailable role models", () => {
	const settings = { autoRoute: true, modelRouting: { plan: second, review } };
	assert.deepEqual(reviewRoutes(settings, models, first), { blind: second, comparison: review, werewolf: review });
	assert.deepEqual(reviewRoutes(settings, [first, second], first), { blind: second, comparison: first, werewolf: second });
	assert.deepEqual(reviewRoutes({ ...settings, grailModel: first }, models, first), { blind: second, comparison: first, werewolf: review });
	assert.deepEqual(reviewRoutes({ ...settings, autoRoute: false }, models, first), { blind: first, comparison: first, werewolf: review });
});

test("a retry stays with its failed model and direct requests never inherit or update branch state", async () => {
	let virtual: VirtualModelDefinition | undefined;
	const router = createTurnRouter({
		getThinkingLevel: () => "high",
		registerVirtualModel: (definition: VirtualModelDefinition) => { virtual = definition; },
		unregisterVirtualModel: () => { virtual = undefined; },
	} as unknown as ExtensionAPI);
	const model = { ...second, input: ["text"], api: "openai-responses" };
	const ctx = {
		model: first, ui: { notify() {} },
		modelRegistry: {
			find: (provider: string) => provider === ROUTER_PROVIDER ? virtual : model,
			hasConfiguredAuth: () => true,
		},
	} as unknown as ExtensionContext;
	await router.activate({ plan: second }, "设计方案", true, ctx, async () => true);
	assert.equal(virtual, undefined, "never discard images to route to a text-only model");
	await router.activate({ plan: second }, "设计方案", false, ctx, async () => true);
	const selected = virtual as VirtualModelDefinition | undefined;
	assert.ok(selected);
	type Request = Parameters<VirtualModelDefinition["route"]>[0];
	const route = (reason: Request["reason"], extra = {}) => selected.route({ messages: [], reason, thinkingLevel: "high", ...extra } as Request);
	const initial = await route("user");
	assert.deepEqual(initial.state, { role: "plan", ...second });
	const previous = { model: first, thinkingLevel: "low" };
	const failed = { model, thinkingLevel: "medium" };
	const retry = await route("retry", { previous, failed, state: initial.state });
	assert.equal(retry.thinkingLevel, "medium");
	assert.equal(retry.model.id, second.id);
	assert.equal(retry.state, initial.state);
	const direct = await route("direct", { previous, failed, state: initial.state });
	assert.equal(direct.state, undefined);
	assert.equal(direct.thinkingLevel, "high");
	assert.equal(direct.model.id, second.id);
	assert.equal(router.physical(selected as ExtensionContext["model"])?.id, second.id);
	router.clear();
	assert.equal(virtual, undefined);
});

test("a blind-stage cancellation stores a single receipt even across ledger archival", () => {
	const usage = { input: 100, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.25, messages: 1 };
	const total = { id: "cancelled", at: Date.now(), model: "judge/review", usage, blindCharge: { model: "plan/blind", usage } };
	const ledger = new ReviewLedger([], { archivedUsage: [total] });
	const restored = new ReviewLedger([], { archivedUsage: ledger.archive([]) });
	assert.deepEqual(restored.records("grail").map(r => [r.model, r.cost]), [["plan/blind", 0.25]]);
	assert.equal(restored.spentUsd, 0.25);
	assert.equal(restored.tokens.total, 101);
});

test("a real Pi RPC run uses the role model through tools and restores the selected model after restart", { timeout: 45000 }, async () => {
	const fixture = await createCoreFixture();
	const options = {
		dataDir: fixture.dataDir, executable: process.execPath, entry: fixture.entry,
		permissionExtension: resolve(dirname(fileURLToPath(import.meta.url)), "../src/permission-extension.ts"),
		env: { ...fixture.env, HOME: fixture.root }, initialProject: fixture.project,
	};
	let service = new DesktopService(options);
	const submit = async (message: string, expected: string) => {
		const settled = Promise.withResolvers<void>();
		const replies: string[] = [];
		const notices: string[] = [];
		const off = service.subscribe(({ event }) => {
			if (event.type === "extension_ui_request" && event.method === "notify") notices.push(event.message);
			if (event.type === "message_end" && event.message.role === "assistant") replies.push(event.message.model);
			if (event.type === "agent_settled") settled.resolve();
			if (event.type === "desktop_error") settled.reject(new Error(event.message));
		});
		const timer = setTimeout(() => settled.reject(new Error("did not settle")), 12000);
		try {
			await service.command({ type: "prompt", message });
			await settled.promise;
			assert.ok(replies.length > 0 && replies.every(id => id === expected), JSON.stringify({ replies, notices }));
			if (expected === second.id) assert.match(notices.join(" "), /智能路由.*desktop-test-2/);
			assert.equal((await service.snapshot()).state?.model?.id, first.id);
			return replies.length;
		} finally {
			off();
			clearTimeout(timer);
		}
	};
	try {
		await service.initialize();
		await service.setProjectTrust({ project: fixture.project, decision: "trusted" });
		const basic = { permission: "auto", theme: "light" } as const;
		await service.saveSettings({ ...basic, modelRouting: { plan: second, explore: second } });
		await submit("查看有哪些选项", first.id);
		await service.saveSettings({ ...basic, autoRoute: true });
		assert.equal(await submit("设计一个方案 route-tools", second.id), 4);
		await submit("修复测试", first.id);
		await submit("查看登录选项", second.id);
		const { entries } = await service.command({ type: "get_entries" }) as { entries: { type: string; provider?: string }[] };
		assert.ok(entries.some(entry => entry.type === "model_change" && entry.provider === ROUTER_PROVIDER));
		await service.close();
		service = new DesktopService({ ...options, initialProject: undefined });
		const restored = await service.initialize();
		assert.equal(restored.state?.model?.id, first.id);
		assert.equal(restored.settings.autoRoute, true);
		await submit("查找代码", second.id);
		await service.saveSettings({ ...basic, autoRoute: false });
		await submit("查找代码", first.id);
	} finally {
		await service.close();
		await fixture.cleanup();
	}
});
