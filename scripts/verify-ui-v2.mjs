import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

/** Exercise the packaged renderer with the local provider and an isolated profile. */
export async function verifyDesktopLayout({ application, page, root, openMore, selectValue, selectControl, screenshots }) {
	const btn = name => page.getByRole("button", { name, exact: true });
	const win = await application.browserWindow(page);
	const settle = async () => {
		await page.waitForFunction(() => !document.documentElement.dataset.resizing && !document.querySelector(".cc-flash"));
		await page.evaluate(() => Promise.all(document.getAnimations()
			.filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))));
	};
	const size = async (width, height) => {
		await win.evaluate((w, bounds) => w.setSize(...bounds), [width, height]);
		await page.waitForFunction(([width, height]) => window.innerWidth === width && window.innerHeight === height, [width, height]);
		// The platform delivers the resize event after the viewport has changed.
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		await settle();
	};
	const shot = async label => {
		if (!screenshots) return;
		await mkdir(screenshots, { recursive: true });
		await settle();
		await page.screenshot({ path: join(screenshots, "desktop-" + label + ".png"), scale: "css", animations: "disabled" });
	};
	const draft = page.getByRole("textbox", { name: "输入任务", exact: true });
	const add = btn("添加内容");
	const terminal = page.getByRole("region", { name: "集成终端" });
	const log = name => console.log("✓", name);
	try {
		await size(780, 620);
		assert.ok(await page.locator(".cl-side-title").evaluate(e => !e.clientWidth || e.scrollWidth <= e.clientWidth));
		await draft.fill("保留这份草稿");
		await add.press("ArrowDown");
		await page.waitForFunction(() => document.activeElement?.textContent === "添加附件");
		await page.keyboard.press("Escape");
		assert.ok(await add.evaluate(node => node === document.activeElement));
		await add.press("ArrowUp");
		const tier = btn("编排档位");
		await page.waitForFunction(() => document.activeElement?.classList.contains("pi-tier-link"));
		await tier.press("ArrowRight");
		await page.waitForFunction(() => document.activeElement?.matches('.pi-tier-list [aria-pressed="true"]'));
		await shot("tier");
		await page.keyboard.press("Escape");
		await page.waitForFunction(() => document.activeElement?.classList.contains("pi-tier-link"));
		await page.keyboard.press("Escape");
		assert.ok(await add.evaluate(node => node === document.activeElement));
		await btn("更多工具").click();
		await page.getByRole("menuitem", { name: "扩展与集成" }).click();
		await page.getByRole("menuitem", { name: "MCP 服务器" }).waitFor();
		await shot("extensions");
		await page.keyboard.press("Escape");
		await page.getByRole("menuitem", { name: "扩展与集成" }).waitFor();
		await page.keyboard.press("Escape");
		assert.equal(await draft.inputValue(), "保留这份草稿");
		await draft.fill("");
		await add.click();
		await page.getByRole("button", { name: /快捷指令/ }).click();
		const options = page.locator("#cc-slash-commands .cc-slash-item");
		await options.first().waitFor();
		await settle();
		assert.equal(await options.first().getAttribute("aria-selected"), "true");
		await options.first().click({ button: "middle" });
		assert.equal(await draft.inputValue(), "/");
		await draft.press("ArrowDown");
		await draft.press("ArrowDown");
		assert.equal(await options.nth(2).getAttribute("aria-selected"), "true");
		await settle();
		assert.equal(await options.first().evaluate(e => getComputedStyle(e).backgroundColor), "rgba(0, 0, 0, 0)");
		await draft.press("Escape");
		await draft.fill("");
		await page.locator(".cc-status-hud-trigger").click();
		await settle();
		const stats = await page.getByRole("region", { name: "会话遥测明细" }).boundingBox();
		assert.ok(stats.y >= 50 && stats.x >= 0 && stats.x + stats.width <= 780, JSON.stringify(stats));
		await page.keyboard.press("Escape");
		log("Keyboard navigation, compact HUD bounds and draft retention");
		await btn("设置").click();
		await btn("权限与外观").click();
		const rules = btn("管理权限规则");
		await rules.click();
		await page.getByRole("tab", { name: /权限规则/, selected: true }).waitFor();
		await btn("← 返回设置").click();
		await page.waitForFunction(() => document.activeElement?.classList.contains("pi-open-rules"));
		await selectValue(selectControl("默认权限"), "read");
		assert.ok(await rules.isDisabled());
		await selectValue(selectControl("默认权限"), "ask");
		await page.waitForFunction(() => document.querySelector(".pi-open-rules:enabled"));
		log("Rule shortcut returns focus, protects pending edits and re-enables on revert");
		await btn("模型路由与评审").click();
		for (const name of ["狼人杀 · 自动核验", "圣杯祈愿 · 手动鉴定"]) {
			assert.equal(await page.getByRole("checkbox", { name, exact: true }).isChecked(), false);
		}
		await shot("review");
		await btn("取消").click();
		log("Both optional code review systems start disabled");
		await btn("设置").click();
		const search = page.getByRole("searchbox", { name: "搜索设置项" });
		await search.fill("额度");
		await page.getByRole("button", { name: "ChatGPT 订阅", pressed: true }).waitFor();
		await search.fill("不存在的设置xyz");
		assert.equal(await page.locator(".cc-settings-main").isVisible(), false);
		await search.fill("MCP");
		await shot("mcp-search");
		await search.press("Enter");
		await page.getByRole("dialog", { name: "MCP 服务器", exact: true }).waitFor();
		await btn("← 返回设置").click();
		assert.equal(await search.inputValue(), "MCP");
		await search.fill("");
		await btn("项目工具与扩展").click();
		await page.getByText("自定义子 Agent", { exact: true }).click();
		const field = page.getByLabel("Agent 名称", { exact: true });
		await field.fill("draft-review");
		await application.evaluate(({ dialog }) => {
			globalThis.__exitQuestions = [];
			globalThis.__originalConfirm = dialog.showMessageBoxSync;
			dialog.showMessageBoxSync = (_window, options) => {
				globalThis.__exitQuestions.push([options.message, options.defaultId]);
				return 0;
			};
		});
		try {
			await win.evaluate(w => w.close());
			await application.evaluate(({ app }) => app.quit());
			const questions = await application.evaluate(() => globalThis.__exitQuestions);
			assert.equal(questions.length, 2);
			for (const [message, id] of questions) {
				assert.match(message, /未保存/);
				assert.equal(id, 0);
			}
			assert.equal(await field.inputValue(), "draft-review");
		} finally {
			await application.evaluate(({ dialog }) => { dialog.showMessageBoxSync = globalThis.__originalConfirm; });
		}
		await page.keyboard.press("Escape");
		await btn("放弃更改").click();
		await btn("取消").click();
		log("Settings search, child navigation, unsaved drafts on native close and app quit");

		for (const name of ["命令面板", "项目记忆与状态", "检查点与回滚", "会话分支树", "打开 Kaggle Notebook", "工具与权限"]) {
			await openMore(name);
			await page.getByRole("dialog").waitFor();
			await settle();
			if (name === "项目记忆与状态") {
				const editor = page.locator(".cc-memory-editor");
				await editor.fill("长文".repeat(3000));
				await settle();
				const saved = page.getByRole("button", { name: "保存 AGENTS.md", exact: true });
				assert.ok(await saved.evaluate(node => {
					const r = node.getBoundingClientRect();
					return r.bottom <= node.closest("dialog").getBoundingClientRect().bottom && r.top >= 0;
				}));
				await shot("memory");
				await btn("放弃当前草稿").click();
			}
			if (name === "工具与权限") {
				const filter = page.getByRole("textbox", { name: "过滤工具", exact: true });
				await filter.fill("读取文件和图片");
				await page.locator(".cc-tool-ctrl-name strong").getByText("read", { exact: true }).waitFor();
				assert.equal(await page.locator(".cc-tool-ctrl-name strong").getByText("bash", { exact: true }).count(), 0);
				await filter.fill("");
				await page.locator(".pi-tool-description summary").first().click();
				await page.locator(".pi-tool-description p").first().waitFor();
				const description = page.locator(".pi-tool-description[open] p").first();
				assert.ok(await description.evaluate(n => {
					const bounds = n.getBoundingClientRect();
					const row = n.closest(".cc-tool-ctrl-row").getBoundingClientRect();
					return bounds.top >= row.top && bounds.bottom <= row.bottom && n.scrollWidth <= n.clientWidth + 1;
				}), "Expanded instructions fit their own tool row");
				await shot("tools");
				await page.getByRole("tab", { name: /权限规则/ }).click();
				assert.equal(await selectControl("规则动作").getAttribute("data-value"), "ask");
				await selectValue(selectControl("规则动作"), "allow");
				await btn("添加").click();
				const confirm = page.getByRole("dialog", { name: "允许此范围内的所有匹配操作？" });
				await confirm.waitFor();
				await shot("allow-confirm");
				await confirm.getByRole("button", { name: "取消" }).click();
				assert.equal((await page.evaluate(() => window.pi.permissions.check({ toolName: "bash", input: { command: "echo demo" } }))).action, "ask");
				await btn("添加").click();
				await confirm.getByRole("button", { name: "确认允许" }).click();
				await page.getByRole("tab", { name: /权限规则.*1/ }).waitFor();
				for (const command of ["echo demo", "git status", "npm test"]) {
					const result = await page.evaluate(command => window.pi.permissions.check({ toolName: "bash", input: { command } }), command);
					assert.equal(result.action, "allow");
					if (command === "npm test") await page.evaluate(id => window.pi.permissions.remove(id), result.ruleId);
				}
				assert.equal(await selectControl("规则动作").getAttribute("data-value"), "ask");
				await page.getByLabel("工具匹配").fill("read");
				await page.keyboard.press("Escape");
				await btn("放弃更改").click();
			} else await page.keyboard.press("Escape");
			await page.getByRole("dialog").waitFor({ state: "hidden" });
			await page.waitForFunction(() => document.activeElement?.matches(".cc-more-btn"));
		}
		log("Focus returns to the menu, tools expand, project rules require consent, memory actions stay visible");
		for (const theme of ["dark", "grail", "light"]) {
			await btn("设置").click();
			await btn("权限与外观").click();
			await selectValue(selectControl("外观"), theme);
			await btn("保存设置").click();
			await page.waitForFunction(theme => document.documentElement.dataset.theme === theme && !document.querySelector("dialog[open]"), theme);
			for (const [width, height] of [[1280, 840], [780, 620]]) {
				await size(width, height);
				await openMore("工具与权限");
				const details = page.locator(".pi-tool-description").nth(1);
				await details.locator("summary").press("Enter");
				await details.locator("p").waitFor();
				assert.ok(await details.evaluate(node => {
					const row = node.closest(".cc-tool-ctrl-row");
					const r = row.getBoundingClientRect();
					const next = row.nextElementSibling.getBoundingClientRect();
					return node.getBoundingClientRect().bottom <= r.bottom && r.bottom <= next.top && r.right <= innerWidth;
				}));
				await shot("tools-" + theme + "-" + width);
				await page.keyboard.press("Escape");
				await page.waitForFunction(() => document.activeElement?.matches(".cc-more-btn"));
				await openMore("项目记忆与状态");
				await page.locator(".cc-memory-editor").fill("长文段落\\n".repeat(300));
				await settle();
				assert.ok(await page.locator(".pi-memory .dialog-actions").evaluate(node => {
					const r = node.getBoundingClientRect();
					return r.top >= 0 && r.bottom <= node.closest("dialog").getBoundingClientRect().bottom && r.bottom <= innerHeight;
				}));
				await btn("放弃当前草稿").click();
				await page.keyboard.press("Escape");
				await page.waitForFunction(() => document.activeElement?.matches(".cc-more-btn"));
			}
		}
		log("Keyboard expansion, non-overlap and visible actions across three themes and two window sizes");
		await size(1380, 840);
		await btn("终端").click();
		await terminal.waitFor();
		await settle();
		const command = page.getByRole("textbox", { name: "终端命令", exact: true });
		await command.fill("echo draft");
		const conversation = page.locator(".cl-conversation");
		const box = await conversation.boundingBox();
		const panel = await terminal.boundingBox();
		assert.ok(panel.width >= 420 && panel.x >= box.x + box.width - 1 && panel.height >= box.height - 1,
			JSON.stringify({ panel, box }));
		await shot("terminal");
		await size(780, 620);
		await page.getByRole("separator", { name: "调整终端面板高度" }).waitFor();
		await settle();
		const compact = await terminal.boundingBox();
		const chat = await conversation.boundingBox();
		assert.ok(compact.y >= chat.y + chat.height - 1 && compact.width >= 500 &&
			Math.abs(compact.y + compact.height - 620) <= 1, JSON.stringify({ chat, compact }));
		assert.equal(await command.inputValue(), "echo draft");
		await shot("terminal-compact");
		await btn("关闭终端").click();
		log("Terminal docks alongside or below chat without losing drafts");
		const second = join(root, "website");
		await mkdir(second);
		await page.evaluate(async path => {
			await window.pi.selectProject(path);
			for (const name of ["检查支付页面", "调整导航间距"]) {
				const id = (await window.pi.newConversation()).active.id;
				await window.pi.renameConversation(id, name);
			}
		}, second);
		await openMore("刷新会话");
		await size(1280, 840);
		await shot("projects");
		const history = page.getByRole("region", { name: "会话历史" });
		const sidebarOptions = btn("会话列表选项");
		await sidebarOptions.press("Enter");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Escape");
		assert.ok(await sidebarOptions.evaluate(b => b === document.activeElement));
		await sidebarOptions.click();
		await history.getByRole("button", { name: "多选", exact: true }).click();
		await history.getByRole("button", { name: /^全选/ }).click();
		const count = () => history.getByRole("checkbox", { checked: true }).count();
		const total = await count();
		assert.ok(total >= 4);
		await btn("收起 website").click();
		assert.equal(await count(), total - 3);
		await btn("展开 website").click();
		assert.equal(await count(), total - 3);
		await history.getByRole("button", { name: "删除", exact: true }).click();
		assert.equal(await page.getByRole("dialog").locator(".history-preview li").count(), total - 3);
		await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
		log("Folding a project clears its selected conversations from the deletion preview");
		await history.getByRole("button", { name: "取消", exact: true }).click();
		const paths = ["billing", "dev/src/app", "test/src/app", ...Array.from({ length: 10 }, (_, i) => "sample-" + i)]
			.map(name => join(root, name));
		await Promise.all(paths.map(path => mkdir(path, { recursive: true })));
		const archivedId = await page.evaluate(async dirs => {
			let archived;
			for (const [index, dir] of dirs.entries()) {
				const id = (await window.pi.selectProject(dir)).active.id;
				if (index < 2) await window.pi.renameConversation(id, index ? "调整窄窗口布局" : "核对本月账单");
				else {
					await window.pi.updateConversationMeta(id, { archived: true });
					archived ??= id;
				}
			}
			await window.pi.selectProject(dirs[1]);
			return archived;
		}, paths);
		await openMore("刷新会话");
		const other = history.getByRole("button", { name: "其他项目 (11)", exact: true });
		await other.waitFor();
		assert.equal(await other.getAttribute("aria-expanded"), "false");
		assert.equal(await history.locator(".pi-project").count(), 4);
		assert.equal(await history.locator(".pi-project .cl-side-empty").count(), 0);
		assert.equal(await history.locator(".pi-project .cl-workspace-row.active").innerText(), "dev/src/app");
		assert.equal(await history.getByRole("button", { name: "test/src/app", exact: true }).count(), 0);
		assert.ok((await other.boundingBox()).height <= 36);
		const sidebar = page.getByRole("complementary", { name: "项目与会话" });
		const separator = page.getByRole("separator", { name: "调整左侧边栏宽度" });
		const names = () => history.locator(".pi-project-heading .cl-workspace-row").allInnerTexts();
		const initial = await names();
		const bottom = history.getByRole("button", { name: "dev/src/app", exact: true });
		await bottom.press("Alt+ArrowUp");
		assert.deepEqual(await names(), [...initial.slice(0, 2), initial[3], initial[2]]);
		await bottom.press("Alt+ArrowDown");
		assert.deepEqual(await names(), initial);
		for (const width of [256, 364, 232, 233, 196]) {
			const box = await separator.boundingBox();
			await page.mouse.move(box.x + box.width / 2, box.y + 120);
			await page.mouse.down();
			await page.mouse.move(width, box.y + 120, { steps: 5 });
			await page.mouse.up();
			await page.mouse.move(600, 250);
			await settle();
			assert.ok(Math.abs((await sidebar.boundingBox()).width - width) <= 1);
			const metrics = await history.evaluate(el => [...el.querySelectorAll(".pi-project")].map(p => {
				const title = p.querySelector(".cl-workspace-row span").getBoundingClientRect();
				const row = p.querySelector(".cl-conv-title").getBoundingClientRect();
				const clock = p.querySelector("time").getBoundingClientRect();
				return { indent: row.x - title.x, width: row.width, end: clock.right };
			}));
			assert.ok(metrics.every(m => m.indent >= 4 && m.width >= 54 && m.end === metrics[0].end), JSON.stringify(metrics));
			if (screenshots) await sidebar.screenshot({ path: join(screenshots, "sidebar-" + width + ".png"), scale: "css" });
			const activeRow = history.locator(".cl-conv-row").filter({ hasText: "调整窄窗口布局" });
			const fullTitle = activeRow.locator(".cl-conv-title");
			const titleBounds = await fullTitle.boundingBox();
			const clock = activeRow.locator("time");
			assert.ok(await clock.isVisible());
			assert.ok(titleBounds.x + titleBounds.width <= (await clock.boundingBox()).x);
			assert.ok(await fullTitle.evaluate(el => el.scrollWidth <= el.clientWidth),
				`调整窄窗口布局 clipped at ${width}px (available ${titleBounds.width}px)`);
			await fullTitle.hover();
			const menu = activeRow.locator(".cl-conv-more");
			await menu.click({ trial: true });
			assert.deepEqual(await fullTitle.boundingBox(), titleBounds);
			const target = await menu.boundingBox();
			assert.ok(target.width >= 27 && target.height >= 24 && target.x >= titleBounds.x + titleBounds.width);
			if (width !== 196) continue;
			await menu.press("Enter");
			await page.getByRole("menuitem", { name: "重命名", exact: true }).waitFor();
			await page.keyboard.press("Escape");
			await page.getByRole("menuitem", { name: "重命名", exact: true }).waitFor({ state: "hidden" });
		}
		await separator.dblclick();
		await settle();
		await shot("projects-grouped");
		await other.press("Enter");
		assert.equal(await history.locator("#sidebar-other-projects .cl-workspace-row").count(), 11);
		await history.getByRole("button", { name: "test/src/app", exact: true }).press("Enter");
		await history.locator('.cl-archived-list [aria-current="page"][data-conv-id="' + archivedId + '"]').waitFor();
		assert.equal(await history.locator(".pi-project .cl-workspace-row.active").innerText(), "test/src/app");
		assert.equal(await history.locator(".pi-project .cl-side-empty").count(), 1);
		assert.equal(await btn("其他项目 (10)").getAttribute("aria-expanded"), "false");
		await sidebarOptions.click();
		await history.locator(".history-scope").getByText("本项目").click();
		assert.equal(await history.locator(".pi-project").count(), 1);
		assert.equal(await history.getByRole("button", { name: /^其他项目/ }).count(), 0);
		log("15 projects, 11 archive-only folders, keyboard switching, same-name folders and project scope");
	} finally {
		await win.dispose();
	}
}
