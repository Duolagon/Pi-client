import { safeConversationTitle } from "../conversation-title.ts";
import { executionNotice } from "./execution-notice.ts";
import { useExitGuard } from "./useExitGuard.ts";
import { cancellationTargets, isActiveTask as isActive, taskDescendants } from "../task-scope.ts";
import { ExternalEffortSelect } from "./ExternalEffortSelect.tsx";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, Check, Circle, Clock, Cloud, Eye, GitBranch, GitMerge, ListTodo, LoaderCircle, Play, Send, Square, Trash2, Users, Workflow } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import "./utility-panel.css";
import { TranscriptView } from "./TranscriptView.tsx";
import { ExternalApprovalCard } from "./ExternalApprovalCard.tsx";
import { ExternalTaskChanges } from "./ExternalTaskChanges.tsx";
import { ExternalTaskComparisons } from "./ExternalTaskComparisons.tsx";
import { ExternalTaskTimeline } from "./ExternalTaskTimeline.tsx";
import { pendingApprovalTool, PermissionDialog } from "./PermissionDialog.tsx";
import { CheckpointsDialog } from "./CheckpointsDialog.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import { AnimatedDetails } from "./SmoothCollapse.tsx";
import { SurfacePresence } from "./Presence.tsx";
import { RemoteJobsPanel } from "./RemoteJobsPanel.tsx";
import type { RemoteJobRecord } from "../remote-job-types.ts";
import { useTaskTranscript } from "./useTaskTranscript.ts";
import { formatCompactDuration, formatCompactTokens, formatTaskProgressSummary } from "../delegation-format.ts";
import { sharedTodoRows } from "./todo-list.ts";
import { taskStopLabel } from "./subagent-panel-state.ts";
import { computeChecklistEta, computeMonitorTiming, computeTodoTiming } from "../task-eta.ts";
import { truncateText } from "../delegation-limits.ts";
import type { Conversation, CronJobRecord, DesktopTask, ExternalExecutor, ExternalProvider, ExternalTask, Message, MonitorRecord, TaskProgress, TeamRecord, TodoRecord, WorkflowRecord, WorktreeInfo } from "../shared.ts";
import { SwarmHexGlyph, SwarmHoneycombStage, SwarmTeamMessageFeed } from "./SwarmCommandDeck.tsx";
import { buildLiveSwarmGraph } from "./swarm-topology.ts";
import { HumanComputerMatrix, PocketUniverseMotif, RingCityHubMotif } from "./three-body-motifs.tsx";

const tabCount = (count: number) => count > 0 ? " (" + count + ")" : "";

const TASK_STATUS_LABELS: Record<string, string> = {
	running: "运行中",
	starting: "启动中",
	queued: "排队中",
	waiting_for_input: "待确认",
	completed: "已完成",
	failed: "失败",
	cancelled: "已取消",
	interrupted: "已中断",
	exited: "已退出",
	stopped: "已停止",
	active: "活跃",
	idle: "空闲",
	ready: "就绪",
	merged: "已合并",
	cleaned: "已清理",
};

const TASK_STOP_REASON_LABELS: Record<string, string> = {
	max_turns: "达轮次上限",
	user_stop: "已手动停止",
	parent_abort: "主会话中止",
	restart: "重启中断",
	error: "执行出错",
};

const EXECUTOR_LABELS: Record<string, string> = { "pi-model":"Pi", codex: "Codex", claude: "Claude Code", kimi: "Kimi Code", antigravity: "Antigravity" };


function formatStatusBadge(status: string): string {
	return TASK_STATUS_LABELS[status] ?? status;
}

function formatStopReason(reason?: string): string | undefined {
	if (!reason || reason === "model_stop") return undefined;
	return TASK_STOP_REASON_LABELS[reason] ?? reason;
}

export interface TaskLaunchDraft {
	newPrompt: string;
	newExecutor: ExternalProvider | "pi";
	nativeModel: string;
	nativeEffort: string;
	isolation: "worktree" | "shared";
}

export function TasksDrawer({
	board,
	drafts,
	messages,
	streamingIndex,
	running,
	conversations,
	project,
	conversationId,
	readOnly = false,
	delegated = false,
	agentTeams = false,
	initialTaskId,
	tabRequest,
	onOpenSwarmDeck,
	close,
	onNotice,
	onInsertExample,
	fail,
}: {
	board: readonly TodoRecord[];
	drafts: Map<string, TaskLaunchDraft>;
	messages: readonly Message[];
	streamingIndex: number | null;
	running: boolean;
	conversations: Conversation[];
	project?: string;
	/** Active conversation; the stop-all action is scoped to its background work. */
	conversationId?: string;
	readOnly?: boolean;
	delegated?: boolean;
	agentTeams?: boolean;
	initialTaskId?: string;
	/** Latest tab request; a new `seq` switches tabs even while the drawer is open. */
	tabRequest?: { tab: "tasks" | "workflows"; seq: number };
	onOpenSwarmDeck?: () => void;
	close: () => void;
	onInsertExample: (text: string) => void;
	onNotice: (msg: string) => void;
	fail: (error: unknown) => void;
}) {
	const [showAll, setShowAll] = useState(!conversationId);
	const [tab, setTab] = useState<"tasks" | "remote" | "todos" | "cron" | "workflows" | "teams" | "worktrees">(tabRequest?.tab ?? "tasks");
	useEffect(() => {
		if (tabRequest) setTab(tabRequest.tab);
	}, [tabRequest?.seq]);
	const [armedAction, setArmedAction] = useState<string | null>(null);
	useEffect(() => {
		if (!armedAction) return;
		const timer = window.setTimeout(() => setArmedAction(null), 3200);
		return () => window.clearTimeout(timer);
	}, [armedAction]);
	const [remoteJobs, setRemoteJobs] = useState<RemoteJobRecord[]>([]);
	const [tasks, setTasks] = useState<DesktopTask[]>([]);
	const [externalTasks, setExternalTasks] = useState<ExternalTask[]>([]);
	const [monitors, setMonitors] = useState<MonitorRecord[]>([]);
	const todos = useMemo(() => sharedTodoRows(messages, board, streamingIndex), [messages, board, streamingIndex]);
	const timingActive = running && todos.some(item => item.status === "in_progress" && !item.paused);
	const [cronJobs, setCronJobs] = useState<CronJobRecord[]>([]);
	const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
	const [team, setTeam] = useState<TeamRecord | null>(null);
	const [progressMap, setProgressMap] = useState<Record<string, TaskProgress>>({});
	const [worktrees, setWorktrees] = useState<WorktreeInfo[]>([]);
	const [confirmWorktreeCleanup, setConfirmWorktreeCleanup] = useState<string>();
	const [retainedWorktreePath, setRetainedWorktreePath] = useState<string>();
	const [clockNow, setClockNow] = useState(() => Date.now());
	const hasActiveItems =
		monitors.some((m) => m.status === "running") ||
		timingActive ||
		tasks.some((t) => t.status === "running" || t.status === "queued" || t.status === "waiting_for_input") ||
		externalTasks.some((t) => t.status === "running" || t.status === "queued" || t.status === "waiting_for_input");
	useEffect(() => {
		if (!hasActiveItems) return;
		setClockNow(Date.now());
		const timer = setInterval(() => setClockNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasActiveItems]);
	const [detailTask, setDetailTask] = useState<DesktopTask | null>(null);
	const { view: detail, respond: respondToTask } = useTaskTranscript(window.pi, detailTask, fail);
	const [extDetail, setExtDetail] = useState<ExternalTask | null>(null);
	const [checkpointTask, setCheckpointTask] = useState<string>();
	const [extFollowUp, setExtFollowUp] = useState("");
	const [piFollowUp, setPiFollowUp] = useState("");
	const [notifyParent, setNotifyParent] = useState(false);
	const [executors, setExecutors] = useState<ExternalExecutor[]>([]);
	const draftKey = conversationId ?? "";
	const [draft, setDraft] = useState<TaskLaunchDraft>(() => drafts.get(draftKey) ?? {
		newPrompt: "", newExecutor: "pi", nativeModel: "", nativeEffort: "", isolation: "worktree",
	});
	const { newPrompt, newExecutor, nativeModel, nativeEffort, isolation } = draft;
	useExitGuard(!!newPrompt);
	const [launchError, setLaunchError] = useState("");
	const updateDraft = (patch: Partial<TaskLaunchDraft>) => {
		const next = { ...draft, ...patch };
		setLaunchError("");
		setDraft(next);
		if (next.newPrompt || next.nativeModel || next.newExecutor !== "pi" || next.isolation !== "worktree")
			drafts.set(draftKey, next);
		else drafts.delete(draftKey);
	};
	const [busy, setBusy] = useState(false);

	const canDelegate = Boolean(conversationId) && !delegated;
	const executorLabel = (id: ExternalProvider) => executors.find((executor) => executor.id === id)?.label ?? EXECUTOR_LABELS[id] ?? id;
	const executorHint = (executor: ExternalExecutor) => !canDelegate ? "请从主会话启动外部任务。"
		: !executor.enabled ? "执行器已停用。"
			: !executor.available ? executor.error || "本机执行器不可用。"
				: readOnly && !executor.capabilities.readOnly ? "该执行器无法强制只读。" : undefined;
	const externalOnly = newExecutor !== "pi";
	const selectedExecutor = executors.find((executor) => executor.id === newExecutor);
	const canStart = Boolean(project && newPrompt.trim() && !busy) &&
		(!externalOnly || (selectedExecutor !== undefined && !executorHint(selectedExecutor)));

	useEffect(() => {
		let mounted = true;
		void window.pi.externalAgents.executors().then((list) => { if (mounted) setExecutors(list); }).catch(() => {});
		return () => { mounted = false; };
	}, [conversationId]);

	const refresh = async () => {
		try {
			const [taskList, extList, wtList, monList, cronList, wfList, teamData] = await Promise.all([
				window.pi.tasks.list(),
				window.pi.externalAgents.list(),
				window.pi.worktrees.list(project),
				window.pi.monitors?.list ? window.pi.monitors.list() : Promise.resolve([]),
				window.pi.cron?.list ? window.pi.cron.list(conversationId) : Promise.resolve([]),
				window.pi.workflow?.list ? window.pi.workflow.list(conversationId) : Promise.resolve([]),
				agentTeams && conversationId && window.pi.teams?.get ? window.pi.teams.get(conversationId) : Promise.resolve(null),
			]);
			const sortedTasks = [...taskList].sort((a, b) => b.updatedAt - a.updatedAt);
			const sortedExt = [...extList].sort((a, b) => b.updatedAt - a.updatedAt);
			setTasks(sortedTasks);
			setExternalTasks(sortedExt);
			setWorktrees(wtList);
			setMonitors(monList);
			setCronJobs(cronList);
			setWorkflows(wfList);
			setTeam(teamData);
			if (initialTaskId && !detailTask && !extDetail) {
				const piMatch = sortedTasks.find((t) => t.id === initialTaskId);
				if (piMatch) void openDetail(piMatch);
				else {
					const extMatch = sortedExt.find((t) => t.id === initialTaskId);
					if (extMatch) void openExternalDetail(extMatch);
				}
			}
		} catch (error) {
			fail(error);
		}
	};

	useEffect(() => {
		void refresh();
		const unsubTasks = window.pi.tasks.onEvent((event) => {
			if (event.type === "task_progress") {
				setProgressMap((prev) => ({ ...prev, [event.taskId]: event.progress }));
				return;
			}
			if (event.type === "task_updated") {
				setTasks((prev) => {
					const filtered = prev.filter((t) => t.id !== event.task.id);
					return [event.task, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
				});
				setDetailTask((prev) => (prev?.id === event.task.id ? event.task : prev));
				if (!["queued", "running", "waiting_for_input"].includes(event.task.status)) {
					setProgressMap((prev) => {
						if (!(event.task.id in prev)) return prev;
						const next = { ...prev };
						delete next[event.task.id];
						return next;
					});
				}
			}
		});
		const unsubExternal = window.pi.externalAgents.onEvent((packet) => {
			if (packet.event.type === "task_updated") {
				const updated = packet.event.task;
				setExternalTasks((prev) => {
					const filtered = prev.filter((t) => t.id !== updated.id);
					return [updated, ...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
				});
				setExtDetail((prev) => prev?.id === updated.id && updated.eventSequence >= prev.eventSequence ? updated : prev);
			}
		});
		const unsubMonitors = window.pi.monitors?.onEvent?.(event => {
			if (event.type === "monitor_removed") setMonitors(items => items.filter(item => item.id !== event.id));
			else setMonitors(items => items.some(item => item.id === event.monitor.id)
				? items.map(item => item.id === event.monitor.id ? event.monitor : item)
				: [event.monitor, ...items]);
		});
		const unsubCron = window.pi.cron?.onEvent?.(() => {
			if (window.pi.cron?.list) {
				void window.pi.cron.list(conversationId).then(setCronJobs).catch(() => {});
			}
		});
		const unsubWorkflows = window.pi.workflow?.onEvent?.(() => {
			if (window.pi.workflow?.list) {
				void window.pi.workflow.list(conversationId).then(setWorkflows).catch(() => {});
			}
		});
		const unsubTeams = window.pi.teams?.onEvent?.(() => {
			if (agentTeams && conversationId && window.pi.teams?.get) {
				void window.pi.teams.get(conversationId).then(setTeam).catch(() => {});
			}
		});
		return () => {
			unsubTasks();
			unsubExternal();
			unsubMonitors?.();
			unsubCron?.();
			unsubWorkflows?.();
			unsubTeams?.();
		};
	}, [project, conversationId, agentTeams]);

	useEffect(() => {
		setRemoteJobs([]);
		if (!conversationId || !window.pi.remoteJobs) return;
		let active = true;
		const load = () => {
			void window.pi.remoteJobs.list(conversationId).then((jobs) => {
				if (active) setRemoteJobs(jobs);
			}).catch((error) => { if (active) fail(error); });
		};
		const unsubscribe = window.pi.remoteJobs.onChange(load);
		load();
		return () => {
			active = false;
			unsubscribe();
		};
	}, [conversationId]);

	const openDetail = (task: DesktopTask) => {
		setExtDetail(null);
		setDetailTask(task);
	};

	const openExternalDetail = async (task: ExternalTask) => {
		setDetailTask(null);
		setExtDetail(task);
		setExtFollowUp("");
		try {
			const fresh = await window.pi.externalAgents.snapshot(task.id);
			setExtDetail((previous) => previous?.id === task.id && fresh.eventSequence >= previous.eventSequence ? fresh : previous);
		} catch (error) {
			fail(error);
		}
	};

	const startTask = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!canStart) return;
		const prompt = newPrompt.trim();
		setLaunchError("");
		setBusy(true);
		try {
			if (newExecutor === "pi") {
				// A manually started Pi task owns a separate conversation, not a delegated child.
				await window.pi.tasks.start({
					project, message: prompt, isolation: readOnly ? "shared" : isolation,
					...(readOnly ? { permissionMode: "read" } : {}),
				});
				setShowAll(true);
				setArmedAction(null);
			} else {
				const task = await window.pi.externalAgents.start({
					executor: newExecutor, conversationId, prompt,
					description: truncateText(prompt.replace(/\s+/g, " "), 160),
					isolation: readOnly ? "shared" : "worktree",
					...(nativeModel.trim() ? { model: nativeModel.trim() } : {}),
					...(nativeEffort.trim() ? { effort: nativeEffort.trim() } : {}),
				});
				await openExternalDetail(task);
			}
			if (drafts.get(draftKey) === draft) drafts.delete(draftKey);
			setDraft({ ...draft, newPrompt: "" });
			await refresh();
		} catch (error) {
			setLaunchError(error instanceof Error ? error.message.replace(/^Error invoking remote method.*?: Error: /, "") : "请稍后重试。");
		} finally {
			setBusy(false);
		}
	};

	const sendExternalFollowUp = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!extDetail || !extFollowUp.trim()) return;
		setBusy(true);
		try {
			const updated = await window.pi.externalAgents.send({
				taskId: extDetail.id,
				message: extFollowUp.trim(),
				runInBackground: extDetail.runInBackground ?? false,
			});
			setExtDetail((previous) => previous?.id === updated.id && updated.eventSequence >= previous.eventSequence ? updated : previous);
			setExtFollowUp("");
			if (updated.sendDisposition === "steered") onNotice("补充指令已送达当前轮次。");
			else if (updated.sendDisposition === "queued") onNotice("补充指令已排到下一轮。");
			await refresh();
		} catch (error) {
			fail(error);
		} finally {
			setBusy(false);
		}
	};

	const sendPiFollowUp = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!detailTask || detailTask.cancelState || !piFollowUp.trim()) return;
		setBusy(true);
		try {
			const sent = await window.pi.tasks.send({
				taskId: detailTask.id,
				message: piFollowUp.trim(),
				...(detailTask.parentConversationId ? { notifyParent } : {}),
			});
			setPiFollowUp("");
			onNotice(sent.status === "delivered_to_running_agent" ? "消息已送达运行中的子 Agent。" : "已继续对话，任务正在执行。");
			openDetail(sent.task);
		} catch (error) {
			fail(error);
		} finally {
			setBusy(false);
		}
	};

	const mergeWorktree = async (id: string) => {
		setBusy(true);
		try {
			const res = await window.pi.worktrees.merge(id);
			if (res.status === "blocked") fail(new Error(`合并受阻：${res.reason}`));
			else {
				onNotice(`Worktree 已合并 (${res.status})：${res.head.slice(0, 8)}`);
				await refresh();
			}
		} catch (error) {
			fail(error);
		} finally {
			setBusy(false);
		}
	};

	const removeWorktree = async (id: string) => {
		setBusy(true);
		try {
			const result = await window.pi.worktrees.remove(id, { preserveIgnored: true });
			setConfirmWorktreeCleanup(undefined);
			setRetainedWorktreePath(result.retainedIgnoredPath);
			onNotice("已清理 Worktree。");
			await refresh();
		} catch (error) {
			fail(error);
		} finally {
			setBusy(false);
		}
	};

	const descendants = conversationId ? taskDescendants(tasks, conversationId) : new Set<string>();
	const visibleTasks = showAll ? tasks : tasks.filter(task => descendants.has(task.conversationId) || task.conversationId === conversationId);
	const visibleExternal = showAll ? externalTasks : externalTasks.filter(task => task.parentConversationId === conversationId);
	const visibleMonitors = showAll ? monitors : monitors.filter(m => m.conversationId === conversationId || m.rootConversationId === conversationId);
	const totalTasks = visibleTasks.length + visibleExternal.length + visibleMonitors.length;
	const titles = new Map(conversations.map(c => [c.id, c.title]));
	const ownerName = (id: string) => `${titles.get(id) ?? "会话"} #${id.slice(0, 8)}`;
	const backgroundChildren = conversationId
		? cancellationTargets(tasks, conversationId, { backgroundOnly: true }).length +
			externalTasks.filter(task => task.parentConversationId === conversationId && task.runInBackground && isActive(task.status)).length
		: 0;
	const backgroundMonitors = conversationId ? monitors.filter((monitor) => monitor.status === "running" &&
		(monitor.conversationId === conversationId || monitor.rootConversationId === conversationId)).length : 0;
	const backgroundCount = backgroundChildren + backgroundMonitors;
	const stopAllBackground = async () => {
		if (!conversationId || !backgroundCount) return;
		if (armedAction !== "stop-all") {
			setArmedAction("stop-all");
			return;
		}
		setArmedAction(null);
		setBusy(true);
		try {
			const { stopped } = await window.pi.tasks.stopAll(conversationId);
			onNotice(stopped ? `已停止 ${stopped} 项后台任务。` : "当前会话没有运行中的后台任务。");
			await refresh();
		} catch (error) {
			fail(error);
		} finally {
			setBusy(false);
		}
	};

	if (checkpointTask) return (
		<CheckpointsDialog conversationId={checkpointTask} close={() => setCheckpointTask(undefined)} onRestored={onNotice} />
	);
	return (
		<Modal title="后台任务、子 Agent 与 Worktree (/tasks)" close={close} wide>
			<div className="simple-dialog pi-utilities pi-task-manager">
				<SlidingTabList className="cc-modal-tabs" role="tablist">
					<button type="button" role="tab" aria-selected={tab === "tasks"} onClick={() => setTab("tasks")}>
						<Users size={13} /> 任务与子 Agent{tabCount(totalTasks)}
					</button>
					{conversationId && (
						<button type="button" role="tab" aria-selected={tab === "remote"} onClick={() => setTab("remote")}>
							<Cloud size={13} /> 远端任务{tabCount(remoteJobs.length)}
						</button>
					)}
					<button type="button" role="tab" aria-selected={tab === "todos"} onClick={() => setTab("todos")}>
						<ListTodo size={13} /> 任务清单{tabCount(todos.length)}
					</button>
					<button type="button" role="tab" aria-selected={tab === "cron"} onClick={() => setTab("cron")}>
						<Clock size={13} /> 定时唤醒{tabCount(cronJobs.length)}
					</button>
					<button type="button" role="tab" aria-selected={tab === "workflows"} onClick={() => setTab("workflows")}>
						<Workflow size={13} /> 工作流{tabCount(workflows.length)}
					</button>
					{agentTeams && (
						<button type="button" role="tab" aria-selected={tab === "teams"} onClick={() => setTab("teams")}>
							<Users size={13} /> 团队{tabCount(team ? team.members.length : 0)}
						</button>
					)}
					<button type="button" role="tab" aria-selected={tab === "worktrees"} onClick={() => setTab("worktrees")}>
						<GitBranch size={13} /> Worktrees{tabCount(worktrees.length)}
					</button>
				</SlidingTabList>

				<div key={tab} className="cc-tab-panel">
				{tab === "remote" && conversationId && (
					<RemoteJobsPanel key={conversationId} conversationId={conversationId} jobs={remoteJobs} fail={fail} />
				)}
				{tab === "tasks" && (
					<div className="cc-controls-body">
						{conversationId && !detailTask && !extDetail && (
							<div className="cc-tool-ctrl-actions pi-task-scope" role="group" aria-label="任务范围">
								{[false, true].map(all => (
									<button key={String(all)} type="button" aria-pressed={showAll === all}
										className={`cc-mini-btn ${showAll === all ? "active" : ""}`}
										onClick={() => { setShowAll(all); setArmedAction(null); }}>
										{all ? "全部会话" : "当前会话"}
									</button>
								))}
								<RingCityHubMotif
									activeCount={
										visibleTasks.filter((t) => t.status === "running").length +
										visibleExternal.filter((t) => t.status === "running").length +
										visibleMonitors.filter((m) => m.status === "running").length
									}
									approvalCount={
										visibleTasks.filter((t) => t.status === "waiting_for_input").length +
										visibleExternal.filter((t) => t.status === "waiting_for_input").length
									}
								/>
								{onOpenSwarmDeck && (
									<button
										type="button"
										className="cc-mini-btn"
										style={{ marginLeft: "auto" }}
										onClick={() => {
											close();
											onOpenSwarmDeck();
										}}
									>
										<SwarmHexGlyph active={hasActiveItems} size={12} /> 蜂群拓扑舱
									</button>
								)}
							</div>
						)}
						{!detailTask && !extDetail && visibleExternal.length + visibleTasks.length >= 2 && (
							<HumanComputerMatrix
								cells={[
									...visibleExternal.map((t) => ({
										id: `ext:${t.id}`,
										label: `${t.title} (${formatStatusBadge(t.status)})`,
										state: (t.status === "running" ? "run" : t.status === "waiting_for_input" ? "wait" : t.status === "queued" ? "queued" : t.status === "completed" ? "ok" : "err") as "run" | "wait" | "queued" | "ok" | "err",
									})),
									...visibleTasks.map((t) => ({
										id: `pi:${t.id}`,
										label: `${t.name || t.title || "子任务"} (${formatStatusBadge(t.status)})`,
										state: (t.status === "running" ? "run" : t.status === "waiting_for_input" ? "wait" : t.status === "queued" ? "queued" : t.status === "completed" ? "ok" : "err") as "run" | "wait" | "queued" | "ok" | "err",
									})),
								]}
								onSelect={(cellId) => {
									if (cellId.startsWith("ext:")) {
										const found = visibleExternal.find((t) => `ext:${t.id}` === cellId);
										if (found) void openExternalDetail(found);
									} else {
										const found = visibleTasks.find((t) => `pi:${t.id}` === cellId);
										if (found) void openDetail(found);
									}
								}}
							/>
						)}
						{!showAll && backgroundCount > 0 && !detailTask && !extDetail && (
							<div className="cc-task-stop-all">
								<span>当前会话有 {backgroundCount} 项活跃后台任务。</span>
								<button
									type="button"
									className={`cc-mini-btn danger ${armedAction === "stop-all" ? "is-armed" : ""}`.trim()}
									title="停止当前会话的全部后台任务（Ctrl+X Ctrl+K）"
									disabled={busy}
									onClick={() => void stopAllBackground()}
								>
									<Square size={12} /> {armedAction === "stop-all" ? `确认停止 (${backgroundCount})` : "停止全部后台任务"}
								</button>
							</div>
						)}
						{!detailTask && !extDetail && <form className="cc-task-start" onSubmit={(e) => void startTask(e)}>
							<input
								placeholder="新建后台任务指令…"
								aria-label="新建后台任务指令"
								value={newPrompt}
								onChange={(e) => updateDraft({ newPrompt: e.target.value })}
								disabled={busy || !project}
							/>
							<SelectPopover
								ariaLabel="任务执行器"
								direction="down"
								value={newExecutor}
								disabled={busy || !project}
								options={[{ value: "pi", label: "Pi" }, ...executors.map((executor) => {
									const hint = executorHint(executor);
									return { value: executor.id, label: executor.label ?? EXECUTOR_LABELS[executor.id] ?? executor.id, disabled: Boolean(hint), hint };
								})]}
								onChange={(value) => {
									updateDraft({ newExecutor: value as ExternalProvider | "pi", nativeModel: "", nativeEffort: "" });
								}}
							/>
							{externalOnly || readOnly ? <span className="cc-source-tag">{readOnly ? "只读 · 共享目录" : "Worktree 隔离"}</span> : <SelectPopover
								ariaLabel="隔离模式"
								direction="down"
								align="right"
								value={isolation}
								disabled={busy || !project}
								options={[
									{ value: "worktree", label: "Worktree 隔离" },
									{ value: "shared", label: "共享目录" },
								]}
								onChange={(val) => updateDraft({ isolation: val as "worktree" | "shared" })}
							/>}
							<button type="submit" className="primary-button" disabled={!canStart}>
								<Play size={13} /> 启动
							</button>
							{externalOnly && <div className="cc-external-launch-options">
								<input aria-label="任务模型" placeholder="模型 · 默认" value={nativeModel} onChange={(event) => updateDraft({ nativeModel: event.target.value, nativeEffort: "" })} disabled={busy} maxLength={200} spellCheck={false} />
								<ExternalEffortSelect
									ariaLabel="任务思考强度"
									executor={selectedExecutor}
									conversationId={conversationId}
									model={nativeModel}
									value={nativeEffort}
									disabled={busy}
									onChange={(value) => updateDraft({ nativeEffort: value })}
								/>
							</div>}
							{readOnly && <small className="subtle-note cc-task-feedback">当前模式不允许创建 Worktree。任务只能读取共享目录。</small>}
							{launchError && <div role="alert" className="cc-task-feedback">启动失败，{launchError}</div>}
						</form>}

						{detail && detailTask ? (
							<div className="cc-task-detail">
								<div className="cc-rewind-head">
									<div>
										<strong>{detailTask.name || detailTask.title || detailTask.subagentType || "子任务"}</strong>
										{detailTask.subagentType && <span className="cc-source-tag">{detailTask.subagentType}</span>}
										<span className="cc-source-tag">{taskStopLabel(detailTask.cancelState) ?? formatStatusBadge(detailTask.status)}</span>
										{formatStopReason(detailTask.stopReason) && (
											<span className="cc-source-tag muted" title={detailTask.stopReason}>
												{formatStopReason(detailTask.stopReason)}
											</span>
										)}
										{isActive(detailTask.status) && !detailTask.cancelState && progressMap[detailTask.id] && (
											<span className="cc-source-tag muted">{formatTaskProgressSummary(progressMap[detailTask.id])}</span>
										)}
									</div>
									<div className="cc-tool-ctrl-actions">
										{isActive(detailTask.status) && !detailTask.cancelState && !detailTask.runInBackground && (detailTask.readOnly || detailTask.worktreeId) && (
											<button
												type="button"
												className="cc-mini-btn"
												onClick={() => void window.pi.tasks.background(detailTask.id).then(() => onNotice("已转到后台运行。")).catch(fail)}
											>
												<ArrowDownToLine size={12} /> 转后台
											</button>
										)}
										<button type="button" className="secondary-button" onClick={() => setDetailTask(null)}>
											返回列表
										</button>
									</div>
								</div>
								{!detailTask.cancelState && detail.pendingUI.map((req, idx) => (
									<PermissionDialog
										key={req.id}
										inline
										request={req}
										conversationId={detailTask.id}
										project={detailTask.workingDirectory}
										queuePosition={detail.pendingUI.length > 1 ? { index: idx + 1, total: detail.pendingUI.length } : undefined}
										respond={respondToTask}
										fail={fail}
									/>
								))}
								<div className="cc-task-transcript">
									<TranscriptView transcript={detail.history} approvalTool={pendingApprovalTool(detail.pendingUI[0])} />
								</div>
								{!detail.pendingUI.length && !detailTask.quarantined && detailTask.status !== "queued" && (
									<form className="cc-task-start" onSubmit={(e) => void sendPiFollowUp(e)}>
										<input
											placeholder={isActive(detailTask.status) ? "向运行中的子 Agent 补充说明…" : "继续对话（保留之前的上下文）…"}
											value={piFollowUp}
											onChange={(e) => setPiFollowUp(e.target.value)}
											disabled={busy || !!detailTask.cancelState}
										/>
										{detailTask.parentConversationId && !isActive(detailTask.status) && (
											<label className="live-setting-toggle cc-task-notify" title="本轮完成后，把结果作为子 Agent 通知交付给发起它的会话">
												<input type="checkbox" checked={notifyParent} onChange={(e) => setNotifyParent(e.target.checked)} disabled={busy} />
												<span>完成后通知父会话</span>
											</label>
										)}
										<button type="submit" className="primary-button" disabled={busy || !!detailTask.cancelState || !piFollowUp.trim()}>
											<Send size={13} /> {isActive(detailTask.status) ? "发送" : "继续对话"}
										</button>
									</form>
								)}
							</div>
						) : extDetail ? (
							<div className="cc-task-detail">
								<div className="cc-rewind-head">
									<div>
										<strong>{extDetail.title}</strong>
										<span className="cc-source-tag">{executorLabel(extDetail.executor)}</span>
										<span className="cc-source-tag">第 {extDetail.turn} 轮</span>
										<span className="cc-source-tag" title={extDetail.status}>{formatStatusBadge(extDetail.status)}</span>
										{extDetail.model && <span className="cc-source-tag">{extDetail.model}</span>}
										{extDetail.effort && <span className="cc-source-tag">{extDetail.effort}</span>}
										{Boolean(extDetail.pendingMessages) && <span className="cc-source-tag">{extDetail.pendingMessages} 条待追加</span>}
									</div>
									<div className="cc-tool-ctrl-actions">
										{!extDetail.readOnly && (
											<button type="button" className="secondary-button" onClick={() => setCheckpointTask(extDetail.id)}>查看检查点</button>
										)}
										<button type="button" className="secondary-button" onClick={() => setExtDetail(null)}>返回列表</button>
									</div>
								</div>
								<div key={extDetail.id} className="cc-task-transcript cc-external-task-content">
									{extDetail.pendingApprovals.map((req) => (
										<ExternalApprovalCard key={req.id} task={extDetail} request={req}
											onRespond={(response) => window.pi.externalAgents.respond(extDetail.id, req.id, response)} fail={fail} />
									))}
									<div className="cc-external-task-output">
										<pre className="cc-bash-out">{extDetail.output || "(暂无输出)"}</pre>
										{extDetail.error && <p className="subtle-note cc-external-task-error">{extDetail.error}</p>}
										{extDetail.structuredOutput !== undefined && (
											<AnimatedDetails summary="结构化结果"><pre className="cc-bash-out">{JSON.stringify(extDetail.structuredOutput, null, 2)}</pre></AnimatedDetails>
										)}
									</div>
									<ExternalTaskTimeline task={extDetail} />
									<ExternalTaskChanges task={extDetail} fail={fail} />
									<ExternalTaskComparisons task={extDetail} tasks={externalTasks} executors={executors}
										executorLabel={executorLabel} statusLabel={formatStatusBadge} onOpenTask={openExternalDetail} fail={fail} />
								</div>
								{extDetail.pendingApprovals.length > 0 ? null : extDetail.supportsResume === false && !isActive(extDetail.status) && !extDetail.pendingMessages
									? <p className="subtle-note">此执行器无法恢复已关闭的 ACP 会话，可新建任务继续。</p>
									: <form className="cc-task-start" onSubmit={(e) => void sendExternalFollowUp(e)}>
									<input
										aria-label="外部任务补充指令"
										placeholder={isActive(extDetail.status) ? "向执行器补充指令…" : "继续原生会话…"}
										value={extFollowUp}
										onChange={(e) => setExtFollowUp(e.target.value)}
										disabled={busy}
									/>
									<button type="submit" className="primary-button" disabled={busy || !extFollowUp.trim()}>
										<Send size={13} /> {isActive(extDetail.status) ? "追加指令" : "继续协作"}
									</button>
								</form>}
							</div>
						) : (
							<div className="cc-list-scroll">
								{visibleExternal.map((task) => (
									<div key={task.id} className="cc-tool-ctrl-row">
										<div className="cc-tool-ctrl-info">
											<div className="cc-tool-ctrl-name">
												<strong>{task.title}</strong>
												<span className="cc-source-tag">{executorLabel(task.executor)}</span>
												<span className="cc-source-tag muted">{task.subagentType}</span>
												<span className={`cc-action-badge ${task.status === "completed" ? "allow" : task.status === "failed" || task.status === "cancelled" ? "deny" : "ask"}`} title={task.status}>
													{formatStatusBadge(task.status)}
												</span>
											</div>
											<p className="cc-tool-ctrl-desc">{showAll && `${ownerName(task.parentConversationId)} · `}{task.workingDirectory}</p>
										</div>
										<div className="cc-tool-ctrl-actions">
											<button type="button" className="cc-mini-btn" onClick={() => void openExternalDetail(task)}>
												<Eye size={13} /> 详情
											</button>
											{(task.status === "running" || task.status === "queued" || task.status === "waiting_for_input") && (
												<button
													type="button"
													className="cc-mini-btn danger"
													onClick={() => void window.pi.externalAgents.cancel(task.id).then(refresh).catch(fail)}
												>
													<Square size={12} /> 停止
												</button>
											)}
										</div>
									</div>
								))}
								{visibleTasks.map((task) => {
									const active = isActive(task.status);
									const prog = progressMap[task.id];
									const modelId = task.stats?.model?.id ?? task.model?.id;
									const totalTokens = active ? prog?.tokens.total : task.stats?.tokens.total;
									const durationMs = active ? prog?.durationMs : task.stats?.durationMs;
									const metaParts = [
										showAll && (task.parentConversationId ? ownerName(task.parentConversationId) : `独立任务 #${task.id.slice(0, 8)}`),
										modelId,
										task.thinkingLevel ? `effort:${task.thinkingLevel}` : undefined,
										totalTokens ? `${formatCompactTokens(totalTokens)} tokens` : undefined,
										active && prog?.toolUses ? `${prog.toolUses} 次工具${prog.lastToolName ? ` (${prog.lastToolName})` : ""}` : task.stats?.toolUses ? `${task.stats.toolUses} 次工具` : undefined,
										durationMs !== undefined ? formatCompactDuration(durationMs) : undefined,
										formatStopReason(task.stopReason),
									].filter(Boolean);
									return (
										<div key={task.id} className="cc-tool-ctrl-row">
											<div className="cc-tool-ctrl-info">
												<div className="cc-tool-ctrl-name">
													<strong>{(task.name ? task.name + " · " : "") + (task.title || safeConversationTitle(task.prompt).slice(0, 60))}</strong>
													{task.subagentType && <span className="cc-source-tag">{task.subagentType}</span>}
													<span className={`cc-action-badge ${task.status === "completed" ? "allow" : task.status === "failed" || task.status === "cancelled" || task.status === "interrupted" ? "deny" : "ask"}`} title={task.status}>
														{taskStopLabel(task.cancelState) ?? formatStatusBadge(task.status)}
													</span>
												</div>
												<p className="cc-tool-ctrl-desc">
													{metaParts.length ? `${metaParts.join(" · ")} · ` : ""}{task.workingDirectory}
												</p>
											</div>
											<div className="cc-tool-ctrl-actions">
												{active && !task.cancelState && !task.runInBackground && (task.readOnly || task.worktreeId) && (
													<button
														type="button"
														className="cc-mini-btn"
														onClick={() => void window.pi.tasks.background(task.id).then(refresh).catch(fail)}
													>
														<ArrowDownToLine size={12} /> 转后台
													</button>
												)}
												<button type="button" className="cc-mini-btn" onClick={() => void openDetail(task)}>
													<Eye size={13} /> 详情
												</button>
												{active && (
													<button
														type="button"
														className="cc-mini-btn danger"
														disabled={task.cancelState === "stopping"}
														onClick={() => void window.pi.tasks.cancel(task.id).then(refresh).catch(fail)}
													>
														<Square size={12} /> {task.cancelState === "retry" ? "重试停止" : "停止"}
													</button>
												)}
											</div>
										</div>
									);
								})}
								{visibleMonitors.map((mon) => {
									const monTiming = computeMonitorTiming(mon, clockNow);
									const issue = mon.kind === "shell" && mon.status === "exited" ? executionNotice(mon, mon.exitCode) : undefined;
									const failed = issue?.outcome === "error" || (mon.status === "exited" && mon.exitCode != null && mon.exitCode !== 0);
									return (
										<div key={mon.id} className="cc-tool-ctrl-row">
											<div className="cc-tool-ctrl-info">
												<div className="cc-tool-ctrl-name">
													<strong>{mon.kind === "shell" ? "[后台 Bash]" : `[Monitor:${mon.kind}]`} {mon.description}</strong>
													<span className={`cc-action-badge ${failed ? "deny" : issue || mon.status === "running" ? "ask" : mon.status === "exited" || mon.status === "stopped" ? "allow" : "deny"}`} title={issue?.reason ?? mon.status}>
														{failed ? "执行失败" : issue ? "结果待核实" : formatStatusBadge(mon.status)}
													</span>
													<span className="cc-eta-pill">{monTiming.elapsedLabel}</span>
													{monTiming.activityLabel && (
														<span className={`cc-eta-pill ${monTiming.stale ? "stale" : ""}`}>
															{monTiming.activityLabel}
														</span>
													)}
													{mon.progress && <span className="cc-eta-pill">进度 {mon.progress.completed}/{mon.progress.total}</span>}
													{monTiming.timeoutLabel && <span className="cc-eta-pill">{monTiming.timeoutLabel}</span>}
												</div>
												<p className="cc-tool-ctrl-desc">
													{showAll && `${ownerName(mon.conversationId)} · `}id={mon.id} · {mon.kind === "shell" ? `输出行数=${mon.eventCount}${mon.status !== "running" && mon.exitCode !== undefined ? ` · 退出码=${mon.exitCode ?? "无"}` : ""}` : `事件数=${mon.eventCount}`} · {mon.target}
												</p>
											</div>
											<div className="cc-tool-ctrl-actions">
												{mon.status === "running" && (
													<button
														type="button"
														className="cc-mini-btn danger"
														onClick={() => void window.pi.monitors.stop(mon.id).then(refresh).catch(fail)}
													>
														<Square size={12} /> {mon.kind === "shell" ? "停止命令" : "停止监听"}
													</button>
												)}
											</div>
										</div>
									);
								})}
								{!totalTasks && <div className="pi-task-empty"><strong>还没有后台任务</strong><span>在上方输入指令并启动，执行进度和待确认事项会显示在这里。</span></div>}
							</div>
						)}
					</div>
				)}

				{tab === "todos" && (() => {
					const drawerEta = todos.length > 0 ? computeChecklistEta(todos, clockNow, timingActive) : undefined;
					return (
					<div className="cc-controls-body">
						{drawerEta?.summaryLabel && (
							<div className="cc-eta-summary-bar">
								<span>清单进度：{todos.filter((t) => t.status === "completed").length}/{todos.length}</span>
								<span className={`cc-eta-pill ${drawerEta.anyOverdue ? "overdue" : ""}`}>{drawerEta.summaryLabel}</span>
							</div>
						)}
						<div className="cc-list-scroll">
							{todos.map((item) => {
								const timing = computeTodoTiming(item, clockNow, timingActive);
								const live = timingActive && !item.paused;
								return (
								<div key={item.id} className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											{item.status === "completed" ? (
												<Check size={13} className="ok" />
											) : item.status === "in_progress" ? (
												<LoaderCircle size={13} className={live ? "spin run" : "pending"} />
											) : (
												<Circle size={12} className="pending" />
											)}
											<strong>#{item.id} {item.subject}</strong>
											<span className={`cc-action-badge ${item.status === "completed" ? "allow" : item.status === "in_progress" ? "ask" : ""}`}>
												{item.status === "in_progress" && !live ? "已暂停" : item.status}
											</span>
											{timing.label && (
												<span className={`cc-eta-pill ${timing.overdue ? "overdue" : ""}`}>
													{timing.label}
												</span>
											)}
											{item.owner && <span className="cc-source-tag">@{item.owner}</span>}
										</div>
										<p className="cc-tool-ctrl-desc">
											{item.status === "in_progress" && live && item.activeForm ? `${item.activeForm} · ` : ""}
											{item.description}
											{item.blockedBy.length > 0 ? ` · 阻塞于: #${item.blockedBy.join(", #")}` : ""}
											{item.blocks.length > 0 ? ` · 阻塞: #${item.blocks.join(", #")}` : ""}
										</p>
									</div>
									{conversationId && (
										<div className="cc-tool-ctrl-actions">
											<button
												type="button"
												className="cc-mini-btn"
												disabled={busy}
												onClick={() =>
													void window.pi.todos
														.update(conversationId, {
															id: item.id,
															status: item.status === "completed" ? "pending" : "completed",
														})
														.then(refresh)
														.catch(fail)
												}
											>
												{item.status === "completed" ? "重开" : "完成"}
											</button>
										</div>
									)}
								</div>
								);
							})}
							{!todos.length && <span className="pi-task-empty"><strong>把需求拆成可验收的步骤</strong><span>插入示例后可继续编辑，发送后创建任务清单。</span><button type="button" className="secondary-button" onClick={() => onInsertExample("请将当前需求拆分为可验收的任务，创建任务清单，暂不修改代码。")}>插入清单示例</button></span>}
						</div>
					</div>
					);
				})()}

				{tab === "cron" && (
					<div className="cc-controls-body">
						<p className="subtle-note" role="note">
							定时唤醒与 <code>/loop</code> 仅在父会话空闲时触发，<strong>会自动消耗额度</strong>。任务 7 天后失效，可在设置中全局关闭。
						</p>
						<div className="cc-list-scroll">
							{cronJobs.map((job) => (
								<div key={job.id} className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											<strong>[{job.source}] {job.cron ? `cron: ${job.cron}` : `every ${Math.round((job.intervalMs ?? 0) / 1000)}s`}</strong>
											<span className="cc-source-tag">{job.durable ? "持久" : "临时"}</span>
											<span className="cc-action-badge allow">已触发 {job.runCount} 次</span>
										</div>
										<p className="cc-tool-ctrl-desc">
											{job.prompt} · 下次：{new Date(job.nextRunAt).toLocaleString()} · 过期：{new Date(job.expiresAt).toLocaleDateString()}
										</p>
									</div>
									<div className="cc-tool-ctrl-actions">
										<button
											type="button"
											className={`cc-mini-btn danger ${armedAction === `cron:${job.id}` ? "is-armed" : ""}`.trim()}
											disabled={busy}
											onClick={() => {
												const key = `cron:${job.id}`;
												if (armedAction !== key) {
													setArmedAction(key);
													return;
												}
												setArmedAction(null);
												void window.pi.cron.delete(job.id, conversationId).then(refresh).catch(fail);
											}}
										>
											<Trash2 size={12} /> {armedAction === `cron:${job.id}` ? "确认删除" : "删除"}
										</button>
									</div>
								</div>
							))}
							{!cronJobs.length && <span className="pi-task-empty"><strong>定期检查任务进度</strong><span>插入示例后可调整时间间隔，发送后才会启动。</span><button type="button" className="secondary-button" onClick={() => onInsertExample("/loop 5m 检查状态")}>插入定时示例</button></span>}
						</div>
					</div>
				)}

				{tab === "workflows" && (
					<div className="cc-controls-body">
						<div className="cc-list-scroll">
							{workflows.map((wf) => (
								<div key={wf.id} className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											<strong>{wf.title}</strong>
											<span className="cc-source-tag">{wf.id}</span>
											<span className={`cc-action-badge ${wf.status === "completed" ? "allow" : wf.status === "failed" || wf.status === "cancelled" ? "deny" : "ask"}`}>
												{wf.status}
											</span>
										</div>
										<p className="cc-tool-ctrl-desc">
											阶段 {wf.phases.length} · Journal 步骤 {Object.keys(wf.journal).length} · 费用 ${wf.budget.spentCost.toFixed(4)}
											{wf.error ? ` · ${wf.error}` : ""}
										</p>
									</div>
									<div className="cc-tool-ctrl-actions">
										{(wf.status === "running" || wf.status === "waiting_for_approval") && (
											<button
												type="button"
												className="cc-mini-btn danger"
												disabled={busy}
												onClick={() => void window.pi.workflow.stop(wf.id).then(refresh).catch(fail)}
											>
												<Square size={12} /> 停止
											</button>
										)}
										{(wf.status === "failed" || wf.status === "cancelled") && (
											<button
												type="button"
												className="cc-mini-btn"
												disabled={busy}
												onClick={() => void window.pi.workflow.resume(wf.id).then(refresh).catch(fail)}
											>
												<Play size={12} /> 恢复运行
											</button>
										)}
									</div>
								</div>
							))}
							{!workflows.length && <span className="pi-task-empty"><strong>还没有工作流</strong><span>模型启动工作流后，可在这里跟踪各阶段进度。</span><button type="button" className="secondary-button" onClick={() => setTab("tasks")}>返回任务列表</button></span>}
						</div>
					</div>
				)}

				{agentTeams && tab === "teams" && (
					<div className="cc-controls-body">
						{team ? (
							<div className="cc-list-scroll" style={{ display: "grid", gap: 10 }}>
								<div className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											<SwarmHexGlyph active={team.members.some((m) => m.status === "active")} size={14} />
											<strong>团队：{team.name}</strong>
											<span className="cc-source-tag">{team.members.length} 名成员</span>
											{team.messages.length > 0 && <span className="cc-source-tag">{team.messages.length} 条通信</span>}
										</div>
										{team.description && <p className="cc-tool-ctrl-desc">{team.description}</p>}
									</div>
									<div className="cc-tool-ctrl-actions">
										{onOpenSwarmDeck && (
											<button
												type="button"
												className="cc-mini-btn"
												onClick={() => {
													close();
													onOpenSwarmDeck();
												}}
											>
												蜂群全屏星图
											</button>
										)}
										{conversationId && (
											<button
												type="button"
												className={`cc-mini-btn danger ${armedAction === `team:${team.name}` ? "is-armed" : ""}`.trim()}
												disabled={busy}
												onClick={() => {
													const key = `team:${team.name}`;
													if (armedAction !== key) {
														setArmedAction(key);
														return;
													}
													setArmedAction(null);
													void window.pi.teams.delete(conversationId, team.name).then(refresh).catch(fail);
												}}
											>
												<Trash2 size={12} /> {armedAction === `team:${team.name}` ? "确认解散" : "解散团队"}
											</button>
										)}
									</div>
								</div>

								<SwarmHoneycombStage
									graph={buildLiveSwarmGraph({
										tier: "ultracode",
										team,
										tasks,
										externalTasks,
										workflows,
										todos,
										progressMap,
										now: clockNow,
									})}
									timeSec={(clockNow % 60_000) / 1000}
									playing={hasActiveItems}
									onOpenTask={(tid, isExt) => {
										if (isExt) {
											const ext = externalTasks.find((t) => t.id === tid);
											if (ext) {
												setTab("tasks");
												void openExternalDetail(ext);
											}
										} else {
											const matched = tasks.find((t) => t.id === tid);
											if (matched) {
												setTab("tasks");
												void openDetail(matched);
											}
										}
									}}
								/>

								{team.members.map((member) => {
									const memberTask = member.agentId ? tasks.find((t) => t.id === member.agentId) : undefined;
									const ownedCount = todos.filter((td) => td.owner?.replace(/^@/, "") === member.name).length;
									return (
										<div key={member.name} className="cc-tool-ctrl-row">
											<div className="cc-tool-ctrl-info">
												<div className="cc-tool-ctrl-name">
													<strong>@{member.name}</strong>
													{member.subagentType && <span className="cc-source-tag">{member.subagentType}</span>}
													{ownedCount > 0 && <span className="cc-source-tag">领用 {ownedCount} 项任务</span>}
													<span className={`cc-action-badge ${member.status === "active" ? "ask" : member.status === "idle" ? "allow" : "deny"}`} title={member.status}>
														{formatStatusBadge(member.status)}
													</span>
												</div>
												<p className="cc-tool-ctrl-desc">
													{member.agentId ? `task=${member.agentId}` : "team leader · 主控协调节点"}
												</p>
											</div>
											{memberTask && (
												<div className="cc-tool-ctrl-actions">
													<button
														type="button"
														className="cc-mini-btn"
														onClick={() => {
															setTab("tasks");
															void openDetail(memberTask);
														}}
													>
														<Eye size={12} /> 详情
													</button>
												</div>
											)}
										</div>
									);
								})}

								<SwarmTeamMessageFeed messages={team.messages} />
							</div>
						) : (
							<div className="pi-task-empty">
								<strong>当前会话尚未创建蜂群战队 (Team)</strong>
								<span>模型可调用 TeamCreate 建立协同战队，分配共享 Todo* 依赖清单并通过 SendMessage 实时交换点对点与广播消息。</span>
								<div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
									<button
										type="button"
										className="secondary-button"
										onClick={() =>
											onInsertExample("请调用 TeamCreate 创建协同团队，用 TodoCreate 拆解带依赖的共享任务清单，并启动侦察与实现子 Agent 协同完成当前需求。")
										}
									>
										插入蜂群战队示例
									</button>
									{onOpenSwarmDeck && (
										<button
											type="button"
											className="primary-button"
											onClick={() => {
												close();
												onOpenSwarmDeck();
											}}
										>
											打开蜂群动态拓扑舱
										</button>
									)}
								</div>
							</div>
						)}
					</div>
				)}

				{tab === "worktrees" && (
					<div className="cc-controls-body">
						{retainedWorktreePath && <p className="subtle-note" role="status">忽略文件已保留在 <code>{retainedWorktreePath}</code></p>}
						<div className="cc-list-scroll">
							{worktrees.map((wt) => (
								<div key={wt.id}>
								<div className="cc-tool-ctrl-row">
									<div className="cc-tool-ctrl-info">
										<div className="cc-tool-ctrl-name">
											<PocketUniverseMotif merged={wt.status !== "ready"} />
											<strong>{wt.branch}</strong>
											<span className="cc-source-tag" title={wt.status}>{formatStatusBadge(wt.status)}</span>
										</div>
										<p className="cc-tool-ctrl-desc">{wt.path}</p>
									</div>
									<div className="cc-tool-ctrl-actions">
										<button type="button" className="cc-mini-btn" disabled={busy || wt.status !== "ready"} onClick={() => void mergeWorktree(wt.id)}>
											<GitMerge size={13} /> 合并
										</button>
										<button type="button" className="cc-mini-btn danger" disabled={busy || wt.status !== "ready"} onClick={() => setConfirmWorktreeCleanup(wt.id)}>
											<Trash2 size={13} /> 清理
										</button>
									</div>
								</div>
								<SurfacePresence show={confirmWorktreeCleanup === wt.id} direction="banner" group={`wt-${wt.id}`}>
									{(wtConfirmRef) => (
										<div ref={wtConfirmRef} className="cc-task-approval" role="group" aria-label="确认清理 Worktree">
											<span>忽略文件会移到保留目录。请先提交或移出其他改动。</span>
											<div>
												<button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmWorktreeCleanup(undefined)}>取消</button>
												<button type="button" className="primary-button" disabled={busy} onClick={() => void removeWorktree(wt.id)}>确认清理</button>
											</div>
										</div>
									)}
								</SurfacePresence>
								</div>
							))}
							{!worktrees.length && <span className="pi-task-empty"><strong>还没有独立工作区</strong><span>启动后台任务时选择 Worktree 隔离，即可在这里查看和合并改动。</span><button type="button" className="secondary-button" onClick={() => setTab("tasks")}>返回任务列表</button></span>}
						</div>
					</div>
				)}
				</div>
			</div>
		</Modal>
	);
}
