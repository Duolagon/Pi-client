import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { createSiwcMock } from "../test/fixtures/siwc-auth-mock.ts";

// Install the mock only in the main process of the disposable Electron instance.
// The production build has no test OAuth origin, token overrides or network switch.
export async function verifySiwc({ application, page, root, project, submit, idle, snapshot, screenshots }) {
	await writeFile(join(project, "plan-proof.txt"), "ONLY_FROM_PI_READ");
	await application.evaluate(({ shell, safeStorage, app }, { fixture, root }) => {
		if (app.getPath("userData") !== root + "/desktop") throw Error("not a test profile");
		for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NODE_EXTRA_CA_CERTS"]) delete process.env[name];
		const mock = (0, eval)("(" + fixture + ")")();
		shell.openExternal = mock.openExternal;
		safeStorage.isEncryptionAvailable = () => true;
		safeStorage.encryptString = value => Buffer.from(value).reverse();
		safeStorage.decryptString = value => Buffer.from(value).reverse().toString();
		globalThis.planTest = { mock, calls: 0 };
		globalThis.fetch = async (url, options) => {
			if (String(url) === "https://api.openai.com/v1/models" && !globalThis.planTest.outage) {
				globalThis.planTest.outage = true;
				return new Response(null, { status: 503 });
			}
			if (String(url) !== "https://api.openai.com/v1/responses") return mock.fetch(url, options);
			const body = JSON.parse(options.body);
			const test = globalThis.planTest;
			const n = ++test.calls;
			if (body.store !== false || body.stream !== true || body.model !== "gpt-6.3-astra" ||
				new Headers(options.headers).get("authorization") !== "Bearer mock-access-1" || options.redirect !== "error") throw Error("bad request");
			const stream = new ReadableStream({ start(c) {
				const send = data => c.enqueue(Buffer.from("data: " + JSON.stringify(data) + "\n\n"));
				const response = {id:"resp_" + n, model:body.model};
				send({ type:"response.created", response:{ ...response, status:"in_progress" } });
				if (test.stall) {
					test.started = Date.now();
					const tick = () => send({type:"response.reasoning_summary_text.delta", delta:"PRIVATE_SENTINEL" + Date.now()});
					tick();
					const timer = setInterval(tick, 30_000);
					options.signal.addEventListener("abort", () => {
						test.duration = Date.now() - test.started;
						clearInterval(timer);
					}, { once:true });
					return;
				}
				const usage = { input_tokens: 300000, output_tokens: 1000 };
				const done = output => { send({type:"response.completed",response:{...response,status:"completed",output,usage}}); c.close(); };
				const id = "msg_" + n;
				const message = { type: "message", id, phase:"final_answer", content:[] };
				const text = value => done([{...message,content:[{type:"output_text",text:value}]}]);
				if (n === 2) {
					const group = body.tools.find(t => t.type === "namespace" && t.name === "pi");
					const name = group.tools.find(t => t.name.toLowerCase() === "read")?.name;
					send({type:"response.output_item.added",output_index:1,item:{id:"f",type:"function_call",name,namespace:"pi"}});
					send({type:"response.function_call_arguments.delta",output_index:1,item_id:"f",delta:JSON.stringify({path:"plan-proof.txt"})});
					test.allowTool = () => done([{ type:"reasoning", encrypted_content:"synthetic-reasoning", summary:[] },
						{ type:"function_call", namespace:"pi", name, call_id:"call_read1",arguments:JSON.stringify({path:"plan-proof.txt"}) }]);
					return;
				}
				if (n === 3) {
					test.read = body.input.some(m => m.type === "function_call" && m.namespace === "pi") && body.input.some(m => m.type === "function_call_output" && m.call_id === "call_read1" && m.output.includes("ONLY_FROM_PI_READ"));
					test.reasoning = body.input.some(m => m.encrypted_content === "synthetic-reasoning");
					text("工具已返回");
					return;
				}
				const preview = () => {
					send({type:"response.output_item.added",item:message,output_index:0});
					send({type:"response.output_text.delta",item_id:id,delta:"独立授权首段",output_index:0});
				};
				if (n !== 1) preview();
				if (n === 1) {
					test.preview = preview;
					test.complete = () => text("独立授权首段与结尾");
				}
				else if (n === 4) {
					send({ type:"response.failed", response:{...response,status:"failed",error:{code:"subscription_sharing_usage_limit_exceeded",message:"PRIVATE_SENTINEL"}} });
					c.close();
				} else options.signal.addEventListener("abort", () => { test.aborted = true; }, {once:true});
			}});
			const result = new Response(stream, n === 4 ? {headers:{"Content-Type":"text/event-stream"}} : {});
			Object.defineProperty(result, "url", { value:String(url) });
			return result;
		};
	}, { fixture: createSiwcMock.toString(), root });
	const button = name => page.getByRole("button", { name, exact:true });
	const exact = text => page.getByText(text, { exact:true });
	await button("设置").click();
	await button("ChatGPT 订阅").click();
	await button("使用 ChatGPT 登录").focus();
	await page.keyboard.press("Enter");
	await page.getByRole("alert").filter({ hasText: "503" }).waitFor();
	assert.equal(await button("连接并使用").count(), 0);
	assert.ok(await button("撤销未应用的授权").isVisible());
	await button("刷新状态").click();
	await button("知道了").click();
	assert.equal(await application.evaluate(() => globalThis.planTest.mock.logins.length), 1);
	await exact("GPT-6.3 Astra").first().waitFor();
	assert.ok(await button("撤销未应用的授权").evaluate(el => {
		const { x, y, width, height } = el.getBoundingClientRect();
		return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
	}));
	if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-connected.png"), scale:"css" });
	await button("连接并使用").click();
	await page.getByRole("dialog").waitFor({ state:"hidden" });
	assert.equal((await snapshot()).settings.chatgpt.transport, "direct");
	if (process.argv.includes("--siwc-stall")) {
		await application.evaluate(() => { globalThis.planTest.stall = true; });
		await submit("等待测试");
		await exact("正在推理").waitFor();
		await button("延长等待 2 分钟").waitFor({timeout:75_000});
		await page.reload();
		await button("延长等待 2 分钟").waitFor();
		await page.getByText(/连续三分钟没有可见正文/).first().waitFor({timeout:140_000});
		await idle();
		const [ms, calls] = await application.evaluate(() => [globalThis.planTest.duration, globalThis.planTest.calls]);
		assert.equal(calls, 1);
		assert.ok(ms >= 179_000 && ms < 190_000, String(ms));
		const failed = (await snapshot()).messages.at(-1);
		assert.equal(failed.stopReason, "error");
		assert.equal(failed.subscriptionUsageUnconfirmed, true);
		assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_SENTINEL/);
		if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-stall.png"), scale:"css" });
		console.log("✓ Packaged real-clock silent stream stopped after", ms, "ms without retry");
		return;
	}
	await submit("首段测试");
	await exact("已连接，等待正文").waitFor();
	const extend = button("延长等待 2 分钟");
	await extend.waitFor({timeout: 75_000});
	await page.getByText(/若无新进展，约 [56]\d 秒后自动停止/).waitFor();
	assert.ok(await extend.evaluate(el => {
		const r = el.getBoundingClientRect();
		return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
	}));
	await extend.focus();
	if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-wait.png"), scale:"css" });
	await page.keyboard.press("Enter");
	await exact("已延长等待 2 分钟").waitFor();
	await page.getByText(/若无新进展，约 1[78]\d 秒后自动停止/).waitFor();
	await application.evaluate(() => globalThis.planTest.preview());
	await exact("独立授权首段").waitFor();
	await page.waitForFunction(() => /^0[1-9]:/.test(document.querySelector(".cc-dock-timer")?.textContent ?? ""));
	const before = await page.locator(".cc-dock-timer").textContent();
	await page.reload();
	await exact("独立授权首段").waitFor();
	assert.ok(await button("停止任务").isVisible());
	await page.waitForFunction(() => document.querySelector(".cc-dock-timer")?.textContent !== "00:00");
	assert.ok((await page.locator(".cc-dock-timer").textContent()) >= before);
	assert.equal(await application.evaluate(() => globalThis.planTest.calls), 1);
	if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-reload.png"), scale:"css" });
	await application.evaluate(() => globalThis.planTest.complete());
	await exact("独立授权首段与结尾").waitFor();
	await idle();
	const first = await snapshot();
	assert.equal(first.messages.at(-1).usage.totalTokens, 301000);
	assert.equal(first.modelUsage.find(m => m.provider === "desktop-chatgpt").equivalent, 4.86);
	await submit("请读取 plan-proof.txt");
	await page.locator(".cc-dock-state-label").filter({hasText:/正在准备工具参数.*读取.*字符/}).waitFor();
	assert.equal(await application.evaluate(() => globalThis.planTest.calls), 2);
	await application.evaluate(() => globalThis.planTest.allowTool());
	await exact("工具已返回").waitFor();
	await idle();
	assert.deepEqual(await application.evaluate(() => [globalThis.planTest.read, globalThis.planTest.reasoning]), [true,true]);
	await submit("额度耗尽");
	await page.getByText(/订阅额度已达上限/).first().waitFor();
	await idle();
	assert.equal((await snapshot()).subscriptionAccount.blocked, true);
	assert.equal(await page.locator(".pi-plan-note a").getAttribute("href"), "https://chatgpt.com/settings/usage");
	if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-limit.png"), scale:"css" });
	await submit("暂停期间禁止自动重试");
	await idle();
	assert.equal(await application.evaluate(() => globalThis.planTest.calls), 4);
	await button("设置").click();
	await button("ChatGPT 订阅").click();
	await page.getByRole("dialog").getByText(/刷新无法确认剩余额度/).waitFor();
	await button("刷新状态").click();
	await page.getByRole("dialog").getByText(/刷新无法确认剩余额度/).waitFor({ state:"hidden" });
	await button("取消").click();
	await page.getByRole("dialog").waitFor({ state:"hidden" });
	await submit("停止测试");
	await exact("独立授权首段").last().waitFor();
	await button("停止任务").click();
	await idle();
	const stopped = page.locator(".cl-msg-ai").last();
	await stopped.locator(".cl-stopped").filter({hasText: /本次回复已停止。订阅用量未确认/}).waitFor();
	assert.equal(await page.locator(".cl-msg-error[role=alert]").count(), 0);
	const previous = page.locator(".pi-sub-history");
	assert.match(await previous.innerText(), /本轮订阅请求失败/);
	assert.doesNotMatch(await previous.innerText(), /后续订阅请求已成功/);
	assert.deepEqual(await application.evaluate(() => [globalThis.planTest.calls, globalThis.planTest.aborted]), [5,true]);
	if (screenshots) await page.screenshot({ path: join(screenshots, "siwc-stopped.png"), scale:"css" });
	const privateText = /mock-access|mock-refresh|offline-code|PRIVATE_SENTINEL|synthetic-reasoning/;
	assert.doesNotMatch(JSON.stringify(await snapshot()), privateText);
	for (const file of ["desktop.json", "chatgpt-siwc.bin", "logs/pi-desktop.log"])
		assert.doesNotMatch(await readFile(join(root, "desktop", file), "utf8"), privateText);
	await button("设置").click();
	await button("ChatGPT 订阅").click();
	await button("断开订阅").click();
	await button("断开订阅").last().click();
	await page.getByRole("dialog").waitFor({ state:"hidden" });
	assert.equal((await snapshot()).settings.chatgpt.enabled,false);
	assert.equal(await application.evaluate(() => globalThis.planTest.mock.revocations.length), 1);
	await button("设置").click();
	await button("ChatGPT 订阅").click();
	await button("使用 ChatGPT 登录").click();
	await exact("GPT-6.3 Astra").first().waitFor();
	assert.equal(await button("知道了").count(), 0);
	assert.ok(await application.evaluate(() => {
		const mock = globalThis.planTest.mock;
		return mock.logins.length === 2 && mock.logins.at(-1).searchParams.get("client_id") === mock.settings.clientId;
	}));
	await button("撤销未应用的授权").click();
	await button("撤销授权").click();
	await page.getByRole("dialog").waitFor({ state:"hidden" });
	assert.equal(await application.evaluate(() => globalThis.planTest.mock.revocations.length), 2);
	console.log("✓ Offline Sign in with ChatGPT, native streaming, Pi tool loop, pricing, quota, cancellation and logout");
}
