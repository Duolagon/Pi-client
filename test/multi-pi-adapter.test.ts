import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PiModelAdapter } from "../src/multi-pi-adapter.ts";
import { createCoreFixture } from "./fixtures/core-fixture.ts";

test("Pi Explore and Plan can read project files while independent patch reviews keep tools disabled", async () => {
	const fixture = await createCoreFixture();
	try {
		const adapter = new PiModelAdapter({
			entry: fixture.entry, extension: fileURLToPath(new URL("../src/permission-extension.ts", import.meta.url)),
			directory: join(fixture.dataDir, "workers"), environment: () => ({ ...fixture.env }),
		});
		for (const [mode, patchOnly] of [["read", false], ["plan", false], ["read", true]] as const) {
			const approvals: string[] = [];
			const session = await adapter.open({
				executable: process.execPath, cwd: fixture.project, model: "desktop-test/desktop-test-1", env: fixture.env, patchOnly,
				policy: { version: 1, mode, project: fixture.project, rules: [], disabledTools: [] },
				onEvent() {}, onPermission: async request => { approvals.push(request.toolName); return { decision: "allow" }; },
			});
			try {
				const result = await session.run("read-write-bash", AbortSignal.timeout(15000));
				assert.equal(result.text, `TOOLS_COMPLETE: read:${patchOnly ? "error" : "ok"},write:error,bash:error`);
				assert.deepEqual(approvals, patchOnly ? [] : ["read"]);
				await assert.rejects(access(join(fixture.project, "generated.txt")), { code: "ENOENT" });
			} finally { await session.close(); }
		}
	} finally { await fixture.cleanup(); }
});
