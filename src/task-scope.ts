import type { DesktopTask } from "./task-types.ts";

export function isActiveTask(status: string) {
	return status === "queued" || status === "running" || status === "waiting_for_input";
}

/** Use the same traversal for the drawer count and the actual cancellation. */
export function cancellationTargets(tasks: readonly DesktopTask[], owner: string, options: { foregroundOnly?: boolean; backgroundOnly?: boolean }) {
	const targets: DesktopTask[] = [];
	const visited = new Set<string>([owner]);
	const collect = (parentId: string) => {
		for (const task of tasks) {
			if (task.parentConversationId !== parentId || visited.has(task.conversationId)) continue;
			visited.add(task.conversationId);
			const active = isActiveTask(task.status);
			if (options.foregroundOnly) {
				if (active && !task.runInBackground) targets.push(task);
				else if (!active) collect(task.conversationId);
				continue;
			}
			if (options.backgroundOnly) {
				if (active && task.runInBackground) targets.push(task);
				else collect(task.conversationId);
				continue;
			}
			if (active) targets.push(task);
			else collect(task.conversationId);
		}
	};
	collect(owner);
	return targets;
}

export function taskDescendants(tasks: readonly DesktopTask[], owner: string) {
	const children = new Map<string, string[]>();
	for (const task of tasks) {
		if (!task.parentConversationId) continue;
		const list = children.get(task.parentConversationId) ?? [];
		list.push(task.conversationId);
		children.set(task.parentConversationId, list);
	}
	const ids = new Set([owner]);
	for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
	ids.delete(owner);
	return ids;
}
