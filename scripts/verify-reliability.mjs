import { verifyReviewFocus } from "./verify-execution-motion.mjs";
import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

// One disposable project. Exercise the actual packaged renderer, RPC and disk state.
// Run a single case with --reliability --case=queue (or crash, withdrawal, duplicate, path, clock, hide, parent, child, child-details).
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
	const restart = async (crash = false) => {
		const id = (await snapshot()).active.id;
		({ page, application } = await restartClient(crash));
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
		async "review-focus"() {
			const size = await page.evaluate(() => [innerWidth, innerHeight]);
			try {
				await resize(800, 760);
				await verifyReviewFocus(page);
			} finally {
				await resize(...size);
			}
		},
		async "job-steering"() {
			await page.evaluate(() => window.pi.saveSettings({ permission: "auto", theme: "light" }));
			await ready();
			try {
				await submit("下一步追问验证");
				await page.waitForFunction(async () => (await window.pi.snapshot()).state?.isStreaming === true);
				const end = Date.now() + 10000;
				while (!await access(join(project, "step.started")).then(() => true, () => false)) {
					assert.ok(Date.now() < end, "foreground tool failed to start");
					await page.waitForTimeout(50);
				}
				const question = "当前作业进度如何";
				await input().fill(question);
				await input().press("Enter");
				await page.getByRole("region", { name: "排队的指令" }).getByText(question).waitFor();
				assert.deepEqual((await snapshot()).queuedPromptGroups.steering, [question]);
				await writeFile(join(project, "step.finish"), "");
				await page.getByText("已在第一个工具结束后收到追问", { exact: true }).waitFor();
				await idle();
				const state = await snapshot();
				assert.deepEqual(state.queuedMessages, []);
				assert.equal(state.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes(question)).length, 1);
				assert.doesNotMatch(JSON.stringify(state.messages), /未在下一步收到追问/);
			} finally {
				await page.evaluate(() => window.pi.saveSettings({ permission: "ask", theme: "light" }));
			}
		},
		async "job-progress"() {
			await page.evaluate(() => window.pi.saveSettings({ permission: "auto", theme: "light" }));
			await ready();
			const id = (await snapshot()).active.id;
			const jobs = () => page.evaluate(id => window.pi.monitors.list(id), id);
			try {
				await submit("后台作业与前台轮询验证");
				const status = page.getByRole("region", { name: "本轮本机后台命令" });
				await status.getByText(/进度 1\/2/).waitFor({ timeout: 8000 });
				await idle();
				const pending = await jobs();
				assert.equal(pending.length, 1);
				assert.equal(pending[0].status, "running");
				const state = await snapshot();
				assert.ok(state.messages.some(m => m.role === "toolResult" && m.details?.waiting_for === pending[0].id));
				assert.doesNotMatch(JSON.stringify(state.messages), /意外的轮询续轮/);
				await shot("progress");
				// Interrupt an unrelated new turn while the older job continues.
				// Its notification must not consume the paused question.
				await submit("停止生成验证");
				await page.locator(".cl-transcript").getByText(/^流式恢复验证：/).first().waitFor();
				const question = "为啥执行了这么久";
				await input().fill(question);
				await input().press("Enter");
				await page.getByRole("region", { name: "排队的指令" }).getByText(question).waitFor();
				await button("停止任务").click();
				await idle();
				const paused = page.getByText("1 条已暂停，需撤回后发送", { exact: true });
				await paused.waitFor();
				await status.getByText(/进度 1\/2/).waitFor();
				assert.equal((await jobs())[0].status, "running");
				await input().fill("进度查询期间保留的草稿");
				await application.evaluate(({ powerMonitor }) => {
					powerMonitor.emit("suspend");
					powerMonitor.emit("resume");
				});
				assert.ok((await jobs())[0].resumedAt);
				await writeFile(join(project, "job.finish"), "done");
				await page.getByText("已收到一次后台完成通知", {exact:true}).waitFor({timeout: 10000});
				await idle();
				assert.equal(await input().inputValue(), "进度查询期间保留的草稿");
				assert.equal((await jobs())[0].progress.completed, 2);
				const result = await snapshot();
				assert.equal(result.messages.filter(m => m.customType === "desktop_shell_event").length, 1);
				assert.equal(result.messages.filter(m => m.role === "user" && JSON.stringify(m.content).includes(question)).length, 0);
				assert.deepEqual(result.queuedMessages, [question]);
				await paused.waitFor();
				await shot("wake-paused");
				await button("撤回到输入框").click();
				await page.waitForFunction(q => document.querySelector('[aria-label="输入任务"]')?.value.includes(q), question);
				await input().fill("");
			} finally {
				await page.evaluate(() => window.pi.saveSettings({permission: "ask", theme: "light"}));
			}
		},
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
			await page.getByText("1 条已暂停，需撤回后发送", {exact:true}).waitFor();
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
		async crash() {
			const first = "停止生成验证";
			const queued = "强杀恢复 · 未执行的补充指令";
			await submit(first);
			await page.locator(".cl-transcript").getByText(/^流式恢复验证：/).first().waitFor();
			await input().fill(queued);
			await input().press("Enter");
			await page.getByRole("region", { name: "排队的指令" }).waitFor();
			const before = await snapshot();
			assert.deepEqual(before.queuedMessages, [queued]);
			assert.ok(before.turn?.active);
			const originalId = before.queuedPromptGroups.items.steering[0].id;
			await shot("kill-before");
			for (const crash of [true, false]) {
				await restart(crash);
				await button("撤回到输入框").waitFor();
				const current = await snapshot();
				assert.deepEqual(current.queuedMessages, [queued]);
				assert.equal(current.queuedPromptGroups.items.steering[0].id, originalId);
				assert.equal(current.queuedPromptGroups.items.steering[0].paused, true);
				const users = current.messages.filter(m => m.role === "user");
				assert.equal(users.length, 1);
				assert.ok(JSON.stringify(users[0].content).includes(first));
				assert.doesNotMatch(JSON.stringify(users[0].content), /pi-desktop-delivery|强杀恢复/);
				assert.equal(await input().inputValue(), "");
				assert.ok(!current.turn?.active);
			}
			await shot("kill-recovered");
			await button("撤回到输入框").click();
			await page.waitForFunction(text => document.querySelector('[aria-label="输入任务"]')?.value === text, queued);
			assert.deepEqual((await snapshot()).queuedMessages, []);
			await input().fill("");
		},
		async withdrawal() {
			const text = "待取回指令";
			const existing = "编辑中的草稿";
			const attachment = () => button("移除附件 note.txt");
			await submit("停止生成验证");
			await page.locator(".cl-transcript").getByText(/^流式恢复验证：/).first().waitFor();
			await input().fill(text);
			await page.getByLabel("选择附件", { exact: true }).setInputFiles({
				name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("local test attachment"),
			});
			await attachment().waitFor();
			await input().press("Enter");
			await button("撤回到输入框").waitFor();
			await button("停止任务").click();
			await idle();
			await input().fill(existing);
			for (const committed of [false, true]) {
				// Intercept only the synthetic profile's withdrawal transaction. The
				// renderer must never reach its acknowledgement before the kill.
				await page.evaluate(committed => {
					const put = IDBObjectStore.prototype.put;
					IDBObjectStore.prototype.put = function(value, key) {
						const request = put.call(this, value, key);
						if (this.name === "drafts" && Array.isArray(key) && key[1] === "withdraw") {
							const tx = this.transaction;
							tx.addEventListener(committed ? "complete" : "abort", event => {
								event.stopImmediatePropagation();
								document.body.dataset.transferBlocked = "true";
							}, { capture: true });
							if (!committed) queueMicrotask(() => tx.abort());
						}
						return request;
					};
				}, committed);
				await button("撤回到输入框").click();
				await page.waitForFunction(() => document.body.dataset.transferBlocked === "true");
				await restart(true);
				const expected = committed ? text + "\n\n" + existing : existing;
				await page.waitForFunction(value => document.querySelector('[aria-label="输入任务"]')?.value === value, expected);
				if (committed) {
					await attachment().waitFor();
					await button("撤回到输入框").waitFor({ state: "hidden" });
				} else {
					await button("撤回到输入框").waitFor();
					assert.equal(await attachment().count(), 0);
				}
				const state = await snapshot();
				assert.deepEqual(state.queuedMessages, committed ? [] : [text]);
				assert.equal(state.messages.filter(m => m.role === "user").length, 1);
				await shot(committed ? "withdraw-committed" : "withdraw-aborted");
			}
			await restart();
			await attachment().waitFor();
			assert.equal(await input().inputValue(), text + "\n\n" + existing);
			assert.deepEqual((await snapshot()).queuedMessages, []);
			await attachment().click();
			await input().fill("");
		},
		async duplicate() {
			const text = "引擎回执前退出验证";
			const files = () => button("移除附件 note.txt");
			await input().fill(text);
			await page.getByLabel("选择附件", { exact: true }).setInputFiles({
				name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic payload"),
			});
			await files().waitFor();
			await input().press("Enter");
			const withdraw = button("撤回到输入框");
			await withdraw.waitFor();
			await page.waitForFunction(async () => (await window.pi.snapshot()).engineStatus === "error");
			const state = await snapshot();
			assert.deepEqual(state.queuedMessages, [text]);
			assert.equal(state.messages.filter(m => m.role === "user").length, 0);
			const item = [...(state.queuedPromptGroups.items.steering ?? []), ...(state.queuedPromptGroups.items.followUp ?? [])][0];
			assert.equal(item.paused, true);
			assert.deepEqual(item.files, ["note.txt"]);
			await shot("engine-lost");
			const before = [await input().inputValue(), await files().count()];
			await withdraw.click();
			await withdraw.waitFor({ state: "hidden" });
			await shot("engine-restored");
			const check = async () => {
				assert.equal(await input().inputValue(), text);
				assert.equal(await files().count(), 1);
				assert.deepEqual((await snapshot()).queuedMessages, []);
			};
			await check();
			assert.deepEqual(before, ["", 0], "The paused queue exclusively owns the failed request");
			await restart();
			await files().first().waitFor();
			await check();
			await files().click();
			await input().fill("");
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
		async child(details) {
			await resize(780, 620);
			await page.evaluate(dir => window.pi.permissions.upsert({
				id: "e2e-long-path", scope: "project", project: dir, action: "allow", tool: "Agent",
			}), project);
			await submit(details ? "长路径子Agent审批面板验证 最长说明" : "长路径子Agent审批面板验证");
			await button("查看子 Agent 审批 (1)").waitFor();
			await page.locator(".cc-subagent-row").filter({ hasText: "E2E 子审批" }).click();
			await page.locator(".cc-subagent-view .cc-perm-scroll").waitFor();
			await button("终端").click();
			await button("关闭终端").waitFor();
			const preview = page.locator(".cc-subagent-view .cc-perm-scroll");
			const win = await application.browserWindow(page);
			const prefix = details ? "child-details-" : "child-";
			for (const [width, zoom] of [[780, 1], [850, 1], [920, 1], [1024, 1], [780, 1.25]]) {
				await resize(width, 620);
				if (zoom !== 1) {
					await win.evaluate((w, value) => w.webContents.setZoomFactor(value), zoom);
					await page.waitForFunction(() => innerWidth === 624 && innerHeight === 496);
				}
				if (zoom === 1) await shot(prefix + width);
				else {
					await settle();
					// Playwright clips the right and bottom edges at non-default Electron zoom.
					if (screenshots) {
						const bytes = await win.evaluate(async w => (await w.webContents.capturePage()).toPNG());
						await writeFile(join(screenshots, "quality-" + prefix + width + "-zoom.png"), Buffer.from(bytes));
					}
				}
				await canReach(button("拒绝"));
				await canReach(button("仅本次允许"));
				if (details) {
					const head = page.locator(".cc-subagent-view .cc-inline-approval-head h3");
					assert.match(await head.textContent(), /允许写入文件/);
					const file = page.locator(".cc-subagent-view .cc-perm-reason code");
					assert.match(await file.getAttribute("title"), /approval-queue-controller\.ts$/);
					await canReach(file);
					await canReach(head);
					const trigger = button("审批详情");
					await canReach(trigger);
					if (zoom > 1) {
						await trigger.focus();
						await page.keyboard.press("Enter");
						const dialog = page.getByRole("dialog", { name: "审批详情" });
						await dialog.waitFor();
						const full = await dialog.innerText();
						if (screenshots) {
							await settle();
							const bytes = await win.evaluate(async w => (await w.webContents.capturePage()).toPNG());
							await writeFile(join(screenshots, "quality-approval-details.png"), Buffer.from(bytes));
						}
						assert.ok(full.includes(details.reason), "The full hook reason must remain accessible");
						assert.ok(full.includes(details.path), "The entire path must remain accessible");
						const name = ("E2E 子审批 " + "数据导出工作表兼容性和工具链路异常的综合场景验证".repeat(7)).slice(0, 160);
						assert.ok(full.includes(name), "The 160-character task description must remain accessible");
						await page.keyboard.press("Escape");
						await dialog.waitFor({ state: "hidden" });
						await settle();
						assert.ok(await trigger.evaluate(el => el === document.activeElement), "Return focus to details");
						await canReach(button("仅本次允许"));
					}
				}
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
		async "child-details"() {
			// A real PreToolUse hook in the disposable agent directory supplies the long reason.
			// Only the synthetic output path can match this permission.
			const path = "src/" + "design-and-implementation/forms/layouts/".repeat(3)
				+ "components/composer/interaction/renderers/agent/child-task-viewer/approval-queue-controller.ts";
			const reason = "请核对目标路径与写入内容，确认这次变更符合当前任务范围再继续。".repeat(3) + "\n\n请确认变更范围。";
			await page.evaluate(async ({ project, reason, path }) => {
				const output = JSON.stringify({ hookSpecificOutput: {
					hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason,
				} });
				await window.pi.hooks.save({ event: "PreToolUse", scope: "user", matcher: "^Write$",
					command: "printf '%s' '" + output + "'" });
				await window.pi.permissions.upsert({ id: "e2e-child-file", scope: "project", project, action: "allow", tool: "write", path });
			}, { project, reason, path });
			await cases.child({ reason, path });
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
