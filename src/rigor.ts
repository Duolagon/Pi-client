/**
 * Rigor mode: the Claude Code style working discipline as an opt-in.
 *
 * Two parts, both off unless the user enables `rigorEnabled`:
 * - a system prompt section with the verification and reporting rules, written each turn;
 * - a completion gate that reads what the host recorded this run (edits, commands, exit codes,
 *   the todo list) and sends the model back when it is about to stop with work unverified,
 *   a failing last check it did not address, or open todo items.
 *
 * The gate never trusts the model's own words for "passed": only recorded exit codes count.
 */

/** Prompt section name the permission extension writes the rigor rules into. */
export const RIGOR_SECTION = "desktop_rigor";

/** How many times one run may be sent back before the gate lets it stop. */
export const RIGOR_MAX_NUDGES = 2;

export const RIGOR_PROMPT = [
	"# Rigor mode (enabled by the user)",
	"Work like a careful senior engineer. Correct, verified results matter more than speed.",
	"",
	"## Before acting",
	"- Read the relevant code and the project's own instructions (AGENTS.md, CLAUDE.md, README, package.json scripts, Makefile, CI config) before changing anything.",
	"- Find the project's real check commands (typecheck, lint, tests, build) from those files instead of guessing.",
	"- When a request is ambiguous or the decision is consequential, ask instead of assuming.",
	"- For any task with more than two steps, keep a TodoWrite list current: one item in_progress, mark items completed as soon as they are done.",
	"",
	"## While changing code",
	"- Follow existing conventions. No unrequested refactors or features.",
	"- Do not weaken, skip or delete tests to make them pass, and do not special-case test inputs.",
	"- Ask before hard-to-reverse actions (deleting data, force push, deploys, sending anything out).",
	"",
	"## Verify before you say done",
	"- After editing code, run the project's checks that cover the change: first the targeted tests, then the broader typecheck/test/build the project uses.",
	"- Exercise the change itself: run the script, call the endpoint, or execute the command you changed. For UI changes, launch it and look (screenshot when you can).",
	"- Check edge cases near the change (empty input, error paths) and that nearby existing behavior still works.",
	"- If a check fails because of your change, fix it and run the check again. If it fails for an unrelated pre-existing reason, say so and leave it.",
	"- Never claim something passed, works or is fixed without command output from this session that shows it.",
	"",
	"## Final report",
	"End with a short, faithful report:",
	"- What changed (files and behavior).",
	"- Verification: each command you ran and its result (pass/fail, counts).",
	"- Not verified: anything you could not check and why.",
	"If tests fail, say so with the relevant output. If a step was skipped, say that.",
].join("\n");

/** Tools whose successful result changes files in the workspace. */
const EDIT_TOOLS = new Set(["write", "edit", "NotebookEdit", "MultiEdit"]);

/** One tool outcome as the host saw it during the current run. */
export interface RigorToolRecord {
	toolName: string;
	isError: boolean;
	/** Bash exit code when the host recorded one. */
	exitCode?: number;
	/** The command for bash calls. */
	command?: string;
	/** Commands started in the background have no exit code yet. */
	background?: boolean;
}

export interface RigorRunState {
	tools: RigorToolRecord[];
	/** Latest todo list from TodoWrite in this run; undefined when none was written. */
	todos?: { content: string; status: string }[];
}

/** Commands that only look around; running them is not verification. */
const INSPECT_ONLY = /^\s*(?:cd\s+\S+\s*(?:&&|;)\s*)?(?:ls|cat|head|tail|sed\s+-n|grep|rg|find|pwd|echo|printf|wc|git\s+(?:status|diff|log|show|branch))\b/;

function isVerification(record: RigorToolRecord): boolean {
	if (record.toolName !== "bash" || !record.command) return false;
	return !INSPECT_ONLY.test(record.command);
}

const PASS_CLAIM = /(?:全部通过|均已通过|测试通过|检查通过|已通过|都通过|通过了|all (?:tests|checks) pass|tests? pass(?:ed|es)?|passed|succeeded|\bworks\b|已修复|已完成|完成了)/i;
const FAIL_ACK = /(?:失败|未通过|没通过|报错|错误|fail(?:ed|s|ing|ure)?|error|not pass|未验证|无法验证|没有验证)/i;

/**
 * Decides whether a run that is about to stop should be sent back. Returns the reason shown
 * to the model (and the user), or undefined to let it stop.
 */
export function rigorGate(state: RigorRunState, lastAssistantText: string | undefined): string | undefined {
	const text = lastAssistantText ?? "";
	const editIndex = state.tools.findLastIndex((t) => EDIT_TOOLS.has(t.toolName) && !t.isError);
	const reasons: string[] = [];
	if (editIndex >= 0) {
		const verifiedAfter = state.tools.slice(editIndex + 1).some(isVerification);
		if (!verifiedAfter && !/(?:未验证|无法验证|没有验证|not verified|could not verify|unable to verify)/i.test(text))
			reasons.push("本轮修改了文件，但修改之后没有运行任何验证命令。请运行项目的检查（类型检查、测试或直接运行改动的代码）并根据输出汇报；确实无法验证时，在汇报中写明「未验证」及原因。");
	}
	const lastCheck = [...state.tools].reverse().find((t) => isVerification(t) && !t.background && t.exitCode !== undefined);
	if (lastCheck && lastCheck.exitCode !== 0 && PASS_CLAIM.test(text) && !FAIL_ACK.test(text)) {
		const command = (lastCheck.command ?? "").replace(/\s+/g, " ").slice(0, 160);
		reasons.push(`最后一次检查命令以退出码 ${lastCheck.exitCode} 结束（${command}），但回复声称已通过或已完成。请处理失败，或如实说明失败情况。`);
	}
	const open = state.todos?.filter((item) => item.status !== "completed") ?? [];
	if (open.length) {
		const names = open.slice(0, 3).map((item) => `「${item.content.slice(0, 40)}」`).join("、");
		reasons.push(`任务清单还有 ${open.length} 项未完成：${names}${open.length > 3 ? " 等" : ""}。请完成它们，或更新清单并说明为何不做。`);
	}
	return reasons.length ? reasons.join("\n") : undefined;
}
