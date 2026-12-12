import assert from "node:assert/strict";
import { test } from "node:test";
import { cancellationTargets, taskDescendants } from "../src/task-scope.ts";
import type { DesktopTask } from "../src/task-types.ts";

test("drawer includes nested tasks and counts only the cancellation roots of this conversation", () => {
	const task = (conversationId: string, parentConversationId?: string, runInBackground = true) =>
		({ conversationId, parentConversationId, runInBackground, status: "running" } as DesktopTask);
	const tasks = [task("standalone"), task("other", "b"), task("foreground", "a", false),
		task("worker", "foreground"), task("nested", "worker"), task("direct", "a")];
	assert.deepEqual(taskDescendants(tasks, "a"), new Set(["foreground", "direct", "worker", "nested"]));
	assert.deepEqual(cancellationTargets(tasks, "a", { backgroundOnly: true }).map(t => t.conversationId), ["worker", "direct"]);
});
