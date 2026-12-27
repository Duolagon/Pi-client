import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Run separately from the general UI suite. The last scenario deliberately
// terminates the local demo engine, after the pending decision has rendered.
export async function verifyApprovalBoundaries({ application, page, project, snapshot, ready, idle, submit, exitMarker, screenshots }) {
	const button = name => page.getByRole("button", { name, exact: true });
	const deny = button("拒绝");
	const decision = page.locator(".cc-active-request");
	const scroll = page.locator(".cl-conversation .cl-scroll").first();
	const attention = page.locator('.cc-attention-group[data-state="approval"] .cc-attention-row');
	const shot = async name => {
		if (screenshots) await page.screenshot({
			path: join(screenshots, "boundary-" + name + ".png"), scale: "css", animations: "disabled",
		});
	};
	const missing = name => assert.rejects(access(join(project, name)), { code: "ENOENT" });
	const parent = (await snapshot()).active.id;
	const win = await application.browserWindow(page);
	await win.evaluate(w => w.setSize(1024, 680));
	await win.dispose();
	await page.waitForFunction(() => innerWidth === 1024 && innerHeight === 680);
	await submit("并发唤醒验证");
	await page.getByText("已处理后台唤醒。", { exact: true }).waitFor();
	await page.getByText("并发提交已处理。", { exact: true }).waitFor();
	await idle();
	const race = await snapshot();
	assert.equal(race.messages.filter(m => m.role === "custom" && m.customType === "demo_wakeup").length, 1);
	assert.equal(race.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes("并发唤醒验证")).length, 1);
	assert.equal(race.messages.filter(m => m.role === "assistant" && JSON.stringify(m.content).includes("并发提交已处理。")).length, 1);
	assert.equal(race.queuedMessages?.length ?? 0, 0);
	assert.equal(await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue(), "");
	assert.equal(await button("关闭错误提示").count(), 0);
	await shot("wakeup");
	console.log("✓ An engine wakeup during prompt preparation processes the original request exactly once");

	for (let index = 0; index < 5; index++) {
		await submit("本地测试对话 " + (index + 1));
		await page.getByText("已收到补充指令，客户端与 Pi 引擎连接正常。", { exact: true }).nth(index).waitFor();
		await idle();
	}
	await submit("审批拒绝验证");
	await deny.waitFor();
	const jump = button("待确认 · 跳至审批");
	const leaveApproval = async () => {
		await scroll.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight - 201; });
		await page.waitForFunction(() => document.querySelector(".cc-active-request").getBoundingClientRect().top >=
			document.querySelector(".cl-conversation .cl-scroll").getBoundingClientRect().bottom);
		await jump.waitFor();
		assert.ok(await jump.evaluate(el => {
			const r = el.getBoundingClientRect();
			return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
		}));
	};
	const expectDecisionFocus = async () => {
		await page.waitForFunction(() => {
			const request = document.querySelector(".cc-active-request");
			const action = request?.querySelector(".primary-button");
			if (!action || !request.contains(document.activeElement)) return false;
			const { left, top, width, height } = action.getBoundingClientRect();
			return action.contains(document.elementFromPoint(left + width / 2, top + height / 2));
		});
		await jump.waitFor({ state: "hidden" });
	};
	await leaveApproval();
	await shot("reading");
	await jump.click();
	await expectDecisionFocus();
	await leaveApproval();
	await button("新建会话").first().click();
	await ready();
	await attention.waitFor();
	const other = (await snapshot()).active.id;
	const history = id => page.locator('.pi-project [data-conv-id="' + id + '"]');
	await history(parent).click();
	await deny.waitFor();
	await jump.waitFor();
	assert.ok(await scroll.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop > 140),
		"Opening ordinary history should preserve the reading position");
	await history(other).click();
	await attention.waitFor();
	await shot("attention");
	await attention.click();
	await deny.waitFor();
	await expectDecisionFocus();
	assert.equal((await snapshot()).activity[parent], "approval");
	await shot("returned");
	await deny.click();
	await idle();
	await missing("denied.txt");
	console.log("✓ Opening a pending decision from another conversation reveals and focuses its controls");

	await submit("混合工具排队验证");
	await decision.getByText("mixed.txt", { exact: true }).waitFor();
	const agent = page.locator(".cc-subagent-run-row").filter({ hasText: "延后检查" });
	await agent.waitFor();
	for (const deferred of [false, true]) {
		if (deferred) {
			await button("稍后处理").click();
			await button("继续处理审批").waitFor();
		}
		assert.match(await agent.innerText(), /待执行/);
		assert.doesNotMatch(await agent.innerText(), /未完成|启动中|失败/);
		assert.equal(await agent.locator(".cc-dot.run, .cc-shimmer-text").count(), 0);
		await shot(deferred ? "mixed-deferred" : "mixed");
	}
	await button("继续处理审批").click();
	await deny.click();
	await decision.filter({ hasText: "延后检查" }).waitFor();
	await agent.getByText("待确认", { exact: true }).waitFor();
	await shot("agent-decision");
	await deny.click();
	await page.getByText("混合批次已经结束。", { exact: true }).waitFor();
	await idle();
	await missing("mixed.txt");
	assert.doesNotMatch(await agent.innerText(), /待执行|待确认|启动中/);
	console.log("✓ A queued Agent progresses from waiting for a write to its own decision and final result");

	const noProposedProgress = async () => {
		assert.equal(await page.locator(".cc-pinned-todos, .cc-todo-update").count(), 0);
		assert.doesNotMatch(await page.locator("body").innerText(), /主界面渲染异常|创建了 2 项任务|正在核对结果/);
	};
	await submit("异常清单审批验证");
	await decision.getByText("invalid-todo.txt", { exact: true }).waitFor();
	await noProposedProgress();
	await page.reload();
	await ready();
	await decision.getByText("invalid-todo.txt", { exact: true }).waitFor();
	assert.equal((await snapshot()).pendingUI.length, 1);
	await noProposedProgress();
	await shot("invalid-reloaded");
	await deny.click();
	await page.getByText("异常清单验证结束。", { exact: true }).waitFor();
	await idle();
	await noProposedProgress();
	await missing("invalid-todo.txt");
	assert.ok((await snapshot()).messages.some(m => m.role === "toolResult" && m.toolName === "TodoWrite" && m.isError));
	console.log("✓ Invalid checklist items cannot block approvals, including after a window reload");

	// Repeat against an existing list in the other conversation. A rejected
	// replacement is not an empty checklist, including across a snapshot replay.
	await history(other).click();
	await page.waitForFunction(async id => (await window.pi.snapshot()).active.id === id, other);
	await ready();
	await submit("任务清单展示验证");
	const title = page.locator(".cc-pinned-todos-title").filter({ hasText: "运行测试" });
	await title.waitFor();
	await idle();
	await submit("异常清单审批验证");
	for (const reload of [false, true]) {
		if (reload) {
			await page.reload();
			await ready();
		}
		await decision.getByText("invalid-todo.txt", { exact: true }).waitFor();
		assert.match(await title.innerText(), /1\/3.*· 运行测试[\s\S]*已暂停/);
		assert.equal(await page.locator(".cc-todo-update").count(), 2);
	}
	await shot("confirmed-reloaded");
	await deny.click();
	await page.getByText("异常清单验证结束。", { exact: true }).waitFor();
	await idle();
	assert.equal(await page.locator(".cc-todo-update").count(), 2);
	await missing("invalid-todo.txt");
	await history(parent).click();
	await page.waitForFunction(async id => (await window.pi.snapshot()).active.id === id, parent);
	await ready();
	console.log("✓ Malformed replacements preserve the confirmed checklist and do not leak across conversations");

	await submit("审批期间引擎退出验证");
	await decision.getByText("exit-one.txt", { exact: true }).waitFor();
	assert.equal((await snapshot()).activity[parent], "approval");
	const group = page.locator(".cl-tool-group").last();
	const header = group.locator(".cc-tool-group-head");
	if (await header.getAttribute("aria-expanded") === "false") await header.click();
	const todo = page.locator(".cl-tool").filter({ hasText: "任务清单" }).last();
	await todo.getByText("待执行", { exact: true }).waitFor();
	await noProposedProgress();
	// A closing disclosure can still be mounted. Also check the fully expanded queued row.
	const pendingRow = todo.locator(".cc-tool-row");
	if (await pendingRow.getAttribute("aria-expanded") !== "true") await pendingRow.click();
	await todo.getByText("等待前序操作完成，清单尚未更新。", { exact: true }).waitFor();
	await noProposedProgress();
	await shot("before-exit");
	await writeFile(exitMarker, "exit", { flag: "wx" });
	await page.getByText(/Pi 进程已退出.*91/).first().waitFor();
	await decision.waitFor({ state: "hidden" });
	if (await header.getAttribute("aria-expanded") === "false") await header.click();
	await group.getByText("exit-two.txt", { exact: true }).first().waitFor();
	await todo.getByText("未收到结果", { exact: true }).first().waitFor();
	await noProposedProgress();
	await shot("exit");
	const state = await snapshot();
	assert.equal(state.engineStatus, "error");
	assert.equal(state.pendingUI.length, 0);
	assert.match(await group.innerText(), /结果不全|未收到结果/);
	assert.doesNotMatch(await group.innerText(), /正在写入|已运行|待执行|待确认/);
	assert.equal(await group.locator(".cc-eta-pill, .cc-dot.run, .cl-tool.queued, .cl-tool.running, .cl-tool.waiting").count(), 0);
	await missing("exit-one.txt");
	await missing("exit-two.txt");
	console.log("✓ Unexpected Pi exit clears running and queued UI without creating either file");
}
