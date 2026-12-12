import type { SessionEntriesResult } from "../session-types.ts";
import type { GitCheckpoint } from "../git-types.ts";
import type { Message } from "../shared.ts";
import type { Transcript } from "../transcript.ts";

type AnchoredRole = "user" | "assistant";
type AnchoredMessage = Extract<Message, { role: AnchoredRole }>;
type RetryCharge = Pick<Extract<Message, { role: "assistant" }>, "usage">;
type TruncatedReply = { id: string; message: Extract<Message, { role: "assistant" }> };

function sameMessage(message: AnchoredMessage, candidate: { timestamp: number; content: unknown }): boolean {
	if (message.timestamp !== candidate.timestamp) return false;
	return JSON.stringify(message.content) === JSON.stringify(candidate.content);
}

/** Pair the visible transcript with Pi's active native branch, including repeated prompts. */
function matchMessageEntries(messages: Message[], session: SessionEntriesResult, role: AnchoredRole,
	hidden?: Map<string, RetryCharge[]>, cuts?: Map<string, TruncatedReply>): Record<number, string> {
	const entries = new Map(session.entries.map((entry) => [entry.id, entry]));
	const branch: { id: string; timestamp: number; content: unknown }[] = [];
	const visited = new Set<string>();
	const edits = new Map<string, Extract<SessionEntriesResult["entries"][number], { type: "context_edit" }>["replacement"]>();
	const omittedThisTurn = new Set<string>();
	let nextAssistant: string | undefined;
	let terminal: TruncatedReply | undefined;
	for (let id = session.leafId; id;) {
		if (visited.has(id)) return {};
		visited.add(id);
		const entry = entries.get(id);
		if (!entry) return {};
		// Walk only this leaf's ancestors. The most recent edit determines visibility.
		if (entry.type === "context_edit") {
			if (!edits.has(entry.targetId)) {
				edits.set(entry.targetId, entry.replacement);
				if (entry.replacement === null) omittedThisTurn.add(entry.targetId);
			} else {
				// Multiple edits may represent deliberate redaction. Never restore the original body.
				omittedThisTurn.delete(entry.targetId);
			}
		}
		if (entry.type === "branch_summary" || (entry.type === "message" && entry.message.role === "user")) {
			if (entry.type === "message" && terminal && edits.get(id) !== null) cuts?.set(id, terminal);
			terminal = undefined;
			omittedThisTurn.clear();
			nextAssistant = undefined;
		}
		if (entry.type === "message" && entry.message.role === role) {
			const edit = edits.get(id);
			if (edit !== null) {
				const content = role === "assistant" && typeof edit?.content === "string"
					? [{ type: "text", text: edit.content }] : edit?.content ?? entry.message.content;
				branch.push({ id, timestamp: entry.message.timestamp, content });
				if (role === "assistant") nextAssistant = id;
			} else if (hidden && entry.message.role === "assistant" && omittedThisTurn.has(id)) {
				const message = entry.message;
				if (nextAssistant && (message.stopReason === "error" || message.stopReason === "length")) {
					// Compaction and retry may intervene without a new user prompt.
					const charges = hidden.get(nextAssistant) ?? [];
					charges.push({ usage: message.usage });
					hidden.set(nextAssistant, charges);
				} else if (cuts && !nextAssistant && message.stopReason === "length") {
					// Pi omits the attempt *before* knowing whether it can retry. Recover
					// only public text for display, never thinking or partial tool calls.
					const content = message.content.flatMap(block => block.type === "text" ? [{ type: "text" as const, text: block.text }] : []);
					terminal = { id, message: { ...message, content } };
					nextAssistant = id;
				}
			}
		}
		id = entry.parentId;
	}
	branch.reverse();
	const visible = messages.flatMap((message, index) => message.role === role ? [{ message, index }] : []);
	const offset = branch.length - visible.length;
	if (offset < 0) return {};
	const pairs: Record<number, string> = {};
	// Compaction can omit a prefix of the native history. Anchor to the active leaf and validate each pair.
	for (let i = 0; i < visible.length; i++) {
		const entry = visible[i];
		const native = branch[offset + i];
		if (!sameMessage(entry.message, native)) return {};
		pairs[entry.index] = native.id;
	}
	return pairs;
}

export function matchUserEntries(messages: Message[], session: SessionEntriesResult): Record<number, string> {
	return matchMessageEntries(messages, session, "user");
}

export function matchAssistantEntries(messages: Message[], session: SessionEntriesResult): Record<number, string> {
	return matchMessageEntries(messages, session, "assistant");
}

function usageByIndex(ids: Record<number, string>, hidden: Map<string, RetryCharge[]>) {
	const retryUsage = new Map<number, RetryCharge[]>();
	for (const [index, id] of Object.entries(ids)) {
		const charges = hidden.get(id);
		if (charges) retryUsage.set(Number(index), charges.reverse());
	}
	return retryUsage;
}

export function assistantHistory(messages: Message[], session: SessionEntriesResult) {
	const hidden = new Map<string, RetryCharge[]>();
	const ids = matchMessageEntries(messages, session, "assistant", hidden);
	return { ids, retryUsage: usageByIndex(ids, hidden) };
}

/** The SDK projection stays authoritative for model context. Only the renderer gets these fragments. */
export function displayTurnHistory(history: Transcript, session: SessionEntriesResult,
	{ includeAssistants = true, running = false } = {}) {
	// Entries refresh at settlement. While the next turn is live, pair only the completed
	// prefix, then put its untouched streaming suffix back after any recovered fragments.
	const liveStart = running ? Math.max(0, history.messages.findLastIndex(m => m.role === "user")) : history.messages.length;
	const settled = running ? history.messages.slice(0, liveStart) : history.messages;
	const users = matchUserEntries(settled, session);
	const hidden = new Map<string, RetryCharge[]>();
	const cuts = new Map<string, TruncatedReply>();
	const assistants = includeAssistants ? matchMessageEntries(settled, session, "assistant", hidden, cuts) : {};
	if (!cuts.size || (history.streamingIndex !== null && history.streamingIndex < liveStart) || settled.some((message, i) =>
		(message.role === "assistant" && !assistants[i]) || (message.role === "user" && !users[i])))
		return { transcript: history, entryIds: users, ids: assistants, retryUsage: usageByIndex(assistants, hidden) };

	const messages: Message[] = [];
	const ids: Record<number, string> = {};
	const entryIds: Record<number, string> = {};
	let pending: TruncatedReply | undefined;
	const append = () => {
		if (!pending) return;
		ids[messages.length] = pending.id;
		messages.push(pending.message);
		pending = undefined;
	};
	for (const [i, message] of settled.entries()) {
		if (users[i]) {
			append();
			entryIds[messages.length] = users[i];
			pending = cuts.get(users[i]);
		}
		if (assistants[i]) ids[messages.length] = assistants[i];
		messages.push(message);
	}
	append();
	const added = messages.length - liveStart;
	if (running) messages.push(...history.messages.slice(liveStart));
	const streamingIndex = history.streamingIndex === null ? null : history.streamingIndex + added;
	return { transcript: { ...history, messages, streamingIndex }, entryIds, ids, retryUsage: usageByIndex(ids, hidden) };
}

export function checkpointByEntry(checkpoints: GitCheckpoint[]): Map<string, GitCheckpoint> {
	const byEntry = new Map<string, GitCheckpoint>();
	for (const checkpoint of checkpoints) {
		if (checkpoint.userEntryId && checkpoint.status !== "pending" && !byEntry.has(checkpoint.userEntryId))
			byEntry.set(checkpoint.userEntryId, checkpoint);
	}
	return byEntry;
}

/** Steered prompts share the first prompt's checkpoint. Keep history actions anchored to that first prompt. */
export function completionCheckpoint(byEntry: Map<string, GitCheckpoint>, entryId?: string): GitCheckpoint | undefined {
	if (!entryId) return undefined;
	return byEntry.get(entryId) ?? [...byEntry.values()].find(item => item.lastUserEntryId === entryId);
}

export function checkpointTitle(checkpoint: GitCheckpoint, phase?: string) {
	if (checkpoint.status === "restored") return "本轮记录的改动已恢复";
	if (checkpoint.status === "partially-restored") return "本轮改动已部分恢复";
	if (phase === "failed") return "任务失败，已有改动可检查";
	if (phase === "stopped") return "任务已停止，已有改动可检查";
	return "本轮改动可审查";
}

export function checkpointSummary(checkpoint: GitCheckpoint) {
	if (checkpoint.status === "restored" && !checkpoint.excludedFiles) return "会话与检查点已保留";
	const restored = new Set(checkpoint.restoredPaths);
	const files = checkpoint.changes.filter(file => file.afterKind !== "directory" && file.beforeKind !== "directory");
	const remaining = files.filter(file => !restored.has(file.path)).length;
	const scope = checkpoint.status === "restored" ? "已恢复到检查点"
		: checkpoint.status === "partially-restored" ? `已恢复 ${files.length - remaining} 个文件，剩余 ${remaining} 个`
		: `${files.length} 个文件 · 已记录检查点`;
	return checkpoint.excludedFiles ? `${scope} · ${checkpoint.excludedFiles} 个文件超出快照容量` : scope;
}

export function submittedPlan(messages: Message[]): { id: string; content: string } | undefined {
	const start = messages.findLastIndex((message) => message.role === "user");
	for (let i = messages.length - 1; i > start; i--) {
		const message = messages[i];
		if (message.role !== "toolResult" || message.toolName !== "ExitPlanMode") continue;
		if (message.isError) return undefined;
		const result = message.details as { saved?: boolean; content?: string } | undefined;
		return result?.saved && typeof result.content === "string" && result.content.trim()
			? { id: message.toolCallId, content: result.content } : undefined;
	}
}
