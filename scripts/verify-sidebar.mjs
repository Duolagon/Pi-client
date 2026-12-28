import { verifySidebarPinned } from "./verify-sidebar-pinned.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Isolated local demonstration provider, including an actual application restart.
export async function verifySidebar({ page, project, root, openMore, submit, idle, restartClient, screenshots }) {
	const archive = await mkdtemp(join(tmpdir(), "pi360-work."));
	try {
		const side = () => page.getByRole("complementary", { name: "项目与会话" });
		const button = name => side().getByRole("button", { name, exact: true });
		const headings = () => side().locator(".pi-project-heading .cl-workspace-row").allInnerTexts();
		const options = () => button("会话列表选项");
		const shot = async name => {
			if (!screenshots) return;
			await page.mouse.move(580, 320);
			await side().screenshot({ path: join(screenshots, "sidebar-" + name + ".png"), scale: "css", animations: "disabled" });
		};
		const work = join(root, "website");
		await mkdir(work);
		await submit("请你帮我检查一下项目的构建失败原因。");
		await side().getByText("检查项目的构建失败原因", { exact: true }).waitFor();
		await idle();
		const manual = "帮我完成这个比赛https://example.org/competitions/demo/overview";
		const ids = await page.evaluate(async ({ project, work, archive, manual }) => {
			const original = (await window.pi.snapshot()).active.id;
			const pinned = (await window.pi.newConversation()).active.id;
			await window.pi.renameConversation(pinned, "终端工具执行审计");
			await window.pi.updateConversationMeta(pinned, { pinned: true });
			const parent = (await window.pi.selectProject(work)).active.id;
			await window.pi.renameConversation(parent, manual);
			const other = (await window.pi.newConversation()).active.id;
			await window.pi.renameConversation(other, "恢复中断的卡片转换");
			const audit = (await window.pi.selectProject(archive)).active.id;
			await window.pi.renameConversation(audit, "验收记录");
			await window.pi.selectProject(project);
			await window.pi.selectConversation(original);
			return { original, pinned, parent, audit };
		}, { work, project, archive, manual });
		await openMore("刷新会话");
		const row = id => side().locator('[data-conv-id="' + id + '"]');
		await row(ids.parent).waitFor();
		assert.equal(await row(ids.pinned).count(), 1);
		assert.equal(await side().locator(".history-pinned .cl-conv").count(), 1);
		assert.equal(await row(ids.audit).count(), 0);
		const auditToggle = button("临时验收项目 (1)");
		await auditToggle.click();
		await row(ids.audit).waitFor();
		await auditToggle.click();
		await row(ids.parent).hover();
		await button("会话操作：" + manual).click();
		await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
		const name = page.getByRole("textbox", { name: "会话名称" });
		assert.equal(await name.inputValue(), manual);
		await page.getByRole("button", { name: "精简标题" }).click();
		assert.equal(await name.inputValue(), "完成比赛 · demo");
		await page.keyboard.press("Escape");
		await name.waitFor({ state: "hidden" });
		assert.equal(await row(ids.parent).locator(".cl-conv-title").innerText(), manual);
		await button("website").dragTo(button("pi-client-demo"));
		assert.deepEqual(await headings(), ["website", "pi-client-demo"]);
		await button("收起 website").click();
		await row(ids.parent).waitFor({ state: "hidden" });
		({ page } = await restartClient());
		await button("展开 website").waitFor();
		assert.deepEqual(await headings(), ["website", "pi-client-demo"]);
		assert.equal(await row(ids.parent).count(), 0);
		for (let attempt = 0; attempt < 8; attempt++) {
			await options().click();
			await button("多选").click();
			await page.keyboard.press("Escape");
			await options().waitFor();
			assert.ok(await options().evaluate(el => document.activeElement === el));
		}
		await options().click();
		await button("多选").click();
		await side().getByRole("button", { name: /^全选/ }).click();
		assert.equal(await side().getByRole("checkbox", { checked: true }).count(), 2);
		await button("删除").click();
		const preview = page.getByRole("dialog").locator(".history-preview li");
		assert.equal(await preview.count(), 2);
		assert.doesNotMatch((await preview.allInnerTexts()).join(" "), /验收记录|完成这个比赛|卡片转换/);
		await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
		await button("取消").click();
		await button("展开 website").click();
		await row(ids.parent).waitFor();
		await shot("pinned");
		const before = await row(ids.pinned).boundingBox();
		await options().click();
		assert.equal((await row(ids.pinned).boundingBox()).y, before.y);
		await shot("options");
		await page.keyboard.press("Escape");
		assert.ok(await options().evaluate(el => document.activeElement === el));
		await verifySidebarPinned({ page, ids, side, button, headings, row, shot, openMore });
		// Use actual first prompts, never a mocked rename. Verify the stored title and
		// every sidebar label (including title/aria attributes) again after a full restart.
		const cases = [
			["请你查看https://example.org/dashboard?project=demo的访问权限", "查看访问权限 · example.org"],
			["请你查看https://example.org/dashboard?project=demo的计费明细", "查看计费明细 · example.org"],
			["登录 密码 DEMO123", "登录 密码 [已隐藏]"],
			["登陆到192.0.2.1 ll 246813579", "登录 [已隐藏]"],
		];
		const created = new Map();
		const verifyTitles = async () => {
			const snapshot = await page.evaluate(() => window.pi.snapshot());
			for (const [id, expected] of created) {
				assert.equal(snapshot.conversations.find(item => item.id === id)?.title, expected);
				assert.equal(await row(id).locator(".cl-conv-title").innerText(), expected);
			}
			assert.doesNotMatch(await side().innerHTML(), /DEMO123|192\.0\.2\.1|246813579|project=demo/);
		};
		for (const [message, expected] of cases) {
			await button("新建会话").click();
			await side().locator('[aria-current="page"] .cl-conv-title').filter({ hasText: /^新会话$/ }).waitFor();
			const id = await page.evaluate(async () => (await window.pi.snapshot()).active.id);
			await submit(message);
			await page.waitForFunction(async () => (await window.pi.snapshot()).active.title !== "新会话");
			await idle();
			created.set(id, expected);
		}
		assert.equal(created.size, cases.length);
		await verifyTitles();
		({ page } = await restartClient());
		await verifyTitles();
		await shot("titles");
		console.log("✓ Sidebar titles, rename cancellation, pinning, drag, restart, audit isolation and deletion scope");
	} finally {
		await rm(archive, { recursive: true, force: true });
	}
}
