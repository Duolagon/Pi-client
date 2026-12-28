import { safeConversationTitle } from "../src/conversation-title.ts";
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

test("titles never copy login values or credentials, including secrets cut by the display limit", () => {
	for (const input of [
		"登录 密码 DEMO123", "登陆到192.0.2.1 ll 246813579", "登录 192.0.2.1 admin DEMO123",
		"账号：demo 密码是DEMO123", "API_KEY=DEMO123", "Authorization: Bearer DEMO123",
		'{"password":"DEMO123"}', "请查看令牌：DEMO123", "password: 'DEMO123 extra'",
		"检查 sk-DEMOKEY123456", "临时验证码 246813579", "登录密码：DEMO123，记住",
		"请检查这个项目是否可以设置这个新的密码 DEMO123",
	]) {
		const title = goalTitle(input);
		assert.ok(title && !/DEMO|extra|192\.0\.2|24681/.test(title), input);
	}
	for (const topic of ["修复密码输入框", "检查登录状态", "分析 token 用量", "调整 API Key 设置", "实现密码重置功能"])
		assert.equal(goalTitle(topic), topic);
});

test("adjacent Chinese after the same URL keeps the distinguishing task, not its query or credentials", () => {
	for (const subject of ["访问权限", "计费明细"]) {
		for (const url of ["https://example.org/dashboard?project=demo", "https://example.org/page", "https://user:demo@example.org/page#section"]) {
			for (const gap of ["", " "]) {
				assert.equal(goalTitle("请你查看" + gap + url + gap + "的" + subject), "查看" + subject + " · example.org");
			}
		}
	}
	assert.equal(goalTitle("请你查看https://example.org/dashboard?key=demo我的配额，我没看到限制"), "查看我的配额，我没看到限制");
	assert.equal(goalTitle("查看https://example.org/页面的访问权限"), "查看页面的访问权限 · example.org");
});

test("topic exemptions never override a later credential, an explicit assignment or URL userinfo", () => {
	for (const value of [
		"token 统计，密码 DEMO123", "Token usage API_KEY=DEMO123", "密码=统计DEMO123",
		"登录https://user:中文秘密@example.org/path", "https://example.org/path中文?auth=DEMO123",
		"https://example.org/path?token=中文秘密", "https://example.org/path?token=abc我的秘密",
		"密码：DEMO123", "密码=DEMO123", "API key is DEMO123", "凭据 ghp_DEMO123456789",
	]) for (const transform of [safeConversationTitle, goalTitle]) {
		const title = transform(value);
		assert.doesNotMatch(title, /DEMO|秘密/, value);
		assert.equal(safeConversationTitle(title), title);
	}
	for (const value of ["分析 token 用量", "token 价格换算", "统计 Token 数量", "修复 API key 不生效", "login page tests"])
		assert.equal(safeConversationTitle(value), value);
});
