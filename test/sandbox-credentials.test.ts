import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { buildSeatbeltProfile, isProtectedFileToolPath } from "../src/sandbox.ts";

const macOS = { skip: process.platform !== "darwin" };
const marker = "PI_SYNTHETIC_FIXTURE";
const protectedNames = [".env", "config/.env.local", "config/.EnV.production.local", ".env.example.bak", ".env."];
const ordinaryNames = [".env.example", "config/.env.sample", "config/.ENV.Template", ".environment", "app.env", "config/.env.d/normal.txt"];

async function fixture(t: TestContext) {
	const root = await realpath(await mkdtemp(join(tmpdir(), "pi-seatbelt-paths-")));
	t.after(() => rm(root, { recursive: true, force: true }));
	const project = join(root, "test project");
	const home = join(root, "home");
	const extra = join(root, "extra");
	for (const dir of [join(project, "config/.env.d"), join(home, ".ssh"), extra])
		await mkdir(dir, { recursive: true });
	for (const file of [...protectedNames, ...ordinaryNames]) await writeFile(join(project, file), marker);
	await writeFile(join(home, ".ssh/.env.example"), marker);
	await writeFile(join(home, ".npmrc"), marker);
	await writeFile(join(extra, ".env.secret"), marker);
	await symlink(join(project, ".env"), join(project, "settings.txt"));
	const run = (profile: string, cmd: string, ...args: string[]) =>
		spawnSync("/usr/bin/sandbox-exec", ["-p", profile, cmd, ...args], {
			cwd: project, timeout: 6000, encoding: "utf8",
			env: { HOME: home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
		});
	return { home, project, extra, run };
}

test("native credential basename policy accepts only exact template exceptions", () => {
	for (const name of protectedNames) assert.equal(isProtectedFileToolPath(join("/project", name), "/home"), true, name);
	for (const name of ordinaryNames) assert.equal(isProtectedFileToolPath(join("/project", name), "/home"), false, name);
});

test("Seatbelt enforces native credential protection in the shell and its children", macOS, async (t) => {
	const { project, home, extra, run } = await fixture(t);
	for (const offline of [false, true]) {
		const profile = buildSeatbeltProfile(project, [extra], offline, home);
		for (const name of [...protectedNames, "settings.txt", join(extra, ".env.secret"), join(home, ".npmrc"), join(home, ".ssh/.env.example")]) {
			const result = run(profile, "/bin/sh", "-c", 'cat "$1"', "probe", name);
			assert.equal(result.status, 1, name + " " + result.stderr);
			assert.match(result.stderr, /Operation not permitted|Permission denied/);
			assert.equal(result.stdout, "");
		}
		const child = run(profile, "/bin/sh", "-c", '"$1" -e \'process.stdout.write(require("node:fs").readFileSync("config/.env.local"))\'', "probe", process.execPath);
		assert.equal(child.status, 1, child.stderr);
		assert.match(child.stderr, /EPERM|EACCES/);
		assert.equal(child.stdout, "");
	}
});

test("Seatbelt does not allow workspace and temporary write grants to override protected files", macOS, async (t) => {
	const { project, home, extra, run } = await fixture(t);
	const profile = buildSeatbeltProfile(project, [extra], false, home);
	for (const name of [".env", "config/.env.local", "settings.txt", join(extra, ".env.secret"), join(home, ".npmrc")]) {
		const result = run(profile, "/bin/sh", "-c", 'echo changed > "$1"', "probe", name);
		assert.notEqual(result.status, 0, name);
		assert.match(result.stderr, /Operation not permitted|Permission denied/);
		assert.equal(await readFile(resolve(project, name), "utf8"), marker);
	}
	for (const cmd of ["touch config/.env.new", "rm .env", "mv .env moved", "mv .environment .env"]) {
		const result = run(profile, "/bin/sh", "-c", cmd);
		assert.notEqual(result.status, 0, cmd);
		assert.equal(await readFile(join(project, ".env"), "utf8"), marker);
	}
});

test("templates, unrelated files and Git metadata remain usable without opening real credentials", macOS, async (t) => {
	const { project, home, run } = await fixture(t);
	const profile = buildSeatbeltProfile(project, [], false, home);
	for (const name of ordinaryNames) {
		const result = run(profile, "/bin/sh", "-c", 'cat "$1" && echo updated > "$1"', "probe", name);
		assert.equal(result.status, 0, name + " " + result.stderr);
		assert.equal(result.stdout, marker);
	}
	const git = run(profile, "/bin/sh", "-c", "git init -q && git status --porcelain");
	assert.equal(git.status, 0, git.stderr);
	assert.match(git.stdout, /\?\? \.env\b/);
});
