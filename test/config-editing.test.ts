import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRegistry } from "../src/agent-definitions.ts";
import { McpRegistry } from "../src/mcp-registry.ts";
import { SkillRegistry } from "../src/skill-registry.ts";

async function setup(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-editor-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const project = join(root, "project");
	const options = { agentDir: () => join(root, "user") };
	await mkdir(project);
	await mkdir(options.agentDir());
	return { project, skills: new SkillRegistry(options), agents: new AgentRegistry(options), mcp: new McpRegistry(options) };
}

test("A removed skill keeps its auxiliary files and can be restored after a name collision", async t => {
	const { project, skills } = await setup(t);
	const input = { project, name: "review-draft", description: "test", body: "review", scope: "project" as const };
	const [item] = await skills.save(input);
	const base = join(project, ".pi", "skills", input.name);
	const file = join(base, "SKILL.md");
	const raw = await readFile(file, "utf8");
	await mkdir(join(base, "references"));
	await writeFile(join(base, "references", "guide.md"), "notes");
	await writeFile(join(base, "run.sh"), "original script");
	await skills.remove({ ...input, revision: item.revision });
	await assert.rejects(readFile(file), { code: "ENOENT" });
	await assert.rejects(skills.save({ ...input, revision: item.revision }), /已被移除/);
	assert.equal(await readFile(join(base, "references", "guide.md"), "utf8"), "notes");
	assert.equal(await readFile(join(base, "run.sh"), "utf8"), "original script");
	const [archive] = await skills.removed(project);
	await assert.rejects(skills.restore({ ...input, archive: "../SKILL.md" }), /无效/);
	await skills.save({ ...input, body: "another" });
	await assert.rejects(skills.restore({ ...archive, project }), /已有同名/);
	assert.match(await readFile(file, "utf8"), /another/);
	await skills.remove(input);
	await skills.restore({ ...archive, project });
	assert.equal(await readFile(file, "utf8"), raw);
});

test("Skill edits preserve unknown frontmatter and reject stale edits and removals", async t => {
	const { project, skills } = await setup(t);
	const input = { project, scope: "project" as const, name: "sample", description: "demo", body: "old", context: "fork" as const };
	const [old] = await skills.save(input);
	await writeFile(old.filePath, "---\nname: sample\ncontext: fork\ndescription: test\ncustom:\n  x: 1\n---\nold\n");
	await assert.rejects(skills.save(input), /已有同名/);
	await assert.rejects(skills.remove({ ...input, revision: old.revision }), /已更改/);
	const [latest] = await skills.list(project);
	await skills.save({ ...input, revision: latest.revision, body: "new", context: undefined });
	assert.match(await readFile(old.filePath, "utf8"), /context: fork\ndescription: "demo"\ncustom:\n  x: 1\n---\n\nnew/);
	await assert.rejects(skills.save({ ...input, revision: latest.revision }), /已更改/);
	await skills.save({ ...input, scope: "user" });
});

test("New agent and MCP names cannot replace existing definitions, stale writes fail", async t => {
	const { project, agents, mcp } = await setup(t);
	const input = { name: "sample", description: "custom", prompt: "original", scope: "user" as const };
	const list = await agents.save(project, input);
	const agent = list.find(item => item.name === input.name)!;
	assert.ok(agent.revision);
	await assert.rejects(agents.save(project, { ...input, prompt: "wrong" }), /已有同名/);
	await agents.save(project, { ...input, revision: agent.revision, prompt: "edited" });
	await assert.rejects(agents.save(project, { ...input, revision: agent.revision }), /已更改/);
	assert.match(await readFile(agent.source!, "utf8"), /edited/);
	const server = { name: "sample", transport: "http" as const, scope: "user" as const, url: "http://localhost:1/old", enabled: false };
	const [item] = await mcp.save(project, server);
	await assert.rejects(mcp.save(project, server), /已有同名/);
	await mcp.save(project, { ...server, revision: item.revision, url: "http://localhost:1/new" });
	await assert.rejects(mcp.save(project, { ...server, revision: item.revision }), /已更改/);
	assert.equal((await mcp.list(project))[0].url, "http://localhost:1/new");
});
