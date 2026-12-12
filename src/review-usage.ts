import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GrailVerdict, ReviewUsage } from "./shared.ts";
import { localDay, type UsageRecord } from "./usage-stats.ts";
import type { WerewolfReview } from "./werewolf-types.ts";

export interface ReviewBudget {
	spent: number;
	max: number;
	usage?: ReviewUsage;
}

function count(n: unknown): number {
	return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

export function addReviewUsage(budget: ReviewBudget, usage: Pick<ReviewUsage, "input" | "output" | "cacheRead" | "cacheWrite">, cost: number) {
	budget.spent += cost;
	const total = budget.usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, messages: 0 };
	for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) total[key] += count(usage[key]);
	total.cost += cost;
	total.messages++;
}

type Source = "grail" | "werewolf";
type ReviewRecord = UsageRecord & { source: Source };

/** Only --no-session reviewers live here. Each retained report contributes once, never its cumulative balance. */
export async function readReviewUsage(dataDir: string, conversations: Set<string>) {
	const unique = new Map<string, ReviewRecord>();
	let skipped = 0;
	for (const source of ["grail", "werewolf"] as const) {
		const dir = join(dataDir, source);
		try {
			if (!(await lstat(dir)).isDirectory()) { skipped++; continue; }
			for (const file of await readdir(dir, { withFileTypes: true })) {
				if (!file.isFile() || !file.name.endsWith(".json") || !conversations.has(file.name.slice(0, -5))) continue;
				try {
					const data = JSON.parse(await readFile(join(dir, file.name), "utf8"));
					const items: (GrailVerdict | WerewolfReview)[] = source === "grail" ? data.verdicts : data.reviews;
					if (data.version !== 1 || !Array.isArray(items)) { skipped++; continue; }
					for (const item of items) {
						if (!item || typeof item.id !== "string" || !item.id || ("status" in item && item.status === "pending")) continue;
						const at = "createdAt" in item ? item.createdAt : item.finishedAt;
						if (!Number.isFinite(at) || !Number.isFinite(new Date(at).getTime())) continue;
						const model = "createdAt" in item ? item.reviewerModel : item.model && `${item.model.provider}/${item.model.id}`;
						const usage = item.usage;
						const cost = count(usage?.cost) || count(item.costUsd);
						const samples = count(usage?.messages);
						if (!cost && !samples) continue;
						const key = `review:${source}:${item.id}`;
						unique.set(key, {
							key, day: localDay(at), source, model: typeof model === "string" && model ? model : "unknown/unknown",
							input: count(usage?.input), output: count(usage?.output), cacheRead: count(usage?.cacheRead),
							cacheWrite: count(usage?.cacheWrite), cost, samples,
						});
					}
				} catch { skipped++; }
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") skipped++;
		}
	}
	return { records: [...unique.values()], skipped };
}
