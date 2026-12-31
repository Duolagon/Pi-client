import { extensionDelay, subscriptionDeadlines, type SubscriptionProgress } from "../subscription-trace.ts";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import type { Transcript } from "../transcript.ts";
import type { DesktopEvent, Message } from "../shared.ts";
import type { ToolProgress } from "./messages.ts";
import { isVerifyCommand } from "./quality-verdict.ts";

export type RunPhase = "running" | "editing" | "testing" | "approval" | "retrying" | "compacting" | "completed" | "failed" | "stopped";
export const runLabels: Record<RunPhase, string> = {
	running: "运行中",
	editing: "正在编辑",
	testing: "正在检查",
	approval: "待确认",
	retrying: "正在重试",
	compacting: "正在压缩上下文",
	completed: "回复已结束",
	failed: "失败",
	stopped: "已停止",
};

// The CLI emits an empty live assistant while waiting for its structured reply.
// A selected model or a running task alone does not prove a request is active.
export function subscriptionWaitStart(history: Transcript, phase: RunPhase | undefined) {
	if (history.streamingIndex === null || phase !== "running") return;
	const message = history.messages[history.streamingIndex];
	if (message?.role !== "assistant" || message.provider !== CHATGPT_PROVIDER ||
		!Number.isFinite(message.timestamp) || message.timestamp <= 0) return;
	if (Object.values(history.tools).some(tool => tool.status === "running")) return;
	if (message.content.some(block => block.type !== "text" || /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(block.text)) &&
		!["item", "nativeExtended", "directExtended", "directText", "directReasoning", "nativeText", "nativeOutput", "nativeTool", "nativeReasoning", "directTool", "confirming", "partial", "retry", "buffering"].includes(history.subscription?.stage ?? "")) return;
	return message.timestamp;
}

export function subscriptionCountdown(progress: SubscriptionProgress | undefined, now: number) {
	if (!progress || now - progress.bodyAt < extensionDelay) return;
	const { idle, silent } = subscriptionDeadlines(progress);
	return Math.max(0, Math.ceil((Math.min(idle, silent) - now) / 1000));
}

export function subscriptionWait(startedAt: number | undefined, now: number, stage?: import("../subscription-trace.ts").SubscriptionStage, elapsedMs?: number,
	progress?: SubscriptionProgress) {
	if (startedAt === undefined) return;
	const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
	const gap = progress ? Math.floor((now - progress.activeAt) / 1000) : elapsedMs === undefined ? 0 : Math.floor((now - startedAt - elapsedMs) / 1000);
	const tool = progress?.tool && ({ write: "写入", edit: "编辑", read: "读取", bash: "命令" } as Record<string,string>)[progress.tool];
	const detail = progress?.toolChars ? " · " + (tool ? tool + " " : "") + progress.toolChars.toLocaleString("zh-CN") + " 字符" : "";
	const stalled = (stage?.startsWith("native") || (progress && (stage?.startsWith("direct") || stage === "item" && progress.bodyChars > 0))) && gap >= 15;
	const label = stalled ? `${progress?.bodyChars === 0 ? "等待订阅回复" : "等待后续输出"} · ${gap} 秒无新进展`
		: stage === "nativeText" || stage === "directText" ? "正在接收正文" : stage === "nativeOutput" ? "正在接收订阅响应"
		: stage === "nativeReasoning" ? "正在推理" : stage === "directStream" ? "已连接，等待正文" : stage === "directReasoning" ? "正在推理"
		: stage === "directTool" || stage === "nativeTool" ? "正在准备工具参数" + detail : stage === "directSocket" ? "正在发送长上下文"
		: stage === "directReuse" ? "正在续接上下文" : stage === "directFallback" ? "正在发送完整上下文"
		: stage === "direct" ? "正在连接 ChatGPT" : stage === "verification" ? "ChatGPT 要求额外验证"
		: stage === "buffering" ? "服务端正在检查回复" : stage === "rerouted" ? "服务端已调整模型"
		: stage === "legacy" ? "兼容模式等待完整回复" : stage === "partial" ? "正在接收部分回复"
		: stage === "confirming" ? "正在确认订阅回复" : stage === "spawn" ? "正在启动 Codex" : stage === "retry" ? "等待订阅恢复"
		: stage === "completed" || stage === "file" ? "正在确认订阅回复"
		: stage === "item" ? "订阅已返回进展" : "等待订阅回复";
	return { label: seconds >= 30 ? label + "，可停止" : label, seconds, ...(stalled ? { gapSeconds: gap } : {}) };
}

export function liveOutput(history: Transcript) {
	if (Object.values(history.tools).some(tool => tool.status === "running")) return "tool";
	const message = history.streamingIndex === null ? undefined : history.messages[history.streamingIndex];
	if (message?.role === "assistant" && message.content.some(block =>
		block.type === "text" && /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(block.text))) return "text";
	return "waiting";
}

export function dockPresentation(status: {
	label: string;
	stepBadge?: string;
	output?: ReturnType<typeof liveOutput>;
	subscriptionStage?: import("../subscription-trace.ts").SubscriptionStage;
}, wait: ReturnType<typeof subscriptionWait>, stopping: boolean, retrying: boolean) {
	if (stopping) return { motion: "stopping", label: "正在停止" } as const;
	if (retrying) return { motion: "retry", label: "自动重试" } as const;
	if (wait?.gapSeconds !== undefined) {
		return { motion: "silent", label: status.stepBadge ? `${wait.gapSeconds} 秒无新进展` : wait.label } as const;
	}
	const stage = wait && status.subscriptionStage;
	const motion = status.output === "tool" ? "tool"
		: stage === "directText" || stage === "nativeText" || (!stage && status.output === "text") ? "stream"
		: "orbit";
	const label = !wait ? status.label : status.stepBadge
		? (wait.seconds >= 30 ? wait.label + " · " : "") + status.label : wait.label;
	return { motion, label };
}

export function desktopErrorMessage(cause: unknown): string {
	const raw = cause instanceof Error ? cause.message : String(cause);
	const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
	if (message.startsWith("Agent is already processing.")) return "上一轮仍在处理，本次指令未发送。请稍后重试。";
	return message;
}

export function toolPhase(name: string, args: unknown): "editing" | "testing" | "running" {
	if (/^(?:edit|write|multiedit|notebookedit)$/i.test(name)) return "editing";
	const command = (args as { command?: unknown } | null)?.command;
	if (name.toLowerCase() === "bash" && typeof command === "string" && isVerifyCommand(command)) return "testing";
	return "running";
}

function failedReply(message: Message | undefined): boolean {
	return message?.role === "assistant" && (message.stopReason === "error" || message.stopReason === "length");
}

export function phaseFromSnapshot(messages: Message[], tools: Record<string, ToolProgress>, running: boolean): RunPhase | undefined {
	if (running) {
		const current = Object.values(tools).findLast((tool) => tool.status === "running");
		return current ? toolPhase(current.name, current.args) : "running";
	}
	const last = messages.findLast((message) => message.role === "assistant");
	if (failedReply(last)) return "failed";
	if (last?.stopReason === "aborted") return "stopped";
	if (last?.stopReason === "stop") return "completed";
}

export function phaseFromEvent(previous: RunPhase | undefined, event: DesktopEvent["event"]): RunPhase | undefined {
	switch (event.type) {
		case "extension_ui_request":
			return ["confirm", "select", "input", "editor"].includes(event.method) ? "approval" : previous;
		case "agent_start": return "running";
		case "auto_retry_start": return "retrying";
		// A transport retry may succeed with a truncated assistant message.
		case "auto_retry_end": return event.finalError === "Retry cancelled" ? "stopped"
			: event.success && previous !== "failed" ? "running" : "failed";
		case "compaction_start": return "compacting";
		case "compaction_end": return event.errorMessage ? "failed" : event.aborted ? "stopped" : event.willRetry ? "running" : "completed";
		case "tool_execution_start": return toolPhase(event.toolName, event.args);
		case "tool_execution_end": return "running";
		case "message_end": return failedReply(event.message) ? "failed" : previous;
		case "desktop_error": return "failed";
		case "agent_settled": return event.aborted ? "stopped" : previous === "failed" ? "failed" : "completed";
		default: return previous;
	}
}
