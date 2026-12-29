/**
 * Token usage and cost aggregation over Pi session JSONL files (/stats).
 * Files are streamed line by line and cached by size and mtime, so repeated
 * calls only re-read files that changed.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { BRANCH_USAGE, SUMMARY_USAGE, hasDirectToolUsage } from "./model-usage.ts";
import { addPriceGroup, subscriptionReceipts, unconfirmedSubscriptionUsage, type MeterUsage } from "./model-budget.ts";
import { catalogRates } from "./subscription-catalog.ts";
import { CHATGPT_PROVIDER } from "./chatgpt-types.ts";
import type { UsageBucket, UsageStatsReport } from "./shared.ts";

/** One usage sample, keyed for de-duplication across forked copies. */
export interface UsageRecord {
	key: string;
	day: string;
	model: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite12h?: number;
	cost: number;
	samples?: number;
	receipts?: MeterUsage[];
	unconfirmed?: true;
}

interface CachedFile {
	size: number;
	mtimeMs: number;
	records: UsageRecord[];
}

export const DEFAULT_USAGE_DAYS = 30;
export const MAX_USAGE_DAYS = 365;

/** Local calendar day "YYYY-MM-DD" for a millisecond timestamp. */
export function localDay(ms: number): string {
	const date = new Date(ms);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function text(value: unknown, max = 200): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** Extracts the usage record of one session entry line, or undefined when it has none. */
export function usageRecordFromLine(line: string): UsageRecord | undefined {
	if (!line.includes('"usage"') && !line.includes('"stopReason"') && !line.includes('"subscriptionUsageUnconfirmed"')) return undefined;
	let entry: unknown;
	try {
		entry = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (!entry || typeof entry !== "object") return undefined;
	const record = entry as { type?: unknown; kind?: unknown; id?: unknown; timestamp?: unknown; message?: unknown; usage?: unknown };
	// Pi bills summaries and cache refreshes separately. Other usage entries and
	// tool receipts may mirror child-session messages already counted elsewhere.
	const cacheWarm = record.type === "usage" && record.kind === "cache_warm";
	const summary = record.type === "usage" && record.kind === SUMMARY_USAGE;
	const branch = record.type === "usage" && record.kind === BRANCH_USAGE;
	const standalone = record.type === "compaction" || record.type === "branch_summary" || cacheWarm || summary || branch;
	const source = standalone ? record : record.type === "message" ? record.message : undefined;
	if (!source || typeof source !== "object") return undefined;
	const message = source as {
		role?: unknown;
		toolName?: unknown;
		provider?: unknown;
		model?: unknown;
		timestamp?: unknown;
		responseId?: unknown;
		stopReason?: unknown;
		subscriptionUsageUnconfirmed?: unknown;
		subscriptionReceipts?: unknown;
		usage?: unknown;
	};
	const direct = hasDirectToolUsage(message);
	if (!standalone && !direct && message.role !== "assistant") return undefined;
	const unconfirmed = !standalone && unconfirmedSubscriptionUsage(message);
	if (!unconfirmed && (!message.usage || typeof message.usage !== "object")) return undefined;
	const usage = (message.usage ?? {}) as { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; cost?: unknown };
	const cost = usage.cost && typeof usage.cost === "object" ? count((usage.cost as { total?: unknown }).total) : 0;
	const at =
		typeof message.timestamp === "number" && Number.isFinite(message.timestamp)
			? message.timestamp
			: typeof record.timestamp === "string"
				? Date.parse(record.timestamp)
				: Number.NaN;
	if (!Number.isFinite(at)) return undefined;
	const input = count(usage.input);
	const output = count(usage.output);
	const cacheRead = count(usage.cacheRead);
	const cacheWrite = count(usage.cacheWrite);
	const empty = !input && !output && !cacheRead && !cacheWrite && !cost;
	if (empty && !unconfirmed) return undefined;
	if (direct) {
		const key = `codemode|${text(record.id, 100) ?? ""}|${at}`;
		return { key, day: localDay(at), model: "Pi/Codemode", input, output, cacheRead, cacheWrite, cost, samples: 0 };
	}
	if (standalone) {
		const label = cacheWarm ? "缓存预热" : summary || record.type === "compaction" ? "上下文压缩" : "分支摘要";
		const key = `${record.type}|${text(record.id, 100) ?? ""}|${at}`;
		const model = `${text(message.provider) ?? "Pi"}/${text(message.model) ?? label}`;
		return { key, day: localDay(at), model, input, output, cacheRead, cacheWrite, cost, samples: 0 };
	}
	const provider = text(message.provider) ?? "unknown";
	const model = text(message.model) ?? "unknown";
	// Forked child sessions copy the parent's entries verbatim (same id and timestamp).
	const key = `${text(record.id, 100) ?? ""}|${at}|${text(message.responseId, 200) ?? ""}`;
	const sample: UsageRecord = { key, day: localDay(at), model: `${provider}/${model}`, input, output, cacheRead, cacheWrite, cost };
	const receipts = subscriptionReceipts(message);
	if (receipts) sample.receipts = receipts;
	if (unconfirmed) sample.unconfirmed = true;
	if (empty) sample.samples = 0;
	return sample;
}

/** Deduplicate the whole reply first. Only the first constituent request counts as a message. */
export function splitRequests(record: UsageRecord): UsageRecord[] {
	if (!record.receipts) return [record];
	return record.receipts.map((r, index) => ({
		key: record.key, day: record.day, model: r.actualModel ? CHATGPT_PROVIDER + "/" + r.actualModel : record.model,
		input: r.input, output: r.output, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite, cacheWrite12h: r.cacheWrite12h, cost: r.cost,
		samples: index ? 0 : record.samples, unconfirmed: index ? undefined : record.unconfirmed,
	}));
}

async function readRecords(path: string): Promise<UsageRecord[]> {
	const records: UsageRecord[] = [];
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({ input: stream, crlfDelay: Infinity });
	try {
		for await (const line of lines) {
			const record = usageRecordFromLine(line);
			if (record) records.push(record);
		}
	} finally {
		lines.close();
		stream.destroy();
	}
	return records;
}

function emptyBucket(): Omit<UsageBucket, "key"> {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0, messages: 0 };
}

function add(target: Omit<UsageBucket, "key">, record: UsageRecord): void {
	if (record.unconfirmed) target.unconfirmed = true;
	target.input += record.input;
	target.output += record.output;
	target.cacheRead += record.cacheRead;
	target.cacheWrite += record.cacheWrite;
	target.tokens += record.input + record.output + record.cacheRead + record.cacheWrite;
	target.cost += record.cost;
	target.messages += record.samples ?? 1;
}

export class UsageStatsCollector {
	private readonly cache = new Map<string, CachedFile>();
	/** Number of files read from disk (not served from cache) by the last collect call. */
	lastReads = 0;

	/**
	 * Aggregates usage of the given session files over the last `days` local days,
	 * today included. Unreadable or vanished files are skipped.
	 */
	async collect(files: string[], options: { days?: number; now?: number; onCalendarRecord?: (record: UsageRecord) => void } = {}, extraRecords: UsageRecord[] = []): Promise<UsageStatsReport> {
		const days = Math.min(MAX_USAGE_DAYS, Math.max(1, Math.floor(options.days ?? DEFAULT_USAGE_DAYS)));
		const now = options.now ?? Date.now();
		const start = new Date(now);
		start.setHours(0, 0, 0, 0);
		start.setDate(start.getDate() - (days - 1));
		const since = localDay(start.getTime());
		const today = localDay(now);
		// A calendar month can begin one day before the rolling 30-day view.
		const earliest = options.onCalendarRecord ? [since, today.slice(0, 8) + "01",
			localDay(new Date(now).setDate(new Date(now).getDate() - 6))].sort()[0] : since;
		const unique = [...new Set(files)];
		this.lastReads = 0;
		let skipped = 0;
		const perFile: UsageRecord[][] = [];
		for (const path of unique) {
			try {
				const info = await stat(path);
				if (!info.isFile()) throw new Error("not a file");
				const cached = this.cache.get(path);
				if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
					perFile.push(cached.records);
					continue;
				}
				const records = await readRecords(path);
				this.lastReads += 1;
				this.cache.set(path, { size: info.size, mtimeMs: info.mtimeMs, records });
				perFile.push(records);
			} catch {
				this.cache.delete(path);
				skipped += 1;
			}
		}
		for (const path of [...this.cache.keys()]) if (!unique.includes(path)) this.cache.delete(path);
		const seen = new Set<string>();
		const byDay = new Map<string, Omit<UsageBucket, "key">>();
		const byModel = new Map<string, Omit<UsageBucket, "key">>();
		const totals = emptyBucket();
		for (const records of [...perFile, extraRecords]) {
			for (const record of records) {
				if (record.day < earliest || record.day > today || seen.has(record.key)) continue;
				seen.add(record.key);
				for (const request of splitRequests(record)) {
					options.onCalendarRecord?.(request);
					if (request.day < since) continue;
					const model = byModel.get(request.model) ?? emptyBucket();
					byModel.set(request.model, model);
					add(model, request);
					if (request.model.startsWith(CHATGPT_PROVIDER + "/")) {
						const id = request.model.slice(CHATGPT_PROVIDER.length + 1);
						addPriceGroup(model.priceGroups ??= [], id, request, catalogRates(id));
					}
				}
				if (record.day < since) continue;
				const day = byDay.get(record.day) ?? emptyBucket();
				byDay.set(record.day, day);
				add(day, record);
				add(totals, record);
			}
		}
		return {
			generatedAt: now,
			rangeDays: days,
			since,
			files: unique.length - skipped,
			skipped,
			totals,
			days: [...byDay].map(([key, value]) => ({ key, ...value })).sort((a, b) => b.key.localeCompare(a.key)),
			models: [...byModel].map(([key, value]) => ({ key, ...value })).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens),
		};
	}
}
