import { verifyMultiConnections } from "./verify-multi-connections.mjs";
import assert from "node:assert/strict";
import { chmod, cp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const piModel = "desktop-demo/desktop-demo-1";
const writers = {
	"pi-model": piModel, codex: "fixture-large", claude: "sonnet",
	kimi: "kimi-k3", antigravity: "kimi-k3",
	"acp-auggie": "kimi-k3", "acp-gemini": "kimi-k3", "acp-github-copilot-cli": "kimi-k3",
	"acp-goose": "kimi-k3", "acp-opencode": "kimi-k3", "acp-qwen-code": "kimi-k3",
};
const acpArgs = {
	kimi: "acp", antigravity: "acp --sandbox --disable-telemetry", "acp-auggie": "--acp", "acp-gemini": "--acp",
	"acp-github-copilot-cli": "--acp", "acp-goose": "acp", "acp-opencode": "acp", "acp-qwen-code": "--acp --experimental-skills",
};
const reviews = { "pi-model": "claude", claude: "codex", codex: "pi-model" };

export async function verifyMultiRoles({ page, repo, root, project }) {
	const bin = join(root, "role-executors");
	await mkdir(bin);
	const fixtures = join(repo, "test", "fixtures");
	await cp(join(fixtures, "helpers"), join(bin, "helpers"), { recursive: true });
	await page.evaluate(async project => {
		await window.pi.selectProject(project);
		// The matrix selects its routes explicitly and never probes other installed CLIs.
		await window.pi.updateMultiProfile({ type: "detection", enabled: false });
	}, project);
	const discovered = await page.evaluate(() => window.pi.externalAgents.executors());
	assert.deepEqual(discovered.map(e => e.id).sort(), Object.keys(writers).filter(id => id !== "pi-model").sort(),
		"Every registered writer needs a role replay");
	assert.deepEqual(discovered.filter(e => e.capabilities.readOnly).map(e => e.id).sort(), ["claude", "codex"]);
	for (const { id, capabilities } of discovered) {
		if (!capabilities.readOnly) {
			await assert.rejects(page.evaluate(async id => {
				const { settings } = await window.pi.snapshot();
				await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme, multiAgent: { reviewer: { executor: id } } });
			}, id), /不支持只读审查/);
		}
		const source = id === "claude" ? "multi-claude-cli.mjs" : id === "codex" ? "external-codex.mjs" : "fake-kimi-acp.mjs";
		const executable = join(bin, id);
		await cp(join(fixtures, source), executable);
		await chmod(executable, 0o700);
		await page.evaluate(input => window.pi.externalAgents.configure(input), { id, enabled: true, executable });
	}

	async function turn(owner, instruction, expected) {
		await page.evaluate(({ owner, instruction }) => window.pi.sendPrompt(owner, { text: instruction, attachments: [] }), { owner, instruction });
		const deadline = Date.now() + 45_000;
		let last;
		while (Date.now() < deadline) {
			last = await page.evaluate(async instruction => {
				const snap = await window.pi.snapshot();
				const i = snap.messages.findLastIndex(m => m.role === "user");
				const content = snap.messages[i]?.content;
				const current = typeof content === "string" ? content : content?.filter(b => b.type === "text").map(b => b.text).join("\n");
				if (!current?.includes(instruction)) return {};
				const reply = snap.messages.slice(i + 1).findLast(m => m.role === "assistant");
				return { text: reply?.content?.filter(b => b.type === "text").map(b => b.text).join(""), error: reply?.errorMessage,
					running: snap.state?.isStreaming };
			}, instruction);
			if (last.error) throw new Error(instruction + " — " + last.error);
			if (!last.running && last.text) { assert.equal(last.text, expected, instruction); return; }
			await delay(100);
		}
		const tasks = await page.evaluate(owner => window.pi.externalAgents.list(owner), owner);
		throw new Error(`${instruction} timed out: ${JSON.stringify(tasks.map(t => [t.executor, t.status, t.error, t.pendingApprovals.map(a => a.toolName)]))}`);
	}

	const checks = [];
	for (const [writer, model] of Object.entries(writers)) {
		const reviewer = reviews[writer];
		const native = writer === "pi-model";
		const controller = native ? { model: { provider: "desktop-codex-cli", id: "fixture-large" }, nativeEffort: "max" }
			: { model: { provider: "desktop-demo", id: "desktop-demo-2" }, thinkingLevel: "medium" };
		const who = native ? "codex:fixture-large:max" : "pi:desktop-demo-2:medium";
		const profile = { controller, implementation: writer, executors: { [writer]: { model, effort: "high" } },
			allowed: [...new Set([writer, ...(reviewer ? [reviewer] : [])])],
			...(reviewer && { reviewer: { executor: reviewer, model: writers[reviewer], effort: "low" } }) };
		const owner = await page.evaluate(async profile => {
			const { settings } = await window.pi.snapshot();
			await window.pi.saveSettings({ permission: "auto", theme: settings.theme, multiAgent: profile });
			const { active } = await window.pi.newConversation();
			await window.pi.updateConversationMeta(active.id, { codingTier: "multi" });
			return active.id;
		}, profile);
		const token = writer + "-" + owner;
		const output = `wrote:${token}:${model.replace("desktop-demo/", "")}:high` + (writer in acpArgs ? `:${writer}:${acpArgs[writer]}` : "");
		await turn(owner, "ROLE_PARENT write " + token, who + " | completed | " + output);
		const tasks = await page.evaluate(owner => window.pi.externalAgents.list(owner), owner);
		assert.equal(tasks.length, 1);
		const [task] = tasks;
		assert.deepEqual([task.executor, task.model, task.effort, task.readOnly, task.output], [writer, model, "high", false, output]);
		assert.ok(task.worktreeId && task.changes?.files.some(f => f.path === "multi-role.txt"));
		assert.equal(await readFile(join(task.workingDirectory, "multi-role.txt"), "utf8"), `role-patch-${token}\n`);
		await assert.rejects(readFile(join(project, "multi-role.txt")), { code: "ENOENT" });
		checks.push(`Multi ${writer} implementation receives the configured route and returns its isolated change to the ${native ? "Codex" : "Pi"} controller`);
		if (reviewer) {
			const receipt = `reviewed:${token}:${writers[reviewer].replace("desktop-demo/", "")}:low`;
			await turn(owner, "ROLE_PARENT review " + task.id, who + " | completed | " + receipt);
			const [review] = (await page.evaluate(owner => window.pi.externalAgents.list(owner), owner)).filter(t => t.reviewOf === task.id);
			assert.deepEqual([review.executor, review.model, review.effort, review.readOnly, review.output, review.worktreeId],
				[reviewer, writers[reviewer], "low", true, receipt, undefined]);
			checks.push(`Multi ${reviewer} reviewer reads the original requirement and actual patch and returns its verdict to the controller`);
		}
	}
	checks.push(...await verifyMultiConnections(page, turn));
	return checks;
}
