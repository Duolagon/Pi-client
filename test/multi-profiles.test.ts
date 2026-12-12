import assert from "node:assert/strict";
import { test } from "node:test";
import { editProfile, loadLibrary, ratingKey, recommend, recommendRoles, validateProfileResources, type MultiCatalog } from "../src/multi-profiles.ts";
import { parseMultiAgentSettings } from "../src/multi-agent.ts";
import { discoverMultiSources, recentModelAccess } from "../src/multi-discovery.ts";
import { chmod, cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { externalExecutorDefinition } from "../src/external-registry.ts";
import type { ExternalTask } from "../src/external-types.ts";

const keyModel = "Kimi For Coding/k3.1-pro";
const catalog: MultiCatalog = {
	controllers: [
		{ id: "planner-pro", provider: "pi-api", name: "Planner", reasoning: true, contextWindow: 100000, thinkingLevels: ["low", "high"], cost: { input: 8, output: 20 } },
		{ id: "planner-flash", provider: "pi-api", name: "Flash", reasoning: false, contextWindow: 32000, thinkingLevels: ["off"], cost: { input: 0.2, output: 0.5 } },
	],
	sources: [
		{ id: "kimi", readOnly: false, models: [
			{ id: "kimi-code/k3", efforts: [], access: "subscription" },
			{ id: keyModel, efforts: ["off", "on"], access: "confirmed" },
		] },
		{ id: "codex", readOnly: true, models: [{ id: "implementation", efforts: ["low", "high"], access: "listed" }] },
		{ id: "claude", readOnly: true, models: [{ id: "opus", efforts: ["max"], access: "auth" }] },
	],
};
const verified = structuredClone(catalog);
verified.observations = Object.fromEntries(verified.controllers.map(m => [ratingKey(m.provider,m.id,"pi"),{access:"confirmed",at:Date.now()}]));
verified.sources[1].models[0].access = "confirmed";
test("three profiles use reachable role-specific routes and model-specific effort, honoring cost overrides", () => {
	const library = loadLibrary();
	const extreme = recommend(verified, "极致", library)!;
	assert.equal(extreme.implementation, "pi-model");
	assert.deepEqual(extreme.executors?.kimi, { model: keyModel, effort: "on" });
	assert.equal(extreme.controller?.model?.id, "planner-pro");
	assert.deepEqual(extreme.reviewer, { executor: "pi-model", model: "pi-api/planner-pro", effort: "high" });
	assert.deepEqual(extreme.allowed, ["pi-model", "codex", "kimi"]);
	validateProfileResources(extreme, catalog);
	const cheap = recommend(verified, "平民", { saved: [], ratings: { [ratingKey("codex", "implementation")]: { cost: "low" } } })!;
	assert.equal(cheap.implementation, "codex");
	assert.equal(cheap.controller?.model?.id, "planner-pro");
	assert.equal(cheap.controller?.thinkingLevel, "low");
	assert.equal(cheap.reviewPolicy, "on-demand");
	assert.throws(() => validateProfileResources({ executors: { kimi: { model: "kimi-code/k3" } } }, catalog), /无模型权限/);
	assert.throws(() => validateProfileResources({ reviewer: { executor: "codex", model: "implementation", effort: "max" } }, catalog), /不支持/);
	assert.throws(() => parseMultiAgentSettings({ reviewer: { executor: "kimi" } }), /只读/);
	assert.throws(() => parseMultiAgentSettings({ allowed: ["codex"], implementation: "kimi" }), /允许/);
	const piOnly = recommend({ ...verified, sources: [] }, "性价比", library)!;
	assert.equal(piOnly.implementation, "pi-model");
	assert.equal(piOnly.reviewer?.executor, "pi-model");
	validateProfileResources(piOnly, {...catalog, sources:[]});
});

test("named configs survive storage, retain old manual settings and undo an application independently of edits", () => {
	const manual = { executors: { kimi: { model: keyModel } } };
	const newConfig = recommend(verified, "性价比", loadLibrary())!;
	const saved = editProfile(manual, loadLibrary(), { type: "save", name: "开发", config: newConfig });
	assert.deepEqual(saved.config, manual);
	const applied = editProfile(manual, saved.library, { type: "apply", name: "开发", config: newConfig });
	const reopened = loadLibrary(JSON.parse(JSON.stringify(applied.library)));
	assert.equal(reopened.active, "开发");
	assert.deepEqual(reopened.saved.find(p => p.name === "当前自定义")?.config, manual);
	const renamed = editProfile(applied.config, reopened, { type: "rename", name: "开发", newName: "开发 2" });
	assert.equal(renamed.library.active, "开发 2");
	const undone = editProfile(renamed.config, renamed.library, { type: "undo" });
	assert.deepEqual(undone.config, manual);
	assert.equal(editProfile(undone.config, undone.library, { type: "delete", name: "开发 2" }).library.saved.length, 1);
});
test("access evidence is scoped to a native route and newer successful runs clear failures", () => {
	const now = Date.now();
	const failure = { executor: "kimi", model: "kimi-code/k3", status: "failed", updatedAt: now - 10, accessFailure: "subscription" } as ExternalTask;
	assert.equal(recentModelAccess([failure], "kimi", keyModel), undefined);
	assert.equal(recentModelAccess([failure], "kimi", failure.model), "subscription");
	assert.equal(recentModelAccess([failure, { ...failure, status: "completed", updatedAt: now }], "kimi", failure.model), "confirmed");
	assert.equal(recentModelAccess([{ ...failure, updatedAt: now - 86400000 }], "kimi", failure.model), undefined);
});


test("Kimi discovery reads model-dependent efforts in an isolated ACP session while other sources remain disabled", async t => {
	const dir = await mkdtemp(join(tmpdir(), "kimi-discovery-test-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const executable = join(dir, "kimi.mjs");
	await cp(new URL("./fixtures/fake-kimi-acp.mjs", import.meta.url), executable);
	await chmod(executable, 0o700);
	const result = await discoverMultiSources([{ id: "kimi", executable, available: true, enabled: true,
		capabilities: externalExecutorDefinition("kimi")!.capabilities }], [], {
		env: { PATH: process.env.PATH, ACP_TEST_CONFIG: "1" }, nodeExecutable: process.execPath, helperPath: "/unused",
	});
	assert.deepEqual(result.find(s => s.id === "kimi")?.models.map(m => [m.id, m.efforts]), [
		["kimi-default", ["low"]], ["kimi-k3", ["low", "high"]],
	]);
	assert.ok(result.find(s => s.id === "claude")?.issue);
});

test("a Pi reviewer uses its own binding when the allowed writer is Codex", () => {
	const config = parseMultiAgentSettings({ allowed: ["codex", "pi-model"], implementation: "codex",
		reviewer: { executor: "pi-model", model: "pi-api/planner-pro" } });
	validateProfileResources(config, verified);
	assert.throws(() => validateProfileResources({ ...config, reviewer: { executor: "pi-model" } }, verified), /请选择 Pi 模型/);
	assert.throws(() => validateProfileResources({ ...config, implementation: "pi-model" }, verified), /请选择 Pi 模型/);
});

test("legacy probe confirmations without a verified receipt are rechecked", () => {
	const key = ratingKey("kimi", "test");
	const old = { access: "confirmed" as const, at: Date.now() };
	assert.equal(loadLibrary({saved: [], observations: {[key]: old}}).observations?.[key], undefined);
	const checked = { ...old, check: { plan: false, code: false, review: false } };
	assert.deepEqual(loadLibrary({saved: [], observations: {[key]: checked}}).observations?.[key], checked);
});

test("a usable native controller competes with Pi and retains native effort through save and apply", () => {
	const catalogWithLogin = structuredClone(verified);
	catalogWithLogin.sources[1].models.push({id:"gpt-6.2-astra", access:"confirmed", controller:true, billing:"subscription", efforts:["low","high","ultra"]});
	const plan = recommend(catalogWithLogin, "极致", loadLibrary())!;
	assert.deepEqual(plan.controller,{model:{provider:"desktop-codex-cli",id:"gpt-6.2-astra"},nativeEffort:"ultra"});
	validateProfileResources(plan,catalogWithLogin);
	const saved = editProfile({},loadLibrary(),{type:"saveAndApply",name:"原生主控",config:plan});
	assert.deepEqual(loadLibrary(saved.library).saved[0].config.controller,plan.controller);
	catalogWithLogin.sources[1].models.at(-1)!.access = "auth";
	assert.throws(() => validateProfileResources(plan,catalogWithLogin),/不可用/);
	assert.equal(recommend(catalogWithLogin,"极致",loadLibrary())?.controller?.model?.id,"planner-pro");
});

test("automatic inventory shares probes, skips cached or signed-out routes, and updates recommendations", async () => {
	const {MultiScan} = await import("../src/multi-scan.ts");
	const scan = new MultiScan();
	const evidence: NonNullable<MultiCatalog["observations"]> = {};
	const seen: string[] = [];
	let discoveries = 0;
	let finish!: () => void;
	const gate = new Promise<void>(resolve => { finish = resolve; });
	const scanCatalog = (refresh = false) => scan.catalog("workspace", refresh, async () => {
		discoveries++;
		return catalog;
	}, async row => {
		seen.push(row.key);
		await gate;
		evidence[row.key] = {access:"confirmed",at:Date.now()};
	}, () => evidence);
	const [first, second] = await Promise.all([scanCatalog(),scanCatalog(true)]);
	assert.equal(first.scan.running,true);
	assert.equal(second.scan.total,6);
	assert.equal(discoveries,1);
	assert.equal(seen.length,2);
	assert.equal(recommend(first,"极致",loadLibrary()),undefined);
	finish();
	let latest = await scanCatalog();
	while (latest.scan.running) { await new Promise(resolve => setImmediate(resolve)); latest = await scanCatalog(); }
	assert.equal(latest.scan.checked,6);
	assert.equal(new Set(seen).size,3);
	assert.ok(recommend(latest,"极致",loadLibrary()));
	await scanCatalog(true);
	assert.equal(seen.length,3);
	scan.close();
});

test("after a cold scan, incomplete tiers keep a verified Kimi Key implementation and name both missing roles", () => {
	const onlyKimi: MultiCatalog = {controllers:[], sources:[catalog.sources[0]], scan:{total:2,checked:2,running:false}};
	for (const tier of ["极致","性价比","平民"] as const) {
		const plan = recommendRoles(onlyKimi,tier,{saved:[]});
		assert.equal(plan.complete,false);
		assert.equal(plan.config.executors?.kimi?.model,keyModel);
		assert.match(plan.roles[0].reason,/缺少主控/);
		assert.match(plan.roles[2].reason,/缺少审查/);
		assert.match(plan.roles[1].reason,/价格未知/);
		assert.ok(plan.roles[1].row?.efforts.includes(plan.roles[1].effort!));
	}
	assert.equal(loadLibrary().autoDetect,undefined);
	assert.equal(loadLibrary(editProfile({},loadLibrary(),{type:"detection",enabled:true}).library).autoDetect,true);
});
test("verified opaque models compete on role-specific samples and cost, without assuming their names imply quality", () => {
	const route = (id: string, price: number) => ({id,name:id,provider:"lab",reasoning:true,contextWindow:64000,thinkingLevels:["low","high"] as ("low"|"high")[],cost:{input:price,output:price}});
	const candidates = [route("a",1),route("b",12),route("c",0.1)];
	const inventory: MultiCatalog = {controllers:candidates,sources:[],observations:{}};
	for (const m of candidates) inventory.observations![ratingKey("lab",m.id,"pi")] = {
		access:"confirmed",at:Date.now(),check:{plan:m.id==="b",code:m.id==="a",review:m.id==="c"}
	};
	const top = recommendRoles(inventory,"极致",{saved:[]});
	assert.deepEqual(top.roles.map(r=>r.row?.id),["b","a","c"]);
	assert.match(top.roles[1].reason,/代码推演抽查通过/);
	const budget = recommendRoles(inventory,"平民",{saved:[]});
	assert.deepEqual(budget.roles.map(r=>r.row?.id),["b","a","c"]);
	const value = recommendRoles(inventory,"性价比",{saved:[]});
	assert.equal(value.config.executors?.["pi-model"]?.model,"lab/a");
	delete inventory.observations![ratingKey("lab","b","pi")];
	assert.notEqual(recommendRoles(inventory,"极致",{saved:[]}).roles[0].row?.id,"b");
});

test("a failed role check cannot win on cost, grade or a different reviewer executor", () => {
	const inventory = structuredClone(verified);
	const strong = ratingKey("pi-api", "planner-pro", "pi");
	const cheap = ratingKey("pi-api", "planner-flash", "pi");
	const failed = { plan: false, code: false, review: false };
	for (const key of [cheap, ratingKey("codex", "implementation"), ratingKey("kimi", keyModel)]) {
		inventory.observations![key] = { access: "confirmed", at: Date.now(), check: failed };
	}
	const library = { saved: [], ratings: { [cheap]: { quality: "premium" as const, cost: "low" as const } } };
	const choose = () => recommendRoles(inventory, "平民", library).roles;
	assert.ok(choose().every(role => role.row?.key === strong && role.passed === undefined));
	inventory.observations![strong].check = { plan: true, code: true, review: true };
	assert.ok(choose().every(role => role.row?.key === strong && role.passed));
	inventory.observations![strong].check = failed;
	assert.ok(choose().every(role => role.passed === false && role.reason.includes("抽查未通过")));
});
