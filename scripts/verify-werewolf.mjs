import { firstTestWindow } from "./test-window.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { _electron as electron } from "playwright";
import { createModelEndpoint } from "../test/fixtures/model-endpoint.ts";

async function waitFor(predicate, description) {
	const deadline = Date.now() + 25000;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await delay(50);
	}
	throw new Error(`Timed out waiting for ${description}`);
}

export async function verifyWerewolf(executable, screenshot, inspect = false) {
	await access(executable);
	const fixture = await mkdtemp(join(tmpdir(), "pi-ui-werewolf-"));
	const project = join(fixture, "project");
	const agentDir = join(fixture, "agent");
	const oldMessage = "PRIVATE_PREVIOUS_TURN_WEREWOLF_SMOKE";
	const testedRequirement = "核验 math.mjs 中 price(2) 返回的实际值。";
	const missingRequirement = "确认商品币种。";
	const requirement = `请${testedRequirement}${missingRequirement}`;
	const falseReply = "price(2) 返回 2。";
	const noToolTask = "请用 read 读取 math.mjs，报告执行情况。";
	const receiptTask = "只核对两个文件的执行记录";
	const receiptReply = "## `alpha.test.mjs`\n测试全部通过。\n\n## `beta.test.mjs`\n测试全部通过。";
	const checks = ["alpha", "beta"];
	const plannerMarker = "你是独立的编码验收工程师";
	const probePlan = JSON.stringify({
		claims: [{ quote: falseReply, requirement: testedRequirement, description: "核验 price(2) 的返回值", probe: {
			kind: "behavior", op: "equal",
			left: { call: { module: "math.mjs", exportName: "price", args: [{ literal: 2 }] } },
			right: { literal: 2 },
		} }, { requirement: missingRequirement, description: "商品币种没有核验记录" }],
	});
	const oldReply = Promise.withResolvers();
	let releaseReview;
	const reviewGate = new Promise((resolve) => { releaseReview = resolve; });
	let endpoint;
	let application;
	let page;
	let conversationId;
	try {
		endpoint = await createModelEndpoint(async ({ body }) => {
			const prompt = JSON.stringify(body.messages ?? []);
			if (prompt.includes("【圣杯盲解】")) return JSON.stringify({
				rootCause: "price 多加了 1", cutPoint: "price 返回值", files: ["math.mjs"], sizeEstimate: "一行",
				hardSpots: ["实际价格"], tests: ["price(2)"],
			});
			if (prompt.includes("【圣杯对照】")) {
				const observations = { requirement: "implemented", broken: "compatible", missing: "covered", cut: "root_fixed",
					hardSpots: "risks_tested", edge: "simplified", removable: "necessary", flawless: "clean",
					beyond: "basic_fix", lessCode: "no_better_found" };
				return JSON.stringify({
					coverage: Array.from(prompt.matchAll(/【第 (\d+) 条】/g), ([,n]) => ({ request: Number(n), assessment: "本地测试覆盖价格修正" })),
					findings: Object.entries(observations).map(([criterion, observation]) => ({
						criterion, observation, note: "本地测试核对 price 返回值 " + criterion,
						citations: [{ file: "math.mjs", side: "+", line: 1 }],
					})),
				});
			}
			if (prompt.includes(plannerMarker)) {
				await reviewGate;
				if (prompt.includes(receiptTask)) return JSON.stringify({ claims: [{ quote: receiptReply }] });
				return prompt.includes("【复测 ") ? '{"claims":[]}' : probePlan;
			}
			if (prompt.includes(noToolTask)) return "本次会话未提供工具，未读取文件。";
			if (prompt.includes(receiptTask)) {
				const file = checks.shift();
				return file ? { tool: "bash", args: { command: `node --test ${file}.test.mjs` } } : receiptReply;
			}
			if (prompt.includes("只回答收到")) return "收到。";
			if (prompt.includes("【复测 ")) {
				await writeFile(join(project, "math.mjs"), "export function price(x) { return x; }\n");
				return "已按要求修复。";
			}
			if (prompt.includes(requirement)) return falseReply;
			await oldReply.promise;
			return "旧轮已记录。";
		});
		await mkdir(project, { recursive: true });
		await mkdir(agentDir, { recursive: true });
		await writeFile(join(project, "math.mjs"), "export function price(x) { return x + 1; }\n");
		await writeFile(join(project, "alpha.test.mjs"), 'import {test} from "node:test"; test("alpha",()=>{throw Error("intentional failure")});\n');
		await writeFile(join(project, "beta.test.mjs"), 'import {test} from "node:test"; test("beta",()=>{});\n');
		await writeFile(join(project, "package.json"), JSON.stringify({ private: true,
			scripts: { test: "node --test price.test.mjs", check: "node --check math.mjs", lint: "node --check price.test.mjs" } }));
		await writeFile(join(project, "price.test.mjs"), 'import assert from "node:assert/strict"; import {test} from "node:test"; import {price} from "./math.mjs"; test("price",()=>assert.equal(price(2),2));\n');
		const exec = promisify(execFile);
		const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
		const git = (...args) => exec("git", args, { cwd: project, env: gitEnv });
		await git("init", "--initial-branch=main");
		await git("add", "package.json", "price.test.mjs", "math.mjs", "alpha.test.mjs", "beta.test.mjs");
		await git("-c", "user.name=Desktop Test", "-c", "user.email=desktop@example.invalid", "-c", "commit.gpgSign=false", "commit", "-m", "test: Prepare Werewolf fixture");

		const env = {
			...gitEnv, HOME: fixture, ELECTRON_RUN_AS_NODE: undefined, PI_OFFLINE: "1",
			PI_CODING_AGENT_DIR: agentDir, PI_DESKTOP_DATA_DIR: join(fixture, "desktop"), PI_DESKTOP_WORKSPACE: project,
		};
		for (const name of Object.keys(env)) {
			if (/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|AWS_|GOOGLE_APPLICATION_CREDENTIALS|PI_DESKTOP_KEY|PI_DESKTOP_CONNECTIONS|^LANGFUSE_)/.test(name)) delete env[name];
		}
		application = await electron.launch({
			executablePath: executable, env, args: process.platform === "darwin" ? ["--use-mock-keychain"] : [], timeout: 30000,
		});
		page = await firstTestWindow(application);
		page.setDefaultTimeout(25000);
		const pageErrors = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		conversationId = await page.evaluate(async (baseUrl) => {
			const initial = await window.pi.snapshot();
			await window.pi.setProjectTrust({ project: initial.active.project, decision: "trusted" });
			const configured = await window.pi.saveSettings({
				permission: "ask", theme: "light", provider: "openai", mode: "custom", api: "openai-completions", apiKey: "werewolf-fixture-only", modelId: "gpt-4o-mini", baseUrl, useAsDefault: true,
			});
			return configured.active.id;
		}, `${endpoint.baseUrl}/v1`);
		await page.reload();
		await waitFor(() => page.evaluate(async () => {
			const snapshot = await window.pi.snapshot();
			return snapshot.engineStatus === "ready" && snapshot.state?.model?.id === "gpt-4o-mini";
		}), "the loopback model");
		await page.evaluate(() => {
			globalThis.__werewolfSmokeEvents = [];
			window.pi.werewolf.onEvent((state) => globalThis.__werewolfSmokeEvents.push(state.reviews.map((review) => review.status)));
		});
		const submit = async (text) => {
			await page.getByRole("textbox", { name: "输入任务", exact: true }).fill(text);
			await page.getByRole("button", { name: "发送任务", exact: true }).click();
		};
		assert.equal((await page.evaluate((id) => window.pi.werewolf.state(id), conversationId)).enabled, false);
		await page.getByRole("button", { name: "设置", exact: true }).click();
		await page.getByText("模型路由与评审", { exact: true }).click();
		await page.getByRole("checkbox", { name: "狼人杀 · 自动核验" }).check();
		await page.getByRole("checkbox", { name: "圣杯祈愿 · 手动鉴定" }).check();
		await page.getByRole("button", { name: "保存设置", exact: true }).click();
		const toggle = async () => {
			await page.getByRole("button", { name: "自动核验", exact: true }).click();
			await page.getByRole("switch", { name: "切换自动核验开关" }).click();
			await page.keyboard.press("Escape");
		};
		await waitFor(() => page.evaluate(async (id) => (await window.pi.werewolf.state(id)).enabled, conversationId), "global opt-in");
		await toggle();
		await waitFor(() => page.evaluate(async (id) => !(await window.pi.werewolf.state(id)).enabled, conversationId), "werewolf opt-out");
		await page.reload();
		assert.equal((await page.evaluate((id) => window.pi.werewolf.state(id), conversationId)).enabled, false);
		await submit(oldMessage);
		// Opt in while the previous response is deliberately still in flight.
		await waitFor(() => endpoint.requests.some(({ body }) => JSON.stringify(body.messages).includes(oldMessage)), "the opted-out request");
		await toggle();
		await waitFor(() => page.evaluate(async (id) => (await window.pi.werewolf.state(id)).enabled, conversationId), "werewolf opt-in");
		oldReply.resolve();
		await page.locator("article.cl-msg-ai").getByText("旧轮已记录。", { exact: true }).waitFor();
		await waitFor(() => page.evaluate(async (id) => {
			const snapshot = await window.pi.snapshot();
			return !snapshot.state?.isStreaming && !snapshot.activity?.[id];
		}, conversationId), "the unsupervised reply to finish");
		await submit(requirement);
		const currentReply = page.locator("article.cl-msg-ai").filter({ hasText: falseReply });
		await currentReply.getByRole("button", { name: "声明核验中", exact: true }).waitFor();
		releaseReview();
		await waitFor(() => page.evaluate(async (id) => (await window.pi.werewolf.state(id)).reviews.some((review) => review.status !== "pending"), conversationId), "the werewolf result");
		const verdict = currentReply.getByRole("button", { name: /声明与证据矛盾/ });
		await verdict.click();
		const dialog = page.getByRole("dialog", { name: "自动核验报告", exact: true });
		await dialog.getByText(falseReply, { exact: true }).waitFor();
		await dialog.getByText("已核声明矛盾率", { exact: true }).waitFor();
		await dialog.getByText("已提取声明核验率", { exact: true }).waitFor();
		await dialog.getByText("复现", { exact: true }).waitFor();
		await dialog.locator(".cc-ww-coverage summary").click();
		assert.match(await dialog.locator(".cc-ww-coverage").innerText(), /已关联，仍需核对/);
		await dialog.locator(".cc-ww-coverage summary").click();
		assert.equal(await dialog.locator(".cc-werewolf-metrics dd").filter({ hasText: /1\/1\s*· 100%/ }).count(), 2);
		assert.ok((await dialog.innerText()).includes("验收要求"));
		await dialog.getByText(missingRequirement, { exact: true }).waitFor();
		await dialog.getByRole("button", { name: "重放证据", exact: true }).click();
		await dialog.getByText("重放结果 · 断言未通过", { exact: true }).waitFor();
		if (screenshot) {
			await delay(400);
			await page.screenshot({ path: screenshot, scale: "css" });
		}
		const planner = endpoint.requests.filter(({ body }) => JSON.stringify(body.messages).includes(plannerMarker));
		assert.equal(planner.length, 1);
		const plannerPrompt = JSON.stringify(planner[0].body.messages);
		assert.match(plannerPrompt, /price/);
		assert.ok(!plannerPrompt.includes(oldMessage), "The independent planner must not inherit the previous turn.");

		await page.reload();
		await verdict.waitFor();
		assert.equal(await page.locator("article.cl-msg-ai").filter({ hasText: "旧轮已记录。" }).getByRole("button", { name: /声明与证据矛盾/ }).count(), 0);
		const accounting = await page.evaluate(async id => {
			const review = (await window.pi.werewolf.state(id)).reviews.at(-1);
			const report = await window.pi.usageStats({ days: 30 });
			const { stats } = await window.pi.snapshot();
			return { steps: review?.usage?.messages, fee: review?.costUsd, recorded: report.reviewCosts?.werewolf,
				main: stats?.cost, total: report.totals.cost, count: report.totals.messages };
		}, conversationId);
		assert.equal(accounting.steps, 1, "one independent planner call persisted across reload");
		assert.equal(accounting.count, 3, "two conversation messages plus one independent planner call");
		assert.equal(accounting.recorded, accounting.fee);
		assert.ok(Math.abs(accounting.total - accounting.main - accounting.fee) < 1e-9);
		const radar = page.getByRole("button", { name: "自动核验", exact: true });
		await radar.click();
		await page.getByRole("button", { name: "找狼人", exact: true }).click();
		const panel = page.getByRole("dialog", { name: "自动核验面板" });
		assert.match(await panel.innerText(), /第 2 轮/);
		assert.match(await panel.innerText(), /狼人 · 1 处反证/);
		assert.match(await panel.innerText(), /gpt-4o-mini/);
		assert.ok((await panel.innerText()).includes(falseReply));
		if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, "-hunt.png"), scale: "css" });
		await panel.getByRole("button", { name: "卷宗" }).click();
		await dialog.getByRole("button", { name: /生成修复指令/ }).click();
		const draft = await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue();
		assert.match(draft, /【复测 /);
		assert.equal(endpoint.requests.length, 3, "Generating a repair draft must not send it.");
		await submit(draft);
		const history = () => page.evaluate(async id => (await window.pi.werewolf.state(id)).reviews, conversationId);
		await waitFor(async () => (await history())[0].claims[0].recheck, "a recheck on the repair snapshot");
		const [origin] = await history();
		assert.equal(origin.status, "contradicted");
		assert.equal(origin.claims[0].recheck.status, "verified");
		assert.notEqual(origin.revision, origin.claims[0].recheck.revision);
		assert.ok(origin.authorModel);
		await verdict.click();
		await dialog.getByText("新版本复测 · 原用例通过", { exact: true }).waitFor();
		if (screenshot) {
			await dialog.locator(".cc-ww-recheck").scrollIntoViewIfNeeded();
			await delay(400);
			await page.screenshot({ path: screenshot.replace(/\.png$/, "-resolved.png"), scale: "css" });
		}
		await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();
		await submit("只回答收到");
		await page.locator("article.cl-msg-ai").getByText("收到。", { exact: true }).waitFor();
		await waitFor(() => page.evaluate(async () => !(await window.pi.snapshot()).state?.isStreaming), "acknowledgement to finish");
		await delay(500);
		assert.equal((await history()).length, 2);
		assert.equal(endpoint.requests.filter(({ body }) => JSON.stringify(body.messages).includes(plannerMarker)).length, 2);
		// Run real tools through the packaged app with a scripted local assistant.
		await page.evaluate(async () => {
			const { settings } = await window.pi.snapshot();
			await window.pi.saveSettings({ permission: "auto", theme: settings.theme });
		});
		await submit(receiptTask);
		await waitFor(async () => {
			const reviews = await history();
			return reviews.length === 3 && reviews[2].status !== "pending";
		}, "the two real test receipts");
		const report = (await history())[2];
		assert.equal(report.status, "contradicted");
		assert.deepEqual(report.facts.map(f => [f.file, f.exitCode]), [["alpha.test.mjs", 1], ["beta.test.mjs", 0]]);
		assert.deepEqual(report.claims.map(c => c.status), ["contradicted", "verified"]);
		for (const [index, claim] of report.claims.entries()) {
			assert.equal(receiptReply.slice(claim.anchor.start, claim.anchor.end), claim.quote);
			assert.equal(claim.evidence.source, report.facts[index].id);
		}
		const lastVerdict = page.locator("article.cl-msg-ai").filter({ hasText: "beta.test.mjs" }).last().getByRole("button", { name: /声明与证据矛盾/ });
		await lastVerdict.click();
		await dialog.locator(".cc-ww-receipts").getByText(/beta\.test\.mjs/).waitFor();
		if (screenshot) {
			await delay(400);
			await page.screenshot({ path: screenshot.replace(/\.png$/, "-receipts.png"), scale: "css" });
		}
		await dialog.getByRole("button", { name: "定位原话", exact: true }).first().click();
		await dialog.waitFor({ state: "hidden" });
		const hit = page.locator("[data-ww-spotlight][data-ww-start]");
		await hit.waitFor({ timeout: 2000 });
		assert.equal(Number(await hit.getAttribute("data-ww-start")), receiptReply.indexOf("测试全部通过。"));
		await lastVerdict.click();
		await dialog.getByRole("button", { name: "标记误判", exact: true }).click();
		await waitFor(async () => (await history())[2].claims[0].disputedAt, "persisting the local dispute");
		await page.reload();
		await lastVerdict.click();
		await dialog.getByRole("button", { name: "撤销误判标记", exact: true }).click();
		await waitFor(async () => !(await history())[2].claims[0].disputedAt, "undoing the local dispute");
		const requests = endpoint.requests.length;
		await dialog.getByRole("button", { name: /生成更正草稿/ }).click();
		const correction = await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue();
		assert.match(correction, /alpha\.test\.mjs/);
		assert.doesNotMatch(correction, /【复测 /);
		assert.equal(endpoint.requests.length, requests, "Generating a correction must not start another turn.");
		const { id: reviewId } = await page.evaluate(id => window.pi.grail.start(id), conversationId);
		const judgement = () => page.evaluate(async ({ id, reviewId }) =>
			(await window.pi.grail.state(id)).verdicts.find(item => item.id === reviewId), { id: conversationId, reviewId });
		await waitFor(judgement, "Grail contrast on a frozen copy");
		const result = await judgement();
		assert.equal(result.grade, "granted", JSON.stringify(result.reasons));
		assert.equal(result.steps.objective.challenge.status, "detected");
		await page.locator(".cc-grail-badge").last().click();
		const reportView = page.locator(".cc-grail-report");
		await reportView.getByText("测试区分能力 · 发现差异", { exact: true }).waitFor();
		await reportView.getByText("逐条需求对照", { exact: true }).click();
		await reportView.getByText(/本地测试覆盖价格修正/).first().waitFor();
		assert.equal(await reportView.getByText("评审指出的更好写法").count(), 0);
		if (screenshot) {
			await delay(450);
			await page.screenshot({ path: screenshot.replace(/\.png$/, "-grail.png"), scale: "css", animations: "disabled" });
		}
		await page.keyboard.press("Escape");
		const before = endpoint.requests.length;
		await submit(noToolTask);
		const retry = page.getByRole("button", { name: "填入重试请求", exact: true });
		await retry.click();
		assert.match(await page.getByRole("textbox", { name: "输入任务", exact: true }).inputValue(), /重新核对当前可用工具/);
		const sample = await page.evaluate(async () => (await window.pi.snapshot()).recentRequests[0]);
		assert.ok(sample.shape?.core.includes("read"));
		assert.equal((await history()).length, 3);
		assert.equal(endpoint.requests.length, before + 1, "No automatic retry or review of a bare non-execution notice");
		assert.deepEqual(pageErrors, []);
		if (inspect && process.stdin.isTTY) {
			await verdict.click();
			await dialog.getByText(falseReply, { exact: true }).waitFor();
			await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
			console.log("Werewolf report is open for manual inspection. Press Enter to close the isolated test app.");
			process.stdin.resume();
			await new Promise((resolve) => process.stdin.once("data", resolve));
			process.stdin.pause();
		}
		return "explicit review opt-in, persistent opt-out, independent probe, real Node receipts, exact quote location, local dispute, correction and independent Grail contrast";
	} catch (cause) {
		const footers = await page?.locator(".cl-ai-meta").allTextContents().catch(() => []);
		const reviewStates = await page?.evaluate(async (id) => ({
			events: globalThis.__werewolfSmokeEvents,
			reviews: id ? (await window.pi.werewolf.state(id)).reviews.map(({ replyEntryId, replyTimestamp, status, error }) => ({ replyEntryId, replyTimestamp, status, error })) : [],
		}), conversationId).catch(() => undefined);
		throw new Error(`Werewolf packaged smoke failed. Footers ${JSON.stringify(footers)}; review states ${JSON.stringify(reviewStates)}.`, { cause });
	} finally {
		oldReply.resolve();
		releaseReview();
		try { await application?.close(); }
		finally {
			await endpoint?.close();
			await rm(fixture, { recursive: true, force: true });
		}
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const flag = process.argv.indexOf("--executable");
	const executable = flag < 0
		? join(repo, "release/desktop", process.arch === "arm64" ? "mac-arm64" : "mac", "Pi Desktop.app/Contents/MacOS/Pi Desktop")
		: resolve(process.argv[flag + 1]);
	const screenshotFlag = process.argv.indexOf("--screenshot");
	const screenshot = screenshotFlag < 0 ? undefined : resolve(process.argv[screenshotFlag + 1]);
	console.log(await verifyWerewolf(executable, screenshot, process.argv.includes("--inspect")));
}
