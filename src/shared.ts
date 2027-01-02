import type { ComposerDraft } from "./composer-draft.ts";
import type { DesktopWerewolfAPI } from "./werewolf-types.ts";
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcResponse,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcSessionState,
	SessionStats,
} from "@earendil-works/pi-coding-agent";
import type { GitCheckpoint, GitCheckpointDiff, GitRestoreResult } from "./git-types.ts";
import type { TerminalCreateInput, TerminalEvent, TerminalInfo, TerminalReplay } from "./terminal-types.ts";
import type { WorktreeCreateInput, WorktreeInfo, WorktreeMergeResult, WorktreeRemoveOptions, WorktreeRemoveResult } from "./worktree-types.ts";
import type { ChildApprovalRequest, DesktopTask, TaskEvent, TaskPendingApproval, TaskProgress, TaskProgressActivity, TaskSendInput, TaskSendResult, TaskStartInput } from "./task-types.ts";
import type { DesktopSessionAPI } from "./session-types.ts";
import type { LiveTranscript } from "./transcript.ts";
import type { DesktopToolsAPI, DesktopPermissionsAPI } from "./control-types.ts";
import type { DelegatedTaskResult } from "./delegation-types.ts";
import type { DesktopExternalAgentsAPI } from "./external-types.ts";
import type { DesktopAgentsAPI, ModelRouting } from "./agent-types.ts";
import type { DesktopMcpAPI } from "./mcp-types.ts";
import type { DesktopHooksAPI } from "./hook-types.ts";
import type { ContextBreakdown, ContextMemorySource } from "./context-inspector.ts";
import type { SkillDefinitionEntry, SkillRemoveInput, SkillSaveInput } from "./skill-registry.ts";
import type { DraftPullRequest } from "./review-service.ts";
import type { CodeIntelligence, CodePosition } from "./language-service.ts";
import type { GoalState } from "./goal-mode.ts";
export type { GoalState } from "./goal-mode.ts";
import type { PreviewCheck } from "./preview-check.ts";
import type { TodoCreateInput, TodoEvent, TodoRecord, TodoUpdateInput } from "./todo-types.ts";
import type { MonitorEvent, MonitorRecord } from "./monitor-types.ts";
import type { RemoteJobRecord, RemoteJobTrackInput } from "./remote-job-types.ts";
import type { CronCreateInput, CronEvent, CronJobRecord } from "./cron-types.ts";
import type { TeamEvent, TeamRecord } from "./team-types.ts";
import type { WorkflowApprovalDecision, WorkflowEvent, WorkflowRecord, WorkflowRunInput } from "./workflow-types.ts";
export type { CodeIntelligence, CodePosition } from "./language-service.ts";
export type { PreviewCheck } from "./preview-check.ts";
export type * from "./todo-types.ts";
export type * from "./monitor-types.ts";
export type * from "./cron-types.ts";
export type * from "./team-types.ts";
export type * from "./workflow-types.ts";
export type * from "./external-types.ts";
export type * from "./agent-types.ts";
export type * from "./mcp-types.ts";
export type * from "./hook-types.ts";
export type * from "./control-types.ts";
export type * from "./permission-types.ts";
export type * from "./tool-control-types.ts";
export type { ContextBreakdown, ContextMemorySource } from "./context-inspector.ts";
export type { SkillDefinitionEntry, SkillRemoveInput, SkillSaveInput, SkillScope } from "./skill-registry.ts";

export type * from "./session-types.ts";
export type * from "./session-history-types.ts";

export type { GitCheckpoint, GitCheckpointDiff, GitRestoreResult } from "./git-types.ts";
export type { TerminalCreateInput, TerminalEvent, TerminalInfo, TerminalReplay } from "./terminal-types.ts";
export type { WorktreeCreateInput, WorktreeInfo, WorktreeMergeResult, WorktreeRemoveOptions, WorktreeRemoveResult } from "./worktree-types.ts";
export type { ChildApprovalRequest, DesktopTask, TaskEvent, TaskPendingApproval, TaskProgress, TaskProgressActivity, TaskSendInput, TaskSendResult, TaskStartInput, TaskStatus } from "./task-types.ts";

export interface CheckpointInput {
	conversationId?: string;
	label?: string;
}
export interface CheckpointTarget {
	checkpointId: string;
	conversationId?: string;
}
export interface DesktopGitAPI {
	begin(input?: CheckpointInput): Promise<GitCheckpoint>;
	finish(input: CheckpointTarget): Promise<GitCheckpoint>;
	list(conversationId?: string): Promise<GitCheckpoint[]>;
	diff(input: CheckpointTarget & { path?: string }): Promise<GitCheckpointDiff>;
	restore(input: CheckpointTarget & { paths?: string[] }): Promise<GitRestoreResult>;
}

export interface GitDiscardInput {
	conversationId?: string;
	path: string;
	kind: "tracked" | "untracked";
}

export interface GitDiscardResult {
	workspace: Workspace;
	disposition: "restored" | "trashed";
	undoCheckpoint?: GitCheckpoint;
}
export type PiPackageAction = "list" | "install" | "update" | "remove";
export interface DesktopTerminalAPI {
	packages(conversationId: string, action: PiPackageAction, source?: string): Promise<TerminalInfo>;
	ssh(conversationId: string, host: string, startPi: boolean): Promise<TerminalInfo>;
	mcpOAuth(conversationId: string, name: string): Promise<TerminalInfo>;
	create(
		input?: Omit<TerminalCreateInput, "project" | "conversationId"> & { conversationId?: string },
	): Promise<TerminalInfo>;
	list(conversationId?: string): Promise<TerminalInfo[]>;
	write(id: string, data: string): Promise<void>;
	resize(id: string, cols: number, rows: number): Promise<void>;
	close(id: string): Promise<void>;
	replay(id: string, afterSequence?: number): Promise<TerminalReplay>;
	onEvent(listener: (event: TerminalEvent) => void): () => void;
}
export interface DesktopTaskAPI {
	start(input: TaskStartInput): Promise<DesktopTask>;
	list(): Promise<DesktopTask[]>;
	snapshot(id: string): Promise<Snapshot>;
	cancel(id: string): Promise<DesktopTask>;
	/** Move an active foreground sub-agent to the background (Ctrl+B); result arrives via outbox. */
	background(id: string): Promise<DesktopTask>;
	/** Stop a conversation's background agents, local commands and monitors. */
	stopAll(conversationId: string): Promise<{ stopped: number }>;
	/** Stop the matching run and its own local background Bash commands. */
	stopCurrentTurn(conversationId: string, runId: string): Promise<{ stoppedShells: string[]; foregroundStopped: boolean }>;
	/** Deliver held background results to this conversation now and start a run for them. */
	deliverNow(conversationId: string): Promise<{ pending: number }>;
	/**
	 * Continue a task with a message ("继续对话"): a finished one starts its next run with its
	 * history, a running one receives it before its next model call. `notifyParent` delivers
	 * the finished run's result to the delegating conversation (default: not delivered).
	 */
	send(input: TaskSendInput): Promise<TaskSendResult>;
	/** Report that a task conversation is shown (or no longer shown); a shown child keeps its process. */
	viewing(conversationId: string, viewing: boolean): Promise<void>;
	result(id: string, options?: { block?: boolean; timeout?: number }): Promise<DelegatedTaskResult>;
	command(id: string, command: Command): Promise<unknown>;
	respond(id: string, response: RpcExtensionUIResponse): Promise<void>;
	files(id: string, path: string): Promise<FileEntry[]>;
	readFile(id: string, path: string): Promise<{ path: string; content: string }>;
	workspace(id: string): Promise<Workspace>;
	diff(id: string, path: string): Promise<string>;
	onEvent(listener: (event: TaskEvent) => void): () => void;
}
export interface DesktopWorktreeAPI {
	create(input: WorktreeCreateInput): Promise<WorktreeInfo>;
	list(project?: string): Promise<WorktreeInfo[]>;
	remove(id: string, options?: WorktreeRemoveOptions): Promise<WorktreeRemoveResult>;
	merge(id: string): Promise<WorktreeMergeResult>;
}

/** "auto" is shown as 全部放行; "dontAsk" denies anything a rule or safe default would otherwise prompt for. */
export type PermissionMode = "ask" | "acceptEdits" | "auto" | "read" | "plan" | "dontAsk";
export type ProjectTrustDecision = "trusted" | "untrusted";
export interface ProjectTrustState {
	project: string;
	/** Resources that Pi would load only after a trust decision. */
	resources: string[];
	required: boolean;
	decision?: ProjectTrustDecision;
}
export type Message = Extract<RpcResponse, { command: "get_messages"; success: true }>["data"]["messages"][number];
export type BashResult = Extract<RpcResponse, { command: "bash"; success: true }>["data"] & {
	execution?: import("./sandbox-diagnostic.ts").ExecutionAssessment;
};
export type ThinkingLevel = RpcSessionState["thinkingLevel"];
export type SlashCommand = Extract<RpcResponse, { command: "get_commands"; success: true }>["data"]["commands"][number];
export type Provider = "anthropic" | "openai" | "google" | "openrouter" | "deepseek";
export type ConnectionMode = "preset" | "custom";
export type ConnectionProtocol =
	| "anthropic-messages"
	| "openai-responses"
	| "openai-completions"
	| "google-generative-ai";
export interface ConnectionInput {
	provider: Provider;
	mode?: ConnectionMode;
	apiKey?: string;
	/** Shell command that prints the API key (like Claude Code's apiKeyHelper); "" clears it. */
	keyCommand?: string;
	/** Extra request headers; stored encrypted. An empty object clears them. */
	headers?: Record<string, string>;
	baseUrl?: string;
	modelId?: string;
	api?: ConnectionProtocol;
}
export interface ProviderBalanceResult {
	/** False when this connection's provider has no balance API. */
	supported: boolean;
	success?: boolean;
	message?: string;
	available?: boolean;
	balances?: { currency: string; amount: number }[];
	usage?: number;
	note?: string;
	checkedAt?: number;
}
export interface ConnectionTestResult {
	success: boolean;
	message: string;
	model?: string;
	latencyMs?: number;
}
export interface ProviderModelPreset {
	id: string;
	name: string;
	api: ConnectionProtocol;
	contextWindow: number;
	maxTokens: number;
	reasoning: boolean;
	input: ("text" | "image")[];
}
export interface ProviderPreset {
	provider: Provider;
	name: string;
	baseUrl: string;
	api: ConnectionProtocol;
	defaultModelId: string;
	models: ProviderModelPreset[];
}
export interface Model {
	subscriptionRates?: import("./model-budget.ts").Rates;
	thinkingLevels?: ThinkingLevel[];
	cost?: { input: number; output: number };
	id: string;
	name: string;
	provider: string;
	contextWindow: number;
	reasoning: boolean;
}
export interface Conversation {
	modelMeters?: import("./model-budget.ts").ModelMeter[];
	id: string;
	title: string;
	project: string;
	sessionFile?: string;
	parentConversationId?: string;
	forkEntryId?: string;
	origin?: "fork" | "clone" | "cli";
	sourceSessionId?: string;
	/** Selected native tree cursor, including an explicitly empty root. */
	sessionLeafId?: string | null;
	/** Host-derived marker for delegated child sessions; folded under their parent in the sidebar. */
	kind?: "subagent";
	pinned?: boolean;
	archived?: boolean;
	group?: string;
	/** Additional workspace directories attached via /add-dir (read/write allowed + synced to Seatbelt sandbox). */
	additionalDirs?: string[];
	/** Conversation override for the default permission mode. */
	permissionMode?: PermissionMode;
	/** Active or last-run /goal autonomous continuation state. */
	goal?: GoalState;
	/** "ultracode" makes orchestrating subagents the default for substantive work; absent means standard. */
	codingTier?: CodingTier;
	/**
	 * Turns that ran on ultracode, by the time their prompt was sent: the standing tier's spans
	 * and single turns the keyword switched on. The transcript marks those prompts. Newest last.
	 */
	ultracodeTurns?: Array<{ from: number; to?: number }>;
	/** The running turn uses ultracode because its prompt said so; cleared when it settles. */
	turnTier?: CodingTier;
	updatedAt: number;
}
export type CodingTier = "standard" | "ultracode" | "multi";
/** External executors the multi tier coordinates. */
export type MultiExecutorId = import("./external-types.ts").ExternalProvider;
import { knownExternalProviders } from "./external-registry.ts";
export const MULTI_EXECUTORS: readonly MultiExecutorId[] = ["pi-model", ...knownExternalProviders];
/**
 * The multi tier: the main conversation (controller) runs on its own model and thinking level and
 * hands work to Codex / Claude Code / Kimi Code. Each executor may pin a native model and effort;
 * absent fields keep the executor's own configuration.
 */
export interface MultiRole {
	executor: MultiExecutorId;
	model?: string;
	effort?: string;
}
export interface MultiAgentSettings {
	implementation?: MultiExecutorId;
	parallelism?: "single" | "parallel";
	reviewer?: MultiRole;
	reviewPolicy?: "important" | "on-demand" | "always";
	allowed?: MultiExecutorId[];
	/** Ordered alternatives when the preferred executor is unavailable before launch. */
	fallbacks?: MultiExecutorId[];
	controller?: { model?: { provider: string; id: string }; thinkingLevel?: ThinkingLevel; nativeEffort?: string };
	executors?: Partial<Record<MultiExecutorId, { model?: string; effort?: string }>>;
}
export interface ConversationMetaPatch {
	pinned?: boolean;
	archived?: boolean;
	group?: string | null;
	codingTier?: CodingTier;
}
export interface Project {
	path: string;
	name: string;
	blockLocalCompute?: boolean;
}
export interface Settings {
	modelBudgets?: import("./model-budget.ts").ModelBudget[];
	chatgpt?: import("./chatgpt-types.ts").SubscriptionSettings;
	agentDir?: string;
	defaultModel?: { provider: string; id: string };
	permission: PermissionMode;
	theme: "light" | "dark" | "grail" | "system";
	sandbox?: boolean;
	sandboxOffline?: boolean;
	notifications?: boolean;
	/** Agent calls without run_in_background run in the background; absent means true. */
	subagentDefaultBackground?: boolean;
	/**
	 * How long a foreground Agent call waits before the child is handed to background
	 * delivery, in milliseconds; 0 waits without limit (default).
	 */
	foregroundSubagentTimeoutMs?: number;
	/** Allow `Agent(subagent_type: "fork")` / `fork: true`; absent means true. */
	forkSubagent?: boolean;
	/** Isolate writable worktree subagent Bash inside the worktree via Seatbelt on macOS; absent means true. */
	confineSubagentBash?: boolean;
	/** Maximum subagent nesting depth (1–3); absent means 1. */
	maxSubagentDepth?: number;
	/** Maximum concurrent active subagents per parent conversation (1–20); absent means 8. */
	maxConcurrentSubagents?: number;
	/** Enable scheduled wakeups / Cron / /loop (consumes quota when idle); absent means true. */
	cronEnabled?: boolean;
	/** Experimental multi-agent Teams collaboration (TeamCreate / TeamDelete); absent means false. */
	agentTeams?: boolean;
	/**
	 * Default model for built-in Explore / Plan / Review children when the call and the
	 * definition name none. A missing role, or a model the parent cannot reach, inherits.
	 */
	modelRouting?: ModelRouting;
	/** Route supported prompts and review stages via configured role models. Opt-in only. */
	autoRoute?: boolean;
	/** Controller and executor models for the multi tier. */
	multiAgent?: MultiAgentSettings;
	multiProfiles?: import("./multi-profiles.ts").MultiLibrary;
	/** HTTP(S) proxy URL for model and web requests; overrides the shell's HTTPS_PROXY. */
	proxy?: string;
	/** Comma-separated hosts that bypass the proxy (NO_PROXY). */
	noProxy?: string;
	/** Absolute path to an extra PEM certificate bundle (NODE_EXTRA_CA_CERTS). */
	caFile?: string;
	/**
	 * Let WebFetch / Monitor accept DNS answers in 198.18.0.0/15 (proxy fake-ip mode). The real
	 * destination is then unknown to the private-address check; absent means false.
	 */
	allowProxyFakeIp?: boolean;
	configuredProviders: Provider[];
	connections: Partial<
		Record<
			Provider,
			{
				baseUrl?: string;
				modelId?: string;
				api?: ConnectionProtocol;
				mode?: ConnectionMode;
				keyCommand?: string;
				/** Names of the saved custom headers; values stay encrypted in the backend. */
				headerNames?: string[];
			}
		>
	>;
	/** Stop a conversation once its recorded spend reaches this many US dollars; absent means no limit. */
	maxCostUsd?: number;
	/**
	 * Stop a conversation when the provider's account balance falls to this amount
	 * (in the balance's own currency). Only providers with a balance API are checked.
	 */
	minBalance?: number;
	/** Skip every Claude-compatible and Pi hook (like Claude Code's disableAllHooks). */
	disableAllHooks?: boolean;
	/**
	 * Model the conversation switches to once when the primary model stays overloaded,
	 * rate limited or failing after Pi's retries; absent means no fallback.
	 */
	fallbackModel?: { provider: string; id: string };
	/** Output style name for the main conversation (Claude Code compatible); absent means "default". */
	outputStyle?: string;
	/** Editor used by "在编辑器中打开"; absent means "vscode". */
	editor?: EditorChoice;
	/** Visual skin layered over the theme; absent means the default skin. */
	skin?: SkinChoice;
	/** Show the provider account balance in the composer status line; absent means true. */
	statusBalance?: boolean;
	/** Enable WebSearch (DeepSeek Search API for any model; built-in free search on DeepSeek models); absent means true. */
	webSearchEnabled?: boolean;
	/** Independent opt-ins. Missing flags (including legacy installs) never enable evaluation. */
	grailEnabled?: boolean;
	werewolfEnabled?: boolean;
	/** Claude Code style rigor: verification rules each turn and a completion gate; absent means off. */
	rigorEnabled?: boolean;
	/** Reviewer model for Grail judgements; absent means the conversation's current model. */
	grailModel?: { provider: string; id: string };
	/** Spend cap in US dollars for one Grail judgement; absent means 2. */
	grailMaxCost?: number;
	/** Timeout of one Grail judgement in seconds; absent means 900. */
	grailTimeoutSec?: number;
	/** True when a dedicated DeepSeek Search API key is stored in encrypted settings. */
	webSearchApiKeyConfigured?: boolean;
}
export type EditorChoice = "vscode" | "cursor" | "system";
export const SKIN_CHOICES = ["default", "apple"] as const;
export type SkinChoice = (typeof SKIN_CHOICES)[number];
export interface OutputStyleInfo {
	name: string;
	description: string;
	source: "builtin" | "user" | "project";
}
export interface PlanFileState {
	path: string;
	relativePath: string;
	content: string;
	exists: boolean;
}
export interface SandboxStatus {
	enabled: boolean;
	supported: boolean;
	reason?: string;
}
/** Token and cost totals of one day, one model or the whole range (/stats). */
export interface UsageBucket {
	/** Subscription estimates must keep short and long requests separate. */
	priceGroups?: import("./model-budget.ts").PriceGroup[];
	/** Excludes one or more stopped subscription requests with no usage receipt. */
	unconfirmed?: true;
	equivalent?: number;
	/** Local day "YYYY-MM-DD", "provider/model", or "total". */
	key: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** input + output + cacheRead + cacheWrite. */
	tokens: number;
	/** US dollars as reported by Pi (usage.cost.total); 0 when the provider reports no price. */
	cost: number;
	/** Assistant messages counted. */
	messages: number;
}
export interface AuxiliaryCosts {
	btw: number;
	commit: number;
	/** Token receipts for these independent calls, including cached tokens. */
	tokens?: SessionStats["tokens"];
	/** Independent model calls in delegated conversations, outside native child usage. */
	delegated?: number;
}
export interface UsageStatsReport {
	calendar?: Record<"today" | "week" | "month", import("./subscription-pricing.ts").UsageScope>;
	subscription?: import("./model-budget.ts").SubscriptionSummary;
	generatedAt: number;
	rangeDays: number;
	/** First local day included, "YYYY-MM-DD". */
	since: string;
	/** Session files read (including cached ones). */
	files: number;
	/** Session files that could not be read. */
	skipped: number;
	totals: Omit<UsageBucket, "key">;
	/** Newest day first; days without usage are omitted. */
	days: UsageBucket[];
	/** Highest cost first. */
	models: UsageBucket[];
	/** Saved independent reviews already included in totals. Older reports may contain only cost. */
	reviewCosts?: { werewolf: number; grail: number; legacy: number; skipped: number };
	auxiliaryCosts?: AuxiliaryCosts;
}
export type DoctorStatus = "ok" | "warn" | "error";
export interface DoctorCheck {
	id: string;
	label: string;
	status: DoctorStatus;
	detail: string;
}
export interface DoctorReport {
	generatedAt: number;
	checks: DoctorCheck[];
}
export interface BtwResult {
	question: string;
	answer: string;
	truncated?: boolean;
	model?: string;
	latencyMs: number;
}
export type GrailGrade = "grail" | "granted" | "twisted" | "unfulfilled" | "unjudgeable";
export type GrailStep = "diff" | "objective" | "distortion" | "blind" | "comparison";
export type GrailCheckName = "test" | "check" | "lint";
export type GrailCriterion =
	| "requirement"
	| "broken"
	| "cut"
	| "hardSpots"
	| "edge"
	| "removable"
	| "missing"
	| "flawless"
	| "beyond"
	| "lessCode";
/** Criteria the comparison step must judge; each conclusion must cite changed diff lines. */
export const GRAIL_CRITERIA: Record<GrailCriterion, string> = {
	requirement: "需求已实现",
	broken: "没有弄坏已有行为",
	cut: "下刀点不浅于盲解，代码不多于盲解",
	hardSpots: "盲解列出的难点都已处理并有测试锁住",
	edge: "刀刃：改动后代码库更简单，新增复杂度几乎为零",
	removable: "无可删",
	missing: "无可缺",
	flawless: "无可挑",
	beyond: "超出预期（深度而非范围）",
	lessCode: "无法用更少的代码做到同样好或更好",
};
export interface GrailCheckRun {
	name: GrailCheckName;
	/** package.json script name that ran. */
	script: string;
	/** Display form, e.g. "npm run test". */
	command: string;
	/** Script body from the frozen package.json, capped for display. */
	scriptBody?: string;
	exitCode: number | null;
	timedOut: boolean;
	/** Last 64 KiB of combined stdout/stderr. */
	output: string;
	outputBytes?: number;
	outputTruncated?: boolean;
	durationMs?: number;
	signal?: string;
	sandboxed?: boolean;
	testCount?: number;
	passedCount?: number;
	failedCount?: number;
	skippedCount?: number;
	errorCount?: number;
}
export interface GrailCheckOutcome {
	name: GrailCheckName;
	status: "pass" | "fail" | "unavailable" | "skipped";
	reason?: string;
}
export interface GrailChallenge {
	status: "detected" | "survived" | "inconclusive";
	files: string[];
	reason: string;
	exitCode?: number | null;
	failed?: number;
}
export interface GrailObjectiveResult {
	challenge?: GrailChallenge;
	status: "pass" | "fail" | "unavailable";
	reason?: string;
	runs: GrailCheckRun[];
	checks?: GrailCheckOutcome[];
}
export interface GrailEvidenceSource {
	checkpointId: string;
	baselineTree: string;
	selectedTree: string;
	/** Git HEAD at capture, for reference. Uncommitted changes are identified by the tree fingerprints. */
	revision?: string;
	/** Includes sibling project sources when testing a subdirectory of a Git repository. */
	testedTree?: string;
	/** Project path relative to the frozen repository. */
	project?: string;
}
export interface GrailDistortionHit {
	file: string;
	line: number;
	side: "+" | "-";
	rule: string;
	text: string;
	/** The reviewer must weigh this hit (e.g. a changed test config); it does not decide the verdict alone. */
	review?: true;
}
export interface GrailDistortionResult {
	hits: GrailDistortionHit[];
}
export interface GrailBlindSolution {
	rootCause: string;
	cutPoint: string;
	files: string[];
	sizeEstimate: string;
	hardSpots: string[];
	tests: string[];
}
export interface GrailBlindResult {
	status: "ok" | "unavailable";
	reason?: string;
	solution?: GrailBlindSolution;
}
export interface GrailCitation {
	file: string;
	side: "+" | "-";
	line: number;
}
export interface GrailFinding {
	observation?: string;
	alternative?: { change: string; preserved: string; tradeoff: string };
	witness?: { expectation: string; observed: string; request: number };
	uncertain?: string;
	criterion: GrailCriterion;
	pass: boolean;
	note: string;
	citations: GrailCitation[];
}
export interface GrailComparisonResult {
	protocol?: 1 | 2;
	coverage?: { request: number; assessment: string; supersededBy?: number }[];
	status: "ok" | "unavailable";
	reason?: string;
	findings: GrailFinding[];
	/** Conclusions dropped because they cited no changed diff line. */
	dropped: number;
}
export interface GrailStepResults {
	objective?: GrailObjectiveResult;
	distortion?: GrailDistortionResult;
	blind?: GrailBlindResult;
	comparison?: GrailComparisonResult;
}
/** Aggregate of the billed assistant steps of one independent review. */
export type ReviewUsage = Omit<UsageBucket, "key" | "tokens">;
export interface GrailVerdict {
	usage?: ReviewUsage;
	/** Subset of usage already billed to a distinct blind solver. */
	blindCharge?: { model: string; usage: ReviewUsage };
	id: string;
	conversationId: string;
	/** Index of the wish in this conversation (0 = first); unchanged by re-judging. */
	wish: number;
	startedAt: number;
	finishedAt: number;
	grade: GrailGrade;
	reasons: string[];
	steps: GrailStepResults;
	evidence?: { source: GrailEvidenceSource };
	/** Requirement given to the reviewer: the wish's user messages. */
	requirement: string[];
	files: { path: string; status: string }[];
	model?: { provider: string; id: string };
	costUsd: number;
	/** Grade of the previous verdict of the same wish, for "上次 / 这次". */
	previousGrade?: GrailGrade;
}
export interface GrailState {
	tokens?: SessionStats["tokens"];
	conversationId: string;
	wish: number;
	/** Lifetime settled cost, including cancelled runs and charges from expired reports. */
	spentUsd?: number;
	/** Running judgement, if any. */
	running?: { id: string; step: GrailStep; startedAt: number };
	/** Retained verdicts of this conversation, oldest first. */
	verdicts: GrailVerdict[];
	/** Whether the current worktree differs from the wish's baseline. */
	hasDiff: boolean;
	stale?: boolean;
	readiness: "disabled" | "ready" | "needs-trust" | "not-git" | "no-checkpoint" | "clean" | "snapshot-error";
	readinessReason?: string;
}
export type GrailEvent =
	| { type: "grail_progress"; conversationId: string; id: string; step: GrailStep }
	| { type: "grail_verdict"; conversationId: string; verdict: GrailVerdict }
	| { type: "grail_failed"; conversationId: string; id: string; error: string; cancelled: boolean }
	| { type: "grail_sealed"; conversationId: string; wish: number }
	| { type: "grail_workspace_changed"; conversationId: string };
export interface DesktopGrailAPI {
	/** Starts a judgement of the current wish; cancels a running one of the same conversation. */
	start(conversationId: string): Promise<{ id: string }>;
	cancel(conversationId: string): Promise<boolean>;
	state(conversationId: string): Promise<GrailState>;
	/** Seals the current wish; later changes belong to the next wish. */
	seal(conversationId: string): Promise<GrailState>;
	onEvent(listener: (event: GrailEvent) => void): () => void;
}
export interface ClaudePermissionsSyncResult {
	path: string;
	imported?: number;
	exported?: number;
	/** Claude specs that have no safe Desktop equivalent and were not imported. */
	skipped?: string[];
}
export interface DesktopSkillsAPI {
	removed(project?: string): Promise<import("./skill-registry.ts").RemovedSkill[]>;
	restore(input: SkillRemoveInput & { archive: string }): Promise<SkillDefinitionEntry[]>;
	list(project?: string): Promise<SkillDefinitionEntry[]>;
	save(input: SkillSaveInput): Promise<SkillDefinitionEntry[]>;
	remove(input: SkillRemoveInput): Promise<SkillDefinitionEntry[]>;
}
export interface FileEntry {
	name: string;
	path: string;
	directory: boolean;
}
export interface Change {
	path: string;
	status: string;
	staged?: boolean;
	unstaged?: boolean;
}
export interface Workspace {
	branch: string;
	changes: Change[];
	isGit: boolean;
}
export interface GitCommitResult {
	hash: string;
	summary: string;
	workspace: Workspace;
}
export interface GitCommitDraft {
	message: string;
	source: "model" | "fallback";
	stagedVersion: string;
	fallbackReason?: "no_model" | "model_unavailable" | "large_diff";
}
export interface MemoryFileEntry {
	file: "AGENTS.md" | "CLAUDE.md";
	path: string;
	content: string;
	exists: boolean;
}
export type SessionActivity = "running" | "approval";

export type PullRequestMergeMethod = "merge" | "squash" | "rebase";

export interface PullRequestComment {
	id: string;
	author: string;
	body: string;
	createdAt: string;
	kind: "issue" | "review" | "inline";
	path?: string;
	line?: number;
	state?: string;
	url?: string;
}

export interface PullRequestStatus {
	number: number;
	title: string;
	url: string;
	state: string;
	isDraft: boolean;
	headRefName: string;
	baseRefName: string;
	reviewDecision?: string;
	autoMerge?: { enabled: boolean; mergeMethod?: string };
	checks: {name: string; status: string}[];
}

export function formatPullRequestCommentsPrompt(pr: PullRequestStatus, comments: PullRequestComment[]): string {
	const lines = [
		`请逐条检查并处理 PR #${pr.number}（${pr.title}，${pr.headRefName} → ${pr.baseRefName}）的评审评论：`,
		"",
	];
	for (const [index, comment] of comments.entries()) {
		const loc = comment.path ? ` (${comment.path}${comment.line ? `:${comment.line}` : ""})` : "";
		const tag = comment.kind === "inline" ? "行内评论" : comment.kind === "review" ? `评审${comment.state ? `/${comment.state}` : ""}` : "评论";
		lines.push(`${index + 1}. [${tag}] @${comment.author}${loc}:`);
		lines.push(comment.body);
		lines.push("");
	}
	lines.push("请先阅读相关代码核实每条评论；对合理的修改建议直接完成代码改动并运行测试，对不需要修改的评论说明理由。");
	return lines.join("\n").trim();
}

export interface TurnWorkState {
	id: string;
	active: boolean;
	runningShells: number;
}

export interface RetryWait {
	delayMs?: number;
	id: string;
	attempt: number;
	maxAttempts: number;
	until: number;
	reason: string;
}

export interface Snapshot {
	latestTaskUsage?: import("./subscription-pricing.ts").UsageScope;
	subscriptionNotice?: string;
	subscriptionAccount?: import("./chatgpt-types.ts").SubscriptionStatus;
	modelUsage?: import("./model-budget.ts").MeterView[];
	retryWait?: RetryWait;
	/** Newest first. Kept in memory for this conversation's current Pi runtime only. */
	recentRequests?: import("./provider-metrics.ts").ProviderMetrics[];
	activity?: Record<string, SessionActivity>;
	activitySequence?: number;
	bashBusy?: boolean;
	turn?: TurnWorkState;
	/** Sequence of the last host event included in this snapshot. */
	eventSequence?: number;
	/** Current output omitted from Pi's finalized get_messages transcript. */
	liveTranscript?: LiveTranscript;
	archived?: boolean;
	projects: Project[];
	conversations: Conversation[];
	active?: Conversation;
	state?: RpcSessionState;
	models: Model[];
	providerPresets: ProviderPreset[];
	settings: Settings;
	messages: Message[];
	stats?: SessionStats;
	/** Measured child usage not yet included in this same snapshot's native stats. Never includes reservations. */
	pendingTaskUsage?: Pick<SessionStats, "cost" | "tokens">;
	/** Outstanding holds after accounting for measured child receipts. Never add to spending. */
	reservedCostUsd?: number;
	/** Usages outside the native message history. */
	auxiliaryCosts?: AuxiliaryCosts;
	engineStatus: "ready" | "starting" | "error";
	engineError?: string;
	/** A recoverable read failure for this snapshot only. The Pi process is still available. */
	snapshotWarning?: "metadata" | "messages";
	pendingUI: RpcExtensionUIRequest[];
	thinkingLevels: ThinkingLevel[];
	commands: SlashCommand[];
	/** Trust state for the active project; absent when no project is active. */
	trust?: ProjectTrustState;
	/** Background sub-agent results this conversation holds without delivery ("待交付"). */
	pendingTaskNotifications?: number;
	queuedMessages?: string[];
	queuedPromptGroups?: QueuedPromptGroups;
	/** Open interactive approvals of all descendant tasks of the active conversation. */
	childApprovals?: ChildApprovalRequest[];
}
export type DesktopEvent = {
	retryWait?: RetryWait;
	conversationId: string;
	/** Monotonic within this desktop host; used to replay events crossing a snapshot. */
	sequence?: number;
	queuedPromptGroups?: QueuedPromptGroups;
	turn?: TurnWorkState;
	event:
		| JsonAgentSessionEvent
		| { type: "subscription_progress"; sample: import("./subscription-trace.ts").SubscriptionTrace }
		| RpcExtensionUIRequest
		| { type: "goal_stopped"; goal: GoalState; notice?: string }
		| { type: "desktop_error"; message: string }
		| { type: "extension_error"; extensionPath: string; event: string; error: string };
};
export type Command = RpcCommand | { type: "abort_retry"; waitId: string };
export type DesktopPromptResult = { disposition: "started" | "handled" | "queued" | "forked_skill" };
export type QueueActionResult = { drafts: ComposerDraft[]; error?: string };
export type QueueLane = "steering" | "followUp";
export type QueueItemAction = { id: string; action: "withdraw" | "up" | "down" } | { id: string; action: "edit"; text: string };
export type QueueAction = "send" | "withdraw" | QueueItemAction | { action: "ack-withdraw"; id: string };
export type QueuedPrompt = { id: string; text: string; files: string[]; paused?: boolean };
export type QueuedPromptGroups = Record<QueueLane, string[]> & {
	/** Entries without a handle are already owned by Pi and cannot be individually changed. */
	items?: Record<QueueLane, (QueuedPrompt | null)[]>;
};
export type PromptStatus = DesktopPromptResult["disposition"] | "unknown" | "absent";
export type DesktopMenuAction =
	| "settings"
	| "doctor"
	| "stats"
	| "new-conversation"
	| "open-workspace"
	| "export-conversation"
	| "find-in-session"
	| "command-palette"
	| "search-sessions"
	| "toggle-sidebar"
	| "toggle-terminal"
	| "toggle-changes";

export interface SessionContentMatch {
	conversationId: string;
	snippet: string;
}

export interface SessionContentSearchResult {
	matches: SessionContentMatch[];
	partial: boolean;
}
export type FileReferenceAvailability = "ready" | "untrusted" | "unavailable";
export interface DesktopTodosAPI {
	list(conversationId?: string): Promise<TodoRecord[]>;
	create(conversationId: string, input: TodoCreateInput): Promise<TodoRecord>;
	update(conversationId: string, input: TodoUpdateInput): Promise<TodoRecord>;
	onEvent(listener: (event: TodoEvent) => void): () => void;
}
export interface DesktopMonitorsAPI {
	list(conversationId?: string): Promise<MonitorRecord[]>;
	stop(id: string): Promise<MonitorRecord>;
	onEvent(listener: (event: MonitorEvent) => void): () => void;
}
export interface DesktopCronAPI {
	list(conversationId?: string): Promise<CronJobRecord[]>;
	create(conversationId: string, input: CronCreateInput): Promise<CronJobRecord>;
	loop(conversationId: string, args: string): Promise<CronJobRecord>;
	delete(id: string, conversationId?: string): Promise<boolean>;
	onEvent(listener: (event: CronEvent) => void): () => void;
}
export interface DesktopTeamsAPI {
	get(conversationId?: string): Promise<TeamRecord | null>;
	delete(conversationId: string, teamName?: string): Promise<{ deleted: boolean; name?: string }>;
	onEvent(listener: (event: TeamEvent) => void): () => void;
}
export interface DesktopWorkflowAPI {
	list(conversationId?: string): Promise<WorkflowRecord[]>;
	start(conversationId: string, input: WorkflowRunInput): Promise<WorkflowRecord>;
	resume(id: string): Promise<WorkflowRecord>;
	stop(id: string): Promise<WorkflowRecord>;
	respond(workflowId: string, requestId: string, decision: WorkflowApprovalDecision): Promise<WorkflowRecord>;
	onEvent(listener: (event: WorkflowEvent) => void): () => void;
}
export interface DesktopAPI {
	setExitState(draft: boolean, work: boolean): Promise<void>;
	externalAgents: DesktopExternalAgentsAPI;
	extendSubscriptionWait(id: string): Promise<boolean>;
	subscriptionRendered(id: string): Promise<void>;
	cancelChatgptLogin(): Promise<void>;
	chatgptStatus(login?: boolean, refresh?: boolean, transport?: import("./chatgpt-types.ts").SubscriptionTransport, profile?: string): Promise<import("./chatgpt-types.ts").SubscriptionStatus>;
	multiCatalog(mode?: "auto" | "refresh"): Promise<import("./multi-profiles.ts").MultiCatalog>;
	verifyMultiResource(key: string): Promise<import("./multi-profiles.ts").ModelAccess>;
	updateMultiProfile(action: import("./multi-profiles.ts").ProfileAction): Promise<Snapshot>;
	agents: DesktopAgentsAPI;
	mcp: DesktopMcpAPI;
	hooks: DesktopHooksAPI;
	skills: DesktopSkillsAPI;
	tools: DesktopToolsAPI;
	permissions: DesktopPermissionsAPI;
	sessions: DesktopSessionAPI;
	git: DesktopGitAPI;
	terminals: DesktopTerminalAPI;
	tasks: DesktopTaskAPI;
	worktrees: DesktopWorktreeAPI;
	todos: DesktopTodosAPI;
	monitors: DesktopMonitorsAPI;
	remoteJobs: {
		list(conversationId: string): Promise<RemoteJobRecord[]>;
		track(conversationId: string, input: Omit<Extract<RemoteJobTrackInput, { kind: "kaggle-notebook" }>, "conversationId" | "projectDir"> |
			Omit<Extract<RemoteJobTrackInput, { kind: "kaggle-submission" }>, "conversationId" | "projectDir">): Promise<RemoteJobRecord>;
		refresh(conversationId: string, id: string): Promise<RemoteJobRecord | undefined>;
		untrack(conversationId: string, id: string): Promise<boolean>;
		onChange(listener: () => void): () => void;
	};
	cron: DesktopCronAPI;
	teams: DesktopTeamsAPI;
	workflow: DesktopWorkflowAPI;
	grail: DesktopGrailAPI;
	werewolf: DesktopWerewolfAPI;
	snapshot(): Promise<Snapshot>;
	openProject(): Promise<Snapshot | null>;
	selectProject(path: string): Promise<Snapshot>;
	setProjectTrust(input: { project: string; decision: ProjectTrustDecision }): Promise<Snapshot>;
	newConversation(): Promise<Snapshot>;
	selectConversation(id: string): Promise<Snapshot>;
	renameConversation(id: string, title: string): Promise<Snapshot>;
	updateConversationMeta(id: string, patch: ConversationMetaPatch): Promise<Snapshot>;
	addDir(conversationId: string, dirPath: string): Promise<{ snapshot: Snapshot; added: string }>;
	removeDir(conversationId: string, dirPath: string): Promise<Snapshot>;
	startGoal(conversationId: string, input: { objective: string; maxTurns?: number; maxCostUsd?: number }): Promise<Snapshot>;
	stopGoal(conversationId: string): Promise<Snapshot>;
	/** Removes the conversation from the list and moves its Pi session file to Trash when unreferenced. */
	removeConversation(id: string): Promise<Snapshot>;
	removeConversations(ids: string[]): Promise<{
		snapshot: Snapshot;
		removed: string[];
		skipped: Array<{ id: string; reason: string }>;
	}>;
	command(command: Command, conversationId?: string): Promise<unknown>;
	sendPrompt(id: string, draft: ComposerDraft, streamingBehavior?: "steer" | "followUp", requestId?: string): Promise<DesktopPromptResult>;
	promptStatus(id: string, requestId: string): Promise<PromptStatus>;
	actOnQueue(id: string, action: QueueAction, transferId?: string): Promise<QueueActionResult>;
	respond(response: RpcExtensionUIResponse, conversationId?: string): Promise<void>;
	files(path: string): Promise<FileEntry[]>;
	searchFiles(conversationId: string, query: string, preferredDirectory?: string): Promise<FileEntry[]>;
	checkFileReferences(conversationId: string, paths: string[]): Promise<FileReferenceAvailability[]>;
	readFile(path: string): Promise<{ path: string; content: string }>;
	readToolOutput(conversationId: string, id: string, offset?: number): Promise<import("./tool-output-types.ts").ToolOutputPage>;
	workspace(): Promise<Workspace>;
	createDraftPullRequest(conversationId: string, draft: DraftPullRequest): Promise<{ url: string; number: number }>;
	pullRequest(conversationId: string, number?: number): Promise<PullRequestStatus | null>;
	setPullRequestAutoMerge(conversationId: string, number: number, enabled: boolean, method?: PullRequestMergeMethod): Promise<PullRequestStatus | null>;
	pullRequestComments(conversationId: string, number: number): Promise<PullRequestComment[]>;
	diff(path: string): Promise<string>;
	gitStage(paths?: string[], conversationId?: string): Promise<Workspace>;
	gitUnstage(paths?: string[], conversationId?: string): Promise<Workspace>;
	gitDiscardPreview(input: GitDiscardInput): Promise<{ version: string }>;
	gitDiscard(input: GitDiscardInput & { expectedVersion: string }): Promise<GitDiscardResult>;
	gitCommit(message: string, conversationId?: string, expectedStagedVersion?: string): Promise<GitCommitResult>;
	draftCommitMessage?(conversationId?: string): Promise<GitCommitDraft>;
	readMemory(conversationId?: string): Promise<MemoryFileEntry[]>;
	writeMemory(file: "AGENTS.md" | "CLAUDE.md", content: string): Promise<MemoryFileEntry>;
	contextReport(conversationId?: string): Promise<ContextBreakdown>;
	createMemoryRule(relativePath: string, content: string, conversationId: string): Promise<ContextMemorySource>;
	writeMemoryFile(relativePath: string, content: string, conversationId?: string): Promise<ContextMemorySource>;
	deleteMemoryRule(relativePath: string, conversationId?: string): Promise<ContextBreakdown>;
	readPlan(conversationId?: string): Promise<PlanFileState>;
	writePlan(content: string, conversationId?: string): Promise<PlanFileState>;
	btw(question: string, conversationId: string): Promise<BtwResult>;
	onAuxiliaryCosts?(listener: (event: { conversationId: string; costs: AuxiliaryCosts }) => void): () => void;
	checkPreview(url: string, mobile: boolean): Promise<PreviewCheck>;
	/** True when something answers on the local preview address. */
	probePreview(url: string): Promise<boolean>;
	defaultPreviewUrl(conversationId: string): Promise<string>;
	kaggleBrowser: {
		open(input: { conversationId: string; url: string }): Promise<void>;
		onSelection(listener: (selection: import("./kaggle-browser.ts").KaggleSelection) => void): () => void;
	};
	inspectCode(conversationId: string, path: string, at?: CodePosition): Promise<CodeIntelligence>;
	sandboxStatus(): Promise<SandboxStatus>;
	/** Local environment diagnosis (/doctor); no network or model requests. */
	doctor(): Promise<DoctorReport>;
	/** Token usage and cost by local day and model across all desktop sessions (/stats); local files only. */
	usageStats(input?: { days?: number }): Promise<UsageStatsReport>;
	/** Opens the local log directory in the system file manager, creating it if missing. */
	openLogDirectory(): Promise<void>;
	/** Built-in plus discovered custom output styles for the active project. */
	outputStyles(): Promise<OutputStyleInfo[]>;
	/** Opens an absolute path inside a known project or worktree in the configured editor. */
	openInEditor(input: { path: string; line?: number }): Promise<void>;
	importClaudePermissions(): Promise<ClaudePermissionsSyncResult>;
	exportClaudePermissions(): Promise<ClaudePermissionsSyncResult>;
	saveSettings(settings: {
		modelBudgets?: import("./model-budget.ts").ModelBudget[];
		chatgptModel?: string | null;
		chatgptTransport?: import("./chatgpt-types.ts").SubscriptionTransport;
		chatgptWindow?: number | null;
		agentDir?: string;
		permission: PermissionMode;
		theme: Settings["theme"];
		sandbox?: boolean;
		sandboxOffline?: boolean;
		notifications?: boolean;
		subagentDefaultBackground?: boolean;
		foregroundSubagentTimeoutMs?: number;
		forkSubagent?: boolean;
		confineSubagentBash?: boolean;
		maxSubagentDepth?: number;
		maxConcurrentSubagents?: number;
		cronEnabled?: boolean;
		agentTeams?: boolean;
		modelRouting?: ModelRouting;
		autoRoute?: boolean;
		/** null clears the multi tier configuration. */
		multiAgent?: MultiAgentSettings | null;
		proxy?: string;
		noProxy?: string;
		caFile?: string;
		allowProxyFakeIp?: boolean;
		maxCostUsd?: number | null;
		minBalance?: number | null;
		/** null clears; the conversation model is used then. */
		grailEnabled?: boolean;
		werewolfEnabled?: boolean;
		rigorEnabled?: boolean;
		grailModel?: { provider: string; id: string } | null;
		/** null resets to the default. */
		grailMaxCost?: number | null;
		/** null resets to the default. */
		grailTimeoutSec?: number | null;
		disableAllHooks?: boolean;
		/** null clears the fallback model. */
		fallbackModel?: { provider: string; id: string } | null;
		/** null or "default" clears the style. */
		outputStyle?: string | null;
		editor?: EditorChoice;
		/** Absent leaves the stored skin unchanged; "default" clears it. */
		skin?: SkinChoice;
		statusBalance?: boolean;
		webSearchEnabled?: boolean;
		/** Empty string clears the dedicated DeepSeek Search API key; undefined leaves it unchanged. */
		webSearchApiKey?: string;
		provider?: Provider;
		mode?: ConnectionMode;
		apiKey?: string;
		keyCommand?: string;
		headers?: Record<string, string>;
		useAsDefault?: boolean;
		baseUrl?: string;
		modelId?: string;
		api?: ConnectionProtocol;
	}): Promise<Snapshot>;
	testConnection(input: ConnectionInput): Promise<ConnectionTestResult>;
	providerBalance(input: ConnectionInput): Promise<ProviderBalanceResult>;
	exportConversation(): Promise<string | null>;
	searchConversations?(query: string): Promise<SessionContentSearchResult>;
	onMenuAction?(listener: (action: DesktopMenuAction) => void): () => void;
	onEvent(listener: (event: DesktopEvent) => void): () => void;
}
export type { RpcSessionState, SessionStats, RpcExtensionUIRequest, RpcExtensionUIResponse };
declare global {
	interface Window {
		pi: DesktopAPI;
	}
}
