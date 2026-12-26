import assert from "node:assert/strict";
import test from "node:test";
import { expectsToolUse, isNonExecutionNotice } from "../src/execution-status.ts";
import { parseRequestShape, summarizeRequest } from "../src/request-shape.ts";
import { summarizeTurn } from "../src/renderer/transcript-presentation.ts";

test("require explicit intent for a missing execution warning", () => {
	for (const s of ["E27：请用 read 读取 invoice.mjs，不调用子代理。", "请实际调用内置 read 工具", "用 bash 运行测试", "请读取 notes.txt", "请用 read 读取文件，不要调用其他工具", "请运行 node --test"]) assert.ok(expectsToolUse(s), s);
	for (const s of ["请解释 read 工具", "不要调用 read", "如何用 bash 运行测试？", "只需分析，不用执行", "示例：\n```\n用 read 读取\n```"]) assert.ok(!expectsToolUse(s), s);
	assert.match(summarizeTurn([{ stopReason: "error", errorMessage: "The model failed to generate a complete response. Please retry." }]).error!, /未能生成完整回复/);
});

test("only a complete non-execution notice qualifies for skipping the planner", () => {
	const reply = `本次会话未提供 \`read\`、\`edit\`、\`bash\` 工具，仅有网页检索类工具，因此：
- **未读取** \`invoice.mjs\` 和 \`invoice.test.mjs\`，无法确认原实现。
- **未修改**任何文件，负优惠按 0 处理的修复未进行。
- **未运行** \`node --test invoice.test.mjs\`，因此没有实际通过数可报告。
- **未实测** \`netCents(500, -100)\`，无法给出返回值；按需求语义应返回 500，但这是推断而非实测结果。
如需继续，请在具备本地文件读写与命令执行能力的会话中重试此任务。`;
	assert.ok(isNonExecutionNotice(reply));
	for (const other of ["已修复。", "实际返回 500。", "4 项测试全部通过。", "文件里有一个 bug。", "无错误。"])
		assert.ok(!isNonExecutionNotice(reply + other));
});

test("request shape measures content without exporting custom tool names or private text", () => {
	const payload = { messages: [{ role: "system", content: "hidden-instructions" }, { role: "user", content: "hidden-text" }],
		tools: [{ function: { name: "read" } }, { name: "hidden-tool" }, { type: "deepseek_web_search" }] };
	const shape = summarizeRequest(payload)!;
	assert.deepEqual(shape.core, ["read", "deepseek_web_search"]);
	assert.equal(shape.tools, 3);
	assert.equal(shape.systemChars, JSON.stringify(payload.messages[0]).length);
	assert.equal(shape.historyChars, JSON.stringify(payload.messages[1]).length);
	assert.equal(shape.toolChars, JSON.stringify(payload.tools).length);
	assert.doesNotMatch(JSON.stringify(shape), /hidden/);
	assert.deepEqual(parseRequestShape(JSON.stringify({ ...shape, private: "hidden" })), shape);
	for (const bad of [{ core: ["hidden-tool"] }, { tools: -1 }, { messages: NaN }])
		assert.equal(parseRequestShape(JSON.stringify({ ...shape, ...bad })), undefined);
});
