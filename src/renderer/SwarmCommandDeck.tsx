import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, GitBranch, MessageSquare, Pause, Play, Radio, ShieldCheck, Sparkles, Users, Zap } from "lucide-react";
import { formatCompactDuration, formatCompactTokens } from "../delegation-format.ts";
import { Modal } from "../prototype/ui.tsx";
import type {
	CodingTier,
	DesktopTask,
	ExternalTask,
	TaskProgress,
	TeamMessageRecord,
	TeamRecord,
	TodoRecord,
	WorkflowRecord,
} from "../shared.ts";
import { AnimatedNumber } from "./AnimatedNumber.tsx";
import { useDeepSeaActive } from "./InteractiveEffects.tsx";
import { prefersReducedMotion } from "./Presence.tsx";
import {
	buildDemoSwarmGraph,
	buildLiveSwarmGraph,
	messageTypeLabel,
	renderSwarmCanvasBackdrop,
	SWARM_STAGE_HEIGHT,
	SWARM_STAGE_WIDTH,
	type SwarmGraphSnapshot,
	type SwarmNode,
	type SwarmNodeStatus,
} from "./swarm-topology.ts";

/**
 * Precision 7-cell hexagonal honeycomb glyph (1 queen center + 3 outer pulse cells).
 * Pure vector paths with zero text nodes so parent badge `textContent` stays untouched.
 */
export function SwarmHexGlyph({ active = false, size = 13 }: { active?: boolean; size?: number }) {
	return (
		<span className="cc-swarm-hex-glyph" data-active={active || undefined} aria-hidden="true">
			<svg width={size} height={size} viewBox="0 0 16 16" fill="none">
				<polygon
					points="8,5.1 10.5,6.55 10.5,9.45 8,10.9 5.5,9.45 5.5,6.55"
					fill="currentColor"
					fillOpacity="0.24"
					stroke="currentColor"
					strokeWidth="1.25"
				/>
				<polygon
					className="cc-hex-cell-outer"
					points="8,1.2 10.1,2.4 10.1,4.7 8,5.9 5.9,4.7 5.9,2.4"
					stroke="currentColor"
					strokeWidth="1.1"
				/>
				<polygon
					className="cc-hex-cell-outer"
					points="11.6,7.6 13.7,8.8 13.7,11.1 11.6,12.3 9.5,11.1 9.5,8.8"
					stroke="currentColor"
					strokeWidth="1.1"
				/>
				<polygon
					className="cc-hex-cell-outer"
					points="4.4,7.6 6.5,8.8 6.5,11.1 4.4,12.3 2.3,11.1 2.3,8.8"
					stroke="currentColor"
					strokeWidth="1.1"
				/>
			</svg>
		</span>
	);
}

/** How often the demo graph (node states, KPIs) is rebuilt while the canvas animates per frame. */
const SWARM_GRAPH_COMMIT_MS = 250;

const STATUS_TEXT: Record<SwarmNodeStatus, string> = {
	running: "运行中",
	waiting: "待确认",
	queued: "排队中",
	completed: "已完成",
	failed: "异常",
	idle: "待命",
};

function dotClassForStatus(st: SwarmNodeStatus): string {
	if (st === "running") return "run";
	if (st === "waiting") return "unknown";
	if (st === "completed") return "ok";
	if (st === "failed") return "err";
	return "queued";
}

export function SwarmHoneycombStage({
	graph,
	timeSec,
	clock,
	playing,
	onOpenTask,
}: {
	graph: SwarmGraphSnapshot;
	timeSec: number;
	/** Per-frame clock. When given, the canvas animates itself without re-rendering React. */
	clock?: { readonly current: { sec: number } };
	playing: boolean;
	onOpenTask?: (taskId: string, isExternal?: boolean) => void;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const [selectedId, setSelectedId] = useState<string>("coordinator");
	const [hoveredId, setHoveredId] = useState<string | null>(null);
	const deepSea = useDeepSeaActive();
	const reduced = prefersReducedMotion() || deepSea;

	useEffect(() => {
		if (!graph.nodes.some((n) => n.id === selectedId)) {
			setSelectedId("coordinator");
		}
	}, [graph.nodes, selectedId]);

	const activeFocusId = hoveredId ?? (selectedId !== "coordinator" ? selectedId : null);
	const drawRef = useRef<(t: number) => void>(() => {});

	const connectedIds = useMemo(() => {
		if (!activeFocusId) return null;
		const set = new Set<string>([activeFocusId]);
		for (const e of graph.edges) {
			if (e.from === activeFocusId) set.add(e.to);
			if (e.to === activeFocusId) set.add(e.from);
		}
		return set;
	}, [activeFocusId, graph.edges]);

	useEffect(() => {
		const canvas = canvasRef.current;
		const viewport = viewportRef.current;
		if (!canvas || !viewport) return;

		const syncCanvasSize = () => {
			const rect = viewport.getBoundingClientRect();
			const dpr = Math.min(2, window.devicePixelRatio || 1);
			const nextW = Math.max(320, Math.round((rect.width || SWARM_STAGE_WIDTH) * dpr));
			const nextH = Math.max(180, Math.round((rect.height || SWARM_STAGE_HEIGHT) * dpr));
			if (canvas.width !== nextW || canvas.height !== nextH) {
				canvas.width = nextW;
				canvas.height = nextH;
			}
		};
		syncCanvasSize();

		const draw = (t: number) => {
			const theme = document.documentElement.dataset.theme;
			const dark = theme === "dark" || theme === "grail";
			renderSwarmCanvasBackdrop(canvas, graph, t, {
				focusedNodeId: activeFocusId,
				dark,
				reducedMotion: reduced || !playing,
			});
		};
		drawRef.current = draw;
		const now = () => clock?.current.sec ?? timeSec;
		draw(now());

		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
			syncCanvasSize();
			draw(now());
		}) : null;
		ro?.observe(viewport);
		return () => ro?.disconnect();
	}, [graph, timeSec, clock, activeFocusId, reduced, playing]);

	useEffect(() => {
		if (!clock || !playing || reduced) return;
		let raf = 0;
		const frame = () => {
			drawRef.current(clock.current.sec);
			raf = requestAnimationFrame(frame);
		};
		raf = requestAnimationFrame(frame);
		return () => cancelAnimationFrame(raf);
	}, [clock, playing, reduced]);

	const selectedNode: SwarmNode =
		graph.nodes.find((n) => n.id === selectedId) ?? graph.nodes[0];

	const relatedMessages = useMemo(
		() =>
			graph.messages.filter(
				(m) => m.from === selectedNode?.handle || m.to === selectedNode?.handle || (selectedNode?.isQueen && m.to === "*"),
			),
		[graph.messages, selectedNode],
	);

	return (
		<div className="cc-swarm-workspace">
			<div className="cc-swarm-stage-card">
				<div className="cc-swarm-stage-head">
					<strong>
						<SwarmHexGlyph active={playing && !reduced} size={14} />
						<span>
							{graph.mode === "demo"
								? "蜂群动态拓扑推演 · 6 路异构节点"
								: `实时蜂群拓扑${graph.teamName ? ` · ${graph.teamName}` : ""}`}
						</span>
					</strong>
					<span className="cc-swarm-stage-legend" aria-hidden="true">
						<span><i className="run" />指令脉冲</span>
						<span><i className="msg" />节点信使</span>
						<span><i className="wait" />审批门禁</span>
					</span>
				</div>
				<div ref={viewportRef} className="cc-swarm-stage-viewport" role="group" aria-label="蜂群节点拓扑星图">
					<canvas ref={canvasRef} className="cc-swarm-canvas" aria-hidden="true" />
					{graph.nodes.map((node) => {
						const isSelected = node.id === selectedNode?.id;
						const dimmed = Boolean(connectedIds && !connectedIds.has(node.id));
						const leftPct = ((node.x / SWARM_STAGE_WIDTH) * 100).toFixed(2);
						const topPct = ((node.y / SWARM_STAGE_HEIGHT) * 100).toFixed(2);
						return (
							<button
								key={node.id}
								type="button"
								aria-pressed={isSelected}
								className={`cc-swarm-node ${node.isQueen ? "is-queen" : ""} status-${node.status} ${isSelected ? "is-selected" : ""} ${dimmed ? "is-dimmed" : ""}`.trim()}
								style={{ left: `${leftPct}%`, top: `${topPct}%` }}
								onMouseEnter={() => setHoveredId(node.id)}
								onMouseLeave={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
								onFocus={() => setHoveredId(node.id)}
								onBlur={() => setHoveredId((cur) => (cur === node.id ? null : cur))}
								onClick={() => setSelectedId(node.id)}
								title={`${node.label} (${node.roleBadge} · ${STATUS_TEXT[node.status]})`}
							>
								<span className="cc-swarm-node-top">
									{node.isQueen ? (
										<SwarmHexGlyph active={node.status === "running"} size={13} />
									) : (
										<span className={`cc-dot ${dotClassForStatus(node.status)}`} aria-hidden="true" />
									)}
									<span className="cc-swarm-node-title">{node.label}</span>
								</span>
								<span className="cc-swarm-node-role">
									{node.roleBadge} · {STATUS_TEXT[node.status]}
								</span>
							</button>
						);
					})}
				</div>
			</div>

			{selectedNode && (
				<aside className="cc-swarm-inspector" aria-label="选中蜂群节点详情">
					<div className="cc-swarm-inspector-head">
						<div>
							<h4>{selectedNode.label}</h4>
							<div className="cc-swarm-inspector-sub">
								{selectedNode.roleBadge} · {selectedNode.executor}
							</div>
						</div>
						<span className={`cc-action-badge ${selectedNode.status === "completed" ? "allow" : selectedNode.status === "failed" ? "deny" : "ask"}`}>
							{STATUS_TEXT[selectedNode.status]}
						</span>
					</div>

					{selectedNode.summary && (
						<div className="cc-swarm-inspector-summary">{selectedNode.summary}</div>
					)}

					<div className="cc-swarm-inspector-metrics">
						{selectedNode.worktree && (
							<span className="cc-source-tag">
								<GitBranch size={11} /> 独立 Worktree 隔离
							</span>
						)}
						{selectedNode.toolUses !== undefined && selectedNode.toolUses > 0 && (
							<span className="cc-source-tag">
								{selectedNode.toolUses} 次工具{selectedNode.lastToolName ? ` (${selectedNode.lastToolName})` : ""}
							</span>
						)}
						{selectedNode.tokens !== undefined && selectedNode.tokens > 0 && (
							<span className="cc-source-tag">{formatCompactTokens(selectedNode.tokens)} tokens</span>
						)}
						{selectedNode.durationMs !== undefined && selectedNode.durationMs > 0 && (
							<span className="cc-source-tag">{formatCompactDuration(selectedNode.durationMs)}</span>
						)}
					</div>

					{selectedNode.ownedTodos.length > 0 && (
						<ul className="cc-swarm-inspector-todos" aria-label="节点负责的任务项">
							{selectedNode.ownedTodos.map((todo) => (
								<li key={todo}>{todo}</li>
							))}
						</ul>
					)}

					{relatedMessages.length > 0 && (
						<div className="cc-swarm-inspector-sub">
							最近通信：{relatedMessages.at(-1)!.from} → {relatedMessages.at(-1)!.to === "*" ? "全员" : relatedMessages.at(-1)!.to}（{relatedMessages.at(-1)!.summary || messageTypeLabel(relatedMessages.at(-1)!.type)}）
						</div>
					)}

					{selectedNode.taskId && onOpenTask && graph.mode === "live" && (
						<div style={{ marginTop: "auto", paddingTop: 4 }}>
							<button
								type="button"
								className="secondary-button"
								style={{ width: "100%" }}
								onClick={() => onOpenTask(selectedNode.taskId!, selectedNode.isExternal)}
							>
								<Eye size={13} /> 打开该节点完整对话
							</button>
						</div>
					)}
				</aside>
			)}
		</div>
	);
}

export function SwarmTeamMessageFeed({ messages }: { messages: readonly TeamMessageRecord[] }) {
	if (!messages.length) return null;
	return (
		<section className="cc-swarm-feed" aria-label="蜂群团队结构化消息流">
			<div className="cc-swarm-feed-head">
				<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
					<Radio size={13} />
					<span>团队信使总线 ({messages.length})</span>
				</span>
				<span style={{ fontWeight: 400, color: "var(--cl-3)", fontSize: 11 }}>
					SendMessage · 点对点 / 广播 / 计划审批
				</span>
			</div>
			<div className="cc-swarm-feed-list">
				{[...messages].reverse().map((msg) => {
					const isBroadcast = msg.to === "*" || msg.type === "broadcast";
					const isApproval = msg.type.startsWith("plan_approval");
					const pendingCount = msg.pendingConversationIds?.length ?? 0;
					return (
						<div key={msg.id} className="cc-swarm-msg-card">
							<div className="cc-swarm-msg-meta">
								<span className="cc-swarm-msg-route">
									@{msg.from} → {isBroadcast ? "📡 全员 (*)" : `@${msg.to}`}
								</span>
								<span className={`cc-swarm-msg-kind ${isBroadcast ? "is-broadcast" : isApproval ? "is-approval" : ""}`.trim()}>
									{messageTypeLabel(msg.type)}
								</span>
								{msg.summary && <strong>{msg.summary}</strong>}
								{pendingCount > 0 && (
									<span className="cc-source-tag" title="等待目标成员回合空闲后自动唤醒投递">
										队列待投递 ({pendingCount})
									</span>
								)}
							</div>
							<div className="cc-swarm-msg-body">{msg.content}</div>
						</div>
					);
				})}
			</div>
		</section>
	);
}

export function SwarmCommandDeckDialog({
	tier,
	multiProfile,
	agentTeamsEnabled,
	team,
	tasks,
	externalTasks,
	workflows,
	todos,
	progressMap,
	canChangeTier,
	onSelectTier,
	onToggleAgentTeams,
	onOpenTask,
	onLaunchTemplate,
	close,
}: {
	tier: CodingTier;
	multiProfile?: string;
	agentTeamsEnabled: boolean;
	team: TeamRecord | null;
	tasks: readonly DesktopTask[];
	externalTasks: readonly ExternalTask[];
	workflows: readonly WorkflowRecord[];
	todos: readonly TodoRecord[];
	progressMap: Record<string, TaskProgress>;
	canChangeTier: boolean;
	onSelectTier: (tier: CodingTier) => void;
	onToggleAgentTeams: (next: boolean) => void;
	onOpenTask: (taskId: string, isExternal?: boolean) => void;
	onLaunchTemplate: (prompt: string, options?: { tier?: CodingTier; enableTeams?: boolean }) => void;
	close: () => void;
}) {
	const liveGraph = useMemo(
		() =>
			buildLiveSwarmGraph({
				tier,
				multiProfile,
				team,
				tasks,
				externalTasks,
				workflows,
				todos,
				progressMap,
			}),
		[tier, multiProfile, team, tasks, externalTasks, workflows, todos, progressMap],
	);

	const hasLiveSwarm = liveGraph.telemetry.totalWorkers > 0 || Boolean(team);
	const [viewMode, setViewMode] = useState<"live" | "demo">(hasLiveSwarm ? "live" : "demo");
	const [playing, setPlaying] = useState(true);
	// The canvas reads clockRef every frame; React only sees graphSec, committed a few times a second.
	const clockRef = useRef({ sec: 3.4 });
	const [graphSec, setGraphSec] = useState(3.4);
	const deepSea = useDeepSeaActive();

	useEffect(() => {
		if (hasLiveSwarm) setViewMode("live");
	}, [hasLiveSwarm]);

	useEffect(() => {
		if (!playing || prefersReducedMotion() || deepSea) return;
		let raf = 0;
		let last = 0;
		let committed = -Infinity;
		const step = (ts: number) => {
			const dt = last > 0 ? Math.min(0.064, (ts - last) / 1000) : 1 / 60;
			last = ts;
			clockRef.current.sec = (clockRef.current.sec + dt) % 120;
			if (viewMode === "demo" && ts - committed >= SWARM_GRAPH_COMMIT_MS) {
				committed = ts;
				setGraphSec(clockRef.current.sec);
			}
			raf = requestAnimationFrame(step);
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	}, [playing, deepSea, viewMode]);

	const activeGraph = useMemo(
		() => (viewMode === "demo" ? buildDemoSwarmGraph(graphSec % 12, tier === "standard" ? "ultracode" : tier) : liveGraph),
		[viewMode, graphSec, tier, liveGraph],
	);

	const kpi = activeGraph.telemetry;

	return (
		<Modal title="蜂群编排指挥舱 · Swarm Command Deck (/swarm)" close={close} wide className="cc-swarm-modal">
			<div className="cc-swarm-deck">
				<div className="cc-swarm-toolbar">
					<div className="cc-swarm-tier-pills" role="group" aria-label="蜂群编排档位">
						{(
							[
								{ id: "standard", label: "标准按需 (24x)", icon: ShieldCheck },
								{ id: "ultracode", label: "Ultracode 蜂群 (100x)", icon: Zap },
								{ id: "multi", label: "Multi 异构多引擎", icon: Users },
							] as const
						).map((item) => {
							const Icon = item.icon;
							return (
								<button
									key={item.id}
									type="button"
									className="cc-swarm-pill-btn"
									aria-pressed={tier === item.id}
									disabled={!canChangeTier}
									onClick={() => onSelectTier(item.id)}
								>
									<Icon size={13} />
									<span>{item.label}</span>
								</button>
							);
						})}
						<button
							type="button"
							className="cc-swarm-pill-btn"
							aria-pressed={agentTeamsEnabled}
							onClick={() => onToggleAgentTeams(!agentTeamsEnabled)}
							title="开启或关闭 TeamCreate / TeamDelete 与成员间 SendMessage 结构化通信总线"
						>
							<MessageSquare size={13} />
							<span>Agent Teams 总线：{agentTeamsEnabled ? "已开启" : "未开启"}</span>
						</button>
					</div>

					<div className="cc-swarm-mode-controls" role="group" aria-label="拓扑视图模式">
						<button
							type="button"
							className="cc-swarm-pill-btn"
							aria-pressed={viewMode === "live"}
							onClick={() => setViewMode("live")}
						>
							<span>实时态势 ({liveGraph.telemetry.totalWorkers})</span>
						</button>
						<button
							type="button"
							className="cc-swarm-pill-btn"
							aria-pressed={viewMode === "demo"}
							onClick={() => setViewMode("demo")}
						>
							<Sparkles size={12} />
							<span>动态推演预览</span>
						</button>
						<button
							type="button"
							className="cc-swarm-pill-btn"
							aria-label={playing ? "暂停拓扑动画" : "播放拓扑动画"}
							onClick={() => setPlaying((v) => !v)}
						>
							{playing ? <Pause size={12} /> : <Play size={12} />}
							<span>{playing ? "运行中" : "已暂停"}</span>
						</button>
					</div>
				</div>

				<div className="cc-swarm-kpis" role="region" aria-label="蜂群实时遥测指标">
					<div className="cc-swarm-kpi">
						<span>工蜂节点 (活跃 / 总计)</span>
						<strong className={kpi.runningWorkers > 0 ? "is-live" : undefined}>
							<AnimatedNumber value={`${kpi.runningWorkers} / ${kpi.totalWorkers}`} />
						</strong>
					</div>
					<div className="cc-swarm-kpi">
						<span>隔离 Worktree 舱</span>
						<strong>
							<AnimatedNumber value={kpi.isolatedWorktrees} /> 个
						</strong>
					</div>
					<div className="cc-swarm-kpi">
						<span>团队结构化信使</span>
						<strong>
							<AnimatedNumber value={kpi.teamMessageCount} /> 条
						</strong>
					</div>
					<div className="cc-swarm-kpi">
						<span>累计工具 / Token</span>
						<strong>
							<AnimatedNumber value={`${kpi.totalToolUses} 次 · ${formatCompactTokens(kpi.totalTokens)}`} />
						</strong>
					</div>
					<div className="cc-swarm-kpi">
						<span>{kpi.waitingApprovals > 0 ? "待确认审批门禁" : "工作流预算水位"}</span>
						<strong className={kpi.waitingApprovals > 0 ? "is-warn" : undefined}>
							{kpi.waitingApprovals > 0
								? `${kpi.waitingApprovals} 项待批`
								: kpi.workflowBudgetUsd > 0
									? `$${kpi.workflowSpentUsd.toFixed(2)} / $${kpi.workflowBudgetUsd.toFixed(2)}`
									: tier === "ultracode"
										? "上限 $3.00 / 100x"
										: "上限 $0.50 / 24x"}
						</strong>
					</div>
				</div>

				<SwarmHoneycombStage
					graph={activeGraph}
					timeSec={graphSec}
					clock={clockRef}
					playing={playing}
					onOpenTask={(taskId, isExt) => {
						close();
						onOpenTask(taskId, isExt);
					}}
				/>

				<SwarmTeamMessageFeed messages={activeGraph.messages} />

				<div className="cc-swarm-templates" role="group" aria-label="一键蜂群编排模板">
					<button
						type="button"
						className="cc-swarm-tpl-card"
						disabled={!canChangeTier}
						onClick={() => {
							onLaunchTemplate(
								"请按 ultracode 蜂群模式先扫描当前项目模块边界，再并行启动多路只读子 Agent 分片审查架构、安全与测试覆盖率，并用独立反驳 Agent 逐条复核结论后汇总。",
								{ tier: "ultracode" },
							);
							close();
						}}
					>
						<strong>🐝 并行全库侦察 + 对抗反驳蜂群</strong>
						<small>自动切至 Ultracode (100x)，主控分片并行扫描并由独立 Refuter 剔除假阳性发现</small>
					</button>
					<button
						type="button"
						className="cc-swarm-tpl-card"
						disabled={!canChangeTier}
						onClick={() => {
							onLaunchTemplate(
								"请将以下需求拆解为互不重叠的子模块，为每个写操作子 Agent 分配独立 Worktree (isolation: \"worktree\") 并行实现，完成后在主会话统一验证并合并：",
								{ tier: "ultracode" },
							);
							close();
						}}
					>
						<strong>⚡ 多 Worktree 隔离分片并行实现</strong>
						<small>每个工蜂在独立 Git Worktree 分支并行编码，零文件写冲突，主控统一验收合并</small>
					</button>
					<button
						type="button"
						className="cc-swarm-tpl-card"
						disabled={!canChangeTier}
						onClick={() => {
							onLaunchTemplate(
								"请调用 TeamCreate 创建协同战队，用 TodoCreate 建立带依赖关系的共享任务清单，指派侦察、实现与验证成员通过 SendMessage 协同推进当前任务：",
								{ enableTeams: true },
							);
							close();
						}}
					>
						<strong>🤝 开启 Agent Team 结构化信使战队</strong>
						<small>自动开启 Agent Teams 总线，建立共享依赖清单与成员间点对点/广播实时通信</small>
					</button>
				</div>
			</div>
		</Modal>
	);
}
