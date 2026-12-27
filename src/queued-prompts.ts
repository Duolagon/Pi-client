import { randomUUID } from "node:crypto";
import { draftPrompt, isSlashCommand, type ComposerDraft } from "./composer-draft.ts";
import { PiTransportError } from "./rpc.ts";
import type { QueueItemAction, QueuedPromptGroups, QueueLane as Lane } from "./shared.ts";

export type NativeQueue = Record<Lane, readonly string[]>;
interface Entry {
	text: string;
	recovery?: HeldPrompt;
}
type Entries = Record<Lane, Entry[]>;
export interface HeldPrompt {
	id: string;
	draft: ComposerDraft;
	lane: Lane;
	paused?: boolean;
	// Present only on drafts whose ID is carried into the engine's persisted user entry.
	admission?: "started" | "queued";
	withdrawal?: string;
}
interface HoldingArea {
	save(items: HeldPrompt[]): Promise<void>;
	changed(): void;
	failed?(error: unknown): void;
}

export class QueuedPrompts {
	private entries: Entries = { steering: [], followUp: [] };
	private input?: HeldPrompt;
	private nativeDirty = false;
	// An RPC can return "started", or Pi can pop a queue entry, before a user
	// message exists on disk. These are recovery copies, never runnable work.
	private pending = new Map<string, HeldPrompt>();
	// "Stop and send" spans the old turn settling and a second RPC. Keep the
	// original ordered drafts durable until the merged draft replaces them.
	private replacement?: { id: string; originals: HeldPrompt[] };
	private clearing?: Entries;
	// A timed-out RPC can still publish queue_update. Do not let another
	// prompt cross the boundary until Pi confirms ownership or clears it.
	private lateInput?: HeldPrompt;
	private clearUnconfirmed = false;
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

	get isolated() {
		return this.clearUnconfirmed || !!this.lateInput;
	}

	get paused() {
		return this.isolated || this.held.some(item => item.paused);
	}

	assertReady() {
		if (this.isolated || this.clearing) throw new Error("引擎排队状态未确认，请先撤回全部指令并核对。");
	}

	private rememberUnconfirmed(error: unknown) {
		if (!this.input || !(error instanceof Error) ||
			(!["PiTransportError", "AbortError", "TimeoutError"].includes(error.name) && !/请求超时|timed? ?out|timeout/i.test(error.message))) return;
		this.lateInput = { ...this.input, paused: true };
	}

	// Pi owns live native entries. Their on-disk copies are recovery-only and
	// must never set the delivery marker or appear twice in the live queue.
	private nativeDrafts(entries = this.entries) {
		return [...entries.steering, ...entries.followUp].flatMap(entry => entry.recovery ?? []);
	}

	private async persist(held = this.held) {
		if (!this.storage) return;
		this.nativeDirty = false;
		try {
			await this.storage.save([...(this.replacement?.originals ?? []), ...this.pending.values(), ...this.nativeDrafts(), ...held]);
		} catch (error) {
			this.nativeDirty = true;
			throw error;
		}
	}

	// Reads must run behind admission and clear_queue. A later acknowledgement
	// must never resurrect a withdrawn draft or release a different text twin.
	reconcile(read: () => Promise<ReadonlySet<string>>, settled = false, exited = false) {
		return this.serialize(async () => {
			if (!exited && !this.pending.size && !this.lateInput) return;
			const confirmed = await read();
			let changed = false;
			if (exited) {
				for (const item of this.nativeDrafts()) this.pending.set(item.id, item);
				this.entries = { steering: [], followUp: [] };
				this.clearUnconfirmed = false;
				this.held = this.held.map(item => ({ ...item, paused: true }));
				changed = true;
			}
			if (this.lateInput && confirmed.has(this.lateInput.id)) {
				this.held = this.held.filter(item => item.id !== this.lateInput!.id);
				this.lateInput = undefined;
				changed = true;
			}
			if (exited) this.lateInput = undefined;
			const recovered: HeldPrompt[] = [];
			for (const [id, item] of this.pending) {
				if (!confirmed.has(id)) {
					if (!settled) continue;
					recovered.push(item);
				}
				this.pending.delete(id);
				changed = true;
			}
			if (!changed) return;
			this.held = [...recovered, ...this.held];
			await this.persist();
			this.storage?.changed();
		});
	}

	flush() {
		return this.serialize(async () => {
			if (this.nativeDirty) await this.persist();
		});
	}

	private async replace(next: HeldPrompt[]) {
		await this.persist(next);
		this.held = next;
		this.storage?.changed();
	}

	hold(lane: Lane, draft: ComposerDraft, id: string = randomUUID(), tracked = false) {
		return this.serialize(async () => {
			this.assertReady();
			if (!this.held.some(item => item.id === id)) await this.replace([...this.held, { id, lane, draft, ...(tracked && { admission: "queued" as const }) }]);
		});
	}

	// A renderer may die between IPC and its IndexedDB commit. Keep the
	// transferred items paused until that same transaction is acknowledged.
	confirmWithdrawal(id: string) {
		return this.serialize(async () => {
			const remaining = this.held.filter(item => item.withdrawal !== id);
			if (remaining.length !== this.held.length) await this.replace(remaining);
		});
	}

	change(request: QueueItemAction, transferId?: string): Promise<ComposerDraft[]> {
		return this.serialize(async () => {
			this.assertReady();
			const items = [...this.held];
			const index = items.findIndex(item => item.id === request.id);
			const item = items[index];
			if (!item) throw new Error("指令已交给引擎或已撤回，请查看最新记录。");
			if (request.action === "withdraw") {
				if (transferId) items[index] = { ...item, paused: true, withdrawal: transferId };
				else items.splice(index, 1);
			} else if (request.action === "edit") {
				const draft = { ...item.draft, text: request.text };
				if (!draft.text.trim() && !draft.attachments.length) throw new Error("指令不能为空。");
				if (isSlashCommand(draft.text)) throw new Error("斜杠命令请撤回到输入框后单独执行。");
				draftPrompt(draft);
				items[index] = { ...item, draft };
				delete items[index].withdrawal;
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
			if (this.isolated) return;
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
				this.rememberUnconfirmed(error);
				if (this.input) this.held = previous.map(entry => entry === item ? { ...entry, paused: true } : entry);
				throw error;
			} finally {
				this.input = undefined;
				this.storage?.changed();
				await this.persist();
			}
		});
	}

	serialize<T>(action: () => Promise<T>): Promise<T> {
		const result = this.operation.then(action);
		this.operation = result.catch(() => {});
		return result;
	}

	async send<T>(lane: Lane, draft: ComposerDraft, submit: () => Promise<T>, deliveryId?: string): Promise<T> {
		return this.serialize(async () => {
			this.assertReady();
			if (deliveryId) {
				const transfer = this.replacement?.id === deliveryId ? this.replacement : undefined;
				if (transfer) this.replacement = undefined;
				this.pending.set(deliveryId, { lane, draft, id: deliveryId, admission: "started", paused: true });
				try { await this.persist(); }
				catch (error) {
					this.pending.delete(deliveryId);
					if (transfer) this.replacement = transfer;
					throw error;
				}
			}
			this.input = { lane, draft, id: deliveryId ?? randomUUID(), ...(deliveryId && { admission: "queued" as const }) };
			try {
				const result = await submit();
				if (deliveryId && (result as { disposition?: string })?.disposition === "handled") {
					this.pending.delete(deliveryId);
					this.nativeDirty = true;
				}
				return result;
			} catch (error) {
				this.rememberUnconfirmed(error);
				if (deliveryId && this.input) {
					this.pending.delete(deliveryId);
					this.nativeDirty = true;
				}
				if (this.lateInput) {
					this.held = [...this.held, this.lateInput];
					this.nativeDirty = true;
					this.storage?.changed();
				}
				throw error;
			} finally {
				this.input = undefined;
				// Commit the recovery copy before the caller acknowledges admission.
				if (this.nativeDirty) {
					try { await this.persist(); }
					catch (cause) {
						// The engine may already be executing this request. Keep its receipt uncertain.
						throw new PiTransportError("排队记录保存失败。", { cause });
					}
				}
			}
		});
	}

	update(queue: NativeQueue): void {
		if (this.clearing && !queue.steering.length && !queue.followUp.length && (this.entries.steering.length || this.entries.followUp.length))
			this.clearing = this.entries;
		const previous = this.nativeDrafts();
		this.entries = { steering: this.updateLane("steering", queue.steering), followUp: this.updateLane("followUp", queue.followUp) };
		if (this.clearUnconfirmed && !this.clearing && !queue.steering.length && !queue.followUp.length) {
			this.held = [...previous, ...this.held];
			this.clearUnconfirmed = false;
			this.lateInput = undefined;
		}
		const current = this.nativeDrafts();
		// clear_queue returns its drafts to pause/take. Only a real dequeue
		// needs to bridge the gap until Pi appends the matching user entry.
		if (!this.clearing && !this.clearUnconfirmed) {
			for (const item of previous) {
				if (item.admission && !current.includes(item) && !this.held.includes(item)) this.pending.set(item.id, item);
			}
		}
		if (this.storage && (previous.length !== current.length || previous.some((item, index) => item !== current[index]))) {
			this.nativeDirty = true;
			// Consumption also occurs outside a send. Serialize cleanup behind any
			// in-flight write, including a handoff or withdrawal.
			void this.flush().catch(error => this.storage?.failed?.(error));
		}
	}

	private updateLane(lane: Lane, next: readonly string[]): Entry[] {
		const previous = this.entries[lane];
		// Pi emits the new queue before it acknowledges the corresponding RPC input.
		// Its event contains expanded text, while the input holds the original draft and images.
		if (next.length === previous.length + 1 && previous.every((entry, index) => entry.text === next[index])) {
			const input = this.input ?? this.lateInput;
			const recovery = input?.lane === lane ? { ...input, paused: true } : undefined;
			if (recovery && this.lateInput) {
				this.held = this.held.filter(item => item.id !== recovery.id);
				this.lateInput = undefined;
			}
			if (recovery) {
				this.pending.delete(recovery.id);
				this.input = undefined;
			}
			return [...previous, { text: next[next.length - 1], recovery }];
		}
		// Pi dequeues the first occurrence of a matching text. Walk back from the newest entry
		// to keep the later drafts when identical text was submitted with different attachments.
		let index = previous.length - 1;
		return next.slice().reverse().map((text) => {
			while (index >= 0 && previous[index].text !== text) index--;
			return index >= 0 ? previous[index--] : { text };
		}).reverse();
	}

	private async drainNative(clear: () => Promise<NativeQueue>): Promise<HeldPrompt[]> {
		if (!this.entries.steering.length && !this.entries.followUp.length && !this.isolated) return [];
		this.clearing = this.entries;
		try {
			const result = await clear();
			const cleared = this.clearing;
			const retry = this.clearUnconfirmed;
			this.clearUnconfirmed = false;
			this.lateInput = undefined;
			if (retry && !result.steering.length && !result.followUp.length) return this.nativeDrafts(cleared);
			return (["steering", "followUp"] as const).flatMap(lane => result[lane].map((text, index) => {
				const entry = cleared[lane][index];
				return entry?.text === text && entry.recovery ? entry.recovery :
					{ lane, id: randomUUID(), draft: { text, attachments: [] }, paused: true };
			}));
		} catch (error) {
			// The empty event can arrive before OR after this timeout. In
			// either order freeze all drafts and reclaim native copies once.
			this.clearUnconfirmed = !!(this.entries.steering.length || this.entries.followUp.length || this.lateInput);
			const recovered = this.clearUnconfirmed ? [] : this.nativeDrafts(this.clearing);
			// A late event can arrive during the recovery write below. Switch
			// ownership synchronously so update() will reclaim it in that window.
			this.clearing = undefined;
			this.held = [...recovered, ...this.held.map(item => ({ ...item, paused: true }))];
			this.storage?.changed();
			await this.persist();
			throw error;
		} finally {
			this.clearing = undefined;
		}
	}

	// Aborting a Pi turn leaves its queue live. Reclaim only the prompts
	// returned by clear_queue, before an unrelated turn can consume them.
	pause(clear: () => Promise<NativeQueue>) {
		return this.serialize(async () => {
			if (!this.count) return;
			this.held = this.held.map(item => ({ ...item, paused: true }));
			const native = await this.drainNative(clear);
			this.held = [...native, ...this.held];
			this.storage?.changed();
			await this.persist();
		});
	}

	cancelReplacement(id: string) {
		return this.serialize(async () => {
			if (this.replacement?.id === id) {
				this.held = [...this.replacement.originals, ...this.held];
				this.replacement = undefined;
				this.storage?.changed();
				await this.persist();
				return true;
			}
			return this.held.some(item => item.id === id) || this.pending.has(id) || this.nativeDrafts().some(item => item.id === id);
		});
	}

	take(clear: () => Promise<NativeQueue>, send = false, replacementId?: string, transferId?: string): Promise<ComposerDraft[]> {
		return this.serialize(async () => {
			if (this.replacement) throw new Error("正在合并发送排队指令，请稍后重试。");
			if (send && this.paused) throw new Error("队列中有交付状态未确认的指令，请先撤回核对后再发送。");
			const native = await this.drainNative(clear);
			const held = this.held;
			const originals = [...native, ...held];
			if (replacementId && originals.length) {
				this.replacement = { id: replacementId, originals: originals.map(item => ({ ...item, paused: true })) };
			}
			try {
				if (transferId && originals.length) {
					await this.replace(originals.map(item => ({ ...item, paused: true, withdrawal: transferId })));
				} else if (held.length) await this.replace([]);
				else if (this.nativeDirty) await this.persist();
			} catch (error) {
				this.replacement = undefined;
				this.held = originals;
				this.storage?.changed();
				throw error;
			}
			return (["steering", "followUp"] as const).flatMap(lane =>
				originals.filter(item => item.lane === lane).map(item => item.draft));
		});
	}

	groups(): QueuedPromptGroups {
		const preview = (items: Entry[]) => items.map(({ text, recovery }) =>
			recovery ? recovery.draft.text.trim() || recovery.draft.attachments.map((item) => item.name).join("、") : text);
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
