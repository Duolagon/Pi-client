import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GrailVerdict, ReviewUsage, SessionStats } from "./shared.ts";
import { latestTokens, sumTokens } from "./session-usage.ts";
import { localDay, MAX_USAGE_DAYS, type UsageRecord } from "./usage-stats.ts";
import type { WerewolfReview } from "./werewolf-types.ts";

export interface ReviewBudget {
	spent: number;
	max: number;
	usage?: ReviewUsage;
	/** Live reservation hooks, never persisted with the report. */
	observed?: (total: number) => void;
	refresh?: () => Promise<void>;
	/** Automatic reviews may outlive the delegated turn that scheduled them. */
	canDispatch?: () => boolean;
}

function count(n: unknown): number {
	return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

export function addReviewUsage(budget: ReviewBudget, usage: Pick<ReviewUsage, "input" | "output" | "cacheRead" | "cacheWrite">, cost: number) {
	// An aborted stream can end with an all-zero placeholder before any usage is returned.
	if (!cost && ![usage.input, usage.output, usage.cacheRead, usage.cacheWrite].some(count)) return;
	budget.spent += cost;
	budget.observed?.(budget.spent);
	const total = budget.usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, messages: 0 };
	for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) total[key] += count(usage[key]);
	total.cost += cost;
	total.messages++;
}

export type AuxiliarySource = "btw" | "commit";
type Source = "grail" | "werewolf" | AuxiliarySource;
type ReviewRecord = UsageRecord & { source: Source };

/** Only accounting fields may outlive a report. Never archive prompts, claims, files or verdicts. */
export interface ReviewCharge {
	id: string;
	at: number;
	model: string;
	usage: ReviewUsage;
	blindCharge?: GrailVerdict["blindCharge"];
}

const fields = ["input", "output", "cacheRead", "cacheWrite", "cost", "messages"] as const;

/** Older reports only have an aggregate. Discard invalid splits, never the aggregate. */
function blindPortion(item: Report | ReviewCharge) {
	const part = "blindCharge" in item ? item.blindCharge : undefined;
	if (!part?.usage || typeof part.model !== "string" || !part.model || !item.usage) return;
	const usage = {} as ReviewUsage;
	for (const key of fields) {
		const n = part.usage[key];
		if (!Number.isFinite(n) || n < 0 || n > count(item.usage[key])) return;
		usage[key] = n;
	}
	if (usage.messages) return { model: part.model, usage };
}

type Report = GrailVerdict | WerewolfReview;

/** Reconstruct each run once, including cost-only reports written by older clients. */
export class ReviewLedger {
	private readonly charges = new Map<string, ReviewCharge>();
	spentUsd = 0;
	tokens = sumTokens();

	constructor(reports: Report[], saved: { archivedUsage?: ReviewCharge[]; spentUsd?: number; tokens?: SessionStats["tokens"] }) {
		for (const report of reports) this.add(report);
		if (Array.isArray(saved.archivedUsage)) for (const charge of saved.archivedUsage) this.add(charge);
		// A historic lifetime total has no date or model. Never add it to /stats.
		this.spentUsd = Math.max(this.spentUsd, count(saved.spentUsd));
		this.tokens = latestTokens(this.tokens, saved.tokens);
	}

	add(item: Report | ReviewCharge): void {
		if (!item || typeof item.id !== "string" || !item.id || this.charges.has(item.id) ||
			("status" in item && item.status === "pending")) return;
		const at = "at" in item ? item.at : "createdAt" in item ? item.createdAt : item.finishedAt;
		if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) return;
		const model = "at" in item ? item.model : "createdAt" in item ? item.reviewerModel :
			item.model && `${item.model.provider}/${item.model.id}`;
		const usage = item.usage;
		const cost = count(usage?.cost) || ("costUsd" in item ? count(item.costUsd) : 0);
		const messages = count(usage?.messages);
		if (!cost && !messages) return;
		const blindCharge = blindPortion(item);
		this.charges.set(item.id, {
			id: item.id, at, model: typeof model === "string" && model ? model : "unknown/unknown",
			...(blindCharge && { blindCharge }),
			usage: { input: count(usage?.input), output: count(usage?.output),
				cacheRead: count(usage?.cacheRead), cacheWrite: count(usage?.cacheWrite), cost, messages },
		});
		this.spentUsd += cost;
		this.tokens = sumTokens(this.tokens, usage);
	}

	/** Save only charges missing from the retained reports, for the longest supported /stats window. */
	archive(retained: Report[]): ReviewCharge[] {
		const visible = new Set(retained.map(item => item.id));
		const start = new Date();
		start.setHours(0, 0, 0, 0);
		start.setDate(start.getDate() - MAX_USAGE_DAYS + 1);
		return [...this.charges.values()].filter(item => !visible.has(item.id) && item.at >= start.getTime());
	}

	records(source: Source): ReviewRecord[] {
		return [...this.charges.values()].flatMap(({ id, at, model, usage, blindCharge }) => {
			const record = (key: string, name: string, { messages, ...values }: ReviewUsage): ReviewRecord => ({
				...values, key: `review:${source}:${key}`, source, day: localDay(at), model: name, samples: messages,
			});
			if (!blindCharge) return [record(id, model, usage)];
			const records = [record(`${id}:blind`, blindCharge.model, blindCharge.usage)];
			const remaining = { ...usage };
			for (const key of fields) remaining[key] -= blindCharge.usage[key];
			if (remaining.messages || remaining.cost) records.push(record(id, model, remaining));
			return records;
		});
	}
}

export function auxiliaryFile(dataDir: string, id: string, source: AuxiliarySource) {
	if (!/^[A-Za-z0-9-]{1,200}$/.test(id)) throw new Error("会话 ID 无效。");
	return join(dataDir, source, id + ".json");
}

/** No question, answer, or diff is needed to account for a no-session request. */
export async function readAuxiliaryLedger(dataDir: string, id: string, source: AuxiliarySource) {
	const file = auxiliaryFile(dataDir, id, source);
	try {
		const value = JSON.parse(await readFile(file, "utf8"));
		if (value?.version !== 1 || !Array.isArray(value.archivedUsage)) throw new Error("辅助请求用量记录无效。");
		return new ReviewLedger([], value);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return new ReviewLedger([], {});
		throw error;
	}
}

/** Each no-session run contributes once, never its cumulative balance. */
export async function readReviewUsage(dataDir: string, conversations: Set<string>) {
	const unique = new Map<string, ReviewRecord>();
	let skipped = 0;
	for (const source of ["grail", "werewolf", "btw", "commit"] as const) {
		const dir = join(dataDir, source);
		try {
			if (!(await lstat(dir)).isDirectory()) { skipped++; continue; }
			for (const file of await readdir(dir, { withFileTypes: true })) {
				if (!file.isFile() || !file.name.endsWith(".json") || !conversations.has(file.name.slice(0, -5))) continue;
				try {
					const data = JSON.parse(await readFile(join(dir, file.name), "utf8"));
					const items: (GrailVerdict | WerewolfReview)[] = source === "grail" ? data.verdicts : source === "werewolf" ? data.reviews : [];
					if (data.version !== 1 || !Array.isArray(items)) { skipped++; continue; }
					if ((data.archivedUsage !== undefined || source === "btw" || source === "commit") && !Array.isArray(data.archivedUsage)) skipped++;
					for (const entry of new ReviewLedger(items, data).records(source)) unique.set(entry.key, entry);
				} catch { skipped++; }
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") skipped++;
		}
	}
	return { records: [...unique.values()], skipped };
}
