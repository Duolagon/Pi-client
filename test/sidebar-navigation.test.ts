import test from "node:test";
import assert from "node:assert/strict";
import { goalTitle } from "../src/goal-mode.ts";
import { groupSidebarConversations, organizeProjectHistory } from "../src/renderer/subagent-panel-state.ts";

test("opening a different project leaves the other project headings in place", () => {
	const projects = ["/one", "/two", "/three"];
	const { groups } = groupSidebarConversations(projects.map(project => ({ project, id: project, title: project, updatedAt: 1 })));
	for (const path of projects) assert.deepEqual(organizeProjectHistory(groups, projects, path).tree.map(p => p.path), projects);
});

test("automatic titles keep the subject instead of URL parameters or request boilerplate", () => {
	assert.equal(goalTitle("请你帮我检查一下项目的构建失败原因。\n详细日志"), "检查项目的构建失败原因");
	assert.equal(goalTitle("帮我完成这个比赛https://www.example.org/competitions/santa-2026/overview?key=private"), "完成比赛 · santa-2026");
	assert.equal(goalTitle("https://www.example.org?key=sensitive"), "example.org");
	assert.equal(goalTitle("现在你试试"), "现在你试试");
	assert.equal(goalTitle("请不要删除配置文件"), "请不要删除配置文件");
	assert.equal(goalTitle("1.2.3 · Fix regression"), "1.2.3 · Fix regression");
});

import { historyTime, isVerificationProject, orderedPaths, parseSidebarLayout, reorderProject } from "../src/renderer/sidebar-navigation.ts";

test("stored sidebar order tolerates corrupt data, closed paths, new projects and repeated moves", () => {
	const saved = parseSidebarLayout('{"order":["c","x",null,"b","b"],"collapsed":["c",3]}');
	assert.deepEqual(saved.collapsed, ["c"]);
	assert.deepEqual(parseSidebarLayout("{bad"), { order: [], collapsed: [] });
	const list = orderedPaths(["a","b","c","d"], saved.order);
	assert.deepEqual(list, ["c","b","a","d"]);
	assert.deepEqual(reorderProject(list, "c", "a"), ["b","a","c","d"]);
	assert.deepEqual(reorderProject(list, "a", "c"), ["a","c","b","d"]);
	assert.equal(reorderProject(list, "x", "c"), list);
});

test("only recognized temporary audit workspaces are grouped separately", () => {
	for (const path of ["/private/tmp/pi360-work.abc/project", "/tmp/pi-audit-987", "/var/folders/xy/123/T/pi360-work.abc"]) assert.ok(isVerificationProject(path));
	for (const path of ["/tmp/project", "/tmp/tests", "/repo/pi360-work.a", "/Users/owner/test", "/tmp/pi-audit"]) assert.ok(!isVerificationProject(path));
});

test("time column stays short across year boundaries", () => {
	const now = new Date(2026, 0, 1, 2).getTime();
	assert.equal(historyTime(now + 2000, now), "刚刚");
	assert.equal(historyTime(now - 3 * 3600_000, now), "3 小时");
	assert.equal(historyTime(now - 86400_000, now), "1 天");
	assert.equal(historyTime(new Date(2025, 3, 5).getTime(), now), "2025/4");
});
