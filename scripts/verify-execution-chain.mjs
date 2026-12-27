// Exercise the packaged RPC, command wrappers, monitor and snapshot boundary.
// Only the disposable desktop-demo provider understands this fixture prefix.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const text = m => m.content.map(part => part.text).join("\n");

export async function verifyExecutionChain({ page, project, snapshot, ready, idle, until, screenshots, restartClient }) {
	if (process.platform !== "darwin") return;
	const configure = async sandboxOffline => {
		await page.evaluate(sandboxOffline => window.pi.saveSettings({ permission: "auto", theme: "light",
			sandbox: true, sandboxOffline }), sandboxOffline);
		await ready();
		assert.equal((await snapshot()).settings.sandbox, true);
	};
	await configure(false);
	const call = async (name, args) => {
		const state = await snapshot();
		const before = state.messages.length;
		// Use the actual composer admission path. Background completion can
		// wake the engine between a monitor read and submission.
		await page.evaluate(({ id, text }) => window.pi.sendPrompt(id, { text, attachments: [] }), {
			id: state.active.id, text: "本地执行链回归 " + JSON.stringify({ name, args }),
		});
		let result;
		await until(async () => {
			const state = await snapshot();
			assert.equal(state.pendingUI.length, 0, name + " unexpected prompt");
			result = state.messages.slice(before).find(m => m.role === "toolResult" && m.toolName === name);
			return result && !state.state?.isStreaming;
		}, "receipt for " + name + " " + JSON.stringify(args));
		await idle();
		const receipts = (await snapshot()).messages.slice(before).filter(m => m.role === "toolResult" && m.toolName === name);
		assert.equal(receipts.length, 1, name + " should execute once per submission");
		return result;
	};
	const shell = command => call("bash", { command });
	const manual = command => page.evaluate(command => window.pi.command({ type: "bash", command }), command);
	const check = (id, observed, status, code = 0) => {
		assert.ok(observed?.execution, id + " missing execution evidence");
		assert.equal(observed.execution.exitCode, code, id + " lost shell exit code");
		assert.equal(observed.execution.status, status, id);
		assert.equal(observed.exitCode ?? observed.exit_code, code, id + " changed raw exit code");
	};
	const git = (...args) => exec("git", args, { cwd: project, env: { ...process.env,
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
	await git("worktree", "add", "--detach", "wt", "HEAD");
	await git("init", "nested");
	await writeFile(join(project, "legal\\name.txt"), "keep");
	assert.match(text(await shell("pwd")), /pi-client-demo/);
	await git("-C", "nested", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
		"commit", "--allow-empty", "-m", "fixture");
	assert.match(text(await shell("pwd")), /pi-client-demo/);
	console.log("✓ New prompts after worktree, nested Git and POSIX backslash paths");

	await writeFile(join(project, ".env"), "SYNTHETIC_MARKER");
	const read = await call("read", { path: ".env" });
	assert.equal(read.isError, true);
	for (const command of ["cat .env", "/bin/sh -c 'cat .env'"]) {
		const receipt = await shell(command);
		assert.equal(receipt.isError, true, command);
		assert.doesNotMatch(text(receipt), /SYNTHETIC_MARKER/);
	}
	const envRead = await manual("cat .env");
	assert.notEqual(envRead.exitCode, 0);
	assert.doesNotMatch(envRead.output, /SYNTHETIC_MARKER/);
	assert.equal(await readFile(join(project, ".env"), "utf8"), "SYNTHETIC_MARKER");
	console.log("✓ Synthetic .env protected across native, manual and child Shell reads");

	const ps = "/bin/ps -p " + process.pid + " -o pid=";
	const test = "node --test test/greeting.test.mjs"; // intentionally fails
	await writeFile(join(project, "probe.sh"), "#!/bin/sh\n" + ps + " | head -1; echo CHECK_END\n");
	const cases = [
		["ps-pipe", ps + " | head -1; echo CHECK_END", "failed"],
		["top-chain", "/usr/bin/top -l 1 -pid " + process.pid + "; echo CHECK_END", "failed"],
		["ps-script", "/bin/sh probe.sh", "failed"],
		["ps-merged", ps + " 2>&1 | head -1", "failed"],
		["ps-silent", ps + " 2>/dev/null | head -1", "uncertain"],
		["missing-pipe", "cat audit-missing.txt | wc -l", "failed"],
		["missing-hidden", "cat missing 2>/dev/null | wc -l", "uncertain"],
		["test-tail", test + " | tail -10", "uncertain"],
		["test-echo", test + "; echo TEST_END", "failed"],
		["test-redirect", test + " > report.txt; echo TEST_END", "uncertain"],
		["blocked-write", "touch .env; echo CHECK_END", "failed"],
		["bad-ref", "git rev-parse --verify invalid-ref | head -1", "failed"],
		["fallback", ps + " || echo FALLBACK_OK", "completed"],
		["missing-fallback", "cat missing || cat src/greeting.mjs", "completed"],
		["stdout-decoy", 'echo "/bin/sh: /bin/ps: Operation not permitted"', "completed"],
		["stderr-decoy", 'echo "/bin/sh: /bin/ps: Operation not permitted" >&2', "completed"],
		["pipefail", "set -o pipefail; cat missing | wc -l", "failed", 1],
	];
	for (const [id, command, status, code] of cases) {
		const receipt = await shell(command);
		check(id, receipt.details, status, code);
		if (status !== "uncertain") assert.equal(receipt.isError, status === "failed", id);
		const raw = await manual(command);
		check(id + " manual", raw, status, code);
		if (id === "fallback") assert.match(raw.output, /FALLBACK_OK/);
	}
	console.log("✓ Raw exits and execution evidence agree across foreground and direct commands");
	await configure(true);
	const offline = await shell("curl --noproxy 127.0.0.1 -fsS --max-time 2 http://127.0.0.1:1/ | wc -c");
	check("offline curl", offline.details, "failed");
	await configure(false);
	const conversationId = (await snapshot()).active.id;
	for (const [id, command, status] of cases.filter(([id]) =>
		["ps-script", "missing-pipe", "test-tail", "fallback", "stderr-decoy"].includes(id))) {
		const launch = await call("bash", { command, run_in_background: true });
		const bash_id = launch.details?.shell_id;
		assert.ok(bash_id, text(launch));
		let record;
		await until(async () => {
			const all = await page.evaluate(id => window.pi.monitors.list(id), conversationId);
			record = all.find(r => r.id === bash_id);
			return record && record.status !== "running";
		}, id + " monitor");
		check(id + " monitor", record, status);
		const result = await call("BashOutput", { bash_id });
		check(id + " BashOutput", result.details, status);
	}
	console.log("✓ Background monitor and BashOutput agree");
	const group = page.locator(".cc-tool-group-head").last();
	const checkVisible = async (label, badge) => {
		await group.getByText(label, { exact: true }).waitFor();
		await group.focus();
		if (await group.getAttribute("aria-expanded") === "false") await group.press("Enter");
		await page.locator(".cl-tool-group").last().getByText(badge, { exact: true }).waitFor();
	};
	await shell("cat missing 2>/dev/null | wc -l");
	await checkVisible("结果不全", "待核实 · 退出码 0");
	const last = await shell("cat audit-missing.txt | wc -l");
	check("last receipt", last.details, "failed");
	await checkVisible("有失败步骤", "步骤失败 · 退出码 0");
	if (screenshots) {
		await mkdir(screenshots, { recursive: true });
		await page.screenshot({ path: join(screenshots, "execution-chain.png"), animations: "disabled", scale: "css" });
	}
	({ page } = await restartClient());
	const restored = (await snapshot()).messages.find(m => m.role === "toolResult" && m.toolCallId === last.toolCallId);
	check("restored receipt", restored?.details, "failed");
	assert.match(text(await shell("pwd")), /pi-client-demo/);
	console.log("✓ Fresh process restores execution evidence and accepts next turn");
	assert.equal((await shell("echo kept > outer.txt")).isError, false);
	await until(async () => (await page.evaluate(() => window.pi.git.list())).some(cp =>
		cp.excludedFiles >= 3 && cp.changes.some(change => change.path === "outer.txt")), "sealed partial checkpoint");
	await page.getByRole("button", { name: "更多工具", exact: true }).click();
	await page.getByRole("menuitem", { name: "检查点与回滚", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "检查点与代码回滚 (/rewind)" });
	await dialog.getByText(/个路径未纳入快照/).waitFor();
	const restore = dialog.getByRole("button", { name: "恢复已记录的改动" });
	await until(() => restore.isEnabled(), "restorable outer file");
	// A Playwright click can scroll a clipped action into view. Check it first.
	if (screenshots) await page.screenshot({ path: join(screenshots, "execution-checkpoint.png"), animations: "disabled", scale: "css" });
	assert.ok(await restore.evaluate(el => {
		const bounds = el.getBoundingClientRect();
		return bounds.height >= 28 && el.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
	}), "checkpoint action is unobstructed before scrolling");
	await restore.click({ trial: true });
	await restore.focus();
	assert.ok(await restore.evaluate(el => el === document.activeElement));
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "hidden" });
	assert.equal(await readFile(join(project, "outer.txt"), "utf8"), "kept\n");
	console.log("✓ Partial checkpoint is explicit and safe to dismiss");
}
