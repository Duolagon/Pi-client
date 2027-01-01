import { PERMISSION_LABEL, PERMISSION_SHORT_LABEL, THINKING_HINT } from "./model-labels.ts";
import { ManagePlanUsage, SubscriptionStrip, type AccountView } from "./SubscriptionUsage.tsx";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ultracodeKeywordRanges } from "../coding-tier.ts";
import { ArrowUp, Plus, AtSign, Slash, Blocks, Workflow, Check, ChevronRight, ChevronLeft, Eye, File, Folder, Paperclip, ShieldCheck, Square, X } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import type { Command, FileEntry, FileReferenceAvailability, Message, CodingTier, PermissionMode, Project, SandboxStatus, Snapshot, ThinkingLevel } from "../shared.ts";
import { SandboxControl } from "./SandboxControl.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import { SwarmHexGlyph } from "./SwarmCommandDeck.tsx";
import { SurfacePresence } from "./Presence.tsx";
import { CommandSealIcon } from "./GrailIcons.tsx";
import { ThreeBodyLoader } from "./ThreeBodyLoader.tsx";
import { StarterActions } from "./Welcome.tsx";
import { StatusLine } from "./StatusLine.tsx";
import { dockPresentation, subscriptionCountdown, subscriptionWait, type liveOutput } from "./run-status.ts";
import type { SessionUsage } from "../session-usage.ts";
import { fileReferences, insertFileReference, isDesktopWorkspaceContext, referenceQuery, removeFileReference, visiblePromptText } from "../file-references.ts";
import "./composer-controls.css";

import { draftPrompt, maximumImageDataLength, type ComposerAttachment, type ComposerDraft, type Prompt } from "../composer-draft.ts";

const tierChoices = [
	{ value: "standard", label: "标准", hint: "日常任务，按需委派" },
	{ value: "ultracode", label: "多路并行", hint: "并行处理并复核" },
	{ value: "multi", label: "外部协作", hint: "调用外部代码助手" },
] as const;
const DEFAULT_DESKTOP_KEYBINDINGS = { submit: "Enter" };
const CYCLABLE_PERMISSIONS: PermissionMode[] = ["ask", "acceptEdits", "plan", "read"];
const REFERENCE_STATUS_LABEL: Record<FileReferenceAvailability, string> = {
	ready: "发送时可读取",
	untrusted: "项目尚未授权载入",
	unavailable: "无法自动载入",
};
export type BuiltinSlashAction =
	| "compact"
	| "new"
	| "permissions"
	| "mcp"
	| "hooks"
	| "skills"
	| "context"
	| "btw"
	| "rewind"
	| "tasks"
	| "agents"
	| "sessions"
	| "cost"
	| "plan"
	| "memory"
	| "status"
	| "init"
	| "preview"
	| "loop"
	| "batch"
	| "sandbox"
	| "theme"
	| "rename"
	| "copy"
	| "export"
	| "fork"
	| "doctor"
	| "output-style"
	| "stats"
	| "add-dir"
	| "goal"
	| "verify"
	| "grail"
	| "ultracode"
	| "multi"
	| "swarm"
	| "workflows";

const BUILTIN_SLASH_COMMANDS: { name: BuiltinSlashAction; description: string }[] = [
	{ name: "compact", description: "压缩上下文（支持 /compact <聚焦指令>）" },
	{ name: "context", description: "查看上下文占用构成与自动压缩设置" },
	{ name: "btw", description: "不污染主会话的侧边快问（/btw <问题>）" },
	{ name: "loop", description: "定时自动循环执行提示词（/loop 5m <任务>，会自动消耗额度）" },
	{ name: "batch", description: "并行分解并批量执行仓库改动（bundled skill）" },
	{ name: "sandbox", description: "查看或切换 macOS Seatbelt 命令沙箱与离线隔离" },
	{ name: "new", description: "新建会话" },
	{ name: "plan", description: "进入/退出引擎级计划模式（只读调研+输出方案）" },
	{ name: "rewind", description: "打开 Git 检查点与代码回滚" },
	{ name: "permissions", description: "管理细粒度权限规则与团队导入导出" },
	{ name: "mcp", description: "查看工具清单与 MCP 服务" },
	{ name: "hooks", description: "管理 Claude 兼容生命周期 Hooks" },
	{ name: "skills", description: "查看与新建 Skills 指令技能" },
	{ name: "tasks", description: "查看后台任务、子 Agent 与 Worktree" },
	{ name: "agents", description: "查看或创建自定义子 Agent" },
	{ name: "sessions", description: "查看会话分支树与导入 CLI 历史" },
	{ name: "memory", description: "编辑项目记忆与 .claude/rules 规则" },
	{ name: "status", description: "查看当前模型、上下文与工具挂载状态" },
	{ name: "init", description: "AI 分析仓库并生成 AGENTS.md 项目指南" },
	{ name: "preview", description: "打开本地应用网页预览面板" },
	{ name: "cost", description: "查看当前会话 Token 与费用统计" },
	{ name: "stats", description: "查看近 30 天各模型的 Token 用量与费用统计" },
	{ name: "doctor", description: "诊断本机运行环境（模型连接、代理、沙箱、Git 等）" },
	{ name: "output-style", description: "切换输出风格（/output-style explanatory|learning|default）" },
	{ name: "theme", description: "切换主题（/theme light|dark|grail|system）" },
	{ name: "rename", description: "重命名当前会话（/rename <名称>）" },
	{ name: "copy", description: "复制最后一条回复（/copy 2 复制倒数第 2 条）" },
	{ name: "export", description: "把当前会话导出为文件" },
	{ name: "fork", description: "复制当前会话为新分支继续（别名 /branch）" },
	{ name: "add-dir", description: "附加工作目录并放行读写与沙箱（/add-dir <目录> 或 /add-dir rm <目录>）" },
	{ name: "grail", description: "鉴定本次需求的改动，会调用评审模型并计费" },
	{ name: "goal", description: "设定目标自动续跑（/goal [--max-turns 8] [--max-cost 2] <目标>，/goal stop 停止）" },
	{ name: "workflows", description: "查看本会话的 Workflow 运行记录（实时进度、停止与恢复）" },
	{ name: "multi", description: "切换 multi 档位：主控模型调度 Codex / Claude Code / Kimi Code 协作（/multi on|off）" },
	{ name: "ultracode", description: "切换 ultracode 档位：模型默认用子 Agent 并行编排并逐条复核（/ultracode on|off）" },
	{ name: "swarm", description: "打开蜂群编排指挥舱：实时查看蜂巢拓扑星图、团队信使总线与并行档位" },
	{ name: "verify", description: "让模型用 PreviewCheck 自动验证本地网页（启动服务、操作 DOM、截图与检查报错）" },
];

/** Builtins that accept an argument after the name, plus Claude Code aliases. */
const BUILTIN_WITH_ARGS = new Set<BuiltinSlashAction>(["theme", "rename", "copy", "export", "fork", "output-style", "add-dir", "goal", "verify", "ultracode", "multi"]);
const BUILTIN_ALIASES: Record<string, BuiltinSlashAction> = { branch: "fork" };
/** Argument-free builtins added later that also yield to a Pi command or skill of the same name. */
const YIELDING_BUILTINS = new Set<BuiltinSlashAction>(["doctor", "stats", "grail"]);

/**
 * Claude Code built-in commands with no Pi Desktop equivalent. Sending them as
 * prompts would only make the model answer the literal text, so the composer
 * stops them instead. Pi commands, skills and templates with the same name win.
 */
const CLAUDE_ONLY_COMMANDS = new Set([
	"advisor", "agents-view", "autocompact", "background", "bug", "chrome",
	"desktop", "diff", "effort", "exit", "fast", "feedback", "help", "ide",
	"insights", "install-github-app", "keybindings", "login", "logout", "mobile", "model",
	"plugin", "pr-comments", "privacy-settings", "quit", "recap", "release-notes", "remote-control",
	"resume", "run", "schedule", "statusline",
	"subtask", "teleport", "terminal-setup", "upgrade", "usage", "vim", "voice",
	"config",
]);

export function LiveComposer({
	snapshot,
	activeProject,
	draft,
	messages,
	attachments,
	updateAttachments,
	setDraft,
	running,
	changing,
	send,
	stop,
	stopping,
	command,
	setPermission,
	setCodingTier,
	onSelectProject: _onSelectProject,
	onOpenProject,
	sandboxStatus,
	sandboxOpen,
	setSandboxOpen,
	onUpdateSandbox,
	openSettings,
	onBuiltinSlash,
	welcome,
	onCompactInstructions,
	onBtw,
	onLoop,
	onFocusSubagentPanel,
	subscriptionAccount,
	inputRef,
	gitBranch,
	usage,
	dockStatus,
	waitingForInput,
	backgroundWork,
	onOpenBackgroundWork,
	fail,
}: {
	snapshot: Snapshot;
	subscriptionAccount?: AccountView;
	activeProject?: Project;
	draft: string;
	messages: readonly Message[];
	attachments: ComposerAttachment[];
	updateAttachments: (update: (items: ComposerAttachment[]) => ComposerAttachment[]) => void;
	setDraft: (value: string) => void;
	running: boolean;
	changing: boolean;
	send: (prompt: Prompt, input?: ComposerDraft, delivery?: Prompt["streamingBehavior"]) => Promise<unknown>;
	stop: () => void;
	stopping?: boolean;
	command: (value: Command) => Promise<void>;
	setPermission: (value: PermissionMode) => void;
	setCodingTier: (value: CodingTier) => void;
	onSelectProject: (path: string) => void;
	onOpenProject: () => void;
	sandboxStatus: SandboxStatus | null;
	sandboxOpen: boolean;
	setSandboxOpen: (open: boolean) => void;
	onUpdateSandbox: (next: { sandbox: boolean; sandboxOffline: boolean }) => Promise<void>;
	openSettings: () => void;
	welcome: boolean;
	onBuiltinSlash: (action: BuiltinSlashAction, argument?: string) => void;
	onCompactInstructions?: (instructions: string) => void;
	onBtw?: (question: string) => void;
	onLoop?: (args: string) => void;
	/** Focus the sub-agent panel above the composer when ArrowUp is pressed on an empty input. */
	onFocusSubagentPanel?: () => boolean;
	inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
	/** Workspace git branch; absent when the project is not a git repository. */
	gitBranch?: string;
	usage: SessionUsage;
	/** Live top-strip status fused inside the top rim of the unified composer card. */
	waitingForInput: boolean;
	dockStatus?: {
		active: boolean;
		stepBadge?: string;
		output?: ReturnType<typeof liveOutput>;
		subscriptionId?: string;
		runStartedAt?: number;
		subscriptionStart?: number;
		subscriptionElapsedMs?: number;
		subscriptionProgress?: import("../subscription-trace.ts").SubscriptionProgress;
		subscriptionStage?: import("../subscription-trace.ts").SubscriptionStage;
		label: string;
		detail?: string;
	};
	/** Work still running in the background for this conversation; drives the footer pill. */
	backgroundWork?: { agents: number; workflows: number; shells: number };
	onOpenBackgroundWork?: () => void;
	fail: (error: unknown) => void;
}) {
	const [sending, setSending] = useState(false);
	const [launching, setLaunching] = useState(false);
	const [draggingFiles, setDraggingFiles] = useState(false);
	const dragDepth = useRef(0);
	const [clock, setClock] = useState<{ now: number; startedAt: number }>();
	useEffect(() => {
		if (!running) {
			setClock(undefined);
			return;
		}
		const startedAt = dockStatus?.runStartedAt ?? Date.now();
		setClock({ now: Date.now(), startedAt });
		const timer = window.setInterval(() => {
			setClock({ now: Date.now(), startedAt });
		}, 1000);
		return () => window.clearInterval(timer);
	}, [running, dockStatus?.runStartedAt, snapshot.active?.id]);
	const [slashIndex, setSlashIndex] = useState(0);
	const [slashDismissed, setSlashDismissed] = useState(false);
	const [atIndex, setAtIndex] = useState(0);
	const [atDismissed, setAtDismissed] = useState(false);
	const [fileResults, setFileResults] = useState<{ key: string; entries: FileEntry[]; error?: boolean }>();
	const [referenceStatus, setReferenceStatus] = useState<{ key: string; statuses: FileReferenceAvailability[] }>();
	const [selection, setSelection] = useState({ start: draft.length, end: draft.length });
	const [editorFocused, setEditorFocused] = useState(false);
	const [delivery, setDelivery] = useState<NonNullable<Prompt["streamingBehavior"]>>("steer");
	useEffect(() => setDelivery("steer"), [snapshot.active?.id]);
	const [addMenu, setAddMenu] = useState<"add" | "tier" | null>(null);
	const addOpen = addMenu !== null;
	const tier = tierChoices.find(item => item.value === snapshot.active?.codingTier) ?? tierChoices[0];
	const setAddOpen = (open: boolean) => setAddMenu(open ? "add" : null);
	const showTiers = (show: boolean) => {
		setAddMenu(show ? "tier" : "add");
		requestAnimationFrame(() => addRef.current?.querySelector<HTMLButtonElement>(
			show ? 'button[aria-pressed="true"]' : '.pi-tier-link',
		)?.focus());
	};
	const addRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!addOpen) return;
		const close = (event: Event) => {
			if (!addRef.current?.contains(event.target as Node)) setAddOpen(false);
		};
		document.addEventListener("pointerdown", close);
		document.addEventListener("focusin", close);
		return () => {
			document.removeEventListener("pointerdown", close);
			document.removeEventListener("focusin", close);
		};
	}, [addOpen]);
	const [skillsOpen, setSkillsOpen] = useState(false);
	const [skillsFilter, setSkillsFilter] = useState("");
	const [skillsIndex, setSkillsIndex] = useState(0);
	const [previewAttachment, setPreviewAttachment] = useState<ComposerAttachment | null>(null);
	const skillsRef = useRef<HTMLDivElement>(null);
	const promptHistory = useMemo(() => {
		const prompts: string[] = [];
		for (let index = messages.length - 1; index >= 0 && prompts.length < 100; index--) {
			const message = messages[index];
			if (message.role !== "user") continue;
			const text = (typeof message.content === "string"
				? visiblePromptText(message.content)
				: message.content.flatMap((block) => block.type === "text" && !isDesktopWorkspaceContext(block.text) ? [block.text] : []).join("\n")).trim();
			if (text && !text.startsWith("[SYSTEM NOTIFICATION - NOT USER INPUT]") && prompts.at(-1) !== text)
				prompts.push(text);
		}
		return prompts.reverse();
	}, [messages]);
	const historyCursor = useRef<number>(-1);
	const stashedDraft = useRef("");
	const currentDraft = useRef(draft);
	currentDraft.current = draft;
	const active = useRef(true);
	useEffect(() => {
		if (!skillsOpen) return;
		const onDown = (event: MouseEvent) => {
			if (skillsRef.current && !skillsRef.current.contains(event.target as Node)) {
				setSkillsOpen(false);
			}
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setSkillsOpen(false);
				textarea.current?.focus();
			}
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [skillsOpen]);
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
		};
	}, []);
	const fileInput = useRef<HTMLInputElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const composer = useRef<HTMLDivElement>(null);
	const selected = snapshot.models.find(m => m.provider === snapshot.state?.model?.provider && m.id === snapshot.state?.model?.id);
	const hasModel = Boolean(selected);
	const permissionMode = snapshot.active?.permissionMode ?? snapshot.settings.permission;
	const disabled = changing || sending || snapshot.engineStatus !== "ready" || !snapshot.active || !hasModel;
	const attach = async (files: File[]) => {
		try {
			const existingImages = attachments.filter((item) => item.image).length;
			const added: ComposerAttachment[] = [];
			for (const file of files) {
				if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} 超过 10 MB，请缩小后再添加。`);
				if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
					if (4 * Math.ceil(file.size / 3) > maximumImageDataLength)
						throw new Error(`${file.name} 编码后超过 10 MB，请压缩图片后再添加。`);
					if (existingImages + added.filter((item) => item.image).length >= 10)
						throw new Error("每条任务最多添加 10 张图片，请移除多余图片。");
					const data = await new Promise<string>((resolve, reject) => {
						const reader = new FileReader();
						reader.onload = () => resolve(String(reader.result).split(",")[1]);
						reader.onerror = () => reject(new Error(`无法读取 ${file.name}`));
						reader.readAsDataURL(file);
					});
					added.push({ name: file.name, image: { type: "image", mimeType: file.type, data } });
				} else {
					if (file.size > 1024 * 1024 || file.type === "application/pdf")
						throw new Error(`${file.name} 暂不支持。请添加不超过 1 MB 的文本或代码文件。`);
					const text = await file.text();
					if (text.includes("\0")) throw new Error(`${file.name} 是二进制文件，无法作为文本添加。`);
					added.push({ name: file.name, text });
				}
			}
			if (!active.current) return;
			updateAttachments((items) => {
				const next = [...items, ...added];
				draftPrompt({ text: currentDraft.current, attachments: next });
				return next;
			});
		} catch (error) {
			if (active.current) fail(error);
		}
	};
	const unknownConfirmed = useRef("");
	const mirrorRef = useRef<HTMLDivElement>(null);
	// The keyword starts a new turn of a main conversation. It does nothing in a standing ultracode
	// conversation, a subagent's conversation, a slash command, or a message sent while a turn runs.
	const keywordRanges = snapshot.active?.codingTier === "ultracode" || snapshot.active?.kind === "subagent" || running ||
		draft.trimStart().startsWith("/") ? [] : ultracodeKeywordRanges(draft);
	// The mirror mounts when the keyword appears; start it at the textarea's scroll position.
	useLayoutEffect(() => {
		if (mirrorRef.current && textarea.current) {
			mirrorRef.current.scrollTop = textarea.current.scrollTop;
			mirrorRef.current.scrollLeft = textarea.current.scrollLeft;
		}
	});
	const submit = async () => {
		const trimmed = draft.trim();
		if (trimmed.startsWith("/") && !attachments.length) {
			const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
			const cmdName = match?.[1]?.toLowerCase() ?? "";
			const argText = match?.[2]?.trim() ?? "";
			if (cmdName === "clear") {
				setDraft("");
				onBuiltinSlash("new");
				return;
			}
			if (cmdName === "compact" && argText && onCompactInstructions) {
				setDraft("");
				onCompactInstructions(argText);
				return;
			}
			if (cmdName === "btw" && argText && onBtw) {
				setDraft("");
				onBtw(argText);
				return;
			}
			if (cmdName === "loop" && argText && onLoop) {
				setDraft("");
				onLoop(argText);
				return;
			}
			if (cmdName === "batch" && argText && !snapshot.commands.some((c) => c.name.toLowerCase() === "skill:batch")) {
				if (disabled) return;
				setDraft("");
				setSending(true);
				try {
					await send(draftPrompt({
						text: `[Bundled /batch Skill]\n请先分析需求与仓库结构，将下述批量任务拆解为 5–30 个互不重叠的独立子单元，先使用 TodoCreate 写入共享任务清单，再使用并行 Agent(isolation="worktree") 或 WorkflowRun(parallel, phase, budget) 隔离执行并在最后汇总结果：\n\n${argText}`,
						attachments: [],
					}));
				} catch {
				} finally {
					setSending(false);
				}
				return;
			}
			// The commands added after Pi skills existed yield to a Pi command or skill of the same name.
			const shadowed = snapshot.commands.some(
				(c) => c.name.toLowerCase() === cmdName || c.name.toLowerCase() === `skill:${cmdName}`,
			);
			const aliased = BUILTIN_ALIASES[cmdName];
			const candidate = BUILTIN_SLASH_COMMANDS.find((c) => c.name === (aliased ?? cmdName));
			const yields = Boolean(candidate && (BUILTIN_WITH_ARGS.has(candidate.name) || YIELDING_BUILTINS.has(candidate.name)) && shadowed);
			const builtin = yields ? undefined : candidate;
			if (builtin?.name === "grail" && (!snapshot.settings.grailEnabled || argText)) {
				fail(new Error(!snapshot.settings.grailEnabled
					? "圣杯祈愿已关闭。可在设置 → 模型路由与评审中开启。"
					: "鉴定针对当前会话的改动。请单独输入 /grail，后面的内容尚未发送。"));
				return;
			}
			if (builtin && BUILTIN_WITH_ARGS.has(builtin.name)) {
				setDraft("");
				onBuiltinSlash(builtin.name, argText);
				return;
			}
			if (builtin && trimmed === `/${cmdName}`) {
				setDraft("");
				onBuiltinSlash(builtin.name);
				return;
			}
			const piCommand = snapshot.commands.some((c) => c.name.toLowerCase() === cmdName);
			// Claude Code invokes skills as /name; Pi registers them as /skill:name.
			const skill = !piCommand && snapshot.commands.find((c) => c.name.toLowerCase() === `skill:${cmdName}`);
			if (skill) {
				if (disabled) return;
				setSending(true);
				try {
					await send(draftPrompt({ text: `/${skill.name}${argText ? ` ${argText}` : ""}`, attachments: [] }));
				} catch {
					/* The controller keeps the draft and displays the failure. */
				} finally {
					setSending(false);
				}
				return;
			}
			if (!piCommand && CLAUDE_ONLY_COMMANDS.has(cmdName)) {
				if (cmdName === "resume") {
					setDraft("");
					onBuiltinSlash("sessions");
					return;
				}
				if (cmdName === "config") {
					setDraft("");
					openSettings();
					return;
				}
				if ((cmdName === "model" || cmdName === "effort") && !argText) {
					const current = cmdName === "model"
						? `${snapshot.state?.model?.name ?? snapshot.state?.model?.id ?? "未连接"}；用 /model <名称> 切换，例如 /model opus`
						: `${snapshot.state?.thinkingLevel ?? "off"}；可选 ${snapshot.thinkingLevels.join(" / ") || "无"}`;
					fail(new Error(`当前${cmdName === "model" ? "模型" : "思考强度"}：${current}。`));
					return;
				}
				if (cmdName === "model" && argText) {
					const wanted = argText.toLowerCase();
					// Like Claude Code, an alias such as "opus" selects the newest matching model.
					const candidates = snapshot.models
						.filter((m) => m.id.toLowerCase().includes(wanted) || (m.name ?? "").toLowerCase().includes(wanted))
						.sort((a, b) =>
							Number(/\d{8}$/.test(b.id)) - Number(/\d{8}$/.test(a.id)) ||
							a.id.localeCompare(b.id, undefined, { numeric: true }),
						);
					const model =
						snapshot.models.find((m) => m.id.toLowerCase() === wanted || `${m.provider}/${m.id}`.toLowerCase() === wanted) ??
						candidates.at(-1);
					if (!model) {
						fail(new Error(`没有匹配“${argText}”的模型。可用模型见输入框下方的模型选择器。`));
						return;
					}
					setDraft("");
					await command({ type: "set_model", provider: model.provider, modelId: model.id }).catch(fail);
					return;
				}
				if (cmdName === "effort" && argText) {
					const level = snapshot.thinkingLevels.find((l) => l === argText.toLowerCase());
					if (!level) {
						fail(new Error(`当前模型支持的思考强度：${snapshot.thinkingLevels.join(" / ") || "无"}。`));
						return;
					}
					setDraft("");
					await command({ type: "set_thinking_level", level }).catch(fail);
					return;
				}
				fail(new Error(`/${cmdName} 是 Claude Code 命令，Pi Desktop 暂不支持，未发送给模型。输入 / 查看可用命令。`));
				return;
			}
			// A command-shaped name that nothing recognises is probably a typo. Paths such as
			// /Users/me/file contain a slash and are sent as normal text.
			const known = piCommand || Boolean(skill) || Boolean(builtin) ||
				["clear", "compact", "btw", "loop", "batch"].includes(cmdName) || (cmdName in BUILTIN_ALIASES && !yields);
			if (!known && /^[a-z0-9][a-z0-9:_-]*$/i.test(cmdName) && unknownConfirmed.current !== trimmed) {
				unknownConfirmed.current = trimmed;
				fail(new Error(`没有 /${cmdName} 这个命令，未发送。输入 / 查看可用命令；再按一次 Enter 会把这段文字原样发给模型。`));
				return;
			}
		}
		unknownConfirmed.current = "";
		if (!trimmed && !attachments.length) return;
		if (!changing && !sending && !running) {
			if (!snapshot.models.length || (snapshot.active && !hasModel)) return openSettings();
			if (!snapshot.active) return onOpenProject();
		}
		if (disabled) return;
		let effectiveText = draft;
		if (trimmed.startsWith("/") && attachments.length > 0) {
			const slashSkillMatch = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
			const cmdName = slashSkillMatch?.[1]?.toLowerCase() ?? "";
			const argText = slashSkillMatch?.[2]?.trim() ?? "";
			const piCmd = snapshot.commands.some((c) => c.name.toLowerCase() === cmdName);
			const matchedSkill = !piCmd ? snapshot.commands.find((c) => c.name.toLowerCase() === `skill:${cmdName}`) : undefined;
			if (matchedSkill) {
				effectiveText = `/${matchedSkill.name}${argText ? ` ${argText}` : ""}`;
			}
		}
		let input: Extract<Command, { type: "prompt" }>;
		try {
			input = draftPrompt({ text: effectiveText, attachments });
		} catch (error) {
			fail(error);
			return;
		}
		historyCursor.current = -1;
		stashedDraft.current = "";
		setSending(true);
		setLaunching(true);
		window.setTimeout(() => setLaunching(false), 320);
		try {
			await send(input, { text: draft, attachments }, running ? delivery : undefined);
		} catch {
			/* The controller keeps the draft and displays the failure. */
		} finally {
			setSending(false);
		}
	};
	const slashMatch = !slashDismissed ? /^\/([^\s\n]*)$/.exec(draft) : null;
	const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : "";
	const visibleBuiltins = BUILTIN_SLASH_COMMANDS.filter(c => c.name !== "grail" || snapshot.settings.grailEnabled);
	const mergedCommands = [
		...visibleBuiltins.map((c) => ({ name: c.name, description: c.description, source: "builtin" as const })),
		...snapshot.commands.filter((c) => !visibleBuiltins.some((b) => b.name === c.name)),
	];
	const slashOptions = slashMatch
		? mergedCommands.filter((item) => item.name.toLowerCase().includes(slashQuery))
		: [];
	const activeSlashIndex = slashOptions.length ? Math.min(slashIndex, slashOptions.length - 1) : 0;
	const applyDraftEdit = (nextText: string, selStart = nextText.length, selEnd = selStart) => {
		const el = textarea.current;
		if (el && typeof document !== "undefined" && typeof document.execCommand === "function") {
			try {
				el.focus({ preventScroll: true });
				el.setSelectionRange(0, el.value.length);
				const inserted = nextText
					? document.execCommand("insertText", false, nextText)
					: document.execCommand("delete", false);
				if (inserted && el.value === nextText) {
					el.setSelectionRange(selStart, selEnd);
					setSelection({ start: selStart, end: selEnd });
					return;
				}
			} catch {
				// Fall back to direct state update below.
			}
		}
		setDraft(nextText);
		setSelection({ start: selStart, end: selEnd });
	};
	const selectSlash = (name: string) => {
		const builtin = BUILTIN_SLASH_COMMANDS.find((c) => c.name === name);
		const shadowedBuiltin = Boolean(
			builtin &&
				// Same yield rule as the submit path, so the menu reaches a same-named Pi command or skill.
				(BUILTIN_WITH_ARGS.has(builtin.name) || YIELDING_BUILTINS.has(builtin.name)) &&
				snapshot.commands.some((c) => c.name.toLowerCase() === name || c.name.toLowerCase() === `skill:${name}`),
		);
		if (builtin && !shadowedBuiltin && name !== "plan" && name !== "btw" && name !== "rename" && name !== "theme") {
			setDraft("");
			setSlashDismissed(false);
			setSlashIndex(0);
			onBuiltinSlash(builtin.name);
			return;
		}
		const nextText = `/${name} `;
		applyDraftEdit(nextText, nextText.length, nextText.length);
		setSlashDismissed(false);
		setSlashIndex(0);
		textarea.current?.focus();
	};

	// Match the token at the insertion point and keep the rest of the draft intact.
	const atMatch = editorFocused && !atDismissed && !slashMatch && selection.start === selection.end
		? referenceQuery(draft, selection.start)
		: undefined;
	const conversationId = snapshot.active?.id;
	const atQuery = atMatch?.query;
	const fileSearchKey = conversationId && atQuery !== undefined ? `${conversationId}\0${atQuery}` : undefined;
	useEffect(() => {
		if (!fileSearchKey || !conversationId || atQuery === undefined) return;
		let cancelled = false;
		const timer = setTimeout(() => {
			void window.pi.searchFiles(conversationId, atQuery).then(
				(entries) => { if (!cancelled) setFileResults({ key: fileSearchKey, entries }); },
				() => { if (!cancelled) setFileResults({ key: fileSearchKey, entries: [], error: true }); },
			);
		}, 70);
		return () => { cancelled = true; clearTimeout(timer); };
	}, [fileSearchKey, conversationId, atQuery]);

	const filesLoading = Boolean(fileSearchKey && fileResults?.key !== fileSearchKey);
	const atOptions = fileSearchKey && fileResults?.key === fileSearchKey ? fileResults.entries : [];
	const activeAtIndex = atOptions.length ? Math.min(atIndex, atOptions.length - 1) : 0;
	const selectAtFile = (file: FileEntry) => {
		if (!atMatch) return;
		const next = insertFileReference(draft, atMatch, file.path, file.directory);
		applyDraftEdit(next.text, next.cursor, next.cursor);
		setAtDismissed(!file.directory);
		setAtIndex(0);
		requestAnimationFrame(() => {
			textarea.current?.focus();
			textarea.current?.setSelectionRange(next.cursor, next.cursor);
		});
	};
	const removeReference = (ref: ReturnType<typeof fileReferences>[number]) => {
		const editor = textarea.current;
		const direction = editor?.selectionDirection;
		const next = removeFileReference(draft, ref, editor ? { start: editor.selectionStart, end: editor.selectionEnd } : selection);
		applyDraftEdit(next.text, next.selection.start, next.selection.end);
		setAtDismissed(true);
		requestAnimationFrame(() => {
			textarea.current?.focus();
			textarea.current?.setSelectionRange(next.selection.start, next.selection.end, direction);
		});
	};
	const references = useMemo(() => fileReferences(draft), [draft]);
	const referencePathKey = JSON.stringify(references.slice(0, 24).map(({ path }) => path));
	const referenceKey = JSON.stringify([conversationId, snapshot.trust?.decision, referencePathKey]);
	useEffect(() => {
		const paths = JSON.parse(referencePathKey) as string[];
		if (!conversationId || !paths.length) return;
		let active = true;
		void window.pi.checkFileReferences(conversationId, paths).then(
			(statuses) => { if (active) setReferenceStatus({ key: referenceKey, statuses }); },
			() => { if (active) setReferenceStatus({ key: referenceKey, statuses: paths.map(() => "unavailable") }); },
		);
		return () => { active = false; };
	}, [conversationId, referenceKey, referencePathKey]);

	useEffect(() => {
		if (slashOptions.length) document.getElementById(`cc-slash-${activeSlashIndex}`)?.scrollIntoView({ block: "nearest" });
	}, [activeSlashIndex, slashOptions.length]);
	useEffect(() => {
		if (atOptions.length) document.getElementById(`cc-at-${activeAtIndex}`)?.scrollIntoView({ block: "nearest" });
	}, [activeAtIndex, atOptions.length]);
	const skillNeedle = skillsFilter.trim().toLowerCase();
	const skillMatches = snapshot.commands.filter((item) =>
		`${item.name} ${item.description ?? ""}`.toLowerCase().includes(skillNeedle),
	);
	const activeSkill = skillMatches.length ? Math.min(skillsIndex, skillMatches.length - 1) : 0;
	const pickSkill = (name: string) => {
		// Only replace an existing command prefix. Paths and prompt text are user content.
		const text = draft.trimStart();
		const prefix = text.split(/\s/, 1)[0];
		const args = prefix === "/" || mergedCommands.some(item => prefix === `/${item.name}`)
			? text.slice(prefix.length).trimStart() : text;
		const nextText = `/${name} ${args}`;
		setSkillsOpen(false);
		applyDraftEdit(nextText, nextText.length, nextText.length);
		requestAnimationFrame(() => textarea.current?.focus());
	};

	const beginReference = () => {
		const cursor = textarea.current?.selectionEnd ?? draft.length;
		const before = draft.slice(0, cursor);
		const after = draft.slice(cursor);
		const prefix = before + (before && !/[\s(]$/.test(before) ? " @" : "@");
		// Keep adjacent words intact when the user chooses a path from the menu.
		const value = prefix + (after && !/^\s/.test(after) ? " " : "") + after;
		setAtDismissed(false);
		setAtIndex(0);
		applyDraftEdit(value, prefix.length);
	};

	// The menu opens above the editor, which is centered on a fresh conversation.
	const measureMenu = addOpen || skillsOpen || sandboxOpen || slashOptions.length > 0 || !!atMatch;
	useLayoutEffect(() => {
		const root = composer.current;
		const viewport = root?.closest(".cl-conversation");
		const dock = root?.parentElement;
		const text = textarea.current;
		if (!root || !viewport || !dock || !text || (!measureMenu && !welcome)) return;
		const measure = () => {
			// A multiline draft can use the empty space reserved for suggestions.
			if (welcome) dock.style.setProperty("--pi-draft-growth", `${Math.max(0, text.offsetHeight - 56)}px`);
			if (!measureMenu) return;
			const top = root.getBoundingClientRect().top;
			const space = Math.max(72, Math.floor(top - viewport.getBoundingClientRect().top - 12));
			root.style.setProperty("--pi-menu-space", `${space}px`);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(root);
		observer.observe(viewport);
		if (welcome) observer.observe(text);
		measure();
		return () => {
			observer.disconnect();
			dock.style.removeProperty("--pi-draft-growth");
		};
	}, [measureMenu, welcome]);
	const inlineUsage = (!running || waitingForInput) && !dockStatus && hasModel;
	const telemetry = snapshot.active && (
		<StatusLine
			usage={usage}
			snapshot={snapshot}
			running={running}
			hideModel
			canCompact={!running && !changing && messages.length > 0}
			onCompact={() => onBuiltinSlash("compact")}
			onOpenContext={() => onBuiltinSlash("context")}
			onOpenStats={() => onBuiltinSlash("stats")}
		/>
	);
	const showStatus = !inlineUsage || snapshot.active?.codingTier === "multi" || snapshot.active?.codingTier === "ultracode" ||
		snapshot.active?.turnTier === "ultracode" || (backgroundWork && backgroundWork.agents + backgroundWork.workflows + backgroundWork.shells > 0);
	const waitId = dockStatus?.subscriptionId;
	const [extending, setExtending] = useState<string>();
	const progress = dockStatus?.subscriptionProgress;
	const wait = clock && subscriptionWait(dockStatus?.subscriptionStart, clock.now, dockStatus?.subscriptionStage, dockStatus?.subscriptionElapsedMs, progress);
	const remaining = clock ? subscriptionCountdown(progress, clock.now) : undefined;
	const presentation = dockStatus && dockPresentation(dockStatus, wait, Boolean(stopping), Boolean(snapshot.retryWait));
	const dockLabel = presentation?.label;
	const dockTitle = presentation?.motion === "silent" && dockStatus?.stepBadge
		? `${dockLabel} · ${dockStatus.label}` : dockLabel;
	const runElapsedSec = clock ? Math.max(0, Math.floor((clock.now - clock.startedAt) / 1000)) : 0;
	const status = snapshot.active && showStatus && (
		<div className={`cc-dock-header ${dockStatus?.active ? "is-live" : ""}`}>
			<div className="cc-dock-header-left" data-motion={presentation?.motion}>
				{dockStatus?.active && (
					<span className="cl-working">
						<ThreeBodyLoader key={snapshot.active.id} size={24} paused={presentation?.motion !== "orbit"} />
						{presentation?.motion === "silent" && (
							<svg aria-hidden="true" className="cc-star-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor">
								<circle cx="12" cy="12" r="11" strokeDasharray="12 5.28" strokeDashoffset="-2.64" />
								<path d="M12 0v3m0 18v3M0 12h3m18 0h3" />
							</svg>
						)}
					</span>
				)}
				{dockStatus && !dockStatus.active && <span className="cc-dock-orb" aria-hidden="true" />}
				{(snapshot.active?.codingTier === "ultracode" || snapshot.active?.turnTier === "ultracode") && (
					<span
						className="cc-ultracode-badge"
						onClick={() => onBuiltinSlash("swarm")}
						title={snapshot.active?.codingTier === "ultracode"
							? "本会话为 ultracode 档位：模型默认并行编排子 Agent 并逐条复核（点击打开蜂群编排指挥舱 /swarm）"
							: "本轮因提示词含 ultracode 而按 ultracode 运行，结束后恢复会话档位（点击打开蜂群编排指挥舱 /swarm）"}
					>
						<SwarmHexGlyph active={Boolean(dockStatus?.active)} size={11} />
						{snapshot.active?.codingTier === "ultracode" ? "ultracode" : "本轮 ultracode"}
					</span>
				)}
				{snapshot.active?.codingTier === "multi" && snapshot.active?.turnTier !== "ultracode" && (
					<span
						className="cc-multi-badge"
						onClick={() => onBuiltinSlash("swarm")}
						title="本会话为 multi 档位：主控模型拆分任务，交给 Codex / Claude Code / Kimi Code 执行（点击打开蜂群编排指挥舱 /swarm）"
					>
						<SwarmHexGlyph active={Boolean(dockStatus?.active)} size={11} />
						multi{snapshot.settings.multiProfiles?.active ? " · " + snapshot.settings.multiProfiles.active : ""}
					</span>
				)}
				{dockStatus?.stepBadge && <span className="cc-dock-step">{dockStatus.stepBadge}</span>}
				{dockStatus && <span role="status" className="cc-dock-state-label" title={dockTitle}>{dockLabel}</span>}
				{dockStatus?.detail && <span className="cc-dock-state-detail">· {dockStatus.detail}</span>}
				{running && !waitingForInput && (
					<span className="cc-dock-timer" aria-hidden="true">
						{`${String(Math.floor(runElapsedSec / 60)).padStart(2, "0")}:${String(runElapsedSec % 60).padStart(2, "0")}`}
					</span>
				)}
			</div>
			<div className="cc-dock-header-right">
				{backgroundWork && backgroundWork.agents + backgroundWork.workflows + backgroundWork.shells > 0 && (
					<button
						type="button"
						className="cc-bg-pill"
						title={[
							backgroundWork.agents ? `${backgroundWork.agents} 个后台子 Agent` : "",
							backgroundWork.workflows ? `${backgroundWork.workflows} 个工作流` : "",
							backgroundWork.shells ? `${backgroundWork.shells} 个后台命令` : "",
						].filter(Boolean).join("，") + "。点击查看任务列表"}
						onClick={onOpenBackgroundWork}
					>
						<span className="cc-dot run" aria-hidden="true" />
						{backgroundWork.agents + backgroundWork.workflows + backgroundWork.shells} 个后台任务
					</button>
				)}
				{!inlineUsage && telemetry}
			</div>
		</div>
	);
	return (
		<div ref={composer} className={`cl-composer${running ? " is-running" : ""}`}>
			<SurfacePresence show={slashOptions.length > 0} direction="up">
				{(slashRef) => (
					<div ref={slashRef} id="cc-slash-commands" className="cc-slash-menu" role="listbox" aria-label="斜杠命令">
						{slashOptions.map((item, idx) => (
							<button
								type="button"
								key={`${item.source}-${item.name}`}
								role="option"
								aria-selected={idx === activeSlashIndex}
								id={`cc-slash-${idx}`}
								className={`cc-slash-item ${idx === activeSlashIndex ? "active" : ""}`}
								onMouseMove={() => { if (idx !== activeSlashIndex) setSlashIndex(idx); }}
								onMouseDown={event => event.preventDefault()}
								onClick={() => selectSlash(item.name)}
							>
								<span className="cc-slash-name">/{item.name}</span>
								{item.description && <span className="cc-slash-desc">{item.description}</span>}
							</button>
						))}
					</div>
				)}
			</SurfacePresence>
			<SurfacePresence show={Boolean(atMatch)} direction="up">
				{(atRef) => (
					<div ref={atRef} className="cc-slash-menu" id="cc-at-files" role="listbox" aria-label="引用项目文件" aria-busy={filesLoading}>
						{!atOptions.length && <div className="cc-reference-empty" role="status">
							{filesLoading ? "正在查找项目文件…" : fileResults?.error ? "无法查找项目文件" : "没有匹配的项目文件"}
						</div>}
						{atOptions.map((file, idx) => (
							<button
								type="button"
								key={file.path}
								role="option"
								aria-selected={idx === activeAtIndex}
								id={`cc-at-${idx}`}
								className={`cc-slash-item ${idx === activeAtIndex ? "active" : ""}`}
								onMouseMove={() => { if (idx !== activeAtIndex) setAtIndex(idx); }}
								onMouseDown={event => event.preventDefault()}
								onClick={() => selectAtFile(file)}
							>
								{file.directory ? <Folder size={13} /> : <File size={13} />}
								<span className="cc-slash-name">@{file.path}{file.directory ? "/" : ""}</span>
							</button>
						))}
					</div>
				)}
			</SurfacePresence>
			{wait && waitId && !stopping && remaining !== undefined && !["confirming", "file", "completed"].includes(dockStatus?.subscriptionStage ?? "") && (
				<div className="pi-plan-note">
					<span>{remaining ? `若无新进展，约 ${remaining} 秒后自动停止` : "正在确认订阅状态"}</span>
					{progress?.extension === "active"
						? <span role="status">已延长等待 2 分钟</span>
						: progress?.extension === "spent" ? <span>本次延长已用完</span>
						: <button type="button" className="cc-mini-btn" disabled={!remaining || extending === waitId} onClick={() => {
							setExtending(waitId);
							void window.pi.extendSubscriptionWait(waitId).then(ok => {
								if (!ok) fail(new Error("本次等待已结束或状态已更新。"));
							}).catch(fail).finally(() => setExtending(undefined));
						}}>延长等待 2 分钟</button>}
				</div>
			)}
			{snapshot.settings.chatgpt?.enabled && snapshot.settings.chatgpt.transport === "direct" &&
				snapshot.state?.model?.provider === CHATGPT_PROVIDER && <div className="pi-plan-note">
					<span>{snapshot.subscriptionAccount?.blocked ? "ChatGPT 套餐已暂停 · 检查限额后请在订阅设置刷新" : "正在使用 ChatGPT 套餐"}</span>
					<ManagePlanUsage />
				</div>}
			{subscriptionAccount && <SubscriptionStrip snapshot={snapshot} account={subscriptionAccount} open={() => onBuiltinSlash("stats")} />}
			<form
				className={`cl-composer-box ${draggingFiles ? "is-dragging" : ""}`.trim()}
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
				onDragEnter={(event) => {
					if (!Array.from(event.dataTransfer.types).includes("Files")) return;
					event.preventDefault();
					dragDepth.current += 1;
					setDraggingFiles(true);
				}}
				onDragOver={(event) => {
					event.preventDefault();
					if (Array.from(event.dataTransfer.types).includes("Files") && !draggingFiles) {
						setDraggingFiles(true);
					}
				}}
				onDragLeave={(event) => {
					if (!Array.from(event.dataTransfer.types).includes("Files")) return;
					dragDepth.current = Math.max(0, dragDepth.current - 1);
					if (dragDepth.current === 0 || !event.currentTarget.contains(event.relatedTarget as Node | null)) {
						dragDepth.current = 0;
						setDraggingFiles(false);
					}
				}}
				onDrop={(event) => {
					event.preventDefault();
					dragDepth.current = 0;
					setDraggingFiles(false);
					void attach(Array.from(event.dataTransfer.files));
				}}
			>
				<SurfacePresence show={draggingFiles} direction="pill" group="composer-drop">
					{(dropRef) => (
						<div ref={dropRef} className="cc-composer-dropzone" aria-hidden="true">
							<span className="cc-composer-dropzone-badge">
								<Paperclip size={17} />
								<span>松手添加图片或代码附件</span>
							</span>
						</div>
					)}
				</SurfacePresence>
				{dockStatus && status}
				<SurfacePresence show={attachments.length > 0} direction="banner" group="attachments">
					{(attRef) => (
						<div ref={attRef} className="cl-attachments">
							{attachments.map((item, index) => (
								<span key={`${item.name}-${index}`} className="cc-attachment-chip" title={item.name}>
									{item.image ? (
										<img
											className="cc-attach-thumb"
											src={`data:${item.image.mimeType};base64,${item.image.data}`}
											alt=""
											aria-hidden="true"
										/>
									) : (
										<File size={12} aria-hidden="true" />
									)}
									{item.text || item.image ? (
										<button
											type="button"
											className="cc-attach-preview-btn"
											title={item.image ? "点击放大预览图片" : "点击预览文本附件内容"}
											onClick={() => setPreviewAttachment(item)}
										>
											<span className="cl-attachment-name">{item.name}</span>
											<Eye size={11} aria-hidden="true" />
										</button>
									) : (
										<span className="cl-attachment-name">{item.name}</span>
									)}
									<button
										type="button"
										aria-label={`移除附件 ${item.name}`}
										onClick={() => {
											updateAttachments((items) => items.filter((_, at) => at !== index));
											textarea.current?.focus();
										}}
									>
										<X size={13} />
									</button>
								</span>
							))}
						</div>
					)}
				</SurfacePresence>
				<SurfacePresence show={references.some((ref) => ref.from !== atMatch?.from)} direction="banner" group="references">
					{(refWrap) => (
						<div ref={refWrap} className="cl-attachments cc-reference-chips" role="list" aria-label="草稿的文件引用">
							{references.map((ref, index) => {
								if (ref.from === atMatch?.from) return null;
								const status = index >= 24 ? "超过单次引用上限" : referenceStatus?.key === referenceKey
									? REFERENCE_STATUS_LABEL[referenceStatus.statuses[index] ?? "unavailable"] : "检查中";
								return (
									<span key={ref.from} className="cc-attachment-chip" role="listitem" title={`${ref.path} · ${status}`}>
										<File size={12} aria-hidden="true" />
										<span className="cl-attachment-name">{ref.path}</span>
										<span className="cc-reference-status">{status}</span>
										<button type="button" aria-label={`移除引用 ${ref.path}`} onClick={() => removeReference(ref)}><X size={13} /></button>
									</span>
								);
							})}
						</div>
					)}
				</SurfacePresence>
				<div className="cc-input-wrap">
				{/* Mirrors the draft behind the textarea so the ultracode keyword can glow in place. */}
				{keywordRanges.length > 0 && (
					<div className="cc-keyword-mirror" aria-hidden="true" ref={mirrorRef}>
						{keywordSegments(draft, keywordRanges).map((segment, index) =>
							segment.keyword ? <mark key={index} className="cc-ultracode-word">{segment.text}</mark> : <span key={index}>{segment.text}</span>)}
						{"\u200b"}
					</div>
				)}
				<textarea
					className={keywordRanges.length ? "has-keyword" : undefined}
					onScroll={(event) => {
						if (mirrorRef.current) {
							mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
							mirrorRef.current.scrollLeft = event.currentTarget.scrollLeft;
						}
					}}
					ref={(el) => {
						textarea.current = el;
						if (inputRef) inputRef.current = el;
					}}
					aria-label="输入任务"
					value={draft}
					aria-controls={atMatch ? "cc-at-files" : slashOptions.length ? "cc-slash-commands" : undefined}
					aria-activedescendant={atOptions.length ? `cc-at-${activeAtIndex}` : slashOptions.length ? `cc-slash-${activeSlashIndex}` : undefined}
					onFocus={(event) => {
						setEditorFocused(true);
						setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd });
					}}
					onSelect={(event) => {
						const { selectionStart: start, selectionEnd: end } = event.currentTarget;
						setSelection((previous) => previous.start === start && previous.end === end ? previous : { start, end });
					}}
					onBlur={() => {
						setEditorFocused(false);
						// Menu items use onMouseDown + preventDefault, so this only fires for clicks elsewhere.
						if (slashOptions.length) setSlashDismissed(true);
					}}
					placeholder={
						!snapshot.models.length || (snapshot.active && !hasModel)
							? "可以先写下任务，按 Enter 连接模型"
							: !snapshot.active ? "先打开项目文件夹"
							: running ? "补充本轮任务的要求…" : "描述你想完成的任务…"
					}
					onChange={(event) => {
						setSlashDismissed(false);
						setAtDismissed(false);
						setSlashIndex(0);
						setAtIndex(0);
						setSelection({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd });
							historyCursor.current = -1;
							setDraft(event.target.value);
					}}
					onPaste={(event) => {
						const pasted = event.clipboardData.getData("text/plain");
						const files = Array.from(event.clipboardData.files);
						const isSyntheticRichTextBitmap = Boolean(
							pasted.trim() &&
							event.clipboardData.types.includes("text/html") &&
							files.length === 1 &&
							files[0].type.startsWith("image/"),
						);
						if (files.length && !isSyntheticRichTextBitmap) {
							event.preventDefault();
							void attach(files);
							return;
						}
						if (pasted && snapshot.active && !pasted.includes("\0")) {
							const lineCount = pasted.replace(/\r?\n$/, "").split("\n").length;
							const byteLen = new TextEncoder().encode(pasted).byteLength;
							if (byteLen > 1024 * 1024) {
								event.preventDefault();
								fail(new Error("粘贴内容超过 1 MB 上限，请精简内容或保存为文件后添加。"));
								return;
							}
							if (lineCount >= 28 || pasted.length >= 2000) {
								event.preventDefault();
								try {
									updateAttachments((items) => {
										const seq = items.filter((i) => i.name.startsWith("粘贴文本")).length + 1;
										const label = seq > 1 ? `粘贴文本 #${seq} (${lineCount} 行)` : `粘贴文本 (${lineCount} 行)`;
										const next = [...items, { name: label, text: pasted }];
										draftPrompt({ text: currentDraft.current, attachments: next });
										return next;
									});
								} catch (error) {
									fail(error);
								}
							}
						}
					}}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Tab" && event.shiftKey && !changing && snapshot.active && !slashOptions.length && !atMatch) {
							event.preventDefault();
							const current = CYCLABLE_PERMISSIONS.indexOf(permissionMode);
							const next = CYCLABLE_PERMISSIONS[(current + 1) % CYCLABLE_PERMISSIONS.length];
							setPermission(next);
							return;
						}
						if (slashOptions.length > 0) {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setSlashIndex((idx) => (idx + 1) % slashOptions.length);
								return;
							}
							if (event.key === "ArrowUp") {
								event.preventDefault();
								setSlashIndex((idx) => (idx - 1 + slashOptions.length) % slashOptions.length);
								return;
							}
							if ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)) {
								event.preventDefault();
								selectSlash(slashOptions[activeSlashIndex].name);
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								setSlashDismissed(true);
								return;
							}
						}
						if (atOptions.length > 0) {
							if (event.key === "ArrowDown") {
								event.preventDefault();
								setAtIndex((idx) => (idx + 1) % atOptions.length);
								return;
							}
							if (event.key === "ArrowUp") {
								event.preventDefault();
								setAtIndex((idx) => (idx - 1 + atOptions.length) % atOptions.length);
								return;
							}
							if ((event.key === "Tab" && !event.shiftKey) || (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing)) {
								event.preventDefault();
								selectAtFile(atOptions[activeAtIndex]);
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								setAtDismissed(true);
								return;
							}
						}
						if (event.key === "Escape" && atMatch) {
							event.preventDefault();
							setAtDismissed(true);
							return;
						}
						if (event.key === "Enter" && !event.shiftKey && filesLoading) {
							event.preventDefault();
							return;
						}
						if (event.key === "Escape" && running) {
							event.preventDefault();
							stop();
							return;
						}
						const caretCollapsed = event.currentTarget.selectionStart === event.currentTarget.selectionEnd;
						const onFirstLine = caretCollapsed && !draft.slice(0, event.currentTarget.selectionStart).includes("\n");
						const onLastLine = caretCollapsed && !draft.slice(event.currentTarget.selectionEnd).includes("\n");
						if (event.key === "ArrowUp" && draft === "" && historyCursor.current === -1 && onFocusSubagentPanel?.()) {
							event.preventDefault();
							return;
						}
						if (event.key === "ArrowUp" && promptHistory.length > 0 && onFirstLine && (!draft.includes("\n") || historyCursor.current !== -1)) {
							if (historyCursor.current === -1) stashedDraft.current = draft;
							const cursor = historyCursor.current === -1 ? promptHistory.length - 1 : Math.max(0, historyCursor.current - 1);
							event.preventDefault();
							historyCursor.current = cursor;
							setDraft(promptHistory[cursor]);
							return;
						}
						if (event.key === "ArrowDown" && historyCursor.current !== -1 && onLastLine) {
							event.preventDefault();
							if (historyCursor.current >= promptHistory.length - 1) {
								historyCursor.current = -1;
								const restored = stashedDraft.current;
								stashedDraft.current = "";
								setDraft(restored);
							} else {
								historyCursor.current += 1;
								setDraft(promptHistory[historyCursor.current]);
							}
							return;
						}
						if (event.key === DEFAULT_DESKTOP_KEYBINDINGS.submit && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							void submit();
						}
					}}
				/>
				</div>
				{keywordRanges.length > 0 && <span className="cc-keyword-hint">本轮按 ultracode 运行</span>}
				<div className="cc-dock-toolbar">
					<div className="cc-dock-left">
						<div className="pi-add" ref={addRef} onKeyDown={event => {
							const trigger = addRef.current?.querySelector("button");
							if (addMenu === "tier" && (event.key === "Escape" || event.key === "ArrowLeft")) {
								event.preventDefault();
								event.stopPropagation();
								showTiers(false);
								return;
							}
							if (event.key === "Escape" && addOpen) {
								event.preventDefault();
								event.stopPropagation();
								setAddOpen(false);
								trigger?.focus();
							}
							if (event.key === "ArrowDown" || event.key === "ArrowUp") {
								event.preventDefault();
								if (!addOpen) setAddOpen(true);
								const step = event.key === "ArrowDown" ? 1 : -1;
								requestAnimationFrame(() => {
									const items = [...(addRef.current?.querySelectorAll<HTMLButtonElement>(".pi-add-list button:enabled") ?? [])];
									const index = items.findIndex(item => item === document.activeElement);
									items[index < 0 ? step > 0 ? 0 : items.length - 1 : (index + step + items.length) % items.length]?.focus();
								});
							}
						}}>
							<button type="button" className="cl-icon-btn" aria-label="添加内容" aria-expanded={addOpen}
								title="附件、引用、技能与编排档位" onClick={() => setAddOpen(!addOpen)}><Plus size={19} /></button>
							{addMenu === "tier" && <div className="pi-add-list pi-tier-list" role="group" aria-label="编排档位">
								<button type="button" onClick={() => showTiers(false)}><ChevronLeft size={15} />编排档位</button>
								{tierChoices.map(choice => (
									<button type="button" key={choice.value} value={choice.value}
										aria-pressed={choice.value === tier.value}
										disabled={changing || !snapshot.active || snapshot.active.kind === "subagent"}
										onClick={() => {
											setAddOpen(false);
											addRef.current?.querySelector("button")?.focus();
											if (tier.value !== choice.value) setCodingTier(choice.value);
										}}>
										<span>{choice.label}<small>{choice.hint}</small></span>
										{choice.value === tier.value && <Check size={15} aria-hidden />}
									</button>
								))}
							</div>}
							{addMenu === "add" && <div className="pi-add-list" role="group" aria-label="添加内容与工具" onClick={event => {
								if ((event.target as Element).closest("button:enabled:not(.pi-tier-link)")) setAddOpen(false);
							}}>
								<button type="button" onClick={() => { addRef.current?.querySelector("button")?.focus(); fileInput.current?.click(); }}>
									<Paperclip size={15} />添加附件</button>
								<button type="button" disabled={changing} aria-label="@ 引用文件" onClick={beginReference}>
									<AtSign size={15} />引用文件<kbd>@</kbd></button>
								{!draft && <button type="button" disabled={changing} onClick={() => { setSlashDismissed(false); applyDraftEdit("/"); }}>
									<Slash size={15} />快捷指令<kbd>/</kbd></button>}
								{snapshot.commands.length > 0 && <button type="button" className="pi-skill-item" onClick={() => {
									setSkillsFilter(""); setSkillsIndex(0); setSkillsOpen(true);
								}}><Blocks size={15} />技能与命令</button>}
								<button type="button" aria-label="编排档位" className="pi-tier-link"
									disabled={changing || !snapshot.active || snapshot.active.kind === "subagent"}
									onKeyDown={event => {
										if (event.key === "ArrowRight") { event.preventDefault(); showTiers(true); }
									}}
									onClick={() => showTiers(true)}>
									<Workflow size={15} />编排档位<span>{tier.label}</span><ChevronRight size={14} />
								</button>
							</div>}
						</div>
						<div className="pi-model-group" role="group" aria-label="模型与思考强度">
							<SelectPopover
								ariaLabel="选择模型"
								className="cc-dock-model"
								value={selected ? `${selected.provider}\0${selected.id}` : ""}
								placeholder="未连接模型"
								disabled={changing || running || !snapshot.models.length}
								options={snapshot.models.map((model) => ({
									value: `${model.provider}\0${model.id}`,
									label: model.name || model.id,
									hint: model.provider === CHATGPT_PROVIDER ? "ChatGPT 订阅" : undefined,
								}))}
								onChange={(val) => {
									const [provider, modelId] = val.split("\0");
									if (provider && modelId) void command({ type: "set_model", provider, modelId });
								}}
							/>
							{snapshot.thinkingLevels.length > 0 && (
								<SelectPopover
									ariaLabel="思考强度"
									className="pi-effort"
									title="思考强度"
									value={snapshot.state?.thinkingLevel ?? "off"}
									disabled={changing || running || !snapshot.thinkingLevels.length}
									options={snapshot.thinkingLevels.map((level) => ({
										value: level,
										label: THINKING_HINT[level] ?? level,
									}))}
									onChange={(val) => void command({ type: "set_thinking_level", level: val as ThinkingLevel })}
								/>
							)}
						</div>
						<div className="pi-access-group" role="group" aria-label="执行权限与沙箱">
							<SelectPopover
								ariaLabel="权限模式"
								dotClass={permissionMode}
								pillClassName="ghost"
								title="切换权限模式（快捷键 Shift+Tab）"
								value={permissionMode}
								disabled={changing || !snapshot.active}
								options={(Object.keys(PERMISSION_LABEL) as PermissionMode[]).map((mode) => ({
									value: mode,
									label: PERMISSION_LABEL[mode],
									shortLabel: PERMISSION_SHORT_LABEL[mode],
									dotClass: mode,
								}))}
								onChange={(val) => setPermission(val as PermissionMode)}
							/>
							<SandboxControl
								enabled={Boolean(snapshot.settings.sandbox)}
								offline={Boolean(snapshot.settings.sandbox && snapshot.settings.sandboxOffline)}
								status={sandboxStatus}
								projectPath={activeProject?.path}
								disabled={changing || running}
								open={sandboxOpen}
								onOpenChange={setSandboxOpen}
								onChange={onUpdateSandbox}
							/>
						</div>
					</div>
					<div className="cc-dock-right">
						{inlineUsage && telemetry}
						{snapshot.commands.length > 0 && (
							<div className="cl-skills" ref={skillsRef}>
								<SurfacePresence show={skillsOpen} direction="up">
									{(skillsMenuRef) => (
									<div ref={skillsMenuRef} className="cl-skills-list" role="region" aria-label="Skills 列表">
										<input
											className="cc-skills-filter"
											placeholder="搜索技能或命令…"
											aria-label="搜索技能或命令"
											value={skillsFilter}
											autoFocus data-autofocus
											onChange={(event) => {
												setSkillsFilter(event.target.value);
												setSkillsIndex(0);
											}}
											onKeyDown={(event) => {
												if (event.nativeEvent.isComposing || !skillMatches.length) return;
												if (event.key === "ArrowDown" || event.key === "ArrowUp") {
													event.preventDefault();
													const next = (activeSkill + (event.key === "ArrowDown" ? 1 : -1) + skillMatches.length) % skillMatches.length;
													setSkillsIndex(next);
													document.getElementById(`cc-skill-${next}`)?.scrollIntoView({ block: "nearest" });
												} else if (event.key === "Enter") {
													event.preventDefault();
													pickSkill(skillMatches[activeSkill].name);
												}
											}}
										/>
										<div className="cc-skills-items" role="listbox" aria-label="技能与命令">
											{skillMatches.length === 0 && <p className="cc-search-empty">没有匹配的技能或命令</p>}
											{skillMatches.map((item, idx) => (
												<button
													type="button"
													key={`${item.source}-${item.name}`}
													id={`cc-skill-${idx}`}
													role="option"
													aria-selected={idx === activeSkill}
													className={idx === activeSkill ? "active" : undefined}
													onMouseMove={() => { if (idx !== activeSkill) setSkillsIndex(idx); }}
													onClick={() => pickSkill(item.name)}
													title={"/" + item.name + (item.description ? "\n" + item.description : "")}
												>
													<span className="cc-skill-name">/{item.name}</span>
													<span className="cc-skill-desc">{item.description || item.source}</span>
												</button>
											))}
										</div>
									</div>
									)}
								</SurfacePresence>
							</div>
						)}
						{!snapshot.models.length || (snapshot.active && !hasModel) ? (
							<button type="button" className="cl-config cc-dock-setup-cta" onClick={openSettings}>
								连接模型
							</button>
						) : !snapshot.active ? (
							<button type="button" className="cl-config cc-dock-setup-cta" onClick={onOpenProject}>
								选择项目
							</button>
						) : !snapshot.commands.length ? (
							<button type="button" className="cl-config" onClick={openSettings}>
								配置
							</button>
						) : null}
						{running && (
							<>
								<SelectPopover
									ariaLabel="补充指令发送时机"
									className="cc-dock-delivery"
									align="right"
									value={delivery}
									disabled={disabled}
									options={[
										{ value: "steer", label: "下一工具步骤" },
										{ value: "followUp", label: "本轮结束后" },
									]}
									onChange={(val) => setDelivery(val as NonNullable<Prompt["streamingBehavior"]>)}
								/>
								<button type="button" className="cl-send stop" aria-label="停止任务" title="停止本轮回复和本机后台命令（Esc）" onClick={stop} disabled={stopping}>
									<Square size={11} fill="currentColor" />
									<span>停止</span>
								</button>
							</>
						)}
						{(running || (snapshot.active && hasModel)) && <button
							type="submit"
							data-send-mode={running ? "append" : "send"}
							className={`cl-send ${launching ? "is-launching" : ""}`.trim()}
							aria-label={running ? "追加指令" : "发送任务"}
							title={running ? "追加指令（Enter）" : "发送任务（Enter）"}
							disabled={disabled || (!draft.trim() && !attachments.length)}
						>
							<i key={running ? "append" : "send"} className="cc-send-icon-morph" aria-hidden="true">
								{snapshot.settings.theme === "grail" ? <CommandSealIcon width={15} height={15} /> : <ArrowUp size={19} strokeWidth={2.3} />}
							</i>
							<span>{running ? "追加" : "发送"}</span>
						</button>}
					</div>
				</div>
			</form>
			{!dockStatus && status}
			{welcome && (
				<div className="pi-starter-slot" data-drafting={!!draft || !!attachments.length}>
					{!changing && !draft && !attachments.length && (
						<StarterActions onChoose={(prompt) => applyDraftEdit(prompt)} />
					)}
				</div>
			)}
			<input
				ref={fileInput}
				type="file"
				tabIndex={-1}
				multiple
				className="visually-hidden"
				aria-label="选择附件"
				onChange={(event) => {
					void attach(Array.from(event.target.files ?? []));
					event.target.value = "";
				}}
			/>
			{previewAttachment && (
				<Modal
					title={previewAttachment.name}
					close={() => setPreviewAttachment(null)}
					wide
					className={previewAttachment.image ? "cc-image-preview-modal" : ""}
				>
					<div className="simple-dialog">
						{previewAttachment.image ? (
							<div className="cc-image-preview-stage">
								<img
									src={`data:${previewAttachment.image.mimeType};base64,${previewAttachment.image.data}`}
									alt={previewAttachment.name}
								/>
							</div>
						) : (
							<pre className="cc-paste-preview-box">{previewAttachment.text ?? ""}</pre>
						)}
						<div className="dialog-actions">
							<span />
							<button type="button" className="primary-button" onClick={() => setPreviewAttachment(null)}>
								关闭预览
							</button>
						</div>
					</div>
				</Modal>
			)}
		</div>
	);
}

/** Split a draft into plain and keyword runs for the highlight mirror. */
function keywordSegments(text: string, ranges: ReadonlyArray<[number, number]>): Array<{ text: string; keyword: boolean }> {
	const segments: Array<{ text: string; keyword: boolean }> = [];
	let cursor = 0;
	for (const [from, to] of ranges) {
		if (from > cursor) segments.push({ text: text.slice(cursor, from), keyword: false });
		segments.push({ text: text.slice(from, to), keyword: true });
		cursor = to;
	}
	if (cursor < text.length) segments.push({ text: text.slice(cursor), keyword: false });
	return segments;
}
