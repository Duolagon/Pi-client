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
