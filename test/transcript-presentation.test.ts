import assert from "node:assert/strict";
import { test } from "node:test";
import { wrapDesktopWorkspaceContext } from "../src/file-references.ts";
import { promptText, toolOutcome } from "../src/renderer/transcript-presentation.ts";

test("copying an attachment-only message never exposes its hidden workspace appendix", () => {
	const image = { type: "image" } as const;
	const appendix = { type: "text", text: wrapDesktopWorkspaceContext("private working directory") } as const;
	assert.equal(promptText({ role: "user", content: [image, appendix] }), "");
	assert.equal(promptText({ role: "user", content: [
		image, { type: "text", text: "第一段" }, image, { type: "text", text: "第二段" }, appendix,
	] }), "第一段\n第二段");
	assert.equal(promptText({ role: "user", content: "正文\n" + appendix.text }), "正文");
});

test("copy keeps explicit first text, custom messages and Markdown whitespace intact", () => {
	const example = wrapDesktopWorkspaceContext("visible example");
	assert.equal(promptText({ role: "user", content: [{ type: "text", text: example }] }), example);
	assert.equal(promptText({ role: "custom", content: [{ type: "image" }, { type: "text", text: example }] }), example);
	assert.equal(promptText({ role: "user", content: "a  \n  b  " }), "a  \n  b  ");
});

test("unfinished history does not spin forever, while an active tool outlives message streaming", () => {
	assert.equal(toolOutcome(undefined, undefined, false), "unknown");
	assert.equal(toolOutcome(undefined, undefined, true), "running");
	for (const status of ["running", "done", "error"] as const) {
		assert.equal(toolOutcome(undefined, { status }, false), status);
	}
});

test("final results overrule stale progress, including rejected writes", () => {
	assert.equal(toolOutcome({ isError: true }, { status: "done" }, false), "error");
	assert.equal(toolOutcome({ isError: true }, { status: "running" }, true), "error");
	assert.equal(toolOutcome({ isError: false }, { status: "error" }, false), "done");
});
