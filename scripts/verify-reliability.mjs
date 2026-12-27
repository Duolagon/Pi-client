import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

// One disposable project. Exercise the actual packaged renderer, RPC and disk state.
// Run a single case with --reliability --case=queue (or path, clock, hide, parent, child).
export function reliabilityCases({ application, page, project, snapshot, ready, idle, submit, restartClient, screenshots } = {}) {
	const button = name => page.getByRole("button", { name, exact: true });
	const input = () => page.getByRole("textbox", { name: "输入任务", exact: true });
	const missing = name => assert.rejects(access(join(project, name)), { code: "ENOENT" });
	const settle = async () => {
		await page.evaluate(async () => {
			await document.fonts.ready;
			await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
			await Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime))
				.map(a => a.finished.catch(() => {})));
		});
	};
	const shot = async name => {
		await settle();
		if (screenshots) await page.screenshot({ path: join(screenshots, "quality-" + name + ".png"), scale: "css" });
	};
	const resize = async (width, height) => {
		const win = await application.browserWindow(page);
		await win.evaluate((w, size) => w.setSize(...size), [width, height]);
		await win.dispose();
		await page.waitForFunction(([w,h]) => innerWidth === w && innerHeight === h && !document.documentElement.dataset.resizing, [width,height]);
	};
	const fresh = async () => {
		const before = (await snapshot()).active.id;
		await button("新建会话").first().click();
		await page.waitForFunction(async id => (await window.pi.snapshot()).active?.id !== id, before);
		await ready();
		await input().waitFor();
	};
	const restart = async () => {
		const id = (await snapshot()).active.id;
		({ page, application } = await restartClient());
		await input().waitFor();
		assert.equal((await snapshot()).active.id, id);
	};
	const checklist = async (size = 3) => {
		await submit(size === 8 ? "八项任务清单验证" : "任务清单展示验证");
		await page.getByText("清单已更新。", { exact: true }).last().waitFor();
		await idle();
		await page.locator(".cc-pinned-todos-title").filter({ hasText: "1/" + size }).waitFor();
	};
	const waitForDecision = async () => {
		await submit("审批拒绝验证");
		await button("拒绝").waitFor();
		await settle();
	};
	// Check hit targets before Playwright has an opportunity to scroll them into view.
	const canReach = async locator => assert.ok(await locator.evaluate(el => {
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
	}), "Off-screen or obscured control: " + locator);
	const cases = {
		async queue() {
			const text = "重启前排队验证";
			await submit(text);
			await button("拒绝").waitFor();
			await page.getByRole("region", { name: "排队的指令" }).waitFor();
			await button("停止任务").click();
			await idle();
			await shot("stopped");
			assert.deepEqual((await snapshot()).queuedMessages, [text]);
			await page.reload();
			await ready();
			assert.deepEqual((await snapshot()).queuedMessages, [text]);
			await restart();
			await shot("recovered");
			const state = await snapshot();
			assert.deepEqual(state.queuedMessages, [text]);
			assert.equal(state.queuedPromptGroups.items.followUp[0].paused, true);
			assert.equal(state.messages.filter(m => m.role === "user").length, 0);
			await button("撤回到输入框").click();
			await page.waitForFunction(value => document.querySelector('[aria-label="输入任务"]')?.value === value, text);
			assert.deepEqual((await snapshot()).queuedMessages, []);
			await shot("withdrawn");
			await missing("wake.txt");
		},
		async path() {
			const text = "/tmp/project/README.md 请检查文档";
			await submit(text);
			await page.getByText("已处理后台唤醒。", { exact: true }).waitFor();
			await idle();
			await shot("path");
			const state = await snapshot();
			assert.equal(state.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes(text)).length, 1);
			assert.equal(state.messages.filter(m => m.role === "assistant" && JSON.stringify(m.content).includes("文档路径已收到。")).length, 1);
			assert.equal(await input().inputValue(), "");
			assert.equal(await button("关闭错误提示").count(), 0);
		},
		async clock() {
			await checklist();
			await page.locator(".cc-pinned-todos").getByText("已暂停").first().waitFor();
			await waitForDecision();
			await shot("clock");
			const progress = page.locator(".cc-pinned-todos");
			assert.doesNotMatch(await progress.innerText(), /已跑|约剩|正在运行测试/);
			assert.match(await progress.locator(".cc-pinned-todos-title").innerText(), /1\/3.*· 运行测试[\s\S]*已暂停/);
			assert.equal(await progress.locator(".is-live").count(), 0);
			await button("拒绝").click();
			await idle();
			await missing("denied.txt");
		},
		async hide() {
			await checklist();
			const dismiss = () => page.locator(".cc-pinned-todos-dismiss");
			await button("隐藏此清单").click();
			await page.reload();
			await ready();
			await page.locator(".cc-todo-update").nth(1).waitFor();
			assert.equal(await dismiss().count(), 0);
			await restart();
			await page.locator(".cc-todo-update").nth(1).waitFor();
			assert.equal(await dismiss().count(), 0);
			await shot("hidden");
			await checklist(8);
			await shot("replacement");
		},
		async parent() {
			await resize(780, 620);
			await checklist(8);
			await waitForDecision();
			await button("终端").click();
			await button("关闭终端").waitFor();
			await shot("parent");
			const port = page.locator(".cl-conversation > .cl-scroll");
			assert.ok(await port.evaluate(el => el.clientHeight >= 120), "An eight-item list collapsed the conversation");
			console.log("Parent transcript height:", await port.evaluate(el => el.clientHeight));
			await canReach(button("拒绝"));
			await canReach(button("仅本次允许"));
			await canReach(button("停止任务"));
			await canReach(page.locator(".cc-active-request .cc-code-line").first());
			const divider = page.getByRole("separator", { name: "调整终端面板高度" });
			const rect = await divider.boundingBox();
			await page.mouse.move(rect.x + rect.width / 2, rect.y + 2);
			await page.mouse.down();
			await page.mouse.move(rect.x + rect.width / 2, rect.y - 200);
			await page.mouse.up();
			await shot("parent-enlarged");
			assert.ok(Number(await page.evaluate(() => localStorage.getItem("pi.terminalHeight"))) > 350);
			await canReach(button("拒绝"));
			await canReach(button("仅本次允许"));
			await canReach(button("停止任务"));
			await canReach(page.locator(".cc-active-request .cc-code-line").first());
			await port.evaluate(el => { el.scrollTop = 0; });
			const jump = button("待确认 · 跳至审批");
			await jump.waitFor();
			await canReach(jump);
			await shot("jump");
			await jump.click();
			await settle();
			await canReach(button("拒绝"));
			await divider.dblclick();
			await button("拒绝").click();
			await idle();
			await button("关闭终端").click();
			await missing("denied.txt");
		},
		async child() {
			await resize(780, 620);
			await page.evaluate(dir => window.pi.permissions.upsert({
				id: "e2e-long-path", scope: "project", project: dir, action: "allow", tool: "Agent",
			}), project);
			await submit("长路径子Agent审批面板验证");
			await button("查看子 Agent 审批 (1)").waitFor();
			await page.locator(".cc-subagent-row").filter({ hasText: "E2E 子审批" }).click();
			await page.locator(".cc-subagent-view .cc-perm-scroll").waitFor();
			await button("终端").click();
			await button("关闭终端").waitFor();
			const preview = page.locator(".cc-subagent-view .cc-perm-scroll");
			const win = await application.browserWindow(page);
			for (const [width, zoom] of [[780, 1], [850, 1], [920, 1], [1024, 1], [780, 1.25]]) {
				await resize(width, 620);
				if (zoom !== 1) {
					await win.evaluate((w, value) => w.webContents.setZoomFactor(value), zoom);
					await page.waitForFunction(() => innerWidth === 624 && innerHeight === 496);
				}
				if (zoom === 1) await shot("child-" + width);
				else {
					await settle();
					// Playwright clips the right and bottom edges at non-default Electron zoom.
					if (screenshots) {
						const bytes = await win.evaluate(async w => (await w.webContents.capturePage()).toPNG());
						await writeFile(join(screenshots, "quality-child-" + width + "-zoom.png"), Buffer.from(bytes));
					}
				}
				await canReach(button("拒绝"));
				await canReach(button("仅本次允许"));
				if (zoom > 1) {
					const clipped = await page.evaluate(() => {
						const selectors = [".cc-subagent-view .cc-inline-approval-head h3",
							".cc-subagent-view .cc-tool-group-head", ".terminal-output form input"];
						return selectors.filter(selector => {
							const el = document.querySelector(selector);
							if (!el) return true;
							const r = el.getBoundingClientRect();
							if (r.top < 0 || r.bottom > innerHeight + 1 || r.height < 1) return true;
							for (let n = el.parentElement; n; n = n.parentElement) {
								if (getComputedStyle(n).overflowY === "visible") continue;
								const top = n.getBoundingClientRect().top + n.clientTop;
								if (r.top < top - 1 || r.bottom > top + n.clientHeight + 1) return true;
							}
							return false;
						});
					});
					assert.deepEqual(clipped, [], "Clipped controls at 125%: " + clipped);
					const hint = await page.locator(".terminal-output pre").evaluate(el => [el.scrollHeight, el.clientHeight]);
					console.log("Terminal hint required and available height:", ...hint);
					assert.ok(hint[0] <= hint[1] + 1, "Terminal hint is clipped at 125%");
				}
				const visible = await preview.evaluate(el => {
					// Intersect the code with every clipping ancestor, including the path area.
					let top = 0, bottom = innerHeight;
					for (let n = el; n; n = n.parentElement) {
						if (getComputedStyle(n).overflowY === "visible") continue;
						const y = n.getBoundingClientRect().top + n.clientTop;
						top = Math.max(top, y);
						bottom = Math.min(bottom, y + n.clientHeight);
					}
					return [...el.querySelectorAll(".cc-code-line")].filter(line => {
						const r = line.getBoundingClientRect();
						return r.top >= top - 1 && r.bottom <= bottom + 1 &&
							line.contains(document.elementFromPoint(r.x + 30, r.top + r.height / 2));
					}).length;
				});
				console.log("Child width, zoom, readable lines:", width, zoom, visible);
				assert.ok(visible >= 2, width + "px window shows only " + visible + " lines");
			}
			await win.evaluate(w => w.webContents.setZoomFactor(1));
			await win.dispose();
			await page.waitForFunction(() => innerWidth === 780);
			const path = page.locator(".cc-subagent-view .cc-perm-reason code");
			assert.match(await path.getAttribute("title"), /^src\/design-and-implementation.*approval-queue-controller\.ts$/);
			await path.focus();
			await page.keyboard.press("ArrowLeft");
			await page.waitForFunction(() => document.activeElement?.matches(".cc-perm-reason code") && document.activeElement.scrollLeft < 0);
			await preview.evaluate(el => { el.scrollTop = el.scrollHeight; });
			await canReach(preview.locator(".cc-code-line").nth(54));
			await button("拒绝").click();
			await button("关闭终端").click();
			await button("返回主会话").click();
			await missing("src/" + "design-and-implementation/forms/layouts/".repeat(3)
				+ "components/composer/interaction/renderers/agent/child-task-viewer/approval-queue-controller.ts");
		},
	};
	return { cases, fresh };
}

export async function verifyReliability(context) {
	const { cases, fresh } = reliabilityCases(context);
	const only = process.argv.find(arg => arg.startsWith("--case="))?.slice(7);
	if (only) assert.ok(Object.hasOwn(cases, only), "Unknown reliability case");
	let first = true;
	for (const [name, check] of Object.entries(cases)) {
		if (only && name !== only) continue;
		if (!first) await fresh();
		first = false;
		await check();
		console.log("✓ Reliability:", name);
	}
}
