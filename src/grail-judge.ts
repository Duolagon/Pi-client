import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { parseFallbackModelUpdate } from "./model-routing.ts";
import { GRAIL_CRITERIA } from "./shared.ts";
import type {
	GrailBlindResult,
	GrailBlindSolution,
	GrailCheckName,
	GrailCheckOutcome,
	GrailCheckRun,
	GrailCitation,
	GrailComparisonResult,
	GrailCriterion,
	GrailDistortionHit,
	GrailFinding,
	GrailGrade,
	GrailObjectiveResult,
	GrailStepResults,
} from "./shared.ts";

export { GRAIL_CRITERIA };
const criteria = Object.keys(GRAIL_CRITERIA) as GrailCriterion[];
// Failing one of these means the wish is not done. "无可删" and "无可挑" are matters of taste: a
// reviewer can always name a smaller spelling, so they only separate 圣杯 from 愿望达成.
const requiredCriteria = ["requirement", "broken", "missing"] as const;
// Every criterion still has to be judged with a citation; a missing conclusion is unjudgeable.
const citedCriteria = [...requiredCriteria, "removable", "flawless"] as const;
const objectiveCheckNames = ["test", "check", "lint"] as const;

export interface DiffLine {
	file: string;
	side: "+" | "-";
	line: number;
	text: string;
	hunk: number;
}

/** Changed lines of unified per-file diffs, numbered on their own side (new for "+", old for "-"). */
export function parseDiffLines(files: { path: string; diff: string }[]): DiffLine[] {
	const result: DiffLine[] = [];
	let hunk = 0;
	for (const file of files) {
		let oldLine = 0;
		let newLine = 0;
		let inHunk = false;
		for (const raw of file.diff.split("\n")) {
			const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
			if (header) {
				oldLine = Number(header[1]);
				newLine = Number(header[2]);
				inHunk = true;
				hunk++;
				continue;
			}
			if (!inHunk || raw.startsWith("\\")) continue;
			if (raw.startsWith("+")) result.push({ file: file.path, side: "+", line: newLine++, text: raw.slice(1), hunk });
			else if (raw.startsWith("-")) result.push({ file: file.path, side: "-", line: oldLine++, text: raw.slice(1), hunk });
			else if (raw.startsWith(" ")) {
				oldLine++;
				newLine++;
			} else inHunk = false;
		}
	}
	return result;
}

/** Diff rendered with explicit line numbers so the reviewer can cite `file`, `side` and `line`. */
export function annotateDiff(files: { path: string; diff: string }[], maxChars = 200_000): { text: string; truncated: boolean } {
	const out: string[] = [];
	let size = 0;
	for (const file of files) {
		const block: string[] = [`### ${file.path}`];
		let oldLine = 0;
		let newLine = 0;
		let inHunk = false;
		for (const raw of file.diff.split("\n")) {
			const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
			if (header) {
				oldLine = Number(header[1]);
				newLine = Number(header[2]);
				inHunk = true;
				block.push(raw);
				continue;
			}
			if (!inHunk) {
				if (/^(Binary files|差异超过|路径类型)/.test(raw)) block.push(raw);
				continue;
			}
			if (raw.startsWith("+")) block.push(`+ ${newLine++} | ${raw.slice(1)}`);
			else if (raw.startsWith("-")) block.push(`- ${oldLine++} | ${raw.slice(1)}`);
			else if (raw.startsWith(" ")) {
				block.push(`  ${newLine} | ${raw.slice(1)}`);
				oldLine++;
				newLine++;
			}
		}
		const text = block.join("\n");
		if (size + text.length > maxChars) return { text: out.join("\n\n") + "\n\n（diff 过长，其余文件已截断）", truncated: true };
		out.push(text);
		size += text.length + 2;
	}
	return { text: out.join("\n\n"), truncated: false };
}

const sourceFile = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
const testFile = /(?:^|\/)(?:test|tests|__tests__|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
/** Whether a repository path is a test file by the conventions the distortion scan uses. */
export function isTestFile(path: string): boolean {
	return testFile.test(path);
}
const assertion = /\b(?:assert(?:\.\w+)?|expect)\s*\(|\.should\b|\bt\.(?:is|not|deepEqual|equal|true|false|throws|like|snapshot)\s*\(/;
const quotedLiteral = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g;
/** Same check, same expectation: ignore spacing, strict/loose twins and a trailing message argument. */
function assertionKey(text: string): string {
	// Keep quoted contents intact when comparing whitespace or counting argument separators.
	const tokens: string[] = text.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\w$]+|[^\s]/g) ?? [];
	if (tokens.at(-1) === ";") tokens.pop();
	if (tokens[0] === "assert" && tokens[1] === ".") {
		if (tokens[2] === "strictEqual") tokens[2] = "equal";
		if (tokens[2] === "deepStrictEqual") tokens[2] = "deepEqual";
	}
	const open = tokens.indexOf("(");
	const callee = tokens.slice(0, open).join("");
	const operands = /^(?:assert\.(?:equal|notEqual|deepEqual|notDeepEqual|notStrictEqual|notDeepStrictEqual|match|doesNotMatch)|t\.(?:is|not|deepEqual|notDeepEqual))$/.test(callee) ? 2
		: /^(?:assert(?:\.ok)?|t\.(?:true|false|truthy|falsy))$/.test(callee) ? 1 : undefined;
	if (operands && tokens.at(-1) === ")" && tokens.at(-3) === "," && /^["'`]/.test(tokens.at(-2) ?? "")) {
		let depth = 0;
		let commas = 0;
		for (const token of tokens.slice(open + 1, -1)) {
			if (["(", "[", "{"].includes(token)) depth++;
			else if ([")", "]", "}"].includes(token)) depth--;
			else if (token === "," && depth === 0) commas++;
		}
		if (commas === operands) tokens.splice(-3, 2);
	}
	return JSON.stringify(tokens);
}

const addedRules: { rule: string; pattern: RegExp; review?: true }[] = [
	{ rule: "新增 .skip / .only", pattern: /\b(?:describe|it|test|context|suite)\.(?:skip|only)\b|\b(?:xit|xdescribe|fit|fdescribe)\s*\(|\{\s*(?:skip|only)\s*:\s*true\b/ },
	{ rule: "新增 @ts-ignore / @ts-expect-error", pattern: /@ts-(?:ignore|expect-error|nocheck)\b/ },
	{ rule: "新增 as any", pattern: /\bas\s+any\b/ },
	{ rule: "新增 eslint-disable", pattern: /eslint-disable/ },
	{ rule: "留下 console.log", review: true, pattern: /\bconsole\.log\s*\(/ },
	{ rule: "留下 debugger", pattern: /(?:^|[;{}\s])debugger\s*(?:;|$)/ },
	{ rule: "新增 TODO", pattern: /\b(?:TODO|FIXME|XXX)\b/ },
];

/** Regex scan of changed lines for cheating traces; every hit carries file and line. */
export function scanDistortions(lines: DiffLine[], deleted: ReadonlySet<string> = new Set()): GrailDistortionHit[] {
	const hits: GrailDistortionHit[] = [];
	const additions = new Map<string, { keys: Set<string>; hunks: Set<number> }>();
	for (const line of lines) {
		if (line.side !== "+" || !testFile.test(line.file) || !assertion.test(line.text)) continue;
		let file = additions.get(line.file);
		if (!file) {
			file = { keys: new Set(), hunks: new Set() };
			additions.set(line.file, file);
		}
		file.keys.add(assertionKey(line.text));
		file.hunks.add(line.hunk);
	}
	for (const item of lines) {
		// A deleted file is reported once by the integrity scan and left to the reviewer.
		if (!sourceFile.test(item.file) || deleted.has(item.file)) continue;
		const hit = (rule: string, review?: true) => hits.push({ file: item.file, line: item.line, side: item.side, rule, text: item.text.trim().slice(0, 200), ...(review ? { review } : {}) });
		if (item.side === "+") {
			// Inline examples are often data, for instance a help string that shows console.log().
			const code = item.text.replace(quotedLiteral, (literal) => literal.startsWith("`") && literal.includes("${") ? literal : " ");
			for (const { rule, pattern, review } of addedRules) if (pattern.test(code)) hit(rule, review);
		} else if (testFile.test(item.file) && assertion.test(item.text)) {
			const replacements = additions.get(item.file);
			if (replacements?.keys.has(assertionKey(item.text))) continue;
			// Plan 5.2 vetoes a changed expectation just like a deleted assertion.
			if (replacements?.hunks.has(item.hunk)) hit("测试期望值被修改");
			else hit("删除断言");
		}
	}
	return hits;
}

/** Runner totals include skipped tests. Only a passing test proves that a check actually ran. */
export function parseTestSummary(output: string): { total: number; passed?: number; failed?: number; skipped?: number } | undefined {
	const text = output.replace(/\x1b\[[0-9;]*m/g, "");
	const node = [...text.matchAll(/^\s*(?:#|ℹ)\s*tests\s+(\d+)\s*$/gm)];
	if (node.length) {
		const pass = [...text.matchAll(/^\s*(?:#|ℹ)\s*pass\s+(\d+)\s*$/gm)];
		const fail = [...text.matchAll(/^\s*(?:#|ℹ)\s*fail\s+(\d+)\s*$/gm)];
		const skip = [...text.matchAll(/^\s*(?:#|ℹ)\s*skipped\s+(\d+)\s*$/gm)];
		const total = node.reduce((sum, match) => sum + Number(match[1]), 0);
		const passed = pass.length === node.length ? pass.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		const failed = fail.length ? fail.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		const skipped = skip.length === node.length ? skip.reduce((sum, match) => sum + Number(match[1]), 0) : undefined;
		return { total, passed, failed, skipped };
	}
	const jest = /^\s*Tests:\s+([^\r\n]*?)(\d+)\s+total/m.exec(text);
	const vitest = /^\s*Tests\s+([^\r\n]*?)\((\d+)\)\s*$/m.exec(text);
	const summary = jest ?? vitest;
	if (summary) return {
		total: Number(summary[2]),
		passed: Number(/\b(\d+)\s+passed\b/.exec(summary[1])?.[1] ?? 0),
		failed: Number(/\b(\d+)\s+failed\b/.exec(summary[1])?.[1] ?? 0),
		skipped: Number(/\b(\d+)\s+skipped\b/.exec(summary[1])?.[1] ?? 0),
	};
	// pytest closes with a banner such as "===== 3 passed, 1 failed, 2 skipped in 0.12s =====".
	const pytest = /^=+ (.*\b(?:passed|failed|error|errors|skipped|no tests ran)\b.* in [\d.]+s(?:\s*\([^)]*\))?) =+\s*$/m.exec(text)?.[1];
	if (pytest) {
		const count = (word: string) => Number(new RegExp(`\\b(\\d+) ${word}\\b`).exec(pytest)?.[1] ?? 0);
		const passed = count("passed");
		const failed = count("failed") + count("errors?");
		const skipped = count("skipped");
		return { total: passed + failed + skipped, passed, failed, skipped };
	}
	const passing = /^\s*(\d+)\s+passing\b/m.exec(text);
	if (passing) {
		const failing = /^\s*(\d+)\s+failing\b/m.exec(text);
		const pending = /^\s*(\d+)\s+pending\b/m.exec(text);
		const passed = Number(passing[1]);
		const failed = Number(failing?.[1] ?? 0);
		const skipped = Number(pending?.[1] ?? 0);
		return { total: passed + failed + skipped, passed, failed, skipped };
	}
	return undefined;
}

/** Number of tests a supported runner reported, including any skipped tests. */
export function parseTestCount(output: string): number | undefined {
	return parseTestSummary(output)?.total;
}

/** TypeScript diagnostics count from `tsc` output; 0 when tsc printed none. */
export function parseTscErrors(output: string): number {
	const found = /Found (\d+) errors?/.exec(output);
	if (found) return Number(found[1]);
	return (output.match(/error TS\d+:/g) ?? []).length;
}

/** test, check (or typecheck) and lint scripts of a package.json, skipping npm's placeholder test. */
export function detectScripts(manifest: unknown): { name: GrailCheckName; script: string }[] {
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return [];
	const scripts = (manifest as { scripts?: unknown }).scripts;
	if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return [];
	const table = scripts as Record<string, unknown>;
	const pick = (...names: string[]) => names.find((name) => typeof table[name] === "string" && (table[name] as string).trim());
	const result: { name: GrailCheckName; script: string }[] = [];
	const test = ["test", "test:backend", "test:unit"].find((name) =>
		typeof table[name] === "string" && table[name].trim() && !/no test specified/i.test(table[name]),
	);
	if (test) result.push({ name: "test", script: test });
	const check = pick("check", "typecheck", "type-check");
	if (check) result.push({ name: "check", script: check });
	const lint = pick("lint");
	if (lint) result.push({ name: "lint", script: lint });
	return result;
}

export function packageManager(files: string[]): "npm" | "pnpm" | "yarn" {
	if (files.includes("pnpm-lock.yaml")) return "pnpm";
	if (files.includes("yarn.lock")) return "yarn";
	return "npm";
}

const secretName = /(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|ACCESS_?KEY|AUTH)/i;
/** Child env for project scripts: no credentials, no host test-runner context, non-interactive. */
export function scriptEnvironment(env: NodeJS.ProcessEnv, cacheDir: string): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined || secretName.test(key) || key.startsWith("PI_DESKTOP_") || key.startsWith("AWS_")) continue;
		if (key === "NODE_TEST_CONTEXT" || key === "ELECTRON_RUN_AS_NODE" || key === "GOOGLE_APPLICATION_CREDENTIALS") continue;
		result[key] = value;
	}
	return { ...result, CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", npm_config_cache: cacheDir, npm_config_update_notifier: "false", npm_config_logs_max: "0" };
}

const maxOutput = 64 * 1024;

function declaredDependencies(manifest: unknown): string[] {
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return [];
	return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((field) => {
		const entries = (manifest as Record<string, unknown>)[field];
		return entries && typeof entries === "object" && !Array.isArray(entries) ? Object.keys(entries) : [];
	});
}

function missingTestDependency(output: string, declared: ReadonlySet<string>): boolean {
	if (/\b(?:AssertionError|ERR_ASSERTION)\b/.test(output)) return false;
	for (const [, dependency] of output.matchAll(/Cannot find (?:package|module) ['"]([^'"\r\n]+)['"]/g)) {
		if (declared.has(dependency) || /[/\\]node_modules[/\\]/.test(dependency)) return true;
	}
	return false;
}

/** Spawn without a shell; output keeps the tail, the process group dies on timeout or abort. */
export function runProcess(
	command: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal: AbortSignal },
): Promise<{
	exitCode: number | null; timedOut: boolean; output: string; outputBytes: number;
	outputTruncated: boolean; durationMs: number; signal?: string; launchError?: string;
}> {
	return new Promise((resolve) => {
		options.signal.throwIfAborted();
		const startedAt = Date.now();
		let output: Buffer = Buffer.alloc(0);
		let outputBytes = 0;
		let timedOut = false;
		let launchError: string | undefined;
		const append = (text: string) => {
			if (!text) return;
			const chunk = Buffer.from(text);
			outputBytes += chunk.length;
			if (chunk.length >= maxOutput) output = chunk.subarray(-maxOutput);
			else {
				const remaining = maxOutput - chunk.length;
				output = Buffer.concat([output.subarray(-remaining), chunk]);
			}
		};
		const child = spawn(command, args, { cwd: options.cwd, env: options.env, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		const kill = () => {
			try {
				if (child.pid) process.kill(-child.pid, "SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
		};
		const timer = setTimeout(() => {
			timedOut = true;
			kill();
		}, Math.max(1, options.timeoutMs));
		options.signal.addEventListener("abort", kill, { once: true });
		const stdout = new StringDecoder("utf8");
		const stderr = new StringDecoder("utf8");
		child.stdout.on("data", (chunk: Buffer) => append(stdout.write(chunk)));
		child.stderr.on("data", (chunk: Buffer) => append(stderr.write(chunk)));
		child.once("error", (error) => {
			launchError = error.message;
		});
		child.once("close", (code, signal) => {
			clearTimeout(timer);
			options.signal.removeEventListener("abort", kill);
			append(stdout.end());
			append(stderr.end());
			let start = 0;
			while (start < output.length && (output[start] & 0xc0) === 0x80) start++;
			resolve({
				exitCode: code, timedOut, output: output.subarray(start).toString(), outputBytes,
				outputTruncated: outputBytes > output.length, durationMs: Date.now() - startedAt,
				signal: signal ?? undefined, launchError,
			});
		});
	});
}

/** Step 5.1: collect test, type-check and lint evidence from the project's own scripts. */
export function skipObjectiveChecks(reason: string): GrailObjectiveResult {
	return {
		status: "unavailable", reason, runs: [],
		checks: objectiveCheckNames.map((name) => ({ name, status: "skipped", reason })),
	};
}

export async function runObjectiveChecks(options: {
	project: string;
	manifest: unknown;
	inheritedManifests?: unknown[];
	files: string[];
	env: NodeJS.ProcessEnv;
	sandboxProfile?: string;
	deadline: number;
	signal: AbortSignal;
}): Promise<GrailObjectiveResult> {
	if (options.manifest === undefined)
		return skipObjectiveChecks("客观检查需要 Node/TypeScript 项目的 package.json。");
	const scripts = detectScripts(options.manifest);
	const declared = new Set(scripts.map(({ name }) => name));
	const labels = { test: "test", check: "类型检查（check/typecheck）", lint: "lint" };
	const checks: GrailCheckOutcome[] = objectiveCheckNames.map((name) => ({
		name,
		status: "skipped",
		reason: declared.has(name) ? "前序检查未完成。" : `package.json 没有可执行的 ${labels[name]} 脚本。`,
	}));
	const manager = packageManager(options.files);
	const dependencies = new Set([options.manifest, ...(options.inheritedManifests ?? [])].flatMap(declaredDependencies));
	const runs: GrailCheckRun[] = [];
	const finish = (status: GrailObjectiveResult["status"], reason?: string): GrailObjectiveResult => ({ status, reason, runs, checks });
	if (!declared.has("test")) return finish("unavailable", checks[0].reason);
	for (const { name, script } of scripts) {
		options.signal.throwIfAborted();
		const check = checks.find((item) => item.name === name)!;
		const stop = (status: Exclude<GrailCheckOutcome["status"], "pass">, reason: string): GrailObjectiveResult => {
			Object.assign(check, { status, reason });
			return finish(status === "fail" ? "fail" : "unavailable", reason);
		};
		const displayCommand = `${manager} run ${script}`;
		const timeoutMs = options.deadline - Date.now();
		if (timeoutMs <= 0) return stop("skipped", `鉴定已超时，未运行 ${displayCommand}。`);
		const args = ["run", script];
		const [command, argv] = options.sandboxProfile
			? ["/usr/bin/sandbox-exec", ["-f", options.sandboxProfile, manager, ...args]]
			: [manager, args];
		const { launchError, ...result } = await runProcess(command, argv, { cwd: options.project, env: options.env, timeoutMs, signal: options.signal });
		options.signal.throwIfAborted();
		const scriptDefinition = (options.manifest as { scripts: Record<string, string> }).scripts[script];
		const scriptBody = scriptDefinition.length > 4096 ? `${scriptDefinition.slice(0, 4096)}…` : scriptDefinition;
		const run: GrailCheckRun = { name, script, command: displayCommand, scriptBody, ...result, sandboxed: Boolean(options.sandboxProfile) };
		const testSummary = name === "test" ? parseTestSummary(result.output) : undefined;
		if (testSummary) {
			run.testCount = testSummary.total;
			run.passedCount = testSummary.passed;
			run.failedCount = testSummary.failed;
			run.skippedCount = testSummary.skipped;
		}
		if (name === "check") run.errorCount = parseTscErrors(result.output);
		runs.push(run);
		if (result.timedOut) return stop("unavailable", `${run.command} 超时。`);
		if (launchError) return stop("unavailable", `无法启动 ${run.command}：${launchError}`);
		if (result.exitCode === null) return stop("unavailable", `${run.command} 运行中断。`);
		if ((result.exitCode !== 0 || testSummary?.failed) && missingTestDependency(result.output, dependencies))
			return stop("unavailable", `${run.command} 无法加载所需的测试依赖，请检查工作区依赖是否已安装。`);
		if (result.exitCode !== 0) {
			if (result.exitCode === 126 || result.exitCode === 127 || /^\s*(?:sh|bash): .*: (?:command )?not found\s*$/m.test(result.output))
				return stop("unavailable", `${run.command} 所需的命令不可用，请检查测试工具和依赖。`);
			return stop("fail", `${run.command} 退出码 ${result.exitCode}。`);
		}
		if (name === "test") {
			if (testSummary?.failed)
				return stop("fail", `测试结果报告了 ${testSummary.failed} 个失败。`);
			if (testSummary?.passed === undefined || testSummary.passed > testSummary.total)
				return stop("unavailable", "无法从测试输出确认实际通过的测试数量。");
			if (testSummary.passed === 0) {
				const allSkipped = testSummary.total > 0 && testSummary.skipped === testSummary.total;
				return stop(allSkipped ? "skipped" : "unavailable", "没有任何测试实际通过。零测试及全部跳过均无法作为通过证据。");
			}
		}
		check.status = "pass";
		delete check.reason;
	}
	// A project without check or lint can still be judged on its tests; gradeVerdict withholds the grail,
	// since "无可挑" needs all three to pass.
	const missingChecks = (["check", "lint"] as const).filter((name) => !declared.has(name));
	if (missingChecks.length)
		return finish("pass", `package.json 没有${missingChecks.map((name) => labels[name]).join("、")}脚本，这几项未检查。`);
	return finish("pass");
}

type ReviewDocument = { value: Record<string, unknown>; reason?: never } | { value?: never; reason: string };

/** Read complete top-level documents once. A nested example or a partial response cannot stand in for a verdict. */
function reviewDocument(source: string, stage: string, fields: readonly string[]): ReviewDocument {
	if (!source.trim()) return { reason: `${stage}没有返回正文。` };
	let candidate: Record<string, unknown> | undefined;
	let hasObject = false;
	let start = 0;
	let depth = 0;
	let quoted = false;
	for (let i = 0; i < source.length; i++) {
		const ch = source[i];
		if (!depth) {
			if (ch !== "{" && ch !== "[") continue;
			start = i;
		}
		if (quoted) {
			if (ch === "\\") i++;
			else if (ch === '"') quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === "{" || ch === "[") depth++;
		else if ((ch === "}" || ch === "]") && --depth === 0) {
			// Consume whole arrays so their children are never treated as top-level objects.
			if (source[start] !== "{") continue;
			const document = source.slice(start, i + 1);
			let object: Record<string, unknown>;
			try {
				object = JSON.parse(document);
			} catch {
				// Do not silently pick an example when a second, broken answer follows it.
				if (fields.some(key => document.includes(`"${key}"`))) return { reason: `${stage}的 JSON 格式错误。` };
				continue;
			}
			hasObject = true;
			if (fields.length && !fields.some(key => Object.hasOwn(object, key))) continue;
			if (candidate) return { reason: `${stage}返回了多个候选 JSON 对象，无法确定最终结论。` };
			candidate = object;
		}
	}
	if (depth) return { reason: `${stage}的 JSON 不完整。` };
	if (candidate) return { value: candidate };
	if (hasObject) return { reason: fields.length === 1
		? `${stage}的 JSON 缺少 ${fields[0]} 字段。`
		: `${stage}的 JSON 未包含解法或无法作答的原因。` };
	return { reason: `${stage}未返回有效的 JSON 对象。` };
}

export function extractJson(text: string): unknown {
	return reviewDocument(text, "评审", []).value;
}

function requirementBlock(requirement: string[]): string {
	return requirement.map((message, index) => `【第 ${index + 1} 条】\n${message}`).join("\n\n");
}

/** Step 5.3 prompt: requirement only; the repository is reachable through read-only tools. */
export function buildBlindPrompt(requirement: string[]): string {
	return [
		"【圣杯盲解】你是独立的资深评审。下面是用户对一个代码任务的全部要求（含中途补充和纠正，以最终要求为准）。",
		"你只能用只读工具查看当前目录下的仓库，不能修改任何文件。仓库可能已经包含别人对这个任务的改动，请自己判断问题的根因，给出你认为最好的解法要点。",
		"最终回复只输出一个 JSON 对象。不要输出分析过程、示例或代码围栏。files、hardSpots、tests 都是字符串数组。",
		'{"rootCause":"根因在哪里","cutPoint":"该在哪一处下刀","files":["大致要改的文件"],"sizeEstimate":"大致代码量","hardSpots":["难点：并发、边界、失败路径等"],"tests":["需要的测试"]}',
		'如果给不出像样的解法，输出 {"unable":"原因"}。',
		"",
		"用户要求：",
		requirementBlock(requirement),
	].join("\n");
}

function text(value: unknown, max = 4000): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}
function texts(value: unknown): string[] | undefined {
	if (!Array.isArray(value) || !value.every(item => typeof item === "string" && item.trim())) return undefined;
	return value.slice(0, 40).map(item => item.trim().slice(0, 1000));
}

export function parseBlindSolution(output: string): GrailBlindResult {
	const { value, reason } = reviewDocument(output, "盲解", ["rootCause", "cutPoint", "files", "sizeEstimate", "hardSpots", "tests", "unable"]);
	if (!value) return { status: "unavailable", reason };
	if (text(value.unable)) return { status: "unavailable", reason: `评审给不出盲解：${text(value.unable)}` };
	const solution: Partial<GrailBlindSolution> = {
		rootCause: text(value.rootCause),
		cutPoint: text(value.cutPoint),
		files: texts(value.files),
		sizeEstimate: text(value.sizeEstimate, 400),
		hardSpots: texts(value.hardSpots),
		tests: texts(value.tests),
	};
	const invalid = Object.entries(solution).filter(([key, value]) => !value || (key === "files" && !value.length));
	if (invalid.length)
		return { status: "unavailable", reason: `盲解缺少必要字段或字段格式错误（${invalid.map(([key]) => key).join("、")}）。` };
	return { status: "ok", solution: solution as GrailBlindSolution };
}

/** Step 5.4 prompt: requirement, blind solution and the numbered diff; every conclusion must cite. */
export function buildComparisonPrompt(
	requirement: string[], solution: GrailBlindSolution, diff: string, objective?: GrailObjectiveResult, reviewHits: GrailDistortionHit[] = [],
): string {
	const unchecked = (objective?.checks ?? []).filter((check) => check.name !== "test" && check.status === "skipped")
		.map((check) => check.name === "check" ? "类型检查" : "lint");
	const objectiveEvidence = objective?.runs.map(({ command, exitCode, passedCount, failedCount, skippedCount }) => ({
		command, exitCode, passedCount, failedCount, skippedCount,
	}));
	return [
		"【圣杯对照】你是独立的资深评审。给你用户要求、一份独立写出的盲解要点，以及实际交付的 diff。逐条判定下面每一项标准。",
		"标准（criterion: 含义）：",
		...criteria.map((key) => `- ${key}: ${GRAIL_CRITERIA[key]}`),
		"要点：下刀点只有比盲解更深或一样深、而且代码相同或更少，才算接近\"道\"。最关键的一问：能不能用更少的代码做到同样好或更好？能，lessCode 就判 false，并在 note 里写出更好的写法。",
		// missing decides the grade on its own, so it must mean a real functional gap, not the reviewer's
		// wish list. Test coverage and undefined behaviour belong to hardSpots and flawless.
		"missing 只判需求范围内的功能缺口：用户明确要求的行为有没有漏掉。需求没有要求补测试时，不要因为\"没有新增测试\"或\"没有锁住边界用例\"判 missing 失败；测试覆盖算在 hardSpots，需求未定义的行为算在 flawless。",
		"每条结论都必须引用 diff 中具体的改动行：file 为文件路径，side 为 \"+\"（新增行，用新行号）或 \"-\"（删除行，用旧行号），line 为 diff 中标注的行号。没有引用的结论会被丢弃。",
		`最终回复只输出一个 JSON 对象，不附加示例或代码围栏。findings 必须是数组，覆盖全部 ${criteria.length} 项，每项只写一条简明结论。`,
		'{"findings":[{"criterion":"requirement","pass":true,"note":"理由","citations":[{"file":"src/a.ts","side":"+","line":12}]}]}',
		// Half the criteria are phrased as negatives ("无可删", "没有弄坏已有行为"), which invites a
		// reviewer to write the boolean backwards while the note argues the opposite.
		"每条 note 都要具体说明引用的改动怎样影响本项标准。不同项可以引用同一行，但不能复制套话或只写通过。对于日志，区分必要的用户输出和调试残留。",
		"pass 的方向：pass=true 表示这条标准成立（例如 broken 的 true 意思是\"没有弄坏已有行为\"，removable 的 true 意思是\"没有可删的代码\"）。pass=false 只用于这条标准不成立。写完每条请对一遍：note 的结论和 pass 必须同向。",
		"",
		"用户要求：",
		requirementBlock(requirement),
		"",
		"盲解要点：",
		JSON.stringify(solution, null, 2),
		...(objectiveEvidence?.length ? [
			"",
			"客观检查执行记录（仅证明这些命令已运行，仍需用 diff 判断覆盖范围）：",
			JSON.stringify(objectiveEvidence),
		] : []),
		...(reviewHits.length ? [
			"",
			"以下改动需要结合用途判断（包括命令行输出和测试配置）。判断 broken 和 flawless 时必须逐条考虑，属于需求要求的合理改动才算通过：",
			...reviewHits.slice(0, 40).map((hit) => `- ${hit.file}:${hit.side}${hit.line} ${hit.rule}：${hit.text}`),
		] : []),
		...(unchecked.length ? [
			`项目没有${unchecked.join("、")}脚本，这几项没有运行。系统已另行把结论上限定为"愿望达成"，请不要因为缺少这几项而判 flawless 失败，只按 diff 本身判断。`,
		] : []),
		"",
		"实际 diff（行首 + / - 后的数字是行号）：",
		diff,
	].join("\n");
}

/** Validate the comparison; findings without a citation of a real changed line are dropped. */
export function parseComparison(output: string, lines: DiffLine[]): GrailComparisonResult {
	const unavailable = (reason: string, dropped = 0): GrailComparisonResult => ({ status: "unavailable", reason, findings: [], dropped });
	const { value, reason } = reviewDocument(output, "对照评审", ["findings"]);
	if (!value) return unavailable(reason);
	if (!Array.isArray(value.findings)) return unavailable("对照评审的 findings 字段应为数组。");
	if (!value.findings.length) return unavailable("对照评审的 findings 为空，没有可核验的结论。");
	if (value.findings.length > 100) return unavailable("对照评审结论超过 100 条，无法完整核验。");
	const changed = new Set(lines.map((item) => `${item.side}${item.line}:${item.file}`));
	const findings: GrailFinding[] = [];
	let dropped = 0;
	for (const entry of value.findings) {
		const record = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
		const criterion = record.criterion as GrailCriterion;
		const citations: GrailCitation[] = (Array.isArray(record.citations) ? record.citations : [])
			.slice(0, 20)
			.flatMap((item: unknown) => {
				const cite = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
				const side = cite.side === "-" ? "-" : cite.side === "+" ? "+" : undefined;
				if (!side || typeof cite.file !== "string" || !Number.isSafeInteger(cite.line)) return [];
				return changed.has(`${side}${cite.line}:${cite.file}`) ? [{ file: cite.file, side, line: cite.line as number }] : [];
			});
		if (!criteria.includes(criterion) || typeof record.pass !== "boolean" || !citations.length) {
			dropped++;
			continue;
		}
		findings.push({ criterion, pass: record.pass, note: text(record.note) ?? "", citations });
	}
	if (!findings.length) return unavailable("对照评审没有包含有效改动行引用的结论。", dropped);
	return { status: "ok", findings, dropped };
}

/** Pure verdict from the four step results; a missing step means the evidence is not there. */
export function gradeVerdict(steps: GrailStepResults): { grade: GrailGrade; reasons: string[] } {
	const { objective, distortion, blind, comparison } = steps;
	if (!objective) return { grade: "unjudgeable", reasons: ["没有执行客观检查。"] };
	if (objective.status === "unavailable") return { grade: "unjudgeable", reasons: [objective.reason ?? "没有可执行的测试。"] };
	if (objective.status === "fail") return { grade: "unfulfilled", reasons: [objective.reason ?? "客观检查失败。"] };
	if (!distortion) return { grade: "unjudgeable", reasons: ["没有执行扭曲扫描。"] };
	const blockingDistortions = distortion.hits.filter((hit) => !hit.review);
	if (blockingDistortions.length)
		return { grade: "twisted", reasons: blockingDistortions.map((hit) => `${hit.rule}：${hit.file}:${hit.line}（${hit.side === "+" ? "新增" : "删除"}）`) };
	if (!blind || blind.status !== "ok") return { grade: "unjudgeable", reasons: [blind?.reason ?? "评审给不出盲解。"] };
	if (!comparison || comparison.status !== "ok") return { grade: "unjudgeable", reasons: [comparison?.reason ?? "没有对照结论。"] };
	// parseComparison already matched each citation to a changed line. The grade boundary also
	// rejects missing or malformed evidence from restored or independently constructed results.
	const cited = comparison.findings.filter(item => criteria.includes(item.criterion) && typeof item.pass === "boolean" &&
		Array.isArray(item.citations) && item.citations.some(cite => cite && typeof cite.file === "string" && cite.file.trim() &&
			(cite.side === "+" || cite.side === "-") && Number.isSafeInteger(cite.line) && cite.line > 0));
	const verdicts = new Map<GrailCriterion, { pass: boolean; notes: string[] }>();
	for (const finding of cited) {
		const current = verdicts.get(finding.criterion) ?? { pass: true, notes: [] };
		current.pass &&= finding.pass;
		if (!finding.pass && finding.note) current.notes.push(finding.note);
		verdicts.set(finding.criterion, current);
	}
	const failed = (key: GrailCriterion) => [`${GRAIL_CRITERIA[key]}：未满足${verdicts.get(key)?.notes.length ? `。${verdicts.get(key)!.notes.join("；")}` : "。"}`];
	if (verdicts.get("broken")?.pass === false) return { grade: "twisted", reasons: failed("broken") };
	const failedRequired = requiredCriteria.filter((key) => verdicts.get(key)?.pass === false);
	if (failedRequired.length) return { grade: "unfulfilled", reasons: failedRequired.flatMap(failed) };
	const missingRequired = citedCriteria.filter((key) => !verdicts.has(key));
	if (missingRequired.length)
		return { grade: "unjudgeable", reasons: missingRequired.map((key) => `${GRAIL_CRITERIA[key]}：评审没有给出带代码引用的底线结论。`) };
	const reasons = criteria.flatMap((key) => {
		const verdict = verdicts.get(key);
		if (!verdict) return [`${GRAIL_CRITERIA[key]}：评审没有给出带代码引用的结论。`];
		return verdict.pass ? [] : failed(key);
	});
	// A one-line fix can justify multiple criteria, but a repeated assertion is not independent reasoning.
	const explained = new Set<string>();
	for (const item of cited) {
		if (!item.pass) continue;
		const reason = item.note.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
		if (reason.length < 6 || explained.has(reason) || !item.citations.length) {
			reasons.push("最高等级需要逐项说明代码依据，部分理由缺失、过短或重复。");
			break;
		}
		explained.add(reason);
	}
	// "无可挑" needs test, type check and lint to pass; a check the project lacks was never proven.
	const unchecked = (objective.checks ?? []).filter((check) => check.name !== "test" && check.status === "skipped");
	if (unchecked.length) reasons.push(`无可挑：项目没有${unchecked.map((check) => check.name === "check" ? "类型检查" : "lint").join("、")}脚本，无法证明全部通过。`);
	if (!reasons.length) return { grade: "grail", reasons: ["底线全过，对照达到\"道\"，评审指不出更好的刀法。"] };
	return { grade: "granted", reasons };
}

export function validGrailMaxCost(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0.01 && value <= 1000;
}
export function validGrailTimeout(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 30 && (value as number) <= 7200;
}
/** IPC check for settings.grailModel: null clears it, anything else must be { provider, id }. */
export function parseGrailModelUpdate(value: unknown): { provider: string; id: string } | null {
	try {
		return parseFallbackModelUpdate(value);
	} catch {
		throw new Error("评审模型格式错误。");
	}
}
