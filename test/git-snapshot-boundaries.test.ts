import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs, { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { GitSnapshots } from "../src/git-snapshots.ts";
import { checkpointSummary } from "../src/renderer/turn-state.ts";

const exec = promisify(execFile);
async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-git-boundaries-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const project = join(root, "project");
	const data = join(root, "profile");
	const git = (...args: string[]) => exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
		"-c", "commit.gpgsign=false", ...args], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
	await mkdir(project);
	await git("init", "-q");
	await writeFile(join(project, "seed.txt"), "before");
	await git("add", "seed.txt");
	await git("commit", "-qm", "fixture");
	return { project, data, git, service: new GitSnapshots(data) };
}

test("creating a Git worktree mid-turn neither stalls sealing nor blocks the next prompt or its rollback", async t => {
	const { project, git, service, data } = await fixture(t);
	const initial = await service.begin(project, "chat");
	await git("worktree", "add", "--detach", "trees/wt", "HEAD");
	const nested = join(project, "trees/wt");
	await writeFile(join(nested, "seed.txt"), "child edit");
	await writeFile(join(project, "seed.txt"), "outer edit");
	const done = await service.finish(project, initial.id);
	assert.equal(done.excludedFiles, 1);
	assert.deepEqual(done.changes.map(x => x.path), ["seed.txt"]);
	assert.match(checkpointSummary(done), /未纳入|未记录/);
	const next = await service.begin(project, "chat");
	assert.equal(next.excludedFiles, 1);
	assert.equal(await service.hasWorktreeChanges(project, next.id), false);
	const fingerprint = await service.worktreeFingerprint(project, next.id, "chat");
	await writeFile(join(nested, "seed.txt"), "untouched");
	assert.equal(await service.worktreeFingerprint(project, next.id, "chat"), fingerprint);
	assert.equal((await service.diffToWorktree(project, next.id)).excludedFiles, 1);
	await service.finish(project, next.id);
	const script = `import { GitSnapshots } from ${JSON.stringify(new URL("../src/git-snapshots.ts",import.meta.url).href)};
	const [data, project, id] = process.argv.slice(1);
	console.log(JSON.stringify(await new GitSnapshots(data).restore(project, id)));`;
	const result = JSON.parse((await exec(process.execPath, ["--input-type=module", "-e", script, data, project, initial.id])).stdout);
	assert.equal(result.status, "restored");
	assert.equal(result.checkpoint.excludedFiles, 1);
	assert.equal(await readFile(join(project, "seed.txt"), "utf8"), "before");
	assert.equal(await readFile(join(nested, "seed.txt"), "utf8"), "untouched");
	assert.ok((await lstat(join(nested, ".git"))).isFile());
	await appendFile(join(project, ".git/info/exclude"), "\ntrees/wt/\n");
	assert.equal((await service.begin(project, "chat")).excludedFiles, undefined);
});

for (const committed of [false, true]) test("nested repositories are opaque before and after commit, committed=" + committed, async t => {
	const { project, git, service } = await fixture(t);
	await git("init", "nested");
	if (committed) await git("-C", "nested", "commit", "--allow-empty", "-qm", "first");
	const start = await service.begin(project, "chat");
	assert.equal(start.excludedFiles, 1);
	await writeFile(join(project, "nested/note"), "inner content");
	const done = await service.finish(project, start.id);
	assert.deepEqual(done.changes, []);
	await appendFile(join(project, ".git/info/exclude"), "\nnested/\n");
	assert.equal((await service.begin(project, "chat")).excludedFiles, undefined);
});

test("POSIX backslashes are excluded without allowing backslashes in a restore target or a forged manifest", {
	skip: process.platform === "win32",
}, async t => {
	const { project, data, service, git } = await fixture(t);
	const unusual = "ok\\name.txt";
	await writeFile(join(project, unusual), "original");
	await git("add", "--", unusual);
	const start = await service.begin(project, "chat");
	assert.equal(start.excludedFiles, 1);
	await writeFile(join(project, unusual), "later");
	await writeFile(join(project, "seed.txt"), "edited");
	const done = await new GitSnapshots(data).finish(project, start.id);
	assert.deepEqual(done.changes.map(c => c.path), ["seed.txt"]);
	await assert.rejects(service.restore(project, start.id, [unusual]), /路径/);
	await assert.rejects(service.begin(project, "discard", "undo", unusual), /路径|检查点/);
	assert.equal((await service.restore(project, start.id)).status, "restored");
	assert.equal(await readFile(join(project, unusual), "utf8"), "later");
	await git("rm", "-f", "--", unusual);
	assert.equal((await service.begin(project, "chat")).excludedFiles, undefined);
	const storage = join(data, "git-snapshots");
	const dir = (await readdir(storage)).find(name => name !== "blobs")!;
	const file = join(storage, dir, start.id + ".json");
	const manifest = JSON.parse(await readFile(file, "utf8"));
	manifest.before[unusual] = manifest.before["seed.txt"];
	await writeFile(file, JSON.stringify(manifest));
	await assert.rejects(service.list(project), /路径/);
});

test("tracked children under a new nested repository are neither read nor rolled back", async t => {
	const { project, git, service, data } = await fixture(t);
	await mkdir(join(project, "folder"));
	const file = join(project, "folder/tracked");
	await writeFile(file, "before");
	await git("add", "folder/tracked");
	const start = await service.begin(project, "chat");
	const blobDir = join(data, "git-snapshots/blobs");
	const files = await readdir(blobDir);
	await git("init", "folder");
	await writeFile(file, "inner data");
	const done = await service.finish(project, start.id);
	assert.deepEqual(done.changes, []);
	assert.equal(done.excludedFiles, 1);
	assert.deepEqual(await readdir(blobDir), files);
	await assert.rejects(service.begin(project, "discard", "undo", "folder/tracked"), /检查点/);
});

test("a directory converted to a repository after sealing blocks all restore writes", async t => {
	const { project, git, service } = await fixture(t);
	await mkdir(join(project, "folder"));
	const path = join(project, "folder/file");
	await writeFile(path, "original");
	const start = await service.begin(project, "chat");
	await writeFile(path, "changed");
	await writeFile(join(project, "seed.txt"), "other change");
	await service.finish(project, start.id);
	await git("init", "folder");
	const result = await service.restore(project, start.id);
	assert.equal(result.status, "conflict");
	assert.equal(await readFile(path, "utf8"), "changed");
	assert.equal(await readFile(join(project, "seed.txt"), "utf8"), "other change");
});

test("new nested repositories or unsupported names block directory removal without traversing them", async t => {
	const { project, git, service } = await fixture(t);
	const start = await service.begin(project, "chat");
	await mkdir(join(project, "out"));
	await writeFile(join(project, "out/result"), "generated");
	await service.finish(project, start.id);
	await git("init", "out/child");
	const result = await service.restore(project, start.id);
	assert.equal(result.status, "conflict");
	assert.equal(await readFile(join(project, "out/result"), "utf8"), "generated");
	assert.ok((await lstat(join(project, "out/child/.git"))).isDirectory());
	if (process.platform !== "win32") {
		await rm(join(project, "out/child"), { recursive: true });
		await writeFile(join(project, "out/literal\\name"), "keep");
		assert.equal((await service.restore(project, start.id)).status, "conflict");
		assert.equal(await readFile(join(project, "out/literal\\name"), "utf8"), "keep");
	}
});

test("a symlink at a nested Git metadata boundary is never followed", { skip: process.platform === "win32" }, async t => {
	const { project, service, git } = await fixture(t);
	await mkdir(join(project, "nested"));
	await writeFile(join(project, "nested/tracked"), "content");
	await git("add", "nested/tracked");
	await symlink(join(project, ".git"), join(project, "nested/.git"));
	const start = await service.begin(project, "chat");
	assert.equal(start.excludedFiles, 1);
	await writeFile(join(project, "nested/tracked"), "later");
	const done = await service.finish(project, start.id);
	assert.deepEqual(done.changes, []);
});

test("deep sibling scans probe Git boundaries per directory, with no cache across scans", async t => {
	const { project, service } = await fixture(t);
	const folder = join(project, "a/b/c/d/e/f");
	await mkdir(folder, { recursive: true });
	for (let i = 0; i < 40; i++) await writeFile(join(folder, i + ".txt"), "file " + i);
	const original = fs.lstat;
	let probes = 0;
	const mock = t.mock.method(fs, "lstat", (...args: Parameters<typeof fs.lstat>) => {
		if (String(args[0]).endsWith("/.git")) probes++;
		return original(...args);
	});
	syncBuiltinESMExports();
	try {
		const start = await service.begin(project, "chat");
		assert.ok(probes >= 6 && probes <= 12, "capture probes: " + probes);
		probes = 0;
		assert.equal(await service.hasWorktreeChanges(project, start.id), false);
		assert.ok(probes >= 6 && probes <= 12, "change detection probes: " + probes);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});

for (const mode of ["metadata", "replace", "symlink"]) test("a scan revalidates a directory before the next sibling: " + mode,
	{ skip: process.platform === "win32" }, async t => {
	const { project, service } = await fixture(t);
	const folder = join(project, "container");
	await mkdir(folder);
	await writeFile(join(folder, "first"), "first");
	await writeFile(join(folder, "second"), "second");
	let changed = false;
	const original = fs.lstat;
	const mock = t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
		const target = String(args[0]);
		if (target.endsWith("/container/second")) assert.fail("crossed a newly created boundary");
		if (!changed && target.endsWith("/container/first")) {
			changed = true;
			if (mode !== "metadata") {
				const moved = join(project, "..", "relocated");
				await fs.rename(folder, moved);
				if (mode === "symlink") await symlink(moved, folder);
				else await mkdir(folder);
			}
			if (mode !== "symlink") await mkdir(join(folder, ".git"));
			// Test the next sibling, not changes while the first file is open.
			throw Object.assign(new Error("fixture removed first file"), { code: "ENOENT" });
		}
		return original(...args);
	});
	syncBuiltinESMExports();
	try {
		const start = await service.begin(project, "chat");
		assert.equal(changed, true);
		if (mode !== "symlink") assert.equal(start.excludedFiles, 1);
	} finally {
		mock.mock.restore();
		syncBuiltinESMExports();
	}
});
