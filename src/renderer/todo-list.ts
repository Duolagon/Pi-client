import type { DesktopTodosAPI, Message } from "../shared.ts";
import type { TodoRecord } from "../todo-types.ts";
import { parseTodoWrite, type TodoWriteItem } from "../todo-write.ts";
import { isChecklistStale } from "../task-eta.ts";

export interface TodoItem extends TodoWriteItem {
	startedAt?: number;
	completedAt?: number;
	paused?: boolean;
}

export type TodoLike = TodoWriteItem;

/** The in_progress item reads in its present-continuous form, like a spinner line. */
export function todoLabel(item: TodoItem, live = true): string {
	return live && !item.paused && item.status === "in_progress" && item.activeForm?.trim() ? item.activeForm.trim() : item.content;
}

export interface TodoWindow<T extends TodoLike> {
	rows: T[];
	hiddenBefore: number;
	/** Whether every hidden row above the window is finished, so the label can say so. */
	hiddenBeforeDone: boolean;
	hiddenAfter: number;
}

/**
 * At most `max` rows, centred on the item being worked on, so a long list keeps the current step
 * in view. Finished items above it are the first to be hidden.
 */
export function visibleTodos<T extends TodoItem>(items: readonly T[], max = 8): TodoWindow<T> {
	if (items.length <= max) return { rows: [...items], hiddenBefore: 0, hiddenBeforeDone: true, hiddenAfter: 0 };
	let focus = items.findIndex(item => item.status === "in_progress" && !item.paused);
	if (focus < 0) focus = items.findIndex(item => item.status === "in_progress");
	if (focus < 0) focus = items.findIndex((item) => item.status !== "completed");
	if (focus < 0) focus = items.length - 1;
	// Show one finished item above the current one for context; the rest of the window goes below.
	const start = Math.max(0, Math.min(focus - 1, items.length - max));
	return {
		rows: items.slice(start, start + max),
		hiddenBefore: start,
		hiddenBeforeDone: items.slice(0, start).every((item) => item.status === "completed"),
		hiddenAfter: items.length - start - max,
	};
}

const quote = (text: string) => `「${text.length > 40 ? `${text.slice(0, 40)}…` : text}」`;

/**
 * One line describing what a TodoWrite call changed against the list before it:
 * `完成「读文件」，开始「跑测试」`. The first call of a conversation reports the new list.
 */
export function todoDelta(previous: readonly TodoLike[] | undefined, next: readonly TodoLike[]): string {
	const done = next.filter((item) => item.status === "completed").length;
	const progress = `${done}/${next.length}`;
	if (!next.length) return "清空了任务清单";
	if (!previous?.length) return `创建了 ${next.length} 项任务 · ${progress}`;
	const before = new Map(previous.map((item) => [item.id, item]));
	const completed = next.filter((item) => item.status === "completed" && before.get(item.id)?.status !== "completed");
	const started = next.filter((item) => item.status === "in_progress" && before.get(item.id)?.status !== "in_progress");
	const added = next.filter((item) => !before.has(item.id));
	const nextIds = new Set(next.map((item) => item.id));
	const removed = previous.filter((item) => !nextIds.has(item.id));
	const parts: string[] = [];
	if (completed.length) parts.push(completed.length === 1 ? `完成${quote(completed[0].content)}` : `完成 ${completed.length} 项`);
	if (started.length) parts.push(started.length === 1 ? `开始${quote(started[0].content)}` : `开始 ${started.length} 项`);
	if (added.length) parts.push(`新增 ${added.length} 项`);
	if (removed.length) parts.push(`移除 ${removed.length} 项`);
	if (!parts.length) parts.push("更新了任务清单");
	return `${parts.join("，")} · ${progress}`;
}

type Proposal = Extract<Extract<Message, { role: "assistant" }>["content"][number], { type: "toolCall" }>;

export interface TodoHistory {
	// Tool IDs are only meaningful while matching an outstanding call. The row
	// must keep its own receipt even when another turn reuses that ID.
	updates: Map<Proposal, { todos: TodoItem[]; delta: string }>;
	receipts: Map<Proposal, Extract<Message, { role: "toolResult" }>>;
	latest?: { todos: TodoItem[]; timestamp: number; messageIndex: number; signature: string };
}

/** One source for the transcript, pinned checklist and composer. A proposal, even one
 * already in the live tool queue, cannot change the checklist until its receipt arrives. */
export function confirmedTodoHistory(messages: readonly Message[]): TodoHistory {
	const history: TodoHistory = { updates: new Map(), receipts: new Map() };
	const pending = new Map<string, Proposal>();
	const occurrences = new Map<string, number>();
	let turnStart = 0;
	for (const [messageIndex, msg] of messages.entries()) {
		if (msg.role === "user" || (msg.role === "assistant" && msg.stopReason !== "toolUse")) {
			turnStart = messageIndex;
			pending.clear();
		}
		if (msg.role === "assistant") {
			for (const block of msg.content) {
				if (block.type === "toolCall" && block.name === "TodoWrite") pending.set(block.id, block);
			}
			continue;
		}
		if (msg.role !== "toolResult" || msg.toolName !== "TodoWrite") continue;
		const proposal = pending.get(msg.toolCallId);
		if (!proposal) continue;
		pending.delete(msg.toolCallId);
		history.receipts.set(proposal, msg);
		if (msg.isError !== false) continue;
		// Older sessions may omit details. If present, the actual result supersedes requested args.
		const items = parseTodoWrite(msg.details && typeof msg.details === "object" && "todos" in msg.details ? msg.details : proposal.arguments);
		if (!items) continue;
		const timestamp = Number.isFinite(msg.timestamp) && msg.timestamp > 0 ? msg.timestamp : 0;
		const previous = history.latest?.todos;
		const sameTurn = history.latest && history.latest.messageIndex >= turnStart;
		const byId = new Map(previous?.map(item => [item.id, item]));
		const todos: TodoItem[] = items.map(item => {
			const previousItem = byId.get(item.id);
			// A cross-turn gap has no reliable duration. Keep measured completions,
			// but only the current turn can supply a running timer.
			const prior = sameTurn || previousItem?.status === "completed" ? previousItem : undefined;
			if (item.status === "pending") return item;
			if (item.status === "in_progress") {
				return { ...item, startedAt: prior?.status === "in_progress" ? prior.startedAt : timestamp || undefined };
			}
			return { ...item, startedAt: prior?.startedAt, completedAt: prior?.completedAt ?? (timestamp || undefined) };
		});
		history.updates.set(proposal, { todos, delta: todoDelta(previous, todos) });
		// Replay can contain reused call IDs and even missing timestamps. Count
		// only valid confirmations, without storing the draft or a message index.
		const key = `${timestamp}:${msg.toolCallId}`;
		const occurrence = (occurrences.get(key) ?? 0) + 1;
		occurrences.set(key, occurrence);
		history.latest = { todos, timestamp, messageIndex, signature: `write:${occurrence}:${key}` };
	}
	return history;
}

const hiddenKey = (conversationId: string) => `pi.hiddenChecklist.${conversationId}`;

export function readHiddenChecklist(storage: Pick<Storage, "getItem">, conversationId: string) {
	try {
		return storage.getItem(hiddenKey(conversationId)) ?? undefined;
	} catch {
		return undefined;
	}
}

export function hideChecklist(storage: Pick<Storage, "setItem">, conversationId: string, signature: string) {
	storage.setItem(hiddenKey(conversationId), signature);
}

/** One subscription feeds both the pinned list and drawer. Drop stale responses
 * even if an event, an unmount or a conversation switch overtakes a read. */
export function watchTodoBoard(api: Pick<DesktopTodosAPI, "list" | "onEvent">, id: string,
	apply: (items: TodoRecord[]) => void, failed: () => void) {
	let version = 0;
	const load = () => {
		const request = ++version;
		void api.list(id).then(items => {
			if (request === version) apply(items);
		}, () => {
			if (request === version) failed();
		});
	};
	const unsubscribe = api.onEvent?.(load);
	load();
	return () => {
		version++;
		unsubscribe?.();
	};
}

export async function completeSharedChecklist(api: Pick<DesktopTodosAPI, "update">, conversationId: string, board: readonly TodoRecord[]) {
	const open = board.filter(item => item.status !== "completed" && item.status !== "deleted");
	const results = await Promise.allSettled(open.map(item => api.update(conversationId, { id: item.id, status: "completed" })));
	const failed = results.find(result => result.status === "rejected");
	if (failed) throw failed.reason;
}

/** Keep the full board available to the drawer, but only expose measured times.
 * A later turn must not turn an old gap into a completed duration. */
export function sharedTodoRows(messages: readonly Message[], shared: readonly TodoRecord[], streamingIndex: number | null) {
	if (!shared.length) return [];
	const boundaries = messages.filter((msg, index) => msg.role === "user" ||
		(msg.role === "assistant" && index !== streamingIndex && msg.stopReason !== "toolUse"));
	const turnStart = boundaries.at(-1)?.timestamp ?? 0;
	const ordered = boundaries.every((msg, index) => Number.isFinite(msg.timestamp) && msg.timestamp > 0 &&
		(index === 0 || msg.timestamp >= boundaries[index - 1].timestamp));
	function measured(start: number, end: number) {
		if (!ordered || end < start) return false;
		// Locate the turn containing the completion, not the latest turn.
		// Missing history or an intervening final answer makes the interval unknown.
		let low = 0, high = boundaries.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (boundaries[mid].timestamp <= end) low = mid + 1;
			else high = mid;
		}
		const boundary = boundaries[low - 1];
		return boundary?.role === "user" && boundary.timestamp <= start;
	}
	return shared.filter(item => item.status !== "deleted").map(item => {
		// Ownership and description changes update updatedAt but cannot resume a task.
		const confirmedAt = item.lastInProgressAt ?? item.startedAt;
		const paused = item.status === "in_progress" && (!ordered || boundaries.at(-1)?.role === "assistant" || (confirmedAt ?? 0) < turnStart);
		let startedAt = item.startedAt;
		if (item.status === "in_progress" && startedAt && startedAt < turnStart) startedAt = paused ? undefined : confirmedAt;
		if (item.status === "completed" && (!startedAt || !item.completedAt || !measured(startedAt, item.completedAt))) startedAt = undefined;
		return { ...item, startedAt, paused };
	});
}

function sharedItem(item: TodoRecord & { paused: boolean }): TodoItem {
	const suffix = (item.owner ? ` (@${item.owner})` : "") + (item.blockedBy.length ? ` [阻塞于 #${item.blockedBy.join(", #")}]` : "");
	return {
		id: item.id,
		content: item.subject + suffix,
		...(item.activeForm ? { activeForm: item.activeForm + suffix } : {}),
		status: item.status === "deleted" ? "pending" : item.status,
		estimatedSeconds: item.estimatedSeconds,
		startedAt: item.startedAt,
		paused: item.paused,
		completedAt: item.completedAt,
	};
}

export function pinnedChecklist(
	messages: readonly Message[], latest: TodoHistory["latest"], shared: readonly TodoRecord[],
	running: boolean, dismissed?: string, now = Date.now(), streamingIndex: number | null = null,
) {
	const latestSharedTs = shared.reduce((max, item) => Math.max(max, item.updatedAt || item.createdAt || 0), 0);
	const useShared = shared.length > 0 && latestSharedTs >= (latest?.timestamp ?? 0);
	const items = useShared ? sharedTodoRows(messages, shared, streamingIndex).map(sharedItem) : latest?.todos ?? [];
	const lastUpdateTs = useShared ? latestSharedTs : latest?.timestamp ?? 0;
	const sig = useShared ? `shared:${latestSharedTs}` : latest?.signature ?? "";
	let userTurnsAfter = 0;
	let turnEnded = false;
	if (items.length) {
		for (const [index, msg] of messages.entries()) {
			const after = useShared ? msg.timestamp > latestSharedTs : index > (latest?.messageIndex ?? -1);
			if (!after) continue;
			if (msg.role === "user") userTurnsAfter++;
			if (msg.role === "assistant" && index !== streamingIndex && msg.stopReason !== "toolUse") turnEnded = true;
		}
	}
	const hidden = (!useShared && dismissed === sig) || isChecklistStale({
		isRunning: running,
		completedUserTurnsAfterLastUpdate: Math.max(0, userTurnsAfter - Number(running)),
		userTurnsAfterLastUpdate: userTurnsAfter,
		allCompleted: items.every(item => item.status === "completed"),
		staleAgeMs: lastUpdateTs > 0 ? Math.max(0, now - lastUpdateTs) : undefined,
	});
	const visible = hidden ? [] : items;
	const activeTodo = visible.find(item => item.status === "in_progress" && !item.paused)
		?? visible.find(item => item.status === "in_progress");
	const live = running && !!activeTodo && !activeTodo.paused && userTurnsAfter === 0 && !turnEnded;
	return { items: visible, useShared, sig, live, activeTodo };
}
