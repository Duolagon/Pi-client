import { appendFileSync as recordDispatch, existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";

const options = {
	provider: "desktop-test",
	api: "desktop-plan-goal-test",
	models: [{ id: "desktop-test-1", name: "Local plan and goal test model" }],
	tokensPerSecond: 10000,
};
const faux = fauxProvider(options);
const tool = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

export default function planGoalFixture(pi) {
	pi.on("before_agent_start", async (event) => {
		if (event.prompt !== "GOAL_CHILD_HELD") return;
		const deadline = Date.now() + 10000;
		while (!existsSync(process.env.PI_TEST_GOAL_CHILD_GATE) && Date.now() < deadline) await wait(20);
	});
	pi.on("input", (event) => {
		if (event.text === "TASK_INTERCEPT" || (event.text.includes("GOAL_INTERCEPT") && event.text.includes("[目标模式自动继续")))
			return { action: "handled" };
	});
	pi.on("before_agent_start", (event, ctx) => {
		if (event.prompt === "GOAL_HISTORY_FIXTURE" || event.prompt.includes("GOAL_PRIOR_COMPLETE")) {
			ctx.sessionManager.appendUsage("fixture-history", options.provider, "desktop-test-1", {
				input: 0, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 5,
				cost: { input: 0, output: 1.5, cacheRead: 0, cacheWrite: 0, total: 1.5 },
			});
		}
	});
	pi.registerProvider(options.provider, {
		api: options.api,
		apiKey: "isolated-local-fixture",
		baseUrl: "http://127.0.0.1:0",
		models: faux.models,
		streamSimple(model, context, streamOptions) {
			const index = context.messages.findLastIndex((message) => message.role === "user");
			const source = context.messages[index]?.content;
			const text = typeof source === "string" ? source : (source ?? []).map((block) => block.text ?? "").join("\n");
			const results = context.messages.slice(index + 1).filter((message) => message.role === "toolResult");
			const hasChildResult = context.messages.some((message) => {
				const content = typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.text ?? "").join("\n");
				return content.includes("<task-notification>") && content.includes("GOAL_CHILD_RESULT");
			});
			let response;
			if (text === "UNRELATED_NEW_CHILD") {
				response = fauxAssistantMessage("UNRELATED_HANDLER_DONE");
			} else if (!hasChildResult && context.messages.some((message) =>
				JSON.stringify(message).includes("<task-notification>") && JSON.stringify(message).includes("UNRELATED_HANDLER_DONE"))) {
				response = fauxAssistantMessage("The separate task finished.\n<goal-achieved/>");
			} else if (text === "SEPARATE_REQUEST") {
				response = results.length ? fauxAssistantMessage("This is an unrelated task.") : tool("Agent", {
					description: "Second child", prompt: "UNRELATED_NEW_CHILD", subagent_type: "Explore", run_in_background: true,
				});
			} else if (text.startsWith("WORKSPACE_CONTEXT_FIRST")) {
				const system = [context.systemPrompt, ...context.messages.filter((message) => message.role === "system")
					.flatMap((message) => [message.content, ...Object.values(message.sections ?? {})])].join("\n");
				response = fauxAssistantMessage(system.includes("LARGE_DESKTOP_INSTRUCTION_START") &&
					!system.includes("LARGE_DESKTOP_INSTRUCTION_END") && !system.includes("FROZEN_FILE_CONTENT") &&
					!system.includes("PATH_SCOPED_CONTEXT") && text.includes("FROZEN_FILE_CONTENT") &&
					text.includes("PATH_SCOPED_CONTEXT") && !text.includes("DENIED_FILE_CONTENT")
					? "WORKSPACE_CONTEXT_READY" : "WORKSPACE_CONTEXT_MISSING");
			} else if (text === "WORKSPACE_CONTEXT_NEXT") {
				const remembered = context.messages.some((message) => message.role === "user" &&
					(typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("\n")).includes("FROZEN_FILE_CONTENT"));
				response = fauxAssistantMessage(remembered ? "WORKSPACE_CONTEXT_PRESERVED" : "WORKSPACE_CONTEXT_LOST");
			} else if (text === "PLAN_FILE_FIXTURE") {
				const description = getCurrentTools(context.messages).find((item) => item.name === "ExitPlanMode")?.description;
				const planPath = description?.match(/`(\.pi\/plans\/[a-zA-Z0-9._-]+\.md)`/)?.[1];
				const steps = [
					["ExitPlanMode", {}],
					["write", { path: planPath, content: "# Checked plan\n\n1. Verify the file." }],
					["ExitPlanMode", {}],
				];
				response = results.length < steps.length ? tool(...steps[results.length]) : fauxAssistantMessage("PLAN_FIXTURE_COMPLETE");
			} else if (text === "GOAL_HISTORY_FIXTURE") {
				response = fauxAssistantMessage("Earlier output.");
			} else if (text.includes("GOAL_PRIOR_COMPLETE") || text === "GOAL_STANDALONE" ||
				(text.includes("GOAL_TWO_ROUNDS") && text.includes("[目标模式自动继续"))) {
				response = fauxAssistantMessage("Complete.\n<goal-achieved/>");
			} else if (text.includes("GOAL_TRUNCATED")) {
				response = fauxAssistantMessage("Truncated.\n<goal-achieved/>", { stopReason: "length" });
			} else if (text.includes("GOAL_EMPTY_REPLY")) {
				response = fauxAssistantMessage(fauxThinking("Not a final answer.\n<goal-achieved/>"));
			} else if (text === "GOAL_CHILD_HELD") {
				recordDispatch(process.env.PI_TEST_GOAL_CHILD_GATE + ".sent", "sent\n");
				response = results.length ? fauxAssistantMessage("GOAL_CHILD_RESULT") : tool("read", { path: "seed.txt" });
			} else if (text.startsWith("GOAL_CHILD_GATED") || text.includes("GOAL_WAIT_FOR_STOP")) {
				response = async (_context, opts) => {
					const end = Date.now() + 12000;
					while (!existsSync(process.env.PI_TEST_GOAL_CHILD_GATE) && Date.now() < end && !opts?.signal?.aborted)
						await wait(30);
					return fauxAssistantMessage("GOAL_CHILD_RESULT");
				};
			} else if (hasChildResult) {
				response = fauxAssistantMessage("GOAL_READY\n<goal-achieved/>");
			} else if (text.includes("GOAL_WITH_CHILD") && text.includes("[目标模式已启动")) {
				response = results.length
					? fauxAssistantMessage(text.includes("_FINISH") ? "Done.\n<goal-achieved/>" : "Awaiting the child, so I will not output <goal-achieved/> yet.")
					: tool("Agent", {
						description: "Gate an isolated background child",
						prompt: text.includes("GOAL_WITH_CHILD_HELD") ? "GOAL_CHILD_HELD" :
							text.includes("GOAL_WITH_CHILD_EXPENSIVE") ? "GOAL_CHILD_GATED_EXPENSIVE" : "GOAL_CHILD_GATED",
						subagent_type: "Explore",
						run_in_background: true,
					});
			} else {
				response = fauxAssistantMessage("GOAL_EMPTY_CONTINUATION");
			}
			faux.setResponses([response]);
			const sourceStream = faux.provider.streamSimple(model, context, streamOptions);
			const cost = text.includes("GOAL_WITH_CHILD_HELD_CAP") && results.length ? 0.010 : text === "GOAL_CHILD_HELD" ? 0.013 :
				text === "GOAL_CHILD_GATED_EXPENSIVE" ? 0.013 : text === "GOAL_CHILD_GATED" ? 0.003 : text.includes("GOAL_WITH_CHILD") || hasChildResult ? 0.001 :
				["GOAL_STANDALONE", "SEPARATE_REQUEST", "UNRELATED_NEW_CHILD"].includes(text) ? 0.021 : 0;
			if (!cost) return sourceStream;
			const metered = createAssistantMessageEventStream();
			void (async () => {
				for await (const event of sourceStream) {
					if (event.type === "done") event.message.usage.cost = { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost };
					metered.push(event);
				}
				metered.end(await sourceStream.result());
			})();
			return metered;
		},
	});
}
