import { randomUUID } from "node:crypto";
import { configRevision, readMatchingConfig, managedDirectory, managedFile, writeManagedFile } from "./managed-path.ts";
import { readFile, readdir, rename, rm, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

export type SkillScope = "user" | "project";
export type SkillEntryScope = SkillScope | "bundled";

export interface SkillDefinitionEntry {
	revision?: string;
	id: string;
	name: string;
	description: string;
	body: string;
	scope: SkillEntryScope;
	kind: "skill" | "command";
	sourceDir: string;
	filePath: string;
	editable: boolean;
	estimatedTokens: number;
	/** Frontmatter `disable-model-invocation: true`; forbids preloading into subagents. */
	disableModelInvocation?: boolean;
	/** Frontmatter `context: fork`; executes the skill in an isolated sub-agent. */
	context?: "fork";
	/** Optional frontmatter `agent:` specifying the sub-agent type when `context: fork` is set. */
	agent?: string;
}

export interface SkillSaveInput {
	revision?: string;
	name: string;
	description: string;
	body: string;
	scope: SkillScope;
	project?: string;
	context?: "fork";
	agent?: string;
}

export interface SkillRemoveInput {
	revision?: string;
	name: string;
	scope: SkillScope;
	project?: string;
}

export interface RemovedSkill {
	name: string;
	scope: SkillScope;
	archive: string;
	removedAt: number;
}

const archivePattern = /^\.removed-(\d{13})-[a-f0-9-]{36}\.bak$/;
const namePattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Guides for WorkflowRun and worktree fan-out; delegated children cannot use either. */
export const ORCHESTRATION_SKILLS: ReadonlySet<string> = new Set(["batch", "workflow-authoring", "adversarial-review"]);
export const BUNDLED_SKILLS: readonly SkillDefinitionEntry[] = [
	modelSkill(
		"batch",
		"Split a large repository change (a migration, a rename across many files, the same fix in many modules) into independent units and run them in parallel in isolated worktrees",
		[
			"# /batch: parallel change orchestration",
			"",
			"Use this for one change that has to be made in many places, where each place can be done without the others.",
			"",
			"## 1. Understand before you split",
			"Read enough of the repository to know where the change lands and how it is tested. Find the project's type check and test commands. If one unit would need another's result first (a shared type that the rest import, a helper they all call), do that unit yourself before fanning out.",
			"",
			"## 2. Split into units that are truly independent",
			"Aim for 5 to 30 units. Two units are independent only if neither needs the other's result and they do not edit the same files. A unit that is too small wastes an agent; one that is too large defeats the parallelism. Group by module or directory when you can.",
			"",
			"## 3. Write the plan to the checklist",
			"Create one TodoCreate item per unit before starting any of them, so the user sees the whole plan. Put the unit's files and its acceptance criteria in the description. Mark each in_progress when its agent starts and completed when you have checked its result.",
			"",
			"## 4. Run the units",
			"For up to about 8 units, launch one Agent per unit in a single message, with isolation \"worktree\" and run_in_background true. For more, or when every unit needs the same verification step afterwards, write a WorkflowRun script that fans out with parallel().",
			"Brief each agent completely, since the prompt is its only context: the exact change, the files in its unit and only those, the checks to run before it reports, and what to return (files changed, check results, anything it could not do). Tell it not to touch files outside its unit.",
			"",
			"## 5. Check and report",
			"Read each agent's report as evidence, not proof. Look at the diff of any unit whose report is vague or whose checks failed. Tell the user which worktrees are ready to merge, which need attention and why. Do not merge on their behalf unless they asked.",
		],
	),
	modelSkill(
		"workflow-authoring",
		"How to write a WorkflowRun script: the API, determinism rules, resume behaviour and worked examples of fan-out, adversarial verification and loop-until-dry",
		[
			"# Writing a WorkflowRun script",
			"",
			"The script is the body of an async function. Use await directly. It runs in a sandbox with no file system, network or timers; all real work happens in the agents it starts.",
			"",
			"## API",
			"- `agent({prompt, description?, subagent_type?, model?, isolation?, schema?, key?})` starts one subagent and resolves to `{output, structuredOutput?, taskId, usage?, worktreeId?}`. `subagent_type` defaults to general-purpose; use Explore for read-only searching. `isolation` is \"worktree\" or \"shared\". With `schema` (a JSON Schema) the agent must call StructuredOutput, and `structuredOutput` holds the validated value; invalid output is retried up to five times.",
			"- `parallel([thunk, ...])` runs the thunks concurrently and resolves when all of them have. Pass functions (`() => agent(...)`), not promises.",
			"- `pipeline(value, step1, step2, ...)` passes a value through the steps one after another and resolves to the last result.",
			"- `phase(name, async () => {...})` groups the steps inside it under a heading in the progress view and resolves to the callback's result.",
			"- `log(...values)` shows a progress line. `budget()` resolves to `{spentCost, spentTokens, spawnedAgents, maxCost?, maxTokens?, maxAgents}`.",
			"- The script's return value is what you receive back from the tool.",
			"",
			"## Determinism and resume",
			"`Math.random()`, `Date.now()`, argless `new Date()`, `setTimeout`, `fetch`, `require` and `import` throw or are absent. Completed agent() steps are journaled by their position in the script, or by `key` when you pass one. A resumed run replays journaled steps instead of re-running them, so keep the order of agent() calls stable. Inside a loop whose length depends on earlier results, pass a `key` built from the item (for example the file path) so a step keeps its identity.",
			"",
			"## Briefing agents",
			"Each prompt is that agent's only context. Give it the goal, the exact files or scope, what to return and in what shape. When later code reads the result, pass a schema so you branch on fields instead of parsing prose.",
			"",
			"## Example: fan out, then verify each finding",
			"```js",
			"const FINDINGS = { type: 'object', properties: { findings: { type: 'array', items: { type: 'object', properties: { file: { type: 'string' }, line: { type: 'integer' }, claim: { type: 'string' } }, required: ['file', 'claim'] } } }, required: ['findings'] };",
			"const VERDICT = { type: 'object', properties: { refuted: { type: 'boolean' }, reason: { type: 'string' } }, required: ['refuted', 'reason'] };",
			"const areas = ['src/auth', 'src/api', 'src/storage'];",
			"const found = await phase('Find', () => parallel(areas.map((area) => () => agent({",
			"  description: `review ${area}`, subagent_type: 'Explore', schema: FINDINGS, key: `find:${area}`,",
			"  prompt: `Review ${area} for real defects. Report each with file, line and the concrete failure. Stay inside ${area}.`,",
			"}))));",
			"const all = found.flatMap((r) => r.structuredOutput.findings);",
			"log(`${all.length} candidate findings`);",
			"const checked = await phase('Verify', () => parallel(all.map((f, i) => () => parallel([0, 1, 2].map((n) => () => agent({",
			"  description: `refute ${i}.${n}`, subagent_type: 'Explore', schema: VERDICT, key: `verify:${f.file}:${f.line}:${n}`,",
			"  prompt: `Try to REFUTE this claim by reading the code. Default to refuted=true if you cannot confirm it.\\nClaim: ${f.claim}\\nLocation: ${f.file}:${f.line}`,",
			"}))).then((votes) => ({ ...f, survives: votes.filter((v) => !v.structuredOutput.refuted).length >= 2 })))));",
			"return checked.filter((f) => f.survives);",
			"```",
			"",
			"## Example: loop until nothing new turns up",
			"```js",
			"const seen = new Set();",
			"const kept = [];",
			"let dry = 0, round = 0;",
			"while (dry < 2 && round < 6) {",
			"  const r = await agent({ key: `round:${round}`, schema: FINDINGS, subagent_type: 'Explore',",
			"    prompt: `Find defects in src/ not already in this list:\\n${[...seen].join('\\n') || '(none yet)'}` });",
			"  const fresh = r.structuredOutput.findings.filter((f) => !seen.has(`${f.file}:${f.claim}`));",
			"  fresh.forEach((f) => seen.add(`${f.file}:${f.claim}`));",
			"  kept.push(...fresh);",
			"  dry = fresh.length ? 0 : dry + 1;",
			"  round++;",
			"}",
			"log(`stopped after ${round} rounds, ${kept.length} findings`);",
			"return kept;",
			"```",
			"Deduplicate against everything seen, not only what was kept, or a rejected finding comes back every round and the loop never ends.",
			"",
			"## Sizing",
			"Bound a run with budget.maxAgents and maxCost in the tool call. Report anything you capped or skipped; a silent limit reads as full coverage.",
		],
	),
	modelSkill(
		"adversarial-review",
		"Generate-then-refute orchestration for ultracode: competing design lenses with a judge and red team, area code review with an independent refuter per finding that tries to reproduce it, fix verification rounds and a coverage critic",
		[
			"# Adversarial review: generate, then refute",
			"",
			"Use this in the ultracode tier for design decisions, for reviewing code you or your agents wrote, and for checking fixes. One population of agents produces concrete claims; a second, independent population tries to kill each claim and defaults to rejecting it. Only what survives reaches the user. Load `workflow-authoring` first if you have not written a WorkflowRun script in this conversation.",
			"",
			"## Rules every brief carries",
			"Put these in a `RULES` constant and append it to every prompt:",
			"- Reviewers and refuters do not edit project files. Scratch files go only in their own worktree or in $TMPDIR.",
			"- No network, no SSH, no reading secret files (.env, keys, credentials).",
			"- Report only concrete defects with a failure path. No style notes, no \"consider\", no hypotheticals without inputs.",
			"- Every location is an absolute path with a line number.",
			"",
			"## Schemas",
			"Make vagueness impossible to submit: a finding without a failure scenario fails the schema and is retried.",
			"```js",
			"const FINDINGS = { type: 'object', required: ['findings'], properties: { findings: { type: 'array', items: { type: 'object',",
			"  required: ['file', 'line', 'severity', 'claim', 'failure_scenario', 'fix'],",
			"  properties: { file: { type: 'string' }, line: { type: 'integer' }, severity: { enum: ['high', 'medium', 'low'] },",
			"    claim: { type: 'string' }, failure_scenario: { type: 'string', minLength: 40 }, fix: { type: 'string' } } } } } };",
			"const VERDICT = { type: 'object', required: ['verdict', 'reason'], properties: {",
			"  verdict: { enum: ['CONFIRMED', 'PLAUSIBLE', 'REFUTED'] }, reason: { type: 'string' },",
			"  reproduced: { type: 'boolean' }, reproduction: { type: 'string' } } };",
			"```",
			"",
			"## Layer 1: design by competing lenses",
			"Before a non-trivial implementation. Collect the facts yourself first (existing code with file:line, constraints, the questions the design must answer) into `FACTS`; every designer gets the same facts.",
			"```js",
			"const LENSES = ['security-first', 'reuse-first (extend existing code, smallest new surface)', 'mvp-first (smallest change that fully meets the requirement)'];",
			"const designs = await phase('Design', () => parallel(LENSES.map((lens) => () => agent({",
			"  key: `design:${lens}`, subagent_type: 'Plan', schema: DESIGN, description: `design: ${lens}`,",
			"  prompt: `${FACTS}\\n\\nDesign this through the lens: ${lens}. Answer every question in FACTS. ${RULES}` }))));",
			"const judged = await phase('Judge', () => agent({ key: 'judge', subagent_type: 'Plan', schema: DESIGN,",
			"  prompt: `Score these designs on safety, fit with the existing code, effort and chance of success. Pick one as the base and graft in the strengths of the others. Return the final design.\\n${JSON.stringify(designs.map((d) => d.structuredOutput))}\\n${RULES}` }));",
			"const attack = await phase('Red team', () => agent({ key: 'redteam', subagent_type: 'Review', schema: FINDINGS,",
			"  prompt: `Break this design. Look for capability leaks, out-of-scope access, replay, unbounded cost, races, state leaks between sessions and gaps in redaction. Every finding needs the concrete failure path and a fix.\\n${JSON.stringify(judged.structuredOutput)}\\n${RULES}` }));",
			"return { design: judged.structuredOutput, attacks: attack.structuredOutput.findings };",
			"```",
			"Define `DESIGN` with the fields you need (decisions, files, changes, tests, risks). Resolve every red-team finding in the design before implementing, or tell the user why one is accepted.",
			"",
			"## Layer 2: review the code by area, then refute",
			"After implementing. Scout the diff yourself and split it into 3 to 5 AREAS that each own a concern and an exact file list (for example: state machine, secrets and isolation, permission gate, timeouts and concurrency). An area without a file list reviews nothing.",
			"```js",
			"const reviewed = await phase('Review', () => parallel(AREAS.map((a) => () => agent({",
			"  key: `review:${a.name}`, subagent_type: 'Review', schema: FINDINGS, description: `review ${a.name}`,",
			"  prompt: `Review only ${a.name}: ${a.focus}\\nFiles: ${a.files.join(', ')}\\nThe change: ${CHANGE}\\n${RULES}` }))));",
			"const candidates = reviewed.flatMap((r, i) => r.structuredOutput.findings.map((f) => ({ ...f, area: AREAS[i].name })));",
			"log(`${candidates.length} candidate findings`);",
			"const judged = await phase('Refute', () => parallel(candidates.map((f) => () => agent({",
			"  key: `refute:${f.file}:${f.line}:${f.claim.slice(0, 40)}`, subagent_type: 'general-purpose', schema: VERDICT, description: `refute ${f.file}:${f.line}`,",
			"  prompt: `You are a skeptic. Try to REFUTE this finding. Read the code and, where possible, reproduce it with a throwaway script or test in your worktree or $TMPDIR using the project's own code. Default to REFUTED when you cannot confirm it. CONFIRMED needs a reproduction or an unambiguous code path; PLAUSIBLE means the path is real but you could not run it.\\n${JSON.stringify(f)}\\n${RULES}` }).then((v) => ({ ...f, ...v.structuredOutput })))));",
			"const kept = judged.filter((f) => f.verdict !== 'REFUTED');",
			"return { kept, refuted: judged.filter((f) => f.verdict === 'REFUTED').map((f) => ({ file: f.file, line: f.line, claim: f.claim, reason: f.reason })) };",
			"```",
			"Refuters are general-purpose agents so they can run a reproduction; the host gives each its own worktree in a Git project, so do not pass `isolation` yourself. One refuter per finding is the default: a single skeptic over many findings skims. For high-severity findings that are expensive to get wrong, use three refuters and keep the finding when at least two do not refute it.",
			"",
			"## Layer 3: verify the fixes",
			"After fixing the kept findings, do not assume the fixes are right. List each fix with the finding it answers in `FIXES`, then rerun Layer 2 with the same AREAS and this review prompt: `Check whether each of these fixes is correct and complete, and find what they missed, including new defects the fixes introduced.` Refute each new finding independently as above. Stop when a round produces no CONFIRMED finding, or after three rounds; report anything still open.",
			"",
			"## Coverage critic",
			"The areas decide what gets looked at. Before the last report, run one agent that receives the diff, the AREAS and the kept findings and answers only: which changed files or concerns did no area own, and what defect classes were not checked (malformed input variants, error paths, restart and resume, concurrent callers, cleanup). Review those gaps with one more area if they are real.",
			"",
			"## Sizing and reporting",
			"A Layer 2 round costs about areas + candidates agents. Pass `budget.maxAgents` and `maxCost` in the tool call and call `budget()` between phases; if candidates exceed what the budget allows, refute high and medium first and say which low ones were not checked.",
			"Report to the user: the kept findings by severity with file:line, failure scenario and whether it was reproduced; how many were refuted and why in one line each; what the coverage critic flagged; and anything skipped for budget. Never present unrefuted output as verified.",
		],
	),
	bundledSkill(
		"code-review",
		"Review the current diff, a pull request number, a branch or a path for correctness bugs, then report verified findings ranked by severity",
		[
			"# /code-review",
			"",
			"Review code changes for real defects. Do not edit files unless the arguments contain `--fix`.",
			"",
			"## 1. Pick the target from the arguments",
			"- No arguments: the uncommitted work. Run `git status --porcelain` and `git diff HEAD`; read untracked files that `git status` lists. If there is nothing, review the commits on this branch that are not on the default branch (`git merge-base HEAD origin/HEAD` or `main`).",
			"- A number such as `123` or a pull request URL: run `gh pr view <n>` and `gh pr diff <n>`. If `gh` is missing or not signed in, say so and stop.",
			"- A branch name: `git diff $(git merge-base HEAD <branch>)...<branch>`.",
			"- A file or directory path: review that code as it is now.",
			"",
			"## 2. Find candidate problems",
			"Read every changed hunk together with enough surrounding code to understand it: callers, callees, types and tests. For a diff larger than about 400 lines, split the files into 2–5 groups and start one `Agent` with `subagent_type: \"Explore\"` per group in parallel; ask each for concrete defects with file and line, not style notes.",
			"Look for: wrong logic or conditions, off-by-one errors, null or undefined access, unhandled errors and rejected promises, race conditions, resource leaks, broken contracts between caller and callee, missing input validation at trust boundaries, security problems, and behaviour changes the change did not intend. Also note duplicated code that an existing helper already covers.",
			"",
			"## 3. Verify",
			"For each candidate, re-read the code and try to prove it wrong. Keep it only if you can name concrete inputs or a state that produce wrong output, a crash or data loss. Drop anything you cannot confirm, pure style preferences, and issues in code the change did not touch.",
			"",
			"## 4. Report",
			"Reply in the user's language. List the findings most severe first. For each: severity (high / medium / low), `path:line`, one sentence on the defect, the failure scenario, and a suggested fix. If nothing survived verification, say so plainly and mention what you checked.",
			"With `--fix`: after the report, apply the fixes for the verified findings, run the project's type check and tests if they exist, and report the results.",
		],
	),
	bundledSkill(
		"security-review",
		"Security review of the pending changes on the current branch: injection, authorization, secrets, path traversal and other exploitable issues",
		[
			"# /security-review",
			"",
			"Review the pending changes for exploitable security vulnerabilities. Do not edit files.",
			"",
			"## Scope",
			"Use the arguments as the target if given (pull request number, branch or path). Otherwise review `git diff HEAD` plus untracked files, or, when the tree is clean, the commits on this branch that are not on the default branch.",
			"",
			"## What to look for",
			"- Injection: SQL, shell commands built from strings, template, LDAP, XPath, header and log injection.",
			"- Authentication and authorization: missing checks, privilege escalation, insecure direct object references, session handling.",
			"- Secrets: keys, tokens or passwords in code, logs, URLs or error messages.",
			"- File system: path traversal, unsafe symlink handling, writing outside the intended directory, insecure temporary files.",
			"- Network: SSRF, open redirects, disabled TLS verification, CORS that is too broad.",
			"- Data handling: unsafe deserialization, prototype pollution, XSS, unsafe `eval` or dynamic `require`, missing output encoding.",
			"- Cryptography: weak algorithms, predictable randomness for security values, hard-coded keys or IVs.",
			"",
			"## Rules",
			"Trace each candidate from an attacker-controlled input to the dangerous sink and confirm that no validation stops it on the way. Keep only findings you are at least 80% confident are exploitable. Leave out denial of service through resource exhaustion, rate limiting, theoretical issues without a concrete path, missing hardening that is not itself a vulnerability, and code the change did not touch.",
			"",
			"## Report",
			"Reply in the user's language. For each finding: severity (high / medium), category, `path:line`, the attack scenario with the input an attacker controls, and a concrete fix. If you found nothing that meets the bar, say so and list the areas you checked.",
		],
	),
	bundledSkill(
		"simplify",
		"Review the changed code for reuse, simplification and efficiency, then apply the cleanups without changing behaviour",
		[
			"# /simplify",
			"",
			"Clean up the changed code without changing what it does. This is a quality pass, not a bug hunt; suggest `/code-review` for that.",
			"",
			"## 1. Target",
			"Use the arguments as the target if given (path, branch or pull request number). Otherwise use `git diff HEAD` plus untracked files.",
			"",
			"## 2. Look for",
			"- Reuse: new code that duplicates an existing helper, utility or component in the repository. Search for it before concluding.",
			"- Simplification: needless indirection, dead code, redundant conditions, copy-pasted blocks, state that can be derived, overly defensive checks on values that cannot be missing.",
			"- Efficiency: repeated work inside loops, N+1 queries or file reads, unnecessary copies, work that can be skipped early.",
			"- Altitude: logic placed in the wrong layer, or abstractions with a single caller that add nothing.",
			"",
			"## 3. Apply",
			"Make the changes in small edits that follow the project's existing style. Do not rename public APIs, change behaviour, or touch code outside the changed area. Skip a cleanup if you are not sure it is behaviour-preserving.",
			"After editing, run the project's type check and tests if they exist and fix anything you broke.",
			"",
			"## 4. Report",
			"Reply in the user's language with a short list of what you changed and why, what you considered and left alone, and the result of the checks.",
		],
	),
	bundledSkill(
		"review",
		"Review a GitHub pull request: summary, risks, defects and suggestions (uses the gh CLI; nothing is posted)",
		[
			"# /review",
			"",
			"Review a pull request. Do not post comments or approve anything; only report back.",
			"",
			"## 1. Find the pull request",
			"- If the arguments give a number or URL, use it.",
			"- Otherwise run `gh pr view --json number,title` for the current branch. If there is none, run `gh pr list --limit 10` and ask which one to review.",
			"If `gh` is missing or not signed in, explain how to fix that (`gh auth login`) and stop.",
			"",
			"## 2. Gather",
			"Run `gh pr view <n> --json title,body,author,baseRefName,headRefName,files,additions,deletions` and `gh pr diff <n>`. Read the changed files in the working tree when the branch is checked out, so you see full context.",
			"",
			"## 3. Review",
			"Check that the change does what the description says, look for defects (logic, error handling, edge cases, security, compatibility), missing or weak tests, and documentation that should change. Verify each problem against the code before reporting it.",
			"",
			"## 4. Report",
			"Reply in the user's language with: a two or three sentence summary of the change; the problems found, most severe first, each with `path:line`, what goes wrong and a suggested fix; smaller suggestions; and an overall verdict (ready to merge, needs changes, or needs discussion).",
		],
	),
];

function bundledSkill(name: string, description: string, lines: string[]): SkillDefinitionEntry {
	const body = lines.join("\n");
	return {
		id: `bundled:skill:${name}`,
		name,
		description,
		body,
		scope: "bundled",
		kind: "skill",
		sourceDir: "builtin:skills",
		filePath: `builtin:skills/${name}/SKILL.md`,
		editable: false,
		estimatedTokens: estimateTokens(body),
		disableModelInvocation: true,
	};
}

/**
 * A bundled skill the model may load on its own when the task calls for it. The review skills
 * stay user-invoked; orchestration guidance is meant to be reached for by the model.
 */
function modelSkill(name: string, description: string, lines: string[]): SkillDefinitionEntry {
	const { disableModelInvocation: _user, ...skill } = bundledSkill(name, description, lines);
	return skill;
}

/** SKILL.md text Pi can load for a bundled skill. */
export function bundledSkillFile(skill: SkillDefinitionEntry): string {
	return [
		"---",
		`name: ${skill.name}`,
		// A JSON string is a valid YAML double-quoted scalar, so ": " in the text stays literal.
		`description: ${JSON.stringify(skill.description)}`,
		...(skill.disableModelInvocation ? ["disable-model-invocation: true"] : []),
		...(skill.context === "fork" ? ["context: fork"] : []),
		...(skill.agent ? [`agent: ${skill.agent}`] : []),
		"---",
		"",
		skill.body,
		"",
	].join("\n");
}

function parseFrontmatter(raw: string): { data: Record<string, string>; body: string } {
	const norm = raw.replace(/\r\n/g, "\n");
	if (!norm.startsWith("---\n")) return { data: {}, body: norm.trim() };
	const end = norm.indexOf("\n---", 4);
	if (end < 0) return { data: {}, body: norm.trim() };
	const data: Record<string, string> = {};
	for (const line of norm.slice(4, end).split("\n")) {
		const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
		if (!m) continue;
		const value = m[2].trim();
		if (value.startsWith('"') && value.endsWith('"')) {
			try {
				const parsed = JSON.parse(value) as unknown;
				if (typeof parsed === "string") { data[m[1]] = parsed; continue; }
			} catch { /* An imported YAML scalar may use a different escape convention. */ }
		}
		data[m[1]] = value.replace(/^["']|["']$/g, "");
	}
	return { data, body: norm.slice(end + 4).replace(/^\n+/, "").trim() };
}

function estimateTokens(text: string): number {
	return text ? Math.ceil(Buffer.byteLength(text, "utf8") / 3.5) : 0;
}

async function scanSkillDirectory(
	root: string,
	scope: SkillScope,
	editable: boolean,
): Promise<SkillDefinitionEntry[]> {
	const results: SkillDefinitionEntry[] = [];
	try {
		const items = await readdir(root, { withFileTypes: true });
		for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
			if (!item.isDirectory()) continue;
			const skillFile = join(root, item.name, "SKILL.md");
			try {
				const info = await lstat(skillFile);
				if (!info.isFile()) continue;
				const raw = await readFile(skillFile, "utf8");
				const content = raw.slice(0, 256 * 1024);
				const { data, body } = parseFrontmatter(content);
				const name = (data.name || item.name).trim();
				const description = (data.description || body.split("\n").find((l) => l.trim()) || name).trim().slice(0, 500);
				const disableModelInvocation = String(data["disable-model-invocation"] ?? "").trim().toLowerCase() === "true";
				const context = String(data.context ?? "").trim().toLowerCase() === "fork" ? "fork" as const : undefined;
				const agent = data.agent?.trim() || undefined;
				results.push({
					id: `${scope}:${root}:${name}`,
					name,
					description,
					body,
					scope,
					kind: "skill",
					sourceDir: root,
					filePath: skillFile,
					revision: configRevision(raw),
					editable: editable && name === item.name && namePattern.test(name) && content.length === raw.length,
					estimatedTokens: estimateTokens(content),
					...(disableModelInvocation ? { disableModelInvocation: true } : {}),
					...(context ? { context } : {}),
					...(agent ? { agent } : {}),
				});
			} catch {
				// Skip unreadable skill subdirectories.
			}
		}
	} catch {
		return [];
	}
	return results;
}

async function scanCommandsDirectory(root: string, scope: SkillScope): Promise<SkillDefinitionEntry[]> {
	const results: SkillDefinitionEntry[] = [];
	try {
		const items = await readdir(root, { withFileTypes: true });
		for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
			if (!item.isFile() || !item.name.endsWith(".md")) continue;
			const filePath = join(root, item.name);
			try {
				const content = (await readFile(filePath, "utf8")).slice(0, 256 * 1024);
				const { data, body } = parseFrontmatter(content);
				const name = (data.name || basename(item.name, ".md")).trim();
				const description = (data.description || body.split("\n").find((l) => l.trim()) || name).trim().slice(0, 500);
				const context = String(data.context ?? "").trim().toLowerCase() === "fork" ? "fork" as const : undefined;
				const agent = data.agent?.trim() || undefined;
				results.push({
					id: `${scope}:cmd:${root}:${name}`,
					name,
					description,
					body,
					scope,
					kind: "command",
					sourceDir: root,
					filePath,
					editable: false,
					estimatedTokens: estimateTokens(content),
					...(context ? { context } : {}),
					...(agent ? { agent } : {}),
				});
			} catch {
				// Ignore unreadable files.
			}
		}
	} catch {
		return [];
	}
	return results;
}

function validateName(raw: unknown): string {
	if (typeof raw !== "string") throw new Error("Skill 名称格式错误。");
	const trimmed = raw.trim().toLowerCase();
	if (!namePattern.test(trimmed)) throw new Error("Skill 名称仅支持小写字母、数字和连字符（最多 64 字符）。");
	return trimmed;
}

/** Extracts a `/skill-name [args]` or `/skill:skill-name [args]` invocation from user prompt text. */
export function parseSkillInvocation(message: string): { name: string; args: string } | null {
	const trimmed = message.trim();
	const match = /^\/(?:skill:)?([a-z0-9][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/i.exec(trimmed);
	if (!match) return null;
	return { name: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

/** Builds the self-contained prompt passed to a sub-agent when a skill has `context: fork`. */
export function formatForkedSkillPrompt(skill: Pick<SkillDefinitionEntry, "name" | "body">, args: string): string {
	const body = skill.body.trim();
	if (body.includes("$ARGUMENTS")) {
		return body.replaceAll("$ARGUMENTS", args);
	}
	return args ? `${body}\n\nArguments:\n${args}` : body;
}

export class SkillRegistry {
	private agentDir: () => string;

	constructor(options: { agentDir: () => string }) {
		this.agentDir = options.agentDir;
	}

	async list(project?: string, projectTrusted = true): Promise<SkillDefinitionEntry[]> {
		const out: SkillDefinitionEntry[] = [];
		if (project && isAbsolute(project) && projectTrusted) {
			out.push(
				...(await scanSkillDirectory(join(project, ".pi", "skills"), "project", true)),
				...(await scanSkillDirectory(join(project, ".claude", "skills"), "project", false)),
				...(await scanCommandsDirectory(join(project, ".claude", "commands"), "project")),
			);
		}
		out.push(
			...(await scanSkillDirectory(join(this.agentDir(), "skills"), "user", true)),
			...(await scanSkillDirectory(join(homedir(), ".claude", "skills"), "user", false)),
			...(await scanCommandsDirectory(join(homedir(), ".claude", "commands"), "user")),
		);
		for (const bundled of BUNDLED_SKILLS) {
			if (!out.some((entry) => entry.name.toLowerCase() === bundled.name)) out.push(bundled);
		}
		return out;
	}

	async save(input: SkillSaveInput): Promise<SkillDefinitionEntry[]> {
		const name = validateName(input.name);
		if (typeof input.description !== "string" || !input.description.trim() || input.description.length > 500)
			throw new Error("Skill 描述不能为空且不超过 500 字符。");
		if (typeof input.body !== "string" || !input.body.trim() || input.body.length > 128 * 1024)
			throw new Error("Skill 指令正文不能为空且不超过 131072 字符。");
		if (input.scope !== "user" && input.scope !== "project") throw new Error("Skill 作用域无效。");
		const { base, segments } = this.location(input.scope, input.project, name);
		const file = (await managedFile(base, segments, "SKILL.md", true))!;
		let frontmatter = [
			"---",
			`name: ${name}`,
			`description: ${JSON.stringify(input.description.trim().replace(/\r?\n/g, " "))}`,
			...(input.context === "fork" ? ["context: fork"] : []),
			...(input.agent?.trim() ? [`agent: ${JSON.stringify(input.agent.trim().replace(/\r?\n/g, " "))}`] : []),
			"---",
			"",
			input.body.trim(),
			"",
		].join("\n");
		if (input.revision) {
			const raw = await readMatchingConfig(file, input.revision);
			const header = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(raw);
			if (raw.startsWith("---") && (!header || header.index !== 0)) throw new Error("无法安全更新此 Skill 的元数据，请在文件中编辑。");
			if (header?.index === 0) {
				// Retain unknown fields (including nested blocks) instead of serializing a partial schema.
				const description = "description: " + JSON.stringify(input.description.trim());
				const fields = header[1];
				if (/^description:.*\r?\n[ \t]+\S/m.test(fields) && parseFrontmatter(raw).data.description !== input.description.trim())
					throw new Error("此 Skill 含多行描述，请在文件中修改描述。");
				const updated = parseFrontmatter(raw).data.description === input.description.trim() ? fields :
					/^description:/m.test(fields) ? fields.replace(/^description:[^\r\n]*/m, () => description) : fields + description + "\n";
				frontmatter = "---\n" + updated + "---\n\n" + input.body.trim() + "\n";
			}
		}
		await writeManagedFile(file, frontmatter, input.revision ?? null);
		return this.list(input.project, true);
	}

	async remove(input: SkillRemoveInput): Promise<SkillDefinitionEntry[]> {
		const name = validateName(input.name);
		if (input.scope !== "user" && input.scope !== "project") throw new Error("Skill 作用域无效。");
		const { base, segments } = this.location(input.scope, input.project, name);
		const file = await managedFile(base, segments, "SKILL.md", false);
		if (!file) throw new Error("Skill 目录不存在。");
		if (input.revision) await readMatchingConfig(file, input.revision);
		const archive = await managedFile(base, segments, ".removed-" + Date.now() + "-" + randomUUID() + ".bak", false);
		if (!archive) throw new Error("Skill 目录不存在。");
		await rename(file, archive);
		return this.list(input.project, true);
	}

	async removed(project?: string): Promise<RemovedSkill[]> {
		const entries: RemovedSkill[] = [];
		for (const scope of ["project", "user"] as const) {
			if (scope === "project" && !project) continue;
			const { base, segments } = this.location(scope, project, "");
			const root = await managedDirectory(base, segments.slice(0, -1), false);
			if (!root) continue;
			for (const item of await readdir(root, { withFileTypes: true })) {
				if (!item.isDirectory() || !namePattern.test(item.name)) continue;
				const files = await readdir(join(root, item.name), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT" || error.code === "EACCES") return [];
					throw error;
				});
				for (const file of files) {
					const match = archivePattern.exec(file.name);
					if (match && file.isFile()) entries.push({ scope, name: item.name, archive: file.name, removedAt: Number(match[1]) });
				}
			}
		}
		return entries.sort((a, b) => b.removedAt - a.removedAt);
	}

	async restore(input: SkillRemoveInput & { archive: string }): Promise<SkillDefinitionEntry[]> {
		if (input.scope !== "user" && input.scope !== "project") throw new Error("Skill 作用域无效。");
		if (!archivePattern.test(input.archive)) throw new Error("无效的 Skill 备份。");
		const { base, segments } = this.location(input.scope, input.project, validateName(input.name));
		const archive = await managedFile(base, segments, input.archive, false);
		const target = await managedFile(base, segments, "SKILL.md", false);
		if (!archive || !target) throw new Error("备份不存在。");
		await writeManagedFile(target, await readFile(archive), null);
		await rm(archive);
		return this.list(input.project, true);
	}

	private location(scope: SkillScope, project: string | undefined, name: string) {
		if (scope === "user") return { base: this.agentDir(), segments: ["skills", name] };
		if (!project || !isAbsolute(project)) throw new Error("项目 Skill 需要绝对项目路径。");
		return { base: project, segments: [".pi", "skills", name] };
	}
}
