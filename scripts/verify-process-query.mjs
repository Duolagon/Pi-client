import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function verifyProcessQuery({ page, project, snapshot, ready, idle, submit, screenshots }) {
	if (process.platform !== "darwin") return;
	const configure = async offline => {
		await page.evaluate(sandboxOffline => window.pi.saveSettings({ permission: "auto", theme: "light",
			sandbox: true, sandboxOffline }), offline);
		await ready();
		assert.equal((await snapshot()).settings.sandbox, true);
	};
	await configure(false);
	const result = async label => {
		await page.getByText(label, { exact: true }).last().waitFor();
		await idle();
		return (await snapshot()).messages.findLast(item => item.role === "toolResult");
	};
	await submit("验证命令受限后的恢复");
	const receipt = await result("只读进程查询成功");
	assert.equal(receipt.toolName, "ProcessQuery");
	assert.equal(receipt.isError, false);
	const snapshotRow = JSON.parse(receipt.content[0].text).processes[0];
	assert.ok(snapshotRow.pid > 0 && snapshotRow.rss_kib > 0);
	assert.deepEqual(Object.keys(snapshotRow).sort(), ["cpu_percent", "elapsed", "memory_percent", "name", "pid", "ppid", "rss_kib"]);
	const failure = (await snapshot()).messages.findLast(item => item.role === "toolResult" && item.toolName === "bash");
	assert.equal(failure.isError, true);
	await page.getByText(/查询本机进程 1 次/).first().waitFor();
	assert.match(failure.content[0].text, /ProcessQuery/);
	console.log("✓ Masked ps error and real host process snapshot in isolated Pi session");

	await page.evaluate(project => window.pi.setProjectTrust({ project, decision: "trusted" }), project);
	await ready();
	for (const allow of [false, true]) {
		await submit(allow ? "验证单次命令允许" : "验证单次命令拒绝");
		const confirm = page.getByRole("button", { name: "仅本次执行", exact: true });
		await confirm.waitFor();
		await page.getByText("允许执行 bash（沙箱外，仅本次）？", { exact: false }).first().waitFor();
		assert.equal(await page.getByRole("button", { name: "长期授权…" }).count(), 0);
		const button = allow ? confirm : page.getByRole("button", { name: "拒绝", exact: true });
		await button.click({ trial: true });
		if (screenshots && !allow) {
			await mkdir(screenshots, { recursive: true });
			await page.screenshot({ path: join(screenshots, "process-approval.png"), animations: "disabled", scale: "css" });
		}
		await button.focus();
		await button.press("Enter");
		const response = await result(allow ? "本次已执行" : "本次已拒绝");
		assert.equal(response.isError, !allow);
		if (allow) assert.match(response.content[0].text, /^\s*\d+\s*$/);
		else assert.match(response.content[0].text, /未批准/);
	}
	await submit("验证授权未保留");
	assert.equal((await result("仍在沙箱内")).isError, true);
	await configure(true);
	await submit("验证离线只读查询");
	const offline = await result("离线进程查询成功");
	assert.equal(offline.toolName, "ProcessQuery");
	assert.equal(offline.isError, false);
	assert.equal((await snapshot()).messages.filter(item => item.role === "toolResult").at(-2).toolName, "ToolSearch");
	await submit("查看当前进程的 CPU 和内存占用");
	const direct = await result("已读取当前进程快照");
	assert.equal(direct.toolName, "ProcessQuery");
	assert.equal(direct.isError, false);
	assert.equal((await snapshot()).settings.sandboxOffline, true);
	console.log("✓ Single-use approval, rejection, sandbox restoration and offline read-only query");

	const before = (await snapshot()).messages.length;
	await submit("请帮我查询本机 PID 1234 的进程名、CPU 和常驻内存");
	const notice = page.getByRole("complementary", { name: "本机进程查询提示" });
	await notice.waitFor();
	await idle();
	const added = (await snapshot()).messages.slice(before);
	assert.equal(added.filter(m => m.role === "assistant").length, 1, "Never bill a retry");
	assert.equal(added.filter(m => m.role === "toolResult").length, 0, "Never silently execute a command");
	assert.equal(added.filter(m => m.customType === "desktop_process_capability").length, 1);
	assert.match(await notice.innerText(), /ProcessQuery.*1234/s);
	const copy = notice.getByRole("button", { name: "复制查询提示词" });
	await copy.click({ trial: true });
	await copy.focus();
	assert.ok(await copy.evaluate(el => el === document.activeElement));
	if (screenshots) await page.screenshot({ path: join(screenshots, "process-recovery.png"), animations: "disabled", scale: "css" });
	// Keep the system clipboard intact in an automated test.
	await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
		configurable: true, value: { writeText: async text => { window.fixtureQuery = text; } },
	}));
	await copy.press("Enter");
	await page.waitForFunction(() => !!window.fixtureQuery);
	assert.equal(await page.evaluate(() => window.fixtureQuery), added.find(m => m.customType === "desktop_process_capability").details.suggestion);
	assert.equal((await snapshot()).messages.length, before + added.length);
	console.log("✓ False unavailability gets a single visible keyboard-accessible recovery prompt, no automatic call");
}
