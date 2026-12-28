import assert from "node:assert/strict";
import test from "node:test";
import type { Conversation } from "../src/shared.ts";
import { groupSidebarConversations, sidebarProjectHistory } from "../src/renderer/subagent-panel-state.ts";

const chat = (project: string, id: string, options?: Partial<Conversation>): Conversation =>
	({ project, id, title: id, updatedAt: 1, ...options });
const pinned = { pinned: true };

test("switching keeps all-pinned projects in manual order, with each chat rendered once", () => {
	const paths = ["/website", "/demo", "/empty", "/archived"];
	const items = [
		chat("/demo", "first", pinned), chat("/demo", "second", { ...pinned, updatedAt: 4 }),
		chat("/website", "report", { group: "design" }), chat("/website", "third", { ...pinned, updatedAt: 3 }),
		chat("/archived", "old", { ...pinned, archived: true }),
	];
	const { groups, archived } = groupSidebarConversations(items);
	for (const current of ["/demo", "/website", "/demo"]) {
		const { tree, pinned, otherProjects } = sidebarProjectHistory(groups, paths, current, "all");
		assert.deepEqual(tree.map(p => p.path), ["/website", "/demo"]);
		assert.deepEqual(tree.flatMap(p => p.sections.flatMap(s => s.items.map(i => i.id))), ["report"]);
		assert.deepEqual(pinned.map(c => c.id), ["second", "third", "first"]);
		assert.deepEqual(otherProjects, ["/empty", "/archived"]);
		assert.deepEqual(archived.map(c => c.id), ["old"]);
	}
});

test("pinning, archiving and restoring the final chat of an inactive project", () => {
	for (const [isPinned, archived] of [[false, false], [true, false], [true, true], [true, false], [false, false]]) {
		const { groups } = groupSidebarConversations([chat("/demo", "one", { pinned: isPinned, archived })]);
		const result = sidebarProjectHistory(groups, ["/demo", "/website"], "/website", "all");
		assert.deepEqual(result.tree.map(p => p.path), archived ? ["/website"] : ["/demo", "/website"]);
		assert.deepEqual(result.otherProjects, archived ? ["/demo"] : []);
		assert.equal(result.pinned.length, Number(!archived && isPinned));
		assert.equal(result.tree[0].sections.length, Number(!archived && !isPinned));
	}
});

test("verification pins stay inside their disclosure, including unlisted paths and single-project mode", () => {
	const audit = "/private/tmp/pi360-work.abc";
	const { groups } = groupSidebarConversations([chat(audit, "audit", pinned)]);
	const all = sidebarProjectHistory(groups, ["/website"], "/website", "all");
	assert.deepEqual(all.pinned, []);
	assert.deepEqual(all.tree.map(p => p.path), ["/website"]);
	assert.deepEqual(all.audits.map(p => p.path), [audit]);
	assert.deepEqual(all.audits[0].sections[0].items.map(c => c.id), ["audit"]);
	const scoped = sidebarProjectHistory(groups, ["/website", audit], audit, "project");
	assert.deepEqual(scoped.pinned.map(c => c.id), ["audit"]);
	assert.deepEqual(scoped.tree, [{ path: audit, sections: [] }]);
	assert.deepEqual(scoped.audits, []);
});
