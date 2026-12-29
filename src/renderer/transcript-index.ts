import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import type { Message } from "../shared.ts";
import type { WerewolfReview } from "../werewolf-types.ts";
import { promptText } from "./transcript-presentation.ts";
import { werewolfReviewForReply } from "./werewolf-view.ts";

type Assistant = Extract<Message, { role: "assistant" }>;
type Unit =
	| { kind: "user"; message: Extract<Message, { role: "user" | "custom" }> }
	| { kind: "bash"; message: Extract<Message, { role: "bashExecution" }> }
	| { kind: "summary"; message: Extract<Message, { role: "branchSummary" | "compactionSummary" }> }
	| { kind: "turn"; messages: Assistant[] };

export type TranscriptRow = Unit & { key: string; lastIndex: number };

/** Index the projection shown to the user. Verification always receives the complete transcript.
 * Row identities survive late arrival of session entries and streamed tool results. */
export function transcriptRows(messages: readonly Message[]): TranscriptRow[] {
	const rows: TranscriptRow[] = [];
	for (const [index, message] of messages.entries()) {
		const key = `${message.role}-${message.timestamp}-${index}`;
		if (message.role === "assistant") {
			const prior = rows.at(-1);
			if (prior?.kind === "turn") {
				prior.messages.push(message);
				prior.lastIndex = index;
			} else rows.push({ kind: "turn", key, lastIndex: index, messages: [message] });
		} else if (message.role === "user" || (message.role === "custom" && message.display)) {
			rows.push({ kind: "user", key, lastIndex: index, message });
		} else if (message.role === "bashExecution") {
			rows.push({ kind: "bash", key, lastIndex: index, message });
		} else if (message.role === "branchSummary" || message.role === "compactionSummary") {
			rows.push({ kind: "summary", key, lastIndex: index, message });
		}
	}
	return rows;
}

/** Older failures stay inspectable. A partial stream, tool call or unrelated
 * provider cannot establish that a later subscription request succeeded. */
export function subscriptionHistory(rows: readonly TranscriptRow[], streamingIndex: number | null) {
	const history = new Map<number, "previous" | "recovered">();
	let later = false, recovered = false;
	for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i];
		if (row.kind !== "turn" || row.lastIndex === streamingIndex) continue;
		const last = row.messages.at(-1)!;
		if (last.stopReason === "toolUse") continue;
		if (last.provider === CHATGPT_PROVIDER) {
			if (later && last.stopReason === "error") history.set(row.lastIndex, recovered ? "recovered" : "previous");
			if (answerTime(last) !== undefined) recovered = true;
		}
		later = true;
	}
	return history;
}

export function reviewRow(rows: readonly TranscriptRow[], entries: Record<number, string> | undefined,
	reviews: readonly WerewolfReview[], reviewId: string) {
	return rows.find(row => row.kind === "turn" &&
		werewolfReviewForReply(reviews, row.messages.at(-1)!.timestamp, entries?.[row.lastIndex])?.id === reviewId);
}

/** Search only text that can actually be shown. In particular do not index system prompts,
 * workspace appendices, raw image payloads, provider metadata, or suppressed custom entries. */
export function findTranscript(rows: readonly TranscriptRow[], messages: readonly Message[], query: string) {
	const term = query.trim().toLowerCase();
	const hits: string[] = [];
	let occurrences = 0;
	if (!term) return { hits, occurrences };
	const results = new Map<string, Extract<Message, { role: "toolResult" }>>();
	for (const message of messages) if (message.role === "toolResult") results.set(message.toolCallId, message);
	const scan = (text: string | undefined) => {
		if (!text) return;
		const lower = text.toLowerCase();
		for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, i + term.length)) occurrences++;
	};
	for (const row of rows) {
		const before = occurrences;
		if (row.kind === "user") scan(promptText(row.message));
		else if (row.kind === "summary") scan(row.message.summary);
		else if (row.kind === "bash") {
			scan(row.message.command);
			scan(row.message.output);
		} else for (const message of row.messages) {
			scan(message.errorMessage);
			for (const block of message.content) {
				if (block.type === "text") scan(block.text);
				else if (block.type === "thinking" && !block.redacted) scan(block.thinking);
				else if (block.type === "toolCall") {
					scan(block.name);
					for (const value of Object.values(block.arguments)) if (typeof value === "string") scan(value);
					for (const item of results.get(block.id)?.content ?? []) if (item.type === "text") scan(item.text);
				}
			}
		}
		if (occurrences !== before) hits.push(row.key);
	}
	return { hits, occurrences };
}

export function answerTime(message: Message): number | undefined {
	if (message.role === "assistant" && message.stopReason === "stop" &&
		message.content.some(block => block.type === "text" && block.text.trim())) return message.timestamp;
}

export type ReadingMark = { received: number; seen: number };
export function updateReadingMark(previous: ReadingMark | undefined, timestamp: number, seen: boolean): ReadingMark | undefined {
	if (!Number.isSafeInteger(timestamp) || timestamp < 1) return previous;
	const received = Math.max(previous?.received ?? 0, timestamp);
	const read = seen ? Math.max(previous?.seen ?? 0, timestamp) : previous?.seen ?? 0;
	if (previous?.received === received && previous.seen === read) return previous;
	return { received, seen: read };
}

export type ReadingPosition = { key: string; offset: number };
export type TranscriptTarget = { key: string; kind: "find" | "review" } | (ReadingPosition & { kind: "restore" });
