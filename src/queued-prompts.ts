import { randomUUID } from "node:crypto";
import { draftPrompt, type ComposerDraft } from "./composer-draft.ts";
import type { QueueItemAction, QueuedPromptGroups, QueueLane as Lane } from "./shared.ts";

export type NativeQueue = Record<Lane, readonly string[]>;
interface Entry {
	text: string;
	draft?: ComposerDraft;
}
type Entries = Record<Lane, Entry[]>;
export interface HeldPrompt {
	id: string;
	draft: ComposerDraft;
	lane: Lane;
	paused?: boolean;
}
interface HoldingArea {
	save(items: HeldPrompt[]): Promise<void>;
	changed(): void;
}

export class QueuedPrompts {
	private entries: Entries = { steering: [], followUp: [] };
	private input?: { lane: Lane; draft: ComposerDraft };
	private clearing?: Entries;
	private operation: Promise<unknown> = Promise.resolve();
	private held: HeldPrompt[] = [];
	private storage?: HoldingArea;

	constructor(storage?: HoldingArea, saved: HeldPrompt[] = []) {
		this.storage = storage;
		// After a process restart, never run a recovered draft on an unrelated turn.
		this.held = saved.map(item => ({ ...item, paused: true }));
	}

	get count() {
		return this.entries.steering.length + this.entries.followUp.length + this.held.length;
	}

	get paused() {
		return this.held.some(item => item.paused);
	}

	private async replace(next: HeldPrompt[]) {
		await this.storage?.save(next);
		this.held = next;
		this.storage?.changed();
	}

	hold(lane: Lane, draft: ComposerDraft, id: string = randomUUID()) {
		return this.serialize(async () => {
			if (!this.held.some(item => item.id === id)) await this.replace([...this.held, { id, lane, draft }]);
		});
	}

	change(request: QueueItemAction): Promise<ComposerDraft[]> {
		return this.serialize(async () => {
			const items = [...this.held];
			const index = items.findIndex(item => item.id === request.id);
			const item = items[index];
			if (!item) throw new Error("指令已交给引擎或已撤回，请查看最新记录。");
			if (request.action === "withdraw") {
				items.splice(index, 1);
			} else if (request.action === "edit") {
				const draft = { ...item.draft, text: request.text };
				if (!draft.text.trim() && !draft.attachments.length) throw new Error("指令不能为空。");
				if (draft.text.trimStart().startsWith("/")) throw new Error("斜杠命令请撤回到输入框后单独执行。");
				draftPrompt(draft);
				items[index] = { ...item, draft };
			} else {
				const sibling = request.action === "up"
					? items.findLastIndex((candidate, i) => i < index && item.lane === candidate.lane)
					: items.findIndex((candidate, i) => i > index && item.lane === candidate.lane);
				if (sibling < 0) throw new Error("指令顺序已更新。");
				[items[index], items[sibling]] = [items[sibling], item];
			}
			await this.replace(items);
			return request.action === "withdraw" ? [item.draft] : [];
		});
	}

	/** Only one item crosses into Pi per native boundary. An edit that arrives
	 * during the handoff sees the item as gone. Never clear and rebuild Pi's queue. */
	deliver(allowFollowUp: boolean, submit: (item: HeldPrompt) => Promise<void>): Promise<void> {
		return this.serialize(async () => {
			const item = this.held.find(entry => !entry.paused && entry.lane === "steering")
				?? (allowFollowUp ? this.held.find(entry => !entry.paused && entry.lane === "followUp") : undefined);
			if (!item) return;
			const previous = this.held;
			this.held = previous.filter(entry => entry.id !== item.id);
			this.input = item;
			try {
				await submit(item);
			} catch (error) {
				// A queue_update may have confirmed native ownership before the RPC
				// acknowledgement was lost. Never create a second copy in that case.
				if (this.input) this.held = previous.map(entry => entry === item ? { ...entry, paused: true } : entry);
				throw error;
			} finally {
				this.input = undefined;
				this.storage?.changed();
				await this.storage?.save(this.held);
			}
		});
	}

	serialize<T>(action: () => Promise<T>): Promise<T> {
		const result = this.operation.then(action);
		this.operation = result.catch(() => {});
		return result;
	}

	async send<T>(lane: Lane, draft: ComposerDraft, submit: () => Promise<T>): Promise<T> {
		return this.serialize(async () => {
			this.input = { lane, draft };
			try {
				return await submit();
			} finally {
				this.input = undefined;
			}
		});
	}

	update(queue: NativeQueue): void {
		if (this.clearing && !queue.steering.length && !queue.followUp.length && (this.entries.steering.length || this.entries.followUp.length))
			this.clearing = this.entries;
		this.entries = { steering: this.updateLane("steering", queue.steering), followUp: this.updateLane("followUp", queue.followUp) };
	}

	private updateLane(lane: Lane, next: readonly string[]): Entry[] {
		const previous = this.entries[lane];
		// Pi emits the new queue before it acknowledges the corresponding RPC input.
		// Its event contains expanded text, while the input holds the original draft and images.
		if (next.length === previous.length + 1 && previous.every((entry, index) => entry.text === next[index])) {
			const draft = this.input?.lane === lane ? this.input.draft : undefined;
			if (draft) this.input = undefined;
			return [...previous, { text: next[next.length - 1], draft }];
		}
		// Pi dequeues the first occurrence of a matching text. Walk back from the newest entry
		// to keep the later drafts when identical text was submitted with different attachments.
		let index = previous.length - 1;
		return next.slice().reverse().map((text) => {
			while (index >= 0 && previous[index].text !== text) index--;
			return index >= 0 ? previous[index--] : { text };
		}).reverse();
	}

	take(clear: () => Promise<NativeQueue>, send = false): Promise<ComposerDraft[]> {
		return this.serialize(async () => {
			if (send && this.paused) throw new Error("队列中有交付状态未确认的指令，请先撤回核对后再发送。");
			this.clearing = this.entries;
			try {
				const result = this.entries.steering.length || this.entries.followUp.length ? await clear() : { steering: [], followUp: [] };
				const cleared = this.clearing;
				const held = this.held;
				if (held.length) await this.replace([]);
				return (["steering", "followUp"] as const).flatMap((lane) => {
					const previous = cleared[lane];
					const native = result[lane].map((text, index) => {
						const saved = previous[index];
						return saved?.text === text && saved.draft ? saved.draft : { text, attachments: [] };
					});
					return [...native, ...held.filter(item => item.lane === lane).map(item => item.draft)];
				});
			} finally {
				this.clearing = undefined;
			}
		});
	}

	groups(): QueuedPromptGroups {
		const preview = (items: Entry[]) => items.map(({ text, draft }) =>
			draft ? draft.text.trim() || draft.attachments.map((item) => item.name).join("、") : text);
		const groups: QueuedPromptGroups = { steering: preview(this.entries.steering), followUp: preview(this.entries.followUp) };
		if (this.held.length) {
			const items: NonNullable<QueuedPromptGroups["items"]> = {
				steering: groups.steering.map(() => null), followUp: groups.followUp.map(() => null),
			};
			for (const { id, lane, draft, paused } of this.held) {
				const files = draft.attachments.map(item => item.name);
				groups[lane].push(draft.text.trim() || files.join("、"));
				items[lane].push({ id, text: draft.text, files, paused });
			}
			groups.items = items;
		}
		return groups;
	}

	preview(): string[] {
		const { steering, followUp } = this.groups();
		return [...steering, ...followUp];
	}
}
