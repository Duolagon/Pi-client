import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

/** Exercise the packaged renderer with the local provider and an isolated profile. */
export async function verifyDesktopLayout({ application, page, root, openMore, screenshots }) {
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
		await draft.fill("保留这份草稿");
		await add.press("ArrowDown");
		await page.waitForFunction(() => document.activeElement?.textContent === "添加附件");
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
		await page.locator(".cc-status-hud-trigger").click();
		await settle();
		const stats = await page.getByRole("region", { name: "会话遥测明细" }).boundingBox();
		assert.ok(stats.y >= 50 && stats.x >= 0 && stats.x + stats.width <= 780, JSON.stringify(stats));
		await page.keyboard.press("Escape");
		log("Keyboard navigation, compact HUD bounds and draft retention");
		await btn("设置").click();
		await btn("模型路由与评审").click();
		for (const name of ["狼人杀 · 自动核验", "圣杯祈愿 · 手动鉴定"]) {
			assert.equal(await page.getByRole("checkbox", { name, exact: true }).isChecked(), false);
		}
		await shot("review");
		await btn("取消").click();
		log("Both optional code review systems start disabled");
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
	} finally {
		await win.dispose();
	}
}
