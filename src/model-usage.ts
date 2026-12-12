/** Native Pi usage entries shared by the extension and desktop statistics. */
export const SUMMARY_USAGE = "desktop_summary";
export const BRANCH_USAGE = "desktop_branch_summary";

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
