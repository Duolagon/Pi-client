// Exercise the saved desktop provider through the actual Pi provider, child worker and patch-only reviewer.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createModelEndpoint } from "../test/fixtures/model-endpoint.ts";
import { connectionDefaults } from "../src/model-connections.ts";

export async function verifyMultiConnections(page, turn) {
	const checks = [];
	for (const [provider, { api }] of Object.entries(connectionDefaults)) {
		const modelId = "role-fixture-" + provider;
		const ref = { provider: "desktop-" + provider, id: modelId };
		const route = { model: ref.provider + "/" + modelId, effort: "off" };
		const token = "wire-" + provider;
		const requirement = "ROLE_WRITE " + token;
		let taskId, requestIndex = 0;
		const observed = [];
		const endpoint = await createModelEndpoint(req => {
			const body = req.body;
			const messages = body.messages ?? body.input ?? body.contents;
			// Inspect the latest message only. Earlier history also appears in follow-up requests.
			const last = JSON.stringify(messages?.at(-1));
			observed.push({ path: req.path, model: body.model, last, tools: JSON.stringify(body.tools ?? []), headers: req.headers });
			switch (++requestIndex) {
				case 1: return { tool: "Agent", args: { description: "Implement wire replay", prompt: requirement, run_in_background: false } };
				case 2: return { tool: "write", args: { path: "multi-role.txt", content: "role-patch-" + token + "\n" } };
				case 3: return "writer returned " + token;
				case 4: return "implementation delivered " + token;
				case 5: return { tool: "Agent", args: { review_of: taskId, description: "Review wire replay", prompt: "Inspect the patch", run_in_background: false } };
				case 6: return "reviewer returned " + token;
				case 7: return "review delivered " + token;
				default: return "Unexpected model request in " + provider + " role replay";
			}
		});
		try {
			const owner = await page.evaluate(async ({ provider, api, modelId, ref, route, baseUrl }) => {
				const { settings } = await window.pi.snapshot();
				await window.pi.saveSettings({ permission: "auto", theme: settings.theme, provider, api, modelId, mode: "custom",
					apiKey: "fixture-key-" + provider, baseUrl, multiAgent: { controller: { model: ref, thinkingLevel: "off" },
						implementation: "pi-model", executors: { "pi-model": route }, reviewer: { executor: "pi-model", ...route } } });
				const { active } = await window.pi.newConversation();
				await window.pi.command({ type: "set_model", provider: "desktop-demo", modelId: "desktop-demo-2" }, active.id);
				await window.pi.updateConversationMeta(active.id, { codingTier: "multi" });
				return active.id;
			}, { provider, api, modelId, ref, route, baseUrl: endpoint.baseUrl + (api === "anthropic-messages" ? "" : api === "google-generative-ai" ? "/v1beta" : "/v1") });
			await turn(owner, "Implement " + token, "implementation delivered " + token);
			const [writer] = await page.evaluate(owner => window.pi.externalAgents.list(owner), owner);
			assert.equal(writer.model, route.model);
			assert.equal(writer.status, "completed", writer.error);
			assert.ok(writer.worktreeId && writer.changes?.files.some(f => f.path === "multi-role.txt"));
			assert.equal(await readFile(join(writer.workingDirectory, "multi-role.txt"), "utf8"), "role-patch-" + token + "\n");
			taskId = writer.id;
			await turn(owner, "Review " + token, "review delivered " + token);
			const [review] = (await page.evaluate(owner => window.pi.externalAgents.list(owner), owner)).filter(t => t.reviewOf === taskId);
			assert.deepEqual([review.model, review.readOnly, review.status, review.output], [route.model, true, "completed", "reviewer returned " + token]);
			assert.equal(observed.length, 7);
			for (const request of observed) {
				const path = { "openai-completions": "/v1/chat/completions", "openai-responses": "/v1/responses",
					"anthropic-messages": "/v1/messages", "google-generative-ai": "/v1beta/models/" + modelId + ":streamGenerateContent" }[api];
				assert.equal(request.path, path);
				if (api !== "google-generative-ai") assert.equal(request.model, modelId);
				assert.ok([request.headers.authorization, request.headers["x-api-key"], request.headers["x-goog-api-key"]]
					.some(v => v === "Bearer fixture-key-" + provider || v === "fixture-key-" + provider), provider + " fixture authentication");
			}
			for (const [index, marker] of [[0, "Implement " + token], [1, requirement], [2, "Successfully wrote to multi-role.txt"], [3, "writer returned " + token],
				[4, "Review " + token], [5, requirement], [5, "+role-patch-" + token], [6, "reviewer returned " + token]])
				assert.ok(observed[index].last.includes(marker), provider + " missing " + marker + " at call " + index);
			assert.ok(observed[0].tools.includes('"Agent"') && observed[1].tools.includes('"write"'));
			assert.doesNotMatch(observed[5].tools, /"name":"(?:write|edit|bash)"/);
			checks.push(`Multi desktop-${provider} (${api}) submits real controller, writer and patch review requests and returns both tool results`);
		} finally { await endpoint.close(); }
	}
	return checks;
}
