import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { PERMISSION_LABEL, PERMISSION_SHORT_LABEL } from "../src/renderer/model-labels.ts";

// Run the actual TSX helpers under node:test. No DOM, Electron process or files on disk.
const compiled = await build({
	stdin: {
		contents: 'export { parseHeaderLines, searchField } from "./src/renderer/SettingsDialog.tsx";',
		resolveDir: process.cwd(),
	},
	format: "esm",
	bundle: true,
	write: false,
	loader: { ".css": "empty" },
});
const { parseHeaderLines, searchField } = await import(
	"data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64")
);

test("every composer permission label and legacy alias resolves to the default permission control", () => {
	for (const term of [...Object.values(PERMISSION_LABEL), ...Object.values(PERMISSION_SHORT_LABEL), "不询问", "未放行即拒绝", "dontAsk"]) {
		assert.equal(searchField("appearance", term.toLowerCase())?.label, "默认权限", term);
	}
});

test("settings shortcuts target the control rather than just matching a section", () => {
	assert.equal(searchField("connection", "密钥").label, "API Key");
	assert.equal(searchField("appearance", "深色").label, "外观");
	assert.equal(searchField("network", "代理").label, "代理地址");
	assert.equal(searchField("routing", "鉴定超时").label, "鉴定超时");
	assert.equal(searchField("routing", "狼人核验").label, "Review（审查） 模型");
	assert.equal(searchField("agents", "并发").label, "最大并发子 Agent 数");
	assert.equal(searchField("budget", "余额底线").label, "账户余额底线");
	assert.equal(searchField("connection", "请求头").advanced, true);
	assert.equal(searchField("connection", "无匹配"), undefined);
});

test("settings accepts multiline request headers while preserving colons in the value", () => {
	assert.deepEqual(parseHeaderLines("X-Test: first:second\r\n\n Y: 2"), { "X-Test": "first:second", Y: "2" });
});

test("request header errors identify the line without echoing confidential contents", () => {
	for (const line of ["private-data", "invalid name: private-data", "x-test: private-data", "Host: private-data"]) {
		const message = parseHeaderLines("X-Test: 1\n\n" + line);
		assert.match(message, /第 3 行/);
		assert.doesNotMatch(message, /private-data/);
	}
});
