import assert from "node:assert/strict";
import test from "node:test";
import { workspaceLineTarget } from "../src/editor-path.ts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { languageAccentColor, tokenizeCode } from "../src/renderer/highlight-tokens.ts";
import { parseLatexAst, splitTextMathSegments } from "../src/renderer/math-parser.ts";
import { parseMermaidDiagram } from "../src/renderer/mermaid-parser.ts";
import { dockPresentation, liveOutput, subscriptionWait } from "../src/renderer/run-status.ts";
import { stepSpring1D } from "../src/renderer/spring.ts";
import { advanceSafeStreamLength } from "../src/renderer/stream-smoother.ts";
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

test("semantic syntax highlighter classifies commercial token roles and Mermaid parser extracts diagrams", () => {
	const extractClasses = (spans: ReturnType<typeof tokenizeCode>) =>
		spans.map((s) => s.cls ?? "").filter(Boolean);

	const tsClasses = new Set(
		extractClasses(
			tokenizeCode(
				`@Injectable\nexport async function fetchData(url: RequestUrl) {\n  if (!window.fetch) return Promise.resolve(null);\n  return client.request(url);\n}`,
				"tsx",
			),
		),
	);
	for (const expected of ["tok-decorator", "tok-keyword", "tok-control", "tok-func", "tok-type", "tok-builtin", "tok-prop"]) {
		assert.ok(tsClasses.has(expected), `missing ${expected} in TSX highlight: ${[...tsClasses].join(",")}`);
	}

	const jsxClasses = new Set(extractClasses(tokenizeCode(`<Button variant="primary" disabled={true} />`, "tsx")));
	assert.ok(jsxClasses.has("tok-type"));
	assert.ok(jsxClasses.has("tok-attr"));

	const jsonClasses = new Set(extractClasses(tokenizeCode(`{"version": 2, "enabled": true}`, "json")));
	assert.ok(jsonClasses.has("tok-key"));
	assert.ok(jsonClasses.has("tok-number"));
	assert.ok(jsonClasses.has("tok-builtin"));

	const diffClasses = new Set(extractClasses(tokenizeCode(`@@ -1,2 +1,2 @@\n-old\n+new`, "diff")));
	assert.ok(diffClasses.has("tok-diff-hdr"));
	assert.ok(diffClasses.has("tok-diff-del"));
	assert.ok(diffClasses.has("tok-diff-add"));

	assert.equal(languageAccentColor("typescript"), "#3178c6");
	assert.equal(languageAccentColor("rust"), "#c25e34");

	const flow = parseMermaidDiagram(`flowchart LR\n  A["Composer"] -->|FLIP| B("Bottom Dock")\n  B --> C{"Stream"}`);
	assert.ok(flow && flow.kind === "flow");
	assert.equal(flow.direction, "LR");
	assert.equal(flow.nodes.length, 3);
	assert.equal(flow.edges.length, 2);

	const seq = parseMermaidDiagram(`sequenceDiagram\n  participant U as User\n  participant P as Pi Desktop\n  U->>P: Send first prompt\n  P-->>U: Smooth stream`);
	assert.ok(seq && seq.kind === "sequence");
	assert.equal(seq.actors.length, 2);
	assert.equal(seq.messages.length, 2);

	// Subgraph + State + Class + ER Mermaid diagrams
	const subFlow = parseMermaidDiagram(`flowchart TD\n  subgraph Core["Engine"]\n    A["Input"] --> B["Spring"]\n  end\n  B --> C["Render"]`);
	assert.ok(subFlow && subFlow.kind === "flow" && subFlow.subgraphs?.length === 1);
	assert.equal(subFlow.subgraphs[0].title, "Engine");

	const stateDiag = parseMermaidDiagram(`stateDiagram-v2\n  [*] --> Idle\n  Idle --> Streaming : submit\n  Streaming --> [*]`);
	assert.ok(stateDiag && stateDiag.kind === "flow" && stateDiag.variant === "state");
	assert.equal(stateDiag.edges.length, 3);

	const classDiag = parseMermaidDiagram(`classDiagram\n  class Spring {\n    +number stiffness\n    +step()\n  }\n  Spring <|-- DampedSpring : extends`);
	assert.ok(classDiag && classDiag.kind === "flow" && classDiag.variant === "class");
	assert.equal(classDiag.nodes.find((n) => n.id === "Spring")?.members?.length, 2);

	const erDiag = parseMermaidDiagram(`erDiagram\n  SESSION ||--o{ TURN : contains`);
	assert.ok(erDiag && erDiag.kind === "flow" && erDiag.variant === "er");
	assert.equal(erDiag.edges.length, 1);

	// Template-literal recursive expression highlighting
	const tplClasses = new Set(extractClasses(tokenizeCode("`Total: ${items.count + calc(42)}`", "ts")));
	assert.ok(tplClasses.has("tok-string"));
	assert.ok(tplClasses.has("tok-operator"));
	assert.ok(tplClasses.has("tok-prop"));
	assert.ok(tplClasses.has("tok-func"));
	assert.ok(tplClasses.has("tok-number"));
});

test("interruptible 2nd-order spring physics preserves velocity on mid-flight reversal, stream buffer respects boundaries, and LaTeX math guards currency", () => {
	let s = { position: 0, velocity: 0, target: 100, settled: false };
	s = stepSpring1D(s, 0.032, { stiffness: 440, damping: 34 });
	assert.ok(s.position > 0 && s.velocity > 50, `spring accelerated forward: pos=${s.position}, vel=${s.velocity}`);
	const midVelocity = s.velocity;
	// Reverse target mid-flight back to 0 while still carrying positive forward velocity!
	const reversed = stepSpring1D({ ...s, target: 0, settled: false }, 0.004, { stiffness: 440, damping: 34 });
	// Position continues slightly smoothly before turning around rather than snapping discontinuously
	assert.ok(reversed.velocity < midVelocity, "reversing target smoothly decelerates forward momentum");

	// Stream buffer catches up smoothly without slicing mid-word
	const sample = "Here is **bold** and $E=mc^2$ in streaming prose.";
	let len = 4;
	let frames = 0;
	while (len < sample.length && frames < 20) {
		len = advanceSafeStreamLength(sample, len);
		frames++;
	}
	assert.equal(len, sample.length);
	assert.ok(frames >= 2 && frames <= 8, `caught up smoothly in ${frames} frames`);

	// LaTeX math parser renders formulas while leaving $100 currency untouched
	const currency = splitTextMathSegments("Budget is $100 or $250 today.");
	assert.equal(currency.every((seg) => seg.kind === "text"), true);

	const mixed = splitTextMathSegments("Energy $E = \\frac{mc^2}{\\sqrt{1 - v^2}}$ and $$\\sum_{i=1}^n x_i$$.");
	const mathSegs = mixed.filter((seg) => seg.kind === "math");
	assert.equal(mathSegs.length, 2);
	const inlineAst = parseLatexAst(mathSegs[0].latex, false);
	assert.ok(inlineAst.some((n) => n.type === "frac"), "parsed stacked fraction AST node");
});
