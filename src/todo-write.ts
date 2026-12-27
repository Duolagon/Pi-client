/** Common contract for model-supplied TodoWrite calls and replayed receipts. */
export interface TodoWriteItem {
	id: string;
	content: string;
	activeForm?: string;
	status: "pending" | "in_progress" | "completed";
	estimatedSeconds?: number;
}

export const todoWriteLimits = { items: 50, id: 100, text: 500, seconds: 604_800 } as const;

function text(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length <= max && value.trim().length > 0;
}

/** Replacement is atomic. Rejecting a bad row must never turn a malformed list into a clear. */
export function parseTodoWrite(input: unknown): TodoWriteItem[] | undefined {
	if (!input || typeof input !== "object" || !("todos" in input)) return;
	const { todos } = input;
	if (!Array.isArray(todos) || todos.length > todoWriteLimits.items) return;
	const seen = new Set<string>();
	const items: TodoWriteItem[] = [];
	let hasActiveStep = false;
	for (const value of todos) {
		if (!value || typeof value !== "object" || Array.isArray(value)) return;
		const { id, content, activeForm, status, estimatedSeconds } = value as Record<string, unknown>;
		if (!text(id, todoWriteLimits.id) || seen.has(id) || !text(content, todoWriteLimits.text)) return;
		if (status !== "pending" && status !== "in_progress" && status !== "completed") return;
		if (status === "in_progress") {
			if (hasActiveStep) return;
			hasActiveStep = true;
		}
		if (activeForm !== undefined && !text(activeForm, todoWriteLimits.text)) return;
		if (estimatedSeconds !== undefined && (typeof estimatedSeconds !== "number" || !Number.isInteger(estimatedSeconds) ||
			estimatedSeconds < 1 || estimatedSeconds > todoWriteLimits.seconds)) return;
		seen.add(id);
		// Never accept model-supplied timestamps or other extra fields from history.
		items.push({ id, content, status, ...(activeForm && { activeForm }), ...(estimatedSeconds && { estimatedSeconds }) });
	}
	return items;
}
