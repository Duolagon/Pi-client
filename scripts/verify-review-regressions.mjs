import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

// Use the packaged application, local demo provider and a disposable project.
export async function verifyReviewRegressions({ application, page, project, snapshot, idle, submit, screenshots }) {
	const button = name => page.getByRole("button", { name, exact: true });
	const key = name => page.keyboard.press(name);
	const focused = locator => locator.evaluate(node => node === document.activeElement);
	const shot = async name => {
		// An element can pass Playwright's visibility check while the entire
		// window has scrolled off screen. Check before a click can scroll it back.
		assert.equal(await page.locator(".desktop-app.live-app").evaluate(el => el.scrollTop), 0, name);
		await page.getByText("同步中…", { exact: true }).first().waitFor({ state: "hidden" });
		await page.evaluate(() => Promise.all(document.getAnimations()
			.filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => {}))));
		if (!screenshots) return;
		await page.screenshot({ path: join(screenshots, "review-" + name + ".png"), scale: "css", animations: "disabled" });
	};
	const missing = name => assert.rejects(access(join(project, name)), { code: "ENOENT" });
	const parent = (await snapshot()).active.id;
	const resize = async (width, height) => {
		const win = await application.browserWindow(page);
		await win.evaluate((w, size) => w.setSize(...size), [width, height]);
		await win.dispose();
		await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		await page.waitForFunction(() => !document.documentElement.dataset.resizing);
	};
	await resize(1280, 840);
	const search = page.getByRole("searchbox", { name: "搜索设置项" });
	await button("设置").click();
	await search.fill("pretooluse");
	await search.press("Enter");
	await page.getByRole("tab", { name: /Hooks/, selected: true }).waitFor();
	await shot("hooks");
	await button("← 返回设置").click();
	assert.equal(await search.inputValue(), "pretooluse");
	for (const alias of ["手动确认", "接受编辑", "计划模式", "全部放行", "只读", "只读模式", "默认拒绝", "不询问", "默认拒绝（未放行即拒绝）"]) {
		await search.fill(alias);
		await search.press("Enter");
		await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "默认权限");
	}
	await shot("permissions");
	await search.fill("");
	await button("取消").click();
	console.log("✓ Hooks navigation and short, full and legacy permission names");

	const deny = button("拒绝");
	const group = page.locator(".cl-tool-group").last();
	await submit("审批拒绝验证");
	await button("长期授权…").click();
	await button("管理规则").click();
	const rules = page.getByRole("tab", { name: /权限规则/, selected: true });
	await rules.waitFor();
	await shot("rules");
	await key("Escape");
	await rules.waitFor({ state: "hidden" });
	await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "长期授权…");
	await button("稍后处理").click();
	await button("继续处理审批").waitFor();
	assert.equal((await snapshot()).activity[parent], "approval");
	await group.locator(".cc-tool-group-head").click();
	await group.locator(".cc-tool-awaiting").waitFor();
	assert.doesNotMatch(await group.innerText(), /正在写入|已运行|结果不全/);
	assert.equal(await group.locator(".cc-eta-pill, .cc-dot.run").count(), 0);
	await shot("delay");
	await missing("denied.txt");
	await button("继续处理审批").click();
	await deny.click();
	await idle();
	await missing("denied.txt");
	console.log("✓ Rules, deferral, resumption and refusal keep UI and file state consistent");

	const stop = button("停止任务");
	const meter = page.locator(".cc-status-hud-trigger");
	const hud = page.locator(".cc-telemetry-hud");
	const input = page.getByRole("textbox", { name: "输入任务", exact: true });
	await submit("停止生成验证");
	await page.locator(".cl-working three-body-loader[active]").waitFor();
	await meter.click();
	await hud.waitFor();
	// Streaming hides Compact, and the request disclosure is present only after
	// metrics arrive. Check each actual stop instead of assuming three Tab keys.
	assert.ok(await focused(meter));
	const history = hud.locator(".cc-request-history > summary");
	if (await history.isVisible()) {
		await key("Tab");
		assert.ok(await focused(history));
	}
	await key("Tab");
	assert.ok(await focused(button("上下文分析")));
	await key("Tab");
	assert.ok(await focused(button("30 天统计")));
	await shot("tab-out");
	await key("Tab");
	await hud.waitFor({ state: "hidden" });
	assert.ok(await focused(meter));
	await key("Escape");
	await meter.click();
	await hud.waitFor();
	await key("Escape");
	await hud.waitFor({ state: "hidden" });
	assert.ok(await focused(meter));
	await shot("after-esc");
	assert.equal((await snapshot()).state.isStreaming, true);
	assert.ok(await stop.isVisible());
	await meter.click();
	await input.focus();
	await hud.waitFor({ state: "hidden" });
	assert.ok(await focused(input));
	await key("Escape");
	await idle();
	await page.getByText("已停止本轮回复。", { exact: true }).first().waitFor();
	console.log("✓ Tab and Escape close usage without cancelling, composer Escape still stops");

	await submit("连续写入审批验证");
	for (const name of ["one.txt", "two.txt"]) {
		await page.locator(".cc-active-request").getByText(name, { exact: true }).waitFor();
		await group.locator(".cc-tool-group-head").filter({ hasText: "2 步" }).waitFor();
		assert.doesNotMatch(await group.innerText(), /结果不全/);
		if (name === "one.txt") await group.locator(".cc-tool-group-head").click();
		await group.locator(".cc-tool-awaiting").waitFor();
		if (name === "one.txt") await group.locator(".cl-tool.queued").getByText("待执行", { exact: true }).waitFor();
		else await group.locator(".cl-tool.error").waitFor();
		assert.doesNotMatch(await group.innerText(), /结果不全|未收到结果/);
		await shot(name === "one.txt" ? "multi" : "multi2");
		await deny.click();
	}
	await idle();
	await missing("one.txt");
	await missing("two.txt");
	console.log("✓ Sequential write decisions never report incomplete results while queued");

	await submit("连续写入审批验证");
	await page.locator(".cc-active-request").getByText("one.txt", { exact: true }).waitFor();
	await button("仅本次允许").click();
	await page.locator(".cc-active-request").getByText("two.txt", { exact: true }).waitFor();
	await button("稍后处理").click();
	await button("继续处理审批").waitFor();
	await group.locator(".cc-tool-group-head").click();
	await group.locator(".cl-tool.waiting").filter({ hasText: "two.txt" }).waitFor();
	await group.locator(".cl-tool.queued").filter({ hasText: "one.txt" }).waitFor();
	assert.doesNotMatch(await group.innerText(), /正在写入|已运行|结果不全/);
	await missing("one.txt");
	await missing("two.txt");
	await shot("allow-first");
	await button("继续处理审批").click();
	await deny.click();
	await idle();
	assert.equal(await readFile(join(project, "one.txt"), "utf8"), "demo");
	await missing("two.txt");
	console.log("✓ First write remains queued through the second approval and only the approved file is written");

	await page.evaluate(proj => window.pi.permissions.upsert({
		id: "e2e-review-agent", scope: "project", project: proj, action: "allow", tool: "Agent",
	}), project);
	await submit("长预览子Agent审批面板验证");
	await button("查看子 Agent 审批 (1)").waitFor();
	await button("后台任务与 Worktree").click();
	await button("详情").click();
	const drawer = page.locator(".cc-task-transcript .cl-tool-group.waiting");
	await drawer.locator(".cc-tool-group-head").click();
	await drawer.locator(".cc-tool-awaiting").waitFor();
	assert.doesNotMatch(await drawer.innerText(), /正在写入|已运行/);
	await shot("drawer");
	await key("Escape");
	await drawer.waitFor({ state: "hidden" });
	await page.locator(".cc-subagent-row").filter({ hasText: "E2E 子审批" }).click();
	await page.locator(".cc-subagent-view .cl-tool-group.waiting").waitFor();
	const head = page.locator(".cc-subagent-view-head");
	await head.locator(".cc-subagent-meta").filter({ hasText: /tokens/i }).waitFor();
	for (const width of [780, 820, 960]) {
		await resize(width, 620);
		const layout = await head.evaluate(el => {
			const title = el.querySelector(".cc-subagent-view-title");
			const actions = el.querySelector(".cc-subagent-view-actions");
			const stop = actions.querySelector("button.danger").getBoundingClientRect();
			const a = title.getBoundingClientRect();
			const b = actions.getBoundingClientRect();
			return {
				overflow: [el, title, actions].some(node => node.scrollWidth > node.clientWidth + 1),
				overlap: a.right > b.left && a.bottom > b.top && b.bottom > a.top,
				stopVisible: stop.width > 0 && stop.right <= innerWidth && stop.bottom <= innerHeight,
			};
		});
		assert.deepEqual(layout, { overflow: false, overlap: false, stopVisible: true }, "Child approval at " + width);
		await shot("child-approval-" + width);
	}
	console.log("✓ Child title and actions fit 780, 820 and 960 pixel windows while awaiting approval");
	await resize(780, 620);
	await button("终端").click();
	const childView = page.locator(".cc-subagent-view");
	const preview = childView.locator(".cc-perm-scroll");
	const checkControls = async name => {
		await shot(name);
		const measurements = await childView.evaluate(view => {
			const h = selector => view.querySelector(selector).getBoundingClientRect().height;
			const controls = [...view.querySelectorAll(".cc-inline-approval .dialog-actions button, .cc-subagent-view-composer input")];
			const terminalY = document.querySelector(".cc-terminal-track").getBoundingClientRect().top;
			return {
				visible: controls.filter(el => {
					const r = el.getBoundingClientRect();
					return r.bottom <= terminalY && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
				}).map(el => el.textContent.trim() || el.getAttribute("aria-label")),
				transcript: h(".cl-scroll"), preview: h(".cc-perm-scroll"),
				recordVisible: (() => {
					const record = view.querySelector(".cc-tool-group-head");
					const r = record.getBoundingClientRect();
					return record.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
				})(),
			};
		});
		assert.deepEqual(measurements.visible, ["拒绝", "长期授权…", "仅本次允许", "向子 Agent 发送消息"], name);
		assert.ok(measurements.transcript > 0 && measurements.preview > 0 && measurements.recordVisible, JSON.stringify(measurements));
	};
	await button("关闭终端").waitFor();
	await checkControls("terminal");
	await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
	assert.ok(await preview.evaluate(el => {
		const lines = el.querySelectorAll(".cc-code-line");
		const last = lines[54]?.getBoundingClientRect();
		const clip = el.getBoundingClientRect();
		return el.scrollTop > 0 && last && last.top >= clip.top && last.bottom <= clip.bottom + 1;
	}), "The final line of the 55-line write must be readable without scrolling the approval controls away");
	await checkControls("terminal-scrolled");
	const divider = page.getByRole("separator", { name: "调整终端面板高度" });
	const rect = await divider.boundingBox();
	await page.mouse.move(rect.x + rect.width / 2, rect.y + 2);
	await page.mouse.down();
	await page.mouse.move(rect.x + rect.width / 2, rect.y - 200);
	await page.mouse.up();
	assert.ok(Number(await page.evaluate(() => localStorage.getItem("pi.terminalHeight"))) > 350);
	await checkControls("terminal-enlarged");
	await divider.dblclick();
	await childView.getByRole("button", { name: "长期授权…", exact: true }).click();
	await page.getByRole("dialog", { name: "长期授权范围" }).waitFor();
	await button("取消").click();
	await page.getByRole("dialog", { name: "长期授权范围" }).waitFor({ state: "hidden" });
	await childView.getByRole("button", { name: "拒绝", exact: true }).click();
	await button("关闭终端").click();
	await button("返回主会话").click();
	await page.waitForFunction(async () => (await window.pi.tasks.list()).some(t =>
		t.title === "E2E 子审批" && t.status === "completed"));
	await idle();
	await missing("src/components/composer/interaction/renderers/agent/child-task-viewer/approval-queue-controller.ts");
	console.log("✓ Long child approval remains operable with the bottom terminal open");
	await resize(1280, 840);
	console.log("✓ Child decision is pending in both the task drawer and the child conversation");

	await submit("查看子任务时主会话等待审批");
	await page.getByText("已启动后台观察。", { exact: true }).waitFor();
	await idle();
	assert.equal(await button("关闭错误提示").count(), 0);
	assert.equal(await input.inputValue(), "");
	assert.equal((await snapshot()).messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes("查看子任务时主会话等待审批")).length, 1);
	const child = page.locator(".cc-subagent-row").filter({ hasText: "E2E 观察" });
	const attention = page.locator('.cc-attention-group[data-state="approval"] .cc-attention-row');
	await child.waitFor();
	await submit("审批拒绝验证");
	await deny.waitFor();
	assert.equal(await attention.count(), 0);
	await shot("parent");
	const inFrame = await deny.evaluate(el => {
		const rect = el.getBoundingClientRect();
		const viewport = el.closest(".cl-scroll").getBoundingClientRect();
		return rect.top >= Math.max(0, viewport.top) && rect.bottom <= Math.min(innerHeight, viewport.bottom);
	});
	assert.ok(inFrame, "The parent approval must be in the visible transcript before any auto-scroll");
	await child.click();
	await attention.waitFor();
	assert.equal((await snapshot()).activity[parent], "approval");
	const view = page.locator(".cc-subagent-view");
	const loader = view.locator(".cc-subagent-progress three-body-loader[active]");
	await loader.waitFor();
	await view.locator(".cl-transcript .cc-ai-text").first().waitFor();
	await shot("child");
	const body = await view.locator(".cl-transcript").boundingBox();
	const icon = await loader.boundingBox();
	assert.ok(Math.abs(body.x - icon.x) < 2, JSON.stringify({ body, icon }));
	assert.ok(await loader.evaluate(el => el.nextElementSibling.getBoundingClientRect().left - el.getBoundingClientRect().right >= 6));
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.waitForFunction(() => document.querySelector(".cc-subagent-progress three-body-loader")?.frame === null);
	await page.emulateMedia({ reducedMotion: null });
	await attention.click();
	await deny.waitFor();
	await attention.waitFor({ state: "hidden" });
	await page.waitForFunction(() => document.activeElement?.closest(".cc-active-request"));
	await button("收起侧栏").click();
	await child.click();
	await button("返回主会话处理审批").waitFor();
	await shot("child-collapsed");
	await button("返回主会话处理审批").click();
	await deny.click();
	await idle();
	await missing("denied.txt");
	await button("展开侧栏").click();
	await page.evaluate(id => window.pi.updateConversationMeta(id, { archived: true }), parent);
	await button("更多工具").click();
	await page.getByRole("menuitem", { name: "刷新会话", exact: true }).click();
	assert.equal((await snapshot()).active.archived, true);
	await submit("审批拒绝验证");
	await deny.waitFor();
	await child.click();
	await attention.waitFor();
	await shot("archived");
	await attention.click();
	await deny.click();
	await idle();
	await missing("denied.txt");
	console.log("✓ Parent approval stays accessible with either sidebar state and in archives, child progress aligns with transcript");
}
