/** Native Pi usage entries shared by the extension and desktop statistics. */
export const SUMMARY_USAGE = "desktop_summary";
export const BRANCH_USAGE = "desktop_branch_summary";
export const BACKGROUND_USAGE_PREFIX = "background agent ";

/** Pi 1.10 Codemode's own usage covers models.* only. Other tools, notably
 * Agent, may carry a rollup already charged to the delegated session. */
export function hasDirectToolUsage(message: { role?: unknown; toolName?: unknown }): boolean {
	return message.role === "toolResult" && message.toolName === "codemode";
}

/** Session spend in USD from the entries Pi records, including subagent usage entries. */
export function sessionCost(entries: readonly unknown[]): number {
	let total = 0;
	const add = (usage: unknown) => {
		const value = (usage as { cost?: { total?: unknown } } | undefined)?.cost?.total;
		if (typeof value === "number" && Number.isFinite(value) && value > 0) total += value;
	};
	for (const entry of entries as Array<{ type?: string; usage?: unknown; message?: { role?: string; usage?: unknown } }>) {
		if (entry.type === "usage" || entry.type === "compaction" || entry.type === "branch_summary") add(entry.usage);
		else if (entry.type === "message" && (entry.message?.role === "assistant" || entry.message?.role === "toolResult"))
			add(entry.message.usage);
	}
	return total;
}
