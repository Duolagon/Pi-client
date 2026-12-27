import { getCurrentTools } from "@earendil-works/pi-ai";
import type { ContextWithSystemEvent, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { visiblePromptText } from "./file-references.ts";

// Suggestions are user-initiated, never a model retry or an instruction to
// expand permissions. Interpolate only the explicitly requested numeric PID.
export function processSuggestion(request: string): string | undefined {
	if (/(?:远程|远端|服务器|容器|虚拟机|远控|别的电脑|另一台|\b(?:ssh|remote|docker|kubernetes|kubectl|server|vm)\b)/i.test(request)) return;
	if (/(?:不要|禁止|不许|不得|无需|不用|别)(?:使用|调用|执行)?\s*(?:工具|ProcessQuery|任何工具|查询进程)|\b(?:do not|don't) (?:use|run|call) (?:any tools?|ProcessQuery)\b/i.test(request)) return;
	const pid = /\bpid\s*[:：#=]?\s*(\d{1,10})\b/i.exec(request)?.[1];
	if (pid && Number(pid) <= 2147483647) return `请用 ProcessQuery 查询本机 PID ${pid} 的进程名、CPU 和常驻内存。`;
	if (/查看|查询|看一下|检查|列出|找出|\b(?:show|list|check|inspect|find)\b/i.test(request) &&
		/(?:本机|当前|这台|电脑|\b(?:local|mac|current)\b)/i.test(request) && /进程|\bprocess(?:es)?\b/i.test(request))
		return "请用 ProcessQuery 查询本机进程的 CPU 和常驻内存。";
}

// Check the outgoing transcript, not the extension registry. Tool declarations
// may have been removed since the system prompt, or never exposed to the model.
export function offeredProcessSuggestion(messages: ContextWithSystemEvent["messages"]): string | undefined {
	const boundary = messages.findLastIndex(message => message.role === "user" || message.role === "custom");
	const user = messages[boundary];
	if (user?.role !== "user") return;
	const prompt = typeof user.content === "string" ? visiblePromptText(user.content) : user.content
		.map(block => block.type === "text" ? visiblePromptText(block.text) : "").join("\n");
	const suggestion = processSuggestion(prompt);
	if (!suggestion) return;
	for (let i = boundary + 1; i < messages.length; ++i) {
		const message = messages[i];
		// Respect a failed attempt, denied request, empty lookup or alternative
		// command. A successful schema lookup alone is not a process query.
		if (message.role === "toolResult" && (message.toolName !== "ToolSearch" || message.isError)) return;
		if (message.role === "assistant" && message.content.some(part => part.type === "toolCall" && part.name !== "ToolSearch")) return;
	}
	if (getCurrentTools(messages.filter(message => message.role === "system")).some(t => t.name === "ProcessQuery"))
		return suggestion;
}

export function claimsNoProcessTool(event: TurnEndEvent): boolean {
	const m = event.message;
	if (event.outcome !== "completed" || event.continue || event.toolResults.length || m.role !== "assistant" ||
		(m.stopReason !== "stop" && m.stopReason !== "length") || m.content.some(part => part.type === "toolCall")) return false;
	const answer = m.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
	return /(?:没有|缺少|不具备|并无|未提供|无法使用)[^。！？\n]{0,32}(?:进程查询工具|进程工具|ProcessQuery|本地命令|本地工具)|(?:只有|仅有|仅支持)(?:网页|网络)(?:搜索|检索)|\b(?:no|don't have|do not have) (?:access to )?(?:a |any )?(?:local (?:command|process)|process (?:lookup|query) tool|ProcessQuery)\b/i.test(answer);
}
