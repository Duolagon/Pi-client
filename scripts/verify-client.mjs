import { verifyExecutionMotion } from "./verify-execution-motion.mjs";
import { verifySidebar } from "./verify-sidebar.mjs";
import { verifyExecutionChain } from "./verify-execution-chain.mjs";
import { verifyProcessQuery } from "./verify-process-query.mjs";
import { firstTestWindow } from "./test-window.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { access, chmod, cp, mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { verifyReliability } from "./verify-reliability.mjs";
import { verifyApprovalBoundaries } from "./verify-approval-boundaries.mjs";
import { verifyReviewRegressions } from "./verify-review-regressions.mjs";
import { verifyDesktopLayout } from "./verify-ui-v2.mjs";
import { verifyEditorSurfaces } from "./verify-editor-surfaces.mjs";
import { verifyCommitDraft } from "./verify-commit-draft.mjs";
import { verifyMultiRoles } from "./verify-multi-roles.mjs";
import { verifyWerewolf } from "./verify-werewolf.mjs";
import { verifyWorkspaceNavigation } from "./verify-workspace-navigation.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const executableArgument = process.argv.indexOf("--executable");
const builtExecutable = join(
	repo,
	"release/desktop",
	process.arch === "arm64" ? "mac-arm64" : "mac",
	"Pi Desktop.app/Contents/MacOS/Pi Desktop",
);
// To test the installed copy, pass --executable "/Applications/Pi Desktop.app/Contents/MacOS/Pi Desktop".
const executable = executableArgument >= 0 ? resolve(process.argv[executableArgument + 1]) : builtExecutable;
const capture = process.argv.includes("--screenshots");
const workspaceScreenshots = process.argv.includes("--workspace-screenshots") ? join(repo, "artifacts/workspace-regressions") : undefined;
if (workspaceScreenshots) await mkdir(workspaceScreenshots, { recursive: true });
const contestScreenshots = process.argv.includes("--contest-screenshots") ? join(repo, "artifacts/contest-handoff") : undefined;
const testArgs = process.platform === "darwin" ? ["--use-mock-keychain"] : [];
async function until(check, label, timeout = 20000) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (await check()) return;
		await delay(25);
	}
	throw new Error(`Timed out waiting for ${label}`);
}
await access(executable).catch(() => {
	throw new Error("Build the application first with npm run package, or pass --executable /path/to/application.");
});
console.log(`Verifying ${executable}`);
const root = await mkdtemp(join(tmpdir(), "pi-client-ui-"));
const project = join(root, "pi-client-demo");
const agentDir = join(root, "agent");
const cliFixtures = join(root, "bin");
const shellFixture = join(cliFixtures, "fixture-shell");
const exec = promisify(execFile);
const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
await mkdir(join(project, "src"), { recursive: true });
await mkdir(join(project, "test"));
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(cliFixtures);
// Preserve the fixture PATH when the packaged app captures the macOS login environment.
await writeFile(shellFixture, `#!/bin/sh
if [ "$1" = "-l" ] && [ "$2" = "-i" ] && [ "$3" = "-c" ]; then
	exec /bin/sh -c "$4"
fi
exec "$PI_DESKTOP_FIXTURE_SHELL" "$@"
`, { mode: 0o755 });
const prFixture = JSON.stringify({
	number: 123, title: "本地演示 PR", url: "https://example.invalid/pull/123", state: "OPEN",
	isDraft: false, headRefName: "fixture", baseRefName: "main", autoMergeRequest: null, statusCheckRollup: [],
});
await writeFile(join(cliFixtures, "gh"), `#!/bin/sh
case "$1 $2" in
	"pr view") printf '%s\\n' '${prFixture}' ;;
	"pr merge") printf '%s\\n' "$*" >> "\${0%/*}/gh-commands" ;;
	*) exit 1 ;;
esac
`, { mode: 0o755 });
await cp(join(repo, "test/fixtures/helpers"), join(agentDir, "extensions/helpers"), { recursive: true });
await cp(join(repo, "test/fixtures/ui-provider.js"), join(agentDir, "extensions/ui-provider.js"));
await writeFile(
	join(agentDir, "settings.json"),
	JSON.stringify({
		defaultProvider: "desktop-demo",
		defaultModel: "desktop-demo-1",
		thinkingLevel: "off",
		retry: { enabled: false, baseDelayMs: 12000 },
		compaction: { enabled: false, keepRecentTokens: 1 },
	}),
);
await writeFile(join(project, "src/greeting.mjs"), 'export function greet(name) {\n  return "";\n}\n');
await writeFile(
	join(project, "test/greeting.test.mjs"),
	'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { greet } from "../src/greeting.mjs";\ntest("返回中文问候语", () => assert.equal(greet("Pi"), "你好，Pi！"));\n',
);
await exec("git", ["init", "--initial-branch=main", project], { env: gitEnv });
await exec("git", ["add", "--", "src/greeting.mjs", "test/greeting.test.mjs"], { cwd: project, env: gitEnv });
await exec(
	"git",
	[
		"-c",
		"user.name=Desktop Test",
		"-c",
		"user.email=desktop@example.invalid",
		"-c",
		"commit.gpgSign=false",
		"commit",
		"-m",
		"test: Prepare desktop UI fixture",
	],
	{ cwd: project, env: gitEnv },
);
const env = {
	...process.env,
	PATH: `${cliFixtures}:${process.env.PATH}`,
	SHELL: process.platform === "darwin" ? shellFixture : process.env.SHELL,
	PI_DESKTOP_FIXTURE_SHELL: process.env.SHELL || "/bin/sh",
	ELECTRON_RUN_AS_NODE: undefined,
	HOME: root,
	CODEX_HOME: join(root, ".codex"),
	PI_CODING_AGENT_DIR: agentDir,
	PI_DESKTOP_DATA_DIR: join(root, "desktop"),
	PI_DESKTOP_WORKSPACE: project,
	PI_OFFLINE: "1",
	PI_TEST_GOAL_LOG: join(root, "goal-requests.log"),
	PI_TEST_KILL_ON_INPUT: process.argv.includes("--reliability") ? "1" : undefined,
	PI_TEST_EXIT_MARKER: process.argv.includes("--approval-boundaries") ? join(root, "exit-demo-engine") : undefined,
	ACP_TEST_CONFIG: "1",
};
for (const key of Object.keys(env))
	if (
		/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|AWS_|GOOGLE_APPLICATION_CREDENTIALS|PI_DESKTOP_KEY|PI_DESKTOP_CONNECTIONS|^LANGFUSE_)/.test(
			key,
		)
	)
		env[key] = undefined;
let application;
let page;
const checks = [];
let previewServer;
async function verifyClient() {
	application = await electron.launch({ executablePath: executable, args: testArgs, env, timeout: 30000 });
	page = await firstTestWindow(application);
	page.setDefaultTimeout(15000);
	const pageErrors = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));
	const snapshot = () => page.evaluate(() => window.pi.snapshot());
	const permissionOf = (value) => value.active?.permissionMode ?? value.settings.permission;
	const ready = () =>
		until(async () => {
			const value = await snapshot();
			return value.engineStatus === "ready" && value.state?.model?.provider === "desktop-demo";
		}, "Pi startup");
	const idle = () =>
		until(async () => {
			const value = await snapshot();
			return (
				!value.state?.isStreaming &&
				!value.state?.isCompacting &&
				(await page.getByRole("button", { name: "停止任务", exact: true }).count()) === 0
			);
		}, "the current response to settle");
	const submit = async (text) => {
		await page.getByRole("textbox", { name: "输入任务", exact: true }).fill(text);
		await page.getByRole("button", { name: "发送任务", exact: true }).click();
	};
	const closeError = async () => {
		await page.getByRole("button", { name: "关闭错误提示", exact: true }).click();
	};
	const openMore = async (name) => {
		await page.getByRole("button", { name: "更多工具", exact: true }).click();
		if (["打开 Kaggle Notebook", "本地网页预览", "Agents 与子 Agent", "MCP 服务器"].includes(name))
			await page.getByRole("menuitem", { name: "扩展与集成", exact: true }).click();
		await page.getByRole("menuitem", { name, exact: true }).click();
	};
	const selectListbox = async (control) => {
		await control.click();
		const id = await control.getAttribute("aria-controls");
		assert.ok(id, "Combobox exposes its active listbox");
		return page.getByRole("listbox").and(page.locator(`[id=${JSON.stringify(id)}]`));
	};
	const selectValue = async (control, value) => {
		const list = await selectListbox(control);
		await list.getByRole("option").and(page.locator(`[value=${JSON.stringify(value)}]`)).click();
		await list.waitFor({ state: "hidden" });
	};
	const selectControl = (name) => page.getByRole("combobox", { name, exact: true });
	const selectTier = async (value) => {
		await page.getByRole("button", { name: "添加内容", exact: true }).click();
		await page.getByRole("button", { name: "编排档位", exact: true }).click();
		const tiers = page.getByRole("group", { name: "编排档位", exact: true });
		await tiers.locator(`button[value="${value}"]`).click();
		await tiers.waitFor({ state: "hidden" });
	};
	const assertChatEdges = async (card) => {
		const boxes = await Promise.all([".cl-transcript", ".cl-composer-box", card].map((selector) => page.locator(selector).boundingBox()));
		assert.ok(boxes.every(Boolean), `Visible transcript, composer and ${card}`);
		const [transcript, ...rest] = boxes;
		for (const box of rest) {
			assert.ok(Math.abs(box.x - transcript.x) <= 2 && Math.abs(box.width - transcript.width) <= 2,
				`Chat edges should align for ${card}: ${JSON.stringify(boxes)}`);
		}
	};
	const screenshots = join(repo, "docs/screenshots");
	const captureClient = async (theme) => {
		await page.mouse.move(4, 88);
		await page.waitForFunction(() => !document.documentElement.dataset.resizing &&
			!document.querySelector(".cc-flash, .cc-exit-ghost-layer"));
		await page.evaluate(() => document.fonts.ready.then(() => true));
		await page.screenshot({ path: join(screenshots, `client-${theme}.png`), scale: "css", animations: "disabled" });
	};
	await ready();
	const restartClient = async (crash = false) => {
		if (crash) {
			// Target only the Electron process we launched for this disposable profile.
			const child = application.process();
			const exited = once(child, "exit", { signal: AbortSignal.timeout(15000) });
			assert.ok(child.kill("SIGKILL"));
			assert.deepEqual(await exited, [null, "SIGKILL"]);
		} else await application.close();
		application = await electron.launch({
			executablePath: executable,
			args: testArgs,
			env: { ...env, PI_DESKTOP_WORKSPACE: undefined },
			timeout: 30000,
		});
		page = await firstTestWindow(application);
		page.setDefaultTimeout(15000);
		page.on("pageerror", (error) => pageErrors.push(error.message));
		await ready();
		return { page, application };
	};
	if (process.argv.includes("--execution-motion")) {
		await verifyExecutionMotion({ page, project, application, snapshot, ready, idle, submit, openMore, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--execution-chain")) {
		await verifyExecutionChain({ page, project, snapshot, ready, idle, until, restartClient, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--process-query")) {
		await verifyProcessQuery({ page, project, snapshot, ready, idle, submit, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--reliability")) {
		await verifyReliability({ application, page, project, snapshot, ready, idle, submit, restartClient, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--approval-boundaries")) {
		await verifyApprovalBoundaries({ application, page, project, snapshot, ready, idle, submit,
			exitMarker: env.PI_TEST_EXIT_MARKER, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--review-regressions")) {
		await verifyReviewRegressions({ application, page, project, snapshot, idle, submit, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--sidebar")) {
		await verifySidebar({ page, project, root, openMore, submit, idle, restartClient, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--ui-v2")) {
		await verifyDesktopLayout({ application, page, root, openMore, selectValue, selectControl, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	if (process.argv.includes("--editors-only")) {
		await verifyEditorSurfaces({ application, page, project, agentDir, selectValue, selectControl, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		console.log("Editor surfaces, confirmation, conflict, recovery and navigation verified.");
		return;
	}
	if (capture) {
		await mkdir(screenshots, { recursive: true });
		await page.locator(".cc-starter-card").first().waitFor();
		await page.locator(".cc-ws-branch").waitFor();
		await captureClient("welcome");
	}
	// Exercise only new fixture conversations. Include the active chat and a collapsed archive.
	{
		const original = (await snapshot()).active.id;
		const [saved, first, last] = await page.evaluate(async () => {
			const ids = [];
			for (const title of ["整理部署文档", "修复登录后返回首页的问题", "核对订单列表的空状态和分页交互"]) {
				const id = (await window.pi.newConversation()).active.id;
				await window.pi.renameConversation(id, title);
				ids.push(id);
			}
			await window.pi.updateConversationMeta(ids[0], { archived: true });
			return ids;
		});
		await openMore("刷新会话");
		const list = page.getByRole("region", { name: "会话历史", exact: true });
		const item = id => list.locator('[data-conv-id="' + id + '"]');
		const options = list.getByRole("button", { name: "会话列表选项", exact: true });
		const multi = list.getByRole("button", { name: "多选", exact: true });
		await item(last).waitFor();
		await options.click();
		await multi.click();
		const remove = list.getByRole("button", { name: "删除", exact: true });
		assert.ok(await remove.isDisabled());
		await list.getByRole("button", { name: /^全选/ }).click();
		assert.equal(await list.getByRole("checkbox", { checked: true }).count(), 3);
		await list.getByRole("button", { name: /^已归档/ }).click();
		assert.equal(await item(saved).getAttribute("aria-checked"), "false");
		await item(saved).click();
		await list.getByRole("button", { name: /^已归档/ }).click();
		await list.getByRole("button", { name: /^取消全选/ }).click();
		await item(first).click();
		await item(last).click({ modifiers: ["Shift"] });
		assert.equal((await snapshot()).active.id, last, "selecting a row must not switch sessions");
		assert.equal(await item(original).getAttribute("aria-checked"), "false");
		await remove.click();
		const dialog = page.getByRole("dialog", { name: "删除 2 个会话？" });
		await dialog.waitFor();
		assert.equal(await dialog.locator("li").count(), 2);
		assert.match(await dialog.innerText(), /当前会话/);
		const cancel = dialog.getByRole("button", { name: "取消", exact: true });
		assert.ok(await cancel.evaluate(el => el === document.activeElement));
		await cancel.click();
		assert.equal((await snapshot()).conversations.length, 4);
		await remove.click();
		await dialog.getByRole("button", { name: "移到废纸篓", exact: true }).click();
		await options.waitFor();
		await until(async () => (await snapshot()).active?.id === original, "restore remaining non-archived conversation");
		assert.deepEqual((await snapshot()).conversations.map(c => c.id).sort(), [saved, original].sort());
		await options.click();
		await multi.click();
		await page.keyboard.press("Escape");
		await options.waitFor();
		await page.evaluate(id => window.pi.removeConversation(id), saved);
		await openMore("刷新会话");
		await options.click();
		await list.getByRole("button", { name: /^已归档/ }).waitFor({ state: "hidden" });
		await page.keyboard.press("Escape");
		checks.push("sidebar selection, collapsed archives, Shift range, safe cancellation and batch deletion");
	}
	assert.ok((await snapshot()).models.length >= 2);
	const installCodexFixture = async () => {
		const binary = join(root, "codex-fixture");
		await cp(join(repo, "test/fixtures/external-codex.mjs"), binary);
		await chmod(binary, 0o700);
		await page.evaluate(executable => window.pi.externalAgents.configure({ id: "codex", executable, enabled: true }), binary);
	};
	const verifyControllerLimit = async () => {
		await page.evaluate(async () => {
			const { active } = await window.pi.snapshot();
			await window.pi.sendPrompt(active.id, { text: "OLD_CONTROLLER_HISTORY " + "fixture log ".repeat(110_000).slice(0, 1_186_247), attachments: [] });
		});
		await page.waitForFunction(async () => {
			const { messages, state } = await window.pi.snapshot();
			return !state?.isStreaming && messages.some(message => message.role === "assistant" &&
				message.content?.some(part => part.type === "text" && part.text.includes("客户端与 Pi 引擎连接正常")));
		}, undefined, { timeout: 60_000, polling: 500 });
		await page.evaluate(async () => {
			const { settings } = await window.pi.snapshot();
			await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme,
				multiAgent: { controller: { model: { provider: "desktop-codex-cli", id: "fixture-large" }, nativeEffort: "low" } } });
		});
		await selectTier("multi");
		await submit("验证 Codex 长历史主控");
		await page.getByText("Codex 主控长历史回放成功", { exact: true }).waitFor();
		await idle();
		checks.push("the packaged Multi controller sends the current request, system and tools through codex exec after a 1,186,247-character history");
	};
	if (process.argv.includes("--siwc")) {
		const { verifySiwc } = await import("./verify-siwc.mjs");
		await verifySiwc({ application, page, root, project, submit, idle, snapshot, screenshots: workspaceScreenshots });
		assert.deepEqual(pageErrors, []);
		return;
	}
	const subscriptionProcess = process.argv.includes("--subscription-process");
	if (subscriptionProcess && process.platform !== "darwin") {
		console.log("Skipping macOS-only subscription process query");
		return;
	}
	const subscriptionStream = subscriptionProcess || process.argv.includes("--subscription-stream");
	if (subscriptionStream || process.argv.includes("--subscription-smoke")) {
		const binary = join(root, "subscription-fixture.mjs");
		await cp(join(repo, "test/fixtures/chatgpt-codex.mjs"), binary);
		await chmod(binary, 0o700);
		if (subscriptionStream) await writeFile(join(root, "subscription-stream"), "");
		await page.evaluate(executable => window.pi.externalAgents.configure({ id: "codex", executable, enabled: true }), binary);
		const button = name => page.getByRole("button", { name, exact: true });
		await button("设置").click();
		await button("ChatGPT 订阅").click();
		await button("改用本机 Codex").click();
		await button("登录 ChatGPT").click();
		await page.getByText("每周剩余 76%", { exact: true }).waitFor();
		assert.equal(await selectControl("订阅模型").innerText(), "gpt-fixture");
		await page.getByText("可用上下文 272,000 Token").waitFor();
		await selectValue(selectControl("订阅模型"), "gpt-fixture-2");
		await page.getByText("可用上下文 475,000 Token").waitFor();
		assert.equal(await button("500K · 默认").getAttribute("aria-pressed"), "true");
		await button("272K").click();
		await page.getByText("可用上下文 258,400 Token").waitFor();
		await button("872K").click();
		await page.getByText("可用上下文 828,400 Token").waitFor();
		if (subscriptionStream) {
			await button("连接并使用").click();
			await page.getByRole("dialog").waitFor({ state: "hidden" });
			const selected = (await snapshot()).state.model;
			assert.equal(selected.provider, "desktop-chatgpt");
			assert.equal(selected.contextWindow, 828400);
			const text = value => page.getByText(value, { exact: true });
			const events = () => readFile(join(root, "stream-events"), "utf8");
			if (subscriptionProcess) {
				await writeFile(join(root, "process-steps"), "");
				await writeFile(join(project, "operation.txt"), "synthetic operation completed");
				await submit("查看当前电脑为什么这么烫");
				await text("是否复测？").waitFor();
				await idle();
				await page.reload();
				await text("是否复测？").waitFor();
				await submit("要");
				await until(async () => {
					const last = (await snapshot()).messages.at(-1);
					return last?.role === "assistant" && (last.stopReason === "error" ||
						last.content.some(block => block.text === "复测完成"));
				}, "subscription process follow-up");
				await idle();
				const { messages } = await snapshot();
				const last = messages.at(-1);
				assert.equal(last.stopReason, "stop", last.errorMessage);
				await text("复测完成").waitFor();
				const receipts = messages.filter(m => m.role === "toolResult");
				assert.deepEqual(receipts.map(m => m.toolName), ["ToolSearch", "ProcessQuery", "read", "ProcessQuery"]);
				assert.ok(receipts.every(m => !m.isError));
				assert.equal((await readFile(join(root, "process-steps"), "utf8")).trim().split("\n").length, 6);
				assert.deepEqual(pageErrors, []);
				console.log("✓ Subscription follow-up can recheck processes after a one-word confirmation without replay");
				return;
			}
			await submit("SUB_FIRST");
			await text("实时片段甲").waitFor();
			await page.reload();
			await text("实时片段甲").waitFor();
			const livePhase = page.locator(".cc-dock-state-label");
			await livePhase.filter({hasText:"正在接收正文"}).waitFor({ timeout: 5000 });
			await page.locator('[data-motion="stream"] three-body-loader[paused]').waitFor();
			// Simulate a gap in the renderer only. The server is blocked on resume-stream.
			await page.evaluate(() => {
				const now = Date.now;
				Date.now = () => now() + 20000;
				window.restoreStreamClock = () => { Date.now = now; };
			});
			await livePhase.filter({hasText:/等待后续输出.*秒无新进展/}).waitFor({timeout: 4000});
			assert.ok(await livePhase.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
			if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-stream-gap.png"), scale: "css" });
			assert.equal(await page.locator(".cl-working three-body-loader").evaluate(el => el.frame == null && el.hasAttribute("paused")), true, "silent reply must pause the three-body indicator");
			await page.locator('[data-motion="silent"]').waitFor();
			const lock = page.locator(".cc-star-lock");
			await lock.waitFor();
			assert.equal(await lock.evaluate(el => el.getBoundingClientRect().width), 24);
			await lock.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
			assert.equal(await lock.evaluate(el => el.getAnimations().length), 0, "silent marker must settle");
			await page.evaluate(() => window.restoreStreamClock());
			await lock.waitFor({ state: "detached", timeout: 4000 });
			await livePhase.filter({hasText:"正在接收正文"}).waitFor({ timeout: 4000 });
			await page.locator('[data-motion="stream"]').waitFor();
			assert.ok((await snapshot()).state.isStreaming);
			assert.ok(await button("停止任务").isVisible());
			assert.equal(await events(), "thread\nturn1\n");
			if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-stream.png"), scale: "css" });
			await writeFile(join(root, "resume-stream"), "");
			await text("实时片段甲和完整回复乙").waitFor();
			await idle();
			const first = (await snapshot()).messages.at(-1);
			assert.equal(first.stopReason, "stop");
			assert.equal(first.usage.totalTokens, 45);
			assert.equal(first.usage.cacheRead, 10);
			await submit("SUB_NEXT");
			await text("后续").waitFor({timeout: 8000});
			assert.ok((await snapshot()).state.isStreaming);
			await writeFile(join(root, "resume-partial"), "");
			await text("后续正文丙").waitFor();
			await idle();
			const saved = await snapshot();
			const second = saved.messages.at(-1);
			assert.equal(second.stopReason, "stop");
			assert.equal(second.provider, "desktop-chatgpt");
			assert.equal(second.usage.totalTokens, 67);
			assert.equal(second.usage.cacheRead, 30);
			assert.equal(saved.modelUsage.find(entry => entry.provider === "desktop-chatgpt").tokens, 112);
			await page.reload();
			await text("后续正文丙").waitFor();
			assert.equal(await text("实时片段甲和完整回复乙").count(), 1);
			assert.equal(await text("实时片段甲").count(), 0);
			assert.equal(await events(), "thread\nturn1\nturn2\n");
			assert.ok(!(await stat(join(root, "exec-count")).catch(() => undefined)), "native turns must never be replayed via exec");
			assert.deepEqual(pageErrors, []);
			await submit("SUB_TOOL");
			const phase = page.locator(".cc-dock-state-label", { hasText: "正在准备工具参数" });
			await phase.waitFor({ timeout: 8000 });
			await page.reload();
			await phase.waitFor({ timeout: 8000 });
			await text("检查文件").waitFor();
			assert.doesNotMatch(await page.locator("body").innerText(), /PRIVATE_TOOL_DATA/);
			if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-tool-stream.png"), scale: "css" });
			assert.match(await phase.innerText(), /写入.*字符/);
			if (process.argv.includes("--subscription-stall") || process.argv.includes("--subscription-extend")) {
				const start = Date.now();
				const extend = button("延长等待 2 分钟");
				await extend.waitFor({ timeout: 75000 });
				if (process.argv.includes("--subscription-extend")) {
					await extend.focus();
					await page.keyboard.press("Enter");
					await page.getByText("已延长等待 2 分钟", {exact:true}).waitFor();
					await page.reload();
					await page.getByText("已延长等待 2 分钟", {exact:true}).waitFor();
					assert.equal(await extend.count(), 0);
					await button("停止任务").click();
					await idle();
					assert.equal((await snapshot()).messages.at(-1).stopReason, "aborted");
				} else {
					await page.getByText(/连续两分钟没有有效进展/).first().waitFor({ timeout: 75000 });
					await idle();
					assert.equal((await snapshot()).messages.at(-1).stopReason, "error");
					const elapsed = Date.now() - start;
					assert.ok(elapsed >= 115000 && elapsed <= 135000, String(elapsed));
					console.log("Native stalled after preview, stopped in", elapsed, "ms");
				}
				assert.equal(await extend.count(), 0);
				assert.doesNotMatch(JSON.stringify((await snapshot()).messages), /PRIVATE_TOOL_DATA/);
			} else {
				await button("停止任务").click();
				await idle();
				assert.equal((await snapshot()).messages.at(-1).stopReason, "aborted");
			}
			assert.equal(await phase.count(), 0);
			assert.equal(await events(), "thread\nturn1\nturn2\nturn3\n");
			assert.deepEqual(pageErrors, []);
			checks.push("native subscription text streams before completion, survives reload and reuses one isolated thread without replaying history or usage");
			console.log(JSON.stringify({ passed: checks }, null, 2));
			return;
		}
		await button("872K").hover();
		await delay(240);
		const contrast = await button("872K").evaluate(el => {
			const luminance = color => {
				const [r, g, b] = color.match(/\d+/g).slice(0, 3).map(Number).map(n => n / 255)
					.map(c => c < 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
				return 0.2126 * r + 0.7152 * g + 0.0722 * b;
			};
			const style = getComputedStyle(el);
			const a = luminance(style.color), b = luminance(style.backgroundColor);
			return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
		});
		assert.ok(contrast >= 4.5, "selected window stays readable on hover");
		const visibleAction = () => button("连接并使用").evaluate(el => {
			const r = el.getBoundingClientRect();
			return r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
		});
		assert.ok(await visibleAction(), "connection action should stay reachable without scrolling");
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-model.png"), animations: "disabled", scale: "css" });
		const modelWindow = await application.browserWindow(page);
		const modelBounds = await modelWindow.evaluate(w => w.getBounds());
		await modelWindow.evaluate(w => w.setSize(780, 620));
		await page.waitForFunction(() => innerWidth === 780 && !document.documentElement.dataset.resizing);
		assert.ok(await visibleAction(), "connection action remains visible at minimum width");
		assert.ok(await page.getByText("可用上下文 828,400 Token").evaluate(el => {
			const r = el.getBoundingClientRect();
			return el.contains(document.elementFromPoint(r.x + 2, r.bottom - 2));
		}), "usable window must not be hidden by the footer");
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-small.png"), animations: "disabled", scale: "css" });
		await modelWindow.evaluate((w, bounds) => w.setBounds(bounds), modelBounds);
		await page.waitForFunction(width => innerWidth === width, modelBounds.width);
		await selectValue(selectControl("订阅模型"), "gpt-fixture");
		if (process.env.PI_SUB_SCREENSHOT) await page.getByRole("dialog").screenshot({ path: process.env.PI_SUB_SCREENSHOT, scale: "css" });
		await button("连接并使用").click();
		await page.getByRole("dialog").waitFor({ state: "hidden" });
		assert.equal((await snapshot()).state.model.provider, "desktop-chatgpt");
		assert.equal((await snapshot()).state.model.contextWindow, 272000);
		await submit("subscription smoke");
		await page.getByText("SUB_REPLY_OK", { exact: true }).waitFor();
		await idle();
		await page.reload();
		await button("设置").click();
		await button("设为默认并使用").waitFor();
		assert.equal(await readFile(join(root, "quota-count"), "utf8"), "x");
		await button("刷新状态").click();
		await until(async () => (await readFile(join(root, "quota-count"), "utf8")) === "xx", "manual quota refresh");
		await page.getByText("预算与通知", { exact: true }).click();
		for (const [label, value] of [["模型 Token 上限", "90"], ["模型金额上限", "0.01"],
			["折算输入单价", "2"], ["折算缓存读取单价", "0.2"], ["折算输出单价", "10"]]) {
			await page.getByLabel(label, { exact: true }).fill(value);
		}
		if (process.env.PI_BUDGET_SCREENSHOT) await page.getByRole("dialog").screenshot({ path: process.env.PI_BUDGET_SCREENSHOT, scale: "css" });
		await button("保存设置").click();
		await page.getByRole("dialog").waitFor({ state: "hidden" });
		const metered = (await snapshot()).modelUsage.find(m => m.provider === "desktop-chatgpt");
		assert.equal(metered.tokens, 45);
		assert.equal(metered.cost, 0);
		assert.equal(metered.equivalent, 0.000112);
		const strip = button("查看订阅用量");
		assert.match(await strip.getAttribute("title"), /本会话订阅用量 · 45 Token · API 等值 \$0.000112/);
		assert.match(await strip.innerText(), /周额度剩余 76%/);
		assert.doesNotMatch(await strip.innerText(), /Token|API 等值/);
		await page.locator(".cl-side-foot .pi-sub-strip").waitFor();
		await button("收起侧栏").click();
		await page.locator(".cl-composer > .pi-sub-strip").getByText("API 等值 $0.000112", { exact: true }).waitFor();
		await page.locator(".cl-side-foot").waitFor({ state: "hidden" });
		await button("展开侧栏").click();
		await page.locator(".cl-side-foot .pi-sub-strip").waitFor();
		assert.equal(await strip.count(), 1);
		if (process.env.PI_SUB_STRIP_SCREENSHOT) await strip.screenshot({ path: process.env.PI_SUB_STRIP_SCREENSHOT, scale: "css" });
		await strip.click();
		const usageDialog = page.getByRole("dialog", { name: "用量统计" });
		const usageWindow = await application.browserWindow(page);
		const initialBounds = await usageWindow.evaluate(w => w.getBounds());
		await usageWindow.evaluate(w => w.setSize(780, 620));
		await page.waitForFunction(() => innerWidth === 780 && !document.documentElement.dataset.resizing);
		const scopeTable = usageDialog.getByRole("table", { name: "按范围统计订阅用量" });
		await scopeTable.getByRole("row").filter({ hasText: "本月" }).getByText("$0.000112", { exact: true }).waitFor();
		for (const label of ["本次任务", "当前会话", "今天", "本周", "本月"]) {
			const cells = await scopeTable.getByRole("row").filter({ hasText: label }).getByRole("cell").allTextContents();
			assert.equal(cells[0], "45", label);
			assert.equal(cells[1], "$0.000112", label);
		}
		assert.equal(await readFile(join(root, "quota-count"), "utf8"), "xx");
		await usageDialog.getByText("缓存命中率 25.0%", { exact: true }).waitFor();
		await usageDialog.getByText(/周额度已用 24%/).waitFor();
		assert.doesNotMatch(await usageDialog.innerText(), /5\s*小时/);
		const refreshUsage = button("刷新额度和用量");
		await refreshUsage.waitFor();
		await page.waitForFunction(() => {
			const dialog = document.querySelector("dialog[open]");
			const rect = dialog?.querySelector(".cc-usage .dialog-actions")?.getBoundingClientRect();
			return rect && rect.bottom <= dialog.getBoundingClientRect().bottom && rect.bottom <= innerHeight;
		});
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "usage-small.png"), animations: "disabled", scale: "css" });
		await usageWindow.evaluate((w, bounds) => w.setBounds(bounds), initialBounds);
		await usageWindow.dispose();
		if (process.env.PI_SUB_DASH_SCREENSHOT) {
			await usageDialog.evaluate(el => Promise.all(el.getAnimations({ subtree: true })
				.filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
			await usageDialog.screenshot({ path: process.env.PI_SUB_DASH_SCREENSHOT, scale: "css", animations: "disabled" });
		}
		await button("刷新额度和用量").click();
		await until(async () => (await readFile(join(root, "quota-count"), "utf8")) === "xxx", "refresh account limits once from dashboard");
		await button("全部用量 · 30 天").click();
		await usageDialog.getByText("按模型", { exact: true }).waitFor();
		await button("订阅用量").click();
		await usageDialog.getByRole("button", { name: "关闭", exact: true }).last().click();
		await usageDialog.waitFor({ state: "hidden" });
		checks.push("subscription strip and usage dashboard show five scopes, share the quota cache, and expose the 30-day report");
		await button("设置").click();
		await button("API Key").click();
		await selectControl("模型服务商").waitFor();
		await button("取消").click();
		const picker = selectControl("选择模型");
		assert.match(await picker.innerText(), /订阅 · gpt-fixture/);
		const list = await selectListbox(picker);
		await list.getByRole("option").filter({ hasText: "gpt-fixture-2" }).click();
		await until(async () => (await snapshot()).state.model.id === "gpt-fixture-2", "ordinary subscription model switch");
		assert.equal((await snapshot()).state.model.contextWindow, 475000);
		await page.evaluate(() => window.pi.command({ type: "set_auto_compaction", enabled: true }));
		await openMore("项目记忆与状态");
		await page.getByRole("tab", { name: /上下文分析/ }).click();
		const context = page.getByRole("dialog", { name: "项目记忆与会话状态" });
		await context.getByText(/475,000 tokens/).first().waitFor();
		await context.getByText(/458,616 tokens/).waitFor();
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-context.png"), animations: "disabled", scale: "css" });
		await page.keyboard.press("Escape");
		await context.waitFor({ state: "hidden" });
		await page.reload();
		await until(async () => (await snapshot()).state?.model?.contextWindow === 475000, "subscription capacity survives reload");
		checks.push("model switch aligns CLI capacity, effective context, automatic compaction and restored state");
		await button("设置").click();
		await selectValue(selectControl("订阅模型"), "gpt-fixture-2");
		await button("872K").click();
		await page.getByText("可用上下文 828,400 Token").waitFor();
		await button("设为默认并使用").click();
		await page.getByRole("dialog").waitFor({ state: "hidden" });
		await until(async () => (await snapshot()).state.model.contextWindow === 828400, "apply 872K to the running model");
		await submit("verify extended window");
		await until(async () => (await readFile(join(root, "window-args"), "utf8")).includes("gpt-fixture-2 model_context_window=872000"), "nominal window reaches CLI");
		await idle();
		await page.reload();
		await page.locator(".pi-window-badge", { hasText: "872K" }).waitFor();
		assert.equal((await snapshot()).stats.contextUsage.contextWindow, 828400);
		await page.locator(".cc-status-hud-trigger").click();
		await page.getByText(/可用 828,400/).first().waitFor();
		assert.ok(await page.locator(".cc-telemetry-actions button").evaluateAll(buttons => buttons.length > 0 && buttons.every(b => {
			const range = document.createRange();
			range.selectNodeContents(b.lastChild);
			return b.scrollWidth <= b.clientWidth + 1 && range.getClientRects().length === 1;
		})), "context actions must fit on a single line");
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-872-hud.png"), animations: "disabled", scale: "css" });
		await page.keyboard.press("Escape");
		await openMore("项目记忆与状态");
		await page.getByRole("tab", { name: /上下文分析/ }).click();
		await context.getByText(/订阅窗口 872K/).waitFor();
		await context.getByText(/812,016 tokens/).waitFor();
		assert.ok((await context.locator(".cc-compact-row input").boundingBox()).height >= 32);
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-872-context.png"), animations: "disabled", scale: "css" });
		await page.keyboard.press("Escape");
		await context.waitFor({ state: "hidden" });
		const calls = async () => (await readFile(join(root, "exec-count"), "utf8")).length;
		const count = await calls();
		const waitLabel = page.locator(".cc-dock-state-label");
		await submit("SUB_STUCK");
		await waitLabel.filter({ hasText: "订阅已返回进展" }).waitFor({ timeout: 8000 });
		const stuckPid = Number(await readFile(join(root, "stuck-cli"), "utf8"));
		await page.getByText("SUB_STUCK_DELIVERED", { exact: true }).waitFor({ timeout: 5000 });
		await idle();
		const delivered = (await snapshot()).messages.at(-1);
		assert.equal(delivered.stopReason, "stop");
		assert.equal(delivered.usage.totalTokens, 45);
		assert.match(delivered.responseId, /^sub:/);
		const trace = async () => (await readFile(join(root, "desktop", "logs", "pi-desktop.log"), "utf8"))
			.split("\n").filter(line => line.includes(delivered.responseId)).join("\n");
		await until(async () => (await trace()).includes("subscription.rendered"), "first reply render receipt");
		await until(async () => (await trace()).includes('stage="close"'), "asynchronous CLI cleanup", 4000);
		assert.throws(() => process.kill(stuckPid, 0), { code: "ESRCH" });
		const rows = await trace();
		assert.ok(rows.indexOf("subscription.rendered") < rows.indexOf('stage="exit"'), "the stalled CLI must not delay rendering");
		for (const stage of ["spawn","started","item","file","completed","parsed","cleanup","exit","close","metered","deliver"])
			assert.ok(rows.includes('stage="' + stage + '"'), stage + " missing in " + rows);
		assert.match(rows, /subscription.received/);
		assert.doesNotMatch(rows, /SUB_STUCK|private@example|reasoning/);
		await page.reload();
		await page.getByText("SUB_STUCK_DELIVERED", { exact: true }).waitFor();
		assert.equal((await trace()).match(/subscription.rendered/g)?.length, 1);
		assert.equal(await calls(), count + 1);
		checks.push("completed file delivered once despite stalled CLI, render receipt, usage and cleanup verified after reload");
		await submit("SUB_WAIT");
		await until(async () => !!(await stat(join(root, "wait-cli")).catch(() => undefined)), "subscription CLI started");
		const pid = Number(await readFile(join(root, "wait-cli"), "utf8"));
		await waitLabel.filter({ hasText: "等待订阅回复" }).waitFor();
		await page.reload();
		await waitLabel.filter({ hasText: "等待订阅回复" }).waitFor();
		await waitLabel.filter({ hasText: "可停止" }).waitFor({ timeout: 40000 });
		assert.ok(await waitLabel.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-wait.png"), scale: "css" });
		await button("停止任务").click();
		await idle();
		await waitLabel.filter({ hasText: "等待订阅回复" }).waitFor({ state: "hidden" });
		assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
		assert.equal((await snapshot()).messages.at(-1).stopReason, "aborted");
		const unknownUsage = page.locator(".cl-stopped").filter({ hasText: "用量未确认" }).last();
		await unknownUsage.waitFor();
		await page.reload();
		await unknownUsage.waitFor();
		await submit("SUB_OFFLINE");
		await page.getByText(/Codex 网络连接失败或中断/).first().waitFor();
		await idle();
		assert.equal((await snapshot()).messages.at(-1).stopReason, "error");
		assert.doesNotMatch(await page.locator("body").innerText(), /private@example|请检查 Codex 登录/);
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-error.png"), scale: "css" });
		const activeError = page.locator(".cl-msg-error[role=alert]");
		assert.equal(await activeError.count(), 1);
		await submit("retry subscription manually");
		await until(async () => await calls() === count + 4, "manual retry started exactly once");
		await idle();
		const recovered = (await snapshot()).messages.at(-1);
		assert.equal(recovered.stopReason, "stop");
		assert.equal(recovered.provider, "desktop-chatgpt");
		assert.match(JSON.stringify(recovered.content), /SUB_REPLY_OK/);
		assert.equal(await calls(), count + 4);
		assert.equal(await activeError.count(), 0, "successful subscription reply should retire the previous alert");
		const prior = page.locator(".pi-sub-history");
		await prior.waitFor();
		assert.equal(await page.locator(".cc-omen-problem").count(), 0);
		assert.doesNotMatch(await prior.innerText(), /Codex 网络连接失败或中断|用量未确认/);
		assert.match(await prior.innerText(), /后续订阅请求已成功/);
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "subscription-recovered.png"), scale: "css" });
		const summary = prior.locator("summary");
		assert.ok(await summary.evaluate(el => {
			const r = el.getBoundingClientRect();
			return r.height >= 24 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
		}));
		await summary.focus();
		await page.keyboard.press("Enter");
		assert.match(await prior.innerText(), /Codex 网络连接失败或中断/);
		await page.keyboard.press("Space");
		await page.reload();
		await prior.waitFor();
		assert.equal(await activeError.count(), 0);
		assert.equal(await prior.getAttribute("open"), null);
		assert.equal(await calls(), count + 4);
		checks.push("long subscription wait survives reload, stop reaps the CLI, network errors stay private and manual retry succeeds once");
		await button("设置").click();
		await button("872K").waitFor();
		assert.equal(await button("872K").getAttribute("aria-pressed"), "true");
		checks.push("872K reaches the isolated CLI, displays 828,400 usable tokens and compacts at 812,016 after reload");
		await button("断开订阅").click();
		await page.getByRole("dialog", { name: "断开 ChatGPT 订阅？" }).getByRole("button", { name: "断开订阅" }).click();
		await page.getByRole("dialog").waitFor({ state: "hidden" });
		assert.ok(!(await snapshot()).models.some(m => m.provider === "desktop-chatgpt"));
		assert.equal(await readFile(join(root, "login-mode"), "utf8"), "chatgpt");
		assert.deepEqual(pageErrors, []);
		checks.push("ChatGPT login, limits, ordinary turn, persistence, separate API settings, model switch and disconnect without logout");
		console.log(JSON.stringify({ passed: checks }, null, 2));
		return;
	}
	if (process.argv.includes("--multi-smoke")) {
		checks.push(...await verifyMultiRoles({ page, repo, root, project }));
		assert.deepEqual(pageErrors, []);
		console.log(JSON.stringify({ passed: checks }, null, 2));
		return;
	}
	if (process.argv.includes("--controller-smoke")) {
		await installCodexFixture();
		await verifyControllerLimit();
		assert.deepEqual(pageErrors, []);
		console.log(JSON.stringify({ passed: checks }, null, 2));
		return;
	}
	// Stub only the separate Kaggle browser profile. The app and its conversation
	// still use the same Chromium and host IPC as the packaged build.
	const fixtureNotebook = "https://www.kaggle.com/code/fixture/local-notebook/edit";
	const notebookWithQuery = `${fixtureNotebook}?private-preview=fixture`;
	await application.evaluate(({ BrowserWindow, Menu, dialog, session }, { notebookWithQuery }) => {
		const isolated = session.fromPartition("persist:pi-kaggle-browser");
		const content = `<!doctype html>
			<title>Fixture Kaggle Notebook</title>
			<h1>Fixture Kaggle Notebook</h1>
			<div role="toolbar" aria-label="Notebook actions">
				<button id="run-all" type="button">Run All</button>
			</div>
			<div role="status" id="status">Ready</div>
			<pre id="output" data-testid="cell-output">GPU fixture complete\nrows: 12</pre>
			<pre hidden data-testid="cell-output">FIXTURE_HIDDEN_OUTPUT</pre>
			<input type="password" value="FIXTURE_PASSWORD" />
			<script>
				document.getElementById("run-all").addEventListener("click", () => {
					const status = document.getElementById("status");
					const runCount = Number(status.dataset.runs ?? 0) + 1;
					status.dataset.runs = runCount;
					status.textContent = "Complete";
					document.getElementById("output").textContent = "FIXTURE_EXECUTED count=" + runCount;
				});
			</script>`;
		isolated.protocol.handle("https", (request) => new Response(
			request.url === notebookWithQuery ? content : "Unexpected URL",
			{ status: request.url === notebookWithQuery ? 200 : 404, headers: { "content-type": "text/html; charset=utf-8" } },
		));
		globalThis.__piFixtureNativeMenuPopup = Menu.prototype.popup;
		Menu.prototype.popup = function (options) {
			const action = this.items.find((item) => item.label === "预览所选文本并附加到 Pi 草稿");
			if (action?.enabled) action.click(undefined, options.window);
		};
		globalThis.__piFixtureNotebookConfirmations = [];
		const responses = [0, 1, 1];
		globalThis.__piFixtureShowMessageBox = dialog.showMessageBox;
		dialog.showMessageBox = async function (...args) {
			const options = args.at(-1);
			if (options?.message !== "允许 Pi 在 Kaggle 点击 Run All？") {
				return globalThis.__piFixtureShowMessageBox.apply(this, args);
			}
			const response = responses.shift();
			if (response === undefined) throw new Error("Unexpected Kaggle Run All approval");
			globalThis.__piFixtureNotebookConfirmations.push({
				response,
				buttons: options.buttons,
				defaultId: options.defaultId,
				cancelId: options.cancelId,
			});
			if (responses.length === 0) {
				const notebook = BrowserWindow.getAllWindows().find((entry) => entry.webContents.getURL() === notebookWithQuery);
				if (!notebook) throw new Error("Missing Notebook fixture for reload-before-confirmation");
				const reloaded = new Promise((resolve) => notebook.webContents.once("did-finish-load", resolve));
				notebook.webContents.reload();
				await reloaded;
			}
			return { response, checkboxChecked: false };
		};
	}, { notebookWithQuery });
	const kaggleInput = page.getByRole("textbox", { name: "输入任务", exact: true });
	await kaggleInput.fill("这段草稿保留");
	const messageCountBeforeHandoff = (await snapshot()).messages.length;
	await openMore("打开 Kaggle Notebook");
	const openKaggle = page.getByRole("dialog", { name: "打开 Kaggle Notebook", exact: true });
	await openKaggle.waitFor();
	const notebookLink = openKaggle.getByLabel("Notebook 链接", { exact: true });
	const openNotebook = openKaggle.getByRole("button", { name: "打开 Notebook", exact: true });
	await notebookLink.fill("https://www.kaggle.com.example.invalid/code/fixture/local-notebook");
	await openNotebook.click();
	await openKaggle.getByRole("alert").filter({ hasText: "请输入 HTTPS Kaggle Notebook 链接" }).waitFor();
	assert.equal(application.windows().length, 1);
	await notebookLink.fill(notebookWithQuery);
	const browserOpened = application.waitForEvent("window");
	await openNotebook.click();
	const kagglePage = await browserOpened;
	const output = kagglePage.locator("#output");
	await output.waitFor();
	assert.equal(await kagglePage.evaluate(() => typeof window.pi), "undefined");
	assert.equal(await kagglePage.evaluate(() => typeof window.require), "undefined");
	await openKaggle.waitFor({ state: "detached" });
	await output.selectText();
	await output.click({ button: "right", position: { x: 20, y: 7 } });
	const previewHandoff = page.getByRole("dialog", { name: "预览 Kaggle Notebook 输出", exact: true });
	await previewHandoff.waitFor();
	assert.equal(await previewHandoff.locator("pre").textContent(), "GPU fixture complete\nrows: 12");
	assert.equal(await previewHandoff.locator(".kaggle-browser-source").textContent(), fixtureNotebook);
	assert.equal(await kaggleInput.inputValue(), "这段草稿保留");
	if (contestScreenshots) {
		await mkdir(contestScreenshots, { recursive: true });
		await page.screenshot({ path: join(contestScreenshots, "notebook-output-handoff.png"), scale: "css", animations: "disabled" });
	}
	await previewHandoff.getByRole("button", { name: "附加到草稿", exact: true }).click();
	await previewHandoff.waitFor({ state: "detached" });
	assert.equal(await kaggleInput.inputValue(), `这段草稿保留\n\n从 Kaggle Notebook 选择的外部文本\n${fixtureNotebook}\n\n> GPU fixture complete\n> rows: 12`);
	assert.equal((await snapshot()).messages.length, messageCountBeforeHandoff);
	await kaggleInput.fill("");
	checks.push("isolated Kaggle browser captures an explicit selection into its originating draft without a model call");

	const notebookConversationId = (await snapshot()).active.id;
	const confirmations = () => application.evaluate(() => globalThis.__piFixtureNotebookConfirmations);
	const notebookPrompts = {
		inspect: "Kaggle Computer Use 验证读取状态和输出",
		run_all: "Kaggle Computer Use 验证运行全部单元格",
		status_only: "查看 Kaggle 当前队列状态",
	};
	const requestNotebookAction = async (action) => {
		const before = (await snapshot()).messages.length;
		await submit(notebookPrompts[action]);
		await until(async () =>
			(await snapshot()).messages.slice(before).some((message) => message.role === "assistant" &&
				message.content?.some((part) => part.type === "text" && part.text.startsWith("Kaggle Computer Use 演示"))),
		`Kaggle Computer Use ${action} tool result`);
		await idle();
		const results = (await snapshot()).messages.slice(before).filter((message) => message.role === "toolResult");
		assert.equal(results.length, 1);
		assert.equal(results[0].toolName, "KaggleComputerUse");
		return results[0];
	};
	const readNotebook = await requestNotebookAction("inspect");
	assert.equal(readNotebook.isError, false);
	assert.match(JSON.stringify(readNotebook.content), /GPU fixture complete/);
	assert.match(JSON.stringify(readNotebook.content), /Ready/);
	assert.doesNotMatch(JSON.stringify(readNotebook.content), /FIXTURE_HIDDEN_OUTPUT|FIXTURE_PASSWORD|private-preview/);
	const statusOnly = await requestNotebookAction("status_only");
	assert.equal(statusOnly.isError, true);
	assert.match(JSON.stringify(statusOnly.content), /仅查询状态/);
	assert.equal(await kagglePage.locator("#status").getAttribute("data-runs"), null);
	assert.deepEqual(await confirmations(), []);
	await requestNotebookAction("run_all");
	assert.equal(await kagglePage.locator("#status").getAttribute("data-runs"), null);
	assert.deepEqual(await confirmations(), [
		{ response: 0, buttons: ["取消", "运行全部单元格"], defaultId: 0, cancelId: 0 },
	]);
	const launchNotebook = await requestNotebookAction("run_all");
	assert.equal(launchNotebook.isError, false);
	assert.equal(await output.textContent(), "FIXTURE_EXECUTED count=1");
	assert.deepEqual((await confirmations()).map(({ response }) => response), [0, 1]);
	const readRun = await requestNotebookAction("inspect");
	assert.equal(readRun.isError, false);
	assert.match(JSON.stringify(readRun.content), /FIXTURE_EXECUTED count=1/);
	if (contestScreenshots)
		await kagglePage.screenshot({ path: join(contestScreenshots, "notebook-computer-use.png"), scale: "css", animations: "disabled" });

	const staleApproval = await requestNotebookAction("run_all");
	assert.equal(staleApproval.isError, true);
	assert.match(JSON.stringify(staleApproval.content), /页面已切换|控件已变化/);
	assert.equal(await kagglePage.locator("#status").getAttribute("data-runs"), null);
	assert.equal(await output.textContent(), "GPU fixture complete\nrows: 12");
	assert.deepEqual((await confirmations()).map(({ response }) => response), [0, 1, 1]);

	await page.getByRole("button", { name: "新建会话", exact: true }).first().click();
	await until(async () => (await snapshot()).active.id !== notebookConversationId, "isolated notebook permission check conversation");
	await ready();
	const unrelatedConversationId = (await snapshot()).active.id;
	const unrelatedRead = await requestNotebookAction("inspect");
	assert.equal(unrelatedRead.isError, true);
	assert.doesNotMatch(JSON.stringify(unrelatedRead.content), /GPU fixture complete|FIXTURE_EXECUTED/);
	assert.deepEqual((await confirmations()).map(({ response }) => response), [0, 1, 1]);
	await page.evaluate(async ({ notebookConversationId, unrelatedConversationId }) => {
		await window.pi.selectConversation(notebookConversationId);
		await window.pi.removeConversation(unrelatedConversationId);
	}, { notebookConversationId, unrelatedConversationId });
	await page.reload();
	await ready();
	checks.push("Kaggle Computer Use reads bounded Notebook output, enforces native Run All approval, and rejects stale or cross-conversation access");

	const kaggleWindow = await application.browserWindow(kagglePage);
	await kaggleWindow.evaluate((browser) => browser.destroy());
	await kaggleWindow.dispose();
	await application.evaluate(({ Menu, dialog, session }) => {
		Menu.prototype.popup = globalThis.__piFixtureNativeMenuPopup;
		delete globalThis.__piFixtureNativeMenuPopup;
		dialog.showMessageBox = globalThis.__piFixtureShowMessageBox;
		delete globalThis.__piFixtureShowMessageBox;
		delete globalThis.__piFixtureNotebookConfirmations;
		session.fromPartition("persist:pi-kaggle-browser").protocol.unhandle("https");
	});
	const modelControl = selectControl("选择模型");
	assert.equal(await modelControl.count(), 1);
	await modelControl.focus();
	await modelControl.press("Enter");
	const modelOptions = page.getByRole("listbox", { name: "选择模型 选项", exact: true });
	await modelOptions.waitFor();
	const searchModels = page.getByRole("searchbox", { name: "筛选 选择模型", exact: true });
	await searchModels.waitFor();
	assert.equal(await searchModels.evaluate((node) => node === document.activeElement), true);
	assert.equal(await searchModels.getAttribute("aria-controls"), await modelOptions.getAttribute("id"));
	await page.keyboard.press("End");
	assert.equal(await searchModels.getAttribute("aria-activedescendant"), await modelOptions.getByRole("option").last().getAttribute("id"));
	assert.ok(await modelOptions.evaluate((node) => node.scrollTop > 0));
	await page.keyboard.insertText("无此演示名称");
	assert.equal(await modelOptions.getByRole("option").count(), 0);
	await page.getByRole("button", { name: "清空筛选", exact: true }).click();
	assert.equal(await searchModels.evaluate((node) => node === document.activeElement), true);
	await page.keyboard.insertText("长列表 13");
	assert.equal(await modelOptions.getByRole("option").count(), 1);
	await page.keyboard.press("Shift+Tab");
	await modelOptions.waitFor({ state: "hidden" });
	assert.equal(await page.getByRole("button", { name: "添加内容", exact: true }).evaluate((node) => node === document.activeElement), true);
	await modelControl.press("Enter");
	await searchModels.waitFor();
	assert.equal(await searchModels.inputValue(), "");
	await page.keyboard.press("ArrowDown");
	const alternateModel = modelOptions.getByRole("option", { name: "本地演示模型 · 备用", exact: true });
	assert.equal(await modelControl.getAttribute("aria-activedescendant"), await alternateModel.getAttribute("id"));
	await page.keyboard.press("Escape");
	await modelOptions.waitFor({ state: "hidden" });
	assert.equal((await snapshot()).state?.model?.id, "desktop-demo-1");
	assert.equal(await modelControl.evaluate((node) => node === document.activeElement), true);
	await modelControl.press("Enter");
	await modelOptions.waitFor();
	await page.keyboard.press("Tab");
	await modelOptions.waitFor({ state: "hidden" });
	assert.equal(await selectControl("思考强度").evaluate((node) => node === document.activeElement), true);
	await modelControl.press("Enter");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await until(
		async () =>
			(await snapshot()).state?.model?.id === "desktop-demo-2" &&
			(await modelControl.textContent()).trim() === "本地演示模型 · 备用",
		"the selected alternate model",
	);
	await (await selectListbox(modelControl)).getByRole("option", { name: "本地演示模型", exact: true }).click();
	await until(
		async () =>
			(await snapshot()).state?.model?.id === "desktop-demo-1" &&
			(await modelControl.textContent()).trim() === "本地演示模型",
		"the selected demo model",
	);
	await selectValue(selectControl("思考强度"), "low");
	await until(async () => (await snapshot()).state?.thinkingLevel === "low", "the selected thinking level");
	await selectControl("思考强度").click();
	await page.getByRole("option", { name: "低", exact: true }).waitFor();
	await page.keyboard.press("Escape");
	checks.push("keyboard and pointer combobox selection, Escape cancellation, and Tab focus");

	const input = page.getByRole("textbox", { name: "输入任务", exact: true });
	await input.fill("需要检查的草稿\n".repeat(30));
	await page.waitForFunction(
		() => document.querySelector('textarea[aria-label="输入任务"]').getBoundingClientRect().height >= 190,
	);
	await page
		.getByLabel("选择附件", { exact: true })
		.setInputFiles({
			name: "private-draft.txt",
			mimeType: "text/plain",
			buffer: Buffer.from("MUST_NOT_CROSS_SESSION"),
		});
	await page.getByRole("button", { name: "移除附件 private-draft.txt", exact: true }).waitFor();
	const firstId = (await snapshot()).active.id;
	await page.getByRole("button", { name: "新建会话", exact: true }).click();
	await until(async () => (await snapshot()).active?.id !== firstId, "the new conversation");
	await page.waitForFunction(() => {
		const input = document.querySelector('textarea[aria-label="输入任务"]');
		return input.value === "" && input.getBoundingClientRect().height < 100;
	});
	assert.equal(await page.getByRole("button", { name: "移除附件 private-draft.txt", exact: true }).count(), 0);
	await input.fill("保留这份草稿");
	await page
		.getByLabel("选择附件", { exact: true })
		.setInputFiles({ name: "oversize.png", mimeType: "image/png", buffer: Buffer.alloc(8 * 1024 * 1024) });
	await page
		.getByRole("alert")
		.filter({ hasText: /图片|编码|超过/ })
		.waitFor();
	assert.equal(await input.inputValue(), "保留这份草稿");
	await closeError();
	await page
		.getByLabel("选择附件", { exact: true })
		.setInputFiles(
			Array.from({ length: 11 }, (_, index) => ({
				name: `image-${index}.png`,
				mimeType: "image/png",
				buffer: Buffer.from("tiny synthetic image"),
			})),
		);
	await page
		.getByRole("alert")
		.filter({ hasText: /10|图片/ })
		.waitFor();
	assert.equal(await input.inputValue(), "保留这份草稿");
	assert.equal(await page.locator(".cl-attachments button").count(), 0);
	await closeError();
	await page
		.getByLabel("选择附件", { exact: true })
		.setInputFiles(
			["one.txt", "two.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.alloc(1024 * 1024, "a") })),
		);
	await page
		.getByRole("alert")
		.filter({ hasText: /合计超过 2 MB/ })
		.waitFor();
	assert.equal(await input.inputValue(), "保留这份草稿");
	assert.equal(await page.locator(".cl-attachments button").count(), 0);
	await closeError();
	await submit("/demo-note");
	await page.waitForFunction(
		() => document.querySelector('textarea[aria-label="输入任务"]').value === "请继续完善测试。",
	);
	assert.ok((await input.boundingBox()).height < 100);
	checks.push("conversation attachment isolation, input resize and upload limits");

	await submit("审批拒绝验证");
	await page.getByRole("region", { name: "允许写入文件？", exact: true }).waitFor();
	await page.waitForFunction(() => {
		const action = [...document.querySelectorAll(".cc-active-request button")].find(b => b.textContent.trim() === "拒绝");
		if (!action) return false;
		const { left, top, width, height } = action.getBoundingClientRect();
		return action.contains(document.elementFromPoint(left + width / 2, top + height / 2));
	}, undefined, { timeout: 5000 });
	await page.getByRole("button", { name: "拒绝", exact: true }).click();
	await page.getByText("写入已按你的选择取消。", { exact: true }).waitFor();
	await idle();
	await assert.rejects(access(join(project, "denied.txt")));
	checks.push("real tool approval refusal");

	await submit("单文件恢复验证");
	await page.getByRole("region", { name: "允许写入文件？", exact: true }).waitFor();
	await page.getByRole("button", { name: "仅本次允许", exact: true }).click();
	await page.getByText("已写入回滚样例。", { exact: true }).waitFor();
	await idle();
	const restoreCard = page.getByRole("region", { name: "本轮结果" });
	await restoreCard.getByRole("button", { name: "查看回滚选项" }).click();
	await page.getByRole("button", { name: "全部恢复到此检查点" }).click();
	await page.locator(".cc-rewind-confirm").getByText("restore-example.txt", { exact: true }).waitFor();
	await page.getByRole("button", { name: "确认恢复 1 个文件" }).click();
	await until(async () => !(await access(join(project, "restore-example.txt")).then(() => true, () => false)), "fixture file restored");
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();
	await restoreCard.getByRole("button", { name: "查看恢复记录" }).waitFor();
	assert.equal(await restoreCard.getByRole("button", { name: "审查本轮改动" }).count(), 0);
	await page.locator(".cc-turn-meta .pi-receipt summary").last().click();
	await page.locator(".cc-turn-meta").last().locator('span[title*="本轮主任务 2 次"]').waitFor();
	checks.push("restored checkpoint keeps history, drops stale review action and totals both model steps");

	await submit("首字前等待动效验证");
	const waitingLoader = page.locator(".cl-working three-body-loader[active]");
	await waitingLoader.waitFor();
	assert.equal(await page.locator("three-body-loader[active]").count(), 1);
	assert.equal(await waitingLoader.getAttribute("aria-hidden"), "true");
	assert.deepEqual(await waitingLoader.locator("canvas").evaluate(node => [node.clientWidth, node.clientHeight]), [24, 24]);
	assert.equal(await page.locator(".cc-dock-header .cl-working").count(), 1);
	assert.equal(await page.locator(".cl-conv-row.selected .cl-conv-status").count(), 0);
	assert.deepEqual(await page.evaluate(() => document.getAnimations()
		.filter(item => item.playState === "running" && item.effect?.getTiming().iterations === Infinity)
		.map(item => item.animationName)), [], "Streaming already has one animated canvas");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.locator('.cl-working three-body-loader[data-era="乱纪元"]').waitFor();
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.waitForFunction(() => document.querySelector(".cl-working three-body-loader")?.frame === null);
	await waitingLoader.locator("canvas").waitFor();
	await page.emulateMedia({ reducedMotion: null });
	await page.waitForFunction(() =>
		document.querySelector(".cl-transcript")?.textContent.includes("流式恢复验证：正在检查"),
	);
	assert.ok(await waitingLoader.evaluate(el => el.hasAttribute("paused") && el.frame === null));
	await page.reload();
	await ready();
	await page.waitForFunction(() => document.querySelector('button[aria-label="停止任务"]'));
	await page.waitForFunction(() => document.querySelector(".cl-transcript")?.textContent.includes("流式恢复验证："));
	const partialLength = await page
		.locator(".cl-transcript")
		.innerText()
		.then((text) => text.length);
	await page.waitForFunction(
		(size) => document.querySelector(".cl-transcript").textContent.length > size + 5,
		partialLength,
	);
	await waitingLoader.waitFor();
	const restoredLoader = await waitingLoader.elementHandle();
	await page.getByRole("button", { name: "停止任务", exact: true }).click();
	await idle();
	await page.getByText("本次回复已停止。", { exact: true }).waitFor();
	assert.equal(await waitingLoader.count(), 0);
	assert.ok(await restoredLoader.evaluate(node => !node.isConnected && node.frame === null));
	await restoredLoader.dispose();
	checks.push("Three Body V2 motion, reduced motion and cleanup after stop");
	checks.push("stream restoration after reload and abort");

	await page.evaluate(() => window.pi.command({ type: "set_auto_retry", enabled: true }));
	await submit("验证取消重试");
	await page.getByRole("timer").filter({ hasText: /秒后重试/ }).waitFor();
	await page.reload();
	await ready();
	await page.getByRole("button", { name: "取消重试", exact: true }).click();
	await page.getByText("已取消本轮自动重试。", { exact: true }).waitFor();
	await idle();
	assert.equal((await snapshot()).retryWait, undefined);
	await page.getByRole("button", { name: "关闭状态提示", exact: true }).click();
	await page.evaluate(() => window.pi.command({ type: "set_auto_retry", enabled: false }));
	checks.push("the retry countdown survives reload and can cancel an agent retry independently");

	await submit("仅推理触顶验证");
	const noAnswer = page.getByText("已达到输出上限，尚未生成正文。", { exact: true });
	await noAnswer.waitFor();
	await idle();
	await page.reload();
	await ready();
	await noAnswer.waitFor();
	const continueDraft = page.getByRole("button", { name: "填入继续请求", exact: true });
	const userCount = async () => (await snapshot()).messages.filter(message => message.role === "user").length;
	const beforeContinue = await userCount();
	await input.fill("保留已有想法");
	await continueDraft.click();
	await until(async () => (await input.inputValue()).includes("简明答复"), "output limit continuation draft");
	const draftText = await input.inputValue();
	assert.ok(draftText.startsWith("保留已有想法"));
	assert.ok(!draftText.includes("本地推理内容"));
	assert.equal(await userCount(), beforeContinue, "preparing a continuation cannot automatically send it");
	await input.fill("");
	await submit("部分正文触顶验证");
	await page.getByText("已达到输出上限，回复不完整。", { exact: true }).waitFor();
	await idle();
	await page.getByText("已返回的正文片段", { exact: true }).waitFor();
	await continueDraft.waitFor();
	assert.equal(await continueDraft.count(), 1, "only the latest reply has a continuation shortcut");
	await continueDraft.click();
	await until(async () => (await input.inputValue()).includes("从上次中断处继续"), "partial answer continuation draft");
	assert.equal(await userCount(), beforeContinue + 1);
	await input.fill("");
	checks.push("reasoning-only and partial output limits survive reload and offer a draft without sending");

	// The SDK omits a recoverable length stop before it knows if a retry can run.
	// Exercise that persisted projection independently of the visible length stops above.
	const previousConversation = (await snapshot()).active.id;
	await page.getByRole("button", { name: "新建会话", exact: true }).click();
	await until(async () => (await snapshot()).active?.id !== previousConversation, "isolated recovery session");
	await ready();
	await page.evaluate(() => window.pi.command({ type: "set_auto_compaction", enabled: true }));
	await submit("写入后恢复截断验证");
	await page.getByRole("region", { name: "允许写入文件？", exact: true }).waitFor();
	await page.getByRole("button", { name: "仅本次允许", exact: true }).click();
	await until(async () => (await snapshot()).messages.some(message => message.role === "toolResult"), "write before length stop");
	await idle();
	const nativeRecovery = await page.evaluate(() => window.pi.command({ type: "get_entries" }));
	const attempts = nativeRecovery.entries.filter(e => e.type === "message" && e.message.role === "assistant");
	assert.equal(attempts.length, 2);
	assert.equal(attempts[1].message.stopReason, "length");
	assert.ok(nativeRecovery.entries.some(e => e.type === "context_edit" && e.targetId === attempts[1].id && e.replacement === null));
	const totalOutput = attempts.reduce((sum, e) => sum + e.message.usage.output, 0);
	const partialReply = page.getByText("已写入，剩余验证未完成", { exact: true });
	await partialReply.waitFor();
	await page.reload();
	await ready();
	await partialReply.waitFor();
	assert.equal(await partialReply.count(), 1);
	await page.locator(".cc-output-limit").getByText("已达到输出上限，回复不完整。", { exact: true }).waitFor();
	await page.locator(".cc-turn-meta .pi-receipt summary").last().click();
	await page.locator(".cc-turn-meta").last().locator(`span[title*="本轮主任务 2 次"][title*="输出 ${totalOutput} ·"]`).waitFor();
	assert.equal(await page.locator(".cc-werewolf-badge, .cc-grail-bar").count(), 0);
	assert.equal(await page.getByRole("button", { name: "自动核验", exact: true }).count(), 0);
	const optOutId = (await snapshot()).active.id;
	assert.equal((await page.evaluate(id => window.pi.werewolf.state(id), optOutId)).reviews.length, 0);
	assert.equal((await page.evaluate(id => window.pi.grail.state(id), optOutId)).readiness, "disabled");
	checks.push("no default evaluation or quality badges after a truncated reply and reload");
	await continueDraft.click();
	await until(async () => (await input.inputValue()).includes("从上次中断处继续"), "omitted reply continuation draft");
	assert.equal(await userCount(), 1);
	await input.fill("");
	await page.evaluate(() => window.pi.command({ type: "set_auto_compaction", enabled: false }));
	await rm(join(project, "truncated.txt"));
	checks.push("a persisted length omission restores public text, both calls, skipped verification and a manual continuation after reload");

	await page.getByRole("button", { name: "新建会话", exact: true }).click();
	await ready();
	const personalFile = join(project, "personal-notes.txt");
	await writeFile(personalFile, "原有手工笔记\n");
	const appWindow = await application.browserWindow(page);
	const [originalWidth, originalHeight] = await appWindow.evaluate((win) => win.getSize());
	const resizeWindow = async (width) => {
		await appWindow.evaluate((win, [w, h]) => win.setSize(w, h), [width, originalHeight]);
		await page.waitForFunction((w) => window.innerWidth === w, width);
	};
	await appWindow.evaluate(win => win.setSize(780, 620));
	await page.waitForFunction(() => innerWidth === 780 && innerHeight === 620);
	const starter = page.locator(".cc-starter-card").first();
	await starter.waitFor();
	const inputY = (await input.boundingBox()).y;
	assert.equal(await page.getByRole("button", { name: "切换主题", exact: true }).count(), 0);
	assert.ok(await page.getByRole("button", { name: "更多工具", exact: true }).isVisible());
	const attachBox = await page.getByRole("button", { name: "添加内容", exact: true }).boundingBox();
	const sendBox = await page.getByRole("button", { name: "发送任务", exact: true }).boundingBox();
	assert.ok(Math.abs(attachBox.y - sendBox.y) < 6, "attachment and send actions share a row at minimum window width");
	await starter.click();
	assert.match(await input.inputValue(), /梳理当前项目/);
	assert.ok(await input.evaluate(el => el === document.activeElement));
	assert.ok(Math.abs((await input.boundingBox()).y - inputY) <= 1, "the editor stays put while drafting");
	await input.fill("请检查原有说明");
	await input.evaluate(el => el.setSelectionRange(3, 3));
	await page.getByRole("button", { name: "添加内容", exact: true }).click();
	await page.getByRole("button", { name: /@ 引用文件/ }).click();
	const referenceMenu = page.getByRole("listbox", { name: "引用项目文件", exact: true });
	await referenceMenu.waitFor();
	assert.equal(await input.inputValue(), "请检查 @ 原有说明");
	await input.press("Escape");
	await referenceMenu.waitFor({ state: "hidden" });
	await input.fill("");
	await page.getByRole("button", { name: "添加内容", exact: true }).click();
	await page.getByRole("button", { name: /快捷指令/ }).click();
	const slashMenu = page.getByRole("listbox", { name: "斜杠命令", exact: true });
	await slashMenu.waitFor();
	assert.equal(await slashMenu.getByText("/grail", { exact: true }).count(), 0);
	assert.ok((await slashMenu.boundingBox()).y >= (await page.locator(".cl-top").boundingBox()).height);
	await input.press("Escape");
	await input.fill("");
	checks.push("minimum window header, stable editable starters, inline references and bounded slash commands");
	await page.getByRole("button", { name: "更多工具", exact: true }).click();
	await until(() => page.evaluate(() => {
		const items = [...document.querySelectorAll(".cc-more-item:not([disabled])")];
		return items.length > 0 && items.every(item => {
			const r = item.getBoundingClientRect();
			return [r.left + 5, r.left + r.width / 2, r.right - 5].every(x =>
				item.contains(document.elementFromPoint(x, r.top + r.height / 2)));
		});
	}), "menu items above starter cards and composer");
	await page.keyboard.press("Escape");
	const sandboxButton = page.getByRole("button", { name: "命令沙箱设置", exact: true });
	await sandboxButton.click();
	assert.equal(await sandboxButton.getAttribute("aria-expanded"), "true");
	await page.keyboard.press("Escape");
	await input.fill("保留我的草稿");
	assert.equal(await page.locator(".cc-starter-card").count(), 0);
	await openMore("会话分支树");
	await page.getByRole("dialog").waitFor();
	await page.keyboard.press("Escape");
	assert.equal(await input.inputValue(), "保留我的草稿");
	await input.fill("");
	const taskLauncher = page.getByRole("button", { name: "后台任务与 Worktree", exact: true });
	const taskPrompt = page.getByLabel("新建后台任务指令", { exact: true });
	await taskLauncher.click();
	await taskPrompt.fill("保留任务指令");
	await page.keyboard.press("Escape");
	await taskPrompt.waitFor({ state: "hidden" });
	await taskLauncher.click();
	assert.equal(await taskPrompt.inputValue(), "保留任务指令");
	await taskPrompt.fill("");
	await page.keyboard.press("Escape");
	await resizeWindow(originalWidth);
	checks.push("minimum window menu hit targets, sandbox, composer and task drafts");
	await submit("请实现问候函数，并运行测试确认中文问候语正确。");
	for (const name of ["write", "bash"]) {
		await page.getByRole("region", { name: name === "write" ? "允许写入文件？" : "允许运行命令？", exact: true }).waitFor();
		await assertChatEdges(".cc-active-request");
		if (name === "write") {
			await page.getByRole("region", { name: "允许写入文件？", exact: true })
				.locator(".cc-code-lines .tok-keyword").getByText("export", { exact: true }).waitFor();
			await resizeWindow(1100);
			await page.getByRole("button", { name: "代码修改", exact: true }).click();
			await page.locator(".live-app.has-compact-inspector").waitFor();
			await assertChatEdges(".cc-active-request");
			const meter = page.locator(".cc-status-hud-trigger");
			await meter.click();
			const hud = page.locator(".cc-telemetry-hud");
			await hud.waitFor();
			await page.waitForFunction(() => {
				const panel = document.querySelector(".cc-telemetry-hud");
				if (!panel) return false;
				const rect = panel.getBoundingClientRect();
				const bounds = panel.closest(".cl-conversation").getBoundingClientRect();
				return rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top;
			});
			await hud.getByRole("button").last().focus();
			await page.keyboard.press("Escape");
			assert.ok(await meter.evaluate(n => n === document.activeElement));
			await page.locator(".cc-active-request").waitFor();
			const timing = await page.getByRole("combobox", { name: "补充指令发送时机", exact: true }).boundingBox();
			for (const label of ["选择模型", "思考强度"]) {
				const control = await page.getByRole("combobox", { name: label, exact: true }).boundingBox();
				assert.ok(control?.width > 20 && timing?.width > 20 &&
					(control.x + control.width <= timing.x || control.y + control.height <= timing.y),
					`${label} and the delivery selector must remain visible without overlap`);
			}
			await page.getByRole("button", { name: "关闭工作区面板", exact: true }).click();
			await resizeWindow(originalWidth);
		}
		const disclosure = page.getByRole("button", { name: "长期授权…", exact: true });
		await disclosure.click();
		const scope = page.getByRole("dialog", { name: "长期授权范围" });
		assert.ok((await scope.innerText()).includes(project));
		if (name === "write") assert.match(await scope.innerText(), /其他文件/);
		await scope.getByRole("button", { name: "取消", exact: true }).click();
		await page.getByRole("button", { name: "仅本次允许", exact: true }).click();
	}
	await page.getByText("已完成问候函数，并通过项目测试。", { exact: true }).waitFor();
	await idle();
	await page.locator(".cc-status-hud-trigger").click();
	const requestHistory = page.locator(".cc-request-history");
	await requestHistory.locator("summary").click();
	assert.ok(await requestHistory.locator("li").count() >= 4);
	assert.match(await requestHistory.locator("li").first().innerText(), /最近一次 · 完成/);
	assert.match(await requestHistory.locator("li").first().innerText(), /HTTP 200/);
	assert.match(await requestHistory.locator("li").first().innerText(), /缓存命中/);
	await page.keyboard.press("Escape");
	checks.push("session HUD shows per-request outcomes, cache hits and the provider response sequence");
	assert.equal(await page.locator(".cl-msg-user").count(), 1);
	assert.equal(await page.locator(".cl-msg-ai").count(), 1);
	const stepGroup = page.locator(".cc-tool-group-head").filter({ hasText: "读取 1 个文件" });
	assert.match(await stepGroup.getAttribute("aria-description"), /^3 步 · .+秒$/);
	await stepGroup.click();
	assert.equal(await page.locator(".cl-tool.done").count(), 3);
	const stepsPanel = page.locator(".cc-step-list");
	assert.deepEqual(await stepsPanel.locator(".cc-step-number").allTextContents(), ["1", "2", "3"]);
	const testStep = stepsPanel.getByRole("group", { name: "第 3 步", exact: true });
	await testStep.locator(".cc-tool-row").focus();
	await page.keyboard.press("Enter");
	await testStep.getByRole("button", { name: "复制输出", exact: true }).waitFor();
	assert.match(await testStep.locator(".cc-bash-out").innerText(), /greet|问候|pass/);
	await stepGroup.click();
	assert.match(await readFile(join(project, "src/greeting.mjs"), "utf8"), /你好/);
	assert.ok((await input.boundingBox()).height < 100);
	const checksDetail = page.locator(".cc-turn-checks");
	await checksDetail.locator("summary").click();
	await checksDetail.getByText("node --test test/greeting.test.mjs", { exact: true }).waitFor();
	await checksDetail.getByText("通过 · 退出码 0", { exact: true }).waitFor();
	await checksDetail.getByRole("button", { name: "在终端重跑", exact: true }).click();
	await until(async () => await page.getByRole("textbox", { name: "终端命令", exact: true }).inputValue() === "node --test test/greeting.test.mjs", "recorded command in terminal input");
	if (await page.locator(".pi-side-terminal").count()) {
		const separator = page.getByRole("separator", { name: "调整终端面板宽度" });
		await separator.focus();
		const before = await page.locator(".terminal-panel").boundingBox();
		await separator.press("ArrowLeft");
		await until(async () => (await page.locator(".terminal-panel").boundingBox()).width > before.width, "resize side terminal");
		await separator.dblclick();
	}
	await page.getByRole("button", { name: "关闭终端", exact: true }).click();
	await checksDetail.locator("summary").click();
	await page.locator(".cl-title-button").click();
	await page.getByRole("textbox", { name: "会话名称", exact: true }).fill("实现问候函数与测试");
	await page.getByRole("button", { name: "保存名称", exact: true }).click();
	await page.getByRole("button", { name: "审查本轮改动", exact: true }).click();
	const files = page.locator(".changed-file-list .cc-change-open");
	await files.filter({ hasText: "greeting.mjs" }).click();
	assert.equal(await files.filter({ hasText: "personal-notes.txt" }).count(), 0);
	await page.locator(".live-diff").filter({ hasText: "你好" }).waitFor();
	await page.getByRole("button", { name: "整个工作区", exact: true }).click();
	await files.filter({ hasText: "personal-notes.txt" }).waitFor();
	await page.getByRole("button", { name: "本轮改动", exact: true }).click();
	await rm(personalFile);
	checks.push("real read/write/bash tools, recorded check and rerun, exact turn review excludes pre-existing edits");

	await resizeWindow(1100);
	const expandSidebar = page.getByRole("button", { name: "展开侧栏", exact: true });
	await expandSidebar.waitFor();
	const chatHeader = await page.locator(".cl-top").boundingBox();
	const reviewHeader = await page.locator(".workspace-review > .inspector-header").boundingBox();
	const moreTools = await page.getByRole("button", { name: "更多工具", exact: true }).boundingBox();
	assert.ok(chatHeader && reviewHeader && moreTools);
	assert.equal(await page.getByRole("complementary", { name: "项目与会话" }).count(), 0);
	assert.ok((await expandSidebar.boundingBox()).x >= 90, "The sidebar button must clear the macOS window controls");
	assert.ok(Math.abs(chatHeader.height - reviewHeader.height) <= 1, "Chat and review headers must align");
	assert.ok(moreTools.x + moreTools.width <= reviewHeader.x, "The toolbar must fit within the chat column");
	await assertChatEdges(".cc-completion-card");
	assert.equal(await page.getByRole("button", { name: "审查本轮改动", exact: true }).count(), 0);
	await page.locator(".cc-completion-card").getByRole("button", { name: "查看回滚选项" }).waitFor();
	await expandSidebar.click();
	await page.getByRole("complementary", { name: "项目与会话" }).waitFor();
	await page.getByRole("button", { name: "审查本轮改动", exact: true }).click();

	await resizeWindow(800);
	const backToChat = page.getByRole("button", { name: "返回聊天", exact: true });
	await backToChat.waitFor();
	await input.waitFor({ state: "hidden" });
	const fullReviewHeader = await page.locator(".workspace-review > .inspector-header").boundingBox();
	assert.ok(fullReviewHeader && Math.abs(fullReviewHeader.width - 800) <= 1);
	assert.ok((await backToChat.boundingBox()).x >= 90, "The full-width review toolbar must clear the macOS window controls");
	await backToChat.click();
	await input.waitFor();
	await page.getByRole("button", { name: "代码修改", exact: true }).click();
	await backToChat.waitFor();
	await page.keyboard.press("Escape");
	await input.waitFor();
	await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "输入任务");
	await resizeWindow(originalWidth);
	await appWindow.dispose();
	checks.push("macOS window control clearance, aligned chat surfaces and responsive review at 1100px and 800px");
	const chooseTheme = async theme => {
		await page.getByRole("button", { name: "设置", exact: true }).click();
		await page.getByText("权限与外观", { exact: true }).click();
		await selectValue(selectControl("外观"), theme);
		await page.getByRole("button", { name: "保存设置", exact: true }).click();
		await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
	};
	if (capture) await captureClient("light");
	await chooseTheme("dark");
	if (capture) {
		await page.getByRole("button", { name: "代码修改", exact: true }).click();
		await page.locator(".changed-file-list button").filter({ hasText: "greeting.mjs" }).click();
		await page.locator(".live-diff").filter({ hasText: "你好" }).waitFor();
		await captureClient("dark");
		await page.getByRole("button", { name: "关闭工作区面板", exact: true }).click();
	}
	await chooseTheme("grail");
	await page.locator(".grail-magic-backdrop").waitFor();
	assert.equal(await page.locator(".cc-grail-bar, .cc-werewolf-radar-btn").count(), 0);
	if (capture) await captureClient("grail");
	await chooseTheme("light");
	checks.push("light, dark and Holy Grail anime theme switching");

	await page.getByRole("button", { name: "终端", exact: true }).click();
	await page.getByRole("textbox", { name: "终端命令", exact: true }).fill("printf 'UI_SHELL_OK\\n'");
	await page.getByRole("textbox", { name: "终端命令", exact: true }).press("Enter");
	await page.locator(".terminal-output").filter({ hasText: "UI_SHELL_OK" }).waitFor();
	await page.waitForFunction(() => document.querySelector(".terminal-output")?.textContent.includes("退出码 0"));
	await page.getByRole("button", { name: "关闭终端", exact: true }).click();
	checks.push("legacy shell command panel");
	await page.getByRole("button", { name: "设置", exact: true }).click();
	const providerSelection = selectControl("模型服务商");
	{
		const list = await selectListbox(providerSelection);
		await list.waitFor();
		assert.ok(await list.evaluate((node) => Boolean(node.closest("dialog[open]"))));
		await page.keyboard.press("Escape");
		await list.waitFor({ state: "hidden" });
		assert.equal(await providerSelection.evaluate((node) => node === document.activeElement), true);
		await providerSelection.click();
		await list.waitFor();
		await page.mouse.click(4, 120);
		await list.waitFor({ state: "hidden" });
		assert.ok(await providerSelection.isVisible(), "a backdrop click dismisses only the top layer");
		await page.keyboard.press("Escape");
		await providerSelection.waitFor({ state: "hidden" });
		const settingsOpener = page.getByRole("button", { name: "设置", exact: true });
		await until(() => settingsOpener.evaluate((node) => node === document.activeElement), "return focus to the settings opener");
		await settingsOpener.click();
	}
	await selectValue(providerSelection, "deepseek");
	const defaultModelControl = selectControl("默认模型");
	const defaultModelOptions = await selectListbox(defaultModelControl);
	assert.ok((await defaultModelOptions.getByRole("option").count()) >= 2);
	await defaultModelControl.press("Escape");
	await defaultModelOptions.waitFor({ state: "hidden" });
	const providerKey = page.getByLabel("API Key", { exact: true });
	assert.equal(await providerKey.inputValue(), "");
	await providerKey.fill("demo-provider-draft");
	await selectValue(providerSelection, "openai");
	assert.equal(await providerKey.inputValue(), "");
	await selectValue(providerSelection, "deepseek");
	assert.equal(await providerKey.inputValue(), "demo-provider-draft");
	await providerKey.fill("");
	const smartRouting = page.getByRole("checkbox", { name: "标准档智能模型路由", exact: true });
	await page.getByText("模型路由与评审", { exact: true }).click();
	assert.equal(await smartRouting.isChecked(), false);
	const grailOptIn = page.getByRole("checkbox", { name: "圣杯祈愿 · 手动鉴定", exact: true });
	const wolfOptIn = page.getByRole("checkbox", { name: "狼人杀 · 自动核验", exact: true });
	assert.equal(await grailOptIn.isChecked(), false);
	assert.equal(await wolfOptIn.isChecked(), false);
	for (const control of [wolfOptIn, grailOptIn, smartRouting]) {
		const box = await control.boundingBox();
		assert.ok(box && box.width > box.height && box.height >= 20, "settings switches must not inherit text input dimensions");
	}
	const offColor = await grailOptIn.evaluate(el => getComputedStyle(el).backgroundColor);
	assert.equal(await selectControl("鉴定评审模型").count(), 0);
	await grailOptIn.check();
	await until(() => grailOptIn.evaluate((el, off) => getComputedStyle(el).backgroundColor !== off, offColor), "visible checked switch");
	await smartRouting.check();
	await selectValue(selectControl("Plan（规划） 模型"), "desktop-demo/desktop-demo-2");
	await page.getByText(/盲解 · desktop-demo\/desktop-demo-2/).waitFor();
	await page.getByText("Agent 与自动化", { exact: true }).click();
	assert.equal(await page.getByRole("checkbox", { name: "允许 fork 子 Agent", exact: true }).isChecked(), true);
	assert.equal(await page.getByRole("checkbox", { name: "隔离可写 worktree 子 Agent Bash", exact: true }).isChecked(), true);
	await page.getByRole("checkbox", { name: "允许 fork 子 Agent", exact: true }).uncheck();
	await page.getByRole("spinbutton", { name: "子 Agent 最大嵌套深度", exact: true }).fill("2");
	await page.getByRole("spinbutton", { name: "最大并发子 Agent 数", exact: true }).fill("6");
	await page.getByRole("button", { name: "保存设置", exact: true }).click();
	await until(
		async () => {
			const s = (await snapshot()).settings;
			return s.forkSubagent === false && s.maxSubagentDepth === 2 && s.maxConcurrentSubagents === 6 &&
				s.autoRoute === true && s.modelRouting?.plan?.id === "desktop-demo-2";
		},
		"P6/P7 settings saved",
	);
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await page.getByText("模型路由与评审", { exact: true }).click();
	assert.equal(await smartRouting.isChecked(), true);
	assert.equal(await grailOptIn.isChecked(), true);
	assert.equal(await wolfOptIn.isChecked(), false);
	await smartRouting.uncheck();
	await selectValue(selectControl("Plan（规划） 模型"), "");
	await page.getByText("Agent 与自动化", { exact: true }).click();
	await page.getByRole("checkbox", { name: "允许 fork 子 Agent", exact: true }).check();
	await page.getByRole("spinbutton", { name: "子 Agent 最大嵌套深度", exact: true }).fill("1");
	await page.getByRole("spinbutton", { name: "最大并发子 Agent 数", exact: true }).fill("8");
	await page.getByRole("button", { name: "保存设置", exact: true }).click();
	await until(async () => (await page.getByRole("dialog", { name: /设置/ }).count()) === 0, "settings dialog closed");
	checks.push("P6/P7 settings dialog controls and persistence");
	assert.equal(Boolean((await snapshot()).settings.autoRoute), false);
	checks.push("opt-in virtual routing previews the blind solver, persists the selection and can be disabled");
	await page.getByRole("button", { name: "搜索会话", exact: true }).click();
	await page.getByRole("combobox", { name: "搜索会话标题或项目", exact: true }).fill("实现问候函数");
	await page.locator(".search-results button").filter({ hasText: "实现问候函数与测试" }).click();
	await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
	await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
	checks.push("provider presets, conversation search and sidebar controls");

	const state = await snapshot();
	const points = await page.evaluate((id) => window.pi.git.list(id), state.active.id);
	const point = points.find((item) => item.changes.some((change) => change.path === "src/greeting.mjs"));
	assert.ok(point, "The visible agent turn must create a real Git checkpoint");
	const checkpointDiff = await page.evaluate(
		({ checkpointId, conversationId }) => window.pi.git.diff({ checkpointId, conversationId }),
		{ checkpointId: point.id, conversationId: state.active.id },
	);
	assert.ok(checkpointDiff.files.some((file) => file.path === "src/greeting.mjs"));
	const tree = await page.evaluate((id) => window.pi.sessions.tree(id), state.active.id);
	assert.ok(tree.tree.length);
	const terminal = await page.evaluate(() => window.pi.terminals.create({ shell: "/bin/bash" }));
	try {
		await page.evaluate(
			(id) => window.pi.terminals.write(id, "test -t 0 && test -t 1 && printf '\\nUI_PTY_OK\\n'\r"),
			terminal.id,
		);
		await until(
			async () =>
				(await page.evaluate((id) => window.pi.terminals.replay(id), terminal.id)).chunks
					.map((chunk) => chunk.data)
					.join("")
					.includes("\r\nUI_PTY_OK\r\n"),
			"real PTY output",
		);
	} finally {
		await page.evaluate((id) => window.pi.terminals.close(id), terminal.id);
	}
	const task = await page.evaluate(() =>
		window.pi.tasks.start({ message: "后台接口验证", title: "后台接口验证", isolation: "worktree" }),
	);
	await until(
		async () =>
			(await page.evaluate(() => window.pi.tasks.list())).some(
				(item) => item.id === task.id && ["completed", "failed"].includes(item.status),
			),
		"the background task",
	);
	assert.equal(
		(await page.evaluate(() => window.pi.tasks.list())).find((item) => item.id === task.id).status,
		"completed",
	);
	assert.equal((await snapshot()).active.id, state.active.id);
	const ignoredWorktreeFile = "pi-ui-ignored-cache.txt";
	const gitExclude = join(project, ".git", "info", "exclude");
	await writeFile(gitExclude, (await readFile(gitExclude, "utf8")) + "\n" + ignoredWorktreeFile + "\n");
	await writeFile(join(task.workingDirectory, ignoredWorktreeFile), "ignored fixture\n");
	await page.getByRole("button", { name: "后台任务与 Worktree", exact: true }).click();
	const worktreeDrawer = page.getByRole("dialog", { name: "后台任务、子 Agent 与 Worktree (/tasks)", exact: true });
	const independent = worktreeDrawer.locator(".cc-tool-ctrl-row").filter({ hasText: "后台接口验证" });
	await worktreeDrawer.getByRole("button", { name: "全部会话", exact: true }).click();
	await independent.getByText(/独立任务 #/).waitFor();
	await worktreeDrawer.getByRole("button", { name: "当前会话", exact: true }).click();
	await independent.waitFor({ state: "hidden" });
	checks.push("the task drawer separates standalone Pi tasks from the current conversation");
	await worktreeDrawer.getByRole("tab", { name: /Worktrees \([1-9]\d*\)/ }).click();
	await worktreeDrawer.getByRole("button", { name: "清理", exact: true }).click();
	const cleanupWorktree = worktreeDrawer.getByRole("group", { name: "确认清理 Worktree", exact: true });
	await cleanupWorktree.getByRole("button", { name: "取消", exact: true }).click();
	assert.equal(await readFile(join(task.workingDirectory, ignoredWorktreeFile), "utf8"), "ignored fixture\n");
	await worktreeDrawer.getByRole("button", { name: "清理", exact: true }).click();
	await cleanupWorktree.getByRole("button", { name: "确认清理", exact: true }).click();
	const retainedWorktree = worktreeDrawer.getByRole("status").filter({ hasText: "忽略文件已保留在" }).locator("code");
	await retainedWorktree.waitFor();
	assert.equal(await readFile(join(await retainedWorktree.innerText(), ignoredWorktreeFile), "utf8"), "ignored fixture\n");
	await assert.rejects(access(task.workingDirectory), { code: "ENOENT" });
	await worktreeDrawer.getByRole("button", { name: "关闭对话框", exact: true }).click();
	checks.push("checkpoint, session tree, PTY, background task and worktree preload interfaces");
	const tools = await page.evaluate(() => window.pi.tools.list());
	assert.ok(tools.some((tool) => tool.name === "Agent" && tool.modelVisible && tool.source === "desktop"));
	const enabled = await page.evaluate(() => window.pi.tools.setEnabled({ name: "grep", enabled: true }));
	assert.ok(enabled.some((tool) => tool.name === "grep" && tool.enabled));
	await page.evaluate(() => window.pi.permissions.upsert({
		id: "verify-deny-write", scope: "global", action: "deny", tool: "write", path: "forbidden.txt",
	}));
	const decision = await page.evaluate(() => window.pi.permissions.check({ toolName: "write", input: { path: "forbidden.txt", content: "blocked" } }));
	assert.equal(decision.action, "deny");
	await page.evaluate(() => window.pi.permissions.remove("verify-deny-write"));
	await page.evaluate(() => window.pi.tools.setEnabled({ name: "grep", enabled: null }));
	checks.push("real tool inventory, scoped enablement and permission rule preload interfaces");
	const executors = await page.evaluate(() => window.pi.externalAgents.executors());
	assert.deepEqual(executors.filter((item) => !item.id.startsWith("acp-")).map((item) => item.id), ["codex", "claude", "kimi", "antigravity"]);
	const qwen = executors.find((item) => item.id === "acp-qwen-code");
	assert.equal(qwen.enabled, false);
	assert.match(qwen.installCommand, /^npm install --global @qwen-code\/qwen-code@/);
	assert.equal(executors.find((item) => item.id === "kimi").capabilities.readOnly, false);
	assert.equal(executors.find((item) => item.id === "antigravity").capabilities.readOnly, false);
	assert.deepEqual(await page.evaluate(() => window.pi.externalAgents.list()), []);
	const configured = await page.evaluate(() => window.pi.externalAgents.configure({ id: "codex", enabled: false }));
	assert.equal(configured.find((item) => item.id === "codex").enabled, false);
	await page.evaluate(() => window.pi.externalAgents.configure({ id: "codex", enabled: true }));
	checks.push("local external executor discovery, configuration and task namespace through real preload");
	const fakeKimi = join(root, "kimi-fixture");
	await cp(join(repo, "test/fixtures/fake-kimi-acp.mjs"), fakeKimi);
	await chmod(fakeKimi, 0o700);
	await input.focus();
	const externalQuestionTask = await page.evaluate(async (executable) => {
		await window.pi.externalAgents.configure({ id: "kimi", executable, enabled: true });
		return window.pi.externalAgents.start({ executor: "kimi", description: "外部提问回归", prompt: "form" });
	}, fakeKimi);
	const externalQuestion = page.getByRole("region", { name: "外部 Agent 提问", exact: true });
	await externalQuestion.waitFor();
	assert.equal(await input.evaluate((node) => node === document.activeElement), true);
	const submitExternalAnswers = externalQuestion.getByRole("button", { name: "提交回答", exact: true });
	assert.equal(await submitExternalAnswers.isDisabled(), true);
	await selectValue(externalQuestion.getByRole("combobox", { name: "q0", exact: true }), "blue");
	await externalQuestion.getByRole("checkbox", { name: "test", exact: true }).check();
	await submitExternalAnswers.click();
	await externalQuestion.waitFor({ state: "hidden" });
	await until(async () => (await page.evaluate((id) => window.pi.externalAgents.snapshot(id), externalQuestionTask.id)).status === "completed", "external question completes");
	const answeredExternalQuestion = await page.evaluate((id) => window.pi.externalAgents.snapshot(id), externalQuestionTask.id);
	assert.deepEqual(JSON.parse(answeredExternalQuestion.output), { action: "accept", content: { q0: "blue", q1: ["test"] } });
	checks.push("external structured questions stay inline, preserve the chat focus and return native structured answers");
	await installCodexFixture();
	await page.evaluate(async () => {
		for (const { id } of await window.pi.externalAgents.executors()) {
			if (id !== "codex" && id !== "kimi") await window.pi.externalAgents.configure({ id, enabled: false });
		}
	});
	await page.getByRole("button", { name: "后台任务与 Worktree", exact: true }).click();
	const nativeTasksDrawer = page.getByRole("dialog", { name: "后台任务、子 Agent 与 Worktree (/tasks)", exact: true });
	const assertEffortOptions = async (control, expected) => {
		const list = await selectListbox(control);
		assert.deepEqual(await list.getByRole("option").evaluateAll(nodes => nodes.map(node => node.value)), ["", ...expected]);
		await control.press("Escape");
		await list.waitFor({ state: "hidden" });
	};
	const launcher = nativeTasksDrawer.getByRole("combobox", { name: "任务执行器", exact: true });
	const launchModel = nativeTasksDrawer.getByRole("textbox", { name: "任务模型", exact: true });
	const launchEffort = nativeTasksDrawer.getByRole("combobox", { name: "任务思考强度", exact: true });
	await selectValue(launcher, "codex");
	await assertEffortOptions(launchEffort, ["low", "high", "max"]);
	await selectValue(launchEffort, "max");
	await launchModel.fill("fixture-small");
	assert.equal(await launchEffort.getAttribute("data-value"), "");
	await assertEffortOptions(launchEffort, ["low"]);
	await launchModel.fill("unknown-model");
	await assertEffortOptions(launchEffort, []);
	await selectValue(launcher, "kimi");
	await assertEffortOptions(launchEffort, ["low"]);
	await nativeTasksDrawer.getByRole("textbox", { name: "新建后台任务指令", exact: true }).fill("timeline");
	await launchModel.fill("kimi-k3");
	await assertEffortOptions(launchEffort, ["low", "high"]);
	await selectValue(launchEffort, "high");
	await nativeTasksDrawer.getByRole("button", { name: "启动", exact: true }).click();
	const nativeTimeline = nativeTasksDrawer.getByRole("region", { name: "执行时间线", exact: true });
	await nativeTimeline.getByText("读取时间线演示文件", { exact: true }).waitFor();
	await nativeTimeline.getByText("运行中", { exact: true }).waitFor();
	const timelineQuestion = nativeTasksDrawer.getByRole("region", { name: "外部 Agent 提问", exact: true });
	await selectValue(timelineQuestion.getByRole("combobox", { name: "q0", exact: true }), "continue");
	await timelineQuestion.getByRole("button", { name: "提交回答", exact: true }).click();
	await nativeTasksDrawer.getByText("本地时间线演示完成", { exact: true }).waitFor();
	await nativeTimeline.getByText(/费用.*0[.,]012/).waitFor();
	const timelineTask = await page.evaluate(async () => (await window.pi.externalAgents.list()).find((task) => task.title === "timeline"));
	assert.equal(timelineTask.model, "kimi-k3");
	assert.equal(timelineTask.effort, "high");
	checks.push("task launch filters effort by the executor and effective model and submits the selected level");
	await nativeTasksDrawer.getByRole("button", { name: "返回列表", exact: true }).click();
	await nativeTasksDrawer.locator(".cc-tool-ctrl-row").filter({ has: page.getByText("timeline", { exact: true }) })
		.getByRole("button", { name: "详情", exact: true }).click();
	await nativeTimeline.getByText("读取时间线演示文件", { exact: true }).waitFor();
	await nativeTimeline.getByText(/费用.*0[.,]012/).waitFor();
	await nativeTimeline.getByText("工具输出", { exact: true }).click();
	await nativeTimeline.getByText("本地演示工具输出", { exact: true }).waitFor();
	checks.push("the task launcher picks an available native executor and the external timeline streams and replays its plan, tool output and reported cost");

	assert.equal(await nativeTasksDrawer.getByLabel("新建后台任务指令").count(), 0);
	await nativeTasksDrawer.getByRole("button", { name: "返回列表", exact: true }).click();
	await nativeTasksDrawer.getByRole("textbox", { name: "新建后台任务指令", exact: true }).fill("comparison fixture");
	await nativeTasksDrawer.getByRole("button", { name: "启动", exact: true }).click();
	await nativeTasksDrawer.getByText("turn 1: comparison fixture", { exact: true }).waitFor();
	assert.equal(await nativeTimeline.count(), 1);
	assert.equal(await nativeTimeline.getByText("读取时间线演示文件", { exact: true }).count(), 0);
	await nativeTasksDrawer.getByRole("button", { name: "比较多种方案", exact: true }).click();
	const candidateForm = page.getByRole("dialog", { name: "比较多种方案", exact: true }).getByRole("group", { name: "启动方案对比", exact: true });
	await candidateForm.getByRole("button", { name: "添加第三种方案", exact: true }).click();
	await candidateForm.getByRole("combobox", { name: "方案 3 执行器", exact: true }).waitFor();
	await candidateForm.getByRole("button", { name: "移除第三种方案", exact: true }).click();
	const candidateControl = (index, field) => candidateForm.getByRole("combobox", { name: `方案 ${index} ${field}`, exact: true });
	const firstEffort = candidateControl(1, "思考强度");
	const secondEffort = candidateControl(2, "思考强度");
	const firstModel = candidateForm.getByRole("textbox", { name: "方案 1 模型", exact: true });
	await selectValue(candidateControl(1, "执行器"), "codex");
	await assertEffortOptions(firstEffort, ["low", "high", "max"]);
	await selectValue(firstEffort, "max");
	await selectValue(candidateControl(2, "执行器"), "kimi");
	await candidateForm.getByRole("textbox", { name: "方案 2 模型", exact: true }).fill("kimi-k3");
	await assertEffortOptions(secondEffort, ["low", "high"]);
	await selectValue(secondEffort, "high");
	await selectValue(candidateControl(1, "执行器"), "kimi");
	assert.equal(await firstEffort.getAttribute("data-value"), "");
	await firstModel.fill("kimi-k3");
	await selectValue(firstEffort, "high");
	await firstModel.fill("kimi-default");
	await assertEffortOptions(firstEffort, ["low"]);
	assert.equal(await firstEffort.getAttribute("data-value"), "");
	assert.equal(await secondEffort.getAttribute("data-value"), "high");
	await candidateForm.getByRole("button", { name: "运行 2 种方案", exact: true }).click();
	await nativeTasksDrawer.getByText("相同结果 ×2", { exact: true }).waitFor();
	const comparisonTasks = await page.evaluate(async () => (await window.pi.externalAgents.list()).filter((task) => task.comparisonId));
	assert.equal(comparisonTasks.length, 2);
	assert.deepEqual(comparisonTasks.map(task => [task.model, task.effort]).sort(), [["kimi-default", undefined], ["kimi-k3", "high"]]);
	checks.push("comparison candidates filter effort independently and never submit a level left over from a different executor or model");
	assert.equal(new Set(comparisonTasks.map((task) => task.comparisonId)).size, 1);
	assert.equal(new Set(comparisonTasks.map((task) => task.worktreeId)).size, 2);
	checks.push("explicit comparison launches separate candidate worktrees and deduplicates equivalent successful outputs in the result view");

	assert.equal(await nativeTasksDrawer.getByLabel("新建后台任务指令").count(), 0);
	await nativeTasksDrawer.getByRole("button", { name: "返回列表", exact: true }).click();
	await nativeTasksDrawer.getByRole("textbox", { name: "新建后台任务指令", exact: true }).fill("changes fixture");
	await nativeTasksDrawer.getByRole("button", { name: "启动", exact: true }).click();
	await nativeTasksDrawer.getByText("IMPLEMENTER_EXPLANATION_PRIVATE", { exact: true }).waitFor();
	await nativeTasksDrawer.getByRole("textbox", { name: "外部任务补充指令", exact: true }).fill("changes follow-up");
	await nativeTasksDrawer.getByRole("button", { name: "继续协作", exact: true }).click();
	await nativeTasksDrawer.getByText("第二轮本地模拟改动完成", { exact: true }).waitFor();
	const changedTask = await page.evaluate(async () => (await window.pi.externalAgents.list()).find((task) => task.title === "changes fixture"));
	assert.equal(changedTask.turn, 2);
	await nativeTasksDrawer.getByRole("button", { name: "独立审查", exact: true }).click();
	const reviewTask = (id) => page.evaluate(async (source) => (await window.pi.externalAgents.list()).find((task) => task.reviewOf === source), id);
	await until(async () => (await reviewTask(changedTask.id))?.status === "completed", "the local read-only independent review completes");
	const independentReview = await reviewTask(changedTask.id);
	assert.equal(independentReview.executor, "codex");
	assert.equal(independentReview.readOnly, true);
	assert.match(independentReview.output, /Original requirement \(JSON string\)\n\n"changes fixture"/);
	assert.match(independentReview.output, /external-fixture-alpha\.txt/);
	assert.match(independentReview.output, /external-fixture-beta\.txt/);
	assert.doesNotMatch(independentReview.output, /IMPLEMENTER_EXPLANATION_PRIVATE|第二轮本地模拟改动完成/);
	await nativeTasksDrawer.getByRole("button", { name: "查看被审查任务", exact: true }).click();
	const externalChanges = nativeTasksDrawer.getByRole("region", { name: "外部任务改动", exact: true });
	await externalChanges.getByLabel("改动文件").selectOption("external-fixture-alpha.txt");
	await externalChanges.getByText("updated second turn", { exact: true }).waitFor();
	await externalChanges.getByRole("button", { name: "应用此文件", exact: true }).click();
	await externalChanges.getByText("已应用到项目", { exact: true }).waitFor();
	assert.notEqual(
		await externalChanges.locator(".live-notice").evaluate((el) => getComputedStyle(el).backgroundColor),
		"rgba(0, 0, 0, 0)",
		".live-notice renders a styled banner background",
	);
	assert.equal(await readFile(join(project, "external-fixture-alpha.txt"), "utf8"), "first change\nupdated second turn\n");
	await externalChanges.getByRole("button", { name: "丢弃此文件改动", exact: true }).click();
	await page.getByRole("dialog", { name: "丢弃「external-fixture-alpha.txt」的改动？", exact: true })
		.getByRole("button", { name: "确认丢弃", exact: true }).click();
	await externalChanges.getByText("已丢弃此文件改动", { exact: true }).waitFor();
	await assert.rejects(access(join(changedTask.workingDirectory, "external-fixture-alpha.txt")), { code: "ENOENT" });
	await rm(join(project, "external-fixture-alpha.txt"));
	await until(async () => (await externalChanges.getByLabel("改动文件").inputValue()) === "external-fixture-beta.txt", "discarded file leaves the actionable list");
	await externalChanges.getByRole("button", { name: "应用到项目", exact: true }).click();
	await externalChanges.getByText("已应用到项目", { exact: true }).waitFor();
	assert.equal(await readFile(join(project, "external-fixture-beta.txt"), "utf8"), "second change\n");
	await assert.rejects(access(join(project, "external-fixture-alpha.txt")), { code: "ENOENT" });
	await rm(join(project, "external-fixture-beta.txt"));
	await nativeTasksDrawer.getByRole("button", { name: "关闭对话框", exact: true }).click();
	checks.push("an independent read-only CLI receives only the original requirement and cumulative diff, and the diff UI applies and discards without conflating their target directories");

	// Verify Claude Code UI modals, autocomplete, and interactive PTY tab
	await openMore("检查点与回滚");
	await page.getByRole("dialog", { name: "检查点与代码回滚 (/rewind)", exact: true }).waitFor();
	await page.locator(".cc-rewind-file-bar").filter({ hasText: "greeting.mjs" }).waitFor();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await openMore("工具与权限");
	await page.getByRole("dialog", { name: "工具、MCP 与权限规则", exact: true }).waitFor();
	await page.locator(".cc-tool-ctrl-name strong").getByText("Agent", { exact: true }).waitFor();
	await page.getByRole("tab", { name: /权限规则/ }).click();
	await page.getByRole("tab", { name: /外部执行器/ }).click();
	await page.locator(".cc-tool-ctrl-name strong").getByText("Codex", { exact: true }).waitFor();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await page.getByRole("button", { name: "后台任务与 Worktree", exact: true }).click();
	await page.getByRole("dialog", { name: "后台任务、子 Agent 与 Worktree (/tasks)", exact: true }).waitFor();
	await page.getByRole("tab", { name: /Worktrees/ }).click();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await openMore("会话分支树");
	await page.getByRole("dialog", { name: "会话分支树与 CLI 历史导入 (/sessions)", exact: true }).waitFor();
	await page.getByRole("tab", { name: /Pi CLI 历史/ }).click();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await input.fill("/");
	await page.getByRole("listbox", { name: "斜杠命令", exact: true }).waitFor();
	await input.fill("@greeting");
	await page.getByRole("listbox", { name: "引用项目文件", exact: true }).filter({ hasText: "src/greeting.mjs" }).waitFor();
	await input.fill("");

	await input.fill("检查当前改动");
	await page.getByRole("button", { name: "添加内容", exact: true }).click();
	await page.locator(".pi-skill-item").click();
	await page.locator(".cl-skills-list").waitFor();
	const skillsBox = await page.locator(".cl-skills-list").boundingBox();
	assert.ok(skillsBox && skillsBox.width <= 460 && skillsBox.x >= 0, `Skills popover must stay bounded (${JSON.stringify(skillsBox)})`);
	await page.getByRole("textbox", { name: "搜索技能或命令", exact: true }).fill("demo-note");
	await page.locator(".cc-skills-items button").filter({ hasText: "/demo-note" }).click();
	assert.equal(await input.inputValue(), "/demo-note 检查当前改动");
	assert.equal(await page.locator(".cl-skills-list").count(), 0);
	await input.fill("");

	await page.getByRole("button", { name: "终端", exact: true }).click();
	await page.getByRole("tab", { name: /^交互 PTY/ }).click();
	const xtermTextarea = page.locator(".terminal-panel .xterm-helper-textarea");
	await xtermTextarea.waitFor({ state: "attached" });
	await xtermTextarea.focus();
	await page.keyboard.type("echo UI_PTY_PANEL_OK");
	await page.keyboard.press("Enter");
	await page.locator(".terminal-panel .xterm-rows").filter({ hasText: "UI_PTY_PANEL_OK" }).waitFor();
	await page.getByRole("button", { name: "纯文本视图", exact: true }).click();
	await page.locator(".terminal-output").filter({ hasText: "UI_PTY_PANEL_OK" }).waitFor();
	await page.getByRole("button", { name: "全真终端", exact: true }).click();
	await page.locator(".terminal-panel .xterm-rows").waitFor();
	await page.getByRole("button", { name: "关闭终端", exact: true }).click();
	checks.push("Claude Code UI modals, autocomplete and PTY panel");

	await page.getByRole("button", { name: "代码修改", exact: true }).click();
	await page.getByRole("button", { name: "整个工作区", exact: true }).click();
	await page.getByRole("button", { name: "暂存 src/greeting.mjs", exact: true }).click();
	await page.locator(".cc-change-section").filter({ hasText: "已暂存 (1)" }).waitFor();
	await page.getByRole("button", { name: "取消暂存 src/greeting.mjs", exact: true }).click();
	await page.getByRole("button", { name: "暂存 src/greeting.mjs", exact: true }).waitFor();
	await page.locator(".changed-file-list button.cc-change-open").filter({ hasText: "greeting.mjs" }).click();
	await page.locator(".live-diff").filter({ hasText: "你好" }).waitFor();
	await page.locator('button[title="切换统一/分栏对比"]').click();
	await page.locator(".cc-diff-split").waitFor();
	await page.getByRole("button", { name: /^评审新行 / }).first().click();
	await page.getByRole("textbox", { name: "逐行评审反馈", exact: true }).fill("Check greeting punctuation.");
	await input.fill("这份会话草稿应当保留");
	await page.getByRole("button", { name: "保存评审意见", exact: true }).click();
	assert.equal(await input.inputValue(), "这份会话草稿应当保留");
	await page.getByRole("button", { name: "发送 1 条评审意见", exact: true }).click();
	await until(async () => (await snapshot()).messages.some((message) => message.role === "user" &&
		message.content.some((block) => block.type === "text" && /src\/greeting.mjs[\s\S]*Check greeting punctuation\./.test(block.text))), "sent review feedback");
	await idle();
	assert.equal(await input.inputValue(), "这份会话草稿应当保留");
	await input.fill("");
	await page.getByRole("button", { name: "关闭工作区面板", exact: true }).click();
	checks.push("split diff and batched inline review feedback preserve the existing chat draft");

	await openMore("项目记忆与状态");
	await page.getByRole("dialog", { name: "项目记忆与会话状态", exact: true }).waitFor();
	const memoryEditor = page.getByRole("textbox", { name: "编辑 AGENTS.md", exact: true });
	const ruleInput = page.getByRole("textbox", { name: "新建规则文件名", exact: true });
	await memoryEditor.fill("unsaved guide");
	await ruleInput.fill("前端");
	await page.getByRole("button", { name: "新建规则", exact: true }).click();
	const ruleEditor = page.getByRole("textbox", { name: "编辑 .claude/rules/前端.md", exact: true });
	await ruleEditor.fill("unsaved rule");
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();
	await openMore("项目记忆与状态");
	await until(async () => await memoryEditor.inputValue() === "unsaved guide", "retained guide after reopening");
	await ruleInput.fill("前端.md");
	await page.getByRole("button", { name: "打开已有规则", exact: true }).click();
	assert.equal(await ruleEditor.inputValue(), "unsaved rule");
	await page.getByRole("button", { name: "删除此规则", exact: true }).click();
	await page.getByRole("button", { name: "确认删除规则", exact: true }).click();
	assert.equal(await memoryEditor.inputValue(), "unsaved guide");
	checks.push("memory drafts survive creating, reopening and deleting a Chinese rule without replacing a duplicate");
	await page.getByRole("textbox", { name: "编辑 AGENTS.md", exact: true }).fill("# Verify Project Rules\n");
	await page.getByRole("button", { name: "保存 AGENTS.md", exact: true }).click();
	await until(async () => {
		try {
			return (await readFile(join(project, "AGENTS.md"), "utf8")) === "# Verify Project Rules\n";
		} catch {
			return false;
		}
	}, "AGENTS.md write");
	await page.getByRole("tab", { name: /运行状态/ }).click();
	await page.getByText("工具与 MCP 挂载", { exact: true }).waitFor();
	const modeLabels = { ask: "手动确认", read: "只读模式", acceptEdits: "接受编辑", plan: "计划模式", auto: "全部放行", dontAsk: "默认拒绝（未放行即拒绝）" };
	assert.equal(await page.locator(".cc-status-card", { hasText: "权限与思考强度" }).locator("strong").innerText(), modeLabels[permissionOf(await snapshot())]);
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	previewServer = createServer(async (request, response) => {
		if (request.url === "/mcp") {
			try {
				const chunks = [];
				for await (const chunk of request) chunks.push(chunk);
				const query = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				if (query.id === undefined) { response.writeHead(202).end(); return; }
				const result = query.method === "initialize" ? {
					protocolVersion: query.params.protocolVersion, serverInfo: { name: "local-fixture", version: "1" }, capabilities: { tools: {} },
				} : { tools: [] };
				response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: query.id, result }));
			} catch {
				response.writeHead(400).end();
			}
			return;
		}
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
		response.end("<title>Pi Local Preview</title><h1>Preview fixture</h1><script>console.error('fixture console')</script>");
	});
	await new Promise((resolve) => previewServer.listen(0, "127.0.0.1", resolve));
	const previewUrl = `http://127.0.0.1:${previewServer.address().port}/`;
	await mkdir(join(project, ".claude"), { recursive: true });
	const previewConfig = join(project, ".claude", "launch.json");
	await writeFile(previewConfig, JSON.stringify({ configurations: [{ name: "local-preview-fixture", runtimeExecutable: "node", port: previewServer.address().port }] }));
	await openMore("本地网页预览");
	await page.locator("aside[aria-label='本地应用预览']").waitFor();
	const previewAddress = page.getByRole("textbox", { name: "预览地址", exact: true });
	assert.equal(await previewAddress.inputValue(), previewUrl);
	await previewAddress.fill("https://example.com");
	await page.getByRole("button", { name: "访问", exact: true }).click();
	await page.getByRole("alert").filter({ hasText: /localhost/ }).waitFor();
	await previewAddress.fill(previewUrl);
	await page.getByRole("button", { name: "访问", exact: true }).click();
	assert.equal(await page.locator("aside.cc-preview-panel iframe").getAttribute("src"), previewUrl);
	await page.frameLocator("aside.cc-preview-panel iframe").getByRole("heading", { name: "Preview fixture" }).waitFor();
	await page.getByRole("button", { name: "验证页面", exact: true }).click();
	await page.getByText("Pi Local Preview", { exact: true }).waitFor();
	await page.getByText("fixture console", { exact: true }).waitFor();
	assert.match(await page.locator(".cc-preview-result").innerText(), /HTTP 200/);
	checks.push("local preview opens the configured port, rejects remote addresses, and reports browser console errors");
	await page.getByRole("button", { name: "关闭预览面板", exact: true }).click();
	await rm(previewConfig);

	await openMore("命令面板");
	await page.getByRole("dialog", { name: "命令面板 (⌘P)", exact: true }).waitFor();
	const commandsInput = page.getByRole("combobox", { name: "搜索客户端命令", exact: true });
	await commandsInput.fill("cmd+j");
	await page.locator(".search-results button").filter({ hasText: "终端" }).waitFor();
	await commandsInput.fill("AGENTS.md");
	await page.locator(".search-results button").filter({ hasText: "/memory" }).waitFor();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	const permissionControl = selectControl("权限模式");
	await selectValue(permissionControl, "plan");
	await until(
		async () => permissionOf(await snapshot()) === "plan",
		"Plan mode switch",
	);
	await openMore("项目记忆与状态");
	await page.getByRole("tab", { name: /运行状态/ }).click();
	await page.locator(".cc-status-card", { hasText: "权限与思考强度" }).getByText("计划模式", { exact: true }).waitFor();
	await page.keyboard.press("Escape");
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	const planFile = (await page.evaluate(() => window.pi.readPlan())).relativePath;
	assert.ok((await input.inputValue()).includes(planFile));
	const planReply = page.getByText("已收到补充指令，客户端与 Pi 引擎连接正常。", { exact: true });
	const earlierPlanReplies = await planReply.count();
	await submit("请以只读方式分析实现计划。");
	await until(async () => (await planReply.count()) > earlierPlanReplies, "the new response in Plan mode");
	await idle();
	await page.getByRole("region", { name: "计划审批", exact: true }).waitFor();
	await page.getByText("等待 Pi 提交计划。也可以手动编写计划正文。", { exact: true }).waitFor();
	assert.equal(await page.getByRole("button", { name: "批准计划 · 接受编辑", exact: true }).count(), 0);
	await page.getByRole("button", { name: "编写计划正文", exact: true }).click();
	const reenteredDraft = "# E2E Plan\n1. Check plan persistence\n";
	const planDraftBox = page.getByRole("textbox", { name: "编辑计划内容", exact: true });
	await planDraftBox.fill(reenteredDraft);
	await page.getByRole("button", { name: "退出 Plan", exact: true }).click();
	await page.getByRole("region", { name: "计划审批", exact: true }).waitFor({ state: "hidden" });
	await selectValue(permissionControl, "plan");
	await page.getByRole("button", { name: "编写计划正文", exact: true }).click();
	assert.equal(await planDraftBox.isEnabled(), true);
	assert.equal(await planDraftBox.inputValue(), reenteredDraft);
	await page.getByRole("button", { name: "使用这份计划", exact: true }).click();
	const plan = await page.evaluate(() => window.pi.readPlan());
	await mkdir(dirname(plan.path), { recursive: true });
	await writeFile(plan.path, "# 另一份计划\n");
	await page.getByRole("button", { name: "批准计划 · 接受编辑", exact: true }).click();
	await page.getByRole("alert").filter({ hasText: "计划文件在编辑期间发生了变化" }).waitFor();
	assert.equal(permissionOf(await snapshot()), "plan");
	assert.equal(await readFile(plan.path, "utf8"), "# 另一份计划\n");
	await page.getByRole("button", { name: "重新读取计划", exact: true }).click();
	await page.getByRole("dialog", { name: "重新读取计划", exact: true }).getByRole("button", { name: "重新读取", exact: true }).click();
	const planEditor = page.getByRole("textbox", { name: "编辑计划内容", exact: true });
	await until(async () => (await planEditor.inputValue()) === "# 另一份计划\n", "latest plan file in editor");
	await submit("提交本地演示计划");
	await page.getByText("本地演示计划已提交。", { exact: true }).waitFor();
	await idle();
	const approve = page.getByRole("button", { name: "批准计划 · 逐项确认", exact: true });
	await approve.waitFor();
	const approvedBody = "# E2E Plan\n1. Review this exact version.\n";
	await planEditor.fill(approvedBody);
	await approve.click();
	await until(
		async () => {
			const value = await snapshot();
			return permissionOf(value) === "ask" && value.messages.some((message) => message.role === "user" &&
				message.content.some((part) => part.type === "text" && part.text.startsWith("计划已批准") && part.text.trimEnd().endsWith(approvedBody.trimEnd())));
		},
		"the approved revision reaches the model in the selected permission mode",
	);
	await idle();
	assert.equal(await readFile(plan.path, "utf8"), approvedBody);
	checks.push("plan requires explicit submission, rejects stale revisions and sends the approved saved body with the chosen permissions");
	await input.fill("");

	await openMore("工具与权限");
	await page.getByRole("dialog", { name: "工具、MCP 与权限规则", exact: true }).waitFor();
	await page.getByRole("tab", { name: /^Hooks/ }).click();
	await page.getByRole("textbox", { name: "Hook 命令", exact: true }).fill("echo HOOK_UI_OK");
	await page.getByRole("button", { name: "添加 Hook", exact: true }).click();
	await page.getByText("echo HOOK_UI_OK", { exact: true }).waitFor();
	await selectValue(selectControl("Hook 类型"), "http");
	await page.getByRole("textbox", { name: "Hook URL", exact: true }).fill(new URL("/hook-test", previewUrl).href);
	await page.getByRole("button", { name: "添加 Hook", exact: true }).click();
	await page.getByText(new URL("/hook-test", previewUrl).href, { exact: true }).waitFor();
	await selectValue(selectControl("Hook 类型"), "command");
	await page.getByRole("button", { name: "测试触发", exact: true }).click();
	await page.getByText(/执行 .* 个 Hook/).waitFor();
	await page.getByRole("tab", { name: /^Skills/ }).click();
	await page.getByRole("textbox", { name: "Skill 名称", exact: true }).fill("e2e-skill");
	await page.getByRole("textbox", { name: "Skill 描述", exact: true }).fill("E2E skill test");
	await page.getByRole("textbox", { name: "Skill 指令正文", exact: true }).fill("Run tests first.");
	await page.getByRole("button", { name: "保存 Skill", exact: true }).click();
	await page.getByText("/e2e-skill", { exact: true }).waitFor();
	assert.match(await readFile(join(project, ".pi", "skills", "e2e-skill", "SKILL.md"), "utf8"), /name: e2e-skill/);
	await page.getByRole("button", { name: "删除 Skill e2e-skill", exact: true }).click();
	await page.getByRole("button", { name: "确认删除 Skill e2e-skill", exact: true }).click();
	await page.getByRole("button", { name: "编辑 Skill e2e-skill", exact: true }).waitFor({ state: "detached" });
	await page.getByText(/已移除 \(\d+\)/).waitFor();
	await assert.rejects(access(join(project, ".pi", "skills", "e2e-skill", "SKILL.md")), { code: "ENOENT" });
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await openMore("项目记忆与状态");
	await page.getByRole("dialog", { name: "项目记忆与会话状态", exact: true }).waitFor();
	await page.getByRole("textbox", { name: "新建规则文件名", exact: true }).fill("ui-rule");
	await page.getByRole("button", { name: "新建规则", exact: true }).click();
	await until(async () => {
		try {
			await access(join(project, ".claude", "rules", "ui-rule.md"));
			return true;
		} catch {
			return false;
		}
	}, "ui-rule.md created");
	await page.getByRole("tab", { name: /上下文分析/ }).click();
	await page.locator('[aria-label="上下文分段占用条"]').waitFor();
	await page.locator(".pi-context-details summary").click();
	await page.getByText(/^延迟加载 \d+ 个工具$/).waitFor();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	const keyboardMenu = page.getByRole("button", { name: "更多工具", exact: true });
	await keyboardMenu.click();
	await keyboardMenu.press("ArrowDown");
	await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem");
	await page.keyboard.press("Escape");
	await page.getByRole("menu", { name: "更多工具菜单" }).waitFor({ state: "hidden" });
	assert.equal(await keyboardMenu.evaluate((element) => document.activeElement === element), true);

	await openMore("命令面板");
	await page.getByRole("dialog", { name: "命令面板 (⌘P)", exact: true }).waitFor();
	await page.locator(".search-results button").filter({ hasText: "会话内关键词搜索" }).click();
	await page.getByRole("search", { name: "会话内查找", exact: true }).waitFor();
	await page.emulateMedia({ reducedMotion: "reduce" });
	const find = page.getByRole("textbox", { name: "查找会话内容", exact: true });
	const matchTrace = await page.evaluateHandle(() => {
		const matches = [...document.querySelectorAll(".cl-scroll .cl-msg")].filter((node) => node.textContent.includes("问候函数"));
		const previous = Element.prototype.scrollIntoView;
		const calls = [];
		Element.prototype.scrollIntoView = function (options) {
			const index = matches.indexOf(this);
			if (index >= 0) calls.push({ index, behavior: options?.behavior });
			previous.call(this, options);
		};
		return { count: matches.length, calls, restore: () => { Element.prototype.scrollIntoView = previous; } };
	});
	assert.ok(await matchTrace.evaluate((trace) => trace.count) >= 2);
	await find.fill("问候函数");
	await find.press("Enter");
	await find.press("Enter");
	await find.press("Shift+Enter");
	assert.deepEqual(await matchTrace.evaluate((trace) => trace.calls), [
		{ index: 0, behavior: "instant" },
		{ index: 1, behavior: "instant" },
		{ index: 0, behavior: "instant" },
	]);
	await matchTrace.evaluate((trace) => trace.restore());
	await matchTrace.dispose();
	await find.press("Escape");
	assert.equal(await input.evaluate((element) => document.activeElement === element), true);
	checks.push("Hooks UI, Skills manager, rules hierarchy, /context breakdown and transcript search");

	const transcriptScroll = page.locator(".cl-scroll");
	const jumpLatest = page.locator(".cc-jump-latest");
	for (const reducedMotion of ["reduce", "no-preference"]) {
		await page.emulateMedia({ reducedMotion });
		await transcriptScroll.evaluate((element) => { element.scrollTop = 0; });
		await jumpLatest.waitFor();
		const updates = await transcriptScroll.evaluateHandle((element) => {
			const changes = [];
			const observer = new MutationObserver((records) => {
				for (const record of records) {
					for (const [action, nodes] of [["add", record.addedNodes], ["remove", record.removedNodes]]) {
						for (const node of nodes) if (node instanceof HTMLElement && node.matches(".cc-jump-latest")) changes.push(action);
					}
				}
			});
			observer.observe(element, { childList: true });
			return { changes, stop: () => observer.disconnect() };
		});
		await jumpLatest.click();
		await jumpLatest.waitFor({ state: "detached" });
		await page.waitForFunction(() => {
			const element = document.querySelector(".cl-scroll");
			return element.scrollHeight - element.clientHeight - element.scrollTop < 2;
		});
		assert.deepEqual(await updates.evaluate((watch) => watch.changes), ["remove"]);
		await updates.evaluate((watch) => watch.stop());
		await updates.dispose();
	}
	checks.push("jump to latest reaches the bottom without flashing in either motion mode");

	await selectValue(permissionControl, "acceptEdits");
	await until(
		async () => permissionOf(await snapshot()) === "acceptEdits",
		"acceptEdits permission mode",
	);
	await selectValue(permissionControl, "ask");
	await until(
		async () => permissionOf(await snapshot()) === "ask",
		"restore ask mode",
	);

	await openMore("Agents 与子 Agent");
	await page.getByRole("dialog", { name: "Agents 与子 Agent", exact: true }).waitFor();
	await page.getByText("general-purpose", { exact: true }).waitFor();
	await page.getByRole("button", { name: "新建", exact: true }).click();
	await page.getByRole("textbox", { name: "Agent 名称", exact: true }).fill("e2e-reviewer");
	await page.getByRole("textbox", { name: "描述（模型据此决定何时委派）", exact: true }).fill("E2E reviewer");
	await page.getByRole("textbox", { name: "禁用工具 disallowedTools", exact: true }).fill("Write, Edit, Bash");
	await page.getByRole("textbox", { name: "系统提示词", exact: true }).fill("Review only. Do not edit files.");
	await selectValue(selectControl("保存位置"), "user");
	await page.getByText("Claude Code 高级兼容配置（Skills / Memory / 轮次 / 隔离）", { exact: true }).click();
	await page.getByRole("textbox", { name: "MCP 服务器名称 mcpServers（逗号分隔）", exact: true }).fill("github");
	await page.getByRole("textbox", { name: "主题色 color（名称或 #RRGGBB）", exact: true }).fill("#3b82f6");
	await page.getByRole("checkbox", { name: "不注入 CLAUDE.md / AGENTS.md 上下文（omitClaudeMd）", exact: true }).check();
	await page.getByRole("button", { name: "保存 Agent", exact: true }).click();
	await page.getByText("e2e-reviewer", { exact: true }).waitFor();
	const savedAgentText = await readFile(join(agentDir, "agents", "e2e-reviewer.md"), "utf8");
	assert.match(savedAgentText, /name: e2e-reviewer/);
	assert.match(savedAgentText, /disallowedTools: \[write, edit, bash\]/);
	assert.match(savedAgentText, /mcpServers: \[github\]/);
	assert.match(savedAgentText, /color: "#3b82f6"/);
	assert.match(savedAgentText, /omitClaudeMd: true/);
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	await openMore("MCP 服务器");
	await page.getByRole("dialog", { name: "MCP 服务器", exact: true }).waitFor();
	await page.getByRole("button", { name: "新建", exact: true }).click();
	await page.getByRole("textbox", { name: "名称", exact: true }).fill("e2e-mcp");
	await selectValue(selectControl("作用域"), "user");
	await selectValue(selectControl("传输方式"), "http");
	await page.getByRole("textbox", { name: "URL", exact: true }).fill(new URL("/mcp", previewUrl).href);
	await page.getByRole("button", { name: "保存并重载", exact: true }).click();
	await page.getByText("e2e-mcp", { exact: true }).waitFor();
	assert.match(await readFile(join(agentDir, "mcp.json"), "utf8"), /e2e-mcp/);
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	checks.push("acceptEdits, custom Agents and MCP save");
	checks.push("Git stage/unstage, split diff, memory/status, localhost preview, command palette and Plan mode");

	const originalSession = (await snapshot()).active;
	const secondProject = join(root, "parallel-project");
	await mkdir(secondProject);
	const secondSession = (await page.evaluate((dir) => window.pi.selectProject(dir), secondProject)).active;
	await openMore("刷新会话");
	await until(async () => (await page.locator(".pi-project:has(.cl-conv.selected) .cl-workspace-row").innerText()).includes("parallel-project"), "the other project");
	const historyOptions = page.getByRole("button", { name: "会话列表选项", exact: true });
	await historyOptions.click();
	await page.locator(".history-scope").getByText("本项目", { exact: true }).click();
	await historyOptions.click();
	assert.equal(await page.locator(".history-scope").getByText("本项目", { exact: true }).getAttribute("aria-pressed"), "true");
	await page.locator(".cl-side-history").getByRole("button", { name: "多选", exact: true }).click();
	await page.locator(".cl-side-history").getByRole("button", { name: /^全选/ }).click();
	assert.equal(await page.locator(".cl-side-history").getByRole("checkbox", { checked: true }).count(), 1);
	await page.locator(".cl-side-history").getByRole("button", { name: "取消", exact: true }).click();
	await historyOptions.click();
	await page.locator(".history-scope").getByText("全部", { exact: true }).click();
	// Verify Claude Code topbar workspace picker can switch between opened projects
	await page.getByRole("button", { name: "切换工作目录", exact: true }).click();
	await page.getByRole("menu", { name: "工作目录列表", exact: true }).waitFor();
	await page.getByRole("menuitemradio").filter({ hasText: "pi-client-demo" }).click();
	await until(async () => (await snapshot()).active?.project?.endsWith("pi-client-demo"), "workspace picker switch back to pi-client-demo");
	await page.getByRole("button", { name: "切换工作目录", exact: true }).click();
	await page.getByRole("menuitemradio").filter({ hasText: "parallel-project" }).click();
	await until(async () => (await snapshot()).active?.project?.endsWith("parallel-project"), "workspace picker switch to parallel-project");
	// Verify composer sandbox pill & popover control
	await page.getByRole("button", { name: "命令沙箱设置", exact: true }).click();
	const sandboxPanel = page.getByRole("region", { name: "命令沙箱控制", exact: true });
	await sandboxPanel.getByText("文件工具可写", { exact: true }).waitFor();
	await sandboxPanel.getByText(/内置文件工具也会保护 \.env 文件/).waitFor();
	const sbStatus = await page.evaluate(() => window.pi.sandboxStatus());
	if (sbStatus.supported) {
		assert.equal(await page.getByRole("checkbox", { name: "快捷开启 macOS Seatbelt 命令沙箱", exact: true }).isChecked(), true);
		const offlineBox = page.getByRole("checkbox", { name: "快捷禁止 Bash 命令访问网络", exact: true });
		await offlineBox.click();
		await until(async () => (await snapshot()).settings.sandboxOffline === true && !(await offlineBox.isDisabled()), "sandbox offline enabled via popover");
		await offlineBox.click();
		await until(async () => (await snapshot()).settings.sandboxOffline === false && !(await offlineBox.isDisabled()), "sandbox offline disabled via popover");
	}
	await page.getByRole("button", { name: "命令沙箱设置", exact: true }).click();
	checks.push("workspace directory switcher and inline Seatbelt sandbox popover");
	await page.locator(".cl-conv").filter({ hasText: originalSession.title }).first().click();
	await ready();
	await page.getByRole("button", { name: "新建会话", exact: true }).first().click();
	await ready();
	const approvalSession = (await snapshot()).active;
	await submit("审批拒绝验证");
	await page.getByRole("button", { name: "稍后处理", exact: true }).click();
	await input.fill("只属于第一条会话的草稿");
	await page.locator('.pi-project [data-conv-id="' + secondSession.id + '"]').click();
	await ready();
	assert.notEqual(secondSession.id, approvalSession.id);
	assert.equal(await input.inputValue(), "");
	assert.equal((await snapshot()).activity[approvalSession.id], "approval");
	if (sbStatus.supported) {
		await page.getByRole("button", { name: "命令沙箱设置", exact: true }).click();
		const offlineBox = page.getByRole("checkbox", { name: "快捷禁止 Bash 命令访问网络", exact: true });
		await offlineBox.click();
		await page.getByRole("button", { name: "关闭错误提示", exact: true }).waitFor();
		assert.equal((await snapshot()).settings.sandboxOffline, false);
		assert.equal(await offlineBox.isChecked(), false);
		assert.equal(await page.getByText("已开启 macOS Seatbelt 离线命令沙箱。", { exact: true }).count(), 0);
		await closeError();
	}
	await submit("停止生成验证");
	await page.waitForFunction(() => document.querySelector(".cl-transcript")?.textContent.includes("流式恢复验证："));
	await input.fill("第二条会话草稿");
	const attention = page.getByRole("region", { name: "任务动态", exact: true });
	await attention.getByRole("heading", { name: /待我处理/ }).waitFor();
	await attention.getByRole("button", { name: /审批拒绝验证/ }).first().click();
	await page.getByRole("region", { name: "允许写入文件？", exact: true }).waitFor();
	assert.equal(await waitingLoader.count(), 0, "Approval should replace the running animation");
	assert.equal(await page.locator(".cc-dock-state-label, .cc-dock-timer, .cl-conv-row.selected .cl-conv-status").count(), 0);
	assert.equal(await input.inputValue(), "只属于第一条会话的草稿");
	assert.equal((await snapshot()).active.id, approvalSession.id);
	assert.equal((await snapshot()).activity[secondSession.id], "running");
	await page.getByRole("button", { name: "拒绝", exact: true }).click();
	await idle();
	await page.locator(".cl-conv").filter({ hasText: "停止生成验证" }).filter({ has: page.locator(".cl-conv-status", { hasText: "运行中" }) }).click();
	await page.getByRole("button", { name: "停止任务", exact: true }).click();
	await idle();
	assert.equal(await input.inputValue(), "第二条会话草稿");
	checks.push("parallel foreground sessions restore independent drafts, live output and approvals");

	const boards = [approvalSession.id, secondSession.id];
	const ownedTodos = await page.evaluate(async ids => Promise.all(ids.map((id, index) =>
		window.pi.todos.create(id, { subject: `Conversation checklist ${index}`, description: "Fixture" })
	)), boards);
	const board = page.locator(".cc-pinned-todos");
	await board.getByText(ownedTodos[1].subject, { exact: true }).waitFor();
	const crossedBoards = await page.evaluateHandle(({ ids, todos }) => {
		const violations = [];
		const observer = new MutationObserver(() => {
			const active = document.querySelector(".cl-conv[aria-current=page]")?.dataset.convId;
			const content = document.querySelector(".cc-pinned-todos")?.textContent ?? "";
			if (ids.some((id, i) => active !== id && content.includes(todos[i].subject))) violations.push(active);
		});
		observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
		return () => { observer.disconnect(); return violations; };
	}, { ids: boards, todos: ownedTodos });
	for (const index of [0, 1]) {
		await page.locator(`[data-conv-id="${boards[index]}"]`).click();
		await board.getByText(ownedTodos[index].subject, { exact: true }).waitFor();
	}
	assert.deepEqual(await crossedBoards.evaluate(stop => stop()), []);
	await crossedBoards.dispose();
	await board.getByRole("button", { name: "完成并收起", exact: true }).click();
	const todoStatus = index => page.evaluate(async ({ cid, id }) =>
		(await window.pi.todos.list(cid)).find(item => item.id === id)?.status,
		{ cid: boards[index], id: ownedTodos[index].id });
	await until(async () => (await todoStatus(1)) === "completed", "completed checklist in the active conversation");
	assert.equal(await todoStatus(0), "pending");
	await page.evaluate(({ cid, id }) => window.pi.todos.update(cid, { id, status: "completed" }), { cid: boards[0], id: ownedTodos[0].id });
	checks.push("conversation switches keep the pinned checklist and bulk completion with their owner");

	await page.evaluate(async (dir) => {
		await window.pi.setProjectTrust({ project: dir, decision: "trusted" });
		await window.pi.writeMemoryFile("本机项目记忆", "PI_PRIVATE_MEMORY_FIXTURE");
		await window.pi.writeMemoryFile(".claude/rules/fixture.md", "PI_RULE_FIXTURE");
	}, (await snapshot()).active.project);
	await writeFile(join(secondProject, "ref.md"), "PI_REFERENCE_FIXTURE");
	await submit("模型上下文验证 @ref.md");
	await page.getByText("收到项目记忆、规则和文件引用。", { exact: true }).waitFor();
	await idle();
	assert.equal(await page.locator(".cl-msg-user").filter({ hasText: "PI_REFERENCE_FIXTURE" }).count(), 0);
	await writeFile(join(secondProject, "ref.md"), "UPDATED_CONTENT_NOT_NEEDED");
	await submit("文件引用续问验证");
	await page.getByText("仍能看到前一轮的文件引用。", { exact: true }).waitFor();
	await idle();
	checks.push("approved rules and private memory load once; referenced file snapshots survive follow-up without cluttering the user bubble");

	await page.getByRole("button", { name: "终端", exact: true }).click();
	await page.getByRole("button", { name: "Pi 扩展", exact: true }).click();
	await page.getByRole("button", { name: "列出用户扩展包", exact: true }).click();
	await page.getByLabel("交互终端画面", { exact: true }).waitFor();
	await until(async () => await page.evaluate(async (id) => {
		const installed = (await window.pi.terminals.list(id)).find((item) => item.label === "Pi 扩展");
		return installed?.status === "exited" && installed.exitCode === 0;
	}, secondSession.id), "the bundled Pi package CLI");
	checks.push("bundled Pi CLI and interactive terminal");

	// Verify live SubagentPanel, sidebar (+N) folding, SubagentTranscriptView and SubagentApprovals bubbling
	await page.locator(".cl-conv").filter({ hasText: originalSession.title }).first().click();
	await ready();
	await page.evaluate(
		(proj) => window.pi.permissions.upsert({ id: "e2e-allow-agent", scope: "project", project: proj, action: "allow", tool: "Agent" }),
		originalSession.project,
	);
	const sidebarParentId = (await snapshot()).active.id;
	await submit("子Agent审批面板验证");
	await page.getByRole("region", { name: "子 Agent 面板", exact: true }).waitFor();
	await page.locator(".cc-subagent-row").filter({ hasText: "E2E 子审批" }).waitFor();
	await page.getByRole("button", { name: "展开 1 个子 Agent 会话", exact: true }).waitFor();
	const childApproval = page.getByRole("region", { name: /子 Agent ‹E2E 子审批›.*允许写入文件？/ });
	const reviewChild = page.getByRole("button", { name: "查看子 Agent 审批 (1)", exact: true });
	await input.focus();
	await reviewChild.waitFor();
	assert.equal(await page.getByRole("dialog", { name: /允许写入文件？/ }).count(), 0);
	assert.ok(await input.evaluate((element) => document.activeElement === element));
	await reviewChild.click();
	await childApproval.getByText("should be denied", { exact: true }).waitFor();
	await page.getByRole("button", { name: "稍后处理", exact: true }).click();
	await reviewChild.waitFor();
	await page.locator(".cc-subagent-row").filter({ hasText: "E2E 子审批" }).click();
	await page.getByRole("button", { name: "返回主会话", exact: true }).waitFor();
	await childApproval.getByText("should be denied", { exact: true }).waitFor();
	const childDecision = page.locator(".cc-subagent-view .cl-tool-group.waiting");
	await childDecision.locator(".cc-tool-group-head").click();
	await childDecision.locator(".cc-tool-awaiting").waitFor();
	assert.doesNotMatch(await childDecision.innerText(), /正在写入|已运行/);
	await page.getByRole("button", { name: "返回主会话", exact: true }).click();
	await reviewChild.click();
	await childApproval.getByRole("button", { name: "拒绝", exact: true }).click();
	await until(async () => {
		const list = await page.evaluate(() => window.pi.tasks.list());
		const sub = list.find((t) => t.title === "E2E 子审批");
		return sub && sub.status === "completed";
	}, "bubbled child approval completion");
	await idle();
	await page.evaluate(() => window.pi.permissions.remove("e2e-allow-agent"));
	const parentRow = page.locator(`[data-conv-id=${JSON.stringify(sidebarParentId)}]`);
	await historyOptions.click();
	await page.locator(".cl-side-history").getByRole("button", { name: "多选", exact: true }).click();
	assert.ok(await parentRow.isDisabled(), "keep parents with subagents out of bulk deletion");
	await page.locator(".cl-side-history").getByRole("button", { name: "取消", exact: true }).click();
	const childFold = parentRow.locator("..").getByRole("button", { name: /子 Agent 会话/ });
	if (await childFold.getAttribute("aria-expanded") !== "true") await childFold.click();
	const childListId = await childFold.getAttribute("aria-controls");
	assert.ok(childListId, "The child fold button identifies its owned list");
	const childRow = page.locator(`[id=${JSON.stringify(childListId)}]`).locator(".cl-conv-child");
	await childRow.click();
	await until(async () => (await snapshot()).active?.parentConversationId === sidebarParentId, "switch to the child from the sidebar");
	const activeChildId = (await snapshot()).active.id;
	await childFold.click();
	assert.equal(await childFold.getAttribute("aria-expanded"), "false", "A selected child does not override the user's collapse");
	await childRow.waitFor({ state: "hidden" });
	assert.equal((await snapshot()).active.id, activeChildId);
	await parentRow.click();
	await until(async () => (await snapshot()).active?.id === sidebarParentId, "return from the collapsed child to its parent");
	checks.push("SubagentPanel, sidebar (+N) folding, SubagentTranscriptView and SubagentApprovals E2E UI");

	// P8 UI & Electron utilityProcess Workflow E2E check
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await page.getByText("Agent 与自动化", { exact: true }).click();
	assert.equal(await page.getByRole("checkbox", { name: "启用定时唤醒与 /loop 自动任务", exact: true }).isChecked(), true);
	await page.getByText(/会自动消耗额度/).waitFor();
	assert.equal(await page.getByRole("checkbox", { name: "实验性 Agent Teams 多成员协作", exact: true }).isChecked(), false);
	await page.getByRole("checkbox", { name: "实验性 Agent Teams 多成员协作", exact: true }).check();
	await page.getByRole("button", { name: "保存设置", exact: true }).click();
	await until(async () => (await snapshot()).settings.agentTeams === true, "agentTeams setting persisted");

	const skillsList = await page.evaluate((proj) => window.pi.skills.list(proj), originalSession.project);
	assert.ok(skillsList.some((s) => s.name === "batch" && s.scope === "bundled"));

	await page.getByRole("button", { name: /任务/ }).first().click();
	await page.getByRole("tab", { name: /任务清单/ }).waitFor();
	await page.getByRole("tab", { name: /定时唤醒/ }).waitFor();
	await page.getByRole("tab", { name: /工作流/ }).waitFor();
	await page.getByRole("tab", { name: /团队/ }).waitFor();
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();

	const activeConvId = (await snapshot()).active.id;
	await page.evaluate((cid) => window.pi.todos.create(cid, { subject: "E2E P8 Checklist", description: "Verify root todo strip" }), activeConvId);
	await page.locator(".cc-pinned-todos").waitFor();
	await page.locator(".cc-pinned-todos-head").click();
	await page.locator(".cc-pinned-todos").filter({ hasText: "E2E P8 Checklist" }).waitFor();

	const wf = await page.evaluate(
		(cid) => window.pi.workflow.start(cid, { title: "E2E Electron Workflow", script: `return await phase("calc", async () => { log("electron utilityProcess ok"); return 42; });` }),
		activeConvId,
	);
	await page.getByRole("region", { name: "工作流执行审批", exact: true }).waitFor();
	await page.getByRole("button", { name: "允许一次 (Once)", exact: true }).click();
	await until(async () => {
		const list = await page.evaluate((cid) => window.pi.workflow.list(cid), activeConvId);
		const item = list.find((w) => w.id === wf.id);
		return item && item.status === "completed" && item.result === 42;
	}, "Electron utilityProcess workflow completed via Once approval");
	checks.push("P8 settings notices, bundled /batch skill, TasksDrawer tabs, pinned Todo*, and Electron utilityProcess workflow approval E2E UI");


	const newChat = async () => {
		const previousId = (await snapshot()).active.id;
		await page.getByRole("button", { name: "新建会话", exact: true }).first().click();
		await until(async () => (await snapshot()).active.id !== previousId, "new conversation");
		await ready();
	};
	const attachmentInput = page.getByLabel("选择附件", { exact: true });
	const picture = page.getByRole("button", { name: "移除附件 regression.png", exact: true });
	const attachPicture = async () => {
		await attachmentInput.setInputFiles({
			name: "regression.png",
			mimeType: "image/png",
			buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64"),
		});
		await picture.waitFor();
	};
	const queue = page.getByRole("region", { name: "排队的指令", exact: true });
	const startStream = async () => {
		await submit("停止生成验证");
		await page.locator(".cl-transcript").getByText(/^流式恢复验证：/).first().waitFor();
	};
	const queuedUserMessage = (messages, text) => messages.find(
		(message) => message.role === "user" && message.content.some((part) => part.type === "text" && part.text === text),
	);
	for (const withImage of [false, true]) {
		await newChat();
		await startStream();
		const text = withImage ? "带图的立即发送回归检查" : "纯文本立即发送回归检查";
		const timing = selectControl("补充指令发送时机");
		assert.equal((await timing.textContent()).trim(), "下一工具步骤");
		if (withImage) {
			await timing.press("Enter");
			await timing.press("ArrowDown");
			const activeId = await timing.getAttribute("aria-activedescendant");
			const followUpOption = page.getByRole("option", { name: /本轮结束后/ });
			assert.equal(activeId, await followUpOption.getAttribute("id"));
			const response = page.locator(".cl-transcript").getByText(/^流式恢复验证：/).first();
			const length = (await response.textContent()).length;
			await until(async () => (await response.textContent()).length > length + 5, "new streaming output");
			assert.equal(await timing.getAttribute("aria-activedescendant"), activeId);
			await timing.press("Space");
		}
		await input.fill(text);
		if (withImage) await attachPicture();
		await input.press("Enter");
		await queue.waitFor();
		await queue.getByText(withImage ? "本轮结束后" : "下一工具步骤", { exact: true }).waitFor();
		await queue.getByRole("button", { name: "停止并发送队列", exact: true }).click();
		await until(async () => Boolean(queuedUserMessage((await snapshot()).messages, text)), text);
		await idle();
		const userMessage = queuedUserMessage((await snapshot()).messages, text);
		assert.equal(userMessage.content.some((part) => part.type === "image"), withImage);
	}
	await newChat();
	await startStream();
	await input.fill("撤回时保留图片");
	await attachPicture();
	await input.press("Enter");
	await queue.waitFor();
	await input.fill("输入框里原有的草稿");
	await queue.getByRole("button", { name: "撤回到输入框", exact: true }).click();
	await picture.waitFor();
	assert.equal(await input.inputValue(), "撤回时保留图片\n\n输入框里原有的草稿");
	await page.getByRole("button", { name: "停止任务", exact: true }).click();
	await idle();
	checks.push("send queued text and images immediately, and withdraw into an existing draft");

	await newChat();
	await startStream();
	const previousBounds = await application.evaluate(({ BrowserWindow }) => {
		const win = BrowserWindow.getAllWindows()[0];
		const bounds = win.getBounds();
		win.setBounds({ width: 960, height: 650 });
		return bounds;
	});
	const queueConversation = (await snapshot()).active.id;
	for (let index = 1; index <= 10; index++) {
		const result = await page.evaluate(({ id, text }) =>
			window.pi.sendPrompt(id, { text, attachments: [] }, "followUp"), {
			id: queueConversation,
			text: [`第 ${index} 条补充指令`, "检查测试用例和结果", "记录输入输出和耗时", "保留本地结果"].join("\n"),
		});
		assert.equal(result.disposition, "queued");
	}
	const queueList = queue.getByRole("group", { name: "指令列表", exact: true });
	const stopTask = page.getByRole("button", { name: "停止任务", exact: true });
	await until(async () => await queueList.locator(".cc-queue-item").count() === 10, "all queued instructions");
	await queueList.getByRole("button", { name: "上移第 2 条指令", exact: true }).click();
	await until(async () => (await snapshot()).queuedMessages?.[0]?.startsWith("第 2 条补充指令"), "moving one queued draft");
	await queueList.getByRole("button", { name: "编辑第 1 条指令", exact: true }).click();
	const editing = queueList.getByRole("textbox", { name: "修改第 1 条指令", exact: true });
	assert.match(await editing.inputValue(), /^第 2 条补充指令/);
	await editing.fill("修改后只撤回这一条");
	await queueList.getByRole("button", { name: "保存指令" }).click();
	await queueList.getByText("修改后只撤回这一条", { exact: true }).waitFor();
	await queueList.getByRole("button", { name: "撤回第 1 条指令", exact: true }).click();
	await until(async () => (await input.inputValue()) === "修改后只撤回这一条", "single withdrawal");
	const rest = (await snapshot()).queuedMessages;
	assert.equal(rest.length, 9);
	assert.match(rest[0], /^第 1 条补充指令/);
	assert.match(rest[1], /^第 3 条补充指令/);
	checks.push("reorder, edit and withdraw a single queued instruction while keeping every other item in order");
	assert.ok(await queueList.evaluate((list) => list.scrollHeight > list.clientHeight));
	await queueList.focus();
	await queueList.press("End");
	await until(() => queueList.evaluate((list) => list.scrollTop > 0), "keyboard scrolling in the queue");
	for (const control of [input, stopTask, queue.getByRole("button", { name: "停止并发送队列", exact: true })]) {
		assert.ok(await control.evaluate((element) => {
			const { top, bottom } = element.getBoundingClientRect();
			return top >= 0 && bottom <= window.innerHeight;
		}));
	}
	await queue.getByRole("button", { name: "撤回到输入框", exact: true }).click();
	await queue.waitFor({ state: "hidden" });
	await stopTask.click();
	await idle();
	await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), previousBounds);
	checks.push("long queues scroll by keyboard while the narrow-window composer and stop actions stay visible");

	await newChat();
	await submit("检查本轮代码基线");
	await idle();
	const review = page.getByRole("button", { name: "质量鉴定", exact: true });
	await review.waitFor({ state: "hidden" });
	const externalEdit = join(project, "src/grail-review-readiness-fixture.txt");
	await writeFile(externalEdit, "External editor change\n");
	await review.waitFor({ state: "visible" });
	assert.equal(await review.isEnabled(), false, "an undecided project cannot execute review scripts");
	assert.equal((await page.evaluate(id => window.pi.grail.state(id), (await snapshot()).active.id)).readiness, "needs-trust");
	await page.locator(".cc-grail-bar").getByRole("button", { name: "项目信任" }).click();
	await page.getByRole("dialog", { name: "项目配置与信任" }).getByRole("button", { name: "信任并加载" }).click();
	await until(() => review.isEnabled(), "quality review becomes available after trust and an external edit");
	await page.getByRole("button", { name: "设置", exact: true }).click();
	await page.getByText("模型路由与评审", { exact: true }).click();
	await grailOptIn.uncheck();
	await page.getByRole("button", { name: "保存设置", exact: true }).click();
	await until(async () => (await snapshot()).settings.grailEnabled === false, "quality opt-out");
	await review.waitFor({ state: "hidden" });
	await rm(externalEdit);
	await review.waitFor({ state: "hidden" });
	checks.push("quality review requires explicit trust and updates when external edits appear and return to the baseline");

	await newChat();
	await submit("持久草稿会话");
	await idle();
	await input.fill("重启后保留的草稿");
	await attachPicture();
	await newChat();
	assert.equal(await input.inputValue(), "");
	assert.equal(await picture.count(), 0);
	await page.locator(".cl-conv").filter({ hasText: "持久草稿会话" }).click();
	await picture.waitFor();
	assert.equal(await input.inputValue(), "重启后保留的草稿");
	await page.reload();
	await ready();
	await picture.waitFor();
	assert.equal(await input.inputValue(), "重启后保留的草稿");
	await restartClient();
	await page.getByRole("button", { name: "移除附件 regression.png", exact: true }).waitFor();
	const recoveredInput = page.getByRole("textbox", { name: "输入任务", exact: true });
	assert.equal(await recoveredInput.inputValue(), "重启后保留的草稿");
	await page.getByRole("button", { name: "移除附件 regression.png", exact: true }).click();
	await recoveredInput.fill("");
	await recoveredInput.press("ArrowUp");
	assert.equal(await recoveredInput.inputValue(), "持久草稿会话");
	await recoveredInput.press("ArrowDown");
	assert.equal(await recoveredInput.inputValue(), "");
	checks.push("draft text and attachments are isolated per conversation and survive reload and restart");

	await page.evaluate(async (project) => {
		await window.pi.selectProject(project);
		await window.pi.newConversation();
	}, project);
	await page.reload();
	await ready();
	await page.getByRole("textbox", { name: "输入任务", exact: true }).press("ArrowUp");
	assert.equal(await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue(), "");
	checks.push("composer history comes from its own persisted conversation after restart");
	const oversized = join(project, "checkpoint-oversized.bin");
	await writeFile(oversized, "");
	await truncate(oversized, 65 * 1024 * 1024);
	const permissions = selectControl("权限模式");
	for (const [mode, text] of [["read", "有大文件时的只读提问"], ["ask", "有大文件时的普通提问"]]) {
		await selectValue(permissions, mode);
		await until(async () => permissionOf(await snapshot()) === mode && !(await permissions.isDisabled()), mode);
		await submit(text);
		await until(async () => Boolean(queuedUserMessage((await snapshot()).messages, text)), text);
		await idle();
	}
	const checkpointList = await page.evaluate(() => window.pi.git.list());
	assert.equal(checkpointList.length, 1);
	assert.equal(checkpointList[0].excludedFiles, 1);
	await rm(oversized);
	checks.push("read-only prompts bypass snapshots and writable prompts skip oversized files");

	// A real shell invokes this fixture only. It cannot reach a Kaggle account or the network.
	await mkdir(join(project, ".venv/bin"), { recursive: true });
	const kaggleLog = join(project, "fake-kaggle.log");
	await writeFile(join(project, ".venv/bin/kaggle"), '#!/bin/sh\nprintf "%s\\n" "$2" >> fake-kaggle.log\nprintf "%s\\n" QUEUED\n', { mode: 0o755 });
	const setPermissionMode = async (mode) => {
		const requiresConfirmation = mode === "auto" && permissionOf(await snapshot()) !== "auto";
		await selectValue(permissions, mode);
		if (requiresConfirmation)
			await page.getByRole("dialog", { name: "为当前会话启用「全部放行」？" }).getByRole("button", { name: "启用全部放行" }).click();
		await until(async () => permissionOf(await snapshot()) === mode && !(await permissions.isDisabled()), mode);
	};
	await newChat();
	await setPermissionMode("auto");
	const autoConversationId = (await snapshot()).active.id;
	await submit("为啥要排队，现在在跑什么");
	await page.getByText("演示队列状态查询结束。", { exact: true }).waitFor();
	await idle();
	const queried = (await snapshot()).messages.filter((message) => message.role === "toolResult");
	assert.deepEqual(queried.map((message) => message.isError), [false, true, true]);
	assert.equal(await readFile(kaggleLog, "utf8"), "status\n");
	await submit("现在怎么样了");
	await page.getByText("演示比赛状态查询结束。", { exact: true }).waitFor();
	await idle();
	const submissions = (await snapshot()).messages.filter((message) => message.role === "toolResult").slice(-2);
	assert.deepEqual(submissions.map((message) => message.isError), [false, true]);
	assert.equal(await readFile(kaggleLog, "utf8"), "status\nsubmissions\n");
	const remoteApproval = page.getByRole("region", { name: /远端写入/ });
	await submit("请删除演示云端作业");
	await page.getByText("演示远端操作结束。", { exact: true }).waitFor();
	await idle();
	assert.equal(await remoteApproval.count(), 0);
	assert.equal(await readFile(kaggleLog, "utf8"), "status\nsubmissions\ndelete\n");

	await newChat();
	assert.equal(permissionOf(await snapshot()), "ask");
	assert.equal((await snapshot()).conversations.find((item) => item.id === autoConversationId)?.permissionMode, "auto");
	await submit("请删除演示云端作业");
	await remoteApproval.waitFor();
	assert.equal(await remoteApproval.getByRole("button", { name: /长期授权|始终允许/ }).count(), 0);
	assert.equal(await readFile(kaggleLog, "utf8"), "status\nsubmissions\ndelete\n");
	await remoteApproval.getByRole("button", { name: "仅本次执行", exact: true }).click();
	await page.getByText("演示远端操作结束。", { exact: true }).waitFor();
	await idle();
	assert.equal(await readFile(kaggleLog, "utf8"), "status\nsubmissions\ndelete\ndelete\n");
	checks.push("status-only requests cannot mutate the remote queue; explicit writes follow auto and manual approval modes");

	await openMore("工具与权限");
	await page.getByRole("tab", { name: /权限规则/ }).click();
	const localComputeGuard = page.getByRole("checkbox", { name: "拦截已识别的本机推理与评测命令（此项目）" });
	await localComputeGuard.click();
	await until(() => localComputeGuard.isChecked(), "local compute preference applied");
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();
	const localComputeMarker = join(project, "local-compute-ran");
	await writeFile(join(project, "llama-server"), '#!/bin/sh\ntouch local-compute-ran\n', { mode: 0o755 });
	await assert.rejects(page.evaluate(() => window.pi.command({ type: "bash", command: "./llama-server" })), /禁止启动本机推理/);
	await assert.rejects(access(localComputeMarker));
	await page.getByRole("button", { name: "后台任务与 Worktree", exact: true }).click();
	const remoteDrawer = page.getByRole("dialog", { name: "后台任务、子 Agent 与 Worktree (/tasks)", exact: true });
	await remoteDrawer.getByRole("tab", { name: /远端任务/ }).click();
	await remoteDrawer.getByLabel("检查 Notebook 配置").setInputFiles({
		name: "kernel-metadata.json", mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify({ id: "fixture/notebook-demo", code_file: "eval.ipynb", enable_gpu: "true", enable_internet: "false" })),
	});
	await remoteDrawer.getByText(/未指定加速器型号/).waitFor();
	await remoteDrawer.getByRole("button", { name: "关闭预检结果", exact: true }).click();
	await remoteDrawer.getByRole("button", { name: "添加跟踪", exact: true }).click();
	await remoteDrawer.getByLabel("Notebook 标识").fill("fixture/notebook-demo");
	await remoteDrawer.getByLabel("版本号").fill("3");
	await remoteDrawer.getByRole("button", { name: "开始跟踪", exact: true }).click();
	await remoteDrawer.getByText("fixture/notebook-demo · v3", { exact: true }).waitFor();
	await remoteDrawer.getByText("尚未确认", { exact: true }).waitFor();
	if (contestScreenshots) {
		await mkdir(contestScreenshots, { recursive: true });
		await page.screenshot({ path: join(contestScreenshots, "remote-job-tracking.png") });
	}
	await remoteDrawer.getByRole("button", { name: "移除跟踪", exact: true }).click();
	await remoteDrawer.getByText("此会话暂无远端任务。", { exact: true }).waitFor();
	await remoteDrawer.getByRole("button", { name: "关闭对话框", exact: true }).click();
	await openMore("工具与权限");
	await page.getByRole("tab", { name: /权限规则/ }).click();
	await localComputeGuard.click();
	await until(async () => !(await localComputeGuard.isChecked()), "local compute preference restored");
	await page.getByRole("button", { name: "关闭对话框", exact: true }).click();
	checks.push("project local compute gate and offline remote-job tracking are available through the desktop UI");

	await newChat();
	await setPermissionMode("auto");
	const listShells = () => page.evaluate(async () => window.pi.monitors.list((await window.pi.snapshot()).active.id));
	await submit("验证长等待的后台状态");
	await page.getByText("已读取后台状态，前台可继续。", { exact: true }).waitFor();
	await idle();
	const delayedCheck = (await listShells()).find(shell => shell.description === "长等待回归");
	assert.equal(delayedCheck?.status, "running");
	await page.getByRole("button", { name: "停止本轮后台命令", exact: true }).click();
	await until(async () => (await listShells()).find(shell => shell.id === delayedCheck.id)?.status === "stopped", "stopped delayed check");
	checks.push("a long sleep releases the composer and the model can read just its status and cursor");
	const olderPidPath = join(project, "previous-shell.pid");
	const latestPidPath = join(project, "current-shell.pid");
	await submit("登记旧的本机后台命令");
	await page.getByText("演示旧轮后台命令已登记。", { exact: true }).waitFor();
	await idle();
	const older = (await listShells()).find((shell) => shell.description === "演示旧轮后台命令");
	assert.ok(older?.ownerRunId);
	await submit("登记本轮本机后台命令");
	await page.getByText("演示本轮后台命令已登记。", { exact: true }).waitFor();
	await idle();
	const latest = (await listShells()).find((shell) => shell.description === "演示本轮后台命令");
	assert.ok(latest?.ownerRunId && latest.ownerRunId !== older.ownerRunId);
	await assert.rejects(page.evaluate(async (runId) => window.pi.tasks.stopCurrentTurn((await window.pi.snapshot()).active.id, runId), older.ownerRunId));
	await until(() => Promise.all([access(olderPidPath), access(latestPidPath)]).then(() => true, () => false), "both demo background processes started");
	const olderPid = Number(await readFile(olderPidPath, "utf8"));
	const latestPid = Number(await readFile(latestPidPath, "utf8"));
	assert.ok(olderPid > 1 && latestPid > 1 && olderPid !== latestPid);
	await page.reload();
	await ready();
	await page.getByRole("button", { name: "停止本轮后台命令", exact: true }).click();
	await until(async () => (await listShells()).find((shell) => shell.id === latest.id)?.status === "stopped", "current background job stops");
	await until(() => {
		try { process.kill(latestPid, 0); return false; }
		catch (error) { if (error.code === "ESRCH") return true; throw error; }
	}, "current process exits");
	assert.equal((await listShells()).find((shell) => shell.id === older.id)?.status, "running");
	process.kill(olderPid, 0);
	await page.getByRole("button", { name: "后台任务与 Worktree", exact: true }).click();
	const drawer = page.getByRole("dialog", { name: "后台任务、子 Agent 与 Worktree (/tasks)", exact: true });
	await drawer.getByRole("button", { name: "停止全部后台任务", exact: true }).waitFor();
	await drawer.locator(".cc-tool-ctrl-row").filter({ hasText: "演示本轮后台命令" })
		.getByText("已停止", { exact: true }).waitFor();
	await drawer.getByRole("button", { name: "关闭对话框", exact: true }).click();
	await page.evaluate((id) => window.pi.monitors.stop(id), older.id);
	checks.push("stop remains available after the reply and reload, rejects another run ID, and exits only the current process");

	await newChat();
	await setPermissionMode("auto");
	await writeFile(join(project, "test/background-check.test.mjs"), [
		'import { access } from "node:fs/promises";',
		'import { test } from "node:test";',
		'import { setTimeout as wait } from "node:timers/promises";',
		'test("waits for the test driver", async () => {',
		'  while (!(await access("release-check.flag").then(() => true, () => false))) await wait(25);',
		'});',
	].join("\n"));
	await submit("验证后台检查的退出结果");
	await page.getByText("后台检查已登记，等待退出结果。", { exact: true }).waitFor();
	const evidence = page.locator(".cc-turn-checks").filter({ hasText: "node --test test/background-check.test.mjs" });
	await evidence.locator("summary").click();
	await evidence.getByText("等待后台退出结果", { exact: true }).waitFor();
	assert.equal(await evidence.getByText("通过 · 退出码 0", { exact: true }).count(), 0);
	await writeFile(join(project, "release-check.flag"), "go\n");
	await evidence.getByText("通过 · 退出码 0", { exact: true }).waitFor();
	await idle();
	checks.push("background verification stays pending until the same real shell exits successfully");

	// Rigor mode off: an unverified edit ends as before. On: the completion gate sends it back once.
	await newChat();
	await setPermissionMode("auto");
	await submit("严谨模式验收验证");
	await page.getByText("已完成。", { exact: true }).last().waitFor();
	await idle();
	assert.equal(await page.locator(".cc-rigor-gate").count(), 0, "Rigor gate must stay silent while the setting is off");
	await page.evaluate(async () => {
		const { settings } = await window.pi.snapshot();
		await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme, rigorEnabled: true });
	});
	await newChat();
	await setPermissionMode("auto");
	await submit("严谨模式验收验证");
	const gate = page.locator(".cc-rigor-gate");
	await gate.waitFor();
	assert.match(await gate.innerText(), /没有运行任何验证命令/);
	await page.getByText("已写入并验证：", { exact: false }).last().waitFor();
	await idle();
	assert.equal(await gate.count(), 1, "One verification pass satisfies the gate");
	await page.evaluate(async () => {
		const { settings } = await window.pi.snapshot();
		await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme, rigorEnabled: false });
	});
	checks.push("rigor mode gate sends an unverified edit back for one check only when enabled");

	await newChat();
	await setPermissionMode("auto");
	await submit("验证运行中工具折叠和 Markdown 表格");
	const liveTool = page.locator(".cl-tool.running > .cc-tool-row").filter({ hasText: /等待工具折叠验证|release-tool-card/ });
	await liveTool.waitFor();
	const activeSteps = page.locator(".cl-tool-group.running > .cc-tool-group-head").filter({ hasText: "正在运行命令" });
	await activeSteps.waitFor();
	assert.equal(await activeSteps.getAttribute("aria-description"), "第 1 步");
	assert.equal(await liveTool.getAttribute("aria-expanded"), "true");
	await liveTool.click();
	assert.equal(await liveTool.getAttribute("aria-expanded"), "false");
	await liveTool.click();
	assert.equal(await liveTool.getAttribute("aria-expanded"), "true");
	await liveTool.click();
	await activeSteps.click();
	await writeFile(join(project, "release-tool-card.flag"), "go\n");
	await idle();
	const settledSteps = page.locator(".cc-tool-group-head").filter({ hasText: "等待工具折叠验证" });
	assert.equal(await settledSteps.getAttribute("aria-expanded"), "true", "the expanded steps survive the next assistant message");
	assert.match(await settledSteps.getAttribute("aria-description"), /秒$/);
	await settledSteps.click();
	checks.push("active tool steps become timed summaries, preserve expansion and expose keyboard-accessible command output");
	const wideTable = page.locator(".cl-scroll").getByRole("table").filter({ hasText: "本地命令" });
	await wideTable.waitFor();
	assert.equal(await wideTable.getByRole("columnheader").count(), 28);
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	let tableGeometry;
	await until(async () => {
		tableGeometry = await wideTable.evaluate((table) => {
			const scroller = table.parentElement;
			const transcript = table.closest(".cl-scroll");
			if (!table.isConnected || !scroller || !transcript) return null;
			const previous = scroller.scrollLeft;
			scroller.scrollLeft = 32;
			const metrics = {
				tableOffset: scroller.scrollLeft,
				tableContentWidth: scroller.scrollWidth,
				tableViewportWidth: scroller.clientWidth,
				transcriptContentWidth: transcript.scrollWidth,
				transcriptViewportWidth: transcript.clientWidth,
			};
			scroller.scrollLeft = previous;
			return metrics;
		});
		return tableGeometry !== null;
	}, "wide table mounted within the transcript");
	assert.ok(tableGeometry.tableOffset > 0 &&
		tableGeometry.transcriptContentWidth <= tableGeometry.transcriptViewportWidth + 1,
		`Wide tables should scroll without spreading the conversation. ${JSON.stringify(tableGeometry)}`);
	checks.push("running command cards collapse and wide GFM tables scroll independently");

	const sidebarWindow = await application.browserWindow(page);
	const sidebarWindowSize = await sidebarWindow.evaluate((win) => win.getSize());
	await sidebarWindow.evaluate((win) => win.setSize(1024, 620));
	await page.waitForFunction(() => window.innerWidth === 1024 && window.innerHeight === 620);
	const sidebar = page.getByRole("complementary", { name: "项目与会话", exact: true });
	const workspaceFold = sidebar.getByRole("button", { name: "工作目录", exact: true });
	const workspaceExpanded = await workspaceFold.getAttribute("aria-expanded");
	assert.ok(workspaceExpanded === "true" || workspaceExpanded === "false");
	await workspaceFold.click();
	assert.notEqual(await workspaceFold.getAttribute("aria-expanded"), workspaceExpanded);
	await workspaceFold.click();
	const finishedTasks = sidebar.getByRole("button", { name: /^最近结束/ });
	assert.equal(await finishedTasks.count(), 0, "completed chats stay in history, not a second sidebar section");
	const activeTitle = (await snapshot()).active.title;
	const menuTrigger = sidebar.getByRole("button", { name: `会话操作：${activeTitle}`, exact: true });
	await sidebar.locator(".cl-conv[aria-current='page']").hover();
	await menuTrigger.click();
	const sessionMenu = page.getByRole("menu", { name: `会话「${activeTitle}」操作`, exact: true });
	await sessionMenu.getByRole("menuitem", { name: "重命名", exact: true }).waitFor();
	await page.keyboard.press("Escape");
	await sessionMenu.waitFor({ state: "hidden" });
	await until(() => menuTrigger.evaluate((trigger) => trigger === document.activeElement), "restore focus to the session menu trigger");

	const sidebarScroll = sidebar.locator(".cl-side-scroll");
	const previousOffset = await sidebarScroll.evaluate(async (element) => {
		element.scrollTop = element.scrollHeight - element.clientHeight;
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		return element.scrollTop;
	});
	assert.ok(previousOffset > 0, "The sidebar fixture needs an overflowing conversation list");
	await sidebar.getByRole("button", { name: "收起侧栏", exact: true }).click();
	await page.locator(".cc-sidebar-track").waitFor({ state: "detached" });
	await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
	await until(() => sidebarScroll.evaluate((element, offset) =>
		Math.abs(element.scrollTop - offset) <= 1, previousOffset), "restore the sidebar list scroll position");
	assert.equal(await finishedTasks.count(), 0);
	await sidebarWindow.evaluate((win) => win.setSize(950, 620));
	await page.waitForFunction(() => window.innerWidth === 950);
	await page.waitForFunction(() => {
		const title = document.querySelector(".cl-side-title");
		return title && title.scrollWidth <= title.clientWidth;
	});
	await sidebarWindow.evaluate((win, size) => win.setSize(...size), sidebarWindowSize);
	await sidebarWindow.dispose();
	checks.push("sidebar disclosures, discoverable session menu and scroll restoration after collapse");

	const statusAccordion = page.locator(".cc-conversation-status summary");
	const sideQuestion = page.locator(".cc-btw-card");
	const sideAnswer = sideQuestion.getByText(/^本地侧问回复。/);
	const sideLoading = sideQuestion.getByText("正在独立思考…", { exact: true });
	const recordedCalls = () => page.evaluate(async () => (await window.pi.usageStats()).totals.messages);
	const waitForSideCalls = async (count) => {
		await until(async () => await recordedCalls() >= count, "side question usage recorded");
		await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	};
	const beforeSwitch = await recordedCalls();
	await submit("/btw 验证侧问面板跨会话");
	await sideLoading.waitFor();
	await newChat();
	await sideQuestion.waitFor({ state: "detached" });
	await waitForSideCalls(beforeSwitch + 1);
	assert.equal(await sideQuestion.count(), 0, "the first conversation's pending answer cannot appear in the second");
	const sideHud = page.locator(".cc-status-hud-trigger");
	assert.doesNotMatch(await sideHud.innerText(), /\$0\.0012/, "costs from another session must not appear");
	await setPermissionMode("auto");
	await submit("/btw 验证侧问面板一");
	await sideAnswer.waitFor();
	await sideHud.filter({ hasText: "$0.0012" }).click();
	await page.getByRole("region", { name: "会话遥测明细", exact: true }).getByText(/侧问 \$0\.001230/).waitFor();
	await page.keyboard.press("Escape");
	await submit("/cost");
	await page.getByText(/会话统计.*总计 450 tokens.*\$0\.001230/).waitFor({ timeout: 5000 });
	assert.equal((await snapshot()).messages.length, 0, "/cost should not send a prompt or store a side question in chat");
	checks.push("/cost in a side-only session matches the current session's token and dollar totals");
	checks.push("/btw charges update the originating session's status line and cost breakdown without a reload");
	await statusAccordion.click();
	assert.equal(await statusAccordion.getAttribute("aria-expanded"), "false");
	await submit("/btw 验证侧问面板二");
	await sideQuestion.getByText("/btw 验证侧问面板二", { exact: true }).waitFor();
	assert.equal(await statusAccordion.getAttribute("aria-expanded"), "true");
	await statusAccordion.click();
	await sideAnswer.waitFor({ state: "attached" });
	assert.equal(await statusAccordion.getAttribute("aria-expanded"), "false");
	await statusAccordion.click();
	await sideQuestion.getByRole("button", { name: "关闭", exact: true }).click();
	checks.push("/btw opens a collapsed conversation activity disclosure and respects manual collapse after submission");

	const beforeClose = await recordedCalls();
	await submit("/btw 验证侧问面板关闭");
	await sideLoading.waitFor();
	await sideQuestion.getByRole("button", { name: "关闭", exact: true }).click();
	await waitForSideCalls(beforeClose + 1);
	assert.equal(await sideQuestion.count(), 0, "closing a pending side question cannot be undone by its answer");
	await submit("/btw 验证侧问无正文截断");
	await sideQuestion.getByRole("status").filter({ hasText: "已达到输出上限，尚未生成正文。" }).waitFor();
	assert.doesNotMatch(await sideQuestion.innerText(), /本地推理内容/);
	const beforeRepeat = await recordedCalls();
	await submit("/btw 验证侧问面板稍后返回");
	await sideLoading.waitFor();
	await submit("/btw 验证侧问部分正文截断");
	await sideQuestion.getByText("已返回的正文片段", { exact: true }).waitFor();
	await waitForSideCalls(beforeRepeat + 2);
	assert.equal(await sideQuestion.getByRole("status").innerText(), "已达到输出上限，回复不完整。");
	assert.equal(await sideAnswer.count(), 0, "the earlier response cannot overwrite the latest answer");
	await sideQuestion.getByRole("button", { name: "关闭", exact: true }).click();
	checks.push("/btw isolates each conversation, ignores closed or superseded requests and explains both kinds of truncation");

	const imagePath = join(project, "timeline-image.png");
	await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64"));
	await writeFile(join(project, "timeline-write.txt"), "old row one\nold row two\nold row three\nold row four\n");
	await page.getByLabel("选择附件", { exact: true }).setInputFiles(imagePath);
	await submit("验证时间线增删行");
	await page.getByText("时间线验证已完成。", { exact: true }).waitFor();
	await idle();
	const timelineMessages = (await snapshot()).messages;
	assert.deepEqual(timelineMessages.filter((message) => message.role === "toolResult").map((message) => message.isError),
		[false, false, false, false, false]);
	const writeSpotlight = page.locator(".cc-edit-spotlight-row").filter({ hasText: "timeline-write.txt" });
	await writeSpotlight.getByText("已写入", { exact: true }).waitFor();
	await writeSpotlight.getByText("3 行", { exact: true }).waitFor();
	assert.equal(await writeSpotlight.locator(".cc-tool-diff-stat").count(), 0);
	const updateSpotlights = page.locator(".cc-edit-spotlight-row").filter({ hasText: "已更新" });
	const exactSpotlight = updateSpotlights.filter({ has: page.getByText("+1", { exact: true }) });
	await exactSpotlight.getByText("-1", { exact: true }).waitFor();
	if (await exactSpotlight.getAttribute("aria-expanded") !== "true") await exactSpotlight.click();
	await exactSpotlight.locator("..").locator(".cc-diff-add .tok-keyword").getByText("const", { exact: true }).waitFor();
	const broadSpotlight = updateSpotlights.filter({ hasText: "差异预览" });
	assert.equal(await broadSpotlight.locator(".cc-tool-diff-stat").count(), 0);
	assert.equal(await broadSpotlight.getAttribute("aria-expanded"), "false");
	await broadSpotlight.click();
	const broadDiff = broadSpotlight.locator("..");
	await broadDiff.getByText("改动前（未逐行对比）", { exact: true }).waitFor();
	await broadDiff.getByText("改动后（未逐行对比）", { exact: true }).waitFor();
	assert.equal(await broadDiff.locator(".cc-diff-add, .cc-diff-del").count(), 0);
	checks.push("transcript write counts and exact or bounded edit previews describe actual line changes");

	const currentComposer = page.getByRole("textbox", { name: "输入任务", exact: true });
	await currentComposer.fill("图片预览期间保留这份草稿");
	const checkPreview = async (thumbnail) => {
		await thumbnail.focus();
		await page.keyboard.press("Enter");
		const dialog = page.locator("dialog.cc-image-preview-modal[open]");
		await dialog.waitFor();
		const close = dialog.getByRole("button", { name: "关闭对话框", exact: true });
		assert.ok(await close.evaluate((button) => button === document.activeElement));
		await page.evaluate(() => document.querySelector('textarea[aria-label="输入任务"]').focus());
		assert.ok(await close.evaluate((button) => button === document.activeElement));
		for (let i = 0; i < 3; i++) {
			await page.keyboard.press("Tab");
			assert.ok(await dialog.evaluate((node) => node.contains(document.activeElement) || document.activeElement === document.body));
		}
		await page.keyboard.press("Escape");
		await dialog.waitFor({ state: "detached" });
		await until(() => thumbnail.evaluate((button) => button === document.activeElement), "restore thumbnail focus");
		assert.equal(await currentComposer.inputValue(), "图片预览期间保留这份草稿");
	};
	await checkPreview(page.getByRole("button", { name: "放大预览：用户附件预览", exact: true }));
	const timelineGroup = page.locator(".cc-tool-group-head").filter({ hasText: "编辑 4 个文件" });
	await timelineGroup.click();
	await page.locator(".cl-tool > .cc-tool-row").filter({ hasText: "timeline-image.png" }).click();
	await checkPreview(page.getByRole("button", { name: "放大预览：读取 timeline-image.png", exact: true }));
	assert.equal((await snapshot()).messages.length, timelineMessages.length);
	checks.push("user and tool image previews are keyboard-operable, keep background focus inert and restore focus");

	const prWindow = await application.browserWindow(page);
	const prInitialSize = await prWindow.evaluate((win) => win.getSize());
	await prWindow.evaluate((win) => win.setSize(980, 650));
	await page.waitForFunction(() => window.innerWidth === 980);
	await page.getByRole("button", { name: "代码修改", exact: true }).click();
	await page.getByRole("button", { name: "整个工作区", exact: true }).click();
	await page.locator(".workspace-review-git summary").click();
	await page.getByRole("button", { name: "PR 与 CI", exact: true }).click();
	await page.getByText("#123 本地演示 PR", { exact: true }).waitFor();
	const mergeMethods = selectControl("自动合并方式");
	const mergeMenu = await selectListbox(mergeMethods);
	assert.deepEqual(await mergeMenu.getByRole("option").allTextContents(), ["Squash", "Merge", "Rebase"]);
	await mergeMethods.press("Escape");
	for (const method of ["merge", "rebase"]) {
		await selectValue(mergeMethods, method);
		await page.getByRole("button", { name: "开启自动合并", exact: true }).click();
		await page.getByText(`已开启自动合并（${method}）。`, { exact: true }).waitFor();
	}
	assert.equal(await readFile(join(cliFixtures, "gh-commands"), "utf8"), "pr merge 123 --auto --merge\npr merge 123 --auto --rebase\n");
	await prWindow.evaluate((win, size) => win.setSize(...size), prInitialSize);
	await prWindow.dispose();
	checks.push("native PR merge options work in a narrow Git inspector with no CI checks");

	await page.getByRole("button", { name: "代码修改", exact: true }).click();
	await newChat();
	await submit("/goal --max-cost .02 --max-turns 1 验证目标审批费用");
	await page.getByRole("region", { name: "允许写入文件？", exact: true }).waitFor();
	await page.locator('.cc-status-item[title^="会话估算费用"]').filter({ hasText: "$0.001230" }).waitFor();
	await page.getByRole("button", { name: "拒绝", exact: true }).click();
	await until(async () => (await snapshot()).active?.goal?.status === "achieved", "goal completion");
	await idle();
	assert.equal((await snapshot()).active.title, "验证目标审批费用");
	await page.getByText("已确认拒绝写入。", { exact: true }).first().waitFor();
	assert.doesNotMatch(await page.locator(".cl-transcript").first().innerText(), /goal-achieved|目标模式已启动|请逐步推进/);
	await assert.rejects(access(join(project, "goal-denied.txt")));
	checks.push("approval reflects the settled cost and the transcript hides the goal protocol");
	await newChat();
	await submit("/goal --max-cost .01 --max-turns 1 验证目标逐笔限额");
	await until(async () => (await snapshot()).active?.goal?.status === "max_cost", "goal budget stops within a tool loop");
	await idle();
	const goalResult = await snapshot();
	assert.equal(goalResult.active.goal.spentUsd, 0.012);
	assert.equal(goalResult.active.goal.maxCostUsd, 0.01);
	// Pi may emit an empty, zero-cost aborted assistant entry after stopping a tool loop.
	// Count actual dispatches at the provider boundary independently of message rendering.
	assert.equal(await readFile(env.PI_TEST_GOAL_LOG, "utf8"), "request\n");
	const billed = goalResult.messages.filter(message => message.role === "assistant" && message.usage?.cost?.total > 0);
	assert.deepEqual(billed.map(message => message.stopReason), ["toolUse"]);
	await submit("/goal");
	await page.getByRole("status").filter({ hasText: /已达费用上限.*已用.*超过目标费用上限/ }).first().waitFor();
	checks.push("goal spend and stop reason are visible and a second model call is blocked before sending");
	await newChat();
	const fixtureReply = page.getByText("已收到补充指令，客户端与 Pi 引擎连接正常。", { exact: true });
	for (const [index, message] of ["保留上下文压缩前的早期需求。", "这条指令留在近期上下文中。"].entries()) {
		await submit(message);
		await fixtureReply.nth(index).waitFor();
		await idle();
	}
	const activeUsage = () => page.evaluate(async () => {
		const { tokens } = await window.pi.command({ type: "get_session_stats" });
		const { entries } = await window.pi.command({ type: "get_entries" });
		const receipts = entries.filter(entry => entry.type === "usage" && entry.kind === "desktop_summary");
		return {
			total: tokens.total,
			summaryTokens: receipts.reduce((sum, entry) => sum + entry.usage.totalTokens, 0),
			ids: receipts.map(entry => entry.id),
		};
	});
	const beforeCutoff = await activeUsage();
	await submit("/compact 验证摘要截断");
	const cutoffReason = "摘要达到输出上限，原有上下文已保留。";
	await page.getByRole("alert").getByText(cutoffReason, { exact: true }).waitFor();
	await idle();
	await page.getByRole("status").filter({ hasText: cutoffReason }).waitFor({ state: "hidden" });
	assert.equal(await fixtureReply.count(), 2);
	assert.equal(await page.getByText(/^上下文摘要 · 压缩前/).count(), 0);
	const beforeSummary = await activeUsage();
	assert.equal(beforeSummary.ids.length, beforeCutoff.ids.length + 1);
	assert.ok(beforeSummary.summaryTokens > beforeCutoff.summaryTokens);
	assert.equal(beforeSummary.total - beforeCutoff.total, beforeSummary.summaryTokens - beforeCutoff.summaryTokens);
	await closeError();
	checks.push("a truncated manual summary displays a single explanation, keeps history and records its receipt");
	await submit("/compact 验证压缩状态");
	await page.locator(".cc-dock-state-label").filter({ hasText: "正在压缩上下文" }).waitFor();
	const completion = page.getByRole("status").filter({ hasText: "手动压缩上下文已完成" });
	await completion.waitFor();
	assert.match(await completion.innerText(), /压缩前 [\d,]+ tokens · 压缩后约 [\d,]+ tokens/);
	await idle();
	const afterSummary = await activeUsage();
	assert.ok(afterSummary.summaryTokens > beforeSummary.summaryTokens);
	assert.equal(afterSummary.total - beforeSummary.total, afterSummary.summaryTokens - beforeSummary.summaryTokens,
		"each summary request must be counted exactly once");
	await page.getByRole("button", { name: /上下文待更新/ }).click();
	const telemetry = page.getByRole("region", { name: "会话遥测明细", exact: true });
	await telemetry.locator(".cc-telemetry-meter-row").getByText(/^待更新/).waitFor();
	assert.equal(await telemetry.locator(".cc-telemetry-bar").count(), 0);
	await page.keyboard.press("Escape");
	await completion.getByRole("button", { name: "关闭压缩提示", exact: true }).click();
	await completion.waitFor({ state: "hidden" });
	await page.reload();
	await ready();
	const summary = page.getByText(/^上下文摘要 · 压缩前/);
	const summaryCard = page.locator(".cl-tool.done").filter({ has: summary });
	await summary.click();
	assert.deepEqual(await activeUsage(), afterSummary, "summary receipts and token totals survive reload");
	await summaryCard.getByText("本地演示压缩摘要。保留了用户的原始要求、任务执行进展和下一步验证。", { exact: true }).waitFor();
	await submit("/context");
	const contextDialog = page.getByRole("dialog", { name: "项目记忆与会话状态", exact: true });
	const contextMeter = contextDialog.locator('[aria-label="上下文分段占用条"]');
	await contextDialog.getByText("上下文占用待更新", { exact: true }).waitFor();
	assert.equal(await contextMeter.count(), 0);
	await contextDialog.getByRole("button", { name: "关闭对话框", exact: true }).click();
	await submit("压缩后的下一条任务。");
	await idle();
	await page.getByRole("button", { name: /上下文 \d+%/ }).waitFor();
	await submit("/context");
	await contextMeter.waitFor();
	await contextDialog.getByRole("button", { name: "关闭对话框", exact: true }).click();
	checks.push("real SDK compaction shows progress, a completion estimate, and a persisted summary while context usage waits for the next reply");

	if (workspaceScreenshots) await mkdir(workspaceScreenshots, { recursive: true });
	await newChat();
	const originalText = "复核编辑重发原文\n\n附件 例子：\n这段仍是正文。\n\n<pi-desktop-workspace-context>\n这是用户输入的字面文本。\n</pi-desktop-workspace-context>";
	await page.getByRole("textbox", { name: "输入任务", exact: true }).fill(originalText);
	await page.getByLabel("选择附件", { exact: true }).setInputFiles([
		{ name: "报告：初稿.txt", mimeType: "text/plain", buffer: Buffer.from("这是正文附件。\n\n附件 仍是附件正文：\n保留。") },
		{ name: "复核图片.png", mimeType: "image/png",
			buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC", "base64") },
	]);
	const originalPicture = page.getByRole("button", { name: "移除附件 复核图片.png", exact: true });
	await originalPicture.waitFor();
	await page.getByRole("button", { name: "发送任务", exact: true }).click();
	const originalPrompt = page.locator(".cl-msg-user").filter({ hasText: "复核编辑重发原文" });
	await originalPrompt.waitFor();
	await idle();
	await page.reload();
	await ready();
	await originalPrompt.hover();
	await originalPrompt.getByRole("button", { name: "编辑并重新发送", exact: true }).click();
	await originalPicture.waitFor();
	await page.getByRole("button", { name: "移除附件 报告：初稿.txt", exact: true }).waitFor();
	assert.equal(await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue(), originalText);
	await originalPrompt.waitFor({ state: "hidden" });
	if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "edit-and-resend.png"), scale: "css" });
	checks.push("editing a persisted message restores exact text and both attachment chips after reload");

	await page.getByRole("button", { name: "发送任务", exact: true }).click();
	await originalPrompt.waitFor();
	await idle();
	await newChat();
	await submit("全文搜索回归的会话标题");
	await idle();
	await submit('这行正文包含 "SEARCH_HISTORY_FIXTURE"。');
	await page.locator(".cl-msg-user").filter({ hasText: "SEARCH_HISTORY_FIXTURE" }).waitFor();
	await idle();
	await page.keyboard.press("Meta+k");
	const historySearch = page.getByRole("combobox", { name: "搜索会话标题或项目", exact: true });
	await historySearch.fill('"SEARCH_HISTORY_FIXTURE"');
	const exactHistoryHit = page.getByRole("option").filter({ hasText: "全文搜索回归的会话标题" });
	await exactHistoryHit.waitFor();
	assert.equal(await exactHistoryHit.evaluate((result) => {
		const icon = result.querySelector(".cc-palette-icon").getBoundingClientRect();
		const title = result.querySelector(".cc-palette-result-text strong").getBoundingClientRect();
		const project = result.querySelector(".cc-palette-result-text > span").getBoundingClientRect();
		return icon.right < title.left && icon.top < project.bottom && project.top >= title.bottom;
	}), true, "The result icon stays beside the copy and the project sits below the title");
	if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "history-search.png"), scale: "css" });
	await historySearch.fill("NO_MATCHING_SESSION_6789");
	await historySearch.press("Enter");
	await historySearch.waitFor();
	await exactHistoryHit.waitFor({ state: "hidden" });
	await page.keyboard.press("Escape");
	checks.push("history search finds quoted content and cannot open stale results for a different query");

	await newChat();
	await page.evaluate(() => window.pi.saveSettings({ permission: "ask", theme: "light", editor: "vscode" }));
	const switchesToAuto = permissionOf(await snapshot()) !== "auto";
	await setPermissionMode("auto");
	if (switchesToAuto) {
		const toast = page.getByRole("status").filter({ hasText: "已切换为全部放行" });
		assert.equal(await toast.evaluate(el => getComputedStyle(el).pointerEvents), "none");
	}
	await submit("验证独立 Worktree 的编辑器定位");
	// The live panel disappears as soon as a short child finishes. Use its
	// persistent transcript entry, which also verifies access after completion.
	const worktreeRow = page.locator(".cc-subagent-run-row").filter({ hasText: "独立 Worktree 定位" });
	await worktreeRow.getByRole("button", { name: "打开", exact: true }).waitFor();
	await page.waitForFunction(async () => (await window.pi.tasks.list()).some(item =>
		item.title === "独立 Worktree 定位" && item.status === "completed"));
	const worktreeTask = await page.evaluate(async () => (await window.pi.tasks.list()).find((item) => item.title === "独立 Worktree 定位"));
	assert.ok(worktreeTask?.worktreeId && worktreeTask?.workingDirectory);
	await worktreeRow.getByRole("button", { name: "打开", exact: true }).click();
	await page.getByRole("button", { name: "返回主会话", exact: true }).waitFor();
	await page.getByRole("button", { name: "读取 1 个文件", exact: true }).click();
	await application.evaluate(({ shell }) => {
		globalThis.verifyEditorUri = undefined;
		globalThis.verifyEditorOriginal = shell.openExternal;
		shell.openExternal = async (uri) => { globalThis.verifyEditorUri = uri; };
	});
	try {
		await page.getByRole("button", { name: "在编辑器中打开 src/greeting.mjs", exact: true }).click();
		let editorUri;
		await until(async () => { editorUri = await application.evaluate(() => globalThis.verifyEditorUri); return Boolean(editorUri); }, "child editor URL");
		assert.ok(decodeURI(editorUri).includes(`${worktreeTask.workingDirectory}/src/greeting.mjs`), editorUri);
		if (workspaceScreenshots) await page.screenshot({ path: join(workspaceScreenshots, "worktree-transcript.png"), scale: "css" });
	} finally {
		await application.evaluate(({ shell }) => { shell.openExternal = globalThis.verifyEditorOriginal; });
	}
	await page.getByRole("button", { name: "返回主会话", exact: true }).click();
	await idle();
	checks.push("opening a tool path in a child transcript resolves through its actual Worktree");

	await submit("并行子Agent展示验证");
	const agentGroup = page.locator(".cc-subagent-run-group").filter({ hasText: "调查问候函数" }).last();
	// The calls stream in one by one; wait for the finished three-agent header before counting.
	await agentGroup.locator(".cc-subagent-run-group-head").filter({ hasText: "3 个 Agent 完成" }).waitFor();
	await idle();
	assert.equal(await agentGroup.locator(".cc-subagent-run-row.in-group").count(), 3, "three agents of one message share one block");
	assert.equal(await agentGroup.locator(".cc-subagent-run-branch").last().textContent(), "└");
	for (const row of await agentGroup.locator(".cc-subagent-run-row.in-group").all())
		assert.match(await row.locator(".cc-subagent-run-metrics").textContent(), /次工具 · .*tokens · \d+s/);
	if (process.env.PI_AGENT_ROWS_SCREENSHOT) await agentGroup.screenshot({ path: process.env.PI_AGENT_ROWS_SCREENSHOT, scale: "css", animations: "disabled" });
	await agentGroup.locator(".cc-subagent-run-head").first().click();
	await agentGroup.getByText("并行展示子任务：问候函数", { exact: true }).waitFor();
	checks.push("parallel Agent calls render as one tree-branch block with live metrics and an expandable brief");

	await submit("任务清单展示验证");
	await idle();
	const todoRows = page.locator(".cc-todo-update").filter({ hasText: "更新任务清单" });
	await todoRows.nth(1).waitFor();
	assert.match(await todoRows.nth(0).locator(".cc-todo-update-text").textContent(), /^创建了 3 项任务 · 0\/3$/);
	assert.match(await todoRows.nth(1).locator(".cc-todo-update-text").textContent(), /^完成「读取问候函数」，开始「运行测试」 · 1\/3$/);
	const pinned = page.locator(".cc-pinned-todos");
	await pinned.locator(".cc-todo-list").waitFor();
	assert.match(await pinned.locator(".cc-pinned-todos-title").textContent(), /任务进度 \(1\/3\) · 运行测试/);
	const pinnedItems = pinned.locator(".cc-todo-item");
	assert.equal(await pinnedItems.count(), 3, "the pinned list starts expanded");
	assert.equal(await pinnedItems.nth(0).locator(".cc-todo-box").textContent(), "☒");
	assert.equal(await pinnedItems.nth(0).evaluate((node) => getComputedStyle(node.querySelector(".cc-todo-text")).textDecorationLine), "line-through");
	assert.equal(await pinnedItems.nth(1).getAttribute("aria-current"), "step");
	assert.equal(await pinnedItems.nth(1).locator(".cc-todo-text").textContent(), "运行测试", "a paused step shows its task name");
	assert.match(await pinnedItems.nth(1).innerText(), /已暂停/);
	assert.equal(await pinnedItems.nth(2).locator(".cc-todo-box").textContent(), "☐");
	if (process.env.PI_TODO_SCREENSHOT) {
		await todoRows.nth(1).locator(".cc-todo-update-head").click();
		await todoRows.nth(1).locator(".cc-todo-list").waitFor();
		await page.locator(".cl-conversation").screenshot({ path: process.env.PI_TODO_SCREENSHOT, scale: "css", animations: "disabled" });
		await todoRows.nth(1).locator(".cc-todo-update-head").click();
	}
	await pinned.getByRole("button", { name: "隐藏此清单" }).click();
	await pinned.waitFor({ state: "detached" });
	checks.push("TodoWrite calls show one-line deltas in the transcript and a pinned, expanded ☐/☒ checklist with an explicit pause after the turn");

	// ultracode keyword: it glows while typed, runs only that turn, and marks the prompt afterwards.
	const composerBox = page.getByRole("textbox", { name: "输入任务", exact: true });
	await composerBox.fill(Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 行 ultracode 滚动对齐检查`).join("\n"));
	await page.locator(".cc-keyword-mirror .cc-ultracode-word").first().waitFor();
	await page.locator(".cc-keyword-hint").filter({ hasText: "本轮按 ultracode 运行" }).waitFor();
	const mirrorMetrics = await composerBox.evaluate(async (el) => {
		const mirror = document.querySelector(".cc-keyword-mirror");
		el.scrollTop = el.scrollHeight;
		el.dispatchEvent(new Event("scroll"));
		await new Promise((resolve) => requestAnimationFrame(resolve));
		return {
			heightDiff: Math.abs(el.clientHeight - mirror.clientHeight),
			scrollDiff: Math.abs(el.scrollTop - mirror.scrollTop),
			scrolled: el.scrollTop > 0,
		};
	});
	assert.deepEqual(mirrorMetrics, { heightDiff: 0, scrollDiff: 0, scrolled: true }, "the keyword mirror matches textarea height and max scroll offset");
	await composerBox.fill("请用 ultracode 检查标记");
	await composerBox.fill("/ultracode on");
	assert.equal(await page.locator(".cc-keyword-mirror").count(), 0, "the slash command is not the keyword");
	await submit("请用 ultracode 检查标记");
	await idle();
	const markedPrompt = page.locator(".cl-msg-user").filter({ hasText: "请用 ultracode 检查标记" }).last();
	await markedPrompt.locator(".cc-prompt-tier").waitFor();
	const afterKeyword = await snapshot();
	assert.equal(afterKeyword.active.codingTier, undefined, "the keyword does not change the standing tier");
	assert.equal(afterKeyword.active.turnTier, undefined, "the keyword turn has ended");
	assert.equal(await page.locator(".cc-dock-header .cc-ultracode-badge").count(), 0, "no badge once the keyword turn ended");
	const plainPrompt = page.locator(".cl-msg-user").filter({ hasText: "任务清单展示验证" }).last();
	assert.equal(await plainPrompt.locator(".cc-prompt-tier").count(), 0, "earlier standard prompts carry no marker");
	await selectTier("ultracode");
	await page.locator(".cc-dock-header .cc-ultracode-badge").filter({ hasText: /^ultracode$/ }).waitFor();
	await composerBox.fill("ultracode 再来一次");
	assert.equal(await page.locator(".cc-keyword-mirror").count(), 0, "a standing ultracode conversation needs no keyword");
	await composerBox.fill("");
	if (process.env.PI_ULTRACODE_SCREENSHOT) await page.locator(".cl-conversation").screenshot({ path: process.env.PI_ULTRACODE_SCREENSHOT, scale: "css", animations: "disabled" });
	await selectTier("standard");
	await page.locator(".cc-dock-header .cc-ultracode-badge").waitFor({ state: "detached" });
	checks.push("the ultracode keyword glows while typed, runs only its own turn, marks that prompt, and a standing ultracode conversation shows a dock badge");

	const multiDialog = page.getByRole("dialog", { name: "设置与模型连接", exact: true });
	const multiSettingsGroup = multiDialog.getByRole("region", { name: "Multi 协作方案", exact: true });
	const openMultiSettings = async () => {
		await page.getByRole("button", { name: "设置", exact: true }).click();
		await multiDialog.getByRole("searchbox", { name: "搜索设置项", exact: true }).fill("multi");
		await multiSettingsGroup.waitFor();
	};
	const closeMultiSettings = async () => {
		await multiDialog.getByRole("button", {name:"关闭对话框"}).click();
		await multiDialog.waitFor({state:"detached"});
	};
	const roleModel = role => multiDialog.getByRole("combobox", { name: role + "模型", exact: true });
	const roleEffort = role => multiDialog.getByRole("combobox", { name: role + "思考强度", exact: true });
	const route = model => JSON.stringify(["pi","desktop-demo",model]);
	const selectedModel = selectControl("选择模型");
	if ((await snapshot()).state?.model?.id !== "desktop-demo-1") {
		await (await selectListbox(selectedModel)).getByRole("option", { name: "本地演示模型", exact: true }).click();
		await until(async () => (await snapshot()).state?.model?.id === "desktop-demo-1", "the baseline conversation model");
	}
	await selectValue(selectControl("思考强度"), "low");
	await until(async () => (await snapshot()).state?.thinkingLevel === "low", "the baseline conversation effort");
	await openMultiSettings();
	const detection = multiDialog.getByRole("switch",{name:"自动识别本机模型"});
	assert.equal(await detection.isChecked(),false);
	await detection.focus();
	assert.notEqual(await detection.evaluate((el) => getComputedStyle(el).boxShadow), "none", "switch focus-visible ring is visible");
	assert.deepEqual(await page.evaluate(() => window.pi.multiCatalog("auto")), {controllers:[],sources:[]});
	await detection.click();
	for (const tier of ["极致","性价比","平民"]) {
		const applyBtn = multiDialog.getByRole("button",{name:"应用"+tier,exact:true});
		await until(async () => !(await applyBtn.isDisabled()), "preset " + tier + " ready");
		if (tier === "极致") {
			// Clicking inside the 12px top-left padding corner of the preset card must activate the apply button.
			await applyBtn.click({ position: { x: 4, y: 4 } });
		} else {
			await applyBtn.click();
		}
		await until(async()=>(await snapshot()).settings.multiProfiles?.active===tier,"applying "+tier);
		const preset = (await snapshot()).settings.multiAgent;
		assert.ok(preset.controller?.model && preset.executors?.[preset.implementation]?.model && preset.reviewer?.model);
	}
	checks.push("opt-in inventory is off on a new profile and all three verified plans apply their three roles");
	const ratingWindow = await application.browserWindow(page);
	const previousRatingBounds = await ratingWindow.evaluate(win => win.getBounds());
	try {
		await ratingWindow.evaluate(win => win.setSize(780, 680));
		await page.waitForFunction(() => window.innerWidth === 780);
		const inventory = multiDialog.locator("summary").filter({ hasText: "本机模型与通道" });
		await inventory.click();
		const resource = route("desktop-demo-1");
		await selectValue(multiDialog.getByRole("combobox", { name: "模型资源", exact: true }), resource);
		const cost = multiDialog.getByRole("combobox", { name: "成本标记", exact: true });
		for (const value of ["low", "medium", "high", ""]) {
			const menu = await selectListbox(cost);
			const option = menu.getByRole("option").and(page.locator(`[value=${JSON.stringify(value)}]`));
			const trigger = await cost.boundingBox();
			await page.mouse.move(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2);
			// A locator click would scroll even a clipped overflow:hidden ancestor.
			// Use the settings pane's real wheel and verify the pointer hit before clicking.
			const hit = () => option.evaluate(node => {
				const rect = node.getBoundingClientRect();
				const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
				return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
			});
			let point = await hit();
			if (!point) {
				await page.mouse.wheel(0, 180);
				await until(async () => Boolean(point = await hit()), "pointer reaches cost option " + (value || "auto"));
			}
			await page.mouse.click(point.x, point.y);
			await menu.waitFor({ state: "hidden" });
			await until(async () => ((await snapshot()).settings.multiProfiles.ratings?.[resource]?.cost ?? "") === value, "saving cost rating");
		}
		await inventory.click();
	} finally {
		await ratingWindow.evaluate((win, bounds) => win.setBounds(bounds), previousRatingBounds);
	}
	checks.push("all four Multi cost ratings accept real pointer clicks and persist at the 780px minimum window width");
	await selectValue(roleModel("主控"), route("desktop-demo-2"));
	await selectValue(roleEffort("主控"), "high");
	await selectValue(roleModel("实现"), route("desktop-demo-1"));
	await selectValue(roleEffort("实现"), "low");
	await selectValue(roleModel("审查"), route("desktop-demo-2"));
	await selectValue(roleEffort("审查"), "medium");
	const dirtyHint = multiDialog.locator(".multi-dirty-hint");
	await dirtyHint.waitFor();
	assert.notEqual(await dirtyHint.evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)", "unsaved hint has amber badge styling");
	await multiDialog.getByLabel("方案名称",{exact:true}).fill("本地角色验证");
	await multiDialog.getByRole("button",{name:"保存并应用",exact:true}).click();
	await until(async()=>(await snapshot()).settings.multiProfiles?.active==="本地角色验证","saving all three model routes");
	const cfg=(await snapshot()).settings.multiAgent;
	assert.deepEqual(cfg.controller,{model:{provider:"desktop-demo",id:"desktop-demo-2"},thinkingLevel:"high"});
	assert.deepEqual(cfg.executors["pi-model"],{model:"desktop-demo/desktop-demo-1",effort:"low"});
	assert.deepEqual(cfg.reviewer,{executor:"pi-model",model:"desktop-demo/desktop-demo-2",effort:"medium"});
	await closeMultiSettings();
	await openMultiSettings();
	assert.equal(await roleModel("主控").getAttribute("data-value"),route("desktop-demo-2"));
	assert.equal(await roleEffort("审查").getAttribute("data-value"),"medium");
	if (workspaceScreenshots) await multiSettingsGroup.screenshot({path:join(workspaceScreenshots,"multi-settings.png"),scale:"css",animations:"disabled"});
	await selectValue(roleEffort("实现"), "high");
	const settingsSearch = multiDialog.getByRole("searchbox", { name: "搜索设置项" });
	await settingsSearch.fill("密钥");
	await settingsSearch.press("Enter");
	assert.equal(await multiDialog.getByLabel("API Key", { exact: true }).evaluate(el => el === document.activeElement), true);
	await settingsSearch.fill("无匹配的测试词");
	await multiDialog.getByRole("button", { name: "清空搜索" }).click();
	assert.equal(await settingsSearch.inputValue(), "");
	await settingsSearch.fill("深色");
	await settingsSearch.press("Enter");
	assert.equal(await selectControl("外观").evaluate(el => el === document.activeElement), true);
	await settingsSearch.fill("外观");
	const appearance = selectControl("外观");
	const themeBeforeDraft = (await snapshot()).settings.theme;
	await selectValue(appearance, themeBeforeDraft === "dark" ? "light" : "dark");
	await multiDialog.getByRole("button", { name: "保存设置", exact: true }).click();
	await multiDialog.getByText("Multi 协作方案还有未保存的更改。").waitFor();
	await selectValue(appearance, themeBeforeDraft);
	await multiDialog.getByRole("button", { name: "保存设置", exact: true }).click();
	await until(async () => (await snapshot()).settings.theme === themeBeforeDraft, "restoring the fixture theme");
	await settingsSearch.fill("multi");
	assert.equal(await roleEffort("实现").getAttribute("data-value"), "high");
	checks.push("saving appearance settings preserves the unsaved Multi draft");
	await multiDialog.getByRole("button",{name:"关闭对话框"}).click();
	await page.getByRole("dialog", {name:"放弃未保存的设置更改？"}).getByRole("button",{name:"放弃更改"}).click();
	await multiDialog.waitFor({state:"detached"});
	assert.equal((await snapshot()).settings.multiAgent.executors["pi-model"].effort,"low");
	checks.push("multi-only settings save and reopen all controller and executor fields and prompt before discarding a draft");

	await selectTier("multi");
	const multiBadge = page.locator(".cc-dock-header .cc-multi-badge").filter({ hasText: /^multi(?: ·|$)/ });
	await multiBadge.waitFor();
	if (workspaceScreenshots) await page.locator(".cl-composer-box").screenshot({ path: join(workspaceScreenshots, "multi-tier.png"), scale: "css", animations: "disabled" });
	await submit("/ultracode off");
	await page.getByText("ultracode 档位当前未开启。", { exact: true }).waitFor();
	assert.equal((await snapshot()).active.codingTier, "multi");
	await submit("验证 multi 主控");
	await page.getByText("本地主控验证 multi/desktop-demo-2/high", { exact: true }).waitFor();
	await idle();
	const afterMulti = await snapshot();
	assert.equal(afterMulti.state?.model?.id, "desktop-demo-1");
	assert.equal(afterMulti.state?.thinkingLevel, "low");
	await submit("验证 multi 主控 ultracode");
	await page.getByText("本地主控验证 ultracode/desktop-demo-1/low", { exact: true }).waitFor();
	await idle();
	await multiBadge.waitFor();
	await submit("/multi off");
	await multiBadge.waitFor({ state: "detached" });
	await submit("验证 multi 主控关闭");
	await page.getByText("本地主控验证 standard/desktop-demo-1/low", { exact: true }).waitFor();
	await idle();
	checks.push("multi tier selector, independent slash toggle, local controller model and effort, and baseline routing outside multi turns");

	await openMultiSettings();
	await multiDialog.getByRole("button", {name:"应用极致",exact:true}).click();
	await until(async()=>(await snapshot()).settings.multiProfiles.active==="极致","applying a discovered profile");
	await selectValue(multiDialog.getByRole("combobox", { name: "编辑方案", exact: true }), "本地角色验证");
	await multiDialog.getByLabel("方案名称").fill("本地开发");
	await multiDialog.getByRole("button",{name:"仅保存",exact:true}).click();
	await until(async()=>(await snapshot()).settings.multiProfiles.saved.some(p=>p.name==="本地开发"),"saving a custom profile without activating it");
	assert.equal((await snapshot()).settings.multiProfiles.active,"极致");
	await multiDialog.getByRole("button",{name:"保存并应用",exact:true}).click();
	await until(async()=>(await snapshot()).settings.multiProfiles.active==="本地开发","switching to a saved profile");
	await multiDialog.getByRole("button",{name:"撤销切换"}).click();
	await until(async()=>(await snapshot()).settings.multiProfiles.active==="极致","undoing a profile change");
	await closeMultiSettings();
	checks.push("native model discovery, one-click recommended profiles, custom roles and saved profile switching with undo");
	assert.equal(await page.evaluate(() => window.pi.verifyMultiResource(JSON.stringify(["native","kimi","kimi-k3"]))), "subscription");
	checks.push("a completed native turn returning a subscription error fails model verification");

	await page.evaluate(
		(proj) => window.pi.permissions.upsert({ id: "e2e-allow-wf", scope: "project", project: proj, action: "allow", tool: "WorkflowRun" }),
		originalSession.project,
	);
	await submit("工作流进度树验证");
	const wfTree = page.locator(".cc-wf-tree").last();
	await wfTree.locator(".cc-wf-title").filter({ hasText: "三段式审查" }).waitFor();
	await wfTree.locator(".cc-wf-metrics").filter({ hasText: /完成 · 3 个 Agent/ }).waitFor({ timeout: 60000 });
	await idle();
	// SmoothCollapse hides the body immediately and removes it after the closing animation.
	assert.equal(await wfTree.locator(".cc-wf-head").getAttribute("aria-expanded"), "false");
	await wfTree.getByText("开始分阶段审查", { exact: true }).waitFor({ state: "detached", timeout: 3000 });
	await wfTree.locator(".cc-wf-head").click();
	assert.equal(await wfTree.locator(".cc-wf-head").getAttribute("aria-expanded"), "true");
	await wfTree.getByText("开始分阶段审查", { exact: true }).waitFor();
	const phaseGroup = wfTree.locator(".cc-wf-group").filter({ hasText: "审查" }).first();
	assert.equal(await phaseGroup.locator(".cc-wf-step").count(), 2, "both parallel steps sit under their phase");
	await wfTree.locator(".cc-wf-step").filter({ hasText: "汇总结论" }).waitFor();
	assert.match(await wfTree.locator(".cc-wf-step").first().locator(".cc-wf-step-metrics").textContent(), /tokens · \d+s|\d+s/);
	if (process.env.PI_WORKFLOW_TREE_SCREENSHOT) await wfTree.screenshot({ path: process.env.PI_WORKFLOW_TREE_SCREENSHOT, scale: "css", animations: "disabled" });
	// Workflow steps belong to the run's tree, not the subagent panel.
	assert.equal(await page.locator(".cc-subagent-row").filter({ hasText: "审查 csv" }).count(), 0);
	await page.evaluate(() => window.pi.permissions.remove("e2e-allow-wf"));
	checks.push("a model-started workflow renders a live phase tree at its tool call and keeps its steps out of the subagent panel");

	checks.push(...await verifyWorkspaceNavigation({ page, root, agentDir, cliFixtures, ready, workspaceScreenshots }));
	checks.push(await verifyCommitDraft(executable));
	if (process.platform === "darwin") checks.push(await verifyWerewolf(executable, workspaceScreenshots ? join(workspaceScreenshots, "werewolf-evidence.png") : undefined));

	await newChat();
	await verifyControllerLimit();
	checks.push(...await verifyMultiRoles({ page, repo, root, project }));

	assert.deepEqual(pageErrors, []);
	if (capture)
		for (const name of ["client-welcome.png", "client-light.png", "client-dark.png", "client-grail.png"])
			assert.ok((await stat(join(repo, "docs/screenshots", name))).size < 1024 * 1024);
	console.log(JSON.stringify({ passed: checks, screenshots: capture ? "docs/screenshots" : undefined, contestScreenshots, workspaceScreenshots }, null, 2));
	if (process.argv.includes("--inspect") && process.stdin.isTTY) {
		await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
		console.log("Packaged client ready for manual inspection. Press Enter to close it.");
		process.stdin.resume();
		await new Promise((resolve) => process.stdin.once("data", resolve));
		process.stdin.pause();
	}
}

try {
	await verifyClient();
} catch (error) {
	const artifacts = join(repo, "artifacts");
	await mkdir(artifacts, { recursive: true });
	await page?.screenshot({ path: join(artifacts, "client-verification-failure.png"), scale: "css" }).catch(() => {});
	console.error(`Desktop verification failed after: ${checks.join(", ") || "startup"}`);
	throw error;
} finally {
	// Unattended fixtures may still have a draft or live task if an assertion failed.
	await application?.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
	await application?.close();
	previewServer?.closeAllConnections();
	await new Promise((resolve) => previewServer ? previewServer.close(resolve) : resolve());
	await rm(root, { recursive: true, force: true });
}
