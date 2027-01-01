import assert from "node:assert/strict";
import test from "node:test";
import { workspaceLineTarget } from "../src/editor-path.ts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { dockPresentation, liveOutput, subscriptionWait } from "../src/renderer/run-status.ts";
import { retryTick } from "../src/renderer/retry-tick.ts";
import { renderThreeBodyScene, THREE_BODY_CATALOG } from "../src/renderer/three-body-catalog.ts";
import { transcript } from "../src/transcript.ts";

const progress = { start: 1000, activeAt: 2000, bodyAt: 2000, packetAt: 17000, bodyChars: 1,
	toolAt: 1000, toolChars: 0, extension: "available" as const };

test("a heartbeat cannot keep the indicator moving or conceal a gap behind a pinned step", () => {
	for (const subscriptionStage of ["nativeText", "directText", "item", "directTool"] as const) {
		const status = { subscriptionStage, label: "单元测试", stepBadge: "步骤 2/4" };
		const at = (now: number, activeAt = 2000) => subscriptionWait(1000, now, subscriptionStage, 16000, { ...progress, activeAt });
		assert.equal(at(16999)?.gapSeconds, undefined);
		assert.deepEqual(dockPresentation(status, at(17000), false, false), { motion: "silent", label: "15 秒无新进展" });
		assert.equal(dockPresentation(status, at(17000), true, false).motion, "stopping");
		assert.equal(dockPresentation(status, at(17000), false, true).motion, "retry");
		assert.equal(at(17001, 17001)?.gapSeconds, undefined);
		assert.equal(dockPresentation(status, at(17001, 17001), false, false).label, "单元测试");
	}
});

test("only live content, not a previous message, stops the waiting orbit", () => {
	const state = (text: string) => transcript([], { assistant: fauxAssistantMessage(text), tools: {} });
	const indicator = (output: ReturnType<typeof liveOutput>) => dockPresentation({ label: "运行中", output }, undefined, false, false).motion;
	assert.equal(indicator(liveOutput(transcript([fauxAssistantMessage("old")]))), "orbit");
	assert.equal(indicator(liveOutput(state(" \u200b "))), "orbit");
	assert.equal(indicator(liveOutput(state("首段"))), "stream");
	const running = state("首段");
	running.tools.x = { id: "x", name: "read", args: {}, output: "", status: "running" };
	assert.equal(indicator(liveOutput(running)), "tool");
	assert.equal(dockPresentation({ label: "运行中", subscriptionStage: "nativeReasoning", output: "text" },
		subscriptionWait(1000, 2100, "nativeReasoning"), false, false).motion, "orbit");
});

test("retry timing uses absolute boundaries on late render, reload, replacement and expiry", () => {
	const wait = { until: 12000, delayMs: 10000 };
	assert.deepEqual(retryTick(wait, 2000), { seconds: 10, fraction: 1, next: 1000 });
	assert.deepEqual(retryTick(wait, 7999), { seconds: 5, fraction: .4001, next: 1 });
	assert.deepEqual(retryTick(wait, 8000), { seconds: 4, fraction: .4, next: 1000 });
	assert.deepEqual(retryTick(wait, 13500), { seconds: 0, fraction: undefined, next: undefined });
	assert.equal(retryTick({ until: 18000 }, 13500).fraction, undefined);
	assert.equal(retryTick({ until: NaN }, 13500).next, undefined);
	assert.equal(retryTick({ until: 18000, delayMs: 0 }, 13500).fraction, undefined);
});


test("line links stay inside their own project and ignore unusable destinations", () => {
	for (const path of ["src/a.ts", "./src/a.ts", "/work/repo/src/a.ts"]) {
		assert.deepEqual(workspaceLineTarget("/work/repo/", path, 7), { path: "src/a.ts", line: 7 });
	}
	for (const path of ["../repo-other/file", "/work/repo-other/a.ts", "~/.config", "/work/repo", ""]) {
		assert.equal(workspaceLineTarget("/work/repo", path, 7), undefined);
	}
	for (const line of [undefined, -1, 0, 1.2, Infinity]) assert.equal(workspaceLineTarget("/repo", "src/file", line), undefined);
});

test("all 48 Three-Body animations are cataloged across all four tiers and render cleanly across keyframe times", () => {
	assert.equal(THREE_BODY_CATALOG.length, 48);
	const ids = THREE_BODY_CATALOG.map((item) => item.id);
	assert.deepEqual(ids, Array.from({ length: 48 }, (_, i) => String(i + 1).padStart(2, "0")));
	assert.equal(THREE_BODY_CATALOG.filter((c) => c.originTier === "首批").length, 5);
	assert.equal(THREE_BODY_CATALOG.filter((c) => c.originTier === "详情").length, 18);
	assert.equal(THREE_BODY_CATALOG.filter((c) => c.originTier === "储备").length, 8);
	assert.equal(THREE_BODY_CATALOG.filter((c) => c.originTier === "舍弃").length, 17);

	let drawOps = 0;
	const gradient = { addColorStop() {} };
	const mockCtx = {
		globalAlpha: 1,
		lineWidth: 1,
		strokeStyle: "",
		fillStyle: "",
		lineCap: "round",
		lineJoin: "round",
		font: "",
		textAlign: "center",
		resetTransform() {},
		clearRect() {},
		createRadialGradient: () => gradient,
		createLinearGradient: () => gradient,
		fillRect() { drawOps++; },
		translate() {},
		scale() {},
		rotate() {},
		save() {},
		restore() {},
		beginPath() {},
		closePath() {},
		moveTo() {},
		lineTo() {},
		bezierCurveTo() {},
		arc() { drawOps++; },
		ellipse() { drawOps++; },
		roundRect() { drawOps++; },
		clip() {},
		fill() { drawOps++; },
		stroke() { drawOps++; },
		fillText() { drawOps++; },
	};
	const mockCanvas = {
		width: 690,
		height: 345,
		getContext: () => mockCtx,
	} as unknown as HTMLCanvasElement;

	for (const concept of THREE_BODY_CATALOG) {
		assert.ok(concept.thumbTime >= 0 && concept.thumbTime <= 6, `valid thumbTime for ${concept.id}`);
		assert.ok(concept.surface.length > 2, `surface bound for ${concept.id}`);
		for (const t of [0, concept.thumbTime, 6]) {
			const before = drawOps;
			renderThreeBodyScene(mockCanvas, concept.index, t);
			assert.ok(drawOps > before, `scene ${concept.id} rendered draw operations at t=${t}`);
		}
	}
});
