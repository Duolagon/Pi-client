import type { AuxiliaryCosts, GrailState, SessionStats, Snapshot } from "./shared.ts";
import type { WerewolfState } from "./werewolf-types.ts";

type Tokens = SessionStats["tokens"];
type Counts = Partial<Tokens> | undefined;
const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;

function combine(merge: (a: number, b: number) => number, sources: Counts[]): Tokens {
	const result = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	for (const source of sources) {
		if (!source) continue;
		let total = 0;
		for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
			const n = count(source[key]);
			total += n;
			result[key] = merge(result[key], n);
		}
		result.total = merge(result.total, count(source.total) || total);
	}
	return result;
}

export const sumTokens = (...sources: Counts[]) => combine((a, b) => a + b, sources);
export const latestTokens = (...sources: Counts[]) => combine(Math.max, sources);

export type AuxiliaryEvent = { conversationId: string; costs: AuxiliaryCosts };
export type SessionUsage = ReturnType<typeof sessionUsage>;

/** Native stats include delivered child usage. The other ledgers contain independent requests only.
 * An older snapshot can arrive after a side request settles. Merge lifetime counters, never add both. */
export function sessionUsage(
	snapshot: Pick<Snapshot, "active" | "stats" | "pendingTaskUsage" | "auxiliaryCosts"> | undefined | null,
	event?: AuxiliaryEvent,
	judgement?: GrailState | null,
	review?: WerewolfState | null,
) {
	const id = snapshot?.active?.id;
	const saved = snapshot?.auxiliaryCosts;
	const live = id && event?.conversationId === id ? event.costs : undefined;
	const grail = id && judgement?.conversationId === id ? judgement : undefined;
	const wolf = id && review?.conversationId === id ? review : undefined;
	const btw = Math.max(saved?.btw ?? 0, live?.btw ?? 0);
	const commit = Math.max(saved?.commit ?? 0, live?.commit ?? 0);
	const delegated = Math.max(saved?.delegated ?? 0, live?.delegated ?? 0);
	const reviewCosts = {
		grail: grail?.spentUsd ?? grail?.verdicts.reduce((sum, item) => sum + (item.usage?.cost ?? item.costUsd ?? 0), 0) ?? 0,
		werewolf: wolf?.spentUsd ?? 0,
		pending: Boolean(grail?.running || wolf?.reviews.some(item => item.status === "pending")),
	};
	// Pending spend decreases as Pi receives tool results. Only pair it with the matching native snapshot.
	const pendingTaskUsage = snapshot?.pendingTaskUsage;
	const cost = (snapshot?.stats?.cost ?? 0) + (pendingTaskUsage?.cost ?? 0) + reviewCosts.grail + reviewCosts.werewolf + btw + commit + delegated;
	const tokens = sumTokens(snapshot?.stats?.tokens, pendingTaskUsage?.tokens, latestTokens(saved?.tokens, live?.tokens), grail?.tokens, wolf?.tokens);
	return { cost, tokens, btw, commit, delegated, pendingTaskUsage, reviewCosts };
}

export function sessionDollars(cost: number) {
	return "$" + cost.toFixed(cost > 0 && cost < 0.000001 ? 9 : cost > 0 && cost < 0.01 ? 6 : 4);
}
