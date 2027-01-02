// Scripted local model for real desktop interaction tests and README captures.
import { appendFileSync, watchFile } from "node:fs";
import { controllerStep, patchToken } from "./helpers/multi-role-wire.mjs";
import { createAssistantMessageEventStream, getCurrentTools, fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";

const options = {
	provider: "desktop-demo",
	api: "desktop-demo-api",
	models: [
		{ id: "desktop-demo-1", name: "本地演示模型", reasoning: true, input: ["text", "image"] },
		{ id: "desktop-demo-2", name: "本地演示模型 · 备用", reasoning: true, input: ["text", "image"] },
		...Array.from({ length: 15 }, (_, n) => ({
			id: `desktop-demo-test-${n + 1}`, name: `本地演示模型 · 长列表 ${n + 1}`,
			reasoning: true, input: ["text", "image"],
		})),
	],
	tokensPerSecond: 1200,
};
const fast = fauxProvider(options);
const slow = fauxProvider({ ...options, tokensPerSecond: 30, tokenSize: { min: 1, max: 1 } });

export default function uiProvider(pi) {
	// Wake Pi *inside* prompt preparation. This forces the same race as a
	// background completion after the desktop has already observed an idle turn.
	pi.on("input", event => {
		// Only the disposable RPC engine should exit. The window and its IndexedDB stay live.
		if (process.env.PI_TEST_KILL_ON_INPUT === "1" && process.argv.some(arg => arg.endsWith("rpc-entry.js")) &&
			event.text.startsWith("引擎回执前退出验证")) process.kill(process.pid, "SIGKILL");
		if (event.text === "重启前排队验证") {
			pi.sendMessage({ customType: "demo_wakeup", content: "等待批准的后台唤醒", display: false },
				{ deliverAs: "followUp", triggerTurn: true });
		} else if (event.text === "并发唤醒验证" || event.text === "/tmp/project/README.md 请检查文档") {
			pi.sendMessage({ customType: "demo_wakeup", content: "本地后台唤醒", display: false },
				{ deliverAs: "followUp", triggerTurn: true });
		}
	});
	// Reproduce a provider length stop for which Pi omits the reply but cannot compact and retry.
	pi.on("session_before_compact", (_event, ctx) => {
		const latest = ctx.sessionManager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "user");
		if (JSON.stringify(latest?.message.content ?? "").includes("写入后恢复截断验证")) return { cancel: true };
	});
	pi.registerCommand("demo-note", {
		description: "将验证步骤放入输入框",
		handler: async (_args, ctx) => ctx.ui.setEditorText("请继续完善测试。"),
	});
	pi.registerProvider(options.provider, {
		api: options.api,
		apiKey: "local-demo-unused",
		baseUrl: "http://127.0.0.1:0",
		models: fast.models,
		streamSimple(model, context, streamOptions) {
			const index = context.messages.findLastIndex((message) => message.role === "user");
			const user = context.messages[index];
			const prompt = typeof user?.content === "string" ? user.content : (user?.content.filter((block) => block.type === "text").map((block) => block.text).join("\n") ?? "");
			const results = context.messages.slice(index + 1).filter((message) => message.role === "toolResult");
			if (prompt === "请帮我查询本机 PID 1234 的进程名、CPU 和常驻内存") {
				if (!getCurrentTools(context.messages).some(tool => tool.name === "ProcessQuery"))
					throw new Error("Test requires an offered ProcessQuery");
				fast.setResponses([fauxAssistantMessage("当前工具列表没有进程查询工具，只有网页搜索类工具。")]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt === "下一步追问验证" || prompt === "当前作业进度如何") {
				const response = prompt === "当前作业进度如何" ? fauxAssistantMessage("已在第一个工具结束后收到追问") :
					!results.length ? fauxAssistantMessage(fauxToolCall("bash", {
						command: "echo started > step.started; while [ ! -f step.finish ]; do sleep 0.1; done",
						timeout: 30,
					}), { stopReason: "toolUse" }) : fauxAssistantMessage("未在下一步收到追问");
				fast.setResponses([response]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt.includes("后台进度演示") && prompt.includes("shell_id=")) {
				fast.setResponses([fauxAssistantMessage("已收到一次后台完成通知")]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt === "后台作业与前台轮询验证") {
				const call = args => fauxAssistantMessage(fauxToolCall("bash", args), { stopReason: "toolUse" });
				const done = context.messages.slice(index + 1).some(m =>
					JSON.stringify(m.content ?? "").includes("后台命令已完成"));
				fast.setResponses([done ? fauxAssistantMessage("已收到一次后台完成通知") :
					!results.length ? call({ command: "echo 'progress 1/2'; while [ ! -f job.finish ]; do sleep 0.1; done; echo 'progress 2/2'",
						description: "后台进度演示", timeout: 30, run_in_background: true }) :
					results.length === 1 ? call({ command: 'sleep 280; cd "." && wc -l job.finish; ls -la job* 2>/dev/null; date',
						timeout: 320, run_in_background: false, outside_sandbox_reason: null, description: "延时查询" }) :
					fauxAssistantMessage("意外的轮询续轮")]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt.startsWith("本地执行链回归 ")) {
				const { name, args } = JSON.parse(prompt.slice("本地执行链回归 ".length));
				if (!["bash", "read", "BashOutput"].includes(name)) throw new Error("Unexpected execution fixture");
				fast.setResponses([results.length ? fauxAssistantMessage("本地演示模型已返回执行记录") :
					fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" })]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (["验证命令受限后的恢复", "验证单次命令允许", "验证单次命令拒绝", "验证授权未保留", "验证离线只读查询", "查看当前进程的 CPU 和内存占用"].includes(prompt)) {
				const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
				const query = () => getCurrentTools(context.messages).some(tool => tool.name === "ProcessQuery")
					? call("ProcessQuery", { pid: process.pid }) : fauxAssistantMessage("缺少进程工具");
				let reply;
				if (prompt === "验证命令受限后的恢复") {
					if (!results.length && getCurrentTools(context.messages).some(tool => tool.name === "ProcessQuery"))
						throw new Error("ProcessQuery must stay deferred until relevant");
					reply = !results.length ? call("bash", { command: "ps -p $$ | head -1; echo tail" }) :
						results.length === 1 ? query() : fauxAssistantMessage("只读进程查询成功");
				} else if (prompt === "验证离线只读查询") {
					reply = results.length === 0 ? call("ToolSearch", { query: "select:ProcessQuery" }) :
						results.length === 1 ? query() : fauxAssistantMessage("离线进程查询成功");
				} else if (prompt === "查看当前进程的 CPU 和内存占用") {
					reply = results.length ? fauxAssistantMessage("已读取当前进程快照") : query();
				} else if (prompt === "验证授权未保留") {
					reply = results.length ? fauxAssistantMessage("仍在沙箱内") : call("bash", { command: `/bin/ps -p ${process.pid} -o pid=` });
				} else {
					reply = results.length ? fauxAssistantMessage(results[0].isError ? "本次已拒绝" : "本次已执行") :
						call("bash", { command: `/bin/ps -p ${process.pid} -o pid=`, outside_sandbox_reason: "在隔离测试中核对当前 Pi 引擎的进程编号" });
				}
				fast.setResponses([reply]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt.includes("Additional focus: 验证摘要截断")) {
				fast.setResponses([fauxAssistantMessage("不能替换历史的部分摘要", { stopReason: "length" })]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt.includes("Additional focus: 验证压缩状态")) {
				const summary = prompt.startsWith("# Conversation")
					? "本地演示续接摘要。保留当前回合已经完成的工作。"
					: "本地演示压缩摘要。保留了用户的原始要求、任务执行进展和下一步验证。";
				slow.setResponses([fauxAssistantMessage(summary)]);
				return slow.provider.streamSimple(model, context, streamOptions);
			}
			const auxiliary = process.env.PI_DESKTOP_AUXILIARY === "1";
			const approvalProbe = !auxiliary && prompt.includes("验证目标审批费用");
			const goalProbe = !auxiliary && prompt.includes("验证目标逐笔限额");
			if (goalProbe && process.env.PI_TEST_GOAL_LOG) appendFileSync(process.env.PI_TEST_GOAL_LOG, "request\n");
			if (goalProbe || approvalProbe || (auxiliary && prompt.includes("验证侧问面板"))) {
				const demo = goalProbe || approvalProbe ? fast : slow;
				const cost = goalProbe ? 0.012 : 0.00123;
				demo.setResponses([approvalProbe
					? results.length ? fauxAssistantMessage("已确认拒绝写入。\n\n<goal-achieved/>") :
						fauxAssistantMessage(fauxToolCall("write", { path: "goal-denied.txt", content: "no" }), { stopReason: "toolUse" })
					: goalProbe
					? results.length ? fauxAssistantMessage("目标超限后仍在执行。") :
						fauxAssistantMessage(fauxToolCall("read", { path: "package.json" }), { stopReason: "toolUse" })
					: fauxAssistantMessage("本地侧问回复。".repeat(8))]);
				const source = demo.provider.streamSimple(model, context, streamOptions);
				const metered = createAssistantMessageEventStream();
				void (async () => {
					for await (const event of source) {
						if (event.type === "done") {
							if (auxiliary) Object.assign(event.message.usage, { input: 443, output: 7, cacheRead: 0, cacheWrite: 0, totalTokens: 450 });
							event.message.usage.cost = { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost };
						}
						metered.push(event);
					}
					metered.end(await source.result());
				})();
				return metered;
			}
			if (prompt.includes("首字前等待动效验证")) {
				slow.setResponses([fauxAssistantMessage([
					fauxThinking("正在核对测试结果。".repeat(21)),
					{ type: "text", text: "流式恢复验证：" + "正在检查项目结构与测试结果。".repeat(500) },
				])]);
				return slow.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt === "长工具组动效验证") {
				fast.setResponses([results.length ? fauxAssistantMessage("长工具组读取完成") :
					fauxAssistantMessage(Array.from({ length: 20 }, (_, i) => fauxToolCall("read", { path: "src/step-" + i + ".txt" })),
						{ stopReason: "toolUse" })]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt === "动效跳转验证") {
				fast.setResponses([results.length ? fauxAssistantMessage("[定位第 2 行](src/greeting.mjs#L2) · [定位第 3 行](src/greeting.mjs#L3) · [缺失行](src/greeting.mjs#L7777)")
					: fauxAssistantMessage(fauxToolCall("read", { path: "src/greeting.mjs" }), { stopReason: "toolUse" })]);
				return fast.provider.streamSimple(model, context, streamOptions);
			}
			if (prompt.includes("停止生成验证")) {
				slow.setResponses([fauxAssistantMessage("流式恢复验证：" + "正在检查项目结构与测试结果。".repeat(500))]);
				return slow.provider.streamSimple(model, context, streamOptions);
			}
			let response;
			if (prompt.includes("等待批准的后台唤醒")) {
				response = results.length ? fauxAssistantMessage("已结束唤醒。")
					: fauxAssistantMessage(fauxToolCall("write", { path: "wake.txt", content: "fixture" }), { stopReason: "toolUse" });
			} else if (prompt === "/tmp/project/README.md 请检查文档") {
				response = fauxAssistantMessage("文档路径已收到。");
			} else if (prompt === "并发唤醒验证") {
				response = fauxAssistantMessage("并发提交已处理。");
			} else if (prompt.includes("本地后台唤醒")) {
				response = fauxAssistantMessage("已处理后台唤醒。");
			} else if (prompt === "验证取消重试") {
				response = fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 Service Unavailable" });
			} else if (prompt.startsWith("写入后恢复截断验证")) {
				response = results.length ? fauxAssistantMessage("已写入，剩余验证未完成", { stopReason: "length" }) :
					fauxAssistantMessage(fauxToolCall("write", { path: "truncated.txt", content: "partial\n" }), { stopReason: "toolUse" });
			} else if (prompt === "仅推理触顶验证" || (auxiliary && prompt.includes("验证侧问无正文截断"))) {
				response = fauxAssistantMessage(fauxThinking("本地推理内容不能进入后续草稿。"), { stopReason: "length" });
			} else if (prompt === "部分正文触顶验证" || (auxiliary && prompt.includes("验证侧问部分正文截断"))) {
				response = fauxAssistantMessage("已返回的正文片段", { stopReason: "length" });
			} else if (prompt.startsWith("ROLE_PARENT ")) {
				const step = controllerStep(prompt, results, `pi:${model.id}:${streamOptions?.reasoning}`);
				response = step.args ? fauxAssistantMessage(fauxToolCall("Agent", step.args), { stopReason: "toolUse" }) : fauxAssistantMessage(step.text);
			} else if (prompt.startsWith("ROLE_WRITE ")) {
				const token = prompt.split(" ")[1];
				response = results.length ? fauxAssistantMessage(`wrote:${token}:${model.id}:${streamOptions?.reasoning}`) :
					fauxAssistantMessage(fauxToolCall("write", { path: "multi-role.txt", content: `role-patch-${token}\n` }), { stopReason: "toolUse" });
			} else if (prompt.startsWith("Review this patch independently") && prompt.includes("ROLE_WRITE ")) {
				if (getCurrentTools(context.messages).some(tool => ["write", "edit", "bash"].includes(tool.name))) {
					throw new Error("Pi reviewer received a writable tool");
				}
				response = fauxAssistantMessage(`reviewed:${patchToken(prompt)}:${model.id}:${streamOptions?.reasoning}`);
			} else if (prompt.startsWith("Do not use tools. Return one JSON object with receipt, plan, code, review.")) {
				const receipt = /receipt is (PI-[a-f0-9]+)/.exec(prompt)[1];
				const n = Number(/an array of length (\d+)/.exec(prompt)[1]);
				response = fauxAssistantMessage(JSON.stringify({ receipt, plan: "CBA", code: n % 2 ? n + 1 : 2 * n + 2, review: n }));
			} else if (prompt.startsWith("验证 multi 主控")) {
				const system = [context.systemPrompt, ...context.messages.filter((message) => message.role === "system")
					.flatMap((message) => [message.content, ...Object.values(message.sections ?? {})])].join("\n");
				const tier = [...system.matchAll(/# Orchestration \((\w+) tier\)/g)].at(-1)?.[1];
				response = fauxAssistantMessage(`本地主控验证 ${tier}/${model.id}/${streamOptions?.reasoning ?? "off"}`);
			} else if (prompt.includes("模型上下文验证")) {
				const system = [context.systemPrompt, ...context.messages.filter((message) => message.role === "system")
					.flatMap((message) => [message.content, ...Object.values(message.sections ?? {})])].join("\n");
				response = fauxAssistantMessage(["PI_PRIVATE_MEMORY_FIXTURE", "PI_RULE_FIXTURE"].every((marker) => system.includes(marker)) &&
					!system.includes("PI_REFERENCE_FIXTURE") && prompt.includes("PI_REFERENCE_FIXTURE")
					? "收到项目记忆、规则和文件引用。"
					: "项目上下文缺失。");
			} else if (prompt === "文件引用续问验证") {
				const preserved = context.messages.some((message) => message.role === "user" &&
					(typeof message.content === "string" ? message.content : message.content.map((part) => part.text ?? "").join("\n")).includes("PI_REFERENCE_FIXTURE"));
				response = fauxAssistantMessage(preserved ? "仍能看到前一轮的文件引用。" : "上一轮文件引用缺失。");
			} else if (prompt.startsWith("验证时间线增删行")) {
				const original = Array.from({ length: 210 }, (_, i) => `line ${i + 1}`);
				const exact = original.map((line, i) => i === 107 ? "const replacement = true;" : line);
				const broad = exact.map((line, i) => i === 0 ? "new start" : i === 209 ? "new end" : line);
				const text = (lines) => lines.join("\n") + "\n";
				const path = "timeline-edit.js";
				const steps = [
					fauxToolCall("write", { path: "timeline-write.txt", content: "new row one\nnew row two\nnew row three\n" }),
					fauxToolCall("write", { path, content: text(original) }),
					fauxToolCall("edit", { path, edits: [{ oldText: text(original), newText: text(exact) }] }),
					fauxToolCall("edit", { path, edits: [{ oldText: text(exact), newText: text(broad) }] }),
					fauxToolCall("read", { path: "timeline-image.png" }),
				];
				response = results.length < steps.length
					? fauxAssistantMessage(steps[results.length], { stopReason: "toolUse" })
					: fauxAssistantMessage("时间线验证已完成。");
			} else if (prompt.includes("实现问候函数")) {
				const steps = [
					fauxAssistantMessage([
						fauxThinking("先读取现有函数，再补全实现，最后运行项目测试。"),
						fauxToolCall("read", { path: "src/greeting.mjs" }),
					], { stopReason: "toolUse" }),
					fauxAssistantMessage(fauxToolCall("write", { path: "src/greeting.mjs", content: 'export function greet(name) {\n  return `你好，${name}！`;\n}\n' }), { stopReason: "toolUse" }),
					fauxAssistantMessage(fauxToolCall("bash", { command: "node --test test/greeting.test.mjs" }), { stopReason: "toolUse" }),
				];
				response = results.length < steps.length ? steps[results.length] : fauxAssistantMessage(results.some((result) => result.isError)
					? "本地演示验证失败，请检查工具输出。"
					: "已完成问候函数，并通过项目测试。\n\n- 补全 `greet(name)`，返回中文问候语。\n- 使用真实文件工具更新 `src/greeting.mjs`。\n- 运行 `node --test`，测试全部通过。\n\n可以在右侧审核代码差异，再继续下一步。\n\n```js\ngreet(\"Pi\"); // 你好，Pi！\n```");
			} else if (prompt === "提交本地演示计划") {
				response = results.length ? fauxAssistantMessage("本地演示计划已提交。")
					: fauxAssistantMessage(fauxToolCall("ExitPlanMode", { title: "E2E Plan", plan: "1. Review the implementation." }), { stopReason: "toolUse" });
			} else if (prompt === "验证运行中工具折叠和 Markdown 表格") {
				const columns = ["任务", ...Array.from({ length: 27 }, (_, i) => `检查 ${i + 1}`)];
				const table = [
					columns,
					columns.map(() => "---"),
					["本地命令", ...columns.slice(1).map(() => "已通过")],
				].map((row) => `| ${row.join(" | ")} |`).join("\n");
				response = results.length ? fauxAssistantMessage(table)
					: fauxAssistantMessage(fauxToolCall("bash", {
						command: "while ! test -f release-tool-card.flag; do /bin/sleep 0.05; done",
						description: "等待工具折叠验证",
						timeout: 20,
					}), { stopReason: "toolUse" });
			} else if (prompt.startsWith("Kaggle Computer Use 验证") || prompt === "查看 Kaggle 当前队列状态") {
				const action = prompt.endsWith("读取状态和输出") ? "inspect" : "run_all";
				response = results.length
					? fauxAssistantMessage(`Kaggle Computer Use 演示${results[0].isError ? "已拦截" : "已完成"}。`)
					: fauxAssistantMessage(fauxToolCall("KaggleComputerUse", { action }), { stopReason: "toolUse" });
			} else if (prompt === "为啥要排队，现在在跑什么") {
				const commands = [
					".venv/bin/kaggle kernels status research/demo",
					"KAGGLE_FIXTURE=1; .venv/bin/kaggle kernels delete -k research/demo; .venv/bin/kaggle kernels delete -k research/demo-other",
					"test -d . && .venv/bin/kaggle kernels push -p notebook",
				];
				response = results.length < commands.length
					? fauxAssistantMessage(fauxToolCall("bash", { command: commands[results.length] }), { stopReason: "toolUse" })
					: fauxAssistantMessage("演示队列状态查询结束。");
			} else if (prompt === "现在怎么样了") {
				const commands = [
					".venv/bin/kaggle competitions submissions -c demo",
					".venv/bin/kaggle competitions submit -c demo -f submission.zip",
				];
				response = results.length < commands.length
					? fauxAssistantMessage(fauxToolCall("bash", { command: commands[results.length] }), { stopReason: "toolUse" })
					: fauxAssistantMessage("演示比赛状态查询结束。");
			} else if (prompt === "请删除演示云端作业") {
				response = results.length ? fauxAssistantMessage("演示远端操作结束。")
					: fauxAssistantMessage(fauxToolCall("bash", { command: ".venv/bin/kaggle kernels delete -k research/demo" }), { stopReason: "toolUse" });
			} else if (prompt === "验证长等待的后台状态") {
				const receipt = JSON.stringify(results[0]?.content ?? "").match(/shell_[a-f0-9]{12}/)?.[0];
				if (!results.length) response = fauxAssistantMessage(fauxToolCall("bash", {
					command: "sleep 60; date", description: "长等待回归",
				}), { stopReason: "toolUse" });
				else if (results.length === 1 && receipt) response = fauxAssistantMessage(fauxToolCall("BashOutput", {
					bash_id: receipt, status_only: true,
				}), { stopReason: "toolUse" });
				else {
					const body = results[1]?.content?.find(part => part.type === "text")?.text;
					const status = body && !results[1].isError ? JSON.parse(body) : {};
					response = fauxAssistantMessage(status.shell_id === receipt && status.status === "running" && status.next_cursor === 0 && !("stdout" in status)
						? "已读取后台状态，前台可继续。" : "长等待未返回预期状态。");
				}
			} else if (prompt === "登记旧的本机后台命令" || prompt === "登记本轮本机后台命令") {
				const previous = prompt === "登记旧的本机后台命令";
				const description = previous ? "演示旧轮后台命令" : "演示本轮后台命令";
				const path = previous ? "previous-shell.pid" : "current-shell.pid";
				response = results.length ? fauxAssistantMessage(`${description}已登记。`)
					: fauxAssistantMessage(fauxToolCall("bash", {
							command: `printf '%s\\n' $$ > ${path}; exec /bin/sleep 120`, description, run_in_background: true, timeout: 120,
						}), { stopReason: "toolUse" });
			} else if (prompt === "验证后台检查的退出结果") {
				const steps = [
					fauxToolCall("write", { path: "background-checked.txt", content: "example change\n" }),
					fauxToolCall("bash", { command: "node --test test/background-check.test.mjs", run_in_background: true, timeout: 30 }),
				];
				response = results.length < steps.length ? fauxAssistantMessage(steps[results.length], { stopReason: "toolUse" })
					: fauxAssistantMessage("后台检查已登记，等待退出结果。");
			} else if (prompt === "验证独立 Worktree 的编辑器定位") {
				response = results.length ? fauxAssistantMessage("已派发独立 Worktree 定位任务。")
					: fauxAssistantMessage(fauxToolCall("Agent", {
						description: "独立 Worktree 定位", prompt: "读取用于定位的工作树文件",
						subagent_type: "general-purpose", isolation: "worktree", run_in_background: true,
					}), { stopReason: "toolUse" });
			} else if (prompt === "读取用于定位的工作树文件") {
				response = results.length ? fauxAssistantMessage("已读取工作树文件。")
					: fauxAssistantMessage(fauxToolCall("read", { path: "src/greeting.mjs" }), { stopReason: "toolUse" });
			} else if (prompt === "工作流进度树验证") {
				response = results.length
					? fauxAssistantMessage("工作流已完成。")
					: fauxAssistantMessage(fauxToolCall("WorkflowRun", {
						title: "三段式审查",
						script: 'log("开始分阶段审查");\nawait phase("审查", () => parallel([() => agent({ prompt: "工作流子步骤：csv", description: "审查 csv" }), () => agent({ prompt: "工作流子步骤：ledger", description: "审查 ledger" })]));\nreturn (await agent({ prompt: "工作流子步骤：汇总", description: "汇总结论" })).output;',
					}), { stopReason: "toolUse" });
			} else if (prompt.startsWith("工作流子步骤：")) {
				response = results.length ? fauxAssistantMessage(`${prompt.slice(7)} 已完成。`)
					: fauxAssistantMessage(fauxToolCall("read", { path: "src/greeting.mjs" }), { stopReason: "toolUse" });
			} else if (prompt === "请用 ultracode 检查标记") {
				response = fauxAssistantMessage("这一轮按 ultracode 运行。");
			} else if (prompt === "任务清单展示验证" || prompt === "八项任务清单验证") {
				// Two TodoWrite calls: the transcript shows what each changed, the pinned list the latest state.
				const list = (statuses) => ({ todos: [
					{ id: "read", content: "读取问候函数", activeForm: "正在读取问候函数", status: statuses[0] },
					{ id: "test", content: "运行测试", activeForm: "正在运行测试", status: statuses[1] },
					{ id: "docs", content: "更新说明文档", activeForm: "正在更新说明文档", status: statuses[2] },
					...(prompt === "八项任务清单验证" ? Array.from({ length: 5 }, (_, i) => ({
						id: "step" + i, content: "核对文件 " + (i + 1), status: "pending",
					})) : []),
				] });
				response = results.length === 0
					? fauxAssistantMessage(fauxToolCall("TodoWrite", list(["in_progress", "pending", "pending"])), { stopReason: "toolUse" })
					: results.length === 1
						? fauxAssistantMessage(fauxToolCall("TodoWrite", list(["completed", "in_progress", "pending"])), { stopReason: "toolUse" })
						: fauxAssistantMessage("清单已更新。");
			} else if (prompt === "并行子Agent展示验证") {
				// Three read-only agents launched in one message render as one grouped block.
				response = results.length
					? fauxAssistantMessage("三个只读子 Agent 已完成。")
					: fauxAssistantMessage(["问候函数", "测试文件", "说明文档"].map((topic) => fauxToolCall("Agent", {
						description: `调查${topic}`, prompt: `并行展示子任务：${topic}`, subagent_type: "Explore", run_in_background: false,
					})), { stopReason: "toolUse" });
			} else if (prompt.startsWith("并行展示子任务：")) {
				response = results.length ? fauxAssistantMessage(`已读完${prompt.slice(8)}。`)
					: fauxAssistantMessage(fauxToolCall("read", { path: "src/greeting.mjs" }), { stopReason: "toolUse" });
			} else if (prompt === "严谨模式验收验证" || prompt.startsWith("[严谨模式]")) {
				// The first run claims done without checking. With rigor on, the gate's note arrives as the
				// latest user message; the model then runs one check and reports it.
				const gated = prompt.startsWith("[严谨模式]");
				response = gated ? (results.length ? fauxAssistantMessage("已写入并验证：`test -s rigor-example.txt` 通过。")
					: fauxAssistantMessage(fauxToolCall("bash", { command: "test -s rigor-example.txt && echo verified" }), { stopReason: "toolUse" }))
					: results.length ? fauxAssistantMessage("已完成。")
					: fauxAssistantMessage(fauxToolCall("write", { path: "rigor-example.txt", content: "ok\\n" }), { stopReason: "toolUse" });
			} else if (prompt === "查看命令失败后绕过验证") {
				// rg fails (missing, exit 127, or bad flag), the model retries with grep and finishes.
				response = results.length >= 2 ? fauxAssistantMessage("已找到 sum 的定义。")
					: results.length ? fauxAssistantMessage(fauxToolCall("bash", { command: "ls" }), { stopReason: "toolUse" })
					: fauxAssistantMessage(fauxToolCall("bash", { command: "rg --pi-no-such-flag -n sum ." }), { stopReason: "toolUse" });
			} else if (prompt.includes("单文件恢复验证")) {
				response = results.length ? fauxAssistantMessage("已写入回滚样例。")
					: fauxAssistantMessage(fauxToolCall("write", { path: "restore-example.txt", content: "fixture\\n" }), { stopReason: "toolUse" });
			} else if (prompt === "长预览写入验证" || prompt === "长路径预览写入验证") {
				response = results.length ? fauxAssistantMessage("已处理长预览。")
					: fauxAssistantMessage(fauxToolCall("write", {
						path: "src/" + (prompt === "长路径预览写入验证" ? "design-and-implementation/forms/layouts/".repeat(3) : "")
							+ "components/composer/interaction/renderers/agent/child-task-viewer/approval-queue-controller.ts",
						content: Array.from({ length: 55 }, (_, i) => `export const test${i} = true;`).join("\n"),
					}), { stopReason: "toolUse" });
			} else if (prompt === "异常清单审批验证") {
				response = results.length ? fauxAssistantMessage("异常清单验证结束。") : fauxAssistantMessage([
					fauxToolCall("write", { path: "invalid-todo.txt", content: "fixture" }),
					fauxToolCall("TodoWrite", { todos: [null] }),
				], { stopReason: "toolUse" });
			} else if (prompt.includes("审批拒绝验证")) {
				response = results.length ? fauxAssistantMessage(results[0].isError ? "写入已按你的选择取消。" : "写入已执行。")
					: fauxAssistantMessage(fauxToolCall("write", { path: "denied.txt", content: "should be denied\n" }), { stopReason: "toolUse" });
			} else if (prompt.includes("混合工具排队验证")) {
				response = results.length ? fauxAssistantMessage("混合批次已经结束。") : fauxAssistantMessage([
					fauxToolCall("write", { path: "mixed.txt", content: "demo" }),
					fauxToolCall("Agent", { description: "延后检查", prompt: "仅回复已检查", subagent_type: "general-purpose" }),
				], { stopReason: "toolUse" });
			} else if (prompt.includes("审批期间引擎退出验证") && process.env.PI_TEST_EXIT_MARKER) {
				// Only the isolated Pi process handling this fixture watches the test marker.
				if (!results.length) watchFile(process.env.PI_TEST_EXIT_MARKER, { interval: 50, persistent: false }, stat => {
					if (stat.nlink) process.exit(91);
				});
				response = results.length ? fauxAssistantMessage("未触发退出。")
					: fauxAssistantMessage([
						fauxToolCall("write", { path: "exit-one.txt", content: "fixture" }),
						fauxToolCall("write", { path: "exit-two.txt", content: "fixture" }),
						fauxToolCall("TodoWrite", { todos: [
							{ id: "test", status: "in_progress", content: "核对结果", activeForm: "正在核对结果" },
							{ id: "report", status: "pending", content: "发布记录" },
						] }),
					], { stopReason: "toolUse" });
			} else if (prompt.includes("连续写入审批验证")) {
				response = results.length ? fauxAssistantMessage("两笔写入均已处理。")
					: fauxAssistantMessage(["one.txt", "two.txt"].map(path =>
						fauxToolCall("write", { path, content: "demo" })), { stopReason: "toolUse" });
			} else if (prompt.includes("查看子任务时主会话等待审批")) {
				response = results.length ? fauxAssistantMessage("已启动后台观察。")
					: fauxAssistantMessage(fauxToolCall("Agent", {
						description: "E2E 观察", prompt: "停止生成验证", subagent_type: "general-purpose", run_in_background: true,
					}), { stopReason: "toolUse" });
			} else if (prompt.includes("子Agent审批面板验证")) {
				response = results.length
					? fauxAssistantMessage("已派发后台子 Agent 并准备处理结果。")
					: fauxAssistantMessage(
							fauxToolCall("Agent", {
								description: prompt.includes("最长说明") ? ("E2E 子审批 " + "数据导出工作表兼容性和工具链路异常的综合场景验证".repeat(7)).slice(0, 160)
									: prompt.startsWith("长路径") ? "E2E 子审批 数据导出工作表兼容性和工具链路异常的综合场景验证 检查用户确认范围" : "E2E 子审批",
								prompt: prompt.startsWith("长路径") ? "长路径预览写入验证" : prompt.startsWith("长预览") ? "长预览写入验证" : "审批拒绝验证",
								subagent_type: "general-purpose",
								run_in_background: true,
							}),
							{ stopReason: "toolUse" },
						);
			} else {
				response = fauxAssistantMessage("已收到补充指令，客户端与 Pi 引擎连接正常。");
			}
			fast.setResponses([response]);
			return fast.provider.streamSimple(model, context, streamOptions);
		},
	});
}
