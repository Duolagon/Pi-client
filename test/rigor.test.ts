import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { registerCodingTier } from "../src/permission-extension.ts";
import { RIGOR_PROMPT, RIGOR_SECTION, rigorGate } from "../src/rigor.ts";

const edit = { toolName: "edit", isError: false };
const bash = (command: string, exitCode: number, extra: Record<string, unknown> = {}) => ({ toolName: "bash", isError: exitCode !== 0, exitCode, command, ...extra });

test("the gate lets read-only and verified runs stop", () => {
	assert.equal(rigorGate({ tools: [] }, "解释完毕。"), undefined);
	assert.equal(rigorGate({ tools: [{ toolName: "read", isError: false }, bash("grep -n foo src", 0)] }, "找到了。"), undefined);
	assert.equal(rigorGate({ tools: [edit, bash("npm test", 0)] }, "测试全部通过。"), undefined);
});

test("an edit with no verification after it is sent back, unless the reply says it is unverified", () => {
	const reason = rigorGate({ tools: [bash("npm test", 0), edit] }, "已完成。");
	assert.match(reason ?? "", /没有运行任何验证命令/);
	// Looking around is not verification.
	assert.match(rigorGate({ tools: [edit, bash("git diff", 0), bash("cat src/a.ts", 0)] }, "已完成。") ?? "", /没有运行任何验证命令/);
	assert.equal(rigorGate({ tools: [edit] }, "改好了，但未验证：项目没有测试。"), undefined);
	// A failed edit changed nothing.
	assert.equal(rigorGate({ tools: [{ toolName: "edit", isError: true }] }, "没改成。"), undefined);
});

test("a failing last check contradicted by a pass claim is sent back; an honest failure report is not", () => {
	const state = { tools: [edit, bash("npm test", 1)] };
	assert.match(rigorGate(state, "测试全部通过，已完成。") ?? "", /退出码 1.*npm test/);
	assert.equal(rigorGate(state, "npm test 失败了 2 项，原因是旧的快照。"), undefined);
	// A later passing check wins over an earlier failure.
	assert.equal(rigorGate({ tools: [edit, bash("npm test", 1), edit, bash("npm test", 0)] }, "全部通过。"), undefined);
	// Background commands have no exit result yet and are not judged.
	assert.equal(rigorGate({ tools: [edit, bash("npm test", 0), bash("npm run e2e", 0, { background: true, exitCode: undefined })] }, "已通过。"), undefined);
});

test("open todo items keep the run going", () => {
	const todos = [{ content: "写实现", status: "completed" }, { content: "跑测试", status: "in_progress" }, { content: "更新文档", status: "pending" }];
	const reason = rigorGate({ tools: [], todos }, "好了。") ?? "";
	assert.match(reason, /还有 2 项未完成/);
	assert.match(reason, /「跑测试」/);
	assert.equal(rigorGate({ tools: [], todos: todos.map((t) => ({ ...t, status: "completed" })) }, "好了。"), undefined);
});

test("the rigor prompt section follows the runtime config and is absent when off", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-rigor-"));
	try {
		const file = join(dir, "tier.json");
		type Event = { systemPromptOptions: { sections: Record<string, string> }; messageType: string; prompt: string };
		const handlers: ((event: Event) => Promise<unknown>)[] = [];
		const seen: boolean[] = [];
		registerCodingTier({ on: (name: string, handler: (event: Event) => Promise<unknown>) => { if (name === "before_agent_start") handlers.push(handler); } } as never,
			file, undefined, undefined, (enabled) => seen.push(enabled));
		const run = async () => {
			const event: Event = { systemPromptOptions: { sections: { [RIGOR_SECTION]: "stale" } }, messageType: "user", prompt: "hi" };
			for (const handler of handlers) await handler(event);
			return event.systemPromptOptions.sections;
		};
		await writeFile(file, JSON.stringify({ prompt: "" }));
		assert.equal((await run())[RIGOR_SECTION], undefined);
		await writeFile(file, JSON.stringify({ prompt: "", rigor: true }));
		assert.equal((await run())[RIGOR_SECTION], RIGOR_PROMPT);
		assert.deepEqual(seen, [false, true]);
		assert.match(RIGOR_PROMPT, /Never claim something passed/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
