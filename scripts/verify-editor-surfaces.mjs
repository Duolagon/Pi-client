import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyEditorSurfaces({ application, page, project, agentDir, selectValue, selectControl, screenshots }) {
	const win = await application.browserWindow(page);
	const original = await win.evaluate(w => w.getBounds());
	const button = name => page.getByRole("button", { name, exact: true }).last();
	const input = name => page.getByRole("textbox", { name, exact: true }).last();
	const click = name => button(name).click();
	const resize = async width => {
		await win.evaluate((w, width) => w.setSize(width, 620), width);
		await page.waitForFunction(width => window.innerWidth === width && window.innerHeight === 620, width);
		// Electron can expose the new size before resize fires and React lays out the toolbar.
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		await page.waitForFunction(() => !document.documentElement.dataset.resizing);
	};
	const shot = async name => {
		if (!screenshots) return;
		await mkdir(screenshots, { recursive: true });
		await page.screenshot({ path: join(screenshots, name + ".png"), scale: "css", animations: "disabled" });
	};
	try {
		await resize(780);
		await shot("home-780");
		for (const name of ["代码修改", "后台任务与 Worktree"]) {
			assert.ok(await button(name).locator("span").isVisible(), "Visible toolbar label " + name);
		}
		await click("设置");
		const settings = page.getByRole("dialog", { name: "设置与模型连接" });
		const navigate = async text => {
			const toggle = settings.getByRole("button", { name: "项目工具与扩展", exact: true });
			if (["自定义子 Agent", "MCP 服务器配置", "Skills 技能"].includes(text) &&
				await toggle.count() && await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
			await settings.getByText(text, { exact: true }).click();
		};
		for (const reducedMotion of ["reduce", "no-preference"]) {
			await page.emulateMedia({ reducedMotion });
			await navigate("连接与模型");
			const advanced = settings.getByRole("button", { name: /^高级设置/ });
			if (await advanced.getAttribute("aria-expanded") !== "true") await advanced.click();
			const custom = settings.getByRole("checkbox", { name: "使用自定义接口" });
			await custom.waitFor();
			await page.locator(".cc-smooth-collapse.is-expanded").filter({ has: page.locator('[aria-label="使用自定义接口"]') }).waitFor();
			await custom.evaluate(e => Promise.all(e.closest("form").getAnimations({ subtree: true })
				.filter(a => Number.isFinite(a.effect.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))));
			await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			await shot(reducedMotion === "reduce" ? "advanced-reduced" : "advanced");
			assert.ok(await custom.evaluate(e => {
				const r = e.parentElement.getBoundingClientRect();
				return r.bottom <= e.closest("form").querySelector(".cc-settings-footer").getBoundingClientRect().top;
			}), "Expanded connection settings should appear above the footer");
			if (reducedMotion === "reduce") {
				await settings.getByRole("button", { name: "关闭对话框" }).click();
				await settings.waitFor({ state: "hidden" });
				await click("设置");
			}
		}
		await navigate("预算与通知");
		const notifications = settings.getByRole("checkbox", { name: "任务桌面通知" });
		const originalNotifications = await notifications.isChecked();
		await notifications.click();
		await navigate("Multi 协作方案");
		await click("查看未保存的预算与通知");
		assert.equal(await notifications.isChecked(), !originalNotifications);
		await notifications.click();
		await navigate("Multi 协作方案");
		assert.ok(await button("保存并应用").evaluate(e => e.getBoundingClientRect().bottom <= innerHeight));
		await shot("profile");
		for (const [hub, field] of [["自定义子 Agent", "Agent 名称"], ["MCP 服务器配置", "名称"], ["Skills 技能", "Skill 名称"]]) {
			await navigate(hub);
			await input(field).waitFor();
			if (field === "Agent 名称") {
				await page.locator(".cc-agent-item").first().waitFor();
				for (const w of [821, 820, 800, 780]) {
					await resize(w);
					await page.waitForFunction(() => {
						const list = document.querySelector(".cc-agent-list").getBoundingClientRect();
						const row = document.querySelector(".cc-agent-item").getBoundingClientRect();
						return row.top >= list.top && row.bottom <= list.bottom && row.height >= 32;
					});
					await shot("agent-" + w);
				}
				await input("系统提示词").fill("仅审查已提交的改动。");
				await input(field).fill("reviewer-draft");
				await click("保存 Agent");
				await page.getByText("请填写描述。", { exact: true }).waitFor();
				assert.ok(await input("描述（模型据此决定何时委派）").evaluate(e => e === document.activeElement));
				await shot("missing");
			}
			if (field === "名称") {
				assert.ok(await page.locator(".cc-agent-list").evaluate(e => e.clientHeight > 70));
				await shot("mcp");
			}
			await input(field).fill("new-draft");
			await page.keyboard.press("Escape");
			await page.getByRole("dialog", { name: /^放弃未保存/ }).getByRole("button", { name: "取消", exact: true }).click();
			assert.equal(await input(field).inputValue(), "new-draft");
			await click("← 返回设置");
			if (field === "Agent 名称") await shot("discard");
			await click("放弃更改");
			await settings.getByRole("button", { name: "保存并应用" }).waitFor();
		}
		await navigate("Skills 技能");
		await input("Skill 名称").fill("ui-safety");
		await input("Skill 描述").fill("测试项目描述");
		await input("Skill 指令正文").fill("保留原文");
		await click("保存 Skill");
		await button("编辑 Skill ui-safety").waitFor();
		const directory = join(project, ".pi", "skills", "ui-safety");
		const guide = join(directory, "notes.txt");
		await writeFile(guide, "unchanged");
		await input("Skill 名称").fill("ui-safety");
		await input("Skill 描述").fill("重复");
		await input("Skill 指令正文").fill("不得覆盖");
		await click("保存 Skill");
		await page.getByRole("alert").filter({ hasText: "已有同名配置" }).waitFor();
		assert.match(await readFile(join(directory, "SKILL.md"), "utf8"), /保留原文/);
		assert.ok(await page.getByRole("alert").filter({ hasText: "已有同名配置" }).evaluate(e => {
			const box = e.getBoundingClientRect();
			return e.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
		}));
		assert.doesNotMatch(await page.getByRole("alert").filter({ hasText: "已有同名配置" }).innerText(), /remote method|Error:/);
		await shot("conflict");
		await click("编辑 Skill ui-safety");
		await click("放弃更改");
		await input("Skill 指令正文").fill("已修改");
		await click("更新 Skill");
		await button("保存 Skill").waitFor();
		await click("删除 Skill ui-safety");
		await button("确认删除 Skill ui-safety").waitFor();
		await shot("remove");
		await click("确认删除 Skill ui-safety");
		await page.getByText("已移除 (1)", { exact: true }).click();
		await shot("removed");
		await click("恢复");
		await button("编辑 Skill ui-safety").waitFor();
		assert.equal(await readFile(guide, "utf8"), "unchanged");
		assert.match(await readFile(join(directory, "SKILL.md"), "utf8"), /已修改/);
		await click("← 返回设置");
		// Exercise both commands through the packaged UI. Never connect to an external server.
		for (const isAgent of [true, false]) {
			await navigate(isAgent ? "自定义子 Agent" : "MCP 服务器配置");
			const name = isAgent ? "ui-guard-agent" : "ui-guard-mcp";
			const path = isAgent ? join(agentDir, "agents", name + ".md") : join(agentDir, "mcp.json");
			const fill = async value => {
				await click("新建");
				await input(isAgent ? "Agent 名称" : "名称").fill(name);
				await selectValue(selectControl(isAgent ? "保存位置" : "作用域"), "user");
				if (isAgent) {
					await input("描述（模型据此决定何时委派）").fill("仅审查改动");
					await input("系统提示词").fill(value);
				} else {
					await selectValue(selectControl("服务器状态"), "off");
					await selectValue(selectControl("传输方式"), "http");
					await input("URL").fill("http://127.0.0.1:1/" + value);
				}
				await click(isAgent ? "保存 Agent" : "保存并重载");
			};
			await fill("original");
			const item = page.locator(".cc-agent-item").filter({ hasText: name });
			await item.waitFor();
			const original = await readFile(path, "utf8");
			assert.match(original, /original/);
			await fill("unexpected");
			const conflict = page.getByRole("alert").filter({ hasText: "已有同名配置" });
			await conflict.waitFor();
			assert.doesNotMatch(await conflict.innerText(), /remote method|Error:/);
			assert.equal(await readFile(path, "utf8"), original);
			await shot(isAgent ? "agent-conflict" : "mcp-conflict");
			await item.click();
			await click("放弃更改");
			assert.match(await input(isAgent ? "系统提示词" : "URL").inputValue(), /original/);
			await click("← 返回设置");
		}
		await settings.getByRole("button", { name: "关闭对话框" }).click();
		await click("后台任务与 Worktree");
		for (const name of [/工作流/, /Worktrees/]) {
			await page.getByRole("tab", { name }).click();
			await click("返回任务列表");
			await page.locator(".cc-task-start").waitFor();
		}
		await page.getByRole("tab", { name: /任务清单/ }).click();
		await shot("todos");
		await click("插入清单示例");
		await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入任务"]')?.value.includes("创建任务清单"));
		await input("输入任务").fill("保留草稿");
		await click("后台任务与 Worktree");
		await page.getByRole("tab", { name: /定时唤醒/ }).click();
		await shot("cron");
		await click("插入定时示例");
		await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入任务"]')?.value === "保留草稿\n\n/loop 5m 检查状态");
		await input("输入任务").fill("");
		for (const theme of ["dark", "grail"]) {
			await click("设置");
			await navigate("权限与外观");
			await selectValue(selectControl("外观"), theme);
			await click("保存设置");
			await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
			await settings.waitFor({ state: "hidden" });
			await click("设置");
			const search = settings.getByRole("searchbox", { name: "搜索设置项" });
			await search.fill("skills");
			await navigate("Skills 技能");
			await button("编辑 Skill ui-safety").waitFor();
			await shot(theme + "-skills");
			await click("← 返回设置");
			assert.equal(await search.inputValue(), "skills");
			await settings.getByRole("button", { name: "关闭对话框" }).click();
		}
	} finally {
		await win.evaluate((w, bounds) => w.setBounds(bounds), original);
		await win.dispose();
	}
}
