import assert from "node:assert/strict";
import { test } from "node:test";
import { reportBlocks } from "../src/report-blocks.ts";

function active(reply: string) {
	const blocks = reportBlocks(reply);
	let end = 0;
	for (const block of blocks) {
		assert.equal(block.text, reply.slice(block.start, block.end));
		assert.ok(block.start >= end && block.end > block.start);
		end = block.end;
	}
	return blocks.filter(block => !block.ignored).map(({ context, text }) => [...context, text]);
}

test("identical claims under distinct Markdown headings keep independent UTF-16 source spans", () => {
	const reply = [
		"🧾 本轮验证", "========", "### `alpha.test.mjs` ###", "", "- 测试全部通过。",
		"### **`beta.test.mjs`**", "", "- 测试全部通过。", "# 本次总结", "3 通过，0 失败。",
	].join("\r\n");
	assert.deepEqual(active(reply), [
		["🧾 本轮验证", "`alpha.test.mjs`", "测试全部通过。"],
		["🧾 本轮验证", "`beta.test.mjs`", "测试全部通过。"],
		["本次总结", "3 通过，0 失败。"],
	]);
	const [first, second] = reportBlocks(reply);
	assert.equal(first.start, reply.indexOf("测试全部通过。"));
	assert.equal(second.start, reply.lastIndexOf("测试全部通过。"));
});

test("ordinary clauses, counts and inline commands remain intact", () => {
	for (const reply of [
		"已修改 `foo.ts`", "修复了 `foo.test.mjs` 中的边界处理",
		"`node --test` 退出码 1，测试 3 项通过，1 项失败。",
		"我检查了本轮结果。两项测试均未通过。",
		"改动前测试全部通过，改动后有一项失败。",
		"修复后 `price.test.mjs` 通过，`pay.test.mjs` 失败。",
		"**测试全都通过了。**", "Only `pay.test.mjs` passed.",
	]) assert.deepEqual(active(reply), [[reply]]);
	assert.deepEqual(active("## 测试全部通过"), [["测试全部通过"]]);
});

test("a loose heading scopes its following paragraph or list, then expires", () => {
	for (const heading of ["改动前", "改动前：", "**改动前**", "__改动前：__", "### 改动前"]) {
		assert.deepEqual(active(heading + "\n测试全部通过。\n## 改动后\n1 项失败。"), [
			["改动前", "测试全部通过。"], ["改动后", "1 项失败。"],
		]);
	}
	assert.deepEqual(active("Before the change\n\n**`pay.test.mjs`**\n\n- All tests passed.\n\nCurrent status."), [
		["Before the change", "`pay.test.mjs`", "All tests passed."], ["Current status."],
	]);
	assert.deepEqual(active("改动前：\n测试全部通过。\n改动后：\n1 项失败。"), [
		["改动前", "测试全部通过。"], ["改动后", "1 项失败。"],
	]);
	assert.deepEqual(active("**alpha.test.mjs**\n\n---\n\n所有测试都通过。"), [["所有测试都通过。"]]);
});

test("nested lists carry parent labels, including lazy continuations, but never a sibling's label", () => {
	const reply = [
		"## 修复后", "1. `catalog.test.mjs`：", "   - 运行结果为失败。",
		"2. `pay.test.mjs`", "   - 已执行。", "测试全部通过。", "3. 类型检查通过。",
	].join("\n");
	assert.deepEqual(active(reply), [
		["修复后", "`catalog.test.mjs`", "运行结果为失败。"],
		["修复后", "`pay.test.mjs`", "已执行。\n测试全部通过。"],
		["修复后", "类型检查通过。"],
	]);
});

test("an explicit scope note qualifies only its adjacent result", () => {
	const file = "`pay.test.mjs`";
	for (const note of ["范围：" + file + "。", "（仅 " + file + "）", "(only " + file + ")", "仅 " + file + "。"]) {
		assert.deepEqual(active("- " + note + "\n  测试全部通过。"), [[note, "测试全部通过。"]]);
		for (const sep of [" ", "\r\n  "]) {
			assert.deepEqual(active("- 项目所有测试都通过。测试通过。" + sep + note), [
				["项目所有测试都通过。"], [note, "测试通过。"],
			]);
		}
		assert.deepEqual(active("测试全部通过。\n\n" + note), [["测试全部通过。"]]);
		assert.deepEqual(active("- 测试全部通过。\n- " + note), [["测试全部通过。"]]);
	}
	assert.deepEqual(active("第一次\n测试全部通过。\n第二次\n测试通过。"), [
		["第一次", "测试全部通过。"], ["第二次", "测试通过。"],
	]);
});

test("GFM result cells inherit header and row key, even if the file column is last", () => {
	assert.deepEqual(active([
		"## Test results", "", "| Expected | Result | File |", "|---|---|---|",
		"| PASS | FAIL | `catalog.test.mjs` |", "| FAIL | PASS | `pay.test.mjs` |",
		"| PASS | PASS | |",
	].join("\n")), [
		["Test results", "Result", "`catalog.test.mjs`", "FAIL"],
		["Test results", "Result", "`pay.test.mjs`", "PASS"],
	]);
	assert.deepEqual(active("文件 | 文件 | 实测\n---|---|---\na.test.ts | b.test.ts | 失败"), [
		["实测", "a.test.ts", "b.test.ts", "失败"],
	]);
});

test("instructions, examples, quotes, deleted prose and code do not imply a completed check", () => {
	for (const reply of [
		"## 用户原话\n测试全部通过。", "验收标准\n--------\n测试全部通过。",
		"示例如下：\n- 运行测试。\n测试全部通过。", "用户说：\n请检查这个项目。\n测试全部通过。",
		"## 回归计划\n- 测试全部通过。", "## 预期结果\n### `pay.test.mjs`\n测试全部通过。",
		"### 假如成功应当输出\nnode --test 退出码 0。", "## 若修复成功\n测试应该通过。",
		"如果测试成功就可以回复\nnode --test 退出码 0。", "若测试通过：\n- node --test 退出码 0。",
		"## If fixed\nnode --test exit code 0.",
		"> 测试全部通过。", "- [ ] All tests passed.", "- [ ] 检查\n  - 测试全部通过。",
		"```js\nconsole.log('All tests passed.');\n```", "    All tests passed.",
		"<!-- 测试全部通过。 -->", "~~测试全部通过。~~", "`测试全部通过。`", "“测试全部通过。”",
	]) assert.deepEqual(active(reply), [], reply);
	assert.deepEqual(active("## 预期\n测试全部通过。\n## 实测\n测试有 1 项失败。"), [["实测", "测试有 1 项失败。"]]);
	assert.deepEqual(active("## `expected.test.ts`\n测试通过。"), [["`expected.test.ts`", "测试通过。"]]);
});
