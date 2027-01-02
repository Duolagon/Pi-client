import { subscriptionReceipts } from "../model-budget.ts";
import { executionNotice } from "./execution-notice.ts";
import { goalEnvelope, isGoalAchieved } from "../goal-mode.ts";
import { isDesktopWorkspaceContext, visiblePromptText } from "../file-references.ts";
import type { Message } from "../shared.ts";
import type { ToolProgress, Transcript } from "./messages.ts";

/** Keep attachment positions when excluding the model-only workspace appendix. */
export function promptText(message: {
	role: "user" | "custom";
	content: string | readonly ({ type: "text"; text: string } | { type: "image" })[];
}): string {
	if (typeof message.content === "string") return message.role === "user" ? visiblePromptText(message.content) : message.content;
	return message.content.flatMap((block, index) =>
		block.type === "text" && !(message.role === "user" && index > 0 && isDesktopWorkspaceContext(block.text)) ? [block.text] : [],
	).join("\n");
}

export type ToolOutcome = ToolProgress["status"] | "unknown" | "queued";

/** Arguments are proposals, never a receipt for a pending checklist. */
export function toolBodyFallback(name: string, status: ToolOutcome, args: unknown) {
	if (status === "running") return;
	if (status === "error") return "未提供错误详情";
	if (status === "unknown") return "未收到结果";
	if (name === "TodoWrite") return status === "queued" ? "等待前序操作完成，清单尚未更新。" : "清单尚未确认。";
	return JSON.stringify(args, null, 2);
}

/** Confirm RPCs identify the tool by name, not the individual call. Only
 * the current preparation can be waiting on an approval in a Pi batch. */
export function approvalToolId({ tools, batch }: Transcript, name?: string) {
	if (!name) return;
	const candidates = Object.keys(tools).filter(id => tools[id].name === name && tools[id].status === "running");
	return candidates.find(id => batch?.[id] === "preparing") ??
		(candidates.length === 1 && !batch?.[candidates[0]] ? candidates[0] : undefined);
}

/** A finished assistant message may contain incomplete calls after cancellation or a restart. */
export function toolOutcome(
	result: { isError: boolean } | undefined,
	progress: Pick<ToolProgress, "status"> | undefined,
	isStreaming: boolean,
	batchStatus?: NonNullable<Transcript["batch"]>[string],
	batchWaiting = false,
): ToolOutcome {
	if (result) return result.isError ? "error" : "done";
	if (batchWaiting && batchStatus === "queued" && progress?.status === "running") return "queued";
	return progress?.status ?? (batchStatus === "preparing" ? "running" : batchStatus) ?? (isStreaming ? "running" : "unknown");
}

/** A successful BashOutput lookup can report a *failed* shell. Only describe the
 * observation at lookup time, never infer live activity from an old receipt. */
export function backgroundRead(
	result: Pick<Extract<Message, { role: "toolResult" }>, "content" | "isError"> & { details?: unknown },
	expectedId: unknown,
): { outcome: ToolOutcome; label: string; shellId?: string; observedRunning?: true } {
	if (result.isError) return { outcome: "error", label: "查询失败" };
	const unknown = { outcome: "unknown", label: "状态未知" } as const;
	let receipt: unknown = result.details;
	// Some stored transcripts retain the original JSON text but omit details.
	if (!receipt || typeof receipt !== "object" || !("status" in receipt)) {
		const [part] = result.content;
		if (result.content.length !== 1 || part.type !== "text") return unknown;
		try { receipt = JSON.parse(part.text); } catch { return unknown; }
	}
	if (!receipt || typeof receipt !== "object" || !("shell_id" in receipt) || !("status" in receipt)) return unknown;
	const { shell_id: shellId, status } = receipt;
	if (typeof shellId !== "string" || !shellId || (expectedId !== undefined && expectedId !== shellId)) return unknown;
	const exit = "exit_code" in receipt ? receipt.exit_code : undefined;
	if (status === "killed") return { shellId, outcome: "unknown", label: "已停止" };
	if (status === "uncertain" || status === "completed" || status === "failed") {
		const issue = executionNotice(receipt, exit);
		if (issue && !(status === "failed" && issue.outcome !== "error"))
			return { shellId, outcome: issue.outcome, label: issue.label };
		if (status === "uncertain") return { shellId, outcome: "unknown", label: "结果待核实" };
	}
	if (status === "failed" || (status === "completed" && Number.isSafeInteger(exit) && exit !== 0)) {
		return { shellId, outcome: "error", label: Number.isSafeInteger(exit) ? `失败 · 退出码 ${exit}` : "失败" };
	}
	if (status === "completed" && exit === 0) return { shellId, outcome: "done", label: "已完成" };
	if (status === "running" && exit == null) return { shellId, outcome: "done", label: "查询时仍在运行", observedRunning: true };
	return unknown;
}

/** Only these calls join a group. Keep tasks, workflows and approvals with custom controls separate. */
const actions = {
	bash: ["bash", "运行命令"],
	ProcessQuery: ["process", "查询本机进程"],
	BashOutput: ["background", "查询后台命令"],
	read: ["read", "读取文件"],
	grep: ["search", "搜索内容"],
	find: ["search", "查找文件"],
	ls: ["search", "查看目录"],
	write: ["edit", "写入文件"],
	edit: ["edit", "更新文件"],
	NotebookEdit: ["edit", "更新笔记本"],
	WebFetch: ["web", "读取网页"],
	WebSearch: ["web", "搜索网页"],
} as const;

export interface ExecutionStep {
	name: keyof typeof actions;
	outcome: ToolOutcome;
	description?: string;
	background?: ReturnType<typeof backgroundRead>;
	waiting?: boolean;
	/** A read-only lookup. Its failure changed nothing, so a later success in the group supersedes it. */
	probe?: boolean;
	startedAt?: number;
	result?: { timestamp: number; durationMs?: number };
}

export function isExecutionStep(name: string): name is ExecutionStep["name"] {
	return Object.hasOwn(actions, name);
}

export function stepDuration(ms?: number) {
	if (ms === undefined || !Number.isFinite(ms) || ms < 0) return;
	if (ms < 1) return "<1 毫秒";
	if (ms < 1000) return `${Math.floor(ms)} 毫秒`;
	if (ms < 60000) return `${Math.floor(ms / 100) / 10} 秒`;
	return `${Math.floor(ms / 60000)} 分 ${Math.floor(ms / 1000) % 60} 秒`;
}

/** Keep one observation per shell, even when other tools occur between polls.
 * An earlier failure or an unverified result must not be hidden by a later success. */
function backgroundSummary(steps: readonly ExecutionStep[], failed: boolean, incomplete: boolean) {
	const latest = new Map<string, ExecutionStep>();
	for (const step of steps) {
		if (step.name !== "BashOutput") {
			if (step.outcome !== "done") return;
			continue;
		}
		const id = step.background?.shellId;
		if (!id) return steps.length === 1 ? step.background?.label : undefined;
		const previous = latest.get(id)?.result?.timestamp;
		if (previous !== undefined && step.result && previous > step.result.timestamp) continue;
		latest.set(id, step);
	}
	if (latest.size === 1) {
		const last = latest.values().next().value?.background;
		if (last?.outcome === (failed ? "error" : incomplete ? "unknown" : "done")) return last.label;
		return;
	}
	if (failed || incomplete) return;
	const running = [...latest.values()].filter(step => step.background?.observedRunning).length;
	return running ? `查询时 ${running} 条仍在运行` : "后台命令均已完成";
}

/** Derive the group from receipts, without a clock or a timer. Parallel calls overlap, so
 * measure from the first start to the last result, including waits between calls. */
export interface StepSummary {
	summary: string;
	metrics: string;
	running: boolean;
	failed: boolean;
	incomplete: boolean;
	waiting?: boolean;
	backgroundLabel?: string;
	/** Failed lookups that a later step in the group worked around. */
	recovered?: number;
}

export function summarizeSteps(steps: readonly ExecutionStep[]): StepSummary {
	const counts = { bash: 0, process: 0, background: 0, read: 0, search: 0, edit: 0, web: 0 };
	let active = -1;
	let failed = false;
	let recovered = 0;
	let incomplete = false;
	let start = Infinity;
	let end = -Infinity;
	let timed = 0;
	for (const [index, step] of steps.entries()) {
		counts[actions[step.name][0]]++;
		if (step.outcome === "running") {
			// Prefer a decision the user can act on, then the most recently started call.
			const prior = steps[active];
			if (!prior || step.waiting || (!prior.waiting && (step.startedAt ?? 0) >= (prior.startedAt ?? 0))) active = index;
			continue;
		}
		if (step.outcome === "error") {
			if (step.probe && steps.slice(index + 1).some(later => later.outcome === "done" || later.outcome === "unknown")) recovered++;
			else failed = true;
		}
		if (step.outcome === "unknown") incomplete = true;
		const result = step.result;
		if (!result || result.durationMs === undefined || !Number.isFinite(result.timestamp) ||
			!Number.isFinite(result.durationMs) || result.durationMs < 0) continue;
		start = Math.min(start, result.timestamp - result.durationMs);
		end = Math.max(end, result.timestamp);
		timed++;
	}
	const parts: string[] = [];
	if (counts.bash) parts.push(`运行 ${counts.bash} 条命令`);
	if (counts.process) parts.push(`查询本机进程 ${counts.process} 次`);
	if (counts.background) parts.push(`查询后台命令 ${counts.background} 次`);
	if (counts.read) parts.push(`读取 ${counts.read} 个文件`);
	if (counts.search) parts.push(`搜索 ${counts.search} 次`);
	if (counts.edit) parts.push(`编辑 ${counts.edit} 个文件`);
	if (counts.web) parts.push(`查阅 ${counts.web} 个网页`);
	const current = steps[active];
	// The active permission panel already names and previews this exact call.
	// Leave the record accessible without presenting another pending decision.
	if (current?.waiting) {
		return { summary: "执行记录", metrics: `${steps.length} 步`, waiting: true, running: false, failed, incomplete };
	}
	if (!current && steps.some(step => step.outcome === "queued")) {
		return { summary: "待执行", metrics: `${steps.length} 步`, waiting: true, running: false, failed, incomplete };
	}
	const description = steps.length === 1 && steps[0].description?.trim();
	const summary = current
		? `${current.startedAt === undefined ? "准备" : "正在"}${actions[current.name][1]}`
		: description || parts.join("，");
	const duration = timed === steps.length && !incomplete ? stepDuration(end - start) : undefined;
	const showCount = steps.length > 1 && counts.background !== steps.length;
	const metrics = current ? `第 ${active + 1} 步` : [showCount && `${steps.length} 步`, duration].filter(Boolean).join(" · ");
	if (!current && counts.background) {
		return { summary, metrics, backgroundLabel: backgroundSummary(steps, failed, incomplete), running: false, failed, incomplete };
	}
	return { summary, metrics, running: Boolean(current), failed, incomplete, ...(recovered && !failed && !current ? { recovered } : {}) };
}

interface TurnMessage {
	stopReason?: string;
	errorMessage?: string;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total?: number } };
}

/** Never include previous content or tool arguments in a suggested follow-up. */
export function outputLimitNotice(last: Extract<Message, { role: "assistant" }>) {
	if (last.stopReason !== "length") return;
	return last.content.some(block => block.type === "text" && block.text.trim())
		? { text: "已达到输出上限，回复不完整。", prompt: "请从上次中断处继续，优先给出剩余结论，不要重复已完成的操作。" }
		: { text: "已达到输出上限，尚未生成正文。", prompt: "请根据已有进度，先给出简明答复，不要重复已完成的操作。" };
}

/** Every assistant step in a displayed turn can incur cost, including failed attempts. */
export function summarizeTurn<T extends TurnMessage>(
	messages: readonly T[],
	hiddenAttempts?: (message: T) => readonly Pick<TurnMessage, "usage">[] | undefined,
) {
	const last = messages.at(-1);
	const result = {
		input: 0, output: 0, cached: 0, cost: 0, calls: 0,
		aborted: last?.stopReason === "aborted",
		error: last?.stopReason === "error" ? last.errorMessage?.replace(
			/The model failed to generate a complete response\. Please retry\.?/gi,
			"模型未能生成完整回复。请检查本轮已执行的操作，再决定是否重试。",
		) : undefined,
	};
	const add = (message: Pick<TurnMessage, "usage">) => {
		const { usage } = message;
		if (!usage) return;
		const cost = usage.cost?.total ?? 0;
		if (!(usage.input || usage.output || usage.cacheRead || usage.cacheWrite || cost)) return;
		result.input += usage.input;
		result.output += usage.output;
		result.cached += usage.cacheRead + usage.cacheWrite;
		result.cost += cost;
		result.calls += subscriptionReceipts(message)?.length ?? 1;
	};
	for (const message of messages) {
		hiddenAttempts?.(message)?.forEach(add);
		add(message);
	}
	return result;
}

/** Only project for display. The native message and its offsets remain intact for settlement and audit. */
export function presentGoals(messages: Message[]): Message[] {
	let inGoal = false;
	return messages.map(message => {
		if (message.role === "user") {
			const envelope = goalEnvelope(promptText(message));
			inGoal = Boolean(envelope);
			if (!envelope) return message;
			const label = envelope.continuation ? "继续目标" : "目标";
			return { ...message, content: label + " · " + envelope.objective };
		}
		if (!inGoal || message.role !== "assistant" || message.stopReason !== "stop") return message;
		const last = message.content.findLast(block => block.type === "text" && block.text.trim());
		if (last?.type !== "text" || !isGoalAchieved(last.text)) return message;
		const text = last.text.trimEnd().split(/\r?\n/).slice(0, -1).join("\n").trimEnd();
		return { ...message, content: message.content.map(block => block === last ? { ...last, text: text || "模型报告目标已完成" } : block) };
	});
}
