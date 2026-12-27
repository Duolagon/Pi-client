import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComposerDraft, Prompt } from "./composer-draft.ts";
import type { DesktopPromptResult, PromptStatus } from "./shared.ts";

interface Receipt {
	id: string;
	digest: string;
	deliveryId?: string;
	status: Exclude<PromptStatus, "absent">;
}
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const uncertain = "上次发送尚未确认。请先核对会话和队列，避免重复执行。";
const mismatch = "相同请求 ID 不能用于另一条指令。";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** Write intent before the first side effect. A process exit during handoff leaves
 * an uncertain receipt, never permission to replay the command. No prompt bodies. */
export class PromptReceipts {
	private file: string;
	private active = new Map<string, { digest: string; promise: Promise<DesktopPromptResult> }>();
	private writes: Promise<unknown> = Promise.resolve();

	constructor(directory: string, conversation: string) {
		this.file = join(directory, `prompt-receipts-${hash(conversation)}.json`);
	}

	get busy() { return this.active.size > 0; }

	private async read(): Promise<Receipt[]> {
		const data = await readFile(this.file, "utf8").catch(error => {
			if (error.code === "ENOENT") return "[]";
			throw error;
		});
		const records: Receipt[] = JSON.parse(data);
		if (!Array.isArray(records) || records.some(record => !record || !idPattern.test(record.id) ||
			!["unknown", "started", "queued", "handled", "forked_skill"].includes(record.status)))
			throw new Error("发送回执损坏，无法确认是否已提交。");
		return records;
	}

	private update(record: Receipt, operation: "reserve" | "commit" | "release") {
		const write = this.writes.then(async () => {
			const records = await this.read();
			const previous = records.find(entry => entry.id === record.id);
			if (previous && operation === "reserve") return previous;
			const next = records.filter(entry => entry.id !== record.id);
			if (operation !== "release") next.push(record);
			// Never evict unresolved requests when rotating settled receipts.
			// An exposed composer request must not become eligible for another
			// execution just because 1024 newer messages have arrived.
			const settled = next.filter(entry => entry.status !== "unknown" && !entry.deliveryId).slice(-1024);
			const temp = this.file + "." + randomUUID() + ".tmp";
			try {
				await writeFile(temp, JSON.stringify([...settled, ...next.filter(entry => entry.status === "unknown" || entry.deliveryId)]), { mode: 0o600, flag: "wx" });
				await rename(temp, this.file);
			} finally {
				await rm(temp, { force: true });
			}
		});
		this.writes = write.catch(() => {});
		return write;
	}

	async status(id: string): Promise<PromptStatus> {
		if (!idPattern.test(id)) throw new Error("无效的发送请求 ID。");
		await this.active.get(id)?.promise.catch(() => {});
		await this.writes;
		return (await this.read()).find(entry => entry.id === id)?.status ?? "absent";
	}

	async submit(id: string, draft: ComposerDraft, behavior: Prompt["streamingBehavior"], action: () => Promise<DesktopPromptResult>, deliveryId?: string) {
		if (!idPattern.test(id)) throw new Error("无效的发送请求 ID。");
		const digest = hash(JSON.stringify([draft, behavior]));
		const active = this.active.get(id);
		if (active) {
			if (active.digest !== digest) throw new Error(mismatch);
			return active.promise;
		}
		const promise = this.run(id, digest, action, deliveryId);
		this.active.set(id, { digest, promise });
		try { return await promise; }
		finally { this.active.delete(id); }
	}

	private async run(id: string, digest: string, action: () => Promise<DesktopPromptResult>, deliveryId?: string): Promise<DesktopPromptResult> {
		const intent: Receipt = { id, digest, deliveryId, status: "unknown" };
		const existing = await this.update(intent, "reserve");
		if (existing) {
			if (existing.digest !== digest) throw new Error(mismatch);
			if (existing.status === "unknown") throw new Error(uncertain);
			return { disposition: existing.status };
		}
		let result: DesktopPromptResult;
		try {
			result = await action();
		} catch (error) {
			if (!(error instanceof Error) || ["PiTransportError", "AbortError", "TimeoutError"].includes(error.name) ||
				/请求超时|timed? ?out|timeout/i.test(error.message))
				throw new Error(uncertain, { cause: error });
			await this.update(intent, "release");
			throw error;
		}
		try {
			await this.update({ ...intent, status: result.disposition }, "commit");
		} catch (error) {
			throw new Error(uncertain, { cause: error });
		}
		return result;
	}

	// Called before the engine is opened. A durable admission can outlive
	// the RPC response that would normally settle its request receipt.
	async needsRecovery() {
		await this.writes;
		return (await this.read()).some(item => item.deliveryId && item.status === "unknown" && !this.active.has(item.id));
	}

	async recover(admissions: ReadonlyMap<string, "queued" | "started">, confirmed: ReadonlySet<string>) {
		await this.writes;
		for (const receipt of await this.read()) {
			if (receipt.status !== "unknown" || !receipt.deliveryId || this.active.has(receipt.id)) continue;
			const status = admissions.get(receipt.deliveryId) ?? (confirmed.has(receipt.deliveryId) ? "started" : undefined);
			if (status) await this.update({ ...receipt, status }, "commit");
		}
	}

	async remove() {
		if (this.busy) throw new Error("指令正在提交，请稍后再移除会话。");
		await this.writes;
		await rm(this.file, { force: true });
	}
}
