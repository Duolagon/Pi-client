import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { scrubAgentEnv, secretEnv } from "../src/env-secrets.ts";
import permissions from "../src/permission-extension.ts";

test("scrubAgentEnv drops every desktop secret from shell environments", () => {
	const env: NodeJS.ProcessEnv = {
		PATH: "/bin",
		PI_DESKTOP_KEY_DEEPSEEK: "secret",
		PI_DESKTOP_KEY_DEEPSEEK_COMMAND: "printf key",
		PI_DESKTOP_KEY_DEEPSEEK_HEADERS: "{}",
		PI_DESKTOP_CONNECTIONS: "{}",
		PI_DESKTOP_WEB_SEARCH_KEY: "search-key",
		PI_DESKTOP_HOST_URL: "http://127.0.0.1:1",
		PI_DESKTOP_HOST_TOKEN: "token",
		PI_DESKTOP_PERMIT_URL: "http://127.0.0.1:2",
		PI_DESKTOP_PERMIT_TOKEN: "permit",
		PI_DESKTOP_CHILD: "1",
		PI_DESKTOP_POLICY_FILE: "/tmp/policy.json",
	};
	scrubAgentEnv(env);
	assert.deepEqual(env, {
		PATH: "/bin",
		PI_DESKTOP_CHILD: "1",
		PI_DESKTOP_POLICY_FILE: "/tmp/policy.json",
	});
});

test("secretEnv answers for values injected after module load", () => {
	process.env.PI_DESKTOP_CONNECTIONS = "{}";
	try {
		assert.equal(secretEnv("PI_DESKTOP_CONNECTIONS"), "{}");
	} finally {
		delete process.env.PI_DESKTOP_CONNECTIONS;
	}
});

test("registered providers resolve keys through a cat command on the key file", () => {
	const registered: { name: string; apiKey?: string }[] = [];
	const saved = process.env.PI_DESKTOP_CONNECTIONS;
	process.env.PI_DESKTOP_CONNECTIONS = JSON.stringify({
		deepseek: { mode: "preset", modelId: "deepseek-flash", keyFile: "/var/lib/pi/keys/deepseek" },
		openai: { mode: "custom", modelId: "custom-model", keyCommand: "printf command-key" },
	});
	try {
		permissions({
			registerTool() {},
			registerProvider(name: string, config: { apiKey?: string }) {
				registered.push({ name, apiKey: config.apiKey });
			},
			registerCommand() {},
			registerFlag() {},
			on() {},
		} as unknown as ExtensionAPI);
	} finally {
		if (saved === undefined) delete process.env.PI_DESKTOP_CONNECTIONS;
		else process.env.PI_DESKTOP_CONNECTIONS = saved;
	}
	assert.equal(registered.find((entry) => entry.name === "desktop-deepseek")?.apiKey, "!cat '/var/lib/pi/keys/deepseek'");
	assert.equal(registered.find((entry) => entry.name === "desktop-openai")?.apiKey, "!printf command-key");
});
