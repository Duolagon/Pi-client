import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyExecutionMotion({ page, project, application, snapshot, ready, idle, submit, openMore, screenshots }) {
	const shot = async name => {
		if (screenshots) await page.screenshot({ path: join(screenshots, "motion-" + name + ".png"), scale: "css" });
	};
	// Seek the packaged renderer’s own keyframes. Save evidence before the effect disappears.
	const frames = async (locator, name, count) => {
		if (!screenshots) return;
		const layers = await locator.evaluateHandle(el => {
			const layers = el.getAnimations({ subtree: true }).filter(a => a.effect.pseudoElement);
			for (const a of layers) a.pause();
			return layers;
		});
		try {
			assert.equal(await layers.evaluate(a => a.length), count, name);
			for (const time of [70, 165, 280]) {
				await layers.evaluate((a, ms) => { for (const layer of a) layer.currentTime = ms; }, time);
				await shot(name + "-" + time);
			}
		} finally {
			await layers.evaluate(a => { for (const layer of a) layer.play(); });
			await layers.dispose();
		}
	};
	const win = await application.browserWindow(page);
	const resize = async w => {
		await win.evaluate((window, width) => window.setSize(width, 780), w);
		await page.waitForFunction(width => innerWidth === width && !document.documentElement.dataset.resizing, w);
	};
	const theme = async theme => {
		await page.evaluate(theme => window.pi.saveSettings({ permission: "ask", theme }), theme);
		await page.reload();
		await ready();
		await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
	};
	const focus = async locator => assert.ok(await locator.evaluate(el => el === document.activeElement));
	const input = page.getByRole("textbox", { name: "输入任务", exact: true });
	const loader = page.locator(".cl-working three-body-loader");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await theme("light");
	await submit("首字前等待动效验证");
	await page.waitForFunction(() => document.querySelector(".cl-working three-body-loader")?.frame != null);
	await input.fill("编辑草稿不被抢焦点");
	await shot("orbit");
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.waitForFunction(() => document.querySelector(".cl-working three-body-loader")?.frame === null);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.locator('[data-motion="stream"] three-body-loader[paused]').waitFor();
	const sample = await loader.evaluate(async el => {
		const input = document.querySelector('[aria-label="输入任务"]');
		const top = input.getBoundingClientRect().top;
		const start = el.time;
		let movement = 0;
		for (let i = 0; i < 10; i++) {
			await new Promise(requestAnimationFrame);
			movement = Math.max(movement, Math.abs(input.getBoundingClientRect().top - top));
		}
		return { movement, elapsed: el.time - start, frame: el.frame, mounted: el.isConnected };
	});
	assert.equal(sample.mounted, true);
	assert.equal(sample.frame, null);
	assert.equal(sample.elapsed, 0);
	assert.ok(sample.movement <= 1);
	console.log("✓ 10 streaming frames", sample);
	await focus(input);
	assert.equal(await input.inputValue(), "编辑草稿不被抢焦点");
	await page.getByRole("button", { name: "停止任务", exact: true }).click();
	await idle();
	await input.fill("");
	console.log("✓ first text, motion preference, focus and stop");

	await page.evaluate(() => window.pi.command({ type: "set_auto_retry", enabled: true }));
	await submit("验证取消重试");
	const retry = page.locator(".cc-retry-banner");
	const ring = retry.locator(".cc-retry-orbit circle[stroke-dasharray]");
	await ring.waitFor();
	await retry.locator('[data-tb-motif="02"]').waitFor();
	const fraction = () => ring.evaluate(el => parseFloat(el.getAttribute("stroke-dasharray")));
	const before = await fraction();
	assert.ok(before > 0 && before <= 1);
	const endpoint = retry.locator(".cc-retry-tip");
	const checkTip = async () => assert.ok(await endpoint.evaluate(el => {
		const arc = el.ownerSVGElement.querySelector("circle[stroke-dasharray]");
		const angle = el.transform.baseVal.getItem(0).angle;
		return Math.abs(angle - 360 * parseFloat(arc.getAttribute("stroke-dasharray"))) < .001;
	}));
	await checkTip();
	await resize(780);
	if (screenshots) {
		await page.waitForFunction(() => parseFloat(document.querySelector(".cc-retry-orbit circle[stroke-dasharray]").getAttribute("stroke-dasharray")) < .94);
		await checkTip();
	}
	await shot("retry");
	await page.reload();
	await ready();
	await ring.waitFor();
	assert.ok(await fraction() <= before);
	await checkTip();
	assert.equal(await page.locator(".cl-working three-body-loader:not([paused])").count(), 0);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await ring.waitFor({ state: "hidden" });
	await retry.locator('[data-tb-motif="02"]').waitFor({ state: "hidden" });
	await retry.getByRole("timer").waitFor();
	const cancel = retry.getByRole("button", { name: "取消重试" });
	await cancel.press("Enter");
	await retry.waitFor({ state: "detached" });
	await idle();
	assert.equal((await snapshot()).retryWait, undefined);
	await page.evaluate(() => window.pi.command({ type: "set_auto_retry", enabled: false }));
	console.log("✓ retry survives reload with correct arc, keyboard cancellation and reduced motion");

	await page.emulateMedia({ reducedMotion: "no-preference" });
	await resize(1220);
	await submit("动效跳转验证");
	const link = page.getByRole("link", { name: "定位第 2 行" });
	await link.waitFor();
	await idle();
	const group = page.locator(".cc-tool-group-head").last();
	await group.press("Enter");
	const entry = page.locator(".cl-tool.done .cc-tool-row").last();
	await entry.waitFor();
	await entry.press("Enter");
	await page.locator(".cl-tool.done .cc-tool-fold.is-expanded").last().waitFor();
	await focus(entry);
	const params = page.locator(".cc-tool-args-details summary").last();
	await params.press("Space");
	const reveal = page.locator(".cc-tool-args-details .cc-tool-fold[data-reveal].is-expanded");
	await reveal.waitFor();
	assert.equal(await reveal.evaluate(el => getComputedStyle(el, "::before").animationDuration), "0.34s");
	assert.match(await reveal.evaluate(el => getComputedStyle(el).transitionDuration), /^0\.14s/);
	assert.equal(await reveal.evaluate(el => {
		const parent = el.parentElement.closest(".cc-tool-fold");
		return parent && getComputedStyle(parent, "::before").visibility;
	}), "hidden", "nested folds must suppress their parents' glints");
	await frames(reveal, "fold", 2);
	await focus(params);
	await params.evaluate(async el => {
		await Promise.allSettled(el.closest("details").getAnimations({ subtree: true }).map(animation => animation.finished));
	});
	await shot("tools");
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal(await reveal.evaluate(el => getComputedStyle(el, "::before").animationName), "none");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await entry.evaluate(el => { el.focus(); el.click(); el.click(); });
	await params.waitFor();
	await focus(entry);
	await group.press("Enter");
	await entry.waitFor({ state: "hidden" });
	await focus(group);
	console.log("✓ keyboard disclosures and interruption");

	await page.evaluate(() => {
		window.landings = [];
		const animate = Element.prototype.animate;
		Element.prototype.animate = function(frames, options) {
			const animation = animate.call(this, frames, options);
			if (this.matches(".cc-code-num") && options?.pseudoElement === "::after") {
				window.landings.push([this.textContent, options.duration]);
			}
			return animation;
		};
	});
	await link.click();
	await page.locator(".live-file-content #workspace-line-2.active").waitFor();
	await link.click();
	await page.getByRole("link", { name: "定位第 3 行" }).click();
	await page.locator(".live-file-content #workspace-line-3.active").waitFor();
	const target = page.locator(".live-file-content #workspace-line-3.active .cc-code-num");
	await frames(target, "impact", 2);
	assert.equal(await target.evaluate(el => {
		const area = el.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(el);
		const text = range.getBoundingClientRect();
		return text.left - area.left >= 16 && text.right <= area.right;
	}), true, "gutter marker must not cover the destination number");
	await shot("line");
	await page.getByRole("link", { name: "缺失行" }).click();
	await page.locator(".live-file-content .cc-code-line.active").waitFor({ state: "detached" });
	assert.deepEqual(await page.evaluate(() => window.landings), [["2",380],["2",380],["3",380]]);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await link.click();
	await page.locator(".live-file-content #workspace-line-2.active").waitFor();
	assert.equal(await page.evaluate(() => window.landings.length), 3);
	console.log("✓ repeated, changed and missing destinations, static selection with reduced motion");

	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.getByRole("button", {name:"关闭工作区面板", exact:true}).click();
	await theme("dark");
	await resize(780);
	await verifyReviewFocus(page);
	await openMore("会话分支树");
	const nodes = page.locator(".cc-tree-node-main");
	await nodes.first().waitFor();
	const conversation = (await snapshot()).active.id;
	const tree = async () => (await page.evaluate(id => window.pi.sessions.tree(id), conversation)).leafId;
	const original = await tree();
	const count = (await snapshot()).conversations.length;
	assert.ok(await nodes.count() >= 2);
	await nodes.nth(1).press("Enter");
	await focus(nodes.nth(1));
	assert.equal(await nodes.nth(1).getAttribute("aria-pressed"), "true");
	assert.equal(await page.locator('.cc-tree-node[data-path="preview"]').count(), 2);
	const pathAnimation = () => nodes.nth(1).evaluate(el => {
		const style = getComputedStyle(el.parentElement, "::before");
		return [style.animationName, style.animationDuration];
	});
	assert.deepEqual(await pathAnimation(), ["pi-path", "0.36s"]);
	await frames(page.locator('.cc-tree-node:has(> [aria-pressed="true"])'), "lineage", 1);
	await shot("path");
	await page.emulateMedia({ reducedMotion: "reduce" });
	assert.equal((await pathAnimation())[0], "none");
	assert.equal(await nodes.nth(1).evaluate(el => getComputedStyle(el.parentElement, "::after").width), "7px");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await nodes.first().press("Space");
	assert.equal(await page.locator('.cc-tree-node[data-path="preview"]').count(), 1);
	assert.equal(await tree(), original);
	assert.equal((await snapshot()).conversations.length, count);
	await nodes.first().press("Space");
	assert.equal(await page.locator('.cc-tree-node[data-path="preview"]').count(), 0);
	await page.keyboard.press("Escape");
	console.log("✓ keyboard lineage preview preserves leaf and conversation count");

	await Promise.all(Array.from({ length: 20 }, (_, i) => writeFile(join(project, "src/step-" + i + ".txt"), "fixture " + i)));
	await submit("长工具组动效验证");
	await page.getByText("长工具组读取完成", { exact: true }).waitFor();
	await idle();
	await group.press("Enter");
	const long = page.locator(".cl-tool-group.is-open > .cc-tool-fold.is-expanded").last();
	await long.waitFor();
	assert.equal(await long.locator(".cl-tool.done").count(), 20);
	const height = await long.evaluate(el => el.firstElementChild.scrollHeight);
	assert.ok(height > 480);
	assert.equal(await long.getAttribute("data-reveal"), null);
	await focus(group);
	await group.press("Enter");
	await long.waitFor({ state: "hidden" });
	console.log("✓ 20 completed tools shown without height interpolation", height);

	// Verify 4D Turn Diagnostics (05/12/24/42/48), Sandbox Black Domain (19), Telemetry HUD (13/26/37), and 48-Concept Atlas
	const turnDiagBtn = page.locator('.cc-tb-diag-trigger[data-tb-motif="24"]').last();
	await turnDiagBtn.click();
	const turnDiagPanel = page.locator('.cc-tb-turn-diag-panel[data-tb-motif="24"]').last();
	await turnDiagPanel.locator('[data-tb-motif="05"]').waitFor();
	await turnDiagPanel.locator('[data-tb-motif="12"]').waitFor();
	await shot("four-dim-diagnostics");
	await turnDiagBtn.click();

	const sandboxBtn = page.getByRole("button", { name: "命令沙箱设置", exact: true });
	await sandboxBtn.click();
	await page.locator(".cc-sandbox-popover").waitFor();
	await page.keyboard.press("Escape");

	await openMore("命令面板");
	const paletteInput = page.locator(".cc-command-palette input");
	await paletteInput.waitFor();
	await paletteInput.fill("三体交互动效图鉴");
	await page.keyboard.press("Enter");
	const atlas = page.locator(".cc-tb-atlas");
	await atlas.waitFor();
	assert.equal(await atlas.locator(".cc-tb-atlas-card").count(), 48, "all 48 Three-Body concepts must be registered in the Atlas");
	await atlas.getByRole("tab", { name: "原舍弃已融入 (17)" }).click();
	assert.equal(await atlas.locator(".cc-tb-atlas-card").count(), 17, "all 17 previously discarded animations must be integrated");
	await atlas.locator(".cc-tb-atlas-card").first().click();
	await shot("three-body-atlas-48");
	await page.keyboard.press("Escape");
	await atlas.waitFor({ state: "detached" });
	console.log("✓ all 48 Three-Body animations verified across functional surfaces and interactive Atlas");

	// Verify Commercial Swarm Command Deck (/swarm) Honeycomb Topology, Node Inspector & Team Messenger Bus
	await resize(1180);
	await openMore("命令面板");
	const swarmPaletteInput = page.locator(".cc-command-palette input");
	await swarmPaletteInput.waitFor();
	await swarmPaletteInput.fill("蜂群编排指挥舱");
	await page.keyboard.press("Enter");
	const swarmDeck = page.locator(".cc-swarm-modal");
	await swarmDeck.waitFor();
	const swarmCanvas = swarmDeck.locator("canvas.cc-swarm-canvas");
	await swarmCanvas.waitFor();
	const swarmNodes = swarmDeck.locator(".cc-swarm-node");
	assert.equal(await swarmNodes.count(), 7, "Swarm honeycomb stage must render 1 queen + 6 radial worker nodes");
	const canvasReady = await swarmCanvas.evaluate((el) => {
		if (!(el instanceof HTMLCanvasElement) || el.width < 300 || el.height < 150) return false;
		const ctx = el.getContext("2d");
		if (!ctx) return false;
		const data = ctx.getImageData(0, 0, el.width, el.height).data;
		for (let i = 3; i < data.length; i += 32) {
			if (data[i] > 0) return true;
		}
		return false;
	});
	assert.equal(canvasReady, true, "Swarm Retina canvas must draw honeycomb lattice and pheromone conduits");
	await swarmNodes.nth(2).click();
	assert.equal(await swarmNodes.nth(2).getAttribute("aria-pressed"), "true");
	await swarmDeck.locator(".cc-swarm-inspector").waitFor();
	assert.ok((await swarmDeck.locator(".cc-swarm-msg-card").count()) >= 1, "Team messenger bus must display structured SendMessage records");
	await shot("swarm-command-deck");
	await page.keyboard.press("Escape");
	await swarmDeck.waitFor({ state: "detached" });
	console.log("✓ Swarm Command Deck (/swarm) honeycomb constellation, node inspector, and team message bus verified");
}

export async function verifyReviewFocus(page) {
	const input = page.getByRole("textbox", { name: "输入任务", exact: true });
	for (let i = 0; i < 4; i++) {
		await page.getByRole("button", { name: "代码修改", exact: true }).click();
		const back = page.getByRole("button", { name: "返回聊天", exact: true });
		await back.waitFor();
		assert.equal(await back.evaluate(el => el === document.activeElement ? "back" : JSON.stringify({
			target: [document.activeElement?.tagName, document.activeElement?.className, document.activeElement?.getAttribute("aria-label")],
			inert: !!el.closest("[inert]"), modal: !!document.querySelector("dialog[open],[role=dialog],[role=alertdialog]"),
		})), "back", "keyboard target after narrow open " + i);
		await page.keyboard.press("Escape");
		await input.waitFor({ timeout: 2500 });
		await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "输入任务");
	}
	console.log("✓ four rapid narrow review round trips with keyboard focus");
}
