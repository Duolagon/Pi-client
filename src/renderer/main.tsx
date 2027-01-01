import { suggestConversationTitle } from "../conversation-title.ts";
import { useExitGuard } from "./useExitGuard.ts";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { SubscriptionStrip, useSubscriptionAccount } from "./SubscriptionUsage.tsx";
import { subscriptionLabel } from "./subscription-labels.ts";
import { subscriptionSummary } from "../model-budget.ts";
import { presentGoals } from "./transcript-presentation.ts";
import "../prototype/style.css";
import "./style.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { copyText } from "./clipboard.ts";
import { QueuedInstructions } from "./QueuedInstructions.tsx";
import { RetryBanner } from "./RetryBanner.tsx";
import { updateBtwCards } from "./btw-state.ts";
import { useConfirmation } from "./ConfirmationDialog.tsx";
import {
	FolderOpen,
	Plus,
	Search,
	Settings,
	Files,
	GitCompareArrows,
	Terminal as TerminalIcon,
	PanelLeftClose,
	PanelLeftOpen,
	Download,
	RefreshCw,
	X,
	ShieldCheck,
	ShieldAlert,
	SquarePen,
	ArrowDown,
	Trash2,
	Archive,
	History,
	ListTodo,
	SlidersHorizontal,
	GitFork,
	BookOpen,
	Bot,
	Plug,
	Globe,
	Command as CommandIcon,
	Check,
	Circle,
	LoaderCircle,
	MoreHorizontal,
	ChevronRight,
	Folder,
	WifiOff,
	Pin,
	MessageSquare,
	BarChart3,
	Copy,
} from "lucide-react";
import type { ComposerDraft } from "../composer-draft.ts";
import type {
	Conversation,
	DesktopAPI,
	DesktopTask,
	ExternalTask,
	PermissionMode,
	PlanFileState,
	ProjectTrustDecision,
	SandboxStatus,
	Snapshot,
	TaskProgress,
	TeamRecord,
	TodoRecord,
	WorkflowRecord,
} from "../shared.ts";
import type { Change, CodingTier, GrailState } from "../shared.ts";
import { GrailBadge, GrailReportDialog, GrailReveal } from "./GrailReport.tsx";
import { grailWording, latestVerdict, revealDecision } from "./grail-view.ts";
import { applyGrailEvent } from "./grail-state.ts";
import { IconButton, Modal, PiMark, menuKeyNav } from "../prototype/ui.tsx";
import { useDesktop } from "./useDesktop.ts";
import { sessionDollars, sessionUsage, type AuxiliaryEvent } from "../session-usage.ts";
import { reviewRoutes } from "../model-routing.ts";
import { TranscriptView } from "./TranscriptView.tsx";
import { findTranscript, reviewRow, transcriptRows, type TranscriptTarget } from "./transcript-index.ts";
import { TodoChecklist } from "./TodoChecklist.tsx";
import { ContextRail } from "./ContextRail.tsx";
import { completeSharedChecklist, confirmedTodoHistory, hideChecklist, pinnedChecklist, readHiddenChecklist, todoLabel, watchTodoBoard } from "./todo-list.ts";
import { computeChecklistEta, computeTodoTiming } from "../task-eta.ts";
import { LiveComposer, type BuiltinSlashAction } from "./LiveComposer.tsx";
import { goalCostLabel, parseGoalCommand } from "../goal-mode.ts";
import { planRelativePath } from "../plan-path.ts";
import { WorkspacePicker } from "./WorkspacePicker.tsx";
import { GrailEmblem, HolyGrailIcon, MagicCircleBackdrop } from "./GrailIcons.tsx";
import { ThreeBodyLoader } from "./ThreeBodyLoader.tsx";
import { SubagentPanel, type SubagentPanelHandle } from "./SubagentPanel.tsx";
import { SubagentTranscriptView } from "./SubagentTranscriptView.tsx";
import { SubagentApprovals } from "./SubagentApprovals.tsx";
import { collectDescendantApprovals, groupSidebarConversations, isActiveTaskStatus, taskStopLabel } from "./subagent-panel-state.ts";
import { pendingApprovalTool, PermissionDialog } from "./PermissionDialog.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { ExternalApprovalCard } from "./ExternalApprovalCard.tsx";
import { TerminalDivider } from "./TerminalDivider.tsx";
import { WorkspacePanel } from "./WorkspacePanel.tsx";
import { ControlsDialog, type ControlsTab } from "./ControlsDialog.tsx";
import { CheckpointsDialog } from "./CheckpointsDialog.tsx";
import { TasksDrawer, type TaskLaunchDraft } from "./TasksDrawer.tsx";
import { backgroundWork } from "./agent-row.ts";
import { plannedPhases } from "./workflow-tree.ts";
import { SessionsDialog } from "./SessionsDialog.tsx";
import { TerminalPanel } from "./TerminalPanel.tsx";
import { MemoryStatusDialog } from "./MemoryStatusDialog.tsx";
import { DoctorDialog } from "./DoctorDialog.tsx";
import { UsageStatsDialog } from "./UsageStatsDialog.tsx";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { KaggleBrowserDialog, KaggleSelectionDialog } from "./KaggleBrowserDialog.tsx";
import { formatKaggleSelection, type KaggleSelection } from "../kaggle-browser.ts";
import { maximumPromptLength } from "../composer-draft.ts";
import { CommandPalette, type PaletteAction } from "./CommandPalette.tsx";
import { ProjectTrustDialog } from "./ProjectTrustDialog.tsx";
import { AgentsDialog } from "./AgentsDialog.tsx";
import { McpDialog } from "./McpDialog.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { resolveEditorPath, workspaceLineTarget } from "../editor-path.ts";
import { InteractiveEffects } from "./InteractiveEffects.tsx";
import { AnimatedDetails, SmoothCollapse } from "./SmoothCollapse.tsx";
import { Presence, SurfacePresence, prefersReducedMotion, showSurfaceExit } from "./Presence.tsx";
import { InterruptibleSpringGroup } from "./spring.ts";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import "./grail-theme.css";
import "./task-flow.css";
import "./motion-and-polish.css";
import { checkpointByEntry, checkpointSummary, checkpointTitle, completionCheckpoint, displayTurnHistory, submittedPlan } from "./turn-state.ts";
import { liveOutput, runLabels, subscriptionWaitStart } from "./run-status.ts";
import { TaskAttention, type AttentionItem } from "./TaskAttention.tsx";
import { fileReferences, formatFileReference } from "../file-references.ts";
import { useSessionWorkspace } from "./session-workspace.ts";
import { useBackgroundShells } from "./useBackgroundShells.ts";
import { useWerewolf } from "./useWerewolf.ts";
import { WerewolfRadarControl, type JumpToWerewolf } from "./WerewolfReport.tsx";
import { PiLogo, WelcomeArt } from "./Welcome.tsx";
import "./desktop-surface.css";
import "./editor-surfaces.css";
import "./ui-v2.css";
import "./execution-motion.css";
import "./three-body-motion.css";
import "./swarm-mode.css";
import "./commercial-polish.css";
import "./surface-e.css";
import "./skin-apple.css";
import { SwarmCommandDeckDialog } from "./SwarmCommandDeck.tsx";
import { ThreeBodyAtlasDialog } from "./ThreeBodyAtlasDialog.tsx";
import { HibernationThawMotif, StoneCarvingMotif } from "./three-body-motifs.tsx";
import { ConversationHistory } from "./ConversationHistory.tsx";
import { MoonWatchIcon } from "./WerewolfIcons.tsx";
import type { GitCheckpoint } from "../git-types.ts";
import type { SessionEntriesResult } from "../session-types.ts";

function projectName(snapshot: Snapshot, path: string): string {
	const found = snapshot.projects.find((item) => item.path === path);
	return found?.name ?? path.split("/").filter(Boolean).pop() ?? path;
}

function savedInspectorWidth(key: string, fallback: number): number {
	const stored = Number(localStorage.getItem(key));
	return Number.isFinite(stored) && stored >= 320 ? stored : fallback;
}

function highlightMatch(text: string, needle: string): ReactNode {
	const q = needle.trim();
	if (!q) return text;
	const lower = text.toLowerCase();
	const idx = lower.indexOf(q.toLowerCase());
	if (idx === -1) return text;
	return (
		<>
			{text.slice(0, idx)}
			<mark className="cc-search-mark">{text.slice(idx, idx + q.length)}</mark>
			{text.slice(idx + q.length)}
		</>
	);
}

// For long previews the card can intersect the viewport while every decision is hidden.
function approvalActions(container: HTMLElement) {
	return container.querySelector<HTMLElement>(".dialog-actions, .live-options button") ?? container;
}

function JumpLatestButton({ running, approval, hasUnread, onClick }: { running: boolean; approval?: boolean; hasUnread?: boolean; onClick: () => void }) {
	const btnRef = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		return () => {
			showSurfaceExit(btnRef.current, { direction: "pill", group: "jump-latest" });
		};
	}, []);
	return (
		<button ref={btnRef} type="button" className="cc-jump-latest" onClick={onClick}>
			{approval ? <ShieldAlert size={14} aria-hidden="true" /> : (
				<>
					<HibernationThawMotif hasUnread={hasUnread || running} />
					<ArrowDown size={13} aria-hidden="true" />
				</>
			)}
			{approval ? "待确认 · 跳至审批" : running ? "有新输出 · 跳到最新" : "跳到最新"}
		</button>
	);
}

function Desktop({ api }: { api: DesktopAPI }) {
	const { confirm, confirmation } = useConfirmation();
	const app = useDesktop(api);
	const { snapshot, history: rawHistory, running, changing, bashBusy } = app;
	const hasTranscript = rawHistory.messages.length > 0;
	const shellRecords = useBackgroundShells(api);
	const activeShellRecords = useMemo(() => Object.values(shellRecords)
		.filter((shell) => shell.conversationId === snapshot?.active?.id), [shellRecords, snapshot?.active?.id]);
	const turn = snapshot?.turn;
	const liveShells = activeShellRecords.filter(shell => shell.status === "running");
	const liveTurnShells = liveShells.filter(shell => shell.ownerRunId === turn?.id);
	const pausedCount = Object.values(snapshot?.queuedPromptGroups?.items ?? {}).flat().filter(item => item?.paused).length;
	const stopInProgress = useRef<string | undefined>(undefined);
	const [stoppingRunId, setStoppingRunId] = useState<string>();
	const [sidebar, setSidebar] = useState(true);
	const [threeBodyAtlasOpen, setThreeBodyAtlasOpen] = useState(false);
	const [swarmDeckOpen, setSwarmDeckOpen] = useState(false);
	const [activeTeamRecord, setActiveTeamRecord] = useState<TeamRecord | null>(null);
	const [historyScope, setHistoryScope] = useState<"all" | "project">("all");
	const [returnToSettings, setReturnToSettings] = useState(false);
	const sidebarScrollTop = useRef(0);
	const restoreSidebarScroll = useCallback((element: HTMLDivElement | null) => {
		if (element) element.scrollTop = sidebarScrollTop.current;
	}, []);
	const [settings, setSettings] = useState(false);
	const [connecting, setConnecting] = useState(false);
	const [searching, setSearching] = useState(false);
	const [query, setQuery] = useState("");
	const [searchIndex, setSearchIndex] = useState(0);
	const [contentSearch, setContentSearch] = useState<{ query: string; snippets: Record<string, string>; partial: boolean }>();
	const [workspaceFileReq, setWorkspaceFileReq] = useState<{ path: string; line?: number; requestId: number; viewKey: string }>();
	const workspaceRequestSequence = useRef(0);
	const consumeWorkspaceFileRequest = useCallback((requestId: number) => {
		setWorkspaceFileReq((previous) => previous?.requestId === requestId ? undefined : previous);
	}, []);
	const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
	const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
	const [sidebarUserWidth, setSidebarUserWidth] = useState(() => savedInspectorWidth("pi.sidebarWidth", 256));
	const [inspectorWidth, setInspectorWidth] = useState(() => savedInspectorWidth("pi.inspectorWidth", 400));
	const [reviewWidth, setReviewWidth] = useState(() => savedInspectorWidth("pi.reviewInspectorWidth", 500));
	const [terminalWidth, setTerminalWidth] = useState(() => savedInspectorWidth("pi.terminalWidth", 500));
	const [terminalHeight, setTerminalHeight] = useState(() => {
		const stored = Number(localStorage.getItem("pi.terminalHeight"));
		return Number.isFinite(stored) && stored >= 160 ? stored : 0;
	});
	const { pane, setPane, previewUrl, setPreviewUrl, terminalOpen, setTerminalOpen, focusReview, toggleReviewFocus } = useSessionWorkspace(snapshot?.active?.id);
	useEffect(() => {
		const resize = () => {
			setViewportWidth(window.innerWidth);
			setViewportHeight(window.innerHeight);
		};
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);
	// Presence keeps the previous panel mounted during exit. Observe each opening
	// here so that even an immediate reversal moves focus off the hidden toolbar.
	const fullReview = pane === "changes" && (focusReview || viewportWidth <= 860);
	useLayoutEffect(() => {
		if (!fullReview || document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
		const active = document.activeElement;
		if (active === document.body || active?.closest(".cl-main")) {
			document.querySelector<HTMLButtonElement>(".is-full-review .workspace-review-back")?.focus({ preventScroll: true });
		}
	}, [fullReview]);
	const [rerun, setRerun] = useState<{ conversationId: string; command: string; requestId: number }>();
	const [turnData, setTurnData] = useState<{ conversationId: string; entries: SessionEntriesResult; checkpoints: GitCheckpoint[] }>();
	const [deferredApproval, setDeferredApproval] = useState<string>();
	const [focusApproval, setFocusApproval] = useState<string>();
	const [hiddenApproval, setHiddenApproval] = useState<string>();
	const requestId = app.requests[0]?.id;
	const bindApproval = useCallback((node: HTMLDivElement | null) => {
		if (!node || !requestId) return;
		const observer = new IntersectionObserver(([entry]) => {
			setHiddenApproval(entry.intersectionRatio < 0.99 ? requestId : undefined);
		}, { root: node.closest(".cl-scroll"), threshold: 0.99 });
		observer.observe(approvalActions(node));
		return () => observer.disconnect();
	}, [requestId, deferredApproval]);
	const [focusedTerminal, setFocusedTerminal] = useState<{ conversationId: string; terminalId: string }>();
	const [controlsTab, setControlsTab] = useState<ControlsTab | null>(null);
	const [checkpointsOpen, setCheckpointsOpen] = useState(false);
	const [rewindTarget, setRewindTarget] = useState<{ checkpointId: string; path?: string }>();
	const [tasksOpen, setTasksOpen] = useState(false);
	// A request, not a value: each one switches the drawer's tab even while it is already open.
	const [tasksTab, setTasksTab] = useState<{ tab: "tasks" | "workflows"; seq: number }>();
	const requestTasksTab = (tab: "tasks" | "workflows") => setTasksTab((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }));
	const [taskInitialId, setTaskInitialId] = useState<string | undefined>(undefined);
	const [sessionsOpen, setSessionsOpen] = useState(false);
	const taskDrafts = useRef(new Map<string, TaskLaunchDraft>());
	const memoryDrafts = useRef(new Map<string, string>());
	const [memoryTab, setMemoryTab] = useState<"memory" | "context" | "status" | null>(null);
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [kaggleBrowserConversation, setKaggleBrowserConversation] = useState<string>();
	const [kaggleSelections, setKaggleSelections] = useState<Record<string, KaggleSelection>>({});
	const [planState, setPlanState] = useState<PlanFileState | null>(null);
	const [planEditorOpen, setPlanEditorOpen] = useState(false);
	const [planDraft, setPlanDraft] = useState("");
	const [planError, setPlanError] = useState("");
	const [planApplying, setPlanApplying] = useState(false);
	const planApplyingRef = useRef(false);
	const [manualPlan, setManualPlan] = useState(false);
	const planDraftEdited = useRef(false);
	const [btwCards, dispatchBtw] = useReducer(updateBtwCards, new Map());
	const [conversationStatusOpen, setConversationStatusOpen] = useState(false);
	const [findOpen, setFindOpen] = useState(false);
	const [findQuery, setFindQuery] = useState("");
	const [findIndex, setFindIndex] = useState<number | null>(null);
	const [jump, setJump] = useState<{ owner?: string; target: TranscriptTarget; onLocateReview?: (element: HTMLElement) => void }>();
	const pendingFindScroll = useRef<{ container: HTMLElement; anchor: HTMLElement; top: number } | undefined>(undefined);
	useLayoutEffect(() => {
		if (findOpen || !pendingFindScroll.current) return;
		const { container, anchor, top } = pendingFindScroll.current;
		pendingFindScroll.current = undefined;
		if (container.contains(anchor)) container.scrollTop += anchor.getBoundingClientRect().top - top;
	}, [findOpen]);
	const [trustOpen, setTrustOpen] = useState(false);
	// Projects whose trust prompt the user postponed in this session; the topbar shield keeps a dot.
	const [trustLater, setTrustLater] = useState<Record<string, true>>({});
	// Short confirmations that should not stay on screen.
	const [flash, setFlash] = useState("");
	useEffect(() => {
		if (!flash) return;
		const timer = setTimeout(() => setFlash(""), 3200);
		return () => clearTimeout(timer);
	}, [flash]);
	const [trustBusy, setTrustBusy] = useState(false);
	const [agentsOpen, setAgentsOpen] = useState(false);
	const [mcpOpen, setMcpOpen] = useState(false);
	// The checklist starts expanded, like Claude Code; collapsing it is the user's choice.
	const [todoExpanded, setTodoExpanded] = useState(true);
	const [dismissedTodoSig, setDismissedTodoSig] = useState<Record<string, string>>({});
	const [completingBoards, setCompletingBoards] = useState(() => new Set<string>());
	const [todoBoard, setTodoBoard] = useState<{ conversationId: string; items: TodoRecord[] }>();
	const sharedTodos = todoBoard && todoBoard.conversationId === snapshot?.active?.id ? todoBoard.items : [];
	const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
	const [tasksMap, setTasksMap] = useState<Record<string, DesktopTask>>({});
	const [taskProgressMap, setTaskProgressMap] = useState<Record<string, TaskProgress>>({});
	const [focusedSubagentTaskId, setFocusedSubagentTaskId] = useState<string | null>(null);
	const subagentPanelRef = useRef<SubagentPanelHandle>(null);
	const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
	/** Held background results per parent conversation ("N 条子 Agent 结果待交付"). */
	const [heldResults, setHeldResults] = useState<Record<string, number>>({});
	const [delivering, setDelivering] = useState(false);
	/** Ctrl+X Ctrl+K arms "stop all background sub-agents"; a second chord within 3 s confirms. */
	const stopChord = useRef<{ x?: number; armed?: number }>({});
	const [externalTasksMap, setExternalTasksMap] = useState<Record<string, ExternalTask>>({});
	const [gitSummary, setGitSummary] = useState<{ branch: string; count: number; isGit: boolean; changes: Change[] } | null>(null);
	const [rename, setRename] = useState<string | null>(null);
	const [renameId, setRenameId] = useState<string | undefined>();
	const [groupEdit, setGroupEdit] = useState<{ id: string; value: string } | null>(null);
	const [convMenu, setConvMenu] = useState<{ id: string; x: number; y: number } | null>(null);
	const conversationMenuRef = useRef<HTMLDivElement>(null);
	const conversationMenuOpener = useRef<HTMLButtonElement | null>(null);
	const [queueActionId, setQueueActionId] = useState<string>();
	const queueAction = useRef<string | undefined>(undefined);
	const [showJump, setShowJump] = useState(false);
	const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);
	const [sandboxOpen, setSandboxOpen] = useState(false);
	const [doctorOpen, setDoctorOpen] = useState(false);
	const [usageOpen, setUsageOpen] = useState(false);
	const [moreMenuOpen, setMoreMenuOpen] = useState(false);
	const [extensionsOpen, setExtensionsOpen] = useState(false);
	const extensionButton = useRef<HTMLButtonElement>(null);
	const changeToolsPage = (next: boolean) => {
		setExtensionsOpen(next);
		requestAnimationFrame(() => extensionButton.current?.focus());
	};
	const moreMenuRef = useRef<HTMLDivElement>(null);
	const moreMenuTrigger = useRef<HTMLButtonElement>(null);
	const scroll = useRef<HTMLDivElement>(null);
	const stickToEnd = useRef(true);
	const returningToLatest = useRef<HTMLDivElement | null>(null);
	const runningLiveRef = useRef(running);
	runningLiveRef.current = running;
	const scrollSpringRef = useRef<InterruptibleSpringGroup | null>(null);
	const springPursuingRef = useRef(false);
	useEffect(() => {
		if (typeof document !== "undefined") {
			document.documentElement.dataset.platform = /Mac/i.test(navigator.platform || navigator.userAgent) ? "darwin" : "other";
		}
		return () => {
			springPursuingRef.current = false;
			scrollSpringRef.current?.dispose();
			scrollSpringRef.current = null;
		};
	}, []);
	const bindScroll = useCallback((element: HTMLDivElement | null) => {
		scroll.current = element;
		springPursuingRef.current = false;
		scrollSpringRef.current?.dispose();
		scrollSpringRef.current = null;
		if (!element) return;
		const spring = new InterruptibleSpringGroup(
			(vals, settled) => {
				if (!stickToEnd.current || returningToLatest.current) {
					springPursuingRef.current = false;
					spring.stop();
					return;
				}
				springPursuingRef.current = !settled;
				if (vals.y !== undefined) element.scrollTop = settled ? Math.max(0, element.scrollHeight - element.clientHeight) : vals.y;
			},
			{ stiffness: 420, damping: 36, mass: 1, restDelta: 0.5 },
		);
		scrollSpringRef.current = spring;
		const syncBottom = () => {
			if (element.dataset.empty !== "true" && stickToEnd.current && !returningToLatest.current) {
				const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
				const delta = maxScroll - element.scrollTop;
				const hasPendingApproval = Boolean(element.querySelector(".cc-active-request"));
				const useDampedPursuit =
					runningLiveRef.current &&
					!hasPendingApproval &&
					delta > 2 &&
					delta <= 260 &&
					!prefersReducedMotion() &&
					document.documentElement.dataset.deepSea !== "active" &&
					!document.documentElement.dataset.resizing;
				if (useDampedPursuit) {
					if (!springPursuingRef.current) {
						spring.setImmediate({ y: element.scrollTop });
					}
					springPursuingRef.current = true;
					spring.setTargets({ y: maxScroll });
				} else {
					springPursuingRef.current = false;
					spring.stop();
					element.scrollTop = maxScroll;
				}
			}
		};
		const observer = new ResizeObserver(syncBottom);
		observer.observe(element);
		let observedChild: Element | null = null;
		const syncChildObserver = () => {
			const nextChild = element.querySelector(".cl-transcript") ?? element.firstElementChild;
			if (nextChild !== observedChild) {
				if (observedChild) observer.unobserve(observedChild);
				observedChild = nextChild;
				if (observedChild) observer.observe(observedChild);
			}
			syncBottom();
		};
		syncChildObserver();
		const mutObserver = new MutationObserver(syncChildObserver);
		mutObserver.observe(element, { childList: true });
		return () => {
			mutObserver.disconnect();
			observer.disconnect();
			scroll.current = null;
			if (returningToLatest.current === element) returningToLatest.current = null;
		};
	}, []);
	useEffect(() => {
		let mounted = true;
		void api.sandboxStatus().then((status) => {
			if (mounted) setSandboxStatus(status);
		}).catch(() => {});
		return () => {
			mounted = false;
		};
	}, [api, snapshot?.settings.sandbox, snapshot?.settings.sandboxOffline]);
	useEffect(() => {
		if (!moreMenuOpen) return;
		const onMouseDown = (event: MouseEvent) => {
			if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) setMoreMenuOpen(false);
		};
		window.addEventListener("mousedown", onMouseDown);
		return () => window.removeEventListener("mousedown", onMouseDown);
	}, [moreMenuOpen]);
	useLayoutEffect(() => {
		const id = snapshot?.active?.id;
		// Only the explicit pending-decision shortcut takes priority over a saved reading position.
		const position = id && focusApproval !== id ? app.reading.position(id) : undefined;
		returningToLatest.current = null;
		stickToEnd.current = !position;
		setShowJump(Boolean(position));
		setFindIndex(null);
		setJump(position ? { owner: id, target: { kind: "restore", ...position } } : undefined);
		setWorkspaceFileReq((previous) => previous?.viewKey === id ? previous : undefined);
		setDeferredApproval(undefined);
		setFocusedSubagentTaskId(null);
		setPlanEditorOpen(false);
		setManualPlan(false);
		setPlanError("");
		setPlanState(null);
		setPlanDraft("");
		planDraftEdited.current = false;
	}, [snapshot?.active?.id]);
	useEffect(() => {
		const id = snapshot?.active?.id;
		if (!id || running || changing) return;
		let disposed = false;
		void Promise.all([api.sessions.entries({ conversationId: id }), api.git.list(id).catch(() => [])]).then(([entries, checkpoints]) => {
			if (!disposed) setTurnData({ conversationId: id, entries, checkpoints });
		}).catch(() => {
			if (!disposed) setTurnData(undefined);
		});
		return () => { disposed = true; };
	}, [api, snapshot?.active?.id, running, changing, app.revision]);
	useEffect(() => {
		setTrustOpen(false);
	}, [snapshot?.active?.project]);
	useLayoutEffect(() => {
		const menu = conversationMenuRef.current;
		if (!convMenu || !menu) return;
		const position = () => {
			const margin = 8;
			const { offsetWidth, offsetHeight } = menu;
			const top = convMenu.y + offsetHeight + margin > window.innerHeight ? convMenu.y - offsetHeight : convMenu.y;
			menu.style.left = `${Math.max(margin, Math.min(convMenu.x, window.innerWidth - offsetWidth - margin))}px`;
			menu.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - offsetHeight - margin))}px`;
		};
		position();
		(menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])') ?? menu).focus({ preventScroll: true });
		window.addEventListener("resize", position);
		return () => {
			window.removeEventListener("resize", position);
			showSurfaceExit(menu, { direction: "down", group: "conv-menu" });
		};
	}, [convMenu]);
	const actOnQueue = async (action: Parameters<DesktopAPI["actOnQueue"]>[1]): Promise<boolean> => {
		const id = snapshot?.active?.id;
		if (!id || queueAction.current) return false;
		queueAction.current = id;
		setQueueActionId(id);
		try {
			const withdraw = action === "withdraw" || (typeof action === "object" && action.action === "withdraw");
			const transferId = withdraw ? crypto.randomUUID() : undefined;
			if (transferId) await app.prepareWithdrawal(id);
			const { drafts, error } = transferId
				? await api.actOnQueue(id, action, transferId)
				: await api.actOnQueue(id, action);
			if (drafts.length && await app.prependDrafts(id, drafts, transferId)) {
				setFlash("排队的指令已放回输入框");
				composerInputRef.current?.focus();
			}
			if (error) app.fail(new Error(error));
			await app.refresh();
			return !error;
		} catch (error) {
			app.fail(error);
			return false;
		} finally {
			app.finishWithdrawal(id);
			queueAction.current = undefined;
			setQueueActionId(undefined);
		}
	};

	useLayoutEffect(() => {
		if (hasTranscript) return;
		scroll.current?.scrollTo({ top: 0, behavior: "instant" });
		setShowJump(false);
	}, [hasTranscript]);
	// User-initiated judgement of the current wish. Verdicts live outside the Pi session.
	const [grail, setGrail] = useState<GrailState | null>(null);
	const [grailReportId, setGrailReportId] = useState<string | null>(null);
	const [grailReveal, setGrailReveal] = useState(false);
	const pendingReveal = useRef<string | undefined>(undefined);
	const activeConversationId = snapshot?.active?.id;
	const btwState = activeConversationId ? btwCards.get(activeConversationId) : undefined;
	const conversations = snapshot?.conversations;
	useEffect(() => {
		if (!conversations || !btwCards.size) return;
		for (const [id, card] of btwCards) {
			if (!conversations.some(item => item.id === id)) dispatchBtw({ type: "close", request: card.request });
		}
	}, [conversations, btwCards]);
	const rerunInTerminal = useCallback((command: string) => {
		if (!activeConversationId) return;
		setRerun({ conversationId: activeConversationId, command, requestId: Date.now() });
		setTerminalOpen(true);
	}, [activeConversationId, setTerminalOpen]);
	const openTranscriptPreview = useCallback((url: string) => {
		setPane(null);
		setPreviewUrl(url);
	}, [setPane, setPreviewUrl]);
	const grailEnabled = snapshot?.settings.grailEnabled === true;
	const werewolfEnabled = snapshot?.settings.werewolfEnabled === true;
	const { state: werewolf, toggle: toggleWerewolf, configure: configureWerewolf, toggling: togglingWerewolf, setDisputed } = useWerewolf(api.werewolf, activeConversationId, werewolfEnabled);
	const [lastCosts, setLastCosts] = useState<AuxiliaryEvent>();
	useEffect(() => api.onAuxiliaryCosts?.(event => {
		if (event.conversationId === activeConversationId) setLastCosts(event);
	}), [activeConversationId]);
	const usage = sessionUsage(snapshot, lastCosts, grail, werewolf);
	const subscriptionAccount = useSubscriptionAccount(snapshot, usageOpen);
	const currentTurnData = turnData?.conversationId === activeConversationId ? turnData : undefined;
	const hasContextEdits = useMemo(() => currentTurnData?.entries.entries.some(entry => entry.type === "context_edit"), [currentTurnData]);
	const needsAssistantHistory = hasContextEdits || Boolean(werewolfEnabled && werewolf?.reviews.length);
	const assistantData = useMemo(() => currentTurnData
		? displayTurnHistory(rawHistory, currentTurnData.entries, { includeAssistants: needsAssistantHistory, running }) : undefined,
		[rawHistory, currentTurnData, needsAssistantHistory, running]);
	const nativeHistory = assistantData?.transcript ?? rawHistory;
	const history = useMemo(() => ({ ...nativeHistory, messages: presentGoals(nativeHistory.messages) }), [nativeHistory]);
	const transcriptIndex = useMemo(() => transcriptRows(history.messages), [history.messages]);
	const currentJump = jump?.owner === activeConversationId ? jump : undefined;
	const markAnswerSeen = useCallback((timestamp: number) => {
		if (activeConversationId) app.reading.seen(activeConversationId, timestamp);
	}, [activeConversationId, app.reading.seen]);
	const entryIds = assistantData?.entryIds ?? {};
	useLayoutEffect(() => {
		if (hasTranscript && stickToEnd.current && scroll.current) {
			scroll.current.scrollTop = scroll.current.scrollHeight;
		}
	}, [hasTranscript, history, running, app.requests[0]?.id, deferredApproval]);
	useLayoutEffect(() => {
		if (!focusApproval) return;
		setFocusApproval(undefined);
		if (activeConversationId !== focusApproval || !requestId) return;
		const card = scroll.current?.querySelector<HTMLElement>(".cc-active-request .cc-inline-approval");
		if (!card) return;
		returningToLatest.current = null;
		card.focus({ preventScroll: true });
		card.scrollIntoView({ block: "end", behavior: "instant" });
		approvalActions(card).scrollIntoView({ block: "nearest", behavior: "instant" });
	}, [focusApproval, activeConversationId, requestId]);
	const [activeWerewolfReportId, setActiveWerewolfReportId] = useState<string>();
	useEffect(() => {
		setActiveWerewolfReportId(undefined);
	}, [activeConversationId]);
	const reviewModel = werewolfEnabled && snapshot ? reviewRoutes(snapshot.settings, snapshot.models, snapshot.state?.model).werewolf?.id : undefined;
	const werewolfToggleLabel = werewolf?.enabled ? "停用自动核验" : "启用自动核验";
	const werewolfHelp = "在有 Git 检查点的回复结束后独立核对关键承诺，会额外调用核验模型。";
	const changeWerewolf = () => {
		void toggleWerewolf().then((next) => {
			if (next) setFlash(next.enabled ? "已为当前会话启用自动核验" : "已为当前会话停用自动核验");
		}).catch(app.fail);
	};
	const appendSuggestedPrompt = (promptText: string, notice: string) => {
		if (!promptText.trim() || app.draftLoading) return;
		const duplicate = app.draft.trimEnd().endsWith(promptText);
		const next = app.draft.trim() ? `${app.draft}\n\n${promptText}` : promptText;
		if (!duplicate && next.length > maximumPromptLength) {
			app.setNotice("追加后会超过草稿长度上限，请先缩短草稿。");
			return;
		}
		if (!duplicate) app.setDraft(next);
		app.setNotice(duplicate ? "这段请求已在草稿中，尚未发送。" : notice);
		requestAnimationFrame(() => {
			const input = composerInputRef.current;
			if (!input) return;
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		});
	};
	const confrontWerewolfPrompt = (text: string) =>
		appendSuggestedPrompt(text, "已追加到草稿，尚未发送。请核对内容后再发送。");
	const continueDraft = (text: string) =>
		appendSuggestedPrompt(text, "已添加继续请求，发送后可能产生费用。");
	const activeConversationRef = useRef(activeConversationId);
	activeConversationRef.current = activeConversationId;
	const jumpToWerewolf: JumpToWerewolf = (review, claim) => {
		const row = reviewRow(transcriptIndex, assistantData?.ids, werewolf?.reviews ?? [], review.id);
		if (!row) {
			app.setNotice("当前分支未显示这轮回复，已保留原核验报告。");
			setActiveWerewolfReportId(review.id);
			return;
		}
		if (scroll.current) cancelReturnToLatest(scroll.current);
		stickToEnd.current = false;
		setJump({ owner: activeConversationId, target: { kind: "review", key: row.key }, onLocateReview: element => {
			const article = element.querySelector<HTMLElement>(`[data-werewolf-review-id="${CSS.escape(review.id)}"]`);
			if (!article) {
				app.setNotice("当前分支未显示这轮回复，已保留原核验报告。");
				setActiveWerewolfReportId(review.id);
				return;
			}
			let el = article;
			const start = claim?.anchor?.start;
			if (start !== undefined && Number.isSafeInteger(start)) {
				const block = article.querySelector<HTMLElement>(`[data-ww-anchors~="${start}"]`);
				// A list item can contain a nested item or paragraph. Prefer its deepest matching descendant.
				for (const node of block?.querySelectorAll<HTMLElement>("[data-ww-start]") ?? []) {
					if (Number(node.dataset.wwStart) <= start && start < Number(node.dataset.wwEnd)) el = node;
				}
				if (el === article) app.setNotice("未能精确匹配原话，已定位到该轮回复。");
			}
			el.scrollIntoView({ behavior: prefersReducedMotion() || transcriptIndex.length > 64 ? "instant" : "smooth", block: "center" });
			el.dataset.wwSpotlight = "true";
			window.setTimeout(() => { delete el.dataset.wwSpotlight; }, 2200);
		} });
	};
	const kaggleSelection = activeConversationId ? kaggleSelections[activeConversationId] : undefined;
	useEffect(() => api.kaggleBrowser.onSelection((selection) => {
		setKaggleBrowserConversation((conversationId) => conversationId === selection.conversationId ? undefined : conversationId);
		setKaggleSelections((pending) => ({ ...pending, [selection.conversationId]: selection }));
		if (activeConversationRef.current !== selection.conversationId) app.setNotice("Kaggle 选区已就绪。回到来源会话后可以预览。");
	}), [api, app.setNotice]);
	const nextKaggleDraft = kaggleSelection ? [app.draft, formatKaggleSelection(kaggleSelection)].filter(Boolean).join("\n\n") : "";
	const kaggleAttachDisabled = app.draftLoading ? "草稿加载中。" : nextKaggleDraft.length > maximumPromptLength ? "附加后会超过草稿长度上限。请先缩短草稿或选择更少的输出。" : undefined;
	const clearKaggleSelection = () => {
		if (!kaggleSelection) return;
		setKaggleSelections((pending) => {
			const next = { ...pending };
			delete next[kaggleSelection.conversationId];
			return next;
		});
	};
	const grailRefresh = useRef(0);
	const grailActions = useRef(new Set<string>());
	const loadedGrail = useRef(grail?.conversationId);
	loadedGrail.current = grail?.conversationId;
	const loadGrail = useCallback(
		(id: string | undefined) => {
			const refresh = ++grailRefresh.current;
			if (!id) return setGrail(null);
			return api.grail
				.state(id)
				.then((state) => {
					if (state.conversationId === id && activeConversationRef.current === id && grailRefresh.current === refresh) setGrail(state);
				})
				.catch(() => {});
		},
		[api],
	);
	useEffect(() => {
		// Switching conversations never replays a reveal.
		pendingReveal.current = undefined;
		setGrailReveal(false);
		setGrailReportId(null);
		setGrail(null);
		loadGrail(activeConversationId);
	}, [activeConversationId, grailEnabled, loadGrail]);
	// A finished turn may have created the wish's first checkpoint.
	useEffect(() => {
		if (!running && grailEnabled) loadGrail(activeConversationRef.current);
	}, [running, grailEnabled, loadGrail]);
	useEffect(() => {
		const visible = () => document.visibilityState === "visible" && document.hasFocus();
		const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
		const off = api.grail.onEvent((event) => {
			if (event.conversationId !== activeConversationRef.current) return;
			if (!grailEnabled) {
				if (event.type !== "grail_progress") loadGrail(event.conversationId);
				return;
			}
			// A poll started before this event cannot overwrite it, even if IPC finishes later.
			grailRefresh.current++;
			const now = Date.now();
			setGrail(prev => applyGrailEvent(prev, event, now));
			pendingReveal.current = undefined;
			if (event.type === "grail_progress") {
				if (event.step === "diff") setGrailReveal(false);
				if (loadedGrail.current !== event.conversationId) loadGrail(event.conversationId);
				return;
			}
			if (event.type === "grail_failed") {
				if (!event.cancelled) app.fail(new Error(`鉴定失败：${event.error}`));
			} else if (event.type === "grail_verdict") {
				const decision = revealDecision({
					grade: event.verdict.grade,
					verdictConversation: event.conversationId,
					activeConversation: activeConversationRef.current,
					visible: visible(),
					reducedMotion: reducedMotion(),
				});
				if (decision === "play") setGrailReveal(true);
				else if (decision === "defer") pendingReveal.current = event.conversationId;
			} else if (event.type === "grail_sealed" || event.type === "grail_workspace_changed") {
				setGrailReveal(false);
			}
			loadGrail(event.conversationId);
		});
		const resume = () => {
			if (!visible()) return;
			loadGrail(activeConversationRef.current);
			if (pendingReveal.current && pendingReveal.current === activeConversationRef.current) setGrailReveal(true);
			pendingReveal.current = undefined;
		};
		window.addEventListener("focus", resume);
		document.addEventListener("visibilitychange", resume);
		return () => {
			off();
			window.removeEventListener("focus", resume);
			document.removeEventListener("visibilitychange", resume);
		};
	}, [api, app.fail, grailEnabled, loadGrail]);
	useEffect(() => {
		if (!grailReveal) return;
		const timer = setTimeout(() => setGrailReveal(false), 1800);
		return () => clearTimeout(timer);
	}, [grailReveal]);
	const startGrail = () => {
		const id = activeConversationRef.current;
		if (!id || grailActions.current.has(id)) return;
		grailActions.current.add(id);
		setGrailReportId(null);
		void api.grail
			.start(id)
			.then(() => {
				if (activeConversationRef.current === id) return loadGrail(id);
			})
			.catch(app.fail)
			.finally(() => grailActions.current.delete(id));
	};
	const cancelGrail = () => {
		const id = activeConversationRef.current;
		if (id) void api.grail.cancel(id).catch(app.fail);
	};
	const sealGrail = () => {
		const id = activeConversationRef.current;
		if (!id || grailActions.current.has(id)) return;
		grailActions.current.add(id);
		const refresh = ++grailRefresh.current;
		void api.grail
			.seal(id)
			.then((state) => {
				if (state.conversationId !== id || activeConversationRef.current !== id) return;
				if (refresh === grailRefresh.current) setGrail(state);
				setGrailReportId(null);
				app.setNotice("已封存，之后的改动算作下一个需求。");
			})
			.catch(app.fail)
			.finally(() => grailActions.current.delete(id));
	};
	useEffect(() => {
		let active = true;
		void api.tasks.list().then((list) => {
			if (!active) return;
			const next: Record<string, DesktopTask> = {};
			for (const t of list) next[t.id] = t;
			setTasksMap(next);
		}).catch(() => {});
		void api.externalAgents.list().then((list) => {
			if (!active) return;
			const next: Record<string, ExternalTask> = {};
			for (const t of list) next[t.id] = t;
			setExternalTasksMap(next);
		}).catch(() => {});
		// Paid child turns may be waiting for approval without any parent transcript
		// event. Coalesce lifecycle changes, never refresh for individual stream deltas.
		let usageTimer: number | undefined;
		const updateUsage = (id: string | undefined) => {
			if (!id || id !== activeConversationRef.current || usageTimer !== undefined) return;
			usageTimer = window.setTimeout(() => {
				usageTimer = undefined;
				if (active && id === activeConversationRef.current) void app.refresh();
			}, 120);
		};
		const unsub = api.tasks.onEvent((event) => {
			if (event.type === "task_notifications") {
				updateUsage(event.conversationId);
				setHeldResults((prev) => ({ ...prev, [event.conversationId]: event.pending }));
				return;
			}
			if (event.type === "task_progress") {
				setTaskProgressMap((prev) => ({ ...prev, [event.taskId]: event.progress }));
				return;
			}
			if (event.type === "task_updated") {
				if (event.task.status === "waiting_for_input" || !isActiveTaskStatus(event.task.status))
					updateUsage(event.task.parentConversationId);
				setTasksMap((prev) => {
					const current = prev[event.task.id];
					if (current && current.revision >= event.task.revision) return prev;
					return { ...prev, [event.task.id]: event.task };
				});
				if (!isActiveTaskStatus(event.task.status)) {
					setTaskProgressMap((prev) => {
						if (!(event.task.id in prev)) return prev;
						const next = { ...prev };
						delete next[event.task.id];
						return next;
					});
				}
			}
		});
		const unsubExt = api.externalAgents.onEvent((packet) => {
			if (packet.event.type === "task_updated") {
				const t = packet.event.task;
				setExternalTasksMap((prev) => {
					const current = prev[t.id];
					if (current && current.revision >= t.revision) return prev;
					return { ...prev, [t.id]: t };
				});
			}
		});
		return () => {
			active = false;
			window.clearTimeout(usageTimer);
			unsub();
			unsubExt();
		};
	}, [api, app.refresh]);
	useEffect(() => {
		const activeId = snapshot?.active?.id;
		if (!activeId || !api.todos?.list) return;
		return watchTodoBoard(api.todos, activeId, items => setTodoBoard({ conversationId: activeId, items }), () => {
			setTodoBoard(undefined);
			app.fail(new Error("共享任务清单读取失败，已保留原始数据。请重新打开会话后重试。"));
		});
	}, [api, app.fail, snapshot?.active?.id, tasksOpen]);
	useEffect(() => {
		const activeId = snapshot?.active?.id;
		if (!activeId || !api.workflow?.list) {
			setWorkflows([]);
			return;
		}
		let mounted = true;
		const loadWorkflows = () => {
			void api.workflow
				.list(activeId)
				.then((list) => {
					if (mounted) setWorkflows(list);
				})
				.catch(() => {});
		};
		loadWorkflows();
		const unsubWf = api.workflow?.onEvent?.(() => {
			loadWorkflows();
		});
		return () => {
			mounted = false;
			unsubWf?.();
		};
	}, [api, snapshot?.active?.id]);
	useEffect(() => {
		if (!snapshot?.active?.project) {
			setGitSummary(null);
			return;
		}
		let active = true;
		void api
			.workspace()
			.then((ws) => {
				if (active) setGitSummary({ branch: ws.branch, count: ws.changes.length, isGit: ws.isGit, changes: ws.changes });
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [snapshot?.active?.project, app.revision]);
	const activeHeldId = snapshot?.active?.id;
	const activeHeldCount = snapshot?.pendingTaskNotifications;
	useEffect(() => {
		if (activeHeldId) setHeldResults((prev) => ({ ...prev, [activeHeldId]: activeHeldCount ?? 0 }));
	}, [activeHeldId, activeHeldCount]);
	const heldCount = activeHeldId ? heldResults[activeHeldId] ?? 0 : 0;
	const deliverHeldResults = async () => {
		if (!activeHeldId || delivering) return;
		setDelivering(true);
		try {
			const { pending } = await api.tasks.deliverNow(activeHeldId);
			setHeldResults((prev) => ({ ...prev, [activeHeldId]: pending }));
			app.setNotice(pending ? `仍有 ${pending} 条子 Agent 结果未能交付，请稍后重试。` : "已交付子 Agent 结果，主会话开始处理。");
		} catch (error) {
			app.fail(error);
		} finally {
			setDelivering(false);
		}
	};
	const stopAllBackground = async () => {
		if (!snapshot?.active) return;
		try {
			const { stopped } = await api.tasks.stopAll(snapshot.active.id);
			app.setNotice(stopped ? `已停止 ${stopped} 项后台任务。` : "当前会话没有运行中的后台任务。");
		} catch (error) {
			app.fail(error);
		}
	};
	const stopTurn = async () => {
		const conversationId = snapshot?.active?.id;
		if (!conversationId || stopInProgress.current) return;
		if (!turn || (running && !turn.active)) {
			if (running) await app.command({ type: "abort" });
			return;
		}
		stopInProgress.current = turn.id;
		setStoppingRunId(turn.id);
		try {
			const result = await api.tasks.stopCurrentTurn(conversationId, turn.id);
			await app.refresh();
			if (activeConversationRef.current !== conversationId) return;
			if (result.stoppedShells.length) {
				app.setNotice(`已停止${result.foregroundStopped ? "本轮回复和 " : "本轮 "}${result.stoppedShells.length} 条本地后台命令。`);
			} else {
				app.setNotice(result.foregroundStopped ? "已停止本轮回复。" : "本轮本地命令已结束。");
			}
		} catch (error) {
			if (activeConversationRef.current === conversationId) app.fail(error);
		} finally {
			stopInProgress.current = undefined;
			setStoppingRunId(undefined);
		}
	};
	const backgroundSubagent = async (taskId: string) => {
		try {
			await api.tasks.background(taskId);
			app.setNotice("已将子 Agent 转到后台运行，完成后结果自动回传。");
		} catch (error) {
			app.fail(error);
		}
	};
	const backgroundForegroundSubagents = async () => {
		const activeId = snapshot?.active?.id;
		if (!activeId) return false;
		const targets = Object.values(tasksMap).filter(
			(t) =>
				t.parentConversationId === activeId &&
				!t.runInBackground &&
				isActiveTaskStatus(t.status) &&
				Boolean(t.readOnly || t.worktreeId),
		);
		if (!targets.length) return false;
		try {
			for (const target of targets) await api.tasks.background(target.id);
			app.setNotice(
				targets.length === 1
					? "已将前台子 Agent 转到后台运行，完成后结果自动回传。"
					: `已将 ${targets.length} 个前台子 Agent 转到后台运行。`,
			);
			return true;
		} catch (error) {
			app.fail(error);
			return true;
		}
	};
	const stopSubagent = async (taskId: string, kind: "pi" | "external") => {
		try {
			if (kind === "external") await api.externalAgents.cancel(taskId);
			else await api.tasks.cancel(taskId);
			app.setNotice("已停止子 Agent。");
		} catch (error) {
			app.fail(error);
		}
	};
	const openSubagent = (taskId: string) => {
		if (tasksMap[taskId]) {
			setFocusedSubagentTaskId(taskId);
			return;
		}
		setTaskInitialId(taskId);
		setTasksOpen(true);
		if (tasksOpen) requestTasksTab("tasks");
	};
	const blocked = running || changing || bashBusy || planApplying;
	const activePermMode = snapshot?.active?.permissionMode ?? snapshot?.settings.permission;
	const project = snapshot?.projects.find((item) => item.path === snapshot.active?.project);
	const tasksList = useMemo(() => Object.values(tasksMap), [tasksMap]);
	const externalTasksList = useMemo(() => Object.values(externalTasksMap), [externalTasksMap]);
	const taskList = useMemo(() => [...tasksList, ...externalTasksList], [tasksList, externalTasksList]);
	const externalApprovalTask = externalTasksList
		.find((task) => task.parentConversationId === snapshot?.active?.id && task.pendingApprovals.length > 0);
	const externalApproval = externalApprovalTask?.pendingApprovals[0];
	const activeTaskCount = taskList.filter((t) => t.status === "running" || t.status === "queued").length;
	const waitingTaskCount = taskList.filter((t) => t.status === "waiting_for_input").length;
	useExitGuard(running || bashBusy || planApplying || activeTaskCount + waitingTaskCount > 0, "work");
	useExitGuard(memoryDrafts.current.size > 0 || Array.from(taskDrafts.current.values()).some(draft => !!draft.newPrompt));
	const switchTo = (...args: Parameters<typeof app.switchTo>) => {
		if (planApplyingRef.current) return;
		setSearching(false);
		void app.switchTo(...args);
	};
	const savePermission = async (permission: PermissionMode) => {
		const id = snapshot?.active?.id;
		if (!id) return;
		if (permission === "auto" && activePermMode !== "auto" &&
			!await confirm({
				title: "为当前会话启用「全部放行」？",
				message: "模型工具将按规则执行，常规操作不再逐项询问。",
				confirmLabel: "启用全部放行",
			})) return;
		let saved = false;
		await app.switchTo(async () => {
			const next = await api.permissions.setMode(id, permission);
			saved = next.active?.id === id && next.active.permissionMode === permission && next.engineStatus === "ready";
			return next;
		});
		if (saved) {
			if (permission === "plan") setPlanError("");
			if (permission === "auto") setFlash("已切换为全部放行");
		}
		return saved;
	};
	const saveSandbox = async (next: { sandbox: boolean; sandboxOffline: boolean }) => {
		if (!snapshot) return;
		app.setNotice("");
		await app.switchTo(() =>
			api.saveSettings({
				permission: snapshot.settings.permission,
				theme: snapshot.settings.theme,
				sandbox: next.sandbox,
				sandboxOffline: next.sandbox && next.sandboxOffline,
			}),
			saved => app.setNotice(
				saved.settings.sandbox
					? saved.settings.sandboxOffline
						? "已开启 macOS Seatbelt 离线命令沙箱。"
						: "已开启 macOS Seatbelt 命令沙箱。"
					: "已关闭 OS 命令沙箱。",
			),
		);
	};
	const selectWorkspace = (path: string) => {
		setMoreMenuOpen(false);
		switchTo(() => api.selectProject(path));
	};
	const openWorkspace = () => {
		setMoreMenuOpen(false);
		void app.switchTo(() => api.openProject());
	};
	const cycleTheme = async () => {
		if (!snapshot || changing) return;
		const order: Array<"light" | "dark" | "grail"> = ["light", "dark", "grail"];
		const current = snapshot.settings.theme === "system" ? "light" : snapshot.settings.theme;
		const next = order[(order.indexOf(current) + 1) % order.length];
		await app.switchTo(() => api.saveSettings({ permission: snapshot.settings.permission, theme: next }));
	};
	const decideTrust = async (decision: ProjectTrustDecision) => {
		if (!snapshot?.trust || trustBusy) return;
		setTrustBusy(true);
		try {
			app.apply(await api.setProjectTrust({ project: snapshot.trust.project, decision }));
			loadGrail(activeConversationRef.current);
			setFlash(decision === "trusted" ? "项目配置已加载" : "项目配置保持禁用");
			setTrustOpen(false);
		} catch (error) {
			app.fail(error);
		} finally {
			setTrustBusy(false);
		}
	};
	/** Reuses the current session when it is still empty, instead of stacking blank "新会话" rows. */
	const startNewConversation = () => {
		if (snapshot?.active && !running && history.messages.length === 0 && !app.draft.trim() && !app.attachments.length && !app.draftLoading) {
			composerInputRef.current?.focus();
			return;
		}
		switchTo(() => api.newConversation());
	};
	const planPath = snapshot?.active && planRelativePath(snapshot.active.id);
	const PLAN_TEMPLATE = planPath
		? `请先调研相关代码。完成后调用 ExitPlanMode，将完整计划传入 plan 参数，或先写入 ${planPath} 再提交审批。\n`
		: "请先调研相关代码，完成后调用 ExitPlanMode 提交完整的计划正文。\n";
	const togglePlanMode = async () => {
		if (!snapshot) return;
		const inPlan = activePermMode === "plan";
		if (inPlan) {
			if (!await savePermission("ask")) return;
			setPlanEditorOpen(false);
			setManualPlan(false);
			if (app.draft.trim() === PLAN_TEMPLATE.trim()) app.setDraft("");
		} else {
			if (!await savePermission("plan")) return;
			if (!app.draft.trim()) app.setDraft(PLAN_TEMPLATE);
		}
	};
	const approvePlanAndExecute = async (mode: "ask" | "acceptEdits") => {
		const id = snapshot?.active?.id;
		if (!id || planApplyingRef.current || !planDraft.trim() || !planState) return;
		planApplyingRef.current = true;
		setPlanApplying(true);
		setPlanError("");
		let modeChanged = false;
		try {
			const current = await api.readPlan(id);
			if (current.exists !== planState.exists || current.content !== planState.content)
				throw new Error("计划文件在编辑期间发生了变化。请重新读取，再确认要执行的版本。");
			const saved = current.content === planDraft && current.exists ? current : await api.writePlan(planDraft, id);
			if (!saved.exists || saved.content !== planDraft) throw new Error("计划保存结果不完整，请重试。");
			setPlanState(saved);
			const updated = await api.permissions.setMode(id, mode);
			modeChanged = updated.active?.permissionMode === mode;
			if (!modeChanged || updated.active?.id !== id || updated.engineStatus !== "ready")
				throw new Error("执行模式尚未就绪。请返回计划后重试。");
			const approved = await api.readPlan(id);
			if (!approved.exists || approved.content !== saved.content)
				throw new Error("审批期间计划文件已更新。请重新读取，再确认要执行的版本。");
			await api.command({
				type: "prompt",
				message: `计划已批准（存档：${saved.relativePath}）。请按以下已批准的正文实施并运行相关检查。\n\n${saved.content}`,
			}, id);
			modeChanged = false;
			setManualPlan(false);
			planDraftEdited.current = false;
			setPlanEditorOpen(false);
			await app.refresh();
		} catch (error) {
			if (modeChanged) await api.permissions.setMode(id, "plan").then(app.apply).catch(app.fail);
			setPlanError(error instanceof Error ? error.message : String(error));
		} finally {
			planApplyingRef.current = false;
			setPlanApplying(false);
		}
	};
	const sendInitPrompt = () => {
		appendSuggestedPrompt("请分析当前项目结构、构建脚本、测试命令和代码规范，创建或更新根目录的 AGENTS.md 项目指南文件。", "已加入草稿，确认后发送。");
	};
	const runBtw = async (question: string) => {
		const q = question.trim();
		if (!q || !activeConversationId) return;
		const request = { conversationId: activeConversationId, question: q };
		setConversationStatusOpen(true);
		dispatchBtw({ type: "ask", request });
		try {
			const result = await api.btw(q, activeConversationId);
			dispatchBtw({ type: "answer", request, result });
		} catch (error) {
			dispatchBtw({ type: "error", request, message: error instanceof Error ? error.message : String(error) });
		}
	};
	const runLoop = async (args: string) => {
		const activeId = snapshot?.active?.id;
		if (!activeId) return;
		try {
			const job = await api.cron.loop(activeId, args);
			const nextStr = new Date(job.nextRunAt).toLocaleTimeString();
			app.setNotice(`已创建定时任务 ${job.id}（下次触发 ${nextStr}，注意：空闲时会自动运行并消耗额度）。`);
		} catch (error) {
			app.fail(error);
		}
	};
	const exportActive = () =>
		void api
			.exportConversation()
			.then((path) => {
				if (path) app.setNotice(`会话已导出：${path}`);
			})
			.catch(app.fail);
	const openInEditor = (filePath: string, line?: number, project = snapshot?.active?.project) => {
		const target = resolveEditorPath(project, filePath);
		if (!target) {
			app.fail(new Error("无法定位此文件路径。"));
			return;
		}
		void api.openInEditor({ path: target, ...(line ? { line } : {}) }).catch(app.fail);
	};
	const openPreview = (toggle = false) => {
		if (!snapshot?.active) return;
		setPane(null);
		if (previewUrl) {
			if (toggle) setPreviewUrl(null);
			return;
		}
		void api.defaultPreviewUrl(snapshot.active.id).then((url) => setPreviewUrl((current) => current ?? url)).catch(app.fail);
	};
	const saveCodingTier = async (tier: CodingTier) => {
		const id = snapshot?.active?.id;
		if (!id) return;
		try {
			const next = await api.updateConversationMeta(id, { codingTier: tier });
			app.apply(next);
			app.setNotice(tier === "ultracode"
				? "已开启 ultracode：从下一轮起，模型默认用子 Agent 并行编排并逐条复核（每个工作流最多 100 个 Agent、$3）。"
				: tier === "multi"
					? "已开启 multi：从下一轮起，主控模型拆分任务并交给 Codex / Claude Code / Kimi Code 执行。主控与子 Agent 的模型、思考强度在设置 → 模型路由与评审里配置。"
					: "已切回标准档位：模型按需委派子 Agent（每个工作流最多 24 个 Agent、$0.5）。");
		} catch (error) {
			app.fail(error);
		}
	};
	const handleBuiltinSlash = (action: BuiltinSlashAction, argument = "") => {
		if (action === "swarm") {
			setSwarmDeckOpen(true);
			return;
		}
		if (action === "workflows") {
			setTaskInitialId(undefined);
			setTasksOpen(true);
			requestTasksTab("workflows");
			return;
		}
		if (action === "ultracode" || action === "multi") {
			if (!snapshot?.active) return;
			if (snapshot.active.kind === "subagent") return app.setNotice("请在主会话切换档位。");
			const arg = argument.trim().toLowerCase();
			if (arg && arg !== "on" && arg !== "off") return app.setNotice(`用法：/${action} on | off（不带参数时切换）。`);
			const current = snapshot.active.codingTier ?? "standard";
			if (arg === "off" && current !== action) {
				if (action === "ultracode" && snapshot.active.turnTier === "ultracode") void saveCodingTier(current);
				else app.setNotice(`${action} 档位当前未开启。`);
				return;
			}
			const wanted: CodingTier = arg === "on" || current !== action ? action : "standard";
			void saveCodingTier(wanted);
			return;
		}
		if (action === "output-style") {
			if (!snapshot) return;
			const wanted = argument.trim();
			if (!wanted) {
				setSettings(true);
				void api
					.outputStyles()
					.then((styles) =>
						app.setNotice(`当前输出风格：${snapshot.settings.outputStyle ?? "default"}。可选：${styles.map((style) => style.name).join("、")}；用 /output-style <名称> 切换，或在设置中选择。`),
					)
					.catch(app.fail);
				return;
			}
			if (blocked) return;
			void app.switchTo(async () => {
				const next = await api.saveSettings({ permission: snapshot.settings.permission, theme: snapshot.settings.theme, outputStyle: wanted });
				app.setNotice(`已切换输出风格为 ${next.settings.outputStyle ?? "default"}，下一轮对话生效。`);
				return next;
			});
			return;
		}
		if (action === "verify") {
			if (!snapshot?.active || blocked) return;
			const target = argument.trim();
			const prompt = target
				? `请使用 PreviewCheck 工具验证本地网页（${target}）：如有需要可先读取 .claude/launch.json 并启动开发服务器，加载页面后检查控制台与网络报错、读取关键 DOM、执行必要的点击交互并截图确认，最后总结验证结果。`
				: "请使用 PreviewCheck 工具验证当前项目的本地网页：先调用 PreviewCheck(action=\"list_configs\") 查看 .claude/launch.json 配置，如有需要启动开发服务器并等待就绪，随后检查页面渲染、控制台/网络报错、关键 DOM 与交互并截图，最后汇报验证结果。";
			void app.send({ type: "prompt", message: prompt, images: [] });
			return;
		}
		if (action === "goal") {
			const id = snapshot?.active?.id;
			if (!id || !snapshot) return;
			try {
				const parsed = parseGoalCommand(argument);
				if (parsed.action === "status") {
					const g = snapshot.active?.goal;
					const labels = { running: "进行中", stopped: "已停止", achieved: "模型报告已完成", max_turns: "已达轮数上限", max_cost: "已达费用上限" };
					app.setNotice(
						g
							? `目标模式（${labels[g.status]} · ${g.turnsUsed}/${g.maxTurns} 轮${goalCostLabel(g) ? ` · ${goalCostLabel(g)}` : ""}）：${g.objective}${g.stopReason ? `（${g.stopReason}）` : ""}`
							: "用法：/goal [--max-turns 8] [--max-cost 2] <目标描述>；用 /goal stop 停止。",
					);
					return;
				}
				if (parsed.action === "stop") {
					void app.switchTo(async () => {
						const next = await api.stopGoal(id);
						app.setNotice("已停止目标模式。");
						return next;
					});
					return;
				}
				if (blocked) return;
				void app.switchTo(async () => {
					const next = await api.startGoal(id, {
						objective: parsed.objective,
						maxTurns: parsed.maxTurns,
						maxCostUsd: parsed.maxCostUsd,
					});
					if (next.active?.id === id && next.active.goal?.active)
						app.setNotice(`目标模式已启动（最多 ${parsed.maxTurns} 轮${parsed.maxCostUsd ? `，上限 $${parsed.maxCostUsd}，按请求结算，单次可能超限` : ""}）。`);
					return next;
				});
			} catch (cause) {
				app.fail(cause);
			}
			return;
		}
		if (action === "add-dir") {
			const id = snapshot?.active?.id;
			if (!id || !snapshot) return;
			const trimmed = argument.trim();
			if (!trimmed) {
				const dirs = snapshot.active?.additionalDirs ?? [];
				app.setNotice(
					dirs.length > 0
						? `当前已附加目录：${dirs.join("、")}（用 /add-dir <目录> 添加，/add-dir rm <目录> 移除）`
						: "当前未附加其他目录。用法：/add-dir <目录路径>",
				);
				return;
			}
			const rmMatch = /^(?:rm|remove)\s+(.+)$/i.exec(trimmed);
			if (rmMatch) {
				const targetPath = rmMatch[1].trim();
				void app.switchTo(async () => {
					const next = await api.removeDir(id, targetPath);
					app.setNotice(`已移除附加目录：${targetPath}`);
					return next;
				});
				return;
			}
			void app.switchTo(async () => {
				const { snapshot: next, added } = await api.addDir(id, trimmed);
				app.setNotice(`已附加目录（读写与沙箱已同步放行）：${added}`);
				return next;
			});
			return;
		}
		if (action === "theme") {
			const wanted = argument.toLowerCase();
			if (!wanted) void cycleTheme();
			else if (wanted === "light" || wanted === "dark" || wanted === "grail" || wanted === "system") {
				if (snapshot && !blocked)
					void app.switchTo(() => api.saveSettings({ permission: snapshot.settings.permission, theme: wanted }));
			} else app.fail(new Error("可选主题：light、dark、grail、system。"));
		} else if (action === "rename") {
			const id = snapshot?.active?.id;
			if (!id) return;
			if (argument) void app.switchTo(() => api.renameConversation(id, argument.slice(0, 200)));
			else {
				setRenameId(undefined);
				setRename(snapshot.active?.title ?? "");
			}
		} else if (action === "copy") {
			const nth = argument ? Number(argument) : 1;
			if (!Number.isSafeInteger(nth) || nth < 1) {
				app.fail(new Error("用法：/copy 复制最后一条回复，/copy 2 复制倒数第 2 条。"));
				return;
			}
			const replies = history.messages
				.filter((m) => m.role === "assistant")
				.map((m) =>
					m.content
						.filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
						.map((b) => b.text)
						.join("\n\n")
						.trim(),
				)
				.filter(Boolean);
			const text = replies[replies.length - nth];
			if (!text) {
				app.setNotice(nth === 1 ? "还没有可复制的回复。" : `只有 ${replies.length} 条回复。`);
				return;
			}
			void copyText(text).then((ok) => app.setNotice(ok ? "已复制回复到剪贴板。" : "复制失败，请手动选择文字复制。"));
		} else if (action === "export") {
			if (snapshot?.active && !blocked) exportActive();
		} else if (action === "fork") {
			const id = snapshot?.active?.id;
			if (!id || blocked || changing) return;
			void app.switchTo(async () => {
				const result = await api.sessions.clone({ conversationId: id, activate: true });
				if (!result.cancelled && argument && result.conversation)
					return api.renameConversation(result.conversation.id, argument.slice(0, 200));
				return result.snapshot;
			});
		} else if (action === "compact") {
			if (!blocked && history.messages.length) void app.command({ type: "compact" });
		} else if (action === "context") {
			setMemoryTab("context");
		} else if (action === "hooks") {
			setControlsTab("hooks");
		} else if (action === "skills") {
			setControlsTab("skills");
		} else if (action === "btw") {
			app.setDraft("/btw ");
		} else if (action === "loop") {
			app.setDraft("/loop 5m ");
		} else if (action === "batch") {
			app.setDraft("/batch ");
		} else if (action === "sandbox") {
			setSandboxOpen(true);
		} else if (action === "new") {
			if (!changing && snapshot?.active) startNewConversation();
		} else if (action === "permissions") {
			setControlsTab("permissions");
		} else if (action === "mcp") {
			setMcpOpen(true);
		} else if (action === "rewind") {
			setRewindTarget(undefined);
			setCheckpointsOpen(true);
		} else if (action === "tasks") {
			setTaskInitialId(undefined);
			setTasksOpen(true);
		} else if (action === "agents") {
			setAgentsOpen(true);
		} else if (action === "sessions") {
			setSessionsOpen(true);
		} else if (action === "memory") {
			setMemoryTab("memory");
		} else if (action === "status") {
			setMemoryTab("status");
		} else if (action === "init") {
			sendInitPrompt();
		} else if (action === "preview") {
			openPreview();
		} else if (action === "cost") {
			const { tokens, cost, reviewCosts } = usage;
			const sub = subscriptionSummary(snapshot?.modelUsage, snapshot?.messages);
			if (sub?.unconfirmed && !tokens.total && !cost) {
				app.setNotice("当前会话订阅用量未确认。");
			} else if (snapshot?.stats || tokens.total || cost) {
				app.setNotice(
					`会话统计 · 输入 ${tokens.input} · 输出 ${tokens.output} · 缓存 ${tokens.cacheRead + tokens.cacheWrite} · 总计 ${tokens.total} tokens · 费用 ${sessionDollars(cost)}` +
					(sub ? " · 订阅 " + subscriptionLabel(sub) : "") +
					(reviewCosts.pending ? " · 评审进行中" : ""),
				);
			} else {
				app.setNotice("当前会话暂无 Token 统计。");
			}
		} else if (action === "plan") {
			void togglePlanMode();
		} else if (action === "doctor") {
			setDoctorOpen(true);
		} else if (action === "stats") {
			setUsageOpen(true);
		} else if (action === "grail") {
			if (!grailEnabled) app.setNotice("请在设置 → 模型路由与评审中开启圣杯祈愿。");
			else if (blocked) app.setNotice("请等待当前任务结束后再发起鉴定。");
			else if (grail?.running) app.setNotice("鉴定已在进行中。");
			else if (grail?.readiness === "needs-trust") setTrustOpen(true);
			else if (!grail?.hasDiff) app.setNotice(grail?.readinessReason ?? "当前需求暂时无法鉴定。");
			else startGrail();
		}
	};
	const lastShortcutTs = useRef(0);
	const runMenuOrShortcut = (action: string) => {
		const now = Date.now();
		if (now - lastShortcutTs.current < 65) return;
		lastShortcutTs.current = now;
		if (action === "settings") {
			setConnecting(false);
			setSettings(true);
		}
		else if (action === "doctor") setDoctorOpen(true);
		else if (action === "stats") setUsageOpen(true);
		else if (action === "new-conversation") {
			if (snapshot?.active && !changing) startNewConversation();
		} else if (action === "open-workspace") {
			if (!changing) openWorkspace();
		} else if (action === "export-conversation") {
			if (snapshot?.active && !blocked) exportActive();
		} else if (action === "find-in-session") {
			if (snapshot?.active) {
				if (findOpen) closeFind();
				else setFindOpen(true);
			}
		} else if (action === "command-palette") {
			setPaletteOpen((open) => !open);
		} else if (action === "search-sessions") {
			setQuery("");
			setSearchIndex(0);
			setSearching(true);
		} else if (action === "toggle-sidebar") {
			setSidebar((open) => !open);
		} else if (action === "toggle-terminal") {
			// Opening on purpose hands typing to the terminal; InteractiveTerminal only refuses passive remounts.
			if (snapshot?.active) {
				if (!terminalOpen) (document.activeElement as HTMLElement | null)?.blur?.();
				setTerminalOpen((open) => !open);
			}
		} else if (action === "toggle-changes") {
			if (snapshot?.active) setPane(pane === "changes" ? null : "changes");
		}
	};
	useEffect(() => {
		const q = query.trim().toLowerCase();
		const request = api.searchConversations;
		if (!searching || q.length < 2 || !request) {
			setContentSearch(undefined);
			return;
		}
		let cancelled = false;
		let pending = false;
		const timer = window.setTimeout(() => {
			pending = true;
			void request(q).then(
				({ matches, partial }) => {
					pending = false;
					if (cancelled) return;
					setContentSearch({ query: q, snippets: Object.fromEntries(matches.map((hit) => [hit.conversationId, hit.snippet])), partial });
				},
				() => {
					pending = false;
					if (!cancelled) setContentSearch({ query: q, snippets: {}, partial: true });
				},
			);
		}, 110);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
			if (pending) void request("").catch(() => {});
		};
	}, [searching, query, api]);
	const menuActionRef = useRef(runMenuOrShortcut);
	menuActionRef.current = runMenuOrShortcut;
	useEffect(() => {
		return api.onMenuAction?.((action) => menuActionRef.current(action));
	}, [api]);
	const keydownHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
	keydownHandlerRef.current = (event: KeyboardEvent) => {
		const target = event.target as HTMLElement | null;
		if (event.key === "Escape" && pane === "changes" && viewportWidth <= 860 && !event.defaultPrevented &&
			!event.isComposing && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
			(target === document.body || target?.closest?.(".workspace-review")) &&
			!target?.closest?.("input, textarea, select, [contenteditable], [role=combobox]") &&
			!document.querySelector("dialog[open], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]")) {
			event.preventDefault();
			setPane(null);
			requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
			return;
		}
		if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
		const lower = event.key.toLowerCase();
		const inTerminal = Boolean(target?.closest?.(".cc-interactive-terminal"));
		const modalOpen = Boolean(document.querySelector("dialog.modal[open]"));
		const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
		const primaryMod = isMac ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey);

		// Ctrl+X Ctrl+K: stop all background sub-agents of this conversation (press twice to confirm).
		if (!inTerminal && !modalOpen && event.ctrlKey && !event.metaKey && lower === "x") {
			stopChord.current.x = Date.now();
			return;
		}
		if (!inTerminal && !modalOpen && event.ctrlKey && !event.metaKey && lower === "k" && stopChord.current.x && Date.now() - stopChord.current.x < 1500) {
			event.preventDefault();
			stopChord.current.x = undefined;
			if (stopChord.current.armed && Date.now() - stopChord.current.armed < 3000) {
				stopChord.current.armed = undefined;
				void stopAllBackground();
			} else {
				stopChord.current.armed = Date.now();
				app.setNotice("再按一次 Ctrl+X Ctrl+K 停止当前会话的全部后台任务。");
			}
			return;
		}
		if (!inTerminal && !modalOpen && event.ctrlKey && !event.metaKey && !event.shiftKey && lower === "b") {
			const activeId = snapshot?.active?.id;
			const hasForeground = Boolean(
				activeId &&
					tasksList.some(
						(t) =>
							t.parentConversationId === activeId &&
							!t.runInBackground &&
							isActiveTaskStatus(t.status) &&
							Boolean(t.readOnly || t.worktreeId),
					),
			);
			if (hasForeground) {
				event.preventDefault();
				void backgroundForegroundSubagents();
				return;
			}
			// Shared-directory writers stay in the foreground so two agents never edit the same files.
			const blockedWriters = Boolean(
				activeId &&
					tasksList.some(
						(t) => t.parentConversationId === activeId && !t.runInBackground && isActiveTaskStatus(t.status),
					),
			);
			const typing = Boolean(target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)));
			if (blockedWriters && !typing) {
				event.preventDefault();
				app.setNotice("前台子 Agent 在共享目录里改文件，不能转到后台，以免和主会话同时修改。只读或在独立 Worktree 里运行的子 Agent 才能转后台。");
				return;
			}
		}
		if (!primaryMod) return;
		if (!isMac && inTerminal) return;
		if (event.key === "," && !event.shiftKey) {
			event.preventDefault();
			runMenuOrShortcut("settings");
			return;
		}
		if (lower === "k" && !event.shiftKey) {
			event.preventDefault();
			runMenuOrShortcut("search-sessions");
			return;
		}
		if (lower === "p" && !event.shiftKey) {
			event.preventDefault();
			runMenuOrShortcut("command-palette");
			return;
		}
		if (modalOpen) return;
		if (lower === "o" && !event.shiftKey) {
			event.preventDefault();
			runMenuOrShortcut("open-workspace");
			return;
		}
		if (!event.shiftKey && lower === "b") {
			event.preventDefault();
			runMenuOrShortcut("toggle-sidebar");
			return;
		}
		if (lower === "j" && !event.shiftKey) {
			event.preventDefault();
			runMenuOrShortcut("toggle-terminal");
			return;
		}
		if (event.shiftKey && lower === "d") {
			event.preventDefault();
			runMenuOrShortcut("toggle-changes");
			return;
		}
		if (lower === "f" && !event.shiftKey && snapshot?.active) {
			event.preventDefault();
			runMenuOrShortcut("find-in-session");
			return;
		}
		if (lower === "n" && !event.shiftKey && snapshot?.active && !changing) {
			event.preventDefault();
			runMenuOrShortcut("new-conversation");
		}
	};
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => keydownHandlerRef.current(event);
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	const activeConvId = snapshot?.active?.id;
	useEffect(() => {
		if (!swarmDeckOpen || !activeConvId || !api.teams?.get) {
			if (!activeConvId) setActiveTeamRecord(null);
			return;
		}
		let mounted = true;
		const syncTeam = () => {
			void api.teams.get(activeConvId).then((res) => {
				if (mounted) setActiveTeamRecord(res);
			}).catch(() => {});
		};
		syncTeam();
		const unsub = api.teams.onEvent?.(() => syncTeam());
		return () => {
			mounted = false;
			unsub?.();
		};
	}, [api, activeConvId, swarmDeckOpen, snapshot?.settings.agentTeams]);
	useEffect(() => {
		if (!activeConvId || activePermMode !== "plan") {
			// A dirty draft must retain the disk revision it was edited against.
			if (!planDraftEdited.current) setPlanState(null);
			return;
		}
		let mounted = true;
		void api.readPlan(activeConvId).then((res) => {
			if (!mounted || planDraftEdited.current) return;
			setPlanState(res);
			setPlanDraft(res.content);
		}).catch((error) => {
			if (mounted) setPlanError(error instanceof Error ? error.message : String(error));
		});
		return () => { mounted = false; };
	}, [api, activeConvId, activePermMode, app.revision, running]);
	const todoHistory = useMemo(() => confirmedTodoHistory(history.messages), [history.messages]);
	const hiddenChecklist = useMemo(() => activeConvId
		? dismissedTodoSig[activeConvId] ?? readHiddenChecklist(localStorage, activeConvId)
		: undefined, [activeConvId, dismissedTodoSig]);
	const pinnedTodoState = useMemo(() => pinnedChecklist(
		history.messages, todoHistory.latest, sharedTodos, running, hiddenChecklist, Date.now(), history.streamingIndex,
	), [history.messages, history.streamingIndex, todoHistory, sharedTodos, running, hiddenChecklist]);
	const latestTodos = pinnedTodoState.items;
	const hasActiveTodo = pinnedTodoState.live;
	const [todoClock, setTodoClock] = useState(() => Date.now());
	useEffect(() => {
		if (!hasActiveTodo) return;
		setTodoClock(Date.now());
		const timer = setInterval(() => setTodoClock(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasActiveTodo]);
	const checklistEta = latestTodos.length > 0 ? computeChecklistEta(latestTodos, todoClock, pinnedTodoState.live) : undefined;
	const completingBoard = pinnedTodoState.useShared && !!activeConvId && completingBoards.has(activeConvId);
	const dismissChecklist = async () => {
		if (!activeConvId || completingBoard || running) return;
		if (!pinnedTodoState.useShared) {
			try {
				hideChecklist(localStorage, activeConvId, pinnedTodoState.sig);
			} catch {
				app.fail(new Error("无法保存隐藏设置，本次隐藏仅在当前窗口有效"));
			}
			setDismissedTodoSig(prev => ({ ...prev, [activeConvId]: pinnedTodoState.sig }));
			return;
		}
		// Board events are authoritative, including after partial failures.
		setCompletingBoards(prev => new Set(prev).add(activeConvId));
		try {
			await completeSharedChecklist(api.todos, activeConvId, sharedTodos);
		} catch (error) {
			app.fail(error);
		} finally {
			setCompletingBoards(prev => {
				const next = new Set(prev);
				next.delete(activeConvId);
				return next;
			});
		}
	};
	const checkpointsByEntry = useMemo(() => checkpointByEntry(currentTurnData?.checkpoints ?? []), [currentTurnData]);
	const checkpointIds = useMemo(() => Object.fromEntries(Array.from(checkpointsByEntry, ([entry, point]) => [entry, point.id])), [checkpointsByEntry]);
	const lastUserIndex = history.messages.findLastIndex((message) => message.role === "user");
	const lastCheckpoint = completionCheckpoint(checkpointsByEntry, entryIds[lastUserIndex]);
	const currentEntryId = entryIds[lastUserIndex];
	const planSubmission = useMemo(() => submittedPlan(history.messages), [history.messages]);
	const hasSecondaryStatus = Boolean(btwState || snapshot?.active?.goal?.active);
	useEffect(() => {
		if (!hasSecondaryStatus) setConversationStatusOpen(false);
	}, [hasSecondaryStatus]);

	const { hits: findHits, occurrences: findOccurrenceCount } = useMemo(
		() => findTranscript(transcriptIndex, history.messages, findOpen ? findQuery : ""),
		[transcriptIndex, history.messages, findOpen, findQuery],
	);
	const findHitTotal = findHits.length;
	const sidebarGroups = useMemo(() => {
		if (!snapshot) return groupSidebarConversations([]);
		const filtered = historyScope === "project" && project
			? snapshot.conversations.filter((conv) =>
					conv.project === project.path ||
					conv.id === snapshot.active?.id ||
					conv.parentConversationId === snapshot.active?.id,
				)
			: snapshot.conversations;
		return groupSidebarConversations(filtered);
	}, [snapshot?.conversations, snapshot?.active?.id, historyScope, project?.path]);
	const liveChildApprovals = useMemo(
		() => collectDescendantApprovals(tasksList, snapshot?.active?.id),
		[tasksList, snapshot?.active?.id],
	);
	const isWelcomeView = Boolean(snapshot && !hasTranscript && snapshot.active && snapshot.models.length > 0 && !running);
	const composerDockRef = useRef<HTMLDivElement>(null);
	const welcomeDockSnap = useRef<{ conversationId?: string; welcome: boolean; top: number }>({
		conversationId: undefined,
		welcome: false,
		top: 0,
	});
	const [firstPromptEntering, setFirstPromptEntering] = useState(false);

	useLayoutEffect(() => {
		const dock = composerDockRef.current;
		const convId = snapshot?.active?.id;
		if (!dock) return;
		const rect = dock.getBoundingClientRect();
		const prev = welcomeDockSnap.current;
		if (
			prev.welcome &&
			!isWelcomeView &&
			prev.conversationId &&
			prev.conversationId === convId &&
			prev.top > 0 &&
			rect.top > 0
		) {
			const dy = prev.top - rect.top;
			if (
				Math.abs(dy) > 14 &&
				!prefersReducedMotion() &&
				document.documentElement.dataset.deepSea !== "active" &&
				!document.documentElement.dataset.resizing &&
				typeof dock.animate === "function"
			) {
				dock.animate(
					[{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
					{ duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
				);
				setFirstPromptEntering(true);
				const timer = window.setTimeout(() => setFirstPromptEntering(false), 320);
				welcomeDockSnap.current = { conversationId: convId, welcome: isWelcomeView, top: rect.top };
				return () => window.clearTimeout(timer);
			}
		}
		welcomeDockSnap.current = { conversationId: convId, welcome: isWelcomeView, top: rect.top };
	}, [isWelcomeView, snapshot?.active?.id]);

	if (!snapshot)
		return (
			<div className="cl-start">
				<PiMark />
				<h1>Pi Desktop</h1>
				<p>{app.error || "正在连接本地 Pi…"}</p>
				{app.error && (
					<button className="primary-button" onClick={() => void app.refresh()}>
						重试连接
					</button>
				)}
			</div>
		);
	const ready = snapshot.engineStatus === "ready";
	const focusedSubagentTask = focusedSubagentTaskId ? tasksMap[focusedSubagentTaskId] : undefined;
	const knownChildTasks = tasksList.some((task) => task.parentConversationId === snapshot.active?.id);
	const childApprovals = liveChildApprovals.length > 0 || knownChildTasks ? liveChildApprovals : (snapshot.childApprovals ?? []);
	const respondToChild = async (taskId: string, response: Parameters<DesktopAPI["respond"]>[0]) => {
		await api.tasks.respond(taskId, response);
		setTasksMap((prev) => {
			const target = prev[taskId];
			if (!target?.pendingApprovals) return prev;
			const remaining = target.pendingApprovals.filter((request) => request.id !== response.id);
			return { ...prev, [taskId]: { ...target, pendingApprovals: remaining.length ? remaining : undefined } };
		});
	};
	const inPlanMode = activePermMode === "plan";
	const showGrailStatus = Boolean(
		grailEnabled && snapshot.active &&
			grail?.conversationId === snapshot.active.id &&
			(grail.hasDiff || grail.running || grail.verdicts.length > 0 || grail.readiness === "needs-trust" || grail.readiness === "snapshot-error"),
	);
	const showPlanApproval = inPlanMode && !running && !changing;
	const planReady = Boolean(planState && planDraft.trim() &&
		(manualPlan || (planSubmission && planState.exists && planState.content === planSubmission.content)));
	const lastMessage = history.messages.at(-1);
	const activePhase = !running && lastMessage?.role === "assistant" && lastMessage.stopReason === "length"
		? "failed" : snapshot.active && app.runPhases[snapshot.active.id];
	const compaction = app.compactionCompletion;
	const waitingForInput = app.requests.length > 0;
	const activeRequest = app.requests[0];
	const approvalExpanded = Boolean(activeRequest && activeRequest.id !== deferredApproval);
	// Deferring hides the decision card but the tool still needs permission.
	const approvalTool = pendingApprovalTool(activeRequest);
	const openCheckpoint = (checkpointId?: string, path?: string) => {
		setRewindTarget(checkpointId ? { checkpointId, path } : undefined);
		setCheckpointsOpen(true);
	};

	const cancelReturnToLatest = (element: HTMLDivElement) => {
		const wasSpringPursuing = springPursuingRef.current;
		springPursuingRef.current = false;
		scrollSpringRef.current?.stop();
		if (returningToLatest.current !== element && !wasSpringPursuing) return;
		returningToLatest.current = null;
		element.scrollTo({ top: element.scrollTop, behavior: "instant" });
		const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
		stickToEnd.current = distance < 80;
		setShowJump(distance > 240);
	};
	const finishReturnToLatest = (element: HTMLDivElement) => {
		returningToLatest.current = null;
		stickToEnd.current = true;
		element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
		if (snapshot.active) app.reading.remember(snapshot.active.id, element, true);
		setShowJump(false);
	};
	const jumpToLatest = () => {
		const element = scroll.current;
		if (!element || returningToLatest.current === element) return;
		if (prefersReducedMotion()) {
			finishReturnToLatest(element);
			return;
		}
		if (element.scrollHeight - element.scrollTop <= element.clientHeight + 1) {
			finishReturnToLatest(element);
			return;
		}
		stickToEnd.current = false;
		returningToLatest.current = element;
		element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
	};
	const jumpFindMatch = (direction: -1 | 1) => {
		const container = scroll.current;
		const hits = findHits;
		if (!container || !hits.length) return;
		const next = findIndex === null
			? (direction === 1 ? 0 : hits.length - 1)
			: ((findIndex + direction) % hits.length + hits.length) % hits.length;
		cancelReturnToLatest(container);
		stickToEnd.current = false;
		setFindIndex(next);
		setJump({ owner: activeConversationId, target: { kind: "find", key: hits[next] } });
	};
	const closeFind = () => {
		const container = scroll.current;
		const findAnchorKey = currentJump?.target.kind === "find" ? currentJump.target.key : undefined;
		const anchor = findAnchorKey && container?.querySelector<HTMLElement>(`[data-transcript-unit="${CSS.escape(findAnchorKey)}"]`);
		if (container && anchor) {
			const box = anchor.getBoundingClientRect();
			const viewport = container.getBoundingClientRect();
			if (box.bottom > viewport.top && box.top < viewport.bottom) {
				pendingFindScroll.current = { container, anchor, top: box.top };
			}
		}
		if (findAnchorKey) setJump(undefined);
		setFindOpen(false);
		setFindIndex(null);
		composerInputRef.current?.focus({ preventScroll: true });
	};
	const isGrail = snapshot.settings.theme === "grail";
	const welcome = isWelcomeView;
	const grailText = grailWording(isGrail);
	const paletteActions: PaletteAction[] = [
		{ id: "new", label: "新建会话", shortcut: "⌘N", keywords: "new session clear", disabled: changing || !snapshot.active, run: () => startNewConversation() },
		{ id: "search", label: "搜索历史会话", shortcut: "⌘K", keywords: "search find", run: () => { setQuery(""); setSearchIndex(0); setSearching(true); } },
		{ id: "find", label: "会话内关键词搜索", shortcut: "⌘F", keywords: "find in transcript", disabled: !snapshot.active, run: () => setFindOpen(true) },
		{ id: "open", label: "打开项目文件夹", keywords: "open project folder", disabled: changing, run: () => openWorkspace() },
		{ id: "sandbox", label: "命令沙箱设置 (/sandbox)", keywords: "sandbox seatbelt offline isolation", disabled: !snapshot.active, run: () => setSandboxOpen(true) },
		{ id: "theme", label: "切换外观主题（浅色 / 深色 / 圣杯二次元）", keywords: "theme light dark grail anime 圣杯 二次元", disabled: blocked, run: () => void cycleTheme() },
		{ id: "plan", label: inPlanMode ? "退出 Plan 计划模式" : "进入 Plan 计划模式", keywords: "plan mode readonly", disabled: blocked, run: () => void togglePlanMode() },
		{ id: "rewind", label: "检查点与代码回滚 (/rewind)", keywords: "git checkpoint restore", disabled: !snapshot.active, run: () => { openCheckpoint(); } },
		{ id: "tasks", label: "后台任务、子 Agent 与 Worktree (/tasks)", keywords: "subagent external codex claude kimi antigravity agy", run: () => { setTaskInitialId(undefined); setTasksOpen(true); } },
		{ id: "workflows", label: "Workflow 运行记录 (/workflows)", keywords: "workflow orchestration fanout 工作流 编排", run: () => { setTaskInitialId(undefined); setTasksOpen(true); requestTasksTab("workflows"); } },
		...(werewolfEnabled ? [{ id: "werewolf", label: werewolfToggleLabel, keywords: `werewolf audit verifier verification 幻觉 独立验收 ${werewolfHelp}`, disabled: !werewolf || togglingWerewolf, run: changeWerewolf }] : []),
		{ id: "agents", label: "Agents 与子 Agent (/agents)", keywords: "agents subagent custom reviewer", run: () => setAgentsOpen(true) },
		{ id: "mcp", label: "MCP 服务器管理 (/mcp)", keywords: "mcp servers oauth", run: () => setMcpOpen(true) },
		{ id: "hooks", label: "生命周期 Hooks 管理 (/hooks)", keywords: "hooks pretooluse posttooluse", run: () => setControlsTab("hooks") },
		{ id: "skills", label: "Skills 技能查看与创建 (/skills)", keywords: "skills commands prompt", run: () => setControlsTab("skills") },
		{ id: "tools", label: "工具与 MCP 开关", keywords: "tools mcp enable", run: () => setControlsTab("tools") },
		{ id: "perms", label: "细粒度权限规则 (/permissions)", keywords: "allow ask deny rules", run: () => setControlsTab("permissions") },
		{ id: "sessions", label: "会话分支树与 CLI 历史导入 (/sessions)", keywords: "tree fork clone cli", disabled: !snapshot.active, run: () => setSessionsOpen(true) },
		{ id: "memory", label: "项目记忆与规则 (/memory)", keywords: "memory rules agents.md claude.md instructions", disabled: !snapshot.active, run: () => setMemoryTab("memory") },
		{ id: "context", label: "上下文占用与压缩控制 (/context)", keywords: "context tokens autocompact", disabled: !snapshot.active, run: () => setMemoryTab("context") },
		{ id: "status", label: "运行与上下文状态 (/status)", keywords: "status tokens cost model", run: () => setMemoryTab("status") },
		{ id: "init", label: "/init 生成项目 AGENTS.md 指南", keywords: "init onboard agents.md", disabled: !snapshot.active, run: () => sendInitPrompt() },
		{ id: "preview", label: previewUrl ? "关闭本地网页预览" : "打开本地网页预览 (/preview)", keywords: "web preview localhost", disabled: !snapshot.active, run: () => openPreview(true) },
		{ id: "kaggle-browser", label: "打开 Kaggle Notebook", keywords: "kaggle notebook browser browser use 浏览器 接管 运行输出", disabled: !snapshot.active, run: () => setKaggleBrowserConversation(snapshot.active?.id) },
		{ id: "terminal", label: terminalOpen ? "关闭终端面板" : "打开终端 / PTY 面板", shortcut: "⌘J", keywords: "terminal bash pty", disabled: !snapshot.active, run: () => setTerminalOpen((v) => !v) },
		{ id: "changes", label: "查看 Git 修改与暂存提交", shortcut: "⌘⇧D", keywords: "git diff stage commit", disabled: !snapshot.active, run: () => { setPane(pane === "changes" ? null : "changes"); } },
		{ id: "files", label: "浏览项目文件", keywords: "files explorer", disabled: !snapshot.active, run: () => { setPane(pane === "files" ? null : "files"); } },
		{ id: "compact", label: "压缩会话上下文 (/compact)", keywords: "compact context", disabled: blocked || !history.messages.length, run: () => void app.command({ type: "compact" }) },
		{ id: "ultracode", label: snapshot.active?.codingTier === "ultracode" ? "切回标准档位 (/ultracode off)" : "开启 Ultracode 并行编排 (/ultracode)", keywords: "ultracode swarm parallel 编排 复核", disabled: !snapshot.active || snapshot.active.kind === "subagent", run: () => handleBuiltinSlash("ultracode") },
		{ id: "multi", label: snapshot.active?.codingTier === "multi" ? "切回标准档位 (/multi off)" : "开启 Multi 多执行器协同 (/multi)", keywords: "multi codex claude kimi 协同 路由", disabled: !snapshot.active || snapshot.active.kind === "subagent", run: () => handleBuiltinSlash("multi") },
		{ id: "swarm-deck", label: "蜂群编排指挥舱 · Swarm 拓扑星图 (/swarm)", keywords: "swarm 蜂群 拓扑 teams ultracode multi 并行 星图", run: () => setSwarmDeckOpen(true) },
		...(grailEnabled ? [{ id: "grail", label: `${grailText.start} (/grail)`, keywords: "grail judge review 圣杯 鉴定 验收", disabled: !snapshot.active || blocked, run: () => handleBuiltinSlash("grail") }] : []),
		{ id: "export", label: "导出当前会话为 Markdown (/export)", keywords: "export markdown save 导出", disabled: !snapshot.active || blocked, run: () => exportActive() },
		{ id: "fork", label: "创建当前会话副本 (/fork)", keywords: "fork clone duplicate 分叉 副本", disabled: !snapshot.active || blocked || changing, run: () => handleBuiltinSlash("fork") },
		{ id: "rename", label: "重命名当前会话 (/rename)", keywords: "rename title 重命名", disabled: !snapshot.active, run: () => handleBuiltinSlash("rename") },
		{ id: "doctor", label: "运行环境与依赖自检 (/doctor)", keywords: "doctor health check git ripgrep 自检 诊断", run: () => setDoctorOpen(true) },
		{ id: "three-body", label: "三体交互动效图鉴 · 48 组全集 (/three-body)", keywords: "three body motion animation 三体 动效 动画 智子 水滴 二向箔 执剑人", run: () => setThreeBodyAtlasOpen(true) },
		{ id: "stats", label: "查看 Token 用量与费用统计 (/stats)", keywords: "stats usage tokens cost 统计 费用 用量", run: () => setUsageOpen(true) },
		{ id: "settings", label: "打开客户端与模型设置", shortcut: "⌘,", keywords: "settings model api key theme", run: () => setSettings(true) },
	];
	const openTaskManager = () => { setTaskInitialId(undefined); setTasksOpen(true); };
	const openConversationMenu = (id: string, anchor: HTMLButtonElement, point?: { x: number; y: number }) => {
		const box = anchor.getBoundingClientRect();
		conversationMenuOpener.current = anchor;
		setConvMenu({ id, ...(point ?? { x: box.left, y: box.bottom + 4 }) });
	};
	const conversationMenuButton = (session: Conversation) => (
		<button
			type="button"
			className="cl-conv-more"
			aria-label={`会话操作：${session.title}`}
			title="会话操作"
			aria-haspopup="menu"
			aria-expanded={convMenu?.id === session.id}
			disabled={changing}
			onClick={(event) => openConversationMenu(session.id, event.currentTarget)}
		>
			<MoreHorizontal size={15} aria-hidden="true" />
		</button>
	);
	// Opening a child unmounts the parent's decision card, even when it wasn't deferred.
	const showParentApproval = waitingForInput && (Boolean(focusedSubagentTask) || !approvalExpanded);
	const openParentApproval = () => {
		setFocusedSubagentTaskId(null);
		setDeferredApproval(undefined);
		setFocusApproval(activeConversationId);
	};
	const attention: AttentionItem[] = snapshot.conversations
		.filter(item => item.id === activeConversationId
			? showParentApproval
			: !item.archived && !item.parentConversationId && app.activity[item.id])
		.sort((a, b) => Number(b.id === activeConversationId) - Number(a.id === activeConversationId) || b.updatedAt - a.updatedAt)
		.map((conversation) => {
			const activity = conversation.id === activeConversationId ? "approval" : app.activity[conversation.id];
			const phase = activity === "approval" ? "approval" : app.runPhases[conversation.id] ?? "running";
			return {
				id: conversation.id, title: conversation.title, detail: `${projectName(snapshot, conversation.project)} · ${runLabels[phase]}`,
				state: activity === "approval" ? "approval" : "running",
				open: () => {
					if (activeConversationId === conversation.id) openParentApproval();
					else switchTo(() => api.selectConversation(conversation.id), next => {
						if (activity !== "approval" || next.active?.id !== conversation.id || !next.pendingUI.length) return;
						setFocusedSubagentTaskId(null);
						setFocusApproval(conversation.id);
					});
				},
			};
		});
	for (const task of taskList) {
		if (task.status !== "waiting_for_input" && task.status !== "running" && task.status !== "queued") continue;
		if (attention.some((item) => item.id === task.id)) continue;
		const stopping = "cancelState" in task && taskStopLabel(task.cancelState);
		attention.push({
			id: task.id, title: task.title,
			detail: stopping ? "子任务" + stopping : task.status === "waiting_for_input" ? "子任务待确认" : task.status === "queued" ? "子任务排队中" : "子任务运行中",
			state: !stopping && task.status === "waiting_for_input" ? "approval" : "running",
			open: () => openSubagent(task.id),
		});
	}
	for (const shell of Object.values(shellRecords)) {
		if (shell.status !== "running") continue;
		const conversation = snapshot.conversations.find((entry) => entry.id === shell.rootConversationId);
		if (!conversation) continue;
		attention.push({
			id: shell.id,
			title: shell.description,
			detail: `${projectName(snapshot, conversation.project)} · 本机后台命令`,
			state: "running",
			open: () => {
				if (snapshot.active?.id === conversation.id) openTaskManager();
				else switchTo(async () => {
					const next = await api.selectConversation(conversation.id);
					openTaskManager();
					return next;
				});
			},
		});
	}
	const secondaryStatus = [
		btwState && "侧问",
		snapshot.active?.goal?.active && `目标 ${snapshot.active.goal.turnsUsed}/${snapshot.active.goal.maxTurns} 轮`,
	].filter(Boolean).join(" · ");
	const activeGrail = grail?.conversationId === activeConversationId ? grail : undefined;
	const latestGrailVerdict = latestVerdict(activeGrail);
	const historicalGrail = activeGrail?.verdicts.at(-1);
	const grailReportVerdict = grailReportId ? activeGrail?.verdicts.find((verdict) => verdict.id === grailReportId) : undefined;
	const inspectorOpen = Boolean(pane || previewUrl);
	const reviewing = pane === "changes";
	const minInspectorWidth = 320;
	const minConversationWidth = 430;
	const minSidebarWidth = 196;
	const maxSidebarWidth = Math.min(380, Math.max(220, viewportWidth - minConversationWidth - 40));
	const clampSidebar = (width: number) => Math.round(Math.min(maxSidebarWidth, Math.max(minSidebarWidth, width)));
	const responsiveSidebarMax = viewportWidth <= 1000 ? 220 : viewportWidth <= 1180 ? 260 : maxSidebarWidth;
	const preferredSidebarWidth = Math.min(responsiveSidebarMax, clampSidebar(sidebarUserWidth));
	const preferredInspectorWidth = reviewing ? 500 : minInspectorWidth;
	const compactInspector = inspectorOpen && !fullReview &&
		viewportWidth < preferredInspectorWidth + minConversationWidth + preferredSidebarWidth;
	const sidebarVisible = sidebar && !compactInspector && !fullReview;
	const contextRail = !inspectorOpen && !fullReview && viewportWidth >= 1240 && Boolean(snapshot.active);
	const sidebarWidth = sidebarVisible ? preferredSidebarWidth : 0;
	// Preserve the PTY when another inspector opens or the window narrows.
	const sideTerminal = !inspectorOpen && viewportWidth - sidebarWidth >= 980;
	const maxTerminalWidth = viewportWidth - sidebarWidth - minConversationWidth;
	const terminalSize = sideTerminal ? Math.max(420, Math.min(terminalWidth, maxTerminalWidth)) : terminalHeight;
	const maxInspectorWidth = Math.max(minInspectorWidth, Math.min(1000, viewportWidth - sidebarWidth - minConversationWidth));
	const clampInspector = (width: number) => Math.round(Math.min(maxInspectorWidth, Math.max(minInspectorWidth, width)));
	const dockedWidth = clampInspector(reviewing ? reviewWidth : inspectorWidth);
	const changeInspectorWidth = reviewing ? setReviewWidth : setInspectorWidth;
	const inspectorWidthKey = reviewing ? "pi.reviewInspectorWidth" : "pi.inspectorWidth";
	const saveInspectorWidth = (width: number) => localStorage.setItem(inspectorWidthKey, String(width));
	const openQuickWorkspaceFile = (filePath: string, line?: number) => {
		const viewKey = snapshot.active?.id;
		if (!viewKey) return;
		setPreviewUrl(null);
		setPane("files");
		setWorkspaceFileReq({ path: filePath, line, requestId: ++workspaceRequestSequence.current, viewKey });
	};
	return (
		<div
			className={`desktop-app live-app ${sidebarVisible ? "" : "cl-side-hidden"} ${inspectorOpen ? "has-inspector" : ""} ${compactInspector ? "has-compact-inspector" : ""} ${reviewing ? "is-review-pane" : ""} ${fullReview ? "is-full-review" : ""} ${contextRail ? "has-e-rail" : ""}`}
			style={{ "--inspector-w": `${dockedWidth}px`, "--cl-side-w": `${preferredSidebarWidth}px` } as CSSProperties}
		>
			{sidebarVisible && viewportWidth > 1000 && (
				<div
					className="cc-sidebar-resize"
					role="separator"
					aria-orientation="vertical"
					aria-label="调整左侧边栏宽度"
					aria-valuemin={minSidebarWidth}
					aria-valuemax={maxSidebarWidth}
					aria-valuenow={preferredSidebarWidth}
					tabIndex={0}
					style={{ left: `${preferredSidebarWidth - 3}px` }}
					title="拖动调整侧栏宽度，双击恢复默认"
					onDoubleClick={() => {
						setSidebarUserWidth(256);
						localStorage.setItem("pi.sidebarWidth", "256");
					}}
					onKeyDown={(event) => {
						if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
						event.preventDefault();
						const next = clampSidebar(preferredSidebarWidth + (event.key === "ArrowRight" ? 20 : -20));
						setSidebarUserWidth(next);
						localStorage.setItem("pi.sidebarWidth", String(next));
					}}
					onPointerDown={(event) => {
						event.preventDefault();
						const handle = event.currentTarget;
						handle.setPointerCapture(event.pointerId);
						document.body.classList.add("cc-resizing");
						const startX = event.clientX;
						const startW = preferredSidebarWidth;
						let latest = startW;
						const move = (e: PointerEvent) => {
							latest = clampSidebar(startW + (e.clientX - startX));
							setSidebarUserWidth(latest);
						};
						const up = () => {
							handle.removeEventListener("pointermove", move);
							handle.removeEventListener("pointerup", up);
							handle.removeEventListener("pointercancel", up);
							document.body.classList.remove("cc-resizing");
							localStorage.setItem("pi.sidebarWidth", String(latest));
						};
						handle.addEventListener("pointermove", move);
						handle.addEventListener("pointerup", up);
						handle.addEventListener("pointercancel", up);
					}}
				/>
			)}
			{inspectorOpen && !compactInspector && !fullReview && (
				<div
					className="cc-inspector-resize"
					role="separator"
					aria-orientation="vertical"
					aria-label="调整右侧面板宽度"
					aria-valuemin={minInspectorWidth}
					aria-valuemax={maxInspectorWidth}
					aria-valuenow={dockedWidth}
					tabIndex={0}
					onKeyDown={(event) => {
						if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
						event.preventDefault();
						const next = clampInspector(dockedWidth + (event.key === "ArrowLeft" ? 32 : -32));
						changeInspectorWidth(next);
						saveInspectorWidth(next);
					}}
					onDoubleClick={() => {
						const fallback = reviewing ? 500 : 400;
						changeInspectorWidth(fallback);
						saveInspectorWidth(fallback);
					}}
					onPointerDown={(event) => {
						event.preventDefault();
						const handle = event.currentTarget;
						handle.setPointerCapture(event.pointerId);
						document.body.classList.add("cc-resizing");
						const start = event.clientX;
						let latest = dockedWidth;
						const move = (e: PointerEvent) => {
							latest = clampInspector(dockedWidth + start - e.clientX);
							changeInspectorWidth(latest);
						};
						const up = () => {
							handle.removeEventListener("pointermove", move);
							handle.removeEventListener("pointerup", up);
							handle.removeEventListener("pointercancel", up);
							document.body.classList.remove("cc-resizing");
							saveInspectorWidth(latest);
						};
						handle.addEventListener("pointermove", move);
						handle.addEventListener("pointerup", up);
						handle.addEventListener("pointercancel", up);
					}}
					title="拖动调整宽度，双击恢复默认"
				/>
			)}
			<Presence show={sidebarVisible} className="cc-sidebar-track">
				<aside className="cl-side" aria-label="项目与会话">
					<div className="cl-side-head">
						<span className="cl-side-brand">
							{isGrail ? <HolyGrailIcon width={22} height={22} /> : <PiLogo />}
							<span className="cl-side-title">{isGrail ? "Pi Grail" : "Pi Desktop"}</span>
						</span>
						<IconButton
							icon={PanelLeftClose}
							label="收起侧栏"
							onClick={() => {
								setSidebar(false);
								requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="展开侧栏"]')?.focus());
							}}
						/>
					</div>
					<div className="cl-side-actions">
						<button
							type="button"
							className="cl-side-new"
							aria-label="新建会话"
							disabled={changing || !snapshot.active}
							onClick={() => startNewConversation()}
						>
							<Plus size={17} />
							<span>新建会话</span>
							<kbd aria-hidden="true">⌘N</kbd>
						</button>
						<div className="cl-side-action-row">
							<button
								type="button"
								className="cl-side-action"
								aria-label="搜索会话"
								onClick={() => {
									setQuery("");
									setSearchIndex(0);
									setSearching(true);
								}}
							>
								<Search size={14} />
								<span>搜索会话</span>
								<kbd aria-hidden="true">⌘K</kbd>
							</button>
						</div>
					</div>
					<div
						className="cl-side-scroll"
						ref={restoreSidebarScroll}
						onScroll={(event) => { sidebarScrollTop.current = event.currentTarget.scrollTop; }}
					>
						<TaskAttention items={attention} openAll={openTaskManager} />
						{(snapshot.projects.length > 0 || snapshot.conversations.length > 0) && (
							<ConversationHistory
								history={sidebarGroups}
								openDirectory={openWorkspace}
								projects={snapshot.projects}
								currentPath={project?.path}
								openProject={path => {
									if (project?.path === path) {
										composerInputRef.current?.focus();
									} else selectWorkspace(path);
								}}
								scope={historyScope}
								switchScope={setHistoryScope}
								multipleProjects={Boolean(project && snapshot.projects.length > 1)}
								projectName={path => projectName(snapshot, path)}
								activeId={snapshot.active?.id}
								changing={changing}
								activity={app.activity}
								runPhases={app.runPhases}
								tasks={tasksList}
								unread={id => Boolean(app.reading.unread(id))}
								onSelect={id => switchTo(() => api.selectConversation(id))}
								onMenu={openConversationMenu}
								menuButton={conversationMenuButton}
								onRemove={async ids => {
									let result: Awaited<ReturnType<DesktopAPI["removeConversations"]>> | undefined;
									await app.switchTo(async () => {
										result = await api.removeConversations(ids);
										for (const id of result.removed) app.forgetDraft(id);
										if (!result.skipped.length) setFlash("已删除 " + result.removed.length + " 个会话");
										return result.snapshot;
									});
									return result;
								}}
							/>
						)}
						{!snapshot.projects.length && <p className="cl-side-empty"><button type="button" className="secondary-button" disabled={changing} onClick={openWorkspace}><FolderOpen size={15} />打开项目</button></p>}
					</div>
					<div className="cl-side-foot">
						<div className="cl-side-foot-status">
							{(!ready || !snapshot.models.length) && <span className="cl-engine">
								<i />{!ready ? "引擎未就绪" : "未连接模型"}
							</span>}
							{snapshot.settings.chatgpt?.enabled && snapshot.state?.model?.provider === CHATGPT_PROVIDER ?
								<SubscriptionStrip snapshot={snapshot} account={subscriptionAccount} open={() => setUsageOpen(true)} /> : (
							<button
								type="button"
								className="cl-foot-sandbox"
								onClick={() => setUsageOpen(true)}
								title="查看近 30 天 Token 用量与费用明细"
							>
								<BarChart3 size={15} />
								<span>用量统计</span>
							</button>)}
						</div>
						<button
							type="button"
							className={`cl-foot-settings ${settings ? "active" : ""}`}
							aria-label="设置"
							title="打开设置 (⌘,)"
							onClick={() => {
								setConnecting(false);
								setSettings(true);
							}}
						>
							<Settings size={16} />
							<span>设置</span>
							<kbd className="cc-foot-kbd" aria-hidden="true">⌘,</kbd>
						</button>
					</div>
				</aside>
			</Presence>
			<main className="cl-main">
				<InteractiveEffects />
				<SurfacePresence show={Boolean(flash)} direction="banner" group="flash">
					{(flashRef) => (
						<div ref={flashRef} className="cc-flash" role="status" aria-live="polite">
							{flash.includes("导出") || flash.includes("归档") ? <StoneCarvingMotif /> : <Check size={14} />}
							<span>{flash}</span>
						</div>
					)}
				</SurfacePresence>
				{isGrail && <MagicCircleBackdrop />}
				<header className={`cl-top ${sidebarVisible ? "" : "cl-top-collapsed"}`}>
					<div className="cl-top-title">
						{!sidebarVisible && (
							<>
								<IconButton
									icon={PanelLeftOpen}
									label="展开侧栏"
									onClick={() => {
										if (compactInspector) {
											setPane(null);
											setPreviewUrl(null);
										}
										setSidebar(true);
										requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="收起侧栏"]')?.focus());
									}}
								/>
								<IconButton
									icon={SquarePen}
									label="新建会话"
									disabled={changing || !snapshot.active}
									onClick={() => startNewConversation()}
								/>
							</>
						)}
						<WorkspacePicker
							variant="topbar"
							projects={snapshot.projects}
							activeProject={project}
							gitBranch={gitSummary?.isGit ? gitSummary.branch : undefined}
							disabled={changing}
							onSelectProject={selectWorkspace}
							onOpenProject={openWorkspace}
						/>
						{snapshot.active && (!welcome || snapshot.active.title !== "新会话") && (
							<>
								<span className="cl-top-sep" aria-hidden="true">/</span>
								<button
									className="cl-title-button"
									disabled={blocked}
									onClick={() => { setRenameId(undefined); setRename(snapshot.active?.title ?? ""); }}
									title={`${snapshot.active.title} · 点击重命名会话`}
								>
									{snapshot.active.title}
								</button>
							</>
						)}
					</div>
					<div className="cl-top-tools">
						{snapshot.trust && (
							<IconButton
								icon={ShieldCheck}
								label={
									snapshot.trust.decision === "trusted"
										? "项目配置：已信任"
										: snapshot.trust.decision === "untrusted"
											? "项目配置：已禁用"
											: "项目配置：待决定"
								}
								active={trustOpen}
								className={snapshot.trust.required && !snapshot.trust.decision ? "cc-attn" : ""}
								onClick={() => setTrustOpen(true)}
							/>
						)}
						<div className="cc-top-seg" role="toolbar" aria-label="工作区工具">
							<button
								type="button"
								className={`cc-top-btn ${pane === "changes" ? "active" : ""}`}
								aria-label="代码修改"
								aria-pressed={pane === "changes"}
								disabled={!snapshot.active}
								title={!snapshot.active ? "请先打开项目文件夹" : "代码修改与 Git Diff (⌘⇧D)"}
								onClick={() => { setPane(pane === "changes" ? null : "changes"); }}
							>
								<GitCompareArrows size={14} />
								<span>差异</span>
								{gitSummary && gitSummary.count > 0 && <em key={gitSummary.count} className="cc-top-count">{gitSummary.count}</em>}
							</button>
							<button
								type="button"
								className={`cc-top-btn ${pane === "files" ? "active" : ""}`}
								aria-label="项目文件"
								aria-pressed={pane === "files"}
								disabled={!snapshot.active}
								title={!snapshot.active ? "请先打开项目文件夹" : "浏览项目文件"}
								onClick={() => { setPane(pane === "files" ? null : "files"); }}
							>
								<Files size={14} />
								<span>文件</span>
							</button>
							<button
								type="button"
								className={`cc-top-btn ${terminalOpen ? "active" : ""}`}
								aria-label="终端"
								aria-pressed={terminalOpen}
								disabled={!snapshot.active}
								title={!snapshot.active ? "请先打开项目文件夹" : "打开终端 / 交互 PTY (⌘J)"}
								onClick={() => setTerminalOpen(!terminalOpen)}
							>
								<TerminalIcon size={14} />
								<span>终端</span>
							</button>
							<button
								type="button"
								className={`cc-top-btn ${tasksOpen ? "active" : ""}`}
								aria-label="后台任务与 Worktree"
								aria-pressed={tasksOpen}
								title="后台任务、子 Agent、工作流与 Worktree"
								onClick={() => { setTaskInitialId(undefined); setTasksOpen(true); }}
							>
								<ListTodo size={14} />
								<span>任务</span>
								{(activeTaskCount > 0 || waitingTaskCount > 0) && (
									<em key={`${waitingTaskCount}-${activeTaskCount}`} className={`cc-top-count ${waitingTaskCount > 0 ? "warn" : ""}`}>
										{waitingTaskCount > 0 ? `!${waitingTaskCount}` : activeTaskCount}
									</em>
								)}
							</button>
						</div>
						{werewolfEnabled && snapshot.active && api.werewolf && (
							<WerewolfRadarControl
								model={reviewModel}
								state={werewolf}
								toggling={togglingWerewolf}
								disabled={changing}
								onToggle={changeWerewolf}
								onConfigure={options => void configureWerewolf(options).catch(app.fail)}
								onJumpToReview={jumpToWerewolf}
								onOpenReview={rev => setActiveWerewolfReportId(rev.id)}
							/>
						)}
						<div
							className="cc-more-wrap"
							ref={moreMenuRef}
							onBlur={(event) => {
								if (moreMenuOpen && !event.currentTarget.contains(event.relatedTarget)) setMoreMenuOpen(false);
							}}
							onKeyDown={(event) => {
								if (event.key === "Escape" && moreMenuOpen) {
									if (extensionsOpen) {
										event.preventDefault();
										event.stopPropagation();
										changeToolsPage(false);
										return;
									}
									event.preventDefault();
									event.stopPropagation();
									moreMenuTrigger.current?.focus();
									setMoreMenuOpen(false);
									return;
								}
								menuKeyNav(event);
							}}
						>
							<button
								type="button"
								ref={moreMenuTrigger}
								className={`cc-top-btn cc-more-btn ${moreMenuOpen ? "active" : ""}`}
								aria-label="更多工具"
								aria-haspopup="menu"
								aria-expanded={moreMenuOpen}
								title="更多工具与会话操作"
								onClick={() => { setExtensionsOpen(false); setMoreMenuOpen((prev) => !prev); }}
							>
								<MoreHorizontal size={15} />
							</button>
							<SurfacePresence show={moreMenuOpen} direction="down">
								{(moreMenuNodeRef) => (
								<div ref={moreMenuNodeRef} className="cc-more-menu" role="menu" aria-label="更多工具菜单"
									onClickCapture={event => {
										// Restore a stable opener before the ephemeral menu item unmounts.
										const item = (event.target as Element).closest('[role="menuitem"]');
										if (item && item !== extensionButton.current) moreMenuTrigger.current?.focus({ preventScroll: true });
									}}>
									<div className="cc-more-group">
										<button type="button" role="menuitem" ref={extensionButton} className="cc-more-item pi-more-next"
											onClick={() => changeToolsPage(!extensionsOpen)}>
											<ChevronRight size={15} style={{ transform: extensionsOpen ? "rotate(180deg)" : undefined }} />
											<span>{extensionsOpen ? "返回更多工具" : "扩展与集成"}</span>
										</button>
										{extensionsOpen ? <>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												openPreview(true);
											}}
										>
											<Globe size={14} />
											<span>本地网页预览</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setKaggleBrowserConversation(snapshot.active?.id);
											}}
										>
											<Globe size={14} />
											<span>打开 Kaggle Notebook</span>
										</button>
										</> : <>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setRewindTarget(undefined);
												setCheckpointsOpen(true);
											}}
										>
											<History size={14} />
											<span>检查点与回滚</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setSessionsOpen(true);
											}}
										>
											<GitFork size={14} />
											<span>会话分支树</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setMemoryTab("memory");
											}}
										>
											<BookOpen size={14} />
											<span>项目记忆与状态</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											onClick={() => {
												setMoreMenuOpen(false);
												setControlsTab("tools");
											}}
										>
											<SlidersHorizontal size={14} />
											<span>工具与权限</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											onClick={() => {
												setMoreMenuOpen(false);
												setPaletteOpen(true);
											}}
										>
											<CommandIcon size={14} />
											<span>命令面板</span>
											<kbd aria-hidden="true">⌘P</kbd>
										</button>
									</>}
									</div>
									<div className="cc-more-divider" />
									{extensionsOpen ? <div className="cc-more-group">
										<div className="cc-more-label">代理与服务</div>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setAgentsOpen(true);
											}}
										>
											<Bot size={14} />
											<span>Agents 与子 Agent</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={!snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												setMcpOpen(true);
											}}
										>
											<Plug size={14} />
											<span>MCP 服务器</span>
										</button>
										</div> : <div className="cc-more-group">
										<div className="cc-more-label">会话管理</div>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={blocked}
											onClick={() => {
												setMoreMenuOpen(false);
												void app.refresh().then(() => setFlash("会话已刷新"));
											}}
										>
											<RefreshCw size={14} />
											<span>刷新会话</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={blocked || !history.messages.length}
											onClick={() => {
												setMoreMenuOpen(false);
												void app.command({ type: "compact" });
											}}
										>
											<Archive size={14} />
											<span>压缩上下文</span>
										</button>
										<button
											type="button"
											role="menuitem"
											className="cc-more-item"
											disabled={blocked || !snapshot.active}
											onClick={() => {
												setMoreMenuOpen(false);
												exportActive();
											}}
										>
											<Download size={14} />
											<span>导出会话</span>
										</button>
										{!sidebarVisible && (
											<button
												type="button"
												role="menuitem"
												className="cc-more-item"
												onClick={() => {
													setMoreMenuOpen(false);
													setSettings(true);
												}}
											>
												<Settings size={14} />
												<span>设置</span>
											</button>
										)}
									</div>}
								</div>
								)}
							</SurfacePresence>
						</div>
					</div>
				</header>
				<SurfacePresence show={Boolean(app.error || snapshot.engineError)} direction="banner" group="err-banner">
					{(errRef) => {
						const errMsg = app.error || snapshot.engineError || "";
						const isAuthErr = /401|403|api[_\s-]*key|unauthorized|authentication|密钥|鉴权|未连接|无效的服务商/i.test(errMsg);
						const isQuotaErr = /402|429|rate[_\s-]*limit|quota|balance|insufficient|余额|限流|额度/i.test(errMsg);
						const isContextErr = /context|token.*limit|maximum context|上下文.*超|过长/i.test(errMsg);
						return (
							<div ref={errRef} className="cl-banner cl-banner-error" role="alert">
								<span>{errMsg}</span>
								<div className="cc-banner-actions">
									{isAuthErr ? (
										<button
											type="button"
											className="cc-mini-btn cc-banner-cta"
											onClick={() => {
												app.setError("");
												setConnecting(true);
												setSettings(true);
											}}
										>
											配置模型密钥
										</button>
									) : isQuotaErr ? (
										<button
											type="button"
											className="cc-mini-btn cc-banner-cta"
											onClick={() => {
												app.setError("");
												setUsageOpen(true);
											}}
										>
											查看用量与模型
										</button>
									) : isContextErr && snapshot.active && !blocked && history.messages.length > 0 ? (
										<button
											type="button"
											className="cc-mini-btn cc-banner-cta"
											onClick={() => {
												app.setError("");
												void app.command({ type: "compact" });
											}}
										>
											立即压缩上下文
										</button>
									) : snapshot.engineError ? (
										<button
											type="button"
											className="cc-mini-btn cc-banner-cta"
											onClick={() => setDoctorOpen(true)}
										>
											环境诊断
										</button>
									) : null}
									<button
										onClick={() => {
											app.setError("");
											if (snapshot.engineError) void app.refresh();
										}}
										aria-label="关闭错误提示"
									>
										<X size={14} />
									</button>
								</div>
							</div>
						);
					}}
				</SurfacePresence>
				{snapshot.retryWait && <RetryBanner key={snapshot.retryWait.id} wait={snapshot.retryWait}
					onCancel={() => app.command({ type: "abort_retry", waitId: snapshot.retryWait!.id })} />}
				<SurfacePresence show={Boolean(app.notice)} direction="banner" group="notice-banner">
					{(noticeRef) => (
						<div ref={noticeRef} className="cl-banner" role="status">
							<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
								{app.notice.includes("导出") && <StoneCarvingMotif />}
								<span>{app.notice}</span>
							</span>
							<button aria-label="关闭状态提示" onClick={() => app.setNotice("")}>
								<X size={14} />
							</button>
						</div>
					)}
				</SurfacePresence>
				<SurfacePresence show={Boolean(compaction && activePhase !== "compacting")} direction="banner" group="compaction-banner">
					{(compactionRef) => compaction && activeConversationId ? (
						<div ref={compactionRef} className="cl-banner" role="status">
							<span>
								{compaction.reason === "manual" ? "手动压缩上下文已完成" : "自动压缩上下文已完成"}
								{` · 压缩前 ${compaction.tokensBefore.toLocaleString()} tokens`}
								{compaction.estimatedTokensAfter !== undefined && ` · 压缩后约 ${compaction.estimatedTokensAfter.toLocaleString()} tokens`}
							</span>
							<button type="button" aria-label="关闭压缩提示" onClick={() => app.dismissCompaction(activeConversationId)}>
								<X size={14} />
							</button>
						</div>
					) : null}
				</SurfacePresence>
				<SurfacePresence
					show={Boolean(snapshot.trust?.required && !snapshot.trust.decision && !trustLater[snapshot.trust.project])}
					direction="banner"
					group="trust-banner"
				>
					{(trustRef) =>
						snapshot.trust ? (
							<div ref={trustRef} className="cl-trust-banner" role="region" aria-label="项目配置">
								<ShieldCheck size={15} />
								<div className="cl-trust-text" title={`检测到 ${snapshot.trust.resources.join("、")}`}>
									<strong>此项目带有自己的 MCP、Skills 与设置</strong>
									<span>信任后才会加载</span>
								</div>
								<button
									type="button"
									className="secondary-button"
									disabled={trustBusy || blocked}
									onClick={() => void decideTrust("trusted")}
								>
									信任并加载
								</button>
								<button
									type="button"
									className="cc-mini-btn"
									disabled={trustBusy || blocked}
									onClick={() => void decideTrust("untrusted")}
								>
									保持禁用
								</button>
								<button
									type="button"
									className="cl-trust-close"
									aria-label="稍后决定"
									title="稍后决定（可从顶栏盾牌图标再次打开）"
									onClick={() => snapshot.trust && setTrustLater((prev) => ({ ...prev, [snapshot.trust!.project]: true }))}
								>
									<X size={14} />
								</button>
							</div>
						) : null
					}
				</SurfacePresence>

				{history.messages.length > 0 && !snapshot.models.length && (
					<div className="cl-connect"><span>连接模型后即可继续此会话。</span>
						<button type="button" className="primary-button" onClick={() => { setConnecting(true); setSettings(true); }}>连接模型</button>
					</div>
				)}
				<div className={sideTerminal ? "cl-body pi-side-terminal" : "cl-body"}>
					<div className="cl-conversation" data-welcome={welcome} data-first-turn={firstPromptEntering || undefined}>
						{focusedSubagentTask ? (
							<ErrorBoundary variant="panel" label="子任务对话视图" resetKey={focusedSubagentTask.id}>
							<SubagentTranscriptView
								key={focusedSubagentTask.id}
								rootConversationId={snapshot.active?.id ?? focusedSubagentTask.conversationId}
								api={api}
								task={focusedSubagentTask}
								progress={taskProgressMap[focusedSubagentTask.id]}
								showParentApproval={!sidebarVisible && showParentApproval}
								onBack={!sidebarVisible && showParentApproval ? openParentApproval : () => setFocusedSubagentTaskId(null)}
									onOpenFile={(filePath, line) => openInEditor(filePath, line, focusedSubagentTask.workingDirectory)}
								onMainCompact={(customInstructions) => {
									setFocusedSubagentTaskId(null);
									void app.command({ type: "compact", ...(customInstructions ? { customInstructions } : {}) });
								}}
								onMainClear={() => {
									setFocusedSubagentTaskId(null);
									if (!changing && snapshot.active) startNewConversation();
								}}
								onNotice={(msg) => app.setNotice(msg)}
								fail={app.fail}
							/>
							</ErrorBoundary>
						) : (
							<>
								<SurfacePresence show={findOpen} direction="banner" group="find-bar">
									{(findBarRef) => (
										<div ref={findBarRef} className="cc-find-bar" role="search" aria-label="会话内查找">
											<Search size={14} />
											<input
												autoFocus data-autofocus
												aria-label="查找会话内容"
												placeholder="输入关键词按回车定位…"
												value={findQuery}
												onChange={(e) => {
													if (currentJump?.target.kind === "find") setJump(undefined);
													setFindQuery(e.target.value);
													setFindIndex(null);
												}}
												onKeyDown={(e) => {
													if (e.key === "Enter") {
														e.preventDefault();
														jumpFindMatch(e.shiftKey ? -1 : 1);
													} else if (e.key === "Escape") {
														e.preventDefault();
														e.stopPropagation();
														closeFind();
													}
												}}
											/>
											{findQuery.trim() && (
												<span className={`cc-find-count ${findHitTotal === 0 && findOccurrenceCount === 0 ? "empty" : ""}`}>
													{findHitTotal > 0
														? `${findIndex !== null ? findIndex + 1 : 0} / ${findHitTotal}${findOccurrenceCount > findHitTotal ? ` (${findOccurrenceCount}处)` : ""}`
														: findOccurrenceCount > 0
															? `${findOccurrenceCount} 处匹配`
															: "无匹配"}
												</span>
											)}
											<button type="button" className="cc-mini-btn" onClick={() => jumpFindMatch(-1)}>上一个</button>
											<button type="button" className="cc-mini-btn" onClick={() => jumpFindMatch(1)}>下一个</button>
											<button type="button" className="cc-mini-btn" aria-label="关闭会话查找" onClick={closeFind}>关闭</button>
										</div>
									)}
								</SurfacePresence>
								<div
									className="cl-scroll"
									data-empty={!hasTranscript}
									ref={bindScroll}
									onWheelCapture={(event) => cancelReturnToLatest(event.currentTarget)}
									onTouchStartCapture={(event) => cancelReturnToLatest(event.currentTarget)}
									onPointerDown={(event) => {
										if (event.target === event.currentTarget) cancelReturnToLatest(event.currentTarget);
									}}
									onKeyDownCapture={(event) => {
										if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) {
											cancelReturnToLatest(event.currentTarget);
										}
									}}
									onScrollEnd={(event) => {
										if (returningToLatest.current === event.currentTarget) finishReturnToLatest(event.currentTarget);
										else if (hasTranscript && snapshot.active) {
											app.reading.remember(snapshot.active.id, event.currentTarget, stickToEnd.current);
										}
									}}
									onScroll={(event) => {
										const element = event.currentTarget;
										if (!hasTranscript || returningToLatest.current === element || springPursuingRef.current) return;
										stickToEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
										const far = element.scrollHeight - element.scrollTop - element.clientHeight > 240;
										if (far !== showJump) setShowJump(far);
										const id = snapshot.active?.id;
										if (id) app.reading.remember(id, element, stickToEnd.current);
									}}
								>
									{history.messages.length ? (
										<TranscriptView
											key={snapshot.active?.id ?? "transcript"}
											transcript={history}
											todoHistory={todoHistory}
											backgroundMonitors={activeShellRecords}
											tasks={tasksList}
											externalTasks={externalTasksList}
											taskProgressMap={taskProgressMap}
											workflows={workflows}
							ultracodeTurns={snapshot.active?.ultracodeTurns}
											onOpenTask={openSubagent}
											onStopWorkflow={(id) => void api.workflow.stop(id).catch(app.fail)}
											onResumeWorkflow={(id) => void api.workflow.resume(id).catch(app.fail)}
											onBackgroundTask={(id) => void backgroundSubagent(id)}
											onStopTask={(id, kind) => void stopSubagent(id, kind)}
											onOpenFile={(path, line, origin) => {
												const target = origin === "link" && workspaceLineTarget(snapshot.active?.project, path, line);
												if (target) openQuickWorkspaceFile(target.path, target.line);
												else openInEditor(path, line);
											}}
											entryIds={entryIds}
											assistantEntryIds={assistantData?.ids}
											retryUsage={assistantData?.retryUsage}
											onContinueDraft={!blocked && !app.draftLoading ? continueDraft : undefined}
											werewolfReviews={werewolfEnabled ? werewolf?.reviews : undefined}
											onReplayWerewolf={activeConversationId && api.werewolf?.replay ? (reviewId, claimId) => api.werewolf.replay(activeConversationId, reviewId, claimId) : undefined}
											onConfrontWerewolf={confrontWerewolfPrompt}
											onDisputeWerewolf={setDisputed}
											onJumpWerewolf={jumpToWerewolf}
											openWerewolfId={activeWerewolfReportId}
											onOpenWerewolfChange={setActiveWerewolfReportId}
											checkpointIds={checkpointIds}
											approvalTool={approvalTool}
											rows={transcriptIndex}
											navigation={{
												target: currentJump?.target,
												query: findOpen ? findQuery : undefined,
												onSeen: markAnswerSeen,
												onLocateReview: currentJump?.onLocateReview,
											}}
											onRewindPrompt={(checkpointId) => openCheckpoint(checkpointId)}
											onForkPrompt={(entryId) => {
												const conversationId = snapshot.active?.id;
												if (conversationId) switchTo(async () => (await api.sessions.fork({ conversationId, entryId, activate: true })).snapshot);
											}}
											onEditPrompt={(entryId) => {
												if (blocked) {
													app.setNotice("请等待当前回复结束后再编辑重发。");
													return;
												}
												const conversationId = snapshot.active?.id;
												if (!conversationId) return;
												let restored: ComposerDraft | undefined;
												void app.switchTo(async () => {
													const res = await api.sessions.navigate({ conversationId, targetId: entryId });
													if (res.cancelled) return null;
													restored = res.editorDraft;
													return res.snapshot;
												}, () => {
													if (!restored) return;
													app.replaceDraft(conversationId, restored);
													requestAnimationFrame(() => composerInputRef.current?.focus());
												});
											}}
											onRerunCheck={rerunInTerminal}
											onOpenPreview={openTranscriptPreview}
										/>
									) : (
										<div className="cl-empty">
											<div className="cc-empty-hero">
												{isGrail ? <GrailEmblem /> : <WelcomeArt />}
												<h1>
													{snapshot.active
														? !snapshot.models.length
															? "连接模型，开始第一个任务"
															: "今天想做什么？"
														: snapshot.models.length ? "选择工作目录开始" : "连接模型并选择项目"}
												</h1>
											</div>
											{(!snapshot.active || !snapshot.models.length) && (
												<div className="cc-onboard-steps" role="region" aria-label="快速开始步骤">
													<div className={`cc-onboard-step ${snapshot.models.length > 0 ? "done" : "current"}`}>
														<span className="cc-onboard-num">{snapshot.models.length > 0 ? <Check size={13} /> : "1"}</span>
														<div className="cc-onboard-copy">
															<strong>连接 AI 模型服务</strong>
															<small>
																{snapshot.models.length > 0
																	? `已就绪 · ${snapshot.state?.model?.name || snapshot.models[0]?.name || snapshot.models[0]?.id}`
																	: "支持 OpenAI、Anthropic、DeepSeek 等服务及兼容接口"}
															</small>
														</div>
														{snapshot.models.length === 0 && (
															<button
																type="button"
																className="primary-button cc-connect-first"
																onClick={() => {
																	setConnecting(true);
																	setSettings(true);
																}}
															>
																连接模型
															</button>
														)}
													</div>
													<div className={`cc-onboard-step ${snapshot.active ? "done" : snapshot.models.length > 0 ? "current" : ""}`}>
														<span className="cc-onboard-num">{snapshot.active ? <Check size={13} /> : "2"}</span>
														<div className="cc-onboard-copy">
															<strong>打开本地项目文件夹</strong>
															<small>
																{snapshot.active && project
																	? `已打开 · ${project.name}`
																	: "选择 Pi 读取代码和记录改动的工作目录"}
															</small>
														</div>
														{!snapshot.active && (
															<button type="button" className={`${snapshot.models.length ? "primary" : "secondary"}-button cc-empty-cta`} onClick={openWorkspace}>
																<FolderOpen size={14} />
																<span>打开项目文件夹</span>
															</button>
														)}
													</div>
												</div>
											)}
										</div>
									)}
									{app.requests[0] && (
									<div className="cc-active-request" ref={bindApproval}>
										{app.requests[0].id === deferredApproval ? (
											<button type="button" className="secondary-button" onClick={openParentApproval}>继续处理审批</button>
										) : (
											<PermissionDialog inline manageRules={() => setControlsTab("permissions")} key={app.requests[0].id} request={app.requests[0]}
												conversationId={snapshot.active?.id} project={snapshot.active?.project}
												respond={app.respond} defer={() => setDeferredApproval(app.requests[0]?.id)} fail={app.fail} />
										)}
									</div>
								)}
									{!running && currentEntryId && lastCheckpoint && lastCheckpoint.changes.length > 0 && (
										<section className="cc-completion-card" data-reviewing={reviewing} aria-label="本轮结果">
											<div><strong>{checkpointTitle(lastCheckpoint, activePhase)}</strong>
												<small>{checkpointSummary(lastCheckpoint)}</small></div>
											<div className="cc-completion-actions">
												<button type="button" className="secondary-button" onClick={() => openCheckpoint(lastCheckpoint.id)}><History size={14} />{lastCheckpoint.status === "restored" ? "查看恢复记录" : "查看回滚选项"}</button>
												{!reviewing && lastCheckpoint.status !== "restored" && <button type="button" className="primary-button" onClick={() => setPane("changes")}><GitCompareArrows size={15} />{lastCheckpoint.status === "partially-restored" ? "查看原始差异" : "审查本轮改动"}</button>}
											</div>
										</section>
									)}
									{liveShells.length > 0 && (
										<section className="cc-turn-jobs" aria-label="本轮本机后台命令">
											<div><strong>{liveShells.length} 条本机后台命令正在运行</strong>
												<small title={liveShells.map(shell => shell.description).join(" · ")}>
													{liveShells[0].progress ? `进度 ${liveShells[0].progress.completed}/${liveShells[0].progress.total}`
														: liveShells[0].lastOutputAt ? `输出 ${liveShells[0].eventCount} 行` : "等待首次输出"}
													{" · "}{liveShells[0].description}
												</small></div>
											<div className="cc-completion-actions">
												<button type="button" className="secondary-button" onClick={openTaskManager}>查看后台任务</button>
												{!running && turn && liveTurnShells.length > 0 && <button type="button" className="secondary-button" disabled={stoppingRunId === turn.id}
													onClick={() => void stopTurn()}>停止本轮后台命令</button>}
											</div>
										</section>
									)}
									{waitingForInput
										? hiddenApproval === requestId && <JumpLatestButton running={running} approval onClick={openParentApproval} />
										: showJump && <JumpLatestButton running={running} hasUnread={Boolean(activeConversationId && app.reading.unread(activeConversationId))} onClick={jumpToLatest} />}
								</div>
						<div ref={composerDockRef} className="cc-composer-dock-stack">
						<SurfacePresence show={Boolean(snapshot.state?.pendingMessageCount)} direction="up" group="queue">
							{(queueRef) => (
								<div ref={queueRef} className="cc-queue" role="region" aria-label="排队的指令">
									<div className="cc-queue-head">
										<span>
											{pausedCount
												? `${pausedCount} 条已暂停，需撤回后发送`
												: `${snapshot.state?.pendingMessageCount ?? 0} 条待发送指令`}
										</span>
										<span className="cc-queue-actions">
											<button type="button" className="cc-mini-btn" disabled={Boolean(queueActionId)} onClick={() => void actOnQueue("withdraw")}>
												撤回到输入框
											</button>
											{running && !pausedCount && (
												<button type="button" className="cc-mini-btn primary" title="中止现在的任务并发送所有排队指令" disabled={Boolean(queueActionId)} onClick={() => void actOnQueue("send")}>
													停止并发送队列
												</button>
											)}
										</span>
									</div>
									<QueuedInstructions busy={Boolean(queueActionId)} apply={actOnQueue}
										groups={snapshot.queuedPromptGroups ?? { steering: snapshot.queuedMessages ?? [], followUp: [] }} />
								</div>
							)}
						</SurfacePresence>
						{latestTodos.length > 0 && !latestTodos.every((t) => t.status === "completed") && (() => {
							const doneCount = latestTodos.filter((t) => t.status === "completed").length;
							const activeTodo = pinnedTodoState.activeTodo;
							const activeTiming = activeTodo ? computeTodoTiming(activeTodo, todoClock, pinnedTodoState.live) : undefined;
							const pct = Math.min(100, Math.max(0, Math.round((doneCount / latestTodos.length) * 100)));
							return (
							<div className="cc-pinned-todos">
								<div className="cc-pinned-todos-progress" aria-hidden="true">
									<div className="cc-pinned-todos-progress-fill" style={{ width: `${pct}%` }} />
								</div>
								<div className="cc-pinned-todos-bar">
									<button type="button" className="cc-pinned-todos-head" aria-expanded={todoExpanded} onClick={() => setTodoExpanded((v) => !v)}>
										<span className="cc-pinned-todos-title">
											<span>
												任务进度 ({doneCount}/{latestTodos.length})
												{activeTodo ? ` · ${todoLabel(activeTodo, pinnedTodoState.live)}` : ""}
											</span>
											{activeTiming?.label && (
												<span className={`cc-eta-pill ${activeTiming.overdue ? "overdue" : ""}`}>
													{activeTiming.label}
												</span>
											)}
											{checklistEta?.summaryLabel && checklistEta.summaryLabel !== activeTiming?.label && (
												<span className={`cc-eta-pill ${checklistEta.anyOverdue ? "overdue" : ""}`}>
													{checklistEta.summaryLabel}
												</span>
											)}
										</span>
										<span className="cc-pinned-todos-toggle">{todoExpanded ? "收起" : "展开"}</span>
									</button>
									{!running && (
										<button
											type="button"
											className="cc-pinned-todos-dismiss"
											title={pinnedTodoState.useShared ? "将全部共享任务标为完成并收起" : "仅在本机隐藏，清单更新后重新显示"}
											disabled={completingBoard}
											onClick={dismissChecklist}
										>
											{pinnedTodoState.useShared ? "完成并收起" : "隐藏此清单"}
										</button>
									)}
								</div>
								<SmoothCollapse open={todoExpanded}>
									<TodoChecklist items={latestTodos} running={pinnedTodoState.live} now={todoClock} />
								</SmoothCollapse>
							</div>
							);
						})()}
						<SurfacePresence show={showPlanApproval} direction="up" group="plan-bar">
							{(planBarRef) => (
							<section ref={planBarRef} className="cc-plan-bar" role="region" aria-label="计划审批">
								<div className="cc-plan-bar-top">
									<strong>{planReady ? "计划待批准" : "计划草稿"}</strong>
									<div className="cc-plan-bar-actions">
										<button type="button" className="cc-mini-btn" disabled={planApplying} onClick={() => setPlanEditorOpen((previous) => !previous)}>
											{planEditorOpen ? "收起计划正文" : planState?.exists ? "查看/编辑计划" : "编写计划正文"}
										</button>
										{planReady ? <>
											<button type="button" className="primary-button" disabled={planApplying} onClick={() => void approvePlanAndExecute("acceptEdits")}>
												{planApplying ? "正在准备执行…" : "批准计划 · 接受编辑"}
											</button>
											<button type="button" className="secondary-button" disabled={planApplying} onClick={() => void approvePlanAndExecute("ask")}>批准计划 · 逐项确认</button>
										</> : planEditorOpen && planDraft.trim() && (
											<button type="button" className="secondary-button" onClick={() => setManualPlan(true)}>使用这份计划</button>
										)}
										<button type="button" className="cc-mini-btn" disabled={planApplying} onClick={() => void togglePlanMode()}>退出 Plan</button>
									</div>
								</div>
								{planState?.exists === false && !planEditorOpen && <p className="subtle-note">等待 Pi 提交计划。也可以手动编写计划正文。</p>}
								<SmoothCollapse open={planEditorOpen}>
									<textarea className="cc-plan-editor" rows={6} aria-label="编辑计划内容"
										placeholder="审查或补充实施步骤" value={planDraft} disabled={planApplying || !planState}
										onChange={(event) => { planDraftEdited.current = true; setPlanDraft(event.target.value); }} />
								</SmoothCollapse>
								{planError && <div role="alert" className="cc-plan-error">
									{planError}
									<button type="button" className="cc-mini-btn" onClick={async () => {
										if (planDraftEdited.current && !await confirm({
											title: "重新读取计划",
											message: "磁盘上的计划会替换编辑框中的草稿。",
											confirmLabel: "重新读取",
										})) return;
										const active = await api.snapshot().catch((error) => { setPlanError(String(error)); return undefined; });
										if (!active || active.active?.id !== snapshot.active?.id) return;
										void api.readPlan(snapshot.active?.id).then((current) => {
											planDraftEdited.current = false;
											setPlanState(current);
											setPlanDraft(current.content);
											setManualPlan(false);
											setPlanError("");
										}).catch((error) => setPlanError(String(error)));
									}}>重新读取计划</button>
								</div>}
							</section>
							)}
						</SurfacePresence>
						<SurfacePresence show={heldCount > 0} direction="up" group="held-results">
							{(heldRef) => (
							<div ref={heldRef} className="cc-plan-bar cc-held-results" role="region" aria-label="待交付的子 Agent 结果">
								<div className="cc-plan-bar-top">
									<span>{heldCount} 条子 Agent 结果待交付：主会话未运行时完成的结果会随下一条消息一起交给 Pi。</span>
									<div className="cc-plan-bar-actions">
										<button type="button" className="primary-button" disabled={delivering} onClick={() => void deliverHeldResults()}>
											立即交付
										</button>
									</div>
								</div>
							</div>
							)}
						</SurfacePresence>
						{workflows
							.filter((wf) => wf.pendingApproval)
							.map((wf) => {
								const req = wf.pendingApproval!;
								const phases = plannedPhases(wf.script);
								const limits = [
									wf.budget.maxAgents !== undefined ? `最多 ${wf.budget.maxAgents} 个 Agent` : "",
									wf.budget.maxCost !== undefined ? `上限 $${wf.budget.maxCost}` : "",
								].filter(Boolean).join(" · ");
								return (
									<div key={req.id} className="cc-plan-bar" role="region" aria-label="工作流执行审批">
										<div className="cc-plan-bar-row">
											<span className="cc-wf-approval">
												<strong>{req.title}</strong>
												{limits && <small>{limits}</small>}
												{phases.length > 0 && (
													<small>
														计划阶段：{phases.map((name, index) => `${index + 1}. ${name}`).join("　")}
													</small>
												)}
												{req.kind === "agent_step" && <small>{req.detail.slice(0, 160)}</small>}
												<details>
													<summary>查看脚本</summary>
													{/* Approval covers the whole script, so show all of it; the box scrolls. */}
													<pre>{wf.script}</pre>
												</details>
											</span>
											<div className="cc-plan-bar-actions">
												<button
													type="button"
													className="primary-button"
													onClick={() => void api.workflow.respond(wf.id, req.id, "once").catch(app.fail)}
												>
													允许一次 (Once)
												</button>
												<button
													type="button"
													className="secondary-button"
													onClick={() => void api.workflow.respond(wf.id, req.id, "always").catch(app.fail)}
												>
													始终允许 (Always)
												</button>
												<button
													type="button"
													className="cc-mini-btn danger"
													onClick={() => void api.workflow.respond(wf.id, req.id, "deny").catch(app.fail)}
												>
													拒绝 (Deny)
												</button>
											</div>
										</div>
									</div>
								);
							})}
						{externalApprovalTask && externalApproval && !tasksOpen && (
							<ExternalApprovalCard key={externalApproval.id} task={externalApprovalTask}
								request={externalApproval} fail={app.fail}
								onRespond={(response) => api.externalAgents.respond(externalApprovalTask.id, externalApproval.id, response)} />
						)}
						{(!app.requests[0] || app.requests[0].id === deferredApproval) && snapshot.active && childApprovals.length > 0 && (
							<SubagentApprovals
								key={`child-approvals:${snapshot.active.id}`}
								approvals={childApprovals}
								rootConversationId={snapshot.active.id}
								project={snapshot.active.project}
								onRespond={respondToChild}
								fail={app.fail}
							/>
						)}
						<SubagentPanel
							ref={subagentPanelRef}
							parentConversationId={snapshot.active?.id}
							tasks={tasksList}
							externalTasks={externalTasksList}
							progressMap={taskProgressMap}
							onOpenTask={(row) => {
								if (row.kind === "pi") setFocusedSubagentTaskId(row.id);
								else {
									setTaskInitialId(row.id);
									setTasksOpen(true);
								}
							}}
							onStopTask={(row) => void stopSubagent(row.id, row.kind)}
							onBackgroundTask={(id) => void backgroundSubagent(id)}
							onOpenTasksDrawer={() => {
								setTaskInitialId(undefined);
								setTasksOpen(true);
							}}
							onReturnToComposer={() => composerInputRef.current?.focus()}
						/>
						{secondaryStatus && (
							<AnimatedDetails
								className="cc-conversation-status"
								open={conversationStatusOpen}
								onToggleOpen={setConversationStatusOpen}
								summary={
									<>
										会话动态 <span>{secondaryStatus}</span>
									</>
								}
							>
								<div className="cc-conversation-status-body">
									{btwState && (
										<div className="cc-btw-card" role="region" aria-label="侧问结果">
											<div className="cc-btw-head">
												<strong>/btw {btwState.request.question}</strong>
												<button type="button" className="cc-mini-btn" onClick={() => dispatchBtw({ type: "close", request: btwState.request })}>关闭</button>
											</div>
											{btwState.loading ? (
												<p className="subtle-note cc-shimmer-text">正在独立思考…</p>
											) : btwState.error ? (
												<p className="live-error" role="alert">{btwState.error}</p>
											) : (
												<div className="cc-btw-body">
													{btwState.answer && <p>{btwState.answer}</p>}
													{btwState.notice && <p className="cc-btw-notice" role="status">{btwState.notice}</p>}
													{btwState.model && <small className="subtle-note">模型 {btwState.model} · 未写入主会话</small>}
												</div>
											)}
										</div>
									)}
									{snapshot.active?.goal?.active && (
										<div className="cc-goal-banner" role="status">
											<span>
												<strong>目标模式</strong>（{snapshot.active.goal.turnsUsed}/{snapshot.active.goal.maxTurns} 轮
												{goalCostLabel(snapshot.active.goal) && ` · ${goalCostLabel(snapshot.active.goal)}`}） ·
												{snapshot.active.goal.objective}
											</span>
											<button
												type="button"
												className="cc-mini-btn"
												onClick={() => {
													if (!snapshot.active) return;
													void app.switchTo(async () => {
														const next = await api.stopGoal(snapshot.active!.id);
														app.setNotice("已停止目标模式。");
														return next;
													});
												}}
											>
												停止目标
											</button>
										</div>
									)}
								</div>
							</AnimatedDetails>
						)}
							{showGrailStatus && (
							<div className="cc-grail-bar" role="region" aria-label={grailText.report}>
								{grail?.running ? (
									<span className="cc-grail-running" role="status">
										<ThreeBodyLoader size={24} paused={running || waitingForInput || Boolean(snapshot.retryWait)} />
										{grailText.running} · {grailText.steps[grail.running.step]}
									</span>
								) : (
									<button
										type="button"
										className="cc-mini-btn cc-grail-start"
										disabled={!grail?.hasDiff || blocked}
										title={blocked ? "请等待当前任务结束后再发起鉴定。" : grail?.readinessReason ?? "独立鉴定本次需求的全部改动，可能在隔离副本复测旧实现并产生模型费用。"}
										onClick={startGrail}
									>
										{grailText.start}
									</button>
								)}
								{!grail?.running && grail?.readiness === "needs-trust" && snapshot.trust &&
									<button type="button" className="cc-mini-btn" onClick={() => setTrustOpen(true)}>项目信任</button>}
								{!grail?.running && grail?.readiness === "snapshot-error" && !blocked &&
									<button type="button" className="cc-mini-btn" onClick={sealGrail}>{grailText.seal}</button>}
								{!grail?.running && !blocked && grail?.hasDiff && !grail.readinessReason && <small className="subtle-note">可选 · 可能产生模型费用</small>}
								{!grail?.running && !blocked && grail?.readinessReason && <small className="subtle-note">{grail.readinessReason}</small>}
								{grail?.running && (
									<button type="button" className="cc-mini-btn" onClick={cancelGrail}>
										取消
									</button>
								)}
								<span className="cc-grail-badges">
									{latestGrailVerdict && !grail?.stale && !grail?.running && <>
										<small>上次鉴定</small>
										<GrailBadge verdict={latestGrailVerdict} wording={grailText} onOpen={() => setGrailReportId(latestGrailVerdict.id)} />
									</>}
									{grail?.stale && <small>代码已更新，建议复评</small>}
									{historicalGrail && <button type="button" className="cc-mini-btn" onClick={() => setGrailReportId(historicalGrail.id)}>
										{isGrail ? "愿望簿" : "鉴定历史"} · {grail?.verdicts.length}
									</button>}
								</span>
							</div>
						)}
						{snapshot.active && <LiveComposer
							subscriptionAccount={sidebarVisible ? undefined : subscriptionAccount}
							key={snapshot.active.id}
							snapshot={snapshot}
							activeProject={project}
							draft={app.draft}
							messages={history.messages}
							attachments={app.attachments}
							updateAttachments={(update) => { if (snapshot.active) app.updateAttachments(snapshot.active.id, update); }}
							setDraft={app.setDraft}
							running={running}
							changing={changing || bashBusy || planApplying || app.draftLoading || queueActionId === snapshot.active?.id && queueActionId !== undefined}
							send={app.send}
							stop={() => void stopTurn()}
							stopping={Boolean(stoppingRunId && stoppingRunId === turn?.id)}
							command={app.command}
							setPermission={(permission) => void (permission === "plan" && !inPlanMode ? togglePlanMode() : savePermission(permission))}
							setCodingTier={(tier) => void saveCodingTier(tier)}
							onSelectProject={selectWorkspace}
							onOpenProject={openWorkspace}
							sandboxStatus={sandboxStatus}
							sandboxOpen={sandboxOpen}
							setSandboxOpen={setSandboxOpen}
							onUpdateSandbox={saveSandbox}
							openSettings={() => { setConnecting(!snapshot.models.length); setSettings(true); }}
							onBuiltinSlash={handleBuiltinSlash}
							welcome={welcome}
							onCompactInstructions={(customInstructions) => void app.command({ type: "compact", customInstructions })}
							onBtw={(q) => void runBtw(q)}
							onLoop={(args) => void runLoop(args)}
							onFocusSubagentPanel={() => subagentPanelRef.current?.focusFirst() ?? false}
							inputRef={composerInputRef}
							gitBranch={gitSummary?.isGit && gitSummary.branch ? gitSummary.branch : undefined}
							usage={usage}
							backgroundWork={(() => {
								const work = backgroundWork(tasksList, externalTasksList, snapshot.active?.id);
								return { ...work, shells: activeShellRecords.filter((shell) => shell.status === "running").length };
							})()}
							onOpenBackgroundWork={() => { setTaskInitialId(undefined); setTasksOpen(true); }}
							waitingForInput={waitingForInput}
							dockStatus={(() => {
								// The inline decision (or its resume button) owns the pending state.
								if (waitingForInput) return;
								const doneTodos = latestTodos.filter((t) => t.status === "completed").length;
								const activeTodo = pinnedTodoState.activeTodo;
								const activeChildren = taskList.filter(
									(t) => t.parentConversationId === snapshot.active?.id && (t.status === "running" || t.status === "queued"),
								).length;
								const childSuffix = activeChildren > 0 ? `${activeChildren} 个子任务运行中` : undefined;
									if (running && activePhase === "compacting") {
										return { active: true, label: runLabels.compacting, detail: childSuffix };
									}
								if (!running && !activeChildren) {
									if (!snapshot.models.length || (snapshot.active && !snapshot.state?.model))
										return { active: false, label: "草稿可编辑，连接模型后可发送" };
									if (!snapshot.active) return { active: false, label: "选择项目后可发送" };
								}
								const subscriptionStart = running && !snapshot.retryWait ? subscriptionWaitStart(history, activePhase) : undefined;
								if (activeTodo && pinnedTodoState.live) {
									return {
										active: running || activeChildren > 0,
										stepBadge: `步骤 ${Math.min(doneTodos + 1, latestTodos.length)}/${latestTodos.length}`,
										label: todoLabel(activeTodo),
										output: liveOutput(history),
										subscriptionId: history.subscription?.id,
										runStartedAt: history.runStartedAt,
										subscriptionStart,
										subscriptionStage: history.subscription?.stage,
										subscriptionElapsedMs: history.subscription?.elapsedMs,
										subscriptionProgress: history.subscription?.progress,
										detail: childSuffix,
									};
								}
								if (running) {
									return {
										active: true,
										label: activePhase && activePhase !== "completed" ? runLabels[activePhase] : "正在处理任务",
										output: liveOutput(history),
										subscriptionId: history.subscription?.id,
										runStartedAt: history.runStartedAt,
										subscriptionStart,
										subscriptionStage: history.subscription?.stage,
										subscriptionElapsedMs: history.subscription?.elapsedMs,
										subscriptionProgress: history.subscription?.progress,
										detail: childSuffix,
									};
								}
								if (activeChildren > 0) {
									return {
										active: true,
										label: `${activeChildren} 个子任务运行中`,
									};
								}
								return ready ? undefined : { active: false, label: "引擎连接中…" };
							})()}
							fail={app.fail}
						/>}
						{welcome && werewolfEnabled && werewolf?.enabled && (
							<div className="cc-review-disclosure">
								<MoonWatchIcon size={15} />
								<span>自动核验可能额外调用模型</span>
								{reviewModel && <code title={reviewModel}>{reviewModel}</code>}
								<button type="button" disabled={togglingWerewolf} onClick={changeWerewolf}>关闭自动核验</button>
							</div>
						)}
						</div>
							</>
						)}
					</div>
					<Presence
						show={terminalOpen}
						className="cc-terminal-track"
						style={sideTerminal
							? { "--terminal-width": terminalSize + "px" } as CSSProperties
							: terminalHeight > 0 ? { "--terminal-height": Math.min(Math.max(160, viewportHeight - 200), terminalHeight) + "px" } as CSSProperties
							: undefined}
					>
						{terminalOpen && <TerminalDivider side={sideTerminal} max={sideTerminal ? maxTerminalWidth : Math.max(160, viewportHeight - 200)}
							setSize={sideTerminal ? setTerminalWidth : setTerminalHeight} />}
						<ErrorBoundary variant="panel" label="终端面板" resetKey={snapshot.active?.id}>
						<TerminalPanel
							key={snapshot.active?.id}
							focusId={focusedTerminal?.conversationId === snapshot.active?.id ? focusedTerminal?.terminalId : undefined}
							conversationId={snapshot.active?.id}
							project={snapshot.active?.project}
							ready={ready}
							blocked={blocked}
							readOnly={activePermMode === "read" || activePermMode === "plan"}
							bashBusy={bashBusy}
							bashOutput={app.terminal}
							prefill={rerun?.conversationId === snapshot.active?.id ? rerun : undefined}
							onRunBash={(cmd) => app.bash(cmd)}
							onAbortBash={() => void app.command({ type: "abort_bash" })}
							onOpenPreview={openTranscriptPreview}
							onClose={() => { setRerun(undefined); setTerminalOpen(false); }}
							fail={app.fail}
						/>
						</ErrorBoundary>
					</Presence>
				</div>
			</main>
			{contextRail && (
				<ContextRail
					changes={gitSummary?.isGit ? gitSummary.changes : undefined}
					projectName={project?.name}
					branch={gitSummary?.isGit ? gitSummary.branch : undefined}
					contextPercent={snapshot.stats?.contextUsage?.percent ?? undefined}
					runStartedAt={history.runStartedAt}
					running={running}
					onOpenChanges={() => setPane("changes")}
				/>
			)}
			<Presence show={inspectorOpen} className="cc-inspector-track">
				{pane ? (
					<ErrorBoundary variant="panel" label="工作区面板" resetKey={`${snapshot.active?.id ?? ""}:${pane}`}>
					<WorkspacePanel
						key={snapshot.active?.id}
						pane={pane}
						conversationId={snapshot.active?.id}
						checkpointId={lastCheckpoint?.id}
						hasModel={snapshot.models.length > 0}
						openFileRequest={workspaceFileReq}
						consumeOpenFileRequest={consumeWorkspaceFileRequest}
						focusReview={focusReview}
						onToggleReviewFocus={toggleReviewFocus}
						onOpenCheckpoint={openCheckpoint}
						onSendReview={async (message) => {
							const id = snapshot.active?.id;
							if (!id) throw new Error("请先打开会话。");
							await api.command({ type: "prompt", message, ...(running ? { streamingBehavior: "followUp" as const } : {}) }, id);
							await app.refresh();
						}}
						setPane={setPane}
						close={() => setPane(null)}
						revision={app.revision}
						project={snapshot.active?.project}
						readOnly={activePermMode === "read" || activePermMode === "plan"}
						onOpenInEditor={openInEditor}
						onReferenceFile={(filePath) => {
							const ref = formatFileReference(filePath);
							const already = fileReferences(app.draft).some((reference) => reference.path === filePath);
							if (!already) {
								const prefix = app.draft && !app.draft.endsWith(" ") && !app.draft.endsWith("\n") ? `${app.draft} ` : app.draft;
								app.setDraft(`${prefix}${ref} `);
							}
							requestAnimationFrame(() => {
								const input = composerInputRef.current;
								if (!input) return;
								input.focus();
								input.setSelectionRange(input.value.length, input.value.length);
							});
						}}
						onWorkspaceMutated={() => {
							loadGrail(activeConversationRef.current);
							void app.refresh();
						}}
						onNotice={(msg) => app.setNotice(msg)}
					/>
					</ErrorBoundary>
				) : previewUrl ? (
					<ErrorBoundary variant="panel" label="本地预览面板" resetKey={previewUrl}>
					<PreviewPanel
						key={snapshot.active?.id}
						url={previewUrl}
						onNavigate={setPreviewUrl}
						onReport={(report) => app.setDraft([app.draft, report].filter(Boolean).join("\n\n"))}
						close={() => setPreviewUrl(null)}
					/>
					</ErrorBoundary>
				) : null}
			</Presence>
			{trustOpen && snapshot.trust && (
				<ProjectTrustDialog
					trust={snapshot.trust}
					busy={trustBusy || blocked}
					close={() => setTrustOpen(false)}
					decide={(decision) => void decideTrust(decision)}
				/>
			)}
			{agentsOpen && (
				<AgentsDialog
					project={snapshot.active?.project}
					close={() => setAgentsOpen(false)}
					onNotice={(message) => app.setNotice(message)}
					fail={app.fail}
				/>
			)}
			{mcpOpen && (
				<McpDialog
					onOAuth={snapshot.active && activePermMode !== "read" && activePermMode !== "plan" ? async (name) => {
						const id = snapshot.active!.id;
						const terminal = await api.terminals.mcpOAuth(id, name);
						setFocusedTerminal({ conversationId: id, terminalId: terminal.id });
						setMcpOpen(false);
						setSettings(false);
						setTerminalOpen(true);
					} : undefined}
					project={snapshot.active?.project}
					close={() => setMcpOpen(false)}
					onNotice={(message) => app.setNotice(message)}
					onChanged={() => void app.refresh()}
					fail={app.fail}
				/>
			)}
			{settings && (
				<SettingsDialog
					settings={snapshot.settings}
					presets={snapshot.providerPresets}
					models={snapshot.models}
					modelUsage={snapshot.modelUsage}
					sessionModel={snapshot.state?.model ? { provider: snapshot.state.model.provider, id: snapshot.state.model.id } : undefined}
					busy={blocked}
					connectionOnly={connecting}
					close={() => { setSettings(false); setConnecting(false); }}
					onSaved={() => {
						setFlash(connecting ? "模型已连接" : "设置已保存");
						if (connecting) requestAnimationFrame(() => composerInputRef.current?.focus());
					}}
					onOpenHub={(target) => {
						if (target === "tools" || target === "permissions" || target === "hooks" || target === "skills") setControlsTab(target);
						else if (target === "mcp") setMcpOpen(true);
						else if (target === "agents") setAgentsOpen(true);
						else if (target === "memory") setMemoryTab("memory");
					}}
					apply={app.apply}
					fail={app.fail}
				/>
			)}
			{searching && (() => {
				const needle = query.trim().toLowerCase();
				const exactContent = needle.length >= 2 && contentSearch?.query === needle ? contentSearch : undefined;
				const searchingContent = needle.length >= 2 && Boolean(api.searchConversations) && !exactContent;
				const results = snapshot.conversations.filter((session) =>
					session.kind !== "subagent" && (
						!needle ||
						`${session.title} ${projectName(snapshot, session.project)}`.toLowerCase().includes(needle) ||
						Boolean(exactContent?.snippets[session.id])
					),
				);
				const current = Math.min(searchIndex, Math.max(results.length - 1, 0));
				const open = (id: string) => switchTo(() => api.selectConversation(id));
				return (
					<Modal title="搜索会话与历史记录" close={() => setSearching(false)}>
						<div className="simple-dialog">
							<div className="search-dialog-input">
								<Search size={17} />
								<input
									autoFocus data-autofocus
									role="combobox"
									aria-expanded="true"
									aria-controls="cc-search-results"
									aria-activedescendant={results[current] ? `cc-search-${results[current].id}` : undefined}
									aria-label="搜索会话标题或项目"
									value={query}
									onChange={(event) => {
										setQuery(event.target.value);
										setSearchIndex(0);
									}}
									onKeyDown={(event) => {
										if (event.nativeEvent.isComposing) return;
										if (event.key === "ArrowDown" || event.key === "ArrowUp") {
											event.preventDefault();
											if (!results.length) return;
											const next = (current + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
											setSearchIndex(next);
											document.getElementById(`cc-search-${results[next].id}`)?.scrollIntoView({ block: "nearest" });
										} else if (event.key === "Enter" && results[current] && !changing) {
											event.preventDefault();
											open(results[current].id);
										}
									}}
									placeholder="搜索会话标题、项目或历史对话内容…"
								/>
							</div>
							<SlidingTabList variant="list" className="search-results" id="cc-search-results" role="listbox" aria-label="搜索结果">
								{results.length === 0 && (
									<p className="cc-search-empty">
										{needle.length >= 2 && searchingContent ? "正在检索历史对话内容…" : "没有匹配的会话或对话内容"}
									</p>
								)}
								{results.map((session, index) => {
									const snippet = exactContent?.snippets[session.id];
									return (
										<button
											id={`cc-search-${session.id}`}
											role="option"
											aria-selected={index === current}
											aria-current={session.id === snapshot.active?.id ? "true" : undefined}
											className={index === current ? "active" : undefined}
											disabled={changing}
											key={session.id}
											tabIndex={-1}
											onMouseEnter={() => setSearchIndex(index)}
											onClick={() => open(session.id)}
										>
											<div className="cc-palette-row-main">
												<span className="cc-palette-icon" aria-hidden="true"><MessageSquare size={14} /></span>
												<div className="cc-palette-result-text">
													<strong>{highlightMatch(session.title, needle)}</strong>
													<span title={session.project}>{highlightMatch(projectName(snapshot, session.project), needle)}</span>
													{snippet && <small className="cc-search-snippet">{highlightMatch(snippet, needle)}</small>}
												</div>
											</div>
											{session.id === snapshot.active?.id && <em className="cc-search-current">当前</em>}
										</button>
									);
								})}
							</SlidingTabList>
							{exactContent?.partial && <p className="subtle-note cc-search-empty" role="status">部分历史内容超出检索范围或暂时不可读。</p>}
							<div className="cc-palette-foot" aria-hidden="true">
								<span><kbd>↑↓</kbd> 选择</span>
								<span><kbd>↵</kbd> 切换会话</span>
								<span><kbd>Esc</kbd> 关闭</span>
							</div>
						</div>
					</Modal>
				);
			})()}
			{convMenu && (() => {
				const target = snapshot.conversations.find((item) => item.id === convMenu.id);
				if (!target) return null;
				const closeMenu = (focusRow = true) => {
					const opener = conversationMenuOpener.current;
					conversationMenuOpener.current = null;
					setConvMenu(null);
					if (focusRow) {
						requestAnimationFrame(() => {
							const fallback = document.querySelector<HTMLElement>(`[data-conv-id="${CSS.escape(target.id)}"]`);
							(opener?.isConnected ? opener : fallback)?.focus({ preventScroll: true });
						});
					}
				};
				const busyHere = app.activity[target.id] === "running" || app.activity[target.id] === "approval";
				return (
					<div
						className="cc-conv-menu-layer"
						onMouseDown={(event) => {
							if (event.target === event.currentTarget) closeMenu(false);
						}}
						onContextMenu={(event) => {
							event.preventDefault();
							closeMenu(false);
						}}
					>
						<div
							className="cc-conv-menu"
							role="menu"
							aria-label={`会话「${target.title}」操作`}
							tabIndex={-1}
							onBlur={(event) => {
								if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeMenu(false);
							}}
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									event.preventDefault();
									event.stopPropagation();
									closeMenu();
									return;
								}
								menuKeyNav(event);
							}}
							ref={conversationMenuRef}
						>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								disabled={changing}
								onClick={() => {
									closeMenu(false);
									void api
										.updateConversationMeta(target.id, { pinned: !target.pinned })
										.then((next) => {
											app.apply(next);
											setFlash(target.pinned ? "已取消置顶" : "已置顶会话");
										})
										.catch(app.fail);
								}}
							>
								<Pin size={14} />
								<span>{target.pinned ? "取消置顶" : "置顶"}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								disabled={changing}
								onClick={() => {
									closeMenu(false);
									setGroupEdit({ id: target.id, value: target.group ?? "" });
								}}
							>
								<Folder size={14} />
								<span>{target.group ? `分组：${target.group}` : "设置分组…"}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								disabled={changing || (target.id === snapshot.active?.id && blocked)}
								onClick={() => {
									closeMenu(false);
									void api
										.updateConversationMeta(target.id, { archived: !target.archived })
										.then((next) => {
											app.apply(next);
											setFlash(target.archived ? "已取消归档" : "会话已归档");
										})
										.catch(app.fail);
								}}
							>
								<Archive size={14} />
								<span>{target.archived ? "取消归档" : "归档"}</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								disabled={changing}
								onClick={() => {
									closeMenu(false);
									setRenameId(target.id);
									setRename(target.title);
								}}
							>
								<SquarePen size={14} />
								<span>重命名</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								disabled={changing || busyHere}
								onClick={() => {
									closeMenu(false);
									void app.switchTo(async () => {
										const res = await api.sessions.clone({ conversationId: target.id, activate: true });
										if (!res.cancelled) setFlash("已创建会话副本");
										return res.snapshot;
									});
								}}
							>
								<GitFork size={14} />
								<span>创建会话副本</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item"
								onClick={() => {
									closeMenu(false);
									void copyText(target.title).then((ok) => {
										if (ok) setFlash("已复制会话标题");
									});
								}}
							>
								<Copy size={14} />
								<span>复制会话标题</span>
							</button>
							<button
								type="button"
								role="menuitem"
								className="cc-more-item danger"
								disabled={changing || busyHere}
								title={busyHere ? "会话正在运行或等待审批，暂不能删除" : undefined}
								onClick={async () => {
									closeMenu(false);
									if (!await confirm({
										title: "移到废纸篓",
										message: `会话「${target.title}」的记录文件将移到废纸篓。`,
										confirmLabel: "移到废纸篓",
										destructive: true,
									})) return;
									void api
										.removeConversation(target.id)
										.then((next) => {
											app.forgetDraft(target.id);
											app.apply(next);
											setFlash("会话已移到废纸篓");
										})
										.catch(app.fail);
								}}
							>
								<Trash2 size={14} />
								<span>删除（移到废纸篓）</span>
							</button>
						</div>
					</div>
				);
			})()}
			{groupEdit !== null && (
				<Modal title="设置会话分组" close={() => setGroupEdit(null)}>
					<form
						className="simple-dialog"
						onSubmit={(event) => {
							event.preventDefault();
							const nextGroup = groupEdit.value.trim();
							void api
								.updateConversationMeta(groupEdit.id, { group: nextGroup || null })
								.then((next) => {
									app.apply(next);
									setFlash(nextGroup ? `已分组到「${nextGroup}」` : "已清除分组");
								})
								.catch(app.fail);
							setGroupEdit(null);
						}}
					>
						<label className="field-label">
							分组名称（留空则移回时间分组）
							<input
								autoFocus data-autofocus
								aria-label="分组名称"
								maxLength={60}
								placeholder="例如：后端重构、Bug 排查"
								value={groupEdit.value}
								onChange={(event) => setGroupEdit({ ...groupEdit, value: event.target.value })}
							/>
						</label>
						<div className="dialog-actions">
							<button type="button" className="secondary-button" onClick={() => setGroupEdit(null)}>取消</button>
							<button type="submit" className="primary-button">保存</button>
						</div>
					</form>
				</Modal>
			)}
			{rename !== null && (
				<Modal title="重命名会话" close={() => { setRename(null); setRenameId(undefined); }}>
					<form
						className="simple-dialog"
						onSubmit={(event) => {
							event.preventDefault();
							const target = renameId ?? snapshot.active?.id;
							if (target && rename.trim()) {
								void app.switchTo(() => api.renameConversation(target, rename.trim()));
								setRename(null);
								setRenameId(undefined);
							}
						}}
					>
						<label className="field-label">
							会话名称
							<input
								autoFocus data-autofocus
								aria-label="会话名称"
								value={rename}
								onChange={(event) => setRename(event.target.value)}
							/>
						</label>
						<div className="dialog-actions">
							{rename.trim() && suggestConversationTitle(rename) !== rename.trim() && (
								<button type="button" className="secondary-button" title={suggestConversationTitle(rename)}
									onClick={() => setRename(suggestConversationTitle(rename))}>精简标题</button>
							)}
							<button className="primary-button" disabled={!rename.trim()}>
								保存名称
							</button>
						</div>
					</form>
				</Modal>
			)}

			{controlsTab && (
				<ControlsDialog
					conversationId={snapshot.active?.id}
					project={snapshot.active?.project}
					initialTab={controlsTab}
					onNotice={(msg) => app.setNotice(msg)}
					hooksDisabled={snapshot.settings.disableAllHooks === true}
					close={() => setControlsTab(null)}
					fail={app.fail}
				/>
			)}
			{checkpointsOpen && (
				<CheckpointsDialog
					conversationId={snapshot.active?.id}
					initialCheckpointId={rewindTarget?.checkpointId}
					initialPath={rewindTarget?.path}
					close={() => setCheckpointsOpen(false)}
					onRestored={(msg) => {
						app.setNotice(msg);
						void app.refresh();
					}}
					readOnly={activePermMode === "read" || activePermMode === "plan"}
				/>
			)}
			{tasksOpen && (
				<TasksDrawer
					board={sharedTodos}
					messages={history.messages}
					streamingIndex={history.streamingIndex}
					drafts={taskDrafts.current}
					onInsertExample={(text) => {
						setTasksOpen(false);
						setTasksTab(undefined);
						appendSuggestedPrompt(text, "示例已加入草稿，可编辑后发送。");
					}}
					key={snapshot.active?.id}
					running={running}
					conversations={snapshot.conversations}
					project={snapshot.active?.project}
					conversationId={snapshot.active?.id}
					readOnly={activePermMode === "read" || activePermMode === "plan"}
					delegated={snapshot.active?.kind === "subagent"}
					agentTeams={snapshot.settings.agentTeams === true}
					initialTaskId={taskInitialId}
					tabRequest={tasksTab}
					onOpenSwarmDeck={() => setSwarmDeckOpen(true)}
					close={() => { setTasksOpen(false); setTasksTab(undefined); }}
					onNotice={(msg) => app.setNotice(msg)}
					fail={app.fail}
				/>
			)}
			{sessionsOpen && (
				<SessionsDialog
					conversationId={snapshot.active?.id}
					project={snapshot.active?.project}
					orphanedSubagents={sidebarGroups.orphanedSubagents}
					allSubagents={sidebarGroups.allSubagents}
					onSelectConversation={(id) => switchTo(() => api.selectConversation(id))}
					onSnapshot={() => void app.refresh()}
					onEditorDraft={(draft) => {
						if (snapshot.active) app.replaceDraft(snapshot.active.id, draft);
					}}
					close={() => setSessionsOpen(false)}
					fail={app.fail}
				/>
			)}
			{memoryTab && (
				<MemoryStatusDialog
					key={snapshot.active?.id}
					initialTab={memoryTab}
					drafts={memoryDrafts.current}
					snapshot={snapshot}
					usage={usage}
					gitBranch={gitSummary?.branch}
					onInitPrompt={() => { setSettings(false); sendInitPrompt(); }}
					onCompact={async (customInstructions) => {
						await app.command({ type: "compact", ...(customInstructions ? { customInstructions } : {}) });
						await app.refresh();
					}}
					onToggleAutoCompaction={async (enabled) => {
						await app.command({ type: "set_auto_compaction", enabled });
						await app.refresh();
					}}
					onToggleAutoRetry={async (enabled) => {
						await app.command({ type: "set_auto_retry", enabled });
						await app.refresh();
					}}
					onOpenThreeBodyAtlas={() => setThreeBodyAtlasOpen(true)}
					onNotice={(msg) => app.setNotice(msg)}
					close={() => setMemoryTab(null)}
					fail={app.fail}
				/>
			)}
			{threeBodyAtlasOpen && <ThreeBodyAtlasDialog close={() => setThreeBodyAtlasOpen(false)} />}
			{swarmDeckOpen && (
				<SwarmCommandDeckDialog
					tier={snapshot.active?.codingTier ?? "standard"}
					multiProfile={snapshot.settings.multiProfiles?.active}
					agentTeamsEnabled={snapshot.settings.agentTeams === true}
					team={activeTeamRecord}
					tasks={tasksList.filter((t) => !snapshot.active?.id || t.parentConversationId === snapshot.active.id)}
					externalTasks={externalTasksList.filter((t) => !snapshot.active?.id || t.parentConversationId === snapshot.active.id)}
					workflows={workflows}
					todos={sharedTodos}
					progressMap={taskProgressMap}
					canChangeTier={Boolean(snapshot.active && snapshot.active.kind !== "subagent" && !changing)}
					onSelectTier={(nextTier) => void saveCodingTier(nextTier)}
					onToggleAgentTeams={(enabled) => {
						void app.switchTo(() =>
							api.saveSettings({
								permission: snapshot.settings.permission,
								theme: snapshot.settings.theme,
								agentTeams: enabled,
							}),
						);
					}}
					onOpenTask={(tid, isExt) => {
						if (isExt) {
							setTaskInitialId(tid);
							setTasksOpen(true);
						} else {
							openSubagent(tid);
						}
					}}
					onLaunchTemplate={(promptText, opts) => {
						if (opts?.tier && snapshot.active && snapshot.active.codingTier !== opts.tier) {
							void saveCodingTier(opts.tier);
						}
						if (opts?.enableTeams && snapshot.settings.agentTeams !== true) {
							void app.switchTo(() =>
								api.saveSettings({
									permission: snapshot.settings.permission,
									theme: snapshot.settings.theme,
									agentTeams: true,
								}),
							);
						}
						appendSuggestedPrompt(promptText, "蜂群编排指令已填入输入框，可补充细节后发送。");
					}}
					close={() => setSwarmDeckOpen(false)}
				/>
			)}
			{usageOpen && <UsageStatsDialog snapshot={snapshot} fees={usage.cost} account={subscriptionAccount} close={() => setUsageOpen(false)} />}
			{grailEnabled && grailReportVerdict && grail && (
				<GrailReportDialog
					verdict={grailReportVerdict}
					history={grail.verdicts}
					onSelect={setGrailReportId}
					wording={grailText}
					busy={Boolean(grail.running)}
					canRejudge={grailReportVerdict.wish === grail.wish && grail.hasDiff && !blocked}
					canSeal={grailReportVerdict.wish === grail.wish && !blocked}
					onRejudge={startGrail}
					onSeal={sealGrail}
					close={() => setGrailReportId(null)}
				/>
			)}
			{grailEnabled && grailReveal && latestGrailVerdict?.grade === "grail" && <GrailReveal label={grailText.grades.grail} />}
			{doctorOpen && <DoctorDialog close={() => setDoctorOpen(false)} onNotice={(msg) => app.setNotice(msg)} />}
			{kaggleBrowserConversation && (
				<KaggleBrowserDialog
					open={(url) => api.kaggleBrowser.open({ conversationId: kaggleBrowserConversation, url })}
					close={() => setKaggleBrowserConversation(undefined)}
				/>
			)}
			{kaggleSelection && (
				<KaggleSelectionDialog
					selection={kaggleSelection}
					attachDisabled={kaggleAttachDisabled}
					onAttach={() => {
						if (kaggleSelection.conversationId !== activeConversationRef.current || kaggleAttachDisabled) return;
						app.setDraft(nextKaggleDraft);
						clearKaggleSelection();
						app.setNotice("已附加 Kaggle Notebook 输出到草稿。");
						requestAnimationFrame(() => composerInputRef.current?.focus({ preventScroll: true }));
					}}
					close={clearKaggleSelection}
				/>
			)}
			{paletteOpen && (
				<CommandPalette
					actions={paletteActions}
					conversationId={snapshot.active?.id}
					onOpenFile={snapshot.active ? openQuickWorkspaceFile : undefined}
					close={() => setPaletteOpen(false)}
				/>
			)}
			{confirmation}
		</div>
	);
}
// Preload presence is a host boundary: browser-only previews have no privileged bridge.
createRoot(document.getElementById("root")!).render(
	window.pi ? (
		<ErrorBoundary variant="shell" label="Pi Desktop 主界面" onOpenLogs={() => void window.pi?.openLogDirectory()}>
			<Desktop api={window.pi} />
		</ErrorBoundary>
	) : (
		<div className="cl-start">
			<PiMark />
			<h1>请在 Pi Desktop 桌面应用中打开</h1>
			<p>真实项目访问和 Pi 引擎通过桌面进程连接，此页面没有模拟后端。</p>
		</div>
	),
);
