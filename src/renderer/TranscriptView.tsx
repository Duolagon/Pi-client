import { subscriptionId } from "../subscription-trace.ts";
import { isReadOnlyProbe } from "../verification-command.ts";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { executionNotice, foregroundNotice, type ExecutionNotice } from "./execution-notice.ts";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { copyText } from "./clipboard.ts";
import { commandLogNotice } from "../command-log.ts";
import { subscriptionReceiptDetails } from "./subscription-labels.ts";
import { unconfirmedSubscriptionUsage } from "../model-budget.ts";
import { sessionDollars } from "../session-usage.ts";
import {
	approvalToolId, backgroundRead, isExecutionStep, outputLimitNotice, promptText, stepDuration, summarizeSteps, summarizeTurn, toolBodyFallback, toolOutcome,
	type ExecutionStep, type ToolOutcome,
} from "./transcript-presentation.ts";
import { answerTime, subscriptionHistory, transcriptRows, type TranscriptRow } from "./transcript-index.ts";
import { TranscriptWindow, useDisclosure, type TranscriptNavigation } from "./TranscriptWindow.tsx";
import "./transcript.css";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowDownToLine, Bot, Check, CircleAlert, ChevronRight, Copy, ExternalLink, Eye, FilePen, FileText, GitFork, Globe, ListChecks, RotateCcw, Search, ShieldCheck, Sparkles, Square, Terminal as TerminalIcon } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import { AnimatedDetails, SmoothCollapse } from "./SmoothCollapse.tsx";
import { formatCompactDuration, formatCompactTokens, formatTaskProgressSummary } from "../delegation-format.ts";
import { formatRunningToolTimer } from "../task-eta.ts";
import type { DesktopTask, ExternalTask, Message, MonitorRecord, TaskProgress } from "../shared.ts";
import type { Transcript, ToolProgress } from "./messages.ts";
import { CodeLines, InlineEditDiff } from "./DiffView.tsx";
import { summarizeLineChanges, type LineChangeCounts } from "./diff-lines.ts";
import { highlightCode, inferLangFromPath } from "./highlight.tsx";
import { LanguageGlyph } from "./LanguageGlyph.tsx";
import { renderChildrenWithMath } from "./MathView.tsx";
import { MermaidDiagram, parseMermaidDiagram } from "./MermaidDiagram.tsx";
import { prefersReducedMotion } from "./Presence.tsx";
import { advanceSafeStreamLength } from "./stream-smoother.ts";
import { SwarmHexGlyph } from "./SwarmCommandDeck.tsx";
import { messageTypeLabel, parseTeammateMessagePayload } from "./swarm-topology.ts";
import { collectVerificationEvidence, scoreTurn, type QualityVerdict, type VerificationCheck } from "./quality-verdict.ts";
import type { WerewolfReview } from "../werewolf-types.ts";
import { WerewolfBadge, WerewolfBrief, WerewolfCalloutStrip, WerewolfReportDialog, type DisputeWerewolfClaim, type JumpToWerewolf, type ReplayWerewolfClaim } from "./WerewolfReport.tsx";
import { replyAnchors, werewolfReviewForReply } from "./werewolf-view.ts";
import { OmenGlyph } from "./GrailIcons.tsx";
import { RunningStepDetail, TriadMark } from "./LightMotion.tsx";
import { expectsToolUse } from "../execution-status.ts";
import { isDesktopWorkspaceContext } from "../file-references.ts";
import { toolOutputReference } from "../tool-output-types.ts";
import { ArchivedToolOutput } from "./ArchivedToolOutput.tsx";
import { AgentRows, type AgentCall } from "./AgentRows.tsx";
import { WorkflowTree } from "./WorkflowTree.tsx";
import { ranOnUltracode } from "../coding-tier.ts";
import { TodoUpdateRow } from "./TodoChecklist.tsx";
import { confirmedTodoHistory, type TodoHistory } from "./todo-list.ts";
import { stripAnsi } from "./ansi.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import type { WorkflowRecord } from "../workflow-types.ts";
import {
	BlindZoneMotif,
	DualVectorFoilMeter,
	HoloScreenMotif,
	ShooterFarmerLattice,
	SoapBoatReproButton,
	ThreeTalesProvenanceBar,
	TurnFourDimDiagnostics,
	TurnFourDimDiagnosticsTrigger,
	type TurnDiagStepSample,
} from "./three-body-motifs.tsx";

type Assistant = Extract<Message, { role: "assistant" }>;
type ImagePreview = { src: string; alt: string };

function ImageThumbnail({
	src,
	alt,
	previewLabel,
	className,
	onZoom,
}: ImagePreview & { previewLabel: string; className?: string; onZoom?: (image: ImagePreview) => void }) {
	const image = <img className={className} src={src} alt={alt} />;
	if (!onZoom) return image;
	return (
		<button
			type="button"
			className="cc-zoomable-img"
			aria-label={`放大预览：${previewLabel}`}
			title="放大预览"
			onClick={(event) => {
				event.currentTarget.focus({ preventScroll: true });
				onZoom({ src, alt: previewLabel });
			}}
		>
			{image}
		</button>
	);
}

function formatTime(timestamp: number): string {
	return new Date(timestamp).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatTokens(count: number): string {
	if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
	return String(count);
}

/** Line count that ignores a single trailing newline, so a 3-line file reads "3 lines". */
function countLines(text: string): number {
	return text.replace(/\r?\n$/, "").split("\n").length;
}

const copyActions = {
	prompt: "复制提示词",
	query: "复制查询提示词",
	reply: "复制回复 Markdown",
	code: "复制代码",
	command: "复制命令",
	output: "复制输出",
	preview: "复制预览",
};

function TranscriptCopy({ text, kind }: { text: string; kind: keyof typeof copyActions }) {
	const [feedback, setFeedback] = useState<"done" | "failed" | null>(null);
	const operation = useRef(0);
	const timer = useRef<number | undefined>(undefined);
	useEffect(() => {
		setFeedback(null);
		return () => {
			operation.current++;
			window.clearTimeout(timer.current);
		};
	}, [text]);
	if (!text.trim()) return null;
	const copy = async () => {
		const id = ++operation.current;
		window.clearTimeout(timer.current);
		const ok = await copyText(text).catch(() => false);
		if (id !== operation.current) return;
		setFeedback(ok ? "done" : "failed");
		timer.current = window.setTimeout(() => setFeedback(null), ok ? 1800 : 3200);
	};
	const label = copyActions[kind];
	const idleText = kind === "prompt" ? "" : kind === "reply" || kind === "code" ? "复制" : label;
	const message = feedback === "done" ? "已复制" : feedback === "failed" ? "复制失败" : "";
	const Icon = feedback === "done" ? Check : feedback === "failed" ? CircleAlert : Copy;
	const className = kind === "reply" ? "cc-meta-action" : kind === "prompt" ? "cc-prompt-copy" : "cc-codeblock-copy";
	return (
		<>
			<button
				type="button"
				data-copy-state={feedback ?? "idle"}
				className={`${className}${feedback === "done" ? " is-copied" : feedback === "failed" ? " is-failed" : ""}`}
				title={feedback === "failed" ? "复制失败，点击重试" : kind === "prompt" && message ? message : label}
				aria-label={kind === "reply" ? undefined : label}
				onClick={copy}
			>
				<span key={feedback ?? "idle"} className="cc-copy-icon-morph" aria-hidden="true">
					<Icon size={13} aria-hidden="true" />
				</span>
				<span>{message || idleText}</span>
			</button>
			<span role="status" className="cc-visually-hidden" aria-atomic="true">{message}</span>
		</>
	);
}

const SHELL_LANGS = new Set(["bash", "sh", "zsh", "shell", "console"]);

function parseMarkdownFileHref(href: string): { path: string; line?: number } | undefined {
	if (!href || /^(?:https?:|mailto:|tel:|javascript:|data:|#)/i.test(href)) return undefined;
	let clean = href;
	if (clean.startsWith("file://")) {
		try {
			clean = decodeURIComponent(new URL(clean).pathname);
		} catch {
			clean = clean.slice(7);
		}
	} else {
		try {
			clean = decodeURIComponent(clean);
		} catch {
			// keep raw
		}
	}
	const hashMatch = /^(.*?)#L(\d+)(?:-L?\d+)?$/i.exec(clean);
	if (hashMatch && hashMatch[1]) {
		return { path: hashMatch[1], line: Number(hashMatch[2]) };
	}
	clean = clean.split("#", 1)[0];
	const colonMatch = /^(.*?):(\d+)(?::\d+)?$/.exec(clean);
	if (colonMatch && colonMatch[1]) {
		return { path: colonMatch[1], line: Number(colonMatch[2]) };
	}
	return clean ? { path: clean } : undefined;
}

function CodeBlock({
	className,
	children,
	forceExpand = false,
	onRunInTerminal,
}: {
	className?: string;
	children?: ReactNode;
	forceExpand?: boolean;
	onRunInTerminal?: (cmd: string) => void;
}) {
	const [wrapped, setWrapped] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [showMermaidSource, setShowMermaidSource] = useState(false);
	const match = /language-([^\s]+)/.exec(className || "");
	const rawLang = match?.[1] || "text";
	const colonIdx = rawLang.indexOf(":");
	const langPart = colonIdx >= 0 ? rawLang.slice(0, colonIdx) : rawLang;
	const fileHint = colonIdx >= 0 ? rawLang.slice(colonIdx + 1) : undefined;
	const lang = (langPart || inferLangFromPath(fileHint) || "text").toLowerCase();
	const raw = String(children ?? "").replace(/\n$/, "");
	const lineCount = countLines(raw);
	const collapsible = lineCount > 45;
	const isExpanded = expanded || forceExpand;
	const canRun = Boolean(onRunInTerminal && SHELL_LANGS.has(lang) && raw.trim());
	const mermaidChart = useMemo(() => (lang === "mermaid" ? parseMermaidDiagram(raw) : null), [lang, raw]);

	const highlighted = useMemo(() => highlightCode(raw, lang), [raw, lang]);
	const codeLabel = `${fileHint ? `${lang} · ${fileHint}` : lang}${lineCount > 6 ? ` · ${lineCount} 行` : ""}`;
	const toggleRef = useRef<HTMLButtonElement>(null);
	const restoreToggle = useRef(false);
	useLayoutEffect(() => {
		if (!restoreToggle.current) return;
		restoreToggle.current = false;
		toggleRef.current?.scrollIntoView({ block: "nearest" });
	}, [isExpanded]);

	return (
		<div className={`cc-codeblock ${wrapped ? "is-wrapped" : ""} ${collapsible && !isExpanded ? "is-collapsed" : ""}`.trim()}>
			<div className="cc-codeblock-head">
				<LanguageGlyph lang={lang} fileHint={fileHint} />
				<span className="cc-codeblock-lang" title={codeLabel}>{codeLabel}</span>
				<div className="cc-codeblock-actions">
					{mermaidChart && (
						<button
							type="button"
							className={`cc-codeblock-copy ${!showMermaidSource ? "active" : ""}`.trim()}
							onClick={() => setShowMermaidSource((v) => !v)}
							aria-pressed={!showMermaidSource}
							title="在矢量流程图预览与 Mermaid 源码之间切换"
						>
							<span>{showMermaidSource ? "图表预览" : "查看源码"}</span>
						</button>
					)}
					{canRun && (
						<button
							type="button"
							className="cc-codeblock-copy"
							onClick={() => onRunInTerminal?.(raw.trim().replace(/^\$\s+/gm, ""))}
							title="将此命令填入底部集成终端"
						>
							<TerminalIcon size={12} />
							<span>填入终端</span>
						</button>
					)}
					{(!mermaidChart || showMermaidSource) && (wrapped || raw.length > 80 || /[^\n]{32}/.test(raw)) && (
						<button
							type="button"
							className={`cc-codeblock-copy ${wrapped ? "active" : ""}`.trim()}
							onClick={() => setWrapped((v) => !v)}
							title="切换代码自动换行"
							aria-pressed={wrapped}
						>
							<span>{wrapped ? "取消换行" : "自动换行"}</span>
						</button>
					)}
					<TranscriptCopy kind="code" text={raw} />
				</div>
			</div>
			{mermaidChart && !showMermaidSource ? (
				<MermaidDiagram chart={mermaidChart} />
			) : (
				<>
					<pre>
						<code className={className}>{highlighted}</code>
					</pre>
					{collapsible && !forceExpand && (
						<button
							type="button"
							className="cc-codeblock-expand"
							ref={toggleRef}
							aria-expanded={isExpanded}
							onClick={() => {
								restoreToggle.current = isExpanded;
								setExpanded(!isExpanded);
							}}
						>
							{isExpanded ? "收起代码" : `展开全部 ${lineCount} 行`}
						</button>
					)}
				</>
			)}
		</div>
	);
}

const REMARK_PLUGINS = [remarkGfm];

function StreamedMarkdown({
	text,
	streaming,
	reviewOffset,
	forceExpand,
	onOpenPreview,
	onRunInTerminal,
	onOpenFile,
}: {
	text: string;
	streaming: boolean;
	reviewOffset?: number;
	forceExpand?: boolean;
	onOpenPreview?: (url: string) => void;
	onRunInTerminal?: (cmd: string) => void;
	onOpenFile?: OpenFileHandler;
}) {
	const [shownLen, setShownLen] = useState(() => text.length);

	useEffect(() => {
		if (
			!streaming ||
			prefersReducedMotion() ||
			(typeof document !== "undefined" && document.documentElement.dataset.deepSea === "active")
		) {
			setShownLen(text.length);
			return;
		}
		if (text.length <= shownLen) {
			if (text.length < shownLen) setShownLen(text.length);
			return;
		}
		const raf = requestAnimationFrame(() => {
			setShownLen((prev) => advanceSafeStreamLength(text, prev));
		});
		return () => cancelAnimationFrame(raf);
	}, [text, streaming, shownLen]);

	const visibleText =
		!streaming || prefersReducedMotion()
			? text
			: shownLen >= text.length
				? text
				: text.slice(0, Math.max(1, shownLen));

	return (
		<MarkdownContent
			text={visibleText}
			reviewOffset={reviewOffset}
			forceExpand={forceExpand}
			onOpenPreview={onOpenPreview}
			onRunInTerminal={onRunInTerminal}
			onOpenFile={onOpenFile}
		/>
	);
}

const MarkdownContent = memo(function MarkdownContent({
	text,
	reviewOffset,
	forceExpand = false,
	onOpenPreview,
	onRunInTerminal,
	onOpenFile,
}: {
	text: string;
	reviewOffset?: number;
	forceExpand?: boolean;
	onOpenPreview?: (url: string) => void;
	onRunInTerminal?: (cmd: string) => void;
	onOpenFile?: OpenFileHandler;
}) {
	const components = useMemo<Components>(
		() => ({
			p({ node, children, ...props }) {
				return <p {...props} {...sourceRange(reviewOffset, node?.position)}>{renderChildrenWithMath(children)}</p>;
			},
			li({ node, children, ...props }) {
				return <li {...props} {...sourceRange(reviewOffset, node?.position)}>{renderChildrenWithMath(children)}</li>;
			},
			td({ node, children, ...props }) {
				return <td {...props} {...sourceRange(reviewOffset, node?.position)}>{renderChildrenWithMath(children)}</td>;
			},
			th({ node: _node, children, ...props }) {
				return <th {...props}>{renderChildrenWithMath(children)}</th>;
			},
			pre({ children }) {
				return <>{children}</>;
			},
			table({ node: _node, ...props }) {
				return (
					<div className="cl-table-scroll">
						<table {...props} />
					</div>
				);
			},
			a({ href, children, node: _node, ...props }) {
				const isLocal = typeof href === "string" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(href);
				if (isLocal && onOpenPreview && href) {
					return (
						<a
							href={href}
							onClick={(event) => {
								event.preventDefault();
								onOpenPreview(href);
							}}
							{...props}
						>
							{children}
						</a>
					);
				}
				const fileLink = typeof href === "string" && onOpenFile ? parseMarkdownFileHref(href) : undefined;
				if (fileLink && onOpenFile) {
					return (
						<a
							className="cc-file-link"
							data-file-ext={inferLangFromPath(fileLink.path)}
							title={fileLink.line ? "按住 ⌘ 或 Ctrl 点击，在外部编辑器中打开" : undefined}
							href={href}
							onClick={(event) => {
								event.preventDefault();
								onOpenFile(fileLink.path, fileLink.line, event.metaKey || event.ctrlKey ? undefined : "link");
							}}
							{...props}
						>
							{children}
						</a>
					);
				}
				return (
					<a href={href} target="_blank" rel="noreferrer" {...props}>
						{children}
					</a>
				);
			},
			code({ className, children, node: _node, ...props }) {
				const isBlock = Boolean(className) || String(children).includes("\n");
				if (isBlock) {
					return (
						<CodeBlock className={className} forceExpand={forceExpand} onRunInTerminal={onRunInTerminal}>
							{children}
						</CodeBlock>
					);
				}
				return (
					<code className={className} {...props}>
						{children}
					</code>
				);
			},
		}),
		[forceExpand, onOpenFile, onOpenPreview, onRunInTerminal, reviewOffset],
	);
	return (
		<div className="cl-markdown">
			<ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
				{text}
			</ReactMarkdown>
		</div>
	);
});

function sourceRange(offset?: number, position?: { start: { offset?: number }; end: { offset?: number } }) {
	if (offset === undefined || position?.start.offset === undefined || position.end.offset === undefined) return {};
	return { "data-ww-start": offset + position.start.offset, "data-ww-end": offset + position.end.offset };
}

const noticeStatusLabel: Record<string, string> = { completed: "已完成", failed: "失败", stopped: "已停止" };
const noticeStopLabel: Record<string, string> = { user_stop: "用户停止", restart: "应用重启" };
const checkStatusLabel: Record<VerificationCheck["status"], string> = {
	passed: "通过",
	uncertain: "结果待核验",
	failed: "未通过",
	pending: "未记录退出结果",
	stale: "早于后续改动",
	stopped: "已停止",
	timed_out: "已超时",
};

const ThinkingBlock = memo(function ThinkingBlock({
	disclosureId,
	thinking,
	active,
	forceExpand = false,
	onOpenPreview,
	onOpenFile,
}: {
	disclosureId: string;
	thinking: string;
	active: boolean;
	forceExpand?: boolean;
	onOpenPreview?: (url: string) => void;
	onOpenFile?: OpenFileHandler;
}) {
	const [open, setOpen] = useDisclosure(`thought-${disclosureId}`, false);
	const [elapsedSec, setElapsedSec] = useState(0);
	useEffect(() => {
		if (!active) return;
		const start = Date.now();
		setElapsedSec(0);
		const timer = window.setInterval(() => {
			setElapsedSec(Math.max(1, Math.floor((Date.now() - start) / 1000)));
		}, 1000);
		return () => window.clearInterval(timer);
	}, [active]);

	const lineCount = countLines(thinking);
	const latestPreview = useMemo(() => {
		if (!active) return "";
		const lines = thinking
			.split("\n")
			.map((line) => line.replace(/^[#>*`\-\s]+/, "").trim())
			.filter(Boolean);
		return (lines[lines.length - 1] ?? "").slice(0, 72);
	}, [active, thinking]);

	return (
		<AnimatedDetails
			className={`cl-think ${active ? "thinking-active" : ""}`}
			open={Boolean(open || forceExpand)}
			onToggleOpen={setOpen}
			summary={
				<>
					<span className={`cc-think-glyph ${active ? "pulse" : ""}`}>∴</span>
					<span className="cc-think-label">
						{active ? `正在思考${elapsedSec > 0 ? ` ${elapsedSec}s` : ""}…` : `思考过程 · ${lineCount} 行`}
					</span>
					{active && latestPreview && <span className="cc-think-preview">{latestPreview}</span>}
					<ChevronRight size={12} className="cl-tool-chevron" />
				</>
			}
		>
			<div className="cc-think-body">
				<MarkdownContent text={thinking} forceExpand={forceExpand} onOpenPreview={onOpenPreview} onOpenFile={onOpenFile} />
			</div>
		</AnimatedDetails>
	);
});

/** Background sub-agent result delivered into this conversation; the report is untrusted Markdown. */
function TaskNotificationCard({ details, onOpenTask }: { details: unknown; onOpenTask?: (taskId: string) => void }) {
	const info = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
	const str = (value: unknown) => (typeof value === "string" ? value : undefined);
	const status = str(info.status) ?? "completed";
	const taskId = str(info.task_id);
	const description = str(info.description) ?? taskId ?? "子 Agent";
	const kind = str(info.executor) ?? str(info.subagent_type);
	const result = str(info.result) ?? "";
	const error = str(info.error);
	const duration = typeof info.duration_ms === "number" && Number.isFinite(info.duration_ms) ? info.duration_ms : undefined;
	const stopReason = str(info.stop_reason);
	const meta = [
		kind,
		duration !== undefined ? `耗时 ${duration >= 60000 ? `${Math.round(duration / 60000)} 分钟` : `${Math.max(1, Math.round(duration / 1000))} 秒`}` : undefined,
		info.partial === true ? "达到轮次上限，结果不完整" : undefined,
		info.truncated === true ? "结果已截断" : undefined,
		stopReason && noticeStopLabel[stopReason] ? noticeStopLabel[stopReason] : undefined,
		Array.isArray(info.flagged) && info.flagged.length ? "含疑似指令内容，已作为数据处理" : undefined,
	].filter(Boolean);
	return (
		<AnimatedDetails
			className="cl-tool done"
			summary={
				<>
					<span className={`cc-dot ${status === "completed" ? "ok" : status === "failed" ? "err" : ""}`} />
					<span className="cc-tool-head">
						<span className="cc-tool-verb">子 Agent</span>
						<span className="cl-tool-name cl-tool-name-free">{description}</span>
						<span className={`cc-task-notice-status ${status}`}>{noticeStatusLabel[status] ?? status}</span>
					</span>
					<ChevronRight size={13} className="cl-tool-chevron" />
				</>
			}
		>
			<div className="cl-tool-body">
				<div className="cc-summary-pad">
					{meta.length > 0 && <p className="cc-task-notice-meta">{meta.join(" · ")}</p>}
					{error && <p className="live-error">{error}</p>}
					{result ? <MarkdownContent text={result} /> : <p className="subtle-note">子 Agent 没有返回文本结果。</p>}
					{taskId && onOpenTask && (
						<button type="button" className="cc-mini-btn" onClick={() => onOpenTask(taskId)}>
							查看任务
						</button>
					)}
				</div>
			</div>
		</AnimatedDetails>
	);
}

export function TranscriptView({
	transcript: state,
	todoHistory: providedTodoHistory,
	tasks = [],
	externalTasks = [],
	taskProgressMap = {},
	workflows = [],
	ultracodeTurns,
	onOpenTask,
	onBackgroundTask,
	onStopTask,
	onStopWorkflow,
	onResumeWorkflow,
	onRewindPrompt,
	onForkPrompt,
	onEditPrompt,
	onContinueDraft,
	retryUsage,
	entryIds,
	assistantEntryIds,
	werewolfReviews,
	onReplayWerewolf,
	onDisputeWerewolf,
	onJumpWerewolf,
	onConfrontWerewolf,
	openWerewolfId,
	onOpenWerewolfChange,
	checkpointIds,
	backgroundMonitors,
	approvalTool,
	onRerunCheck,
	onOpenPreview,
	onOpenFile,
	rows,
	navigation,
}: {
	transcript: Transcript;
	todoHistory?: TodoHistory;
	tasks?: DesktopTask[];
	externalTasks?: ExternalTask[];
	taskProgressMap?: Record<string, TaskProgress>;
	/** Workflow runs of this conversation; a run is rendered at its WorkflowRun tool call. */
	workflows?: WorkflowRecord[];
	/** When the conversation ran on ultracode, so the prompts sent then carry a marker. */
	ultracodeTurns?: ReadonlyArray<{ from: number; to?: number }>;
	onOpenTask?: (taskId: string) => void;
	onBackgroundTask?: (taskId: string) => void;
	onStopTask?: (taskId: string, kind: "pi" | "external") => void;
	onStopWorkflow?: (workflowId: string) => void;
	onResumeWorkflow?: (workflowId: string) => void;
	onRewindPrompt?: (checkpointId: string) => void;
	onForkPrompt?: (entryId: string) => void;
	onEditPrompt?: (entryId: string) => void;
	onContinueDraft?: (prompt: string) => void;
	retryUsage?: ReadonlyMap<number, readonly { usage?: Assistant["usage"] }[]>;
	entryIds?: Record<number, string>;
	assistantEntryIds?: Record<number, string>;
	werewolfReviews?: readonly WerewolfReview[];
	onReplayWerewolf?: ReplayWerewolfClaim;
	onDisputeWerewolf?: DisputeWerewolfClaim;
	onJumpWerewolf?: JumpToWerewolf;
	onConfrontWerewolf?: (prompt: string) => void;
	openWerewolfId?: string;
	onOpenWerewolfChange?: (id?: string) => void;
	checkpointIds?: Record<string, string>;
	backgroundMonitors?: readonly MonitorRecord[];
	approvalTool?: string;
	onRerunCheck?: (command: string) => void;
	onOpenPreview?: (url: string) => void;
	/** Opens a tool's file path in the configured external editor. */
	onOpenFile?: OpenFileHandler;
	rows?: TranscriptRow[];
	navigation?: TranscriptNavigation;
}) {
	const [lightbox, setLightbox] = useState<ImagePreview | null>(null);
	const [openDiagKeys, setOpenDiagKeys] = useState<Set<string>>(() => new Set());
	const toggleDiag = (key: string) => {
		setOpenDiagKeys((cur) => {
			const next = new Set(cur);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};
	const [internalWerewolfId, setInternalWerewolfId] = useState<string>();
	const werewolfReportId = openWerewolfId !== undefined ? openWerewolfId : internalWerewolfId;
	const setWerewolfReportId = (next?: string) => {
		setInternalWerewolfId(next);
		onOpenWerewolfChange?.(next);
	};
	const werewolfReport = werewolfReviews?.find((review) => review.id === werewolfReportId);
	const todoHistory = useMemo(() => providedTodoHistory ?? confirmedTodoHistory(state.messages), [providedTodoHistory, state.messages]);
	const verificationEvidence = useMemo(() => collectVerificationEvidence(state.messages, backgroundMonitors), [state.messages, backgroundMonitors]);
	const messageIndices = useMemo(() => new Map(state.messages.map((message, index) => [message, index])), [state.messages]);
	const toolResultsById = useMemo(() => {
		const map = new Map<string, Extract<Message, { role: "toolResult" }>>();
		for (const msg of state.messages) {
			if (msg.role === "toolResult" && msg.toolName !== "TodoWrite") map.set(msg.toolCallId, msg);
		}
		return map;
	}, [state.messages]);
	const tasksByCallId = useMemo(() => {
		const map = new Map<string, DesktopTask | ExternalTask>();
		for (const t of externalTasks) {
			if (t.parentToolCallId) map.set(t.parentToolCallId, t);
		}
		for (const t of tasks) {
			if (t.parentToolCallId) map.set(t.parentToolCallId, t);
			if (t.turnCalls) {
				for (const cid of t.turnCalls) map.set(cid, t);
			}
		}
		return map;
	}, [tasks, externalTasks]);
	const workflowsByCallId = useMemo(() => {
		const map = new Map<string, WorkflowRecord>();
		for (const wf of workflows) {
			if (wf.toolCallId) map.set(wf.toolCallId, wf);
		}
		return map;
	}, [workflows]);
	const waitingToolId = approvalToolId(state, approvalTool);
	const allUnits = useMemo(() => rows ?? transcriptRows(state.messages), [rows, state.messages]);
	const pastErrors = useMemo(() => subscriptionHistory(allUnits, state.streamingIndex), [allUnits, state.streamingIndex]);
	return (
		<div className="cl-transcript">
			<TranscriptWindow rows={allUnits} navigation={navigation}>
			{(unit, index, expand) => {
				if (unit.kind === "user") {
					const message = unit.message;
					if (message.role === "custom" && message.customType === "desktop_process_capability") {
						const suggestion = asRecord(message.details).suggestion;
						return (
							<aside className="cc-process-hint" aria-label="本机进程查询提示">
								<CircleAlert size={15} aria-hidden="true" />
								<div>
									{typeof message.content === "string" ? message.content : "模型未尝试本机进程查询。"}
									{typeof suggestion === "string" && suggestion.length > 0 && suggestion.length <= 256 && (
										<div className="cc-process-suggestion">
											<span>{suggestion}</span>
											<TranscriptCopy kind="query" text={suggestion} />
										</div>
									)}
								</div>
							</aside>
						);
					}
					if (message.role === "custom" && message.customType === "desktop_rigor_gate") {
						const body = typeof message.content === "string" ? message.content : message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
						const [head, ...rest] = body.replace(/^\[严谨模式\]\s*/, "").split("\n");
						return (
							<aside className="cc-rigor-gate" aria-label="严谨模式验收">
								<ShieldCheck size={14} aria-hidden="true" />
								<div>
									<strong>严谨模式 · {head}</strong>
									{rest.filter(Boolean).map((line, i) => <p key={i}>{line}</p>)}
								</div>
							</aside>
						);
					}
					if (message.role === "custom" && message.customType === "desktop_task_notification") {
						return <TaskNotificationCard key={`tasknote-${message.timestamp}-${index}`} details={message.details} onOpenTask={onOpenTask} />;
					}
					if (message.role === "custom" && message.customType === "desktop_team_message") {
						const rawText =
							typeof message.content === "string"
								? message.content
								: message.content
										.filter((b) => b.type === "text")
										.map((b) => b.text)
										.join("\n");
						const parsed = parseTeammateMessagePayload(rawText, message.details);
						const isBroadcast = parsed.to === "*" || parsed.type === "broadcast";
						return (
							<aside key={`teammsg-${message.timestamp}-${index}`} className="cc-team-transcript-card" aria-label="蜂群团队协作消息">
								<div className="cc-swarm-msg-meta">
									<SwarmHexGlyph size={13} />
									<span className="cc-swarm-msg-route">
										@{parsed.from}{parsed.to ? ` → ${isBroadcast ? "📡 全员 (*)" : `@${parsed.to}`}` : ""}
									</span>
									<span className={`cc-swarm-msg-kind ${isBroadcast ? "is-broadcast" : parsed.type.startsWith("plan_approval") ? "is-approval" : ""}`.trim()}>
										{messageTypeLabel(parsed.type)}
									</span>
									{parsed.summary && <strong>{parsed.summary}</strong>}
								</div>
								{parsed.body && <div className="cc-swarm-msg-body">{parsed.body}</div>}
							</aside>
						);
					}
					const customCardMeta: Record<string, { verb: string; label: string }> = {
						desktop_task_result: { verb: "Subagent", label: "(后台任务结果回传)" },
						desktop_monitor_event: { verb: "Monitor", label: "(后台监听事件)" },
						desktop_shell_event: { verb: "Bash", label: "(后台命令结束)" },
						desktop_cron_wakeup: { verb: "Schedule", label: "(定时唤醒提醒)" },
						desktop_team_message: { verb: "Team", label: "(团队协作消息)" },
						desktop_workflow_event: { verb: "Workflow", label: "(工作流事件)" },
						desktop_model_fallback: { verb: "Model", label: "(已切换到备用模型)" },
						desktop_model_escalation: { verb: "Escalate", label: "(验证受阻，已临时升档强模型诊断)" },
					};
					const cardMeta = message.role === "custom" ? customCardMeta[message.customType] : undefined;
					if (message.role === "custom" && cardMeta) {
						const shell = message.customType === "desktop_shell_event"
							? backgroundRead({ content: [], isError: false, details: message.details }, undefined) : undefined;
						const text =
							typeof message.content === "string"
								? message.content
								: message.content
										.filter((b) => b.type === "text")
										.map((b) => b.text)
										.join("\n");
						return (
							<AnimatedDetails
								className={`cl-tool ${shell?.outcome ?? "done"}`}
								open={expand || undefined}
								summary={
									<>
										<span className={`cc-dot ${shell?.outcome === "error" ? "err" : shell?.outcome === "unknown" ? "unknown" : "ok"}`} />
										<span className="cc-tool-head">
											<span className="cc-tool-verb">{cardMeta.verb}</span>
											<span className="cl-tool-name cl-tool-name-free">{shell ? `后台命令 · ${shell.label}` : cardMeta.label}</span>
										</span>
										<ChevronRight size={13} className="cl-tool-chevron" />
									</>
								}
							>
								<div className="cl-tool-body">
									<div className="cc-summary-pad">
										<MarkdownContent text={text} />
									</div>
								</div>
							</AnimatedDetails>
						);
					}
					const entryId = entryIds?.[messageIndices.get(message) ?? -1];
					const checkpointId = entryId ? checkpointIds?.[entryId] : undefined;
					const plainUserText = promptText(message);
					const editEntryId = message.role === "user" && onEditPrompt ? entryId : undefined;
					const hasUserActions = Boolean(plainUserText.trim() || editEntryId || (entryId && onForkPrompt) || (entryId && onRewindPrompt && checkpointId));
					return (
						<div className="cl-msg cl-msg-user">
							{hasUserActions && (
								<div className="cc-user-actions">
									<TranscriptCopy kind="prompt" text={plainUserText} />
									{editEntryId && (
										<button
											type="button"
											title="编辑并重新发送"
											aria-label="编辑并重新发送"
											onClick={() => onEditPrompt?.(editEntryId)}
										>
											<FilePen size={12} />
										</button>
									)}
									{entryId && onForkPrompt && (
										<button type="button" title="从此处分叉对话" aria-label="从此处分叉对话" onClick={() => onForkPrompt(entryId)}>
											<GitFork size={12} />
										</button>
									)}
									{entryId && onRewindPrompt && checkpointId && (
										<button type="button" title="回滚到此检查点" aria-label="回滚到此检查点" onClick={() => onRewindPrompt(checkpointId)}>
											<RotateCcw size={12} />
										</button>
									)}
								</div>
							)}
							<div className="cl-user-bubble">
								<span className="cc-prompt-chevron" aria-hidden="true">
									&gt;
								</span>
								<div className="cc-prompt-body">
									{message.role === "user" && typeof message.timestamp === "number" && ranOnUltracode(ultracodeTurns, message.timestamp) && (
										<span className="cc-ultracode-badge cc-prompt-tier" title="这一轮按 ultracode 档位运行">ultracode</span>
									)}
									{typeof message.content === "string" ? (
										<p>{plainUserText}</p>
									) : (
										message.content.map((block, part) =>
											block.type === "text" ? (
												message.role === "user" && part > 0 && isDesktopWorkspaceContext(block.text) ? null : <p key={part}>{block.text}</p>
											) : (
												<ImageThumbnail
													key={part}
													alt="用户附件"
													previewLabel="用户附件预览"
													src={`data:${block.mimeType};base64,${block.data}`}
													onZoom={setLightbox}
												/>
											),
										)
									)}
								</div>
							</div>
						</div>
					);
				}
				if (unit.kind === "bash") {
					const message = unit.message;
					return (
						<ErrorBoundary key={`bash-${message.timestamp}-${index}`} variant="inline" label="命令输出">
							<InlineBashBlock message={message} forceExpand={expand} />
						</ErrorBoundary>
					);
				}
				if (unit.kind === "summary") {
					const message = unit.message;
					const summaryAnchors = allUnits
						.slice(Math.max(0, index - 4), Math.min(allUnits.length, index + 3))
						.filter((u) => u !== unit && u.kind === "user")
						.slice(0, 3)
						.map((u, aIdx) => ({
							key: `${u.key}-${aIdx}`,
							label: u.kind === "user" ? (promptText(u.message).slice(0, 26) || `对话节点 ${aIdx + 1}`) : `对话节点 ${aIdx + 1}`,
						}));
					return (
						<AnimatedDetails
							className="cl-tool done"
							open={expand || undefined}
							summary={
								<>
									<span className="cc-dot ok" />
									{message.role === "compactionSummary" ? (
										<>
											<span className="cc-tool-verb">压缩</span>
											<span className="cl-tool-name cl-tool-name-free">上下文摘要 · 压缩前 {message.tokensBefore.toLocaleString()} tokens</span>
										</>
									) : (
										<span className="cl-tool-name cl-tool-name-free">分支摘要</span>
									)}
									<ChevronRight size={13} className="cl-tool-chevron" />
								</>
							}
						>
							<div className="cl-tool-body">
								<div className="cc-summary-pad">
									{message.role === "compactionSummary" && (
										<DualVectorFoilMeter
											beforeTokens={message.tokensBefore}
											afterTokens={Math.max(24, Math.ceil(message.summary.length / 3.5))}
										/>
									)}
									<MarkdownContent text={message.summary} />
									<ThreeTalesProvenanceBar anchors={summaryAnchors} />
								</div>
							</div>
						</AnimatedDetails>
					);
				}
				const last = unit.messages[unit.messages.length - 1];
				const firstIndex = messageIndices.get(unit.messages[0]) ?? -1;
				const lastIndex = messageIndices.get(last) ?? -1;
				const isStreaming = state.streamingIndex !== null && state.streamingIndex >= firstIndex && state.streamingIndex <= lastIndex;
				const werewolfReview = !isStreaming && werewolfReviews?.length
					? werewolfReviewForReply(werewolfReviews, last.timestamp, assistantEntryIds?.[lastIndex]) : undefined;
				const usage = summarizeTurn(unit.messages, message => retryUsage?.get(messageIndices.get(message) ?? -1));
				const outputLimit = isStreaming ? undefined : outputLimitNotice(last);
				const { error: errorMessage, aborted } = usage;
				const pastError = pastErrors.get(lastIndex);
				const unconfirmed = !isStreaming && unit.messages.some(unconfirmedSubscriptionUsage);
				const receipt = isStreaming ? undefined : subscriptionReceiptDetails(unit.messages);
				const reviewCost = werewolfReview?.costUsd ?? 0;
				let end = lastIndex + 1;
				for (; end < state.messages.length; end++) {
					const message = state.messages[end];
					if (message.role === "assistant" || message.role === "user" || message.role === "branchSummary" ||
						message.role === "compactionSummary" || (message.role === "custom" && message.display)) break;
				}
				const verdict: QualityVerdict | null = isStreaming || firstIndex < 0 || last.stopReason === "toolUse"
					? null : scoreTurn(state.messages.slice(firstIndex, end), verificationEvidence);
				const request = state.messages[firstIndex - 1];
				const missingExecution = !isStreaming && last.stopReason === "stop" && request?.role === "user" &&
					!unit.messages.some(m => m.content.some(part => part.type === "toolCall")) && expectsToolUse(promptText(request));
				const turnText = unit.messages
					.flatMap((m) => m.content)
					.filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
					.map((b) => b.text)
					.join("\n\n");
				const pendingReceipt = index === allUnits.length - 1 && last.stopReason === "toolUse" &&
					Boolean(waitingToolId) && !werewolfReview && !expand;
				const diagKey = unit.key;
				const diagOpen = openDiagKeys.has(diagKey);
				return (
					<ErrorBoundary key={`turn-${unit.messages[0].timestamp}-${index}`} variant="inline" label="助手回复">
					<article
						className="cl-msg cl-msg-ai"
						data-werewolf-review-id={werewolfReview?.id}
					>
						{groupTurnItems(
							unit.messages.flatMap((message, part) =>
								turnItems({
									message,
									review: message === last ? werewolfReview : undefined,
									state,
									toolResultsById,
									tasksByCallId,
									workflowsByCallId,
									isStreaming: isStreaming && part === unit.messages.length - 1,
									waitingToolId,
									taskProgressMap,
									todoHistory,
									expandAll: expand,
									onOpenTask,
									onBackgroundTask,
									onStopTask,
									onStopWorkflow,
									onResumeWorkflow,
									onOpenPreview,
									onRerunCheck,
									onOpenFile,
									onZoomImage: setLightbox,
								}),
							),
							expand,
						)}
						{missingExecution && (
							<div className="cc-output-limit" role="status">
								<div><CircleAlert size={16} aria-hidden="true" />本轮未调用工具，没有本地执行记录。</div>
								{index === allUnits.length - 1 && onContinueDraft && (
									<button type="button" className="cc-mini-btn" title="仅填入草稿，发送后可能产生费用"
										onClick={() => onContinueDraft("请重新核对当前可用工具，按上一条请求执行。遵守原有范围和审批要求，报告实际结果或具体阻碍。")}>
										填入重试请求
									</button>
								)}
							</div>
						)}
						{errorMessage && !aborted && !pastError && (
							<div className="cl-msg-error" role="alert">
								<CircleAlert size={15} />
								<span>{errorMessage}</span>
							</div>
						)}
						{(aborted || unconfirmed) && !pastError && (
							<p className="cl-stopped">{aborted && "本次回复已停止。"}{unconfirmed && "订阅用量未确认。"}</p>
						)}
						{outputLimit && (
							<div className="cc-output-limit">
								<div role="status"><CircleAlert size={16} aria-hidden="true" />{outputLimit.text}</div>
								{index === allUnits.length - 1 && onContinueDraft && (
									<button type="button" className="cc-mini-btn" title="仅填入草稿，发送后可能产生费用"
										onClick={() => onContinueDraft(outputLimit.prompt)}>
										填入继续请求
									</button>
								)}
							</div>
						)}
						{werewolfReview && <WerewolfBrief review={werewolfReview} onOpen={() => setWerewolfReportId(werewolfReview.id)} />}
						{!isStreaming && werewolfReview?.status === "contradicted" && (
							<WerewolfCalloutStrip
								review={werewolfReview}
								onOpenReport={() => setWerewolfReportId(werewolfReview.id)}
								onConfront={onConfrontWerewolf}
							/>
						)}
						{!isStreaming && (pastError || last.model || werewolfReview || turnText.trim() || Boolean(verdict?.checks.length)) && (
							<footer className="cl-ai-meta" data-answer-time={answerTime(last)}
								data-pending-receipt={pendingReceipt ? turnText.trim() ? "with-copy" : "only" : undefined}>
								{Boolean(verdict?.checks.length) && (
									<AnimatedDetails
										className="cc-turn-checks"
										summary={
											<>
												{verdict?.omen === "verified" ?
													<span className="pi-passed" title={verdict.reason}><OmenGlyph omen={verdict.omen} width={13} height={13} />{verdict.label}</span>
													: <span>{verdict!.checks.length} 项检查</span>}
												<ChevronRight size={12} className="cl-tool-chevron" />
											</>
										}
									>
										<div style={{ paddingBottom: 4 }}>
											<ShooterFarmerLattice
												passed={verdict!.checks.filter((c) => c.status === "passed").length}
												failed={verdict!.checks.filter((c) => c.status === "failed").length}
												uncovered={verdict!.checks.filter((c) => c.status !== "passed" && c.status !== "failed").length}
											/>
										</div>
										<ul>
											{verdict!.checks.map((check) => (
												<li key={check.id} data-status={check.status}>
													<code>{check.command}</code>
													<span>{check.shellId && check.status === "pending" ? "等待后台退出结果" : checkStatusLabel[check.status]}{check.exitCode !== undefined ? ` · 退出码 ${check.exitCode}` : ""}</span>
													{onRerunCheck && <button type="button" className="cc-mini-btn" title="将命令填入终端，按回车执行" onClick={() => onRerunCheck(check.command)}>在终端重跑</button>}
												</li>
											))}
										</ul>
									</AnimatedDetails>
								)}
								{pastError && (
									<details className="pi-sub-history">
										<summary><ChevronRight size={13} aria-hidden="true" />
											{pastError === "recovered" ? "本轮未完成 · 后续订阅请求已成功" : "本轮订阅请求失败"}
										</summary>
										<p>{errorMessage || "本次订阅请求未完成。"}{unconfirmed && "该次订阅用量未确认。"}</p>
									</details>
								)}
								{verdict && !(verdict.signals.modelError && (pastError || (errorMessage && last.provider === CHATGPT_PROVIDER))) && verdict.omen !== "none" && verdict.omen !== "verified" && (
									<span className={`cc-omen cc-omen-${verdict.omen}`} title={`${verdict.label}：${verdict.reason}`} tabIndex={0} role="img" aria-label={`${verdict.label}：${verdict.reason}`}>
										<OmenGlyph omen={verdict.omen} width={13} height={13} />
										<span className="cc-omen-label">{verdict.label}</span>
									</span>
								)}
								{werewolfReview && <WerewolfBadge review={werewolfReview} onOpen={() => setWerewolfReportId(werewolfReview.id)} />}
								<div className="cc-turn-meta">
									{usage.calls > 0 || receipt ? (
										<details className="pi-receipt">
											<summary title="本轮模型与用量">
												<time title={new Date(last.timestamp).toLocaleString("zh-CN")}>{formatTime(last.timestamp)}</time>
												{receipt?.routed && "模型已切换"}<ChevronRight size={12} />
											</summary>
											{receipt && <span>{receipt.text}</span>}
											{usage.calls > 0 && <span title={`本轮主任务 ${usage.calls} 次有用量记录的调用 · 输入 ${usage.input} · 输出 ${usage.output} · 缓存读写 ${usage.cached} Token。费用按模型报价估算，独立鉴定另计。`}>
												{!receipt?.routed && last.model && <strong>{last.model} · </strong>}<span>{formatTokens(usage.input)} 输入 · {formatTokens(usage.output)} 输出 · {formatTokens(usage.cached)} 缓存</span>
												{usage.cost > 0 && ` · $${usage.cost.toFixed(4)}`}
											</span>}
										</details>
									) : <time title={new Date(last.timestamp).toLocaleString("zh-CN")}>{formatTime(last.timestamp)}</time>}
									{reviewCost > 0 && <span title="狼人核验费用单独计算">核验 ${reviewCost.toFixed(4)}</span>}
									<TurnFourDimDiagnosticsTrigger open={diagOpen} onToggle={() => toggleDiag(diagKey)} />
								</div>
								<TranscriptCopy kind="reply" text={turnText} />
							</footer>
						)}
						{!isStreaming && diagOpen && (() => {
							const diagSteps: TurnDiagStepSample[] = unit.messages.flatMap((m) =>
								m.content.flatMap((part) => {
									if (part.type !== "toolCall") return [];
									const res = part.name === "TodoWrite" ? todoHistory.receipts.get(part) : toolResultsById.get(part.id);
									const out = toolOutcome(res, state.tools[part.id], false);
									return [{
										id: part.id,
										name: part.name,
										durationMs: res?.durationMs,
										outcome: out,
										hasReceipt: Boolean(res),
									}];
								}),
							);
							return (
								<TurnFourDimDiagnostics
									promptAt={request?.role === "user" ? request.timestamp : undefined}
									answerAt={last.timestamp}
									steps={diagSteps}
									hasText={Boolean(turnText.trim())}
									hadApproval={pendingReceipt}
									inputTokens={usage.input}
									outputTokens={usage.output}
								/>
							);
						})()}
					</article>
					</ErrorBoundary>
				);
			}}
			</TranscriptWindow>
			{werewolfReport && (
				<WerewolfReportDialog
					key={werewolfReport.id}
					review={werewolfReport}
					onReplay={onReplayWerewolf}
					onDispute={onDisputeWerewolf}
					onJump={onJumpWerewolf}
					onConfront={onConfrontWerewolf}
					onOpenCheckpoint={onRewindPrompt}
					onOpenFile={onOpenFile}
					close={() => setWerewolfReportId(undefined)}
				/>
			)}
			{lightbox && (
				<Modal title={lightbox.alt} className="cc-image-preview-modal" close={() => setLightbox(null)}>
					<div className="cc-image-preview-stage">
						<img src={lightbox.src} alt={lightbox.alt} />
					</div>
				</Modal>
			)}
		</div>
	);
}

// Acknowledge the first committed non-empty reply in a mounted transcript.
// Virtualized/offscreen history is not evidence that the reply was rendered.
function SubscriptionRenderReceipt({ id }: { id: string }) {
	useLayoutEffect(() => {
		void window.pi?.subscriptionRendered?.(id).catch(() => {});
	}, [id]);
	return null;
}

type TurnBlock = Assistant["content"][number];
type TurnItem = { key: string; block: TurnBlock; node: ReactNode; live?: boolean; step?: ExecutionStep };

/** Builds one renderable item per content block of an assistant message; grouping happens per turn. */
function turnItems({
	message,
	review,
	state,
	toolResultsById,
	tasksByCallId,
	workflowsByCallId,
	isStreaming,
	waitingToolId,
	taskProgressMap,
	todoHistory,
	expandAll,
	onOpenTask,
	onBackgroundTask,
	onStopTask,
	onStopWorkflow,
	onResumeWorkflow,
	onOpenPreview,
	onRerunCheck,
	onOpenFile,
	onZoomImage,
}: {
	message: Assistant;
	review?: WerewolfReview;
	state: Transcript;
	toolResultsById: Map<string, Extract<Message, { role: "toolResult" }>>;
	tasksByCallId: Map<string, DesktopTask | ExternalTask>;
	workflowsByCallId: Map<string, WorkflowRecord>;
	isStreaming: boolean;
	waitingToolId?: string;
	taskProgressMap: Record<string, TaskProgress>;
	todoHistory: TodoHistory;
	/** Transcript search is open: rows that hide content open so it can be found. */
	expandAll: boolean;
	onOpenTask?: (taskId: string) => void;
	onBackgroundTask?: (taskId: string) => void;
	onStopTask?: (taskId: string, kind: "pi" | "external") => void;
	onStopWorkflow?: (workflowId: string) => void;
	onResumeWorkflow?: (workflowId: string) => void;
	onOpenPreview?: (url: string) => void;
	onRerunCheck?: (command: string) => void;
	onOpenFile?: OpenFileHandler;
	onZoomImage?: (image: ImagePreview) => void;
}): TurnItem[] {
	const items: TurnItem[] = [];
	const targets = review?.claims.some(claim => claim.anchor)
		? replyAnchors(message.content.flatMap(b => b.type === "text" ? [b.text] : []), review.claims) : undefined;
	let textIndex = 0;
	// Consecutive Agent calls of one message render as one block, like a parallel fan-out in Claude Code.
	let agentBlock: { item: TurnItem; calls: AgentCall[] } | undefined;
	const renderAgentBlock = (calls: AgentCall[]) => (
		<AgentRows key={calls[0].id} calls={calls} onOpenTask={onOpenTask} onBackgroundTask={onBackgroundTask} onStopTask={onStopTask} />
	);
	// Specialized rows must use the same live batch as ordinary tool cards.
	const batchWaiting = waitingToolId !== undefined && state.batch?.[waitingToolId] === "preparing";
	const outcomeFor = (id: string, result: Extract<Message, { role: "toolResult" }> | undefined) => {
		const batchStatus = state.batch && Object.hasOwn(state.batch, id) ? state.batch[id] : undefined;
		return toolOutcome(result, state.tools[id], isStreaming, batchStatus, batchWaiting);
	};
	message.content.forEach((block, part) => {
		const key = `${message.timestamp}-${part}`;
		if (block.type === "toolCall" && block.name === "Agent") {
			const result = toolResultsById.get(block.id);
			const task = tasksByCallId.get(block.id);
			const call: AgentCall = {
				id: block.id,
				args: block.arguments,
				progress: state.tools[block.id],
				result,
				task,
				taskProgress: task ? taskProgressMap[task.id] : undefined,
				waitingForApproval: block.id === waitingToolId,
				outcome: outcomeFor(block.id, result),
			};
			if (agentBlock) {
				agentBlock.calls.push(call);
				agentBlock.item.node = renderAgentBlock(agentBlock.calls);
			} else {
				agentBlock = { item: { key: block.id, block, node: renderAgentBlock([call]) }, calls: [call] };
				items.push(agentBlock.item);
			}
			return;
		}
		if (block.type === "toolCall" && block.name === "WorkflowRun") {
			const match = workflowsByCallId.get(block.id);
			if (match) {
				agentBlock = undefined;
				items.push({
					key: block.id,
					block,
					node: (
						<WorkflowTree
							key={block.id}
							record={match}
							onOpenTask={onOpenTask}
							onStop={onStopWorkflow}
							onResume={onResumeWorkflow}
						/>
					),
				});
				return;
			}
		}
		// Text or thinking between two Agent calls still ends the block; empty text does not.
		const invisible = (block.type === "text" && !block.text.trim()) || (block.type === "thinking" && !block.thinking);
		if (!invisible) agentBlock = undefined;
		if (block.type === "text") {
			const target = targets?.[textIndex++];
			if (!block.text.trim()) return;
			const activeStreamText = isStreaming && part === message.content.length - 1;
			items.push({
				key,
				block,
				node: (
					<div className={`cc-ai-text ${activeStreamText ? "is-streaming" : ""}`.trim()} key={key}>
						<span className="cc-ai-bullet" aria-hidden="true" />
						<div className="cc-ai-text-inner" data-ww-anchors={target?.positions.join(" ") || undefined}>
							{part === 0 && message.provider === CHATGPT_PROVIDER && subscriptionId(message.responseId) &&
								<SubscriptionRenderReceipt id={message.responseId} />}
							<StreamedMarkdown text={block.text} streaming={activeStreamText} reviewOffset={target?.positions.length ? target.start : undefined}
								forceExpand={expandAll} onOpenPreview={onOpenPreview} onRunInTerminal={onRerunCheck} onOpenFile={onOpenFile} />
						</div>
					</div>
				),
			});
			return;
		}
		if (block.type === "thinking") {
			if (!block.thinking) return;
			const activeThink = isStreaming && part === message.content.length - 1;
			items.push({
				key,
				block,
				live: activeThink,
				node: <ThinkingBlock key={key} disclosureId={key} thinking={block.thinking} active={activeThink} forceExpand={expandAll} onOpenPreview={onOpenPreview} onOpenFile={onOpenFile} />,
			});
			return;
		}
		if (block.type !== "toolCall") return;
		const result = block.name === "TodoWrite" ? todoHistory.receipts.get(block) : toolResultsById.get(block.id);
		const progress = state.tools[block.id];
		const background = block.name === "BashOutput" && result
			? backgroundRead(result, asRecord(block.arguments).bash_id) : undefined;
		const issue = block.name === "bash" && result ? foregroundNotice(asRecord(block.arguments).command, result) : undefined;
		const outcome = background?.outcome ?? issue?.outcome ?? outcomeFor(block.id, result);
		const update = block.name === "TodoWrite" ? todoHistory.updates.get(block) : undefined;
		if (update) {
			items.push({
				key,
				block,
				node: <TodoUpdateRow key={key} todos={update.todos} delta={update.delta} forceOpen={expandAll} />,
			});
			return;
		}
		const matchedTask = tasksByCallId.get(block.id);
		const description = block.name === "bash" ? asRecord(block.arguments).description : undefined;
		items.push({
			key: block.id,
			block,
			step: isExecutionStep(block.name) ? {
				name: block.name,
				description: typeof description === "string" ? description : undefined,
				background,
				outcome,
				...(isProbeCall(block.name, block.arguments) ? { probe: true } : {}),
				waiting: block.id === waitingToolId,
				startedAt: progress?.startedAt,
				result,
			} : undefined,
			node: (
				<ToolCard
					key={block.id}
					disclosureId={block.id}
					status={outcome}
					name={block.name}
					args={block.arguments}
					progress={progress}
					waitingForApproval={block.id === waitingToolId}
					background={background}
					issue={issue}
					result={result}
					matchedTask={matchedTask}
					taskProgress={matchedTask ? taskProgressMap[matchedTask.id] : undefined}
					forceExpand={expandAll}
					onOpenTask={onOpenTask}
					onBackgroundTask={onBackgroundTask}
					onStopTask={onStopTask}
					onOpenFile={onOpenFile}
					onZoomImage={onZoomImage}
				/>
			),
		});
	});
	return items;
}

type EditSpotlight = {
	id: string;
	target: string;
} & (
	| { kind: "edit"; diffStat?: LineChangeCounts; editPairs: { oldText: string; newText: string }[] }
	| { kind: "write"; content: string; writtenLines: number }
);

/** Folds every run of work steps (tool calls plus the thinking between them) in a turn into one ToolGroup. */
function groupTurnItems(
	items: TurnItem[],
	forceExpand = false,
): ReactNode[] {
	const entries: Array<
		| { kind: "node"; node: ReactNode }
		| {
				kind: "group";
				key: string;
				header: ReturnType<typeof summarizeSteps>;
				live: ReactNode[];
				editSpotlights: EditSpotlight[];
				items: TurnItem[];
		  }
	> = [];
	let run: TurnItem[] = [];
	const flush = () => {
		const steps: ExecutionStep[] = [];
		for (const item of run) if (item.step) steps.push(item.step);
		if (!steps.length) {
			for (const item of run) entries.push({ kind: "node", node: item.node });
			run = [];
			return;
		}
		const live: ReactNode[] = [];
		const editSpotlights: EditSpotlight[] = [];
		for (const item of run) {
			const b = item.block;
			if (b.type !== "toolCall") {
				if (item.live) live.push(item.node);
				continue;
			}
			if (item.step?.outcome === "running" && !item.step.waiting) live.push(item.node);
			if (item.step?.outcome === "done" && (b.name === "edit" || b.name === "write")) {
				const a = asRecord(b.arguments);
				const path = typeof a.path === "string" ? a.path : typeof a.file_path === "string" ? a.file_path : "文件";
				if (b.name === "edit") {
					const editPairs = extractEditPairs(a);
					if (editPairs.length) {
						editSpotlights.push({
							kind: "edit",
							id: b.id,
							target: path,
							diffStat: summarizeLineChanges(editPairs),
							editPairs,
						});
					}
				} else if (typeof a.content === "string") {
					editSpotlights.push({
						kind: "write",
						id: b.id,
						target: path,
						content: a.content,
						writtenLines: a.content ? countLines(a.content) : 0,
					});
				}
			}
		}
		entries.push({
			kind: "group",
			key: `group-${run[0].key}`,
			header: summarizeSteps(steps),
			live,
			editSpotlights,
			items: run,
		});
		run = [];
	};
	for (const item of items) {
		const b = item.block;
		if (b.type === "thinking" || item.step) {
			run.push(item);
		} else {
			flush();
			entries.push({ kind: "node", node: item.node });
		}
	}
	flush();
	return entries.map(entry =>
		entry.kind === "node" ? (
			entry.node
		) : (
			<ToolGroup
				key={entry.key}
				disclosureId={entry.key}
				header={entry.header}
				live={entry.live}
				editSpotlights={entry.editSpotlights}
				forceExpand={forceExpand}
			>
				<ExecutionSteps items={entry.items} />
			</ToolGroup>
		),
	);
}

function EditSpotlightRow({
	item,
	forceExpand = false,
}: {
	item: EditSpotlight;
	forceExpand?: boolean;
}) {
	const [open, setOpen] = useDisclosure(`spotlight-${item.id}`, false);
	const [showAllLines, setShowAllLines] = useState(false);
	const isOpen = Boolean(open || forceExpand);
	const baseName = item.target.split("/").pop() || item.target;
	const dirPrefix = item.target.includes("/") ? item.target.slice(0, item.target.lastIndexOf("/") + 1) : "";
	return (
		<div className={`cc-edit-spotlight ${isOpen ? "is-open" : ""}`} data-tb-motif={isOpen ? "37" : undefined}>
			<button type="button" className="cc-edit-spotlight-row" onClick={() => setOpen(!open)} aria-expanded={isOpen}>
				<span className="cc-edit-spotlight-icon" aria-hidden="true">
					{isOpen ? <HoloScreenMotif /> : <FilePen size={11.5} />}
				</span>
				<span className="cc-edit-spotlight-verb">{item.kind === "write" ? "已写入" : "已更新"}</span>
				<span className="cc-edit-spotlight-path" title={item.target}>
					{dirPrefix && <em className="cc-file-dir">{dirPrefix}</em>}
					<strong>{baseName}</strong>
				</span>
				{item.kind === "write" ? (
					<span className="cc-tool-badge">{item.writtenLines} 行</span>
				) : item.diffStat ? (
					<span className="cc-tool-diff-stat" aria-label={`新增 ${item.diffStat.additions} 行，移除 ${item.diffStat.removals} 行`}>
						{item.diffStat.additions > 0 && <span className="add">+{item.diffStat.additions}</span>}
						{item.diffStat.removals > 0 && <span className="del">-{item.diffStat.removals}</span>}
					</span>
				) : (
					<span className="cc-tool-badge">差异预览</span>
				)}
				<ChevronRight size={13} className="cl-tool-chevron" />
			</button>
			<SmoothCollapse tool open={isOpen}>
				<div className="cc-edit-spotlight-diff">
					{item.kind === "edit" ? (
						item.editPairs.map((pair, idx) => (
							<div key={idx} className={idx > 0 ? "cc-edit-hunk-sep" : undefined}>
								<InlineEditDiff oldText={pair.oldText} newText={pair.newText} filePath={item.target} />
							</div>
						))
					) : item.content ? (
						<>
							<CodeLines
								content={showAllLines || forceExpand || item.writtenLines <= 40 ? item.content : item.content.split("\n").slice(0, 40).join("\n")}
								lang={inferLangFromPath(item.target)}
							/>
							{item.writtenLines > 40 && !forceExpand && (
								<button type="button" className="cc-codeblock-expand" onClick={() => setShowAllLines((v) => !v)}>
									{showAllLines ? "收起至前 40 行" : `展开全部 ${item.writtenLines} 行`}
								</button>
							)}
						</>
					) : (
						<span className="cc-tool-badge">空文件</span>
					)}
				</div>
			</SmoothCollapse>
		</div>
	);
}

/** Only mount the numbered rail when opened. Interleaved thinking is not a tool step. */
function ExecutionSteps({ items }: { items: TurnItem[] }) {
	let number = 0;
	return (
		<div className="cc-tool-group-body cc-step-list">
			{items.map((item) => {
				if (!item.step) return item.node;
				number++;
				return (
					<div className="cc-step" role="group" aria-label={`第 ${number} 步`} key={item.key}>
						<span className="cc-step-number" aria-hidden="true">{number}</span>
						{item.node}
					</div>
				);
			})}
		</div>
	);
}

/** One summary row for a run of work steps. Collapsed by default; live steps and file-edit spotlights surface cleanly underneath. */
function ToolGroup({
	disclosureId,
	header,
	live,
	editSpotlights,
	forceExpand = false,
	children,
}: {
	disclosureId: string;
	header: ReturnType<typeof summarizeSteps>;
	live: ReactNode[];
	editSpotlights: EditSpotlight[];
	forceExpand?: boolean;
	children: ReactNode;
}) {
	const { summary, metrics, running, waiting, failed, incomplete, backgroundLabel, recovered } = header;
	const [open, setOpen] = useDisclosure(disclosureId, false);
	const isOpen = Boolean(open || forceExpand);
	const completeCounts = editSpotlights.every((item) => item.kind === "edit" && item.diffStat !== undefined);
	const totalAdd = editSpotlights.reduce((sum, item) => sum + (item.kind === "edit" ? item.diffStat?.additions ?? 0 : 0), 0);
	const totalDel = editSpotlights.reduce((sum, item) => sum + (item.kind === "edit" ? item.diffStat?.removals ?? 0 : 0), 0);
	return (
		<div className={`cl-tool-group ${waiting ? "waiting" : running ? "running" : failed ? "error" : incomplete ? "unknown" : "done"} ${isOpen ? "is-open" : ""}`}>
			<button type="button" className="cc-tool-row cc-tool-group-head" onClick={() => setOpen(!open)}
				aria-expanded={isOpen} aria-description={metrics || undefined}>
				{(!waiting || failed || incomplete) && <span className={`cc-dot ${running ? "run" : failed ? "err" : incomplete || backgroundLabel ? "unknown" : "ok"}`} />}
				{running && !waiting && !failed && <span className="cc-e-head-mark" aria-hidden="true"><TriadMark size={18} /></span>}
				<span className="cc-tool-head">
					<span className="cc-tool-verb cc-tool-group-summary" title={summary}>{summary}</span>
				</span>
				{failed ? <span className="cc-tool-error-label">{backgroundLabel ?? "有失败步骤"}</span>
					: (incomplete || backgroundLabel) ? <span className="cc-tool-badge">{backgroundLabel ?? "结果不全"}</span>
					: recovered ? <span className="cc-tool-badge cc-tool-recovered" title="查看类命令失败后，后续步骤已换方式完成">{recovered} 次查看失败已绕过</span> : null}
				{metrics && (
					<span className="cc-step-metrics" aria-hidden="true"
						title={waiting ? "本组执行步骤" : running ? "当前工具步骤" : "从首个工具开始到最后一个工具结束，含步骤间等待"}>
						{metrics}
					</span>
				)}
				{!isOpen && completeCounts && (totalAdd > 0 || totalDel > 0) && (
					<span className="cc-tool-diff-stat">
						{totalAdd > 0 && <span className="add">+{totalAdd}</span>}
						{totalDel > 0 && <span className="del">-{totalDel}</span>}
					</span>
				)}
				<ChevronRight size={13} className="cl-tool-chevron" />
			</button>
			<SmoothCollapse tool open={isOpen}>{children}</SmoothCollapse>
			{!isOpen && !waiting && editSpotlights.length > 0 && (
				<div className="cc-tool-group-body">
					{editSpotlights.map(item => (
						<EditSpotlightRow
							key={item.id}
							item={item}
							forceExpand={forceExpand}
						/>
					))}
				</div>
			)}
			{!isOpen && live.length > 0 && (running && !waiting
				? <RunningStepDetail>{live}</RunningStepDetail>
				: <div className="cc-tool-group-body">{live}</div>)}
		</div>
	);
}

interface ToolPresentation {
	verb: string;
	target: string;
	badge?: string;
	diffStat?: { additions: number; removals: number };
	treeSummary?: string;
	editPairs?: { oldText: string; newText: string }[];
	lineContent?: { content: string; startLine?: number };
}

function toolGlyph(name: string): ReactNode {
	if (name === "read") return <FileText size={11.5} />;
	if (name === "edit" || name === "write" || name === "NotebookEdit") return <FilePen size={11.5} />;
	if (name === "bash" || name === "ProcessQuery" || name === "BashOutput") return <TerminalIcon size={11.5} />;
	if (name === "grep" || name === "find" || name === "ls") return <Search size={11.5} />;
	if (name === "WebFetch" || name === "WebSearch") return <Globe size={11.5} />;
	if (name === "TodoWrite" || name.startsWith("Todo")) return <ListChecks size={11.5} />;
	if (name === "Agent" || name === "AgentSend" || name === "SendMessage") return <Bot size={11.5} />;
	return <Sparkles size={11.5} />;
}

/** Read, search and directory lookups, plus read-only shell lookups such as `rg` or `cat`. */
function isProbeCall(name: string, args: unknown): boolean {
	if (name === "read" || name === "grep" || name === "find" || name === "ls") return true;
	const command = name === "bash" ? asRecord(args).command : undefined;
	return typeof command === "string" && isReadOnlyProbe(command);
}

function asRecord(args: unknown): Record<string, unknown> {
	return args && typeof args === "object" ? (args as Record<string, unknown>) : {};
}

function extractEditPairs(a: Record<string, unknown>): { oldText: string; newText: string }[] {
	if (Array.isArray(a.edits)) {
		const pairs: { oldText: string; newText: string }[] = [];
		for (const item of a.edits) {
			if (!item || typeof item !== "object") continue;
			const rec = item as Record<string, unknown>;
			const oldText = typeof rec.oldText === "string" ? rec.oldText : typeof rec.old_string === "string" ? rec.old_string : undefined;
			const newText = typeof rec.newText === "string" ? rec.newText : typeof rec.new_string === "string" ? rec.new_string : undefined;
			if (oldText !== undefined && newText !== undefined) pairs.push({ oldText, newText });
		}
		if (pairs.length) return pairs;
	}
	const oldText = typeof a.oldText === "string" ? a.oldText : typeof a.old_string === "string" ? a.old_string : undefined;
	const newText = typeof a.newText === "string" ? a.newText : typeof a.new_string === "string" ? a.new_string : undefined;
	if (oldText !== undefined && newText !== undefined) return [{ oldText, newText }];
	return [];
}

function summarizeDesktopJson(output: string | undefined, fallback: string): string {
	if (!output?.trim()) return fallback;
	try {
		const data = JSON.parse(output) as Record<string, unknown>;
		if (data && typeof data === "object") {
			if (typeof data.output === "string" && data.output.trim()) {
				return `${data.status ? `${String(data.status)} · ` : ""}${data.output.trim().split("\n")[0].slice(0, 90)}`;
			}
			if (typeof data.status === "string") {
				const extra = typeof data.worktree_id === "string" ? ` (${data.worktree_id})` : "";
				return `${data.status}${extra}`;
			}
			if (Array.isArray(data.tasks)) return `${data.tasks.length} tasks`;
			if (Array.isArray(data.worktrees)) return `${data.worktrees.length} worktrees`;
		}
	} catch {
		/* non-JSON text output */
	}
	return output.trim().split("\n")[0].slice(0, 110);
}

export type OpenFileHandler = (path: string, line?: number, origin?: "link") => void;

/** File path (and starting line, when the input carries one) of read/edit/write tool calls. */
export function toolFileTarget(name: string, args: unknown): { path: string; line?: number } | undefined {
	if (name !== "read" && name !== "edit" && name !== "write") return undefined;
	const a = asRecord(args);
	const path = typeof a.path === "string" ? a.path : typeof a.file_path === "string" ? a.file_path : "";
	if (!path.trim()) return undefined;
	const raw = name === "read" ? (a.offset ?? a.line) : a.line;
	const line = typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
	return { path: path.trim(), ...(line ? { line } : {}) };
}

function presentTool(name: string, args: unknown, output: string | undefined, status: ToolOutcome, details: unknown): ToolPresentation {
	const info = describeTool(name, args, output, status, details);
	if (status === "queued") return { verb: info.verb, target: info.target, badge: "待执行" };
	if (status !== "error" && status !== "unknown") return info;
	// Proposed edits and file contents in the arguments are not evidence of a completed write.
	return {
		verb: info.verb,
		target: info.target,
		badge: status === "error" ? "失败" : "未收到结果",
		treeSummary: output?.trim().split("\n")[0].slice(0, 140) || undefined,
	};
}

function describeTool(name: string, args: unknown, output: string | undefined, status: ToolOutcome, details: unknown): ToolPresentation {
	const a = asRecord(args);
	const path = typeof a.path === "string" ? a.path : typeof a.file_path === "string" ? a.file_path : "";
	const statusLabel = status === "running" ? "执行中" : "已完成";

	if (name === "read") {
		const lineCount = output ? countLines(output) : 0;
		const offset = typeof a.offset === "number" ? a.offset : 1;
		return {
			verb: "读取",
			target: path || "文件",
			badge: status === "done" && output ? `${lineCount} 行` : undefined,
			treeSummary: status === "running"
				? "正在读取文件…"
				: `已读取 ${lineCount} 行${offset > 1 ? `（第 ${offset} 行起）` : ""}`,
			lineContent: output ? { content: output, startLine: offset } : undefined,
		};
	}

	if (name === "edit") {
		const editPairs = extractEditPairs(a);
		if (editPairs.length) {
			const diffStat = status === "done" ? summarizeLineChanges(editPairs) : undefined;
			const pathLabel = path || "文件";
			return {
				verb: "更新",
				target: pathLabel,
				diffStat,
				treeSummary: diffStat
					? `已更新 ${pathLabel}（新增 ${diffStat.additions} 行，移除 ${diffStat.removals} 行）`
					: "正在编辑…",
				editPairs,
			};
		}
		return {
			verb: "更新",
			target: path || "文件",
			treeSummary: output?.split("\n")[0] || (status === "running" ? "正在编辑…" : "已更新"),
		};
	}

	if (name === "write") {
		const content = typeof a.content === "string" ? a.content : "";
		const wroteLines = content ? countLines(content) : 0;
		return {
			verb: "写入",
			target: path || "文件",
			badge: wroteLines ? `${wroteLines} 行` : undefined,
			treeSummary: status === "running" ? "正在写入文件…" : `已写入 ${wroteLines} 行至 ${path || "文件"}`,
			lineContent: content ? { content, startLine: 1 } : undefined,
		};
	}

	if (name === "ProcessQuery") {
		const matched = asRecord(details).matched;
		const target = typeof a.pid === "number" ? `PID ${a.pid}` : typeof a.name === "string" ? a.name
			: a.sort === "memory" ? "按内存占用" : a.sort === "pid" ? "按 PID" : "按 CPU 占用";
		return { verb: "查询本机进程", target, badge: typeof matched === "number" ? `匹配 ${matched} 项` : statusLabel };
	}

	if (name === "bash") {
		const cmd = typeof a.command === "string" ? a.command.split("\n")[0].slice(0, 120) : "命令";
		const firstLine = output?.trim() ? output.trim().split("\n")[0].slice(0, 110) : status === "running" ? "正在执行…" : "无输出";
		return {
			verb: a.outside_sandbox_reason ? "申请沙箱外命令" : "命令",
			target: cmd,
			badge: status === "done" ? (asRecord(details).waiting_for ? "等待完成通知"
				: asRecord(details).background === true || a.run_in_background === true ? "后台运行" : "完成") : undefined,
			treeSummary: firstLine,
		};
	}

	if (name === "grep" || name === "find" || name === "ls") {
		const verb = name === "grep" ? "搜索内容" : name === "find" ? "查找文件" : "列出目录";
		const target =
			typeof a.pattern === "string"
				? a.pattern
				: typeof a.query === "string"
					? a.query
					: path || ".";
		const count = output?.trim() ? output.trim().split("\n").length : 0;
		return {
			verb,
			target,
			badge: status === "done" ? `${count} 项` : undefined,
			treeSummary: status === "running" ? "正在检索…" : `匹配到 ${count} 条结果`,
		};
	}

	if (name === "TodoWrite") {
		// Only confirmed checklists have a TodoUpdateRow. Never render a proposal as progress.
		return {
			verb: "任务清单",
			target: "",
			badge: status === "done" ? "清单未确认" : "更新中",
		};
	}

	if (name === "WebFetch") {
		const rawUrl = typeof a.url === "string" ? a.url : "";
		return {
			verb: "网页抓取",
			target: rawUrl,
			badge: status === "done" && output ? `${output.length} 字符` : statusLabel,
			treeSummary: status === "running" ? "正在抓取网页内容…" : output?.trim().split("\n")[0].slice(0, 110) || "已读取",
		};
	}

	if (name === "AskUserQuestion") {
		const qs = Array.isArray(a.questions) ? (a.questions as Array<{ header?: string; question?: string }>) : [];
		return {
			verb: "AskUser",
			target: qs[0]?.header || qs[0]?.question || "结构化确认提问",
			badge: `${qs.length || 1} 题`,
			treeSummary: summarizeDesktopJson(output, status === "running" ? "等待用户选择…" : "已提交回答"),
		};
	}

	if (name === "ExitPlanMode") {
		return {
			verb: "ExitPlan",
			target: typeof a.title === "string" && a.title ? a.title : ".pi/plans/",
			badge: status === "done" ? "计划就绪" : statusLabel,
			treeSummary: summarizeDesktopJson(output, status === "running" ? "正在保存计划…" : "已保存计划文件，等待批准实施"),
		};
	}

	if (name === "NotebookEdit") {
		const nbPath = typeof a.notebook_path === "string" ? a.notebook_path : "notebook.ipynb";
		return {
			verb: "Notebook",
			target: nbPath,
			badge: typeof a.edit_mode === "string" ? a.edit_mode : "replace",
			treeSummary: output?.trim().split("\n")[0].slice(0, 110) || (status === "running" ? "正在更新单元格…" : "已更新 Notebook 单元格"),
		};
	}

	if (name === "SendMessage" || (name === "AgentSend" && typeof a.task_id === "string")) {
		const to = typeof a.to === "string" ? a.to : typeof a.task_id === "string" ? a.task_id : "";
		const summary = typeof a.summary === "string" && a.summary ? a.summary : undefined;
		return {
			verb: "SendMessage",
			target: summary ? `${to} · ${summary}` : to,
			badge: statusLabel,
			treeSummary: output?.startsWith("Message delivered to the running agent")
				? "消息已送达运行中的子 Agent"
				: output?.startsWith("Agent resumed in the background")
					? "子 Agent 已在后台继续，完成后结果自动回传"
					: summarizeDesktopJson(output, status === "running" ? "子 Agent 继续执行中…" : "已完成"),
		};
	}

	if (name === "Agent" || name === "AgentSend") {
		const subType = typeof a.subagent_type === "string" ? a.subagent_type : "general-purpose";
		const desc = typeof a.description === "string" ? a.description : typeof a.task_id === "string" ? a.task_id : "Subagent task";
		const executor = typeof a.executor === "string" ? a.executor : undefined;
		return {
			verb: name === "AgentSend" ? "AgentSend" : `Agent(${subType})`,
			target: desc,
			badge: executor ? `${executor} · ${statusLabel}` : statusLabel,
			treeSummary: output?.startsWith("Async agent launched")
				? "已在后台启动，完成后结果自动回传"
				: summarizeDesktopJson(output, status === "running" ? "子任务执行中…" : "已完成"),
		};
	}

	if (name.startsWith("Task") || name.startsWith("Worktree") || name === "AgentExecutors") {
		return {
			verb: name,
			target: typeof a.task_id === "string" ? a.task_id : typeof a.worktree_id === "string" ? a.worktree_id : "",
			badge: statusLabel,
			treeSummary: summarizeDesktopJson(output, status === "running" ? "执行中…" : "已完成"),
		};
	}

	// MCP or other tools
	const mcpMatch = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
	if (mcpMatch) {
		return {
			verb: mcpMatch[1],
			target: mcpMatch[2],
			treeSummary: output?.trim() ? output.trim().split("\n")[0].slice(0, 110) : undefined,
		};
	}

	return {
		verb: name,
		target: path || (typeof a.task_id === "string" ? a.task_id : ""),
		treeSummary: output?.trim() ? output.trim().split("\n")[0].slice(0, 110) : undefined,
	};
}

function CommandResult({
	command,
	output,
	partial,
	failed,
	empty,
}: {
	command: string;
	output?: string;
	partial?: boolean;
	failed?: boolean;
	empty?: string;
}) {
	return (
		<div className="cc-command-result">
			<div className="cc-command-actions">
				{failed && <SoapBoatReproButton command={command} />}
				<TranscriptCopy kind="command" text={command} />
				{output && <TranscriptCopy kind={partial ? "preview" : "output"} text={output} />}
			</div>
			<pre className="cc-command-line"><code>{command}</code></pre>
			{output?.trim() ? <pre className="cc-bash-out">{output}</pre> : empty && <p className="cc-command-empty">{empty}</p>}
		</div>
	);
}

function InlineBashBlock({
	message,
	forceExpand = false,
}: {
	message: Extract<Message, { role: "bashExecution" }>;
	forceExpand?: boolean;
}) {
	const [open, setOpen] = useDisclosure(`bash-${message.timestamp}`, false);
	const isOpen = Boolean(open || forceExpand);
	const { command, exitCode, cancelled } = message;
	const logNotice = commandLogNotice(message);
	const output = stripAnsi(message.output);
	const issue = cancelled ? undefined : executionNotice(message, exitCode, command, output);
	const preview = issue?.reason || logNotice || output.trim().split("\n", 1)[0].slice(0, 110) || "无输出";
	const status = issue?.outcome ?? (cancelled || exitCode == null ? "unknown" : exitCode === 0 ? "done" : "error");
	return (
		<div className={`cl-tool ${status} ${isOpen ? "is-open" : ""}`}>
			<button type="button" className="cc-tool-row" onClick={() => setOpen(!open)} aria-expanded={isOpen}>
				<span className="cc-tool-icon" aria-hidden="true"><TerminalIcon size={11.5} /></span>
				<span className="cc-tool-head">
					<span className="cc-tool-verb">命令</span>
					<span className="cl-tool-name" title={command}>{command}</span>
				</span>
				<span className={`cc-tool-badge ${status === "error" ? "err" : ""}`}>
					{issue?.label ?? (cancelled ? "已停止" : exitCode == null ? "未记录退出码" : `退出码 ${exitCode}`)}
				</span>
				<ChevronRight size={13} className="cl-tool-chevron" />
			</button>
			{!isOpen && (
				<div className="cc-tree-summary">
					<span className="cc-tree-arm">⎿</span>
					<span className="cc-tree-text" title={preview}>{preview}</span>
				</div>
			)}
			<SmoothCollapse tool open={isOpen}>
				<div className="cl-tool-body">
					{issue && <p className="cl-truncated">{issue.reason}</p>}
					<CommandResult command={command} output={output} partial={Boolean(logNotice)} failed={status === "error"} empty="无输出" />
					{logNotice && <p className="cl-truncated">{logNotice}</p>}
				</div>
			</SmoothCollapse>
		</div>
	);
}

function formatTaskStatusBadge(status: DesktopTask["status"]): string {
	switch (status) {
		case "queued":
			return "排队中";
		case "running":
			return "运行中";
		case "waiting_for_input":
			return "待确认";
		case "completed":
			return "已完成";
		case "failed":
			return "失败";
		case "cancelled":
			return "已取消";
		case "interrupted":
			return "已中断";
	}
}

function formatMatchedTaskSummary(task: DesktopTask | ExternalTask, taskProgress?: TaskProgress): string {
	const active = task.status === "queued" || task.status === "running" || task.status === "waiting_for_input";
	if (active) {
		if (taskProgress) return formatTaskProgressSummary(taskProgress);
		return `${formatTaskStatusBadge(task.status)} · ${task.workingDirectory}`;
	}
	if ("executor" in task) {
		return `${task.executor} · ${formatTaskStatusBadge(task.status)} · ${formatCompactDuration(Math.max(0, task.updatedAt - task.createdAt))}`;
	}
	const parts: string[] = [];
	const model = task.stats?.model?.id ?? task.model?.id;
	if (model) parts.push(model);
	if (task.stats?.tokens.total) parts.push(`${formatCompactTokens(task.stats.tokens.total)} tokens`);
	if (task.stats?.toolUses) parts.push(`${task.stats.toolUses} 次工具`);
	if (task.stats?.durationMs !== undefined) parts.push(formatCompactDuration(task.stats.durationMs));
	else parts.push(formatCompactDuration(Math.max(0, task.updatedAt - task.createdAt)));
	if (task.stopReason && task.stopReason !== "model_stop") {
		const stopMap: Record<Exclude<NonNullable<DesktopTask["stopReason"]>, "model_stop">, string> = {
			max_turns: "达轮次上限",
			user_stop: "已手动停止",
			parent_abort: "主会话中止",
			restart: "重启中断",
			error: "执行出错",
		};
		parts.push(stopMap[task.stopReason]);
	}
	return parts.length ? parts.join(" · ") : `${formatTaskStatusBadge(task.status)} · ${task.workingDirectory}`;
}

function ToolCard({
	disclosureId,
	status,
	name,
	args,
	background,
	issue,
	progress,
	waitingForApproval,
	result,
	matchedTask,
	taskProgress,
	forceExpand = false,
	onOpenTask,
	onBackgroundTask,
	onStopTask,
	onOpenFile,
	onZoomImage,
}: {
	disclosureId: string;
	status: ToolOutcome;
	name: string;
	args: unknown;
	background?: ExecutionStep["background"];
	issue?: ExecutionNotice;
	progress?: ToolProgress;
	waitingForApproval?: boolean;
	result?: Extract<Message, { role: "toolResult" }>;
	matchedTask?: DesktopTask | ExternalTask;
	taskProgress?: TaskProgress;
	forceExpand?: boolean;
	onOpenTask?: (taskId: string) => void;
	onBackgroundTask?: (taskId: string) => void;
	onStopTask?: (taskId: string, kind: "pi" | "external") => void;
	onOpenFile?: OpenFileHandler;
	onZoomImage?: (image: ImagePreview) => void;
}) {
	const archivedOutput = toolOutputReference(result?.details);
	const nestedUsage = name === "codemode" && result?.usage;
	const logNotice = name === "bash" ? commandLogNotice(result?.details) : undefined;
	const commandArg = name === "bash" ? asRecord(args).command : undefined;
	const command = typeof commandArg === "string" ? commandArg : undefined;
	const rawOutput = result
		? result.content
				.filter((block) => block.type === "text")
				.map((block) => block.text)
				.join("\n")
		: progress?.output;
	const output = rawOutput ? stripAnsi(rawOutput) : rawOutput;
	const images = result
		? result.content.filter((block): block is Extract<typeof block, { type: "image" }> => block.type === "image")
		: [];
	const info: ToolPresentation = name === "BashOutput" ? {
		verb: asRecord(args).status_only === true ? "查询后台状态" : "读取后台输出",
		target: background?.shellId ?? "",
		badge: background?.label ?? (status === "queued" ? "待执行" : status === "running" ? "查询中" : status === "error" ? "查询失败" : "状态未知"),
	} : presentTool(name, args, output, status, result?.details);
	if (issue) {
		info.badge = issue.label;
		info.treeSummary = issue.reason;
	}
	const matchedActive = matchedTask ? ["queued", "running", "waiting_for_input"].includes(matchedTask.status) : false;
	const matchedKind: "pi" | "external" = matchedTask && "executor" in matchedTask ? "external" : "pi";
	const canBackground =
		Boolean(matchedTask) &&
		matchedActive &&
		matchedKind === "pi" &&
		!(matchedTask as DesktopTask).runInBackground &&
		Boolean((matchedTask as DesktopTask).readOnly || (matchedTask as DesktopTask).worktreeId);
	const effectiveStatus = waitingForApproval ? "waiting" : matchedTask
		? matchedTask.status === "failed" || matchedTask.status === "cancelled" || matchedTask.status === "interrupted"
			? "error"
			: matchedTask.status === "completed"
				? "done"
				: "running"
		: status;
	const missingResult = status === "unknown" || status === "error";
	const [open, setOpen] = useDisclosure(`tool-${disclosureId}`);
	const hasInlineBody = Boolean(info.editPairs?.length);
	const isOpen = forceExpand || (open ?? ((status === "running" && !waitingForApproval) || (!waitingForApproval && hasInlineBody)));
	const showLiveTimer = effectiveStatus === "running" && !matchedTask && typeof progress?.startedAt === "number";
	const [tickNow, setTickNow] = useState(() => Date.now());
	useEffect(() => {
		if (!showLiveTimer) return;
		setTickNow(Date.now());
		const timer = setInterval(() => setTickNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [showLiveTimer]);
	const timeoutSeconds =
		args && typeof args === "object" && typeof (args as { timeout?: unknown }).timeout === "number"
			? (args as { timeout: number }).timeout
			: undefined;
	const liveTimerLabel = showLiveTimer ? formatRunningToolTimer(progress?.startedAt, timeoutSeconds, tickNow) : undefined;
	const elapsed = stepDuration(result?.durationMs);
	const fileTarget = onOpenFile ? toolFileTarget(name, args) : undefined;
	const summaryLine = waitingForApproval ? undefined : matchedTask
		? formatMatchedTaskSummary(matchedTask, taskProgress)
		: status === "running" && (name === "Agent" || name === "SendMessage") && progress?.output
			? progress.output
			: info.treeSummary;

	return (
		<div className={`cl-tool ${effectiveStatus} ${isOpen ? "is-open" : ""} ${fileTarget && onOpenFile ? "has-open-editor" : ""}`}>
			<button type="button" className="cc-tool-row" onClick={() => setOpen(!isOpen)} aria-expanded={isOpen}>
				{effectiveStatus === "running" ? (
					<span className="cc-dot run" />
				) : (
					<span className="cc-tool-icon" aria-hidden="true" data-query={name === "BashOutput" || undefined}>{toolGlyph(name)}</span>
				)}
				<span className="cc-tool-head">
					<span className="cc-tool-verb" title={info.verb}>{info.verb}</span>
					{info.target && <span className="cl-tool-name" title={command || info.target}>{info.target}</span>}
				</span>
				{matchedTask && (
					<span className="cc-tool-badge">
						{"executor" in matchedTask ? matchedTask.executor : "子任务"} · {formatTaskStatusBadge(matchedTask.status)}
					</span>
				)}
				{liveTimerLabel && <span className="cc-tool-badge cc-eta-pill">{liveTimerLabel}</span>}
				{waitingForApproval && <span className="cc-tool-badge cc-tool-awaiting">待确认</span>}
				{!waitingForApproval && !matchedTask && !liveTimerLabel && info.diffStat && (
					<span className="cc-tool-diff-stat">
						<span className="add">+{info.diffStat.additions}</span>
						<span className="del">−{info.diffStat.removals}</span>
					</span>
				)}
				{!waitingForApproval && !matchedTask && !liveTimerLabel && !info.diffStat && info.badge && (
					<span className={`cc-tool-badge ${status === "error" ? "err" : ""}`}>{info.badge}</span>
				)}
				{elapsed && !matchedTask && isExecutionStep(name) && <span className="cc-step-duration">{elapsed}</span>}
				<ChevronRight size={13} className="cl-tool-chevron" />
			</button>
			{fileTarget && onOpenFile && (
				<button
					type="button"
					className="cc-open-editor-btn cc-tool-open-editor"
					title={`在编辑器中打开${fileTarget.line ? `（第 ${fileTarget.line} 行）` : ""}`}
					aria-label={`在编辑器中打开 ${fileTarget.path}`}
					onClick={() => onOpenFile(fileTarget.path, fileTarget.line)}
				>
					<ExternalLink size={12} />
				</button>
			)}
			{summaryLine && !(command && isOpen && !matchedTask) && (
				<div className="cc-tree-summary">
					<span className="cc-tree-arm">⎿</span>
					<span className="cc-tree-text" title={logNotice ?? summaryLine}>{logNotice ?? summaryLine}</span>
					{canBackground && matchedTask && onBackgroundTask && (
						<button type="button" className="cc-inline-task-btn" title="转到后台运行 (Ctrl+B)" onClick={() => onBackgroundTask(matchedTask.id)}>
							<ArrowDownToLine size={11} /> 转到后台
						</button>
					)}
					{matchedActive && matchedTask && onStopTask && (
						<button type="button" className="cc-inline-task-btn danger" onClick={() => onStopTask(matchedTask.id, matchedKind)}>
							<Square size={10} /> 停止
						</button>
					)}
					{matchedTask && onOpenTask && (
						<button type="button" className="cc-inline-task-btn" onClick={() => onOpenTask(matchedTask.id)}>
							<Eye size={11} /> 打开子 Agent
						</button>
					)}
				</div>
			)}
			<SmoothCollapse tool open={Boolean(isOpen && (!waitingForApproval || open) && info.editPairs && info.editPairs.length > 0)}>
				<div className="cl-tool-body cc-inline-edit-body">
					{(info.editPairs ?? []).map((pair, idx) => (
						<div key={idx} className={idx > 0 ? "cc-edit-hunk-sep" : undefined}>
							<InlineEditDiff oldText={pair.oldText} newText={pair.newText} filePath={fileTarget?.path ?? info.target} />
						</div>
					))}
				</div>
			</SmoothCollapse>
			<SmoothCollapse tool open={isOpen && !hasInlineBody}>
				<div className="cl-tool-body">
					{images.map((img, idx) => {
						const src = `data:${img.mimeType};base64,${img.data}`;
						return (
							<ImageThumbnail
								key={idx}
								className="cc-tool-image"
								alt="工具返回图片"
								previewLabel={`${info.verb} ${info.target || "图片"}`}
								src={src}
								onZoom={onZoomImage}
							/>
						);
					})}
					{status === "unknown" && (
						<div className="cc-tb-blind-gap" style={{ marginBottom: 6 }}>
							<BlindZoneMotif />
							<span>智子盲区：未收到该工具完成回执，内部执行过程不可观测。</span>
						</div>
					)}
					{issue && !output?.endsWith(issue.reason) && <p className="cl-truncated">{issue.reason}</p>}
					{(() => {
						const displayOutput = output
							? output.replace(
									/\n?\n?\[Tool output (?:archived: [0-9a-f]+\. Use ReadToolOutput with id to read (?:retained|complete) text\.|was shortened to fit the round budget\.[^\]]*)\]\s*$/,
									"",
								)
							: output;
						return info.lineContent ? (
							<CodeLines content={info.lineContent.content} startLine={info.lineContent.startLine} lang={inferLangFromPath(fileTarget?.path ?? info.target)} />
						) : command ? (
							<CommandResult
								command={command}
								output={displayOutput}
								partial={Boolean(logNotice || archivedOutput || displayOutput !== output || status === "running")}
								failed={effectiveStatus === "error"}
								empty={waitingForApproval ? "待确认" : status === "queued" ? "待执行" : status === "running" ? "正在执行…" : status === "unknown" && !issue ? "未收到结果" : "无输出"}
							/>
						) : displayOutput ? (
							<pre className={name === "bash" ? "cc-bash-out" : ""}>{displayOutput}</pre>
						) : !images.length && !archivedOutput && status !== "running" ? (
							missingResult || name === "TodoWrite"
								? <p className="cc-command-empty">{toolBodyFallback(name, status, args)}</p>
								: <pre className="cl-tool-args">{toolBodyFallback(name, status, args)}</pre>
						) : null;
					})()}
					{logNotice && <p className="cl-truncated">{logNotice}</p>}
					{(output || command || missingResult) && args != null && (
						<AnimatedDetails tool className="cc-tool-args-details" summary="参数">
							<pre className="cl-tool-args">{JSON.stringify(args, null, 2)}</pre>
						</AnimatedDetails>
					)}
					{nestedUsage && <p className="cl-truncated">
						脚本内模型用量 {nestedUsage.totalTokens.toLocaleString()} Token
						{nestedUsage.cost?.total > 0 && ` · 估算 ${sessionDollars(nestedUsage.cost.total)}`}（已计入会话）
					</p>}
					{archivedOutput && <ArchivedToolOutput key={archivedOutput.id} reference={archivedOutput} />}
				</div>
			</SmoothCollapse>
			{archivedOutput && hasInlineBody && (
				<SmoothCollapse tool open={isOpen}>
					<div className="cl-tool-body">
						<ArchivedToolOutput key={archivedOutput.id} reference={archivedOutput} />
					</div>
				</SmoothCollapse>
			)}
		</div>
	);
}
