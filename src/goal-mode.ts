/**
 * /goal autonomous continuation mode.
 *
 * Keeps a conversation progressing toward an explicit objective across multiple turns
 * until the assistant emits `<goal-achieved/>`, or until a turn cap, cost cap, or user
 * stop halts it.
 */

export interface GoalState {
	/** Older, stopped goals on disk may have no id. Live goals always have one. */
	goalId?: string;
	objective: string;
	maxTurns: number;
	turnsUsed: number;
	maxCostUsd?: number;
	baselineCostUsd?: number;
	/** Receipts for this goal and its delegated work, excluding other prompts on the session. */
	spentUsd?: number;
	costLimitReached?: boolean;
	active: boolean;
	status: "running" | "achieved" | "stopped" | "max_turns" | "max_cost";
	startedAt: number;
	finishedAt?: number;
	stopReason?: string;
}

/** A pending native run owns exactly one iteration of one goal. Never persist its reply. */
export interface GoalTurn {
	goalId?: string;
	turnsUsed: number;
	reply?: string;
	notice?: string;
	costLimitReached?: boolean;
}

export function goalTurn(goal: GoalState): GoalTurn {
	return { goalId: goal.goalId, turnsUsed: goal.turnsUsed };
}

export function ownsGoalTurn(goal: GoalState | undefined, turn: GoalTurn): goal is GoalState {
	return !!goal?.active && !!goal.goalId && goal.goalId === turn.goalId && goal.turnsUsed === turn.turnsUsed;
}

/** The same task can be resumed for an unrelated request. Only the delegated turn belongs to this goal. */
export class GoalChildren {
	readonly goalId: string;
	private readonly turns: Map<string, string>;

	constructor(goalId: string, previous?: GoalChildren) {
		this.goalId = goalId;
		// Old results may arrive after a replacement. A late bind to the old goal
		// must also be visible to the new owner, without granting it permission.
		this.turns = previous?.turns ?? new Map();
	}

	bind(taskId: string, turn: number): void {
		this.turns.set(`${taskId}:${turn}`, this.goalId);
	}

	ownerOf(taskId: string, turn: number): string | undefined {
		return this.turns.get(`${taskId}:${turn}`);
	}

	owns(taskId: string, turn: number): boolean {
		return this.ownerOf(taskId, turn) === this.goalId;
	}
}

export const DEFAULT_GOAL_MAX_TURNS = 8;
export const MAX_GOAL_TURNS = 50;
export const GOAL_COMPLETE_MARKER = "<goal-achieved/>";

export type ParsedGoalCommand =
	| { action: "status" }
	| { action: "stop" }
	| { action: "start"; objective: string; maxTurns: number; maxCostUsd?: number };

export function parseGoalCommand(rawArgs: string): ParsedGoalCommand {
	const trimmed = rawArgs.trim();
	if (!trimmed) return { action: "status" };
	if (/^(?:stop|off|cancel|end|停止)$/i.test(trimmed)) return { action: "stop" };

	let maxTurns: number | undefined;
	let maxCostUsd: number | undefined;

	// Match the flag first. A missing or malformed value must never silently remove a cap.
	const rest = trimmed.replace(/(?:^|\s)(--max-turns|-n|--max-cost|-c)(?=\s|=|$)(?:=|\s+)?(\S*)/gi,
		(_match, flag: string, val: string) => {
			const parsed = Number(val);
			if (/^(?:--max-turns|-n)$/i.test(flag)) {
				if (maxTurns !== undefined) throw new Error("--max-turns 只能指定一次。");
				if (!/^\d+$/.test(val) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_GOAL_TURNS)
					throw new Error(`--max-turns 需为 1–${MAX_GOAL_TURNS} 的整数。`);
				maxTurns = parsed;
			} else {
				if (maxCostUsd !== undefined) throw new Error("--max-cost 只能指定一次。");
				if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(val) || !Number.isFinite(parsed) || parsed < 0.01 || parsed > 100000)
					throw new Error("--max-cost 需为 0.01–100000 之间的美元数额。");
				maxCostUsd = parsed;
			}
			return " ";
		});

	const objective = rest.trim();
	if (!objective) {
		throw new Error("请提供目标描述，例如：/goal --max-turns 8 修复所有单元测试并通过类型检查");
	}
	return { action: "start", objective: objective.slice(0, 4000), maxTurns: maxTurns ?? DEFAULT_GOAL_MAX_TURNS, maxCostUsd };
}

export function isGoalAchieved(assistantText: string): boolean {
	const lastLine = assistantText.trimEnd().split(/\r?\n/).at(-1);
	return /^ {0,3}(?:<goal-achieved[ \t]*\/?>|<goal-complete[ \t]*\/?>|\[GOAL_ACHIEVED\])$/i.test(lastLine ?? "");
}

const initialInstructions = "\n\n请逐步推进并验证结果。只有在目标完全达成且验证通过后，才在回复末尾单独输出 `<goal-achieved/>`；如果本轮尚未完成，说明当前进展与下一步计划，系统会自动继续下一轮。";
const continueInstructions = "\n请基于已有进展继续执行并验证；完成后在回复末尾单独输出 `<goal-achieved/>`。";

export function buildGoalInitialPrompt(goal: GoalState): string {
	const budgetParts = [`最多 ${goal.maxTurns} 轮`];
	if (goal.maxCostUsd !== undefined) budgetParts.push(`费用上限 $${goal.maxCostUsd}`);
	return [
		`[目标模式已启动（${budgetParts.join("，")}）]`,
		`目标：${goal.objective}${initialInstructions}`,
	].join("\n");
}

export function buildGoalContinuePrompt(goal: GoalState): string {
	const remaining = Math.max(0, goal.maxTurns - goal.turnsUsed);
	return [
		`[目标模式自动继续 · 第 ${goal.turnsUsed + 1}/${goal.maxTurns} 轮，剩余 ${remaining} 轮]`,
		`当前目标尚未标记完成：${goal.objective}${continueInstructions}`,
	].join("\n");
}

function dollars(amount: number): string {
	return `$${amount.toFixed(8).replace(/(\.\d{2}.*?)0+$/, "$1")}`;
}

export function goalCostLabel(goal: GoalState): string {
	const used = goal.spentUsd === undefined ? "" : "已用 " + dollars(goal.spentUsd);
	const max = goal.maxCostUsd === undefined ? "" : "上限 " + dollars(goal.maxCostUsd);
	return [used, max].filter(Boolean).join(" / ");
}

export function goalCostLimitReached(goal: GoalState): boolean {
	return goal.maxCostUsd !== undefined && (goal.spentUsd ?? 0) >= goal.maxCostUsd;
}

export function evaluateGoalContinuation(
	goal: GoalState,
	assistantText: string,
	sessionCostUsd: number,
	now = Date.now(),
	blockedByCost = false,
): { next: GoalState; shouldContinue: boolean; continuePrompt?: string } {
	if (!goal.active) {
		return { next: goal, shouldContinue: false };
	}
	const turnsUsed = goal.turnsUsed + (assistantText.trim() ? 1 : 0);
	const baseline = typeof goal.baselineCostUsd === "number" && Number.isFinite(goal.baselineCostUsd) ? goal.baselineCostUsd : 0;
	// A session delta is only a fallback for callers without a per-goal receipt ledger.
	const spentUsd = goal.goalId && goal.spentUsd !== undefined ? goal.spentUsd : Math.max(0, sessionCostUsd - baseline);
	const achieved = isGoalAchieved(assistantText);
	const costLimitReached = blockedByCost || goalCostLimitReached({ ...goal, spentUsd });
	if (achieved || costLimitReached) {
		const completion = achieved ? `模型报告目标已完成（共 ${turnsUsed} 轮）。` : "";
		const limit = costLimitReached && goal.maxCostUsd !== undefined
			? `${spentUsd > goal.maxCostUsd ? "已超过" : spentUsd === goal.maxCostUsd ? "已达到" : "预计下一次请求可能超过"}目标费用上限（${dollars(spentUsd)} / ${dollars(goal.maxCostUsd)}），已停止自动继续。`
			: "";
		return {
			next: {
				...goal,
				turnsUsed,
				spentUsd,
				costLimitReached,
				active: false,
				status: achieved ? "achieved" : "max_cost",
				finishedAt: now,
				stopReason: completion + limit,
			},
			shouldContinue: false,
		};
	}
	if (turnsUsed >= goal.maxTurns) {
		return {
			next: {
				...goal,
				turnsUsed,
				spentUsd,
				active: false,
				status: "max_turns",
				finishedAt: now,
				stopReason: `已达到目标轮数上限（${turnsUsed}/${goal.maxTurns} 轮），已停止自动继续。`,
			},
			shouldContinue: false,
		};
	}
	const next: GoalState = {
		...goal,
		turnsUsed,
		spentUsd,
		active: true,
		status: "running",
	};
	return {
		next,
		shouldContinue: true,
		continuePrompt: buildGoalContinuePrompt(next),
	};
}

/** Recognize only complete desktop-generated envelopes, never arbitrary mentions of a marker. */
export function goalEnvelope(text: string): { objective: string; continuation: boolean } | undefined {
	if (!text.startsWith("[目标模式")) return;
	const start = /^\[目标模式已启动（最多 \d+ 轮(?:，费用上限 \$[\d.]+)?）\]\n目标：/.exec(text);
	const more = /^\[目标模式自动继续 · 第 \d+\/\d+ 轮，剩余 \d+ 轮\]\n当前目标尚未标记完成：/.exec(text);
	const header = start ?? more;
	if (!header) return;
	const ending = start ? initialInstructions : continueInstructions;
	if (!text.endsWith(ending)) return;
	const objective = text.slice(header[0].length, -ending.length).trim();
	if (objective) return { objective, continuation: Boolean(more) };
}

export function goalTitle(objective: string) {
	return objective.trim().split("\n")[0].slice(0, 60);
}
