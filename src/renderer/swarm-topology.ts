import type {
	CodingTier,
	DesktopTask,
	ExternalTask,
	TaskProgress,
	TeamMessageRecord,
	TeamMessageType,
	TeamRecord,
	TodoRecord,
	WorkflowRecord,
} from "../shared.ts";

export type SwarmNodeStatus = "running" | "waiting" | "queued" | "completed" | "failed" | "idle";

export interface SwarmNode {
	id: string;
	label: string;
	handle: string;
	roleBadge: string;
	executor: string;
	status: SwarmNodeStatus;
	isQueen?: boolean;
	x: number;
	y: number;
	ring: 0 | 1 | 2;
	toolUses?: number;
	lastToolName?: string;
	tokens?: number;
	durationMs?: number;
	worktree?: boolean;
	ownedTodos: string[];
	summary?: string;
	taskId?: string;
	isExternal?: boolean;
}

export interface SwarmEdge {
	id: string;
	from: string;
	to: string;
	kind: "delegation" | "message" | "broadcast" | "approval" | "shutdown";
	active: boolean;
	label?: string;
	timestamp?: number;
}

export interface SwarmTelemetry {
	totalWorkers: number;
	runningWorkers: number;
	waitingApprovals: number;
	completedWorkers: number;
	failedWorkers: number;
	totalTokens: number;
	totalToolUses: number;
	isolatedWorktrees: number;
	teamMessageCount: number;
	workflowSpentUsd: number;
	workflowBudgetUsd: number;
}

export interface SwarmGraphSnapshot {
	mode: "live" | "demo";
	tier: CodingTier;
	teamName?: string;
	teamDescription?: string;
	multiProfile?: string;
	nodes: SwarmNode[];
	edges: SwarmEdge[];
	messages: TeamMessageRecord[];
	telemetry: SwarmTelemetry;
}

export const SWARM_STAGE_WIDTH = 680;
export const SWARM_STAGE_HEIGHT = 336;
const CENTER_X = 340;
const CENTER_Y = 168;

function mapTaskStatus(status: DesktopTask["status"] | ExternalTask["status"], waitingApproval?: boolean): SwarmNodeStatus {
	if (waitingApproval || status === "waiting_for_input") return "waiting";
	if (status === "running") return "running";
	if (status === "queued") return "queued";
	if (status === "completed") return "completed";
	if (status === "failed" || status === "cancelled" || status === "interrupted") return "failed";
	return "idle";
}

function inferRoleBadge(subagentType?: string, executor?: string, isTeammate?: boolean): string {
	const t = (subagentType || "").toLowerCase();
	if (t.includes("explore") || t.includes("search") || t.includes("research")) return "侦察斥候";
	if (t.includes("review") || t.includes("refut") || t.includes("verify") || t.includes("critic")) return "对抗复核";
	if (t.includes("plan") || t.includes("arch")) return "架构规划";
	if (executor && executor !== "pi" && executor !== "pi-model") return "异构引擎";
	if (isTeammate) return "战队成员";
	return "并行工蜂";
}

function assignRadialPositions(workers: Omit<SwarmNode, "x" | "y" | "ring">[]): SwarmNode[] {
	const total = workers.length;
	if (total === 0) return [];
	const ring1Count = total <= 7 ? total : Math.min(6, Math.ceil(total * 0.45));
	const ring2Count = Math.max(0, total - ring1Count);

	return workers.map((w, idx) => {
		const inRing1 = idx < ring1Count;
		const ring: 1 | 2 = inRing1 ? 1 : 2;
		const countInRing = inRing1 ? ring1Count : ring2Count;
		const posInRing = inRing1 ? idx : idx - ring1Count;
		// Elliptical aspect ratio fits wide 680x336 stage with generous breathing room
		const rx = inRing1 ? (total <= 4 ? 176 : 196) : 278;
		const ry = inRing1 ? (total <= 4 ? 96 : 106) : 134;
		const phaseOffset = inRing1 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / Math.max(3, countInRing);
		const angle = phaseOffset + (posInRing / Math.max(1, countInRing)) * Math.PI * 2;
		const x = Math.round(CENTER_X + Math.cos(angle) * rx);
		const y = Math.round(CENTER_Y + Math.sin(angle) * ry);
		return { ...w, x, y, ring };
	});
}

export interface BuildSwarmGraphInput {
	tier: CodingTier;
	multiProfile?: string;
	team?: TeamRecord | null;
	tasks: readonly DesktopTask[];
	externalTasks: readonly ExternalTask[];
	workflows: readonly WorkflowRecord[];
	todos: readonly TodoRecord[];
	progressMap?: Record<string, TaskProgress>;
	now?: number;
}

/** Synthesize a unified live Swarm Graph from Tasks, External Agents, Workflows, Teams, and Shared Todos. */
export function buildLiveSwarmGraph(input: BuildSwarmGraphInput): SwarmGraphSnapshot {
	const { tier, multiProfile, team, tasks, externalTasks, workflows, todos, progressMap = {}, now = Date.now() } = input;
	const todosByOwner = new Map<string, string[]>();
	for (const todo of todos) {
		if (todo.owner) {
			const clean = todo.owner.replace(/^@/, "");
			const list = todosByOwner.get(clean) ?? [];
			list.push(`#${todo.id} ${todo.subject}`);
			todosByOwner.set(clean, list);
		}
	}

	const rawWorkers: Omit<SwarmNode, "x" | "y" | "ring">[] = [];
	const nodeIdByMemberName = new Map<string, string>();
	const usedTaskIds = new Set<string>();

	// 1. Register Team Members first so @handles & structured messages link cleanly
	if (team) {
		for (const member of team.members) {
			if (member.conversationId === team.leaderConversationId || member.name === "team-lead") {
				nodeIdByMemberName.set(member.name, "coordinator");
				continue;
			}
			const matchedTask = member.agentId
				? tasks.find((t) => t.id === member.agentId)
				: tasks.find((t) => t.conversationId === member.conversationId);
			if (matchedTask) usedTaskIds.add(matchedTask.id);
			const prog = matchedTask ? progressMap[matchedTask.id] : undefined;
			const status: SwarmNodeStatus = matchedTask
				? mapTaskStatus(matchedTask.status, Boolean(matchedTask.pendingApprovals?.length || prog?.waitingForApproval))
				: member.status === "active"
					? "running"
					: member.status === "idle"
						? "idle"
						: "completed";
			const nodeId = `member:${member.name}`;
			nodeIdByMemberName.set(member.name, nodeId);
			rawWorkers.push({
				id: nodeId,
				label: `@${member.name}`,
				handle: member.name,
				roleBadge: inferRoleBadge(member.subagentType ?? matchedTask?.subagentType, "pi", true),
				executor: matchedTask?.stats?.model?.id ?? matchedTask?.model?.id ?? "Pi Agent",
				status,
				toolUses: prog?.toolUses ?? matchedTask?.stats?.toolUses,
				lastToolName: prog?.lastToolName,
				tokens: prog?.tokens?.total ?? matchedTask?.stats?.tokens?.total,
				durationMs:
					prog?.durationMs ??
					matchedTask?.stats?.durationMs ??
					Math.max(0, (matchedTask ? matchedTask.updatedAt : member.updatedAt) - member.joinedAt),
				worktree: Boolean(matchedTask?.worktreeId),
				ownedTodos: todosByOwner.get(member.name) ?? [],
				summary: matchedTask?.title ?? member.subagentType ?? "团队协作节点",
				taskId: matchedTask?.id,
			});
		}
	}

	// 2. External Multi-Executor Tasks (Codex, Claude Code, Kimi, Gemini, OpenCode...)
	for (const ext of externalTasks.slice(0, 10)) {
		const nodeId = `ext:${ext.id}`;
		rawWorkers.push({
			id: nodeId,
			label: ext.title.slice(0, 22) || ext.executor,
			handle: ext.executor,
			roleBadge: inferRoleBadge(ext.subagentType, ext.executor),
			executor: ext.model ? `${ext.executor} · ${ext.model}` : ext.executor,
			status: mapTaskStatus(ext.status, Boolean(ext.pendingApprovals?.length)),
			durationMs: Math.max(0, (ext.status === "running" ? now : ext.updatedAt) - ext.createdAt),
			worktree: Boolean(ext.worktreeId),
			ownedTodos: [],
			summary: ext.output ? ext.output.trim().split("\n").at(-1)?.slice(0, 72) : `${ext.executor} 外部执行器`,
			taskId: ext.id,
			isExternal: true,
		});
	}

	// 3. Native Pi Parallel Subagents
	for (const task of tasks) {
		if (usedTaskIds.has(task.id)) continue;
		if (rawWorkers.length >= 16) break;
		const prog = progressMap[task.id];
		const labelSrc = task.name || task.title || task.prompt.split("\n")[0] || "子 Agent";
		const handle = task.name || `agent-${rawWorkers.length + 1}`;
		rawWorkers.push({
			id: `task:${task.id}`,
			label: labelSrc.slice(0, 22),
			handle,
			roleBadge: inferRoleBadge(task.subagentType, "pi"),
			executor: task.stats?.model?.id ?? task.model?.id ?? "Pi Subagent",
			status: mapTaskStatus(task.status, Boolean(task.pendingApprovals?.length || prog?.waitingForApproval)),
			toolUses: prog?.toolUses ?? task.stats?.toolUses,
			lastToolName: prog?.lastToolName,
			tokens: prog?.tokens?.total ?? task.stats?.tokens?.total,
			durationMs:
				prog?.durationMs ??
				task.stats?.durationMs ??
				Math.max(0, (task.status === "running" ? now : task.updatedAt) - task.createdAt),
			worktree: Boolean(task.worktreeId),
			ownedTodos: todosByOwner.get(handle) ?? [],
			summary: prog?.lastToolName ? `正在调用 ${prog.lastToolName}` : task.title || task.prompt.slice(0, 72),
			taskId: task.id,
		});
	}

	// 4. Active Workflow Steps (when steps aren't already in tasks list)
	for (const wf of workflows.slice(0, 3)) {
		for (const [stepKey, step] of Object.entries(wf.steps ?? {})) {
			if (rawWorkers.length >= 16) break;
			if (step.taskId && tasks.some((t) => t.id === step.taskId)) continue;
			const st: SwarmNodeStatus =
				step.status === "running" ? "running"
				: step.status === "completed" || step.status === "replayed" ? "completed"
				: step.status === "failed" ? "failed"
				: "queued";
			const durationMs = step.completedAt
				? Math.max(0, step.completedAt - step.startedAt)
				: step.status === "running"
					? Math.max(0, now - step.startedAt)
					: undefined;
			rawWorkers.push({
				id: `wf:${wf.id}:${stepKey}`,
				label: (step.label || stepKey).slice(0, 22),
				handle: stepKey,
				roleBadge: stepKey.includes("refut") || stepKey.includes("review") ? "对抗复核" : "工作流节点",
				executor: wf.title,
				status: st,
				tokens: step.usage?.totalTokens,
				durationMs,
				ownedTodos: [],
				summary: `${wf.title} · ${step.label || stepKey}`,
				taskId: step.taskId,
			});
		}
	}

	const positionedWorkers = assignRadialPositions(rawWorkers);
	const anyRunning = positionedWorkers.some((w) => w.status === "running");
	const anyWaiting = positionedWorkers.some((w) => w.status === "waiting");

	const queenLabel =
		tier === "ultracode" ? "蜂后主控 · Ultracode"
		: tier === "multi" ? `异构主控 · ${multiProfile || "Multi"}`
		: team ? `战队主控 · ${team.name}`
		: "主控协调器 · Pi";

	const queenNode: SwarmNode = {
		id: "coordinator",
		label: queenLabel,
		handle: "team-lead",
		roleBadge: tier === "ultracode" ? "100x 并行编排" : tier === "multi" ? "跨引擎路由" : "主控中枢",
		executor: tier.toUpperCase(),
		status: anyWaiting ? "waiting" : anyRunning ? "running" : positionedWorkers.length > 0 ? "completed" : "idle",
		isQueen: true,
		x: CENTER_X,
		y: CENTER_Y,
		ring: 0,
		ownedTodos: todosByOwner.get("team-lead") ?? [],
		summary: team?.description ?? "负责任务分片、Worktree 隔离调度、结构化消息汇总与对抗复核收敛",
	};

	const nodes: SwarmNode[] = [queenNode, ...positionedWorkers];
	const edges: SwarmEdge[] = positionedWorkers.map((w) => ({
		id: `del:${w.id}`,
		from: "coordinator",
		to: w.id,
		kind: "delegation",
		active: w.status === "running" || w.status === "waiting",
	}));

	const messages = team?.messages ? [...team.messages].slice(-30) : [];
	// Overlay recent structured Team Message edges (last 8 messages)
	for (const msg of messages.slice(-8)) {
		const fromId = nodeIdByMemberName.get(msg.from) ?? (msg.from === "team-lead" ? "coordinator" : undefined);
		if (!fromId) continue;
		if (msg.to === "*" || msg.type === "broadcast") {
			for (const w of positionedWorkers) {
				if (w.id === fromId) continue;
				edges.push({
					id: `msg:${msg.id}:${w.id}`,
					from: fromId,
					to: w.id,
					kind: "broadcast",
					active: anyRunning || Date.now() - msg.timestamp < 25_000,
					label: msg.summary || "广播",
					timestamp: msg.timestamp,
				});
			}
		} else {
			const toId = nodeIdByMemberName.get(msg.to) ?? (msg.to === "team-lead" ? "coordinator" : undefined);
			if (toId && toId !== fromId) {
				const kind: SwarmEdge["kind"] =
					msg.type.startsWith("plan_approval") ? "approval"
					: msg.type.startsWith("shutdown") ? "shutdown"
					: "message";
				edges.push({
					id: `msg:${msg.id}`,
					from: fromId,
					to: toId,
					kind,
					active: true,
					label: msg.summary || messageTypeLabel(msg.type),
					timestamp: msg.timestamp,
				});
			}
		}
	}

	let workflowSpentUsd = 0;
	let workflowBudgetUsd = 0;
	for (const wf of workflows) {
		workflowSpentUsd += wf.budget?.spentCost ?? 0;
		workflowBudgetUsd += wf.budget?.maxCost ?? 0;
	}

	const telemetry: SwarmTelemetry = {
		totalWorkers: positionedWorkers.length,
		runningWorkers: positionedWorkers.filter((w) => w.status === "running").length,
		waitingApprovals: positionedWorkers.filter((w) => w.status === "waiting").length,
		completedWorkers: positionedWorkers.filter((w) => w.status === "completed").length,
		failedWorkers: positionedWorkers.filter((w) => w.status === "failed").length,
		totalTokens: positionedWorkers.reduce((sum, w) => sum + (w.tokens ?? 0), 0),
		totalToolUses: positionedWorkers.reduce((sum, w) => sum + (w.toolUses ?? 0), 0),
		isolatedWorktrees: positionedWorkers.filter((w) => w.worktree).length,
		teamMessageCount: messages.length,
		workflowSpentUsd,
		workflowBudgetUsd,
	};

	return {
		mode: "live",
		tier,
		teamName: team?.name,
		teamDescription: team?.description,
		multiProfile,
		nodes,
		edges,
		messages,
		telemetry,
	};
}

export function messageTypeLabel(type: TeamMessageType | string): string {
	switch (type) {
		case "broadcast":
			return "全员广播";
		case "plan_approval_request":
			return "计划呈批";
		case "plan_approval_response":
			return "计划批复";
		case "shutdown_request":
			return "停机请求";
		case "shutdown_response":
			return "停机确认";
		default:
			return "点对点信使";
	}
}

/** Parse `<teammate-message teammate_id="..." summary="...">body</teammate-message>` payloads cleanly. */
export function parseTeammateMessagePayload(
	rawContent: string,
	details?: unknown,
): { from: string; to?: string; type: string; summary?: string; body: string } {
	const rec = details && typeof details === "object" ? (details as Record<string, unknown>) : {};
	const detailFrom = typeof rec.from === "string" ? rec.from : typeof rec.sender === "string" ? rec.sender : undefined;
	const detailTo = typeof rec.to === "string" ? rec.to : undefined;
	const detailType = typeof rec.messageType === "string" ? rec.messageType : typeof rec.type === "string" ? rec.type : "message";
	const detailSummary = typeof rec.summary === "string" ? rec.summary : undefined;

	let text = rawContent.trim();
	const tagMatch = /^<teammate-message\b([^>]*)>([\s\S]*?)<\/teammate-message>$/i.exec(text);
	let attrFrom: string | undefined;
	let attrTo: string | undefined;
	let attrSummary: string | undefined;
	let attrType: string | undefined;
	if (tagMatch) {
		const attrs = tagMatch[1];
		attrFrom = /(?:teammate_id|from)="([^"]+)"/i.exec(attrs)?.[1];
		attrTo = /to="([^"]+)"/i.exec(attrs)?.[1];
		attrSummary = /summary="([^"]+)"/i.exec(attrs)?.[1];
		attrType = /type="([^"]+)"/i.exec(attrs)?.[1];
		text = tagMatch[2].trim();
	}
	const unescaped = text
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&");

	return {
		from: detailFrom || attrFrom || "teammate",
		to: detailTo || attrTo,
		type: attrType || detailType,
		summary: detailSummary || attrSummary,
		body: unescaped,
	};
}

/**
 * Rich 7-Node Interactive Swarm Choreography Demo (`0..12s` loop) so users can inspect
 * and test the full Swarm Honeycomb UI & Pheromone Messaging physics even while idle.
 */
export function buildDemoSwarmGraph(phaseSeconds = 4.2, tier: CodingTier = "ultracode"): SwarmGraphSnapshot {
	const t = ((phaseSeconds % 12) + 12) % 12;
	const rawWorkers: Omit<SwarmNode, "x" | "y" | "ring">[] = [
		{
			id: "demo:scout-arch",
			label: "@scout-arch",
			handle: "scout-arch",
			roleBadge: "侦察斥候",
			executor: "Pi · Explore",
			status: t < 3.2 ? "running" : "completed",
			toolUses: Math.min(9, 3 + Math.floor(t * 2)),
			lastToolName: t < 3.2 ? "grep" : "read",
			tokens: 14_200,
			durationMs: Math.round(Math.min(3.2, t) * 1000),
			ownedTodos: ["#1 扫描渲染层与 IPC 边界"],
			summary: "已完成 18 个核心模块的依赖图谱扫描并同步接口约束",
		},
		{
			id: "demo:scout-tests",
			label: "@scout-tests",
			handle: "scout-tests",
			roleBadge: "侦察斥候",
			executor: "Pi · Explore",
			status: t < 2.6 ? "running" : "completed",
			toolUses: 6,
			lastToolName: "read",
			tokens: 9_840,
			durationMs: 2600,
			ownedTodos: ["#2 盘点回归测试矩阵"],
			summary: "已提取 68 条质量门禁不变量与视口像素预算",
		},
		{
			id: "demo:worker-ui",
			label: "@worker-ui",
			handle: "worker-ui",
			roleBadge: "并行工蜂",
			executor: "Pi · Worktree-A",
			status: t < 2.2 ? "queued" : t < 8.4 ? "running" : "completed",
			toolUses: t < 2.2 ? 0 : Math.min(14, Math.floor((t - 2) * 2.4)),
			lastToolName: "edit",
			tokens: 28_600,
			durationMs: Math.max(0, Math.round(Math.min(6.2, t - 2.2) * 1000)),
			worktree: true,
			ownedTodos: ["#3 独立 Worktree 实现蜂群拓扑组件"],
			summary: "在隔离 Worktree 分支实现六边形星图与信使动效",
		},
		{
			id: "demo:codex-engine",
			label: "Codex · 核心引擎",
			handle: "codex-impl",
			roleBadge: "异构引擎",
			executor: "codex · gpt-5.4",
			status: t < 2.8 ? "queued" : t < 7.6 ? "running" : "completed",
			toolUses: t < 2.8 ? 0 : 11,
			lastToolName: "bash",
			tokens: 22_150,
			durationMs: Math.max(0, Math.round(Math.min(4.8, t - 2.8) * 1000)),
			worktree: true,
			isExternal: true,
			ownedTodos: ["#4 校验跨会话团队消息持久化"],
			summary: "验证 TeamsService 延迟投递队列与原子锁恢复",
		},
		{
			id: "demo:worker-verify",
			label: "@worker-verify",
			handle: "worker-verify",
			roleBadge: "并行工蜂",
			executor: "Pi · Worktree-B",
			status: t > 5.0 && t < 7.2 ? "waiting" : t >= 7.2 && t < 10.2 ? "running" : t >= 10.2 ? "completed" : "queued",
			toolUses: t < 5 ? 0 : 8,
			lastToolName: "bash",
			tokens: 16_400,
			durationMs: t < 5 ? 0 : Math.round(Math.min(5.2, t - 5) * 1000),
			worktree: true,
			ownedTodos: ["#5 运行打包态 Playwright 门禁"],
			summary: t > 5.0 && t < 7.2 ? "等待确认执行打包验证命令…" : "执行单元与端到端交互测试",
		},
		{
			id: "demo:refuter-red",
			label: "@refuter-red",
			handle: "refuter-red",
			roleBadge: "对抗复核",
			executor: "Claude · Refuter",
			status: t < 7.8 ? "idle" : t < 11.0 ? "running" : "completed",
			toolUses: t < 7.8 ? 0 : 7,
			lastToolName: "grep",
			tokens: 19_300,
			durationMs: t < 7.8 ? 0 : Math.round(Math.min(3.2, t - 7.8) * 1000),
			ownedTodos: ["#6 对抗反驳审查每一处边界结论"],
			summary: "默认假设存在回归缺陷，逐项独立复现并剔除假阳性结论",
		},
	];

	const positioned = assignRadialPositions(rawWorkers);
	const queen: SwarmNode = {
		id: "coordinator",
		label: "蜂后主控 · Ultracode",
		handle: "team-lead",
		roleBadge: "100x 蜂群中枢",
		executor: "ULTRACODE",
		status: t < 11.2 ? "running" : "completed",
		isQueen: true,
		x: CENTER_X,
		y: CENTER_Y,
		ring: 0,
		ownedTodos: ["#0 编排 6 路蜂群分片并合并 Worktree"],
		summary: "实时协调侦察斥候、双 Worktree 实现、异构 Codex 引擎与独立反驳复核",
	};

	const edges: SwarmEdge[] = [
		...positioned.map((w) => ({
			id: `del:${w.id}`,
			from: "coordinator",
			to: w.id,
			kind: "delegation" as const,
			active: w.status === "running" || w.status === "waiting",
		})),
		{
			id: "demo-edge-m1",
			from: "coordinator",
			to: positioned[0].id,
			kind: "broadcast",
			active: t < 4.8,
			label: "分片任务广播",
		},
	];

	const baseTs = 1_798_800_000_000;
	const demoMessages: TeamMessageRecord[] = [
		{
			id: "m1",
			teamName: "pi-swarm-alpha",
			from: "team-lead",
			to: "*",
			type: "broadcast",
			summary: "分片任务广播",
			content: "已锁定 6 个独立工作单元，侦察组先行输出接口契约，实现组在独立 Worktree 隔离改动。",
			timestamp: baseTs + 1000,
		},
		...(t >= 2.8
			? [
					{
						id: "m2",
						teamName: "pi-swarm-alpha",
						from: "scout-arch",
						to: "worker-ui",
						type: "message" as const,
						summary: "IPC 契约已就绪",
						content: "TeamRecord 已包含完整 members 与 messages 结构，前端可直接订阅 pi:teams:event 实时流。",
						timestamp: baseTs + 3200,
					},
				]
			: []),
		...(t >= 5.2
			? [
					{
						id: "m3",
						teamName: "pi-swarm-alpha",
						from: "worker-verify",
						to: "team-lead",
						type: "plan_approval_request" as const,
						summary: "请求执行打包回归",
						content: "双分支补丁已通过 tsc --noEmit，请求启动打包态 Electron Playwright 校验。",
						approve: true,
						timestamp: baseTs + 5400,
					},
				]
			: []),
		...(t >= 8.0
			? [
					{
						id: "m4",
						teamName: "pi-swarm-alpha",
						from: "codex-impl",
						to: "refuter-red",
						type: "message" as const,
						summary: "提交补丁供对抗反驳",
						content: "Worktree 改动已收敛，请按 REFUTED 默认假设检查窄窗视口与 reduced-motion 降级。",
						timestamp: baseTs + 8200,
					},
				]
			: []),
	];

	if (t >= 2.8) {
		edges.push({
			id: "demo-edge-m2",
			from: "demo:scout-arch",
			to: "demo:worker-ui",
			kind: "message",
			active: t < 6.5,
			label: "IPC 契约同步",
		});
	}
	if (t >= 5.2) {
		edges.push({
			id: "demo-edge-m3",
			from: "demo:worker-verify",
			to: "coordinator",
			kind: "approval",
			active: t < 8.0,
			label: "呈批回归计划",
		});
	}
	if (t >= 8.0) {
		edges.push({
			id: "demo-edge-m4",
			from: "demo:codex-engine",
			to: "demo:refuter-red",
			kind: "message",
			active: t < 11.2,
			label: "移交对抗复核",
		});
	}

	const runningWorkers = positioned.filter((w) => w.status === "running").length;
	const waitingApprovals = positioned.filter((w) => w.status === "waiting").length;
	const completedWorkers = positioned.filter((w) => w.status === "completed").length;

	return {
		mode: "demo",
		tier,
		teamName: "pi-swarm-alpha",
		teamDescription: "6 节点蜂群协同推演：双斥候侦察 + 双 Worktree 隔离实现 + Codex 异构验证 + Claude 对抗反驳",
		nodes: [queen, ...positioned],
		edges,
		messages: demoMessages,
		telemetry: {
			totalWorkers: positioned.length,
			runningWorkers,
			waitingApprovals,
			completedWorkers,
			failedWorkers: 0,
			totalTokens: 110_490,
			totalToolUses: positioned.reduce((s, w) => s + (w.toolUses ?? 0), 0),
			isolatedWorktrees: 3,
			teamMessageCount: demoMessages.length,
			workflowSpentUsd: Number((0.12 + (t / 12) * 0.46).toFixed(2)),
			workflowBudgetUsd: 3.0,
		},
	};
}

function drawHexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
	ctx.beginPath();
	for (let i = 0; i < 6; i++) {
		const angle = (Math.PI / 3) * i - Math.PI / 6;
		const px = cx + radius * Math.cos(angle);
		const py = cy + radius * Math.sin(angle);
		if (i === 0) ctx.moveTo(px, py);
		else ctx.lineTo(px, py);
	}
	ctx.closePath();
}

/**
 * Retina 2D Canvas backdrop renderer for the Swarm Honeycomb Stage:
 * draws subtle honeycomb grid cells, orbital radar rings, curved pheromone conduits,
 * directional signal packets, and radial broadcast shockwaves.
 */
export function renderSwarmCanvasBackdrop(
	canvas: HTMLCanvasElement,
	graph: SwarmGraphSnapshot,
	timeSec: number,
	options?: {
		focusedNodeId?: string | null;
		dark?: boolean;
		accentHex?: string;
		reducedMotion?: boolean;
	},
): void {
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const W = canvas.width;
	const H = canvas.height;
	if (W < 8 || H < 8) return;

	const scaleX = W / SWARM_STAGE_WIDTH;
	const scaleY = H / SWARM_STAGE_HEIGHT;
	const dark = Boolean(options?.dark);
	const reduced = Boolean(options?.reducedMotion);
	const focusedId = options?.focusedNodeId ?? null;

	ctx.save();
	ctx.clearRect(0, 0, W, H);
	ctx.scale(scaleX, scaleY);

	// 1. Subtle Honeycomb Hex Grid Field
	const hexR = 22;
	const hexW = Math.sqrt(3) * hexR;
	const hexH = 1.5 * hexR;
	ctx.lineWidth = 0.75;
	for (let row = -1; row <= Math.ceil(SWARM_STAGE_HEIGHT / hexH) + 1; row++) {
		for (let col = -1; col <= Math.ceil(SWARM_STAGE_WIDTH / hexW) + 1; col++) {
			const hx = col * hexW + (row % 2 ? hexW / 2 : 0);
			const hy = row * hexH;
			const dist = Math.hypot((hx - CENTER_X) / 1.35, hy - CENTER_Y);
			if (dist > 295) continue;
			const falloff = Math.max(0, 1 - dist / 295);
			ctx.strokeStyle = dark
				? `rgba(148, 163, 218, ${(0.03 + falloff * 0.065).toFixed(3)})`
				: `rgba(57, 85, 206, ${(0.025 + falloff * 0.055).toFixed(3)})`;
			drawHexPath(ctx, hx, hy, hexR - 1.5);
			ctx.stroke();
		}
	}

	// 2. Elliptical Orbital Rings
	for (const [rx, ry, alpha] of [
		[192, 104, 0.14],
		[278, 134, 0.08],
	] as const) {
		ctx.beginPath();
		ctx.ellipse(CENTER_X, CENTER_Y, rx, ry, 0, 0, Math.PI * 2);
		ctx.setLineDash([3, 5]);
		ctx.lineWidth = 1;
		ctx.strokeStyle = dark ? `rgba(165, 182, 255, ${alpha})` : `rgba(57, 85, 206, ${alpha})`;
		ctx.stroke();
	}
	ctx.setLineDash([]);

	// 3. Radial Broadcast Hexagonal Wavefront when active broadcast exists
	const hasActiveBroadcast = graph.edges.some((e) => e.kind === "broadcast" && e.active);
	if (hasActiveBroadcast && !reduced) {
		const waveProgress = (timeSec * 0.55) % 1;
		const waveR = 34 + waveProgress * 235;
		const waveAlpha = (1 - waveProgress) * (dark ? 0.26 : 0.2);
		ctx.strokeStyle = dark ? `rgba(165, 182, 255, ${waveAlpha.toFixed(3)})` : `rgba(57, 85, 206, ${waveAlpha.toFixed(3)})`;
		ctx.lineWidth = 1.4;
		drawHexPath(ctx, CENTER_X, CENTER_Y, waveR);
		ctx.stroke();
	}

	const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

	// 4. Curved Bezier Conduits & Animated Pheromone Signal Packets
	for (let i = 0; i < graph.edges.length; i++) {
		const edge = graph.edges[i];
		const from = nodeById.get(edge.from);
		const to = nodeById.get(edge.to);
		if (!from || !to) continue;

		const isRelated = !focusedId || edge.from === focusedId || edge.to === focusedId;
		const dimFactor = isRelated ? 1 : 0.34;

		// Control point bends peer-to-peer arcs gently away from the center
		const midX = (from.x + to.x) / 2;
		const midY = (from.y + to.y) / 2;
		const isPeerEdge = edge.kind !== "delegation";
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const norm = Math.hypot(dx, dy) || 1;
		const bend = isPeerEdge ? 26 : 10 * ((i % 2) * 2 - 1);
		const ctrlX = midX - (dy / norm) * bend;
		const ctrlY = midY + (dx / norm) * bend;

		let rgb = dark ? "165, 182, 255" : "57, 85, 206";
		if (edge.kind === "message") rgb = dark ? "94, 234, 212" : "15, 118, 110";
		else if (edge.kind === "approval") rgb = dark ? "251, 191, 36" : "180, 83, 9";
		else if (edge.kind === "shutdown") rgb = dark ? "248, 113, 113" : "220, 38, 38";
		else if (to.status === "completed") rgb = dark ? "110, 231, 183" : "15, 118, 110";
		else if (to.status === "waiting") rgb = dark ? "251, 191, 36" : "180, 83, 9";
		else if (to.status === "failed") rgb = dark ? "248, 113, 113" : "220, 38, 38";

		const baseAlpha = (edge.active ? (dark ? 0.52 : 0.44) : dark ? 0.22 : 0.18) * dimFactor;
		ctx.beginPath();
		ctx.moveTo(from.x, from.y);
		ctx.quadraticCurveTo(ctrlX, ctrlY, to.x, to.y);
		ctx.lineWidth = isPeerEdge ? 1.65 : edge.active ? 1.5 : 1.1;
		if (isPeerEdge) ctx.setLineDash([4, 3]);
		ctx.strokeStyle = `rgba(${rgb}, ${baseAlpha.toFixed(3)})`;
		ctx.stroke();
		ctx.setLineDash([]);

		// Traveling Pheromone / Telemetry Packets on active edges
		if (edge.active && !reduced && isRelated) {
			const packetCount = isPeerEdge ? 2 : 2;
			for (let p = 0; p < packetCount; p++) {
				const u = (timeSec * (isPeerEdge ? 0.72 : 0.58) + i * 0.19 + p * 0.5) % 1;
				const inv = 1 - u;
				const px = inv * inv * from.x + 2 * inv * u * ctrlX + u * u * to.x;
				const py = inv * inv * from.y + 2 * inv * u * ctrlY + u * u * to.y;

				const glow = ctx.createRadialGradient(px, py, 0, px, py, 7);
				glow.addColorStop(0, `rgba(${rgb}, ${(0.95 * dimFactor).toFixed(3)})`);
				glow.addColorStop(1, `rgba(${rgb}, 0)`);
				ctx.fillStyle = glow;
				ctx.beginPath();
				ctx.arc(px, py, 7, 0, Math.PI * 2);
				ctx.fill();

				ctx.fillStyle = dark ? "#ffffff" : `rgb(${rgb})`;
				ctx.beginPath();
				ctx.arc(px, py, 2.1, 0, Math.PI * 2);
				ctx.fill();
			}
		}
	}

	// 5. Queen Core Ambient Aura
	const queenAura = ctx.createRadialGradient(CENTER_X, CENTER_Y, 6, CENTER_X, CENTER_Y, 58);
	const pulse = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(timeSec * 2.6);
	queenAura.addColorStop(
		0,
		dark ? `rgba(165, 182, 255, ${(0.22 + pulse * 0.1).toFixed(3)})` : `rgba(57, 85, 206, ${(0.14 + pulse * 0.08).toFixed(3)})`,
	);
	queenAura.addColorStop(1, "rgba(57, 85, 206, 0)");
	ctx.fillStyle = queenAura;
	ctx.beginPath();
	ctx.arc(CENTER_X, CENTER_Y, 58, 0, Math.PI * 2);
	ctx.fill();

	ctx.restore();
}
