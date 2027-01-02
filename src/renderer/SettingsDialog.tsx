import { PERMISSION_LABEL, PERMISSION_SHORT_LABEL } from "./model-labels.ts";
import { useExitGuard } from "./useExitGuard.ts";
import { ModelBudgetEditor } from "./ModelBudgetEditor.tsx";
import { parseBudgets } from "../model-budget.ts";
import { ChatGPTConnection } from "./ChatGPTConnection.tsx";
import { TechExplosionMotif } from "./three-body-motifs.tsx";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { editorErrorMessage as settingsErrorMessage } from "./useEditorGuard.ts";
import { Bell, BookMarked, BookOpen, Bot, Globe, Network, Plug, Route, Search, ShieldCheck, Webhook, Wrench } from "lucide-react";
import type {
	ConnectionInput,
	ConnectionMode,
	ConnectionProtocol,
	ConnectionTestResult,
	ProviderBalanceResult,
	DesktopAPI,
	EditorChoice,
	SkinChoice,
	OutputStyleInfo,
	PermissionMode,
	Provider,
	ProviderPreset,
	SandboxStatus,
	Settings,
	Snapshot,
} from "../shared.ts";
import { Modal } from "../prototype/ui.tsx";
import { useConfirmation } from "./ConfirmationDialog.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { SelectPopover } from "./SelectPopover.tsx";
import { SmoothCollapse } from "./SmoothCollapse.tsx";
import { validateEndpoint } from "../model-connections.ts";
import { publishBalance } from "./status-line-state.ts";
import { parseForegroundMinutes } from "./settings-input.ts";
import { MODEL_ROUTING_ROLES, type ModelRoutingRole } from "../agent-types.ts";
import { reviewRoutes } from "../model-routing.ts";
import { MultiProfileEditor } from "./MultiProfileEditor.tsx";
import "./settings-dialog.css";
import "./settings-preferences.css";

const ROUTING_LABELS: Record<ModelRoutingRole, { title: string; hint: string }> = {
	explore: { title: "Explore（检索）", hint: "只读找代码，适合便宜快速的模型" },
	plan: { title: "Plan（规划）", hint: "只读出方案，适合推理强的模型" },
	review: { title: "Review（审查）", hint: "只读审改动，选一个和主模型不同的模型做交叉审查" },
};

type Section = "connection" | "appearance" | "budget" | "agents" | "routing" | "multi" | "network";

interface SearchField {
	label: string;
	keywords?: string;
	advanced?: boolean;
}

// Labels also identify the focus target, even for controls that mount on demand.
const searchFields: Record<Section, SearchField[]> = {
	connection: [
		{ label: "API Key", keywords: "密钥 密匙 令牌 apikey" },
		{ label: "模型服务商", keywords: "provider anthropic openai gemini deepseek openrouter" },
		{ label: "默认模型" },
		{ label: "使用自定义接口", keywords: "API 地址 接口地址 接口协议 base url 自定义模型 ID", advanced: true },
		{ label: "取 Key 命令", keywords: "keyCommand", advanced: true },
		{ label: "自定义请求头", keywords: "headers", advanced: true },
		{ label: "Pi 配置目录", keywords: "agentdir", advanced: true },
	],
	appearance: [
		{ label: "外观", keywords: "theme light dark grail 主题 深色 暗色 夜间 黑色 浅色 亮色 跟随系统 圣杯" },
		{ label: "默认权限", keywords: [...Object.values(PERMISSION_SHORT_LABEL), ...Object.values(PERMISSION_LABEL), "不询问", "dontAsk"].join(" ") },
		{ label: "输出风格", keywords: "output style 自定义风格 output-styles" },
		{ label: "打开文件的编辑器", keywords: "editor" },
		{ label: "启用网络搜索 WebSearch", keywords: "web search 联网工具 DeepSeek Search API Key" },
		{ label: "开启 macOS 命令沙箱", keywords: "sandbox seatbelt 禁止 Bash 命令访问网络 内置文件保护" },
	],
	agents: [
		{ label: "子 Agent 默认后台运行", keywords: "subagent 子agent" },
		{ label: "前台子 Agent 最长等待", keywords: "等待时长" },
		{ label: "子 Agent 最大嵌套深度", keywords: "depth" },
		{ label: "最大并发子 Agent 数", keywords: "concurrent" },
		{ label: "允许 fork 子 Agent" },
		{ label: "隔离可写 worktree 子 Agent Bash" },
		{ label: "启用定时唤醒与 /loop 自动任务", keywords: "cron" },
		{ label: "停用全部 Hooks" },
		{ label: "实验性 Agent Teams 多成员协作" },
	],
	routing: [
		{ label: "狼人杀 · 自动核验", keywords: "狼人 狼 自动验证 werewolf" },
		{ label: "圣杯祈愿 · 手动鉴定", keywords: "grail 圣杯鉴定 质量鉴定" },
		{ label: "标准档智能模型路由", keywords: "自动分流 智能调度 盲解 虚拟模型" },
		{ label: "备用模型", keywords: "fallback" },
		{ label: "鉴定评审模型", keywords: "grail 圣杯鉴定 质量鉴定" },
		{ label: "单次鉴定费用上限", keywords: "单次鉴定预算" },
		{ label: "鉴定超时" },
		...MODEL_ROUTING_ROLES.map((role) => ({
			label: `${ROUTING_LABELS[role].title} 模型`,
			keywords: role === "review" ? "狼人杀 狼人核验" : "",
		})),
	],
	budget: [
		{ label: "限额模型", keywords: "模型限额 模型预算 token 折算 api 报价 单价 用量统计 额度上限" },
		{ label: "单个会话费用上限", keywords: "cost budget 预算" },
		{ label: "账户余额底线", keywords: "balance" },
		{ label: "状态栏显示账户余额" },
		{ label: "任务桌面通知", keywords: "notification" },
	],
	network: [
		{ label: "代理地址", keywords: "proxy" },
		{ label: "不走代理的地址", keywords: "noproxy no_proxy 绕过" },
		{ label: "自定义 CA 证书", keywords: "cert TLS" },
		{ label: "允许代理 fake-ip 地址" },
	],
	multi: [],
};

export function searchField(section: Section, query: string) {
	return searchFields[section].find((field) => `${field.label} ${field.keywords ?? ""}`.toLowerCase().includes(query));
}

interface ConnectionDraft {
	mode: ConnectionMode;
	apiKey: string;
	keyCommand: string;
	headerText: string;
	clearHeaders: boolean;
	baseUrl: string;
	modelId: string;
	api: ConnectionProtocol;
	customModel: boolean;
	advanced: boolean;
	makeDefault: boolean;
}

/** "provider/id" select value for each role; "" means inherit the parent's model. */
function routingKeys(routing: Settings["modelRouting"]): Record<ModelRoutingRole, string> {
	const keys = { explore: "", plan: "", review: "" };
	for (const role of MODEL_ROUTING_ROLES) {
		const ref = routing?.[role];
		if (ref) keys[role] = `${ref.provider}/${ref.id}`;
	}
	return keys;
}

function parseRoutingKey(key: string): { provider: string; id: string } | undefined {
	const at = key.indexOf("/");
	return at > 0 && at < key.length - 1 ? { provider: key.slice(0, at), id: key.slice(at + 1) } : undefined;
}

const protocols: { value: ConnectionProtocol; label: string }[] = [
	{ value: "anthropic-messages", label: "Anthropic Messages" },
	{ value: "openai-responses", label: "OpenAI Responses" },
	{ value: "openai-completions", label: "OpenAI Chat Completions（兼容接口）" },
	{ value: "google-generative-ai", label: "Google Gemini" },
];

function connectionValues(settings: Settings, preset: ProviderPreset) {
	const stored = settings.connections[preset.provider];
	const preferred =
		settings.defaultModel?.provider === `desktop-${preset.provider}` ? settings.defaultModel.id : undefined;
	const modelId = preferred ?? stored?.modelId ?? preset.defaultModelId;
	const unknownModel = !preset.models.some((model) => model.id === modelId);
	const mode: ConnectionMode = stored?.mode ?? (stored?.baseUrl || stored?.api || unknownModel ? "custom" : "preset");
	return {
		mode,
		keyCommand: stored?.keyCommand ?? "",
		headerNames: stored?.headerNames ?? [],
		modelId: mode === "preset" && unknownModel ? preset.defaultModelId : modelId,
		baseUrl: stored?.baseUrl ?? "",
		api: stored?.api ?? preset.models.find((model) => model.id === modelId)?.api ?? preset.api,
	};
}

/** Parses "Name: value" lines into headers, or returns an error message. */
export function parseHeaderLines(text: string): Record<string, string> | string {
	const headers: Record<string, string> = {};
	const names = new Set<string>();
	for (const [index, raw] of text.split("\n").entries()) {
		const line = raw.trim();
		if (!line) continue;
		const colon = line.indexOf(":");
		if (colon <= 0) return `第 ${index + 1} 行请求头应为“名称: 值”。`;
		const name = line.slice(0, colon).trim();
		if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(name)) return `第 ${index + 1} 行请求头名称无效。`;
		if (/^(host|connection|content-length|transfer-encoding|__proto__)$/i.test(name)) return `第 ${index + 1} 行请求头名称不可用。`;
		if (names.size >= 32) return "自定义请求头最多 32 个。";
		if (names.has(name.toLowerCase())) return `第 ${index + 1} 行请求头名称重复，请合并为一行。`;
		names.add(name.toLowerCase());
		const value = line.slice(colon + 1).trim();
		if (value.length > 8192 || /[\r\0]/.test(value)) return `第 ${index + 1} 行请求头的值无效。`;
		headers[name] = value;
	}
	return headers;
}

export function SettingsDialog({
	settings,
	presets,
	models = [],
	modelUsage,
	sessionModel,
	connectionOnly = false,
	busy,
	close,
	apply,
	onSaved,
	onOpenHub,
}: {
	settings: Settings;
	presets: ProviderPreset[];
	/** Models the active conversation can reach; routing choices are limited to these. */
	models?: Array<Pick<Snapshot["models"][number], "provider" | "id" | "name" | "subscriptionRates" | "cost">>;
	modelUsage?: Snapshot["modelUsage"];
	/** Model the active conversation writes code with; reviews fall back to it. */
	sessionModel?: { provider: string; id: string };
	busy: boolean;
	connectionOnly?: boolean;
	close: () => void;
	apply: (snapshot: Snapshot) => void;
	fail: (error: unknown) => void;
	onSaved?: () => void;
	onOpenHub?: (target: "tools" | "permissions" | "hooks" | "skills" | "mcp" | "agents" | "memory") => void;
}) {
	const initialProvider =
		presets.find((item) => settings.defaultModel?.provider === `desktop-${item.provider}`)?.provider ??
		settings.configuredProviders[0] ??
		presets.find((item) => settings.connections[item.provider])?.provider ??
		presets[0].provider;
	const initialPreset = presets.find((item) => item.provider === initialProvider)!;
	const initial = connectionValues(settings, initialPreset);
	const [permission, setPermission] = useState<PermissionMode>(settings.permission);
	const [theme, setTheme] = useState<Settings["theme"]>(settings.theme);
	const [sandbox, setSandbox] = useState<boolean>(Boolean(settings.sandbox));
	const [notifications, setNotifications] = useState<boolean>(settings.notifications !== false);
	const [subagentBackground, setSubagentBackground] = useState<boolean>(settings.subagentDefaultBackground !== false);
	const initialForegroundMinutes = String(Math.round((settings.foregroundSubagentTimeoutMs ?? 0) / 60000));
	const [foregroundMinutes, setForegroundMinutes] = useState(initialForegroundMinutes);
	const [forkSubagent, setForkSubagent] = useState<boolean>(settings.forkSubagent !== false);
	const [confineSubagentBash, setConfineSubagentBash] = useState<boolean>(settings.confineSubagentBash !== false);
	const [maxSubagentDepthText, setMaxSubagentDepthText] = useState(String(settings.maxSubagentDepth ?? 1));
	const [maxConcurrentText, setMaxConcurrentText] = useState(String(settings.maxConcurrentSubagents ?? 8));
	const [cronEnabled, setCronEnabled] = useState<boolean>(settings.cronEnabled !== false);
	const [agentTeams, setAgentTeams] = useState<boolean>(settings.agentTeams === true);
	const initialRouting = routingKeys(settings.modelRouting);
	const [routing, setRouting] = useState<Record<ModelRoutingRole, string>>(initialRouting);
	const [autoRoute, setAutoRoute] = useState(settings.autoRoute === true);
	const initialFallback = settings.fallbackModel ? `${settings.fallbackModel.provider}/${settings.fallbackModel.id}` : "";
	const [fallbackModel, setFallbackModel] = useState(initialFallback);
	const [grailEnabled, setGrailEnabled] = useState(settings.grailEnabled === true);
	const [werewolfEnabled, setWerewolfEnabled] = useState(settings.werewolfEnabled === true);
	const [rigorEnabled, setRigorEnabled] = useState(settings.rigorEnabled === true);
	const initialGrailModel = settings.grailModel ? `${settings.grailModel.provider}/${settings.grailModel.id}` : "";
	const [grailModel, setGrailModel] = useState(initialGrailModel);
	const initialGrailCost = settings.grailMaxCost !== undefined ? String(settings.grailMaxCost) : "";
	const [grailCostText, setGrailCostText] = useState(initialGrailCost);
	const initialGrailTimeout = settings.grailTimeoutSec !== undefined ? String(settings.grailTimeoutSec) : "";
	const [grailTimeoutText, setGrailTimeoutText] = useState(initialGrailTimeout);
	const [sandboxOffline, setSandboxOffline] = useState(Boolean(settings.sandboxOffline));
	const [sandboxInfo, setSandboxInfo] = useState<SandboxStatus | null>(null);
	const [provider, setProvider] = useState<Provider>(initialProvider);
	const [mode, setMode] = useState<ConnectionMode>(initial.mode);
	const [agentDir, setAgentDir] = useState(settings.agentDir ?? "");
	const [proxy, setProxy] = useState(settings.proxy ?? "");
	const [noProxy, setNoProxy] = useState(settings.noProxy ?? "");
	const [caFile, setCaFile] = useState(settings.caFile ?? "");
	const [allowProxyFakeIp, setAllowProxyFakeIp] = useState(settings.allowProxyFakeIp === true);
	const formRef = useRef<HTMLFormElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const errorId = useId();
	const [invalidField, setInvalidField] = useState<string>();
	const [focusRequest, setFocusRequest] = useState<{ label?: string }>();
	const [apiKey, setApiKey] = useState("");
	const [keyCommand, setKeyCommand] = useState(initial.keyCommand);
	const [headerText, setHeaderText] = useState("");
	const [clearHeaders, setClearHeaders] = useState(false);
	const [modelBudgets, setModelBudgets] = useState(settings.modelBudgets ?? []);
	const budgetsEdited = JSON.stringify(modelBudgets) !== JSON.stringify(settings.modelBudgets ?? []);
	const [maxCostText, setMaxCostText] = useState(settings.maxCostUsd ? String(settings.maxCostUsd) : "");
	const [disableAllHooks, setDisableAllHooks] = useState(settings.disableAllHooks === true);
	const [statusBalance, setStatusBalance] = useState(settings.statusBalance !== false);
	const [webSearchEnabled, setWebSearchEnabled] = useState(settings.webSearchEnabled !== false);
	const [webSearchApiKey, setWebSearchApiKey] = useState("");
	const [clearWebSearchKey, setClearWebSearchKey] = useState(false);
	const initialOutputStyle = settings.outputStyle ?? "default";
	const [outputStyle, setOutputStyle] = useState(initialOutputStyle);
	const [outputStyles, setOutputStyles] = useState<OutputStyleInfo[]>([]);
	const initialSkin: SkinChoice = settings.skin ?? "default";
	const [skin, setSkin] = useState<SkinChoice>(initialSkin);
	const initialEditor: EditorChoice = settings.editor ?? "vscode";
	const [editor, setEditor] = useState<EditorChoice>(initialEditor);
	const [minBalanceText, setMinBalanceText] = useState(settings.minBalance ? String(settings.minBalance) : "");
	const [balance, setBalance] = useState<ProviderBalanceResult | null>(null);
	const [checkingBalance, setCheckingBalance] = useState(false);
	const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
	const [modelId, setModelId] = useState(initial.modelId);
	const [api, setApi] = useState<ConnectionProtocol>(initial.api);
	const [customModel, setCustomModel] = useState(!initialPreset.models.some((model) => model.id === initial.modelId));
	const [advanced, setAdvanced] = useState(initial.mode === "custom");
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [error, setError] = useState("");
	const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
	const [makeDefault, setMakeDefault] = useState(false);
	const [savedMessage, setSavedMessage] = useState("");
	const [subscriptionTab, setSubscriptionTab] = useState(settings.defaultModel?.provider === CHATGPT_PROVIDER);
	const [section, setSection] = useState<Section>("connection");
	const [navFilter, setNavFilter] = useState("");
	const connectionDrafts = useRef(new Map<Provider, ConnectionDraft>());
	const { confirm, confirmation } = useConfirmation();
	useEffect(() => {
		let mounted = true;
		void window.pi.sandboxStatus().then((status) => { if (mounted) setSandboxInfo(status); }).catch(() => {});
		void window.pi.outputStyles().then((styles) => { if (mounted) setOutputStyles(styles); }).catch(() => {});
		return () => { mounted = false; };
	}, []);
	const preset = presets.find((item) => item.provider === provider)!;
	const externalModel =
		settings.defaultModel && !settings.defaultModel.provider.startsWith("desktop-")
			? `${settings.defaultModel.provider}/${settings.defaultModel.id}`
			: undefined;
	// An independent judgement needs a reviewer other than the model that wrote the code.
	const writer = sessionModel ?? settings.defaultModel;
	const mainModelKey = writer ? `${writer.provider}/${writer.id}` : "";
	const selectedRoutes: NonNullable<Settings["modelRouting"]> = {};
	for (const role of MODEL_ROUTING_ROLES) {
		const ref = parseRoutingKey(routing[role]);
		if (ref) selectedRoutes[role] = ref;
	}
	const quality = reviewRoutes({ autoRoute, modelRouting: selectedRoutes, grailModel: parseRoutingKey(grailModel) }, models, writer);
	const modelLabel = (ref?: { provider: string; id: string }) => ref ? `${ref.provider}/${ref.id}` : "会话模型";
	const reachable = (value: string) => models.some((m) => `${m.provider}/${m.id}` === value);
	// An empty choice, or one this session cannot reach, falls back to the session model.
	const sameAsMain = (value: string, fallsBackWhenUnreachable = false) =>
		!value || value === mainModelKey || (fallsBackWhenUnreachable && !reachable(value));
	const original = connectionValues(settings, preset);
	const model = preset.models.find((item) => item.id === modelId);
	const pending = saving || testing || checkingBalance;
	const storedKey = settings.configuredProviders.includes(provider);
	const hasKey = Boolean(apiKey.trim()) || storedKey || Boolean(keyCommand.trim());
	const isDefaultProvider = settings.defaultModel?.provider === `desktop-${provider}`;
	const changed = {
		appearance: permission !== settings.permission ||
			theme !== settings.theme ||
			sandbox !== Boolean(settings.sandbox) ||
			(sandbox && sandboxOffline) !== Boolean(settings.sandboxOffline) ||
			webSearchEnabled !== (settings.webSearchEnabled !== false) ||
			Boolean(webSearchApiKey.trim()) ||
			clearWebSearchKey ||
			outputStyle !== initialOutputStyle ||
			skin !== initialSkin ||
			editor !== initialEditor,
		agents: subagentBackground !== (settings.subagentDefaultBackground !== false) ||
			foregroundMinutes.trim() !== initialForegroundMinutes ||
			forkSubagent !== (settings.forkSubagent !== false) ||
			confineSubagentBash !== (settings.confineSubagentBash !== false) ||
			maxSubagentDepthText.trim() !== String(settings.maxSubagentDepth ?? 1) ||
			maxConcurrentText.trim() !== String(settings.maxConcurrentSubagents ?? 8) ||
			cronEnabled !== (settings.cronEnabled !== false) ||
			agentTeams !== (settings.agentTeams === true) ||
			disableAllHooks !== (settings.disableAllHooks === true),
		routing: grailEnabled !== Boolean(settings.grailEnabled) || werewolfEnabled !== Boolean(settings.werewolfEnabled) || rigorEnabled !== Boolean(settings.rigorEnabled) ||
			autoRoute !== Boolean(settings.autoRoute) || MODEL_ROUTING_ROLES.some((role) => routing[role] !== initialRouting[role]) ||
			fallbackModel !== initialFallback ||
			grailModel !== initialGrailModel ||
			grailCostText.trim() !== initialGrailCost ||
			grailTimeoutText.trim() !== initialGrailTimeout,
		budget: budgetsEdited || notifications !== (settings.notifications !== false) ||
			maxCostText.trim() !== (settings.maxCostUsd ? String(settings.maxCostUsd) : "") ||
			minBalanceText.trim() !== (settings.minBalance ? String(settings.minBalance) : "") ||
			statusBalance !== (settings.statusBalance !== false),
		network: proxy.trim() !== (settings.proxy ?? "") ||
			noProxy.trim() !== (settings.noProxy ?? "") ||
			caFile.trim() !== (settings.caFile ?? "") ||
			allowProxyFakeIp !== (settings.allowProxyFakeIp === true),
		connection: agentDir.trim() !== (settings.agentDir ?? ""),
	};
	const generalSettingsChanged = Object.values(changed).some(Boolean);
	const headersEdited = Boolean(headerText.trim()) || clearHeaders;
	const connectionChanged =
		Boolean(apiKey.trim()) ||
		keyCommand.trim() !== original.keyCommand ||
		headersEdited ||
		mode !== original.mode ||
		modelId.trim() !== original.modelId ||
		(mode === "custom" && (baseUrl.trim() !== original.baseUrl || api !== original.api)) ||
		(makeDefault && !isDefaultProvider);
	const useAsDefault = Boolean(connectionOnly || makeDefault || isDefaultProvider || !settings.defaultModel);
	const parsedHeaders = headerText.trim() ? parseHeaderLines(headerText) : {};
	const connectionInput: ConnectionInput = {
		provider,
		mode,
		apiKey: apiKey.trim() || undefined,
		...(keyCommand.trim() !== original.keyCommand ? { keyCommand: keyCommand.trim() } : {}),
		...(headersEdited && typeof parsedHeaders === "object" ? { headers: parsedHeaders } : {}),
		modelId: modelId.trim() || undefined,
		...(mode === "custom" ? { baseUrl: baseUrl.trim(), api } : {}),
	};
	const clearResult = () => {
		setError("");
		setInvalidField(undefined);
		setSavedMessage("");
		setTestResult(null);
		setBalance(null);
	};
	const selectProvider = (next: Provider) => {
		if (connectionChanged) connectionDrafts.current.set(provider, {
			mode, apiKey, keyCommand, headerText, clearHeaders, baseUrl, modelId, api, customModel, advanced, makeDefault,
		});
		else connectionDrafts.current.delete(provider);
		const nextPreset = presets.find((item) => item.provider === next)!;
		const values = connectionValues(settings, nextPreset);
		const draft = connectionDrafts.current.get(next);
		connectionDrafts.current.delete(next);
		setProvider(next);
		setMode(draft?.mode ?? values.mode);
		setApiKey(draft?.apiKey ?? "");
		setKeyCommand(draft?.keyCommand ?? values.keyCommand);
		setHeaderText(draft?.headerText ?? "");
		setClearHeaders(draft?.clearHeaders ?? false);
		setBaseUrl(draft?.baseUrl ?? values.baseUrl);
		setModelId(draft?.modelId ?? values.modelId);
		setApi(draft?.api ?? values.api);
		setCustomModel(draft?.customModel ?? !nextPreset.models.some((item) => item.id === values.modelId));
		setAdvanced(draft?.advanced ?? values.mode === "custom");
		setMakeDefault(draft?.makeDefault ?? false);
		clearResult();
	};
	const [footerActions, setFooterActions] = useState<HTMLDivElement | null>(null);
	const [multiDirty, setMultiDirty] = useState(false);
	const otherDrafts = presets.filter((item) => connectionDrafts.current.has(item.provider));
	const activeSection = connectionOnly ? "connection" : section;
	const showChatGPT = activeSection === "connection" && subscriptionTab;
	const saveBlocked = showChatGPT || pending || (busy && connectionChanged);
	const fieldProps = (label: string) => ({
		"aria-label": label,
		"aria-invalid": invalidField === label || undefined,
		"aria-errormessage": invalidField === label ? errorId : undefined,
	});
	const reveal = (target: Section, field?: SearchField) => {
		setSection(target);
		if (target === "connection" && field) setSubscriptionTab(field.label === "ChatGPT 订阅");
		if (field?.advanced) setAdvanced(true);
		setFocusRequest({ label: field?.label });
	};
	useLayoutEffect(() => {
		if (!focusRequest || pending) return;
		const pane = formRef.current?.querySelector(".cc-settings-pane:not([hidden])");
		const target = pane?.querySelector<HTMLElement>(`[aria-label="${focusRequest.label}"]:enabled`)
			?? pane?.querySelector<HTMLElement>("input:enabled, button:enabled, textarea:enabled");
		target?.focus({ preventScroll: true });
		if (pane) pane.scrollTop = 0;
		target?.scrollIntoView({ block: "nearest" });
		setFocusRequest(undefined);
	}, [focusRequest, pending]);
	const reportField = (target: Section, label: string, message: string) => {
		setNavFilter("");
		setInvalidField(label);
		setError(message);
		reveal(target, { label, advanced: target === "connection" && label !== "API Key" });
	};
	const reportSaveError = (cause: unknown) => {
		const message = settingsErrorMessage(cause);
		if (message.includes("代理地址")) reportField("network", "代理地址", message);
		else if (message.includes("CA 证书")) reportField("network", "自定义 CA 证书", message);
		else if (message.includes("Pi 配置目录") || message.includes("Pi 配置路径")) reportField("connection", "Pi 配置目录", message);
		else if (message.includes("取 Key 命令")) reportField("connection", "取 Key 命令", message);
		else if (message.includes("请求头")) reportField("connection", "自定义请求头", message);
		else setError(message);
	};
	const validateConnection = (testingKey: boolean) => {
		if (mode === "custom") {
			try {
				validateEndpoint(baseUrl);
			} catch {
				reportField("connection", "API 地址", "请填写 HTTP(S) 基础地址，不含账号、密码、查询参数或片段。");
				return false;
			}
			if (!modelId.trim()) {
				reportField("connection", "自定义模型 ID", "请填写自定义接口的模型 ID，或恢复官方预设。");
				return false;
			}
		}
		if (typeof parsedHeaders === "string") {
			reportField("connection", "自定义请求头", parsedHeaders);
			return false;
		}
		if (!hasKey && (mode === "preset" || testingKey)) {
			reportField("connection", "API Key", `请填写 ${preset.name} 的 API Key。`);
			return false;
		}
		return true;
	};
	const dirtySections = {
		...changed,
		multi: multiDirty,
		connection: changed.connection || connectionChanged || otherDrafts.length > 0,
	};
	const hasUnsavedSettings = Object.values(dirtySections).some(Boolean);
	useExitGuard(hasUnsavedSettings);
	const finishGeneralSave = () => {
		const drafts = [
			...(multiDirty ? ["Multi 协作方案"] : []),
			...(connectionDrafts.current.size ? ["其他服务商连接"] : []),
		];
		if (drafts.length) setSavedMessage(`${drafts.join("、")}还有未保存的更改。`);
		else close();
	};
	const requestClose = async () => {
		if (pending) return;
		if (hasUnsavedSettings && !await confirm({
			title: "放弃未保存的设置更改？",
			message: otherDrafts.length ? `同时会清除 ${otherDrafts.map((item) => item.name).join("、")} 的连接草稿。` : undefined,
			confirmLabel: "放弃更改", destructive: true,
		})) return;
		close();
	};
	const restorePreset = () => {
		setMode("preset");
		setBaseUrl("");
		setModelId(preset.defaultModelId);
		setCustomModel(false);
		setApi(preset.api);
		clearResult();
	};
	const saveSubscription = async (chatgptModel: string | null, chatgptWindow?: number | null, chatgptTransport?: import("../chatgpt-types.ts").SubscriptionTransport) => {
		if (pending || busy) return;
		const pendingGrant = chatgptTransport === "direct" && !(settings.chatgpt?.enabled && settings.chatgpt.transport === "direct");
		if (!chatgptModel && !await confirm({
			title: pendingGrant ? "撤销未应用的授权？" : "断开 ChatGPT 订阅？",
			message: chatgptTransport === "direct" ? "将移除 Pi 在本机保存的授权并请求撤销，Codex 登录不受影响。" : "本机 Codex 将保持登录。订阅模型会从列表移除，请在发送下一条消息前确认所选模型。",
			confirmLabel: pendingGrant ? "撤销授权" : "断开订阅",
		})) return;
		clearResult();
		setSaving(true);
		try {
			const next = await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme, chatgptModel, chatgptWindow, chatgptTransport });
			apply(next);
			if (next.engineError) {
				setError(next.engineError);
				return;
			}
			if (next.subscriptionNotice) { setError(next.subscriptionNotice); return; }
			if (chatgptModel) onSaved?.();
			close();
		} catch (error) {
			setError(settingsErrorMessage(error));
		} finally {
			setSaving(false);
		}
	};
	const save = async () => {
		if (saveBlocked) return;
		clearResult();
		if ((connectionOnly || connectionChanged) && !validateConnection(connectionOnly)) return;
		if (connectionOnly) {
			if (otherDrafts.length && !await confirm({
				title: `连接 ${preset.name} 并放弃其他草稿？`,
				message: `连接成功后会清除 ${otherDrafts.map((item) => item.name).join("、")} 的连接草稿。`,
				confirmLabel: "测试并连接", destructive: true,
			})) return;
			setTesting(true);
			try {
				const verified = await window.pi.testConnection(connectionInput);
				setTestResult(verified);
				if (!verified.success) return;
				setTesting(false);
				setSaving(true);
				const next = await window.pi.saveSettings({ permission: settings.permission, theme: settings.theme, ...connectionInput });
				publishBalance(provider);
				apply(next);
				if (next.engineError || !next.models.length) {
					setError(next.engineError || "模型暂不可用，请检查连接后重试。");
					return;
				}
				onSaved?.();
				close();
			} catch (error) {
				setError(settingsErrorMessage(error));
			} finally {
				setTesting(false);
				setSaving(false);
			}
			return;
		}

		if (!connectionChanged && !generalSettingsChanged) {
			finishGeneralSave();
			return;
		}
		// An emptied field is invalid rather than 0 ("wait without limit").
		const minutes = parseForegroundMinutes(foregroundMinutes);
		if (minutes === undefined) {
			reportField("agents", "前台子 Agent 最长等待", "前台子 Agent 等待时长需为 0–1440 分钟的整数。");
			return;
		}
		if (budgetsEdited) {
			try { parseBudgets(modelBudgets); }
			catch (error) { reportField("budget", "限额模型", settingsErrorMessage(error)); return; }
		}
		const maxCost = maxCostText.trim() ? Number(maxCostText.trim()) : null;
		if (maxCost !== null && (!Number.isFinite(maxCost) || maxCost < 0.01 || maxCost > 100000)) {
			reportField("budget", "单个会话费用上限", "费用上限需为 0.01–100000 美元，留空表示不限制。");
			return;
		}
		const grailCost = grailCostText.trim() ? Number(grailCostText.trim()) : null;
		if (grailEnabled && grailCost !== null && (!Number.isFinite(grailCost) || grailCost < 0.01 || grailCost > 1000)) {
			reportField("routing", "单次鉴定费用上限", "单次鉴定费用上限需为 0.01–1000 美元，留空表示默认 2 美元。");
			return;
		}
		const grailTimeout = grailTimeoutText.trim() ? Number(grailTimeoutText.trim()) : null;
		if (grailEnabled && grailTimeout !== null && (!/^\d+$/.test(grailTimeoutText.trim()) || grailTimeout < 30 || grailTimeout > 7200)) {
			reportField("routing", "鉴定超时", "鉴定超时需为 30–7200 秒的整数，留空表示默认 900 秒。");
			return;
		}
		const minBalance = minBalanceText.trim() ? Number(minBalanceText.trim()) : null;
		if (minBalance !== null && (!Number.isFinite(minBalance) || minBalance < 0.01 || minBalance > 1000000)) {
			reportField("budget", "账户余额底线", "余额底线需为 0.01–1000000，留空表示不检查。");
			return;
		}
		const depthNum = Number(maxSubagentDepthText.trim());
		if (!/^\d+$/.test(maxSubagentDepthText.trim()) || !Number.isSafeInteger(depthNum) || depthNum < 1 || depthNum > 3) {
			reportField("agents", "子 Agent 最大嵌套深度", "子 Agent 最大嵌套深度需为 1–3 的整数。");
			return;
		}
		const concurrentNum = Number(maxConcurrentText.trim());
		if (!/^\d+$/.test(maxConcurrentText.trim()) || !Number.isSafeInteger(concurrentNum) || concurrentNum < 1 || concurrentNum > 20) {
			reportField("agents", "最大并发子 Agent 数", "最大并发子 Agent 数量需为 1–20 的整数。");
			return;
		}
		setSaving(true);
		try {
			const update: Parameters<DesktopAPI["saveSettings"]>[0] = {
				permission, theme, sandbox, sandboxOffline: sandbox && sandboxOffline, notifications,
				subagentDefaultBackground: subagentBackground,
				...(foregroundMinutes.trim() !== initialForegroundMinutes ? { foregroundSubagentTimeoutMs: minutes * 60000 } : {}),
				forkSubagent,
				confineSubagentBash,
				...(maxSubagentDepthText.trim() !== String(settings.maxSubagentDepth ?? 1) ? { maxSubagentDepth: depthNum } : {}),
				...(maxConcurrentText.trim() !== String(settings.maxConcurrentSubagents ?? 8) ? { maxConcurrentSubagents: concurrentNum } : {}),
				cronEnabled,
				agentTeams,
				...(budgetsEdited && { modelBudgets }),
				...(maxCostText.trim() !== (settings.maxCostUsd ? String(settings.maxCostUsd) : "") ? { maxCostUsd: maxCost } : {}),
				...(disableAllHooks !== (settings.disableAllHooks === true) ? { disableAllHooks } : {}),
				...(outputStyle !== initialOutputStyle ? { outputStyle: outputStyle === "default" ? null : outputStyle } : {}),
				...(editor !== initialEditor ? { editor } : {}),
				...(skin !== initialSkin ? { skin } : {}),
				...(statusBalance !== (settings.statusBalance !== false) ? { statusBalance } : {}),
				...(webSearchEnabled !== (settings.webSearchEnabled !== false) ? { webSearchEnabled } : {}),
				...(clearWebSearchKey ? { webSearchApiKey: "" } : webSearchApiKey.trim() ? { webSearchApiKey: webSearchApiKey.trim() } : {}),
				...(minBalanceText.trim() !== (settings.minBalance ? String(settings.minBalance) : "") ? { minBalance } : {}),
			};
			if (MODEL_ROUTING_ROLES.some((role) => routing[role] !== initialRouting[role])) {
				// The backend replaces the whole map, so an omitted role means "inherit".
				update.modelRouting = selectedRoutes;
			}
			if (autoRoute !== Boolean(settings.autoRoute)) update.autoRoute = autoRoute;
			if (fallbackModel !== initialFallback) update.fallbackModel = parseRoutingKey(fallbackModel) ?? null;
			if (grailEnabled !== Boolean(settings.grailEnabled)) update.grailEnabled = grailEnabled;
			if (werewolfEnabled !== Boolean(settings.werewolfEnabled)) update.werewolfEnabled = werewolfEnabled;
			if (rigorEnabled !== Boolean(settings.rigorEnabled)) update.rigorEnabled = rigorEnabled;
			if (grailEnabled && grailModel !== initialGrailModel) update.grailModel = parseRoutingKey(grailModel) ?? null;
			if (grailEnabled && grailCostText.trim() !== initialGrailCost) update.grailMaxCost = grailCost;
			if (grailEnabled && grailTimeoutText.trim() !== initialGrailTimeout) update.grailTimeoutSec = grailTimeout;
			if (agentDir.trim() !== (settings.agentDir ?? "")) update.agentDir = agentDir.trim();
			if (proxy.trim() !== (settings.proxy ?? "")) update.proxy = proxy.trim();
			if (noProxy.trim() !== (settings.noProxy ?? "")) update.noProxy = noProxy.trim();
			if (caFile.trim() !== (settings.caFile ?? "")) update.caFile = caFile.trim();
			if (allowProxyFakeIp !== (settings.allowProxyFakeIp === true)) update.allowProxyFakeIp = allowProxyFakeIp;
			if (connectionChanged) Object.assign(update, connectionInput, { useAsDefault });
			const next = await window.pi.saveSettings(update);
			if (connectionChanged) publishBalance(provider);
			apply(next);
			setApiKey("");
			setMakeDefault(false);
			setWebSearchApiKey("");
			setClearWebSearchKey(false);
			setHeaderText("");
			setClearHeaders(false);
			if (next.engineError) {
				setError(`设置已保存，但模型暂不可用：${next.engineError}`);
				return;
			}
			onSaved?.();
			finishGeneralSave();
		} catch (error) {
			reportSaveError(error);
		} finally {
			setSaving(false);
		}
	};
	const checkBalance = async () => {
		clearResult();
		if (!validateConnection(true)) return;
		setCheckingBalance(true);
		try {
			const result = await window.pi.providerBalance(connectionInput);
			setBalance(result);
			if (!connectionChanged && storedKey && result.success) publishBalance(provider, result);
		} catch (error) {
			setError(settingsErrorMessage(error));
		} finally {
			setCheckingBalance(false);
		}
	};
	const testConnection = async () => {
		clearResult();
		if (!validateConnection(true)) return;
		if (agentDir.trim() !== (settings.agentDir ?? "")) {
			reportField("connection", "Pi 配置目录", "请先保存 Pi 配置目录，再测试连接。");
			return;
		}
		setTesting(true);
		try {
			setTestResult(await window.pi.testConnection(connectionInput));
		} catch (error) {
			setError(settingsErrorMessage(error));
		} finally {
			setTesting(false);
		}
	};
	const [extensionsExpanded, setExtensionsExpanded] = useState(false);
	const navItems = [
		{ id: "connection" as const, label: "连接与模型", keywords: "chatgpt gpt 订阅 codex 订阅额度 剩余额度 周额度 订阅用量 上下文窗口 872k 500k 272k", icon: Plug },
		{ id: "appearance" as const, label: "权限与外观", keywords: "", icon: ShieldCheck },
		{ id: "budget" as const, label: "预算与通知", keywords: "", icon: Bell },
		{ id: "network" as const, label: "网络与证书", keywords: "", icon: Globe },
		{ id: "agents" as const, label: "Agent 与自动化", keywords: "", icon: Bot },
		{ id: "multi" as const, label: "Multi 协作方案", keywords: "multi 模型 方案 主控 实现 审查 codex claude kimi deepseek 强度", icon: Network },
		{ id: "routing" as const, label: "模型路由与评审", keywords: "", icon: Route },
	];
	const unsavedSection = navItems.find(item => item.id !== "multi" && dirtySections[item.id]);
	const navQuery = navFilter.trim().toLowerCase();
	const filterSections = (query: string) => {
		if (!query) return navItems;
		// Keep direct category matches ahead of overlapping field aliases such as “鉴定预算”.
		const matchesTitle = (item: typeof navItems[number]) => item.label.toLowerCase().includes(query);
		return navItems
			.filter((item) => matchesTitle(item) || item.keywords.includes(query) || searchField(item.id, query))
			.sort((a, b) => Number(matchesTitle(b)) - Number(matchesTitle(a)));
	};
	const visibleNavItems = filterSections(navQuery);
	const modifier = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl + ";
	const hubItems = [
		{ id: "tools" as const, label: "工具开关", keywords: "tools 工具", icon: Wrench },
		{ id: "permissions" as const, label: "权限规则", keywords: "permissions allow deny 规则 允许 拒绝", icon: ShieldCheck },
		{ id: "mcp" as const, label: "MCP 服务器配置", keywords: "mcp server stdio http oauth", icon: Plug },
		{ id: "agents" as const, label: "自定义子 Agent", keywords: "custom agents prompt role", icon: Bot },
		{ id: "skills" as const, label: "Skills 技能", keywords: "/skills slash", icon: BookMarked },
		{ id: "hooks" as const, label: "生命周期 Hooks", keywords: "/hooks pretooluse posttooluse posttoolusefailure", icon: Webhook },
		{ id: "memory" as const, label: "项目记忆与 AGENTS.md", keywords: "memory rules claude.md agents.md 记忆", icon: BookOpen },
	];
	const visibleHubItems = onOpenHub
		? (navQuery ? hubItems.filter((item) => `${item.label} ${item.keywords}`.toLowerCase().includes(navQuery)) : hubItems)
		: [];
	const preview = navQuery && !visibleNavItems.length;
	const subscriptionQuery = (query: string) => /gpt|订阅|codex|chat|额度|用量|上下文|872k|500k|272k/.test(query);
	const clearSearch = () => {
		setNavFilter("");
		searchRef.current?.focus();
	};
	const openResult = (target: Section) => {
		if (target === "connection" && subscriptionQuery(navQuery)) return reveal(target, { label: "ChatGPT 订阅" });
		const field = searchField(target, navQuery);
		// A search should never enable a setting as a side effect.
		if (target === "connection" && mode === "custom" && /协议|api 地址|接口地址|base url|模型 id/.test(navQuery)) {
			const label = navQuery.includes("协议") ? "接口协议" : navQuery.includes("模型 id") ? "自定义模型 ID" : "API 地址";
			reveal(target, { label, advanced: true });
		} else {
			if (!grailEnabled && field && ["鉴定评审模型", "单次鉴定费用上限", "鉴定超时"].includes(field.label))
				reveal(target, { label: "圣杯祈愿 · 手动鉴定" });
			else reveal(target, field);
		}
	};

	return (
		<>
		<Modal
			title={connectionOnly ? "连接模型" : "设置与模型连接"}
			wide={!connectionOnly}
			className={connectionOnly ? "cc-connect-modal" : "cc-settings-modal"}
			close={() => void requestClose()}
		>
			<form
				className={`simple-dialog live-settings ${connectionOnly ? "" : "cc-settings-layout"}`.trim()}
				ref={formRef}
				aria-busy={pending}
				onKeyDown={(event) => {
					if (connectionOnly || event.defaultPrevented || event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
					if (event.key.toLowerCase() === "f") {
						event.preventDefault();
						event.stopPropagation();
						searchRef.current?.focus();
						searchRef.current?.select();
					} else if (event.key.toLowerCase() === "s") {
						event.preventDefault();
						event.stopPropagation();
						if (preview) return;
						if (activeSection === "multi") footerActions?.querySelector<HTMLButtonElement>("[data-save-profile]")?.click();
						else if (showChatGPT) footerActions?.querySelector<HTMLButtonElement>("[data-save-subscription]")?.click();
						else if (!saveBlocked) event.currentTarget.requestSubmit();
					}
				}}
				onChangeCapture={(event) => {
					const target = event.target as HTMLElement;
					if (target === searchRef.current || !event.currentTarget.contains(target)) return;
					setSavedMessage("");
					if (error && (!invalidField || target.getAttribute("aria-label") === invalidField)) {
						setError("");
						setInvalidField(undefined);
					}
				}}
				onInvalid={(event) => {
					const field = event.target;
					if (!(field instanceof HTMLInputElement)) return;
					const label = field.getAttribute("aria-label");
					if (!label || !field.closest(".cc-settings-fields")) return;
					event.preventDefault();
					if (field === formRef.current?.querySelector(".cc-settings-fields input:invalid")) {
						reportField(activeSection, label, `${label}：${field.validationMessage}`);
					}
				}}
				onSubmit={(event) => {
					event.preventDefault();
					if (!preview && activeSection !== "multi") void save();
				}}
			>
				{!connectionOnly && (
					<nav className="cc-settings-nav" aria-label="设置分类" onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
						event.preventDefault();
						const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
						const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
						const next = index + (event.key === "ArrowDown" ? 1 : -1);
						if (index === -1) buttons.at(event.key === "ArrowDown" ? 0 : -1)?.focus();
						else if (next < 0 || next >= buttons.length) searchRef.current?.focus();
						else buttons[next].focus();
					}}>
						<div className="cc-settings-search">
							<Search size={13} aria-hidden="true" />
							<input
								ref={searchRef}
								type="search"
								aria-label="搜索设置项"
								aria-keyshortcuts="Meta+F Control+F"
								placeholder="搜索设置或能力…"
								value={navFilter}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing) return;
									if (event.key === "Escape" && navFilter) {
										event.preventDefault();
										event.stopPropagation();
										clearSearch();
									}
									if (event.key !== "Enter") return;
									event.preventDefault();
									if (!navQuery) return;
									if (visibleNavItems.length) openResult(visibleNavItems[0].id);
									else if (visibleHubItems.length && !hasUnsavedSettings && !pending) {
										const first = formRef.current?.querySelector<HTMLButtonElement>(".cc-hub-jump-btn:enabled");
										first?.focus();
										first?.click();
									}
								}}
								onChange={(e) => {
									const next = e.target.value;
									setNavFilter(next);
									const q = next.trim().toLowerCase();
									if (q) {
										const hit = filterSections(q)[0];
										if (hit && hit.id !== section) setSection(hit.id);
										if (hit?.id === "connection") setSubscriptionTab(subscriptionQuery(q));
									}
								}}
							/>
						</div>
						{navQuery && !visibleNavItems.length && !visibleHubItems.length && (
							<div role="status">
								<p className="subtle-note">没有匹配的设置，请换个关键词。</p>
								<button type="button" className="cc-mini-btn" onClick={clearSearch}>清空搜索</button>
							</div>
						)}
						<SlidingTabList variant="nav" className="cc-settings-nav-track">
							{visibleNavItems.map((item) => {
								const Icon = item.icon;
								const active = activeSection === item.id;
								return (
									<button
										key={item.id}
										type="button"
										data-section={item.id}
										className={`cc-settings-nav-btn ${active ? "active" : ""}`}
										aria-current={active ? "page" : undefined}
										aria-description={dirtySections[item.id] ? "有未保存的更改" : undefined}
										title={dirtySections[item.id] ? `${item.label} · 未保存` : undefined}
										onClick={() => navQuery ? openResult(item.id) : setSection(item.id)}
									>
										<Icon size={15} aria-hidden="true" />
										<span>{item.label}</span>
										{dirtySections[item.id] && <span aria-hidden="true" className="cc-settings-dirty" />}
									</button>
								);
							})}
						</SlidingTabList>
						{visibleHubItems.length > 0 && onOpenHub && (
							<div className="cc-settings-hub-links">
								{!navQuery && <button type="button" className="cc-settings-nav-btn pi-hub-toggle" aria-expanded={extensionsExpanded}
									onClick={() => setExtensionsExpanded(value => !value)}>
									<span>项目工具与扩展</span><span aria-hidden>{extensionsExpanded ? "−" : "+"}</span>
								</button>}
								{(extensionsExpanded || navQuery) && visibleHubItems.map((item) => {
									const Icon = item.icon;
									return (
										<button
											key={item.id}
											type="button"
											className="cc-settings-nav-btn cc-hub-jump-btn"
											disabled={hasUnsavedSettings || pending}
											aria-haspopup="dialog"
											title={hasUnsavedSettings ? "请先保存当前更改再跳转" : `打开${item.label}`}
											onClick={() => {
												onOpenHub(item.id);
											}}
										>
											<Icon size={14} aria-hidden="true" />
											<span>{item.label}</span>
										</button>
									);
								})}
							</div>
						)}
					</nav>
				)}
				{preview && <section className="pi-settings-results" aria-label="设置搜索结果">
					<h3>{visibleHubItems.length ? "项目工具与扩展" : "未找到相关设置"}</h3>
					{visibleHubItems.length ? <>
						<p>{hasUnsavedSettings ? "请先清空搜索并保存当前更改。" : "按回车打开第一项，按 Esc 清空搜索。"}</p>
						{visibleHubItems.map(item => <button key={item.id} type="button" className="secondary-button cc-hub-jump-btn" aria-haspopup="dialog"
							disabled={hasUnsavedSettings || pending} aria-label={"打开" + item.label}
							onClick={() => onOpenHub?.(item.id)}><item.icon size={15} />打开{item.label}</button>)}
					</> : <p>可搜索「订阅」「额度」「模型」「权限」或「工具」。</p>}
					<button type="button" className="cc-mini-btn" onClick={clearSearch}>返回全部设置</button>
				</section>}
				<div className="cc-settings-main" hidden={!!preview}>
				{(activeSection === "multi" || multiDirty) && <div className="cc-settings-pane" hidden={activeSection !== "multi"}>
					<MultiProfileEditor settings={settings} apply={apply} actions={activeSection === "multi" ? footerActions : null} onDirty={setMultiDirty} />
				</div>}
				<div key={activeSection} className="cc-settings-pane cc-settings-fields" hidden={activeSection === "multi"}
					onTransitionEnd={(event) => {
						if (event.propertyName !== "grid-template-rows" || !advanced) return;
						const focused = document.activeElement;
						const panel = event.target as HTMLElement;
						if (focused && panel.contains(focused)) focused.scrollIntoView({ block: "center" });
						else if (focused && panel.previousElementSibling === focused && focused.matches(".cc-settings-accordion-btn"))
							focused.scrollIntoView({ block: "start" });
					}}>
				{activeSection === "connection" && (
				<>
				<div className="cc-connection-switch" role="group" aria-label="连接方式">
					<button type="button" disabled={pending} aria-pressed={!subscriptionTab} onClick={() => { clearResult(); setSubscriptionTab(false); }}>API Key</button>
					<button type="button" disabled={pending} aria-label="ChatGPT 订阅" aria-pressed={subscriptionTab} onClick={() => { clearResult(); setSubscriptionTab(true); }}>ChatGPT 订阅</button>
				</div>
				{showChatGPT ? <ChatGPTConnection
					connected={!!settings.chatgpt?.enabled}
					active={settings.chatgpt?.transport ?? "codex"}
					savedModels={settings.chatgpt?.models}
					actions={footerActions}
					current={settings.defaultModel?.provider === CHATGPT_PROVIDER ? settings.defaultModel.id : undefined}
					blocked={pending ? "正在保存…" : busy ? "请等当前任务结束后再切换连接。" :
						hasUnsavedSettings ? "请先保存或放弃其他设置更改，再切换订阅连接。" : undefined}
					save={saveSubscription}
				/> : <>
				<div className="live-settings-intro">
					<h3>连接模型服务</h3>
					<p className="subtle-note">选择服务商并填写 API Key，即可使用预设模型。已有 Pi 配置会自动读取。</p>
					{externalModel && (
						<p className="subtle-note cc-settings-current">
							当前使用 Pi 配置中的模型 {externalModel}。不填 API Key 时，保存只更新下面的设置，模型保持不变。
						</p>
					)}
				</div>
				<div className="field-label">
					模型服务商
					<SelectPopover
						ariaLabel="模型服务商"
						field
						direction="down"
						value={provider}
						disabled={pending}
						options={presets.map((item) => ({
							value: item.provider,
							label: `${item.name}${settings.configuredProviders.includes(item.provider) ? " · 已连接" : ""}`,
							hint: connectionDrafts.current.has(item.provider) ? "有草稿" : undefined,
						}))}
						onChange={(val) => selectProvider(val as Provider)}
					/>
					{otherDrafts.length > 0 && (
						<div className="cc-settings-drafts">
							<span>待保存的连接</span>
							{otherDrafts.map((item) => (
								<button key={item.provider} type="button" disabled={pending} onClick={() => {
									selectProvider(item.provider);
									reveal("connection", { label: "API Key" });
								}}>{item.name}</button>
							))}
						</div>
					)}
				</div>
				<label className="field-label">
					<span className="live-setting-label">
						API Key {storedKey && <span className="live-setting-saved">已保存</span>}
					</span>
					<input
						{...fieldProps("API Key")}
						type="password"
						autoComplete="off"
						placeholder={storedKey ? "留空保留已有密钥" : `填写 ${preset.name} 的 API Key`}
						value={apiKey}
						disabled={pending}
						onChange={(event) => {
							setApiKey(event.target.value);
							clearResult();
						}}
					/>
				</label>
				<div className="field-label">
					默认模型
					<SelectPopover
						ariaLabel="默认模型"
						field
						direction="down"
						value={customModel ? "" : modelId}
						disabled={pending}
						options={[
							...preset.models.map((item) => ({
								value: item.id,
								label: `${item.name}${item.id === preset.defaultModelId ? "（推荐）" : ""}`,
							})),
							{ value: "", label: "自定义模型…" },
						]}
						onChange={(value) => {
							setCustomModel(value === "");
							if (value) {
								setModelId(value);
								if (mode === "preset") setApi(preset.models.find((item) => item.id === value)?.api ?? preset.api);
							} else {
								setMode("custom");
								setModelId("");
								setAdvanced(true);
							}
							clearResult();
						}}
					/>
				</div>
				{mode === "preset" ? (
					<div className="live-provider-summary">
						<strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
							<TechExplosionMotif
								key={modelId}
								reasoning={Boolean(model?.reasoning)}
								vision={Boolean(model?.input.includes("image"))}
								largeWindow={(model?.contextWindow ?? 0) >= 128_000}
							/>
							<span>{preset.name} 官方接口已预设</span>
						</strong>
						{model && (
							<span>
								{model.reasoning ? "支持思考" : "通用对话"} · {model.input.includes("image") ? "支持图片" : "文本输入"}{" "}
								· {model.contextWindow.toLocaleString()} Token 上下文
							</span>
						)}
					</div>
				) : (
					<div className="live-provider-summary custom">
						<strong>正在使用自定义接口</strong>
						<p>在高级设置中填写 API 地址、接口协议和模型 ID。</p>
					</div>
				)}
				{!connectionOnly && !isDefaultProvider && settings.defaultModel && hasKey && (
					<label className="live-setting-toggle">
						<input type="checkbox" checked={makeDefault} disabled={pending || busy}
							onChange={(event) => setMakeDefault(event.target.checked)} />
						<span>将此连接设为默认模型</span>
					</label>
				)}
				<div className="live-settings-section">
					<button
						type="button"
						className="cc-settings-accordion-btn"
						aria-expanded={advanced}
						onClick={(event) => {
							const button = event.currentTarget;
							setAdvanced(!advanced);
							if (!advanced) {
								button.focus({ preventScroll: true });
								// Reduced motion opens immediately. The animated path also aligns after expansion.
								requestAnimationFrame(() => {
									if (document.activeElement === button) button.scrollIntoView({ block: "start" });
								});
							}
						}}
					>
						<span>高级设置{mode === "custom" ? " · 自定义接口" : ""}</span>
						<span className={`cc-settings-chevron ${advanced ? "open" : ""}`} aria-hidden="true">›</span>
					</button>
					<SmoothCollapse open={advanced}>
					<div className="live-settings-section-content">
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="使用自定义接口"
								checked={mode === "custom"}
								disabled={pending}
								onChange={(event) => {
									if (event.target.checked) {
										setMode("custom");
										setApi(model?.api ?? preset.api);
										clearResult();
									} else restorePreset();
								}}
							/>
							<span>使用自定义接口或模型</span>
						</label>
						{mode === "custom" ? (
							<>
								<label className="field-label">
									API 地址
									<input
										{...fieldProps("API 地址")}
										type="url"
										placeholder={preset.baseUrl}
										value={baseUrl}
										disabled={pending}
										onChange={(event) => {
											setBaseUrl(event.target.value);
											clearResult();
										}}
									/>
								</label>
								<div className="field-label">
									接口协议
									<SelectPopover
										ariaLabel="接口协议"
										field
										direction="down"
										value={api}
										disabled={pending}
										options={protocols.map((item) => ({ value: item.value, label: item.label }))}
										onChange={(val) => {
											setApi(val as ConnectionProtocol);
											clearResult();
										}}
									/>
								</div>
								<label className="field-label">
									自定义模型 ID
									<input
										{...fieldProps("自定义模型 ID")}
										value={modelId}
										disabled={pending}
										placeholder="填写接口提供的模型 ID"
										onChange={(event) => {
											setModelId(event.target.value);
											setCustomModel(!preset.models.some((item) => item.id === event.target.value));
											clearResult();
										}}
									/>
								</label>
								<button type="button" className="secondary-button" disabled={pending} onClick={restorePreset}>
									恢复官方预设
								</button>
							</>
						) : (
							<p className="subtle-note">已使用 {preset.baseUrl}，模型参数由服务商预设自动配置。</p>
						)}
						<label className="field-label">
							取 Key 命令（可选）
							<input
								aria-label="取 Key 命令"
								placeholder="例如 security find-generic-password -s my-llm -w"
								autoComplete="off"
								spellCheck={false}
								value={keyCommand}
								disabled={pending}
								onChange={(event) => {
									setKeyCommand(event.target.value);
									clearResult();
								}}
							/>
							<small>未保存 API Key 时，模型进程每次启动都会运行这条命令，使用其输出作为密钥。</small>
						</label>
						<label className="field-label">
							<span className="live-setting-label">
								自定义请求头（可选）
								{original.headerNames.length > 0 && !clearHeaders && (
									<span className="live-setting-saved">已保存 {original.headerNames.join("、")}</span>
								)}
							</span>
							<textarea
								{...fieldProps("自定义请求头")}
								rows={3}
								placeholder={original.headerNames.length ? "留空保留已保存的请求头；填写会整体替换" : "每行一个，例如 X-Org-Id: team-a"}
								spellCheck={false}
								value={headerText}
								disabled={pending}
								onChange={(event) => {
									setHeaderText(event.target.value);
									if (event.target.value.trim()) setClearHeaders(false);
									clearResult();
								}}
							/>
							<small>每行“名称: 值”，随每个模型请求发送。值会加密保存，界面不再显示。</small>
						</label>
						{original.headerNames.length > 0 && !headerText.trim() && (
							<label className="live-setting-toggle">
								<input
									type="checkbox"
									aria-label="清除已保存的请求头"
									checked={clearHeaders}
									disabled={pending}
									onChange={(event) => {
										setClearHeaders(event.target.checked);
										clearResult();
									}}
								/>
								<span>清除已保存的请求头</span>
							</label>
						)}
						{!connectionOnly && <div className="live-settings-config-dir">
							<label className="field-label">
								Pi 配置目录（可选）
								<input
									{...fieldProps("Pi 配置目录")}
									placeholder="~/.pi/agent"
									value={agentDir}
									disabled={pending}
									onChange={(event) => {
										setAgentDir(event.target.value);
										clearResult();
									}}
								/>
							</label>
							<p className="subtle-note">留空使用 Pi 标准目录，已有模型和登录配置继续生效。</p>
						</div>}
					</div>
					</SmoothCollapse>
				</div>
				</>}
				</>
				)}
				{activeSection === "network" && (
					<div className="cc-settings-card">
						<div className="live-settings-intro">
							<h3>网络代理与 TLS 证书</h3>
							<p className="subtle-note">配置模型连接与 WebFetch 使用的本地代理、绕过规则和企业自定义根证书。</p>
						</div>
						<label className="field-label">
							代理地址
							<input
								{...fieldProps("代理地址")}
								placeholder="http://127.0.0.1:7890"
								autoComplete="off"
								spellCheck={false}
								value={proxy}
								disabled={pending || busy}
								onChange={(event) => setProxy(event.target.value)}
							/>
							<small>用于模型请求和 WebFetch。留空时沿用终端里的 HTTPS_PROXY / HTTP_PROXY（从 Finder 启动也会读取）。</small>
						</label>
						<label className="field-label">
							不走代理的地址
							<input
								aria-label="不走代理的地址"
								placeholder="localhost,127.0.0.1,.internal.example.com"
								autoComplete="off"
								spellCheck={false}
								value={noProxy}
								disabled={pending || busy}
								onChange={(event) => setNoProxy(event.target.value)}
							/>
							<small>逗号分隔，对应 NO_PROXY。</small>
						</label>
						<label className="field-label">
							自定义 CA 证书
							<input
								{...fieldProps("自定义 CA 证书")}
								placeholder="/path/to/company-ca.pem"
								autoComplete="off"
								spellCheck={false}
								value={caFile}
								disabled={pending || busy}
								onChange={(event) => setCaFile(event.target.value)}
							/>
							<small>PEM 文件的绝对路径，公司网络做 HTTPS 解密时需要。保存后会重启当前会话的模型进程。</small>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="允许代理 fake-ip 地址"
								checked={allowProxyFakeIp}
								disabled={pending || busy}
								onChange={(event) => setAllowProxyFakeIp(event.target.checked)}
							/>
							<span>
								允许代理 fake-ip 地址（198.18.0.0/15）。Clash / Surge / sing-box 开启 fake-ip 模式时，WebFetch 和 Monitor 需要打开它才能访问外网。
								打开后无法核实域名的真实目的地：如果代理把内网地址设为直连，模型（或网页里的提示注入）可能借此访问内网或云元数据服务。
							</span>
						</label>
					</div>
				)}
				{activeSection === "appearance" && (
					<div className="cc-settings-card pi-preferences">
						<section aria-label="权限与沙箱">
							<div className="live-settings-intro">
								<h3>权限与沙箱</h3>
								{onOpenHub && <button type="button" className="pi-open-rules" data-settings-link
									aria-haspopup="dialog" disabled={hasUnsavedSettings || pending}
									title={hasUnsavedSettings ? "请先保存当前更改再打开权限规则" : "管理工具、路径和命令的权限规则"}
									onClick={() => onOpenHub("permissions")}>
									<ShieldCheck size={15} aria-hidden />管理权限规则
								</button>}
							</div>
							<div className="field-label">
								默认权限
								<SelectPopover
									ariaLabel="默认权限"
									field
									direction="down"
									value={permission}
									disabled={pending || busy}
									options={[
										{ value: "ask", label: "手动确认：写文件和运行工具前询问" },
										{ value: "acceptEdits", label: "接受编辑：项目内文件编辑自动允许，命令仍按规则询问" },
										{ value: "plan", label: "计划模式：只读调研、子 Agent 与写入 .pi/plans/，批准后实施" },
										{ value: "auto", label: "全部放行（危险）：除规则外不再询问，命令以本机权限运行" },
										{ value: "dontAsk", label: `${PERMISSION_SHORT_LABEL.dontAsk}：未被规则或安全默认值放行的操作直接拒绝，不弹出审批` },
										{ value: "read", label: "只读：仅允许读取与搜索" },
									]}
									onChange={(val) => setPermission(val as PermissionMode)}
								/>
								<small>适用于未单独设置权限的会话。输入框旁的选择仅影响当前会话。</small>
							</div>
							<label className="live-setting-toggle">
								<input
									type="checkbox"
									aria-label="开启 macOS 命令沙箱"
									checked={sandbox}
									disabled={pending || busy || (!sandbox && sandboxInfo?.supported === false)}
									onChange={(event) => setSandbox(event.target.checked)}
								/>
								<span>macOS Seatbelt 命令沙箱与内置文件保护</span>
							</label>
							{sandbox && (
								<div className="live-setting-sub">
									<label className="live-setting-toggle">
										<input
											type="checkbox"
											aria-label="禁止 Bash 命令访问网络"
											checked={sandboxOffline}
											disabled={pending || busy}
											onChange={(event) => setSandboxOffline(event.target.checked)}
										/>
										<span>禁止 Bash 命令访问网络</span>
									</label>
									<small>仅限制模型的 Bash 和单次命令。交互终端、MCP、Hooks 和模型连接使用各自的权限。</small>
								</div>
							)}
							{sandboxInfo && !sandboxInfo.supported && (
								<p className="subtle-note">当前运行环境不支持嵌套 Seatbelt 沙箱：{sandboxInfo.reason}</p>
							)}
						</section>
						<section aria-label="界面与编辑器">
							<div className="live-settings-intro"><h3>界面与编辑器</h3></div>
							<div className="cc-settings-grid-2">
								<div className="field-label">
									外观
									<SelectPopover
										ariaLabel="外观"
										field
										direction="down"
										value={theme}
										disabled={pending}
										options={[
											{ value: "light", label: "浅色（雾白 Mist）" },
											{ value: "dark", label: "深色（石墨 Graphite）" },
											{ value: "grail", label: "圣杯（二次元星夜）" },
											{ value: "system", label: "跟随系统" },
										]}
										onChange={(val) => setTheme(val as Settings["theme"])}
									/>
								</div>
								<div className="field-label">
									界面皮肤
									<SelectPopover
										ariaLabel="界面皮肤"
										field
										direction="down"
										value={skin}
										disabled={pending}
										options={[
											{ value: "default", label: "标准（Pi 自有风格）" },
											{ value: "apple", label: "Apple（macOS 系统风格）" },
										]}
										onChange={(val) => setSkin(val as SkinChoice)}
									/>
								</div>
								<div className="field-label">
									打开文件的编辑器
									<SelectPopover
										ariaLabel="打开文件的编辑器"
										field
										direction="down"
										value={editor}
										disabled={pending}
										options={[
											{ value: "vscode", label: "VS Code" },
											{ value: "cursor", label: "Cursor" },
											{ value: "system", label: "系统默认应用" },
										]}
										onChange={(val) => setEditor(val as EditorChoice)}
									/>
								</div>
							</div>
							<div className="field-label">
								输出风格
								<SelectPopover
									ariaLabel="输出风格"
									field
									direction="down"
									value={outputStyle}
									disabled={pending}
									options={[
										...(!outputStyles.some((style) => style.name === outputStyle)
											? [{ value: outputStyle, label: outputStyle }]
											: []),
										...outputStyles.map((style) => ({
											value: style.name,
											label: `${style.name}${style.description ? `：${style.description}` : ""}${style.source === "user" ? "（用户）" : style.source === "project" ? "（项目）" : ""}`,
										})),
									]}
									onChange={(val) => setOutputStyle(val)}
								/>
								<small>下一轮主会话生效，不影响子 Agent。</small>
								<details>
									<summary>如何添加自定义风格</summary>
									<small>将 Markdown 文件放入 <code>~/.claude/output-styles</code> 或已信任项目的 <code>.claude/output-styles</code> 目录。</small>
								</details>
							</div>
						</section>
						<section aria-label="联网工具">
							<div className="live-settings-intro"><h3>联网工具</h3></div>
							<label className="live-setting-toggle">
								<input
									type="checkbox"
									aria-label="启用网络搜索 WebSearch"
									checked={webSearchEnabled}
									disabled={pending || busy}
									onChange={(event) => setWebSearchEnabled(event.target.checked)}
								/>
								<span>启用网络搜索（WebSearch）</span>
							</label>
							<small className="pi-search-pricing">DeepSeek 模型使用免费内置搜索。其他模型调用 DeepSeek Search API，约 $0.75 / 1000 次。</small>
							{webSearchEnabled && (
								<div className="live-setting-sub">
									<label className="field-label">
										DeepSeek Search API Key
										<input
											type="password"
											aria-label="DeepSeek Search API Key"
											autoComplete="off"
											value={webSearchApiKey}
											disabled={pending || busy}
											placeholder={
												clearWebSearchKey
													? "保存后清除专用 Key"
													: settings.webSearchApiKeyConfigured
														? "已配置专用 Key（留空保持不变）"
														: settings.configuredProviders.includes("deepseek")
															? "留空将自动复用已配置的 DeepSeek 模型 Key"
															: "填写 DeepSeek API Key（sk-...）"
											}
											onChange={(event) => {
												setWebSearchApiKey(event.target.value);
												if (clearWebSearchKey) setClearWebSearchKey(false);
											}}
										/>
									</label>
									{settings.webSearchApiKeyConfigured && (
										<button
											type="button"
											className="cc-mini-btn"
											disabled={pending || busy}
											onClick={() => {
												setWebSearchApiKey("");
												setClearWebSearchKey(!clearWebSearchKey);
											}}
										>
											{clearWebSearchKey ? "撤销清除" : "清除专用 Search Key"}
										</button>
									)}
								</div>
							)}
						</section>
					</div>
				)}
				{activeSection === "budget" && (
					<div className="cc-settings-card">
						<div className="live-settings-intro">
							<h3>费用预算与桌面通知</h3>
							<p className="subtle-note">设置模型限额、会话总费用上限和任务通知。</p>
						</div>
						<ModelBudgetEditor models={models} active={sessionModel} usage={modelUsage} budgets={modelBudgets}
							change={setModelBudgets} disabled={pending || busy} />
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="任务桌面通知"
								checked={notifications}
								disabled={pending || busy}
								onChange={(event) => setNotifications(event.target.checked)}
							/>
							<span>窗口未聚焦时发送任务完成/待审批系统通知</span>
						</label>
						<label className="field-label">
							单个会话费用上限（美元，可选）
							<input
								type="number"
								{...fieldProps("单个会话费用上限")}
								min={0.01}
								step="0.01"
								placeholder="不限制"
								value={maxCostText}
								disabled={pending || busy}
								onChange={(event) => setMaxCostText(event.target.value)}
							/>
							<small>按模型返回的用量和价格累计，包含子 Agent、上下文压缩、独立评审、侧问和提交说明。已返回的摘要用量即使压缩失败也会计入。连续调用时按本轮单次最高费用预估下一笔，余额不足时提前暂停。已发出的请求可能使总额超限，缺少价格时无法计费。</small>
						</label>
						<label className="field-label">
							账户余额底线（可选）
							<input
								type="number"
								{...fieldProps("账户余额底线")}
								min={0.01}
								step="0.01"
								placeholder="不检查"
								value={minBalanceText}
								disabled={pending || busy}
								onChange={(event) => setMinBalanceText(event.target.value)}
							/>
							<small>适用于 DeepSeek、OpenRouter（需给 Key 设额度）、Kimi 和硅基流动的官方地址。按服务商结算币种计算（DeepSeek 一般为人民币）。余额达到底线或无法确认时暂停请求，重试时重新查询。余额更新可能延迟，已发出的请求仍会计费。</small>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="状态栏显示账户余额"
								checked={statusBalance}
								disabled={pending || busy}
								onChange={(event) => setStatusBalance(event.target.checked)}
							/>
							<span>状态栏显示账户余额（支持余额查询的服务商，每分钟最多查询一次）</span>
						</label>
					</div>
				)}
				{activeSection === "agents" && (
					<div className="cc-settings-card">
						<div className="live-settings-intro">
							<h3>Agent 编排与自动化</h3>
							<p className="subtle-note">配置子 Agent 并发、嵌套深度、Worktree 沙箱限制、定时唤醒与多成员协作。</p>
						</div>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="停用全部 Hooks"
								checked={disableAllHooks}
								disabled={pending || busy}
								onChange={(event) => setDisableAllHooks(event.target.checked)}
							/>
							<span>停用全部 Hooks（.claude/settings.json 与 .pi/hooks.json 中的 Hook 都不再运行）</span>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="子 Agent 默认后台运行"
								checked={subagentBackground}
								disabled={pending}
								onChange={(event) => setSubagentBackground(event.target.checked)}
							/>
							<span>子 Agent 默认后台运行（结果完成后自动送回主会话；非 Git 项目中的可写子 Agent 仍在前台运行）</span>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="允许 fork 子 Agent"
								checked={forkSubagent}
								disabled={pending}
								onChange={(event) => setForkSubagent(event.target.checked)}
							/>
							<span>允许模型使用 fork 方式继承当前对话上下文创建子 Agent</span>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="隔离可写 worktree 子 Agent Bash"
								checked={confineSubagentBash}
								disabled={pending}
								onChange={(event) => setConfineSubagentBash(event.target.checked)}
							/>
							<span>可写 worktree 子 Agent 在 macOS 上默认启用 Seatbelt，将 Bash 写操作限制在 worktree 目录内</span>
						</label>
						<div className="cc-settings-grid-2">
							<label className="field-label">
								前台子 Agent 最长等待（分钟）
								<input
									type="number"
									{...fieldProps("前台子 Agent 最长等待")}
									min={0}
									max={1440}
									step={1}
									value={foregroundMinutes}
									disabled={pending}
									onChange={(event) => setForegroundMinutes(event.target.value)}
								/>
								<small>超时自动转入后台；0 表示一直等待。</small>
							</label>
							<label className="field-label">
								最大嵌套深度（1–3）
								<input
									type="number"
									{...fieldProps("子 Agent 最大嵌套深度")}
									min={1}
									max={3}
									step={1}
									value={maxSubagentDepthText}
									disabled={pending}
									onChange={(event) => setMaxSubagentDepthText(event.target.value)}
								/>
								<small>默认 1（仅主会话委派）；2–3 允许递归委派。</small>
							</label>
						</div>
						<label className="field-label">
							每个父会话最大并发子 Agent 数（1–20）
							<input
								type="number"
								{...fieldProps("最大并发子 Agent 数")}
								min={1}
								max={20}
								step={1}
								value={maxConcurrentText}
								disabled={pending}
								onChange={(event) => setMaxConcurrentText(event.target.value)}
							/>
							<small>默认为 8；超过限制后模型需等待已有子 Agent 完成。</small>
						</label>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="启用定时唤醒与 /loop 自动任务"
								checked={cronEnabled}
								disabled={pending}
								onChange={(event) => setCronEnabled(event.target.checked)}
							/>
							<span>启用定时唤醒与 /loop 自动任务（Cron / ScheduleWakeup）</span>
						</label>
						<p className="subtle-note cc-settings-callout" role="note">
							注意：开启定时唤醒后，到点且会话空闲时会自动触发模型回合，<strong>会自动消耗额度</strong>；任务默认 7 天后自动过期，对子 Agent 禁用。
						</p>
						<label className="live-setting-toggle">
							<input
								type="checkbox"
								aria-label="实验性 Agent Teams 多成员协作"
								checked={agentTeams}
								disabled={pending || busy}
								onChange={(event) => setAgentTeams(event.target.checked)}
							/>
							<span>启用实验性 Agent Teams 多成员协作（TeamCreate / TeamDelete 与结构化团队消息）</span>
						</label>
						<div className="field-label">
							本地诊断日志
							<div>
								<button
									type="button"
									className="secondary-button"
									onClick={() => void window.pi.openLogDirectory().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))}
								>
									打开日志目录
								</button>
							</div>
							<small>崩溃和引擎错误记录在本机，已去除密钥和用户目录，不含对话内容，不会上传。</small>
						</div>
					</div>
				)}
				{activeSection === "routing" && (
					<div className="cc-settings-card">
						<div className="live-settings-intro">
							<h3>模型路由与独立评审</h3>
						</div>
						<fieldset className="live-routing">
							<legend>代码质量评审</legend>
							<div className="field-label">
								<label className="live-setting-toggle">
									<input type="checkbox" aria-label="严谨模式 · Claude Code 式验收" checked={rigorEnabled}
										disabled={pending} onChange={event => setRigorEnabled(event.target.checked)} />
									<span>严谨模式 · Claude Code 式验收</span>
								</label>
								<small>开启后，每轮按 Claude Code 的工作守则执行：先读项目说明，改完必须运行检查并如实汇报。结束前客户端按真实退出码验收，改了文件却没验证、检查失败却说通过、任务清单未完成时，会让模型补充（每轮最多 2 次）。关闭时与原来一致。</small>
							</div>
							<div className="field-label">
								<label className="live-setting-toggle">
									<input type="checkbox" aria-label="狼人杀 · 自动核验" checked={werewolfEnabled}
										disabled={pending} onChange={event => setWerewolfEnabled(event.target.checked)} />
									<span>狼人杀 · 自动核验</span>
								</label>
								<small>开启后，自动核对回复中的关键结论，可能额外计费。新的受信任 Git 项目默认核验，已有项目和会话沿用原设置。</small>
								{werewolfEnabled && <small>核验模型 · {modelLabel(quality.werewolf)}</small>}
							</div>
							<div className="field-label">
								<label className="live-setting-toggle">
									<input type="checkbox" aria-label="圣杯祈愿 · 手动鉴定" checked={grailEnabled}
										disabled={pending} onChange={event => setGrailEnabled(event.target.checked)} />
									<span>圣杯祈愿 · 手动鉴定</span>
								</label>
								<small>按需复测代码改动并调用评审模型。仅在手动发起时运行，默认每次预算 2 美元。</small>
							</div>
						</fieldset>
						{grailEnabled && <fieldset className="live-routing">
							<legend>鉴定选项</legend>
							<small style={{ overflowWrap: "anywhere" }}>盲解 · {modelLabel(quality.blind)}<br />对照 · {modelLabel(quality.comparison)}</small>
							<div className="field-label">
								评审模型
								<SelectPopover
									ariaLabel="鉴定评审模型"
									field
									direction="down"
									value={grailModel}
									disabled={pending}
									options={[
										{ value: "", label: autoRoute ? "跟随 Review，未配置时使用会话模型" : "跟随当前会话" },
										...(grailModel && !models.some((m) => `${m.provider}/${m.id}` === grailModel)
											? [{ value: grailModel, label: `${grailModel}（当前不可用）` }]
											: []),
										...models.map((m) => ({
											value: `${m.provider}/${m.id}`,
											label: `${m.name || m.id} · ${m.provider}`,
										})),
									]}
									onChange={(val) => setGrailModel(val)}
								/>
								<small>建议选当前最强、且不同于写代码的模型。鉴定只在你主动发起时运行，结果不会发给写代码的 Agent。</small>
								{sameAsMain(quality.comparison ? modelLabel(quality.comparison) : "") && (
									<small className="field-warning" role="note">
										{grailModel ? "评审模型与当前会话写代码的模型相同" : "当前跟随会话模型，评审和写代码会是同一个模型"}，同一模型容易认可自己的写法，鉴定的独立性会打折扣。
									</small>
								)}
							</div>
							<div className="cc-settings-grid-2">
								<label className="field-label">
									单次鉴定预算（美元）
									<input
										type="number"
										{...fieldProps("单次鉴定费用上限")}
										min={0.01}
										max={1000}
										step="0.01"
										placeholder="默认 2"
										value={grailCostText}
										disabled={pending}
										onChange={(event) => setGrailCostText(event.target.value)}
									/>
									<small>按实际用量结算，最后一次请求可能超出预算。</small>
								</label>
								<label className="field-label">
									鉴定超时（秒）
									<input
										type="number"
										{...fieldProps("鉴定超时")}
										min={30}
										max={7200}
										step="1"
										placeholder="默认 900"
										value={grailTimeoutText}
										disabled={pending}
										onChange={(event) => setGrailTimeoutText(event.target.value)}
									/>
									<small>可设置 30–7200 秒。</small>
								</label>
							</div>
						</fieldset>}
						<div className="field-label">
							<label className="live-setting-toggle">
								<input type="checkbox" aria-label="标准档智能模型路由" checked={autoRoute}
									disabled={pending} onChange={event => setAutoRoute(event.target.checked)} />
								<span>标准档智能模型路由</span>
							</label>
							<small>简短问答、方案设计和代码审查分别使用下方 Explore、Plan、Review 的模型。改代码和不确定的请求沿用主模型。工具续跑沿用本轮模型。</small>
							{autoRoute && <>
								<small>所选服务商会收到会话上下文。路由在本机判断，切换模型可能影响缓存。</small>
								{!Object.values(routing).some(reachable) &&
									<small className="field-warning">尚未选择可用的角色模型，请在下方选择至少一个。</small>}
							</>}
						</div>
						<div className="field-label">
							备用模型（主模型过载时仅接手当前回合）
							<SelectPopover
								ariaLabel="备用模型"
								field
								direction="down"
								value={fallbackModel}
								disabled={pending}
								options={[
									{ value: "", label: "不使用" },
									...(fallbackModel && !models.some((m) => `${m.provider}/${m.id}` === fallbackModel)
										? [{ value: fallbackModel, label: `${fallbackModel}（当前不可用）` }]
										: []),
									...models.map((m) => ({
										value: `${m.provider}/${m.id}`,
										label: `${m.name || m.id} · ${m.provider}`,
									})),
								]}
								onChange={(val) => setFallbackModel(val)}
							/>
							<small>主模型因过载、限流或服务端错误在自动重试后仍失败时，切换到这里的模型并继续一次。</small>
						</div>
						<fieldset className="live-routing">
							<legend>子 Agent 模型路由与自动升档</legend>
							<small>
								内置 Explore / Plan / Review 子 Agent 默认使用这里的模型。改代码后连续两次验证失败时，主会话优先临时使用 Plan 模型诊断，Plan 不可用或与主模型相同时尝试 Review，任务结束后恢复主模型。
							</small>
							{MODEL_ROUTING_ROLES.map((role) => {
								const value = routing[role];
								const known = !value || models.some((m) => `${m.provider}/${m.id}` === value);
								return (
									<div className="field-label" key={role}>
										{ROUTING_LABELS[role].title}
										<SelectPopover
											ariaLabel={`${ROUTING_LABELS[role].title} 模型`}
											field
											direction="down"
											value={value}
											disabled={pending}
											options={[
												{ value: "", label: "继承主会话模型" },
												...(!known ? [{ value, label: `${value}（当前不可用）` }] : []),
												...models.map((m) => ({
													value: `${m.provider}/${m.id}`,
													label: `${m.name || m.id} · ${m.provider}`,
												})),
											]}
											onChange={(val) => setRouting((current) => ({ ...current, [role]: val }))}
										/>
										<small>{ROUTING_LABELS[role].hint}</small>
										{werewolfEnabled && role === "review" && sameAsMain(quality.werewolf ? modelLabel(quality.werewolf) : "", true) && (
											<small className="field-warning" role="note">
												当前核验与写代码使用同一个模型。可为 Review 选择其他模型，减少自我确认偏差。
											</small>
										)}
									</div>
								);
							})}
						</fieldset>
					</div>
				)}
				</div>
				<div className="cc-settings-footer">
					{savedMessage && <p role="status" className="subtle-note">{savedMessage}</p>}
					{activeSection === "multi" && unsavedSection && (
						<button className="cc-mini-btn" type="button" onClick={() => { setNavFilter(""); setSection(unsavedSection.id); }}>
							查看未保存的{unsavedSection.label}
						</button>
					)}
					{multiDirty && activeSection !== "multi" && <button className="cc-mini-btn" type="button" onClick={() => { setNavFilter(""); setSection("multi"); }}>查看未保存的协作方案</button>}
					{activeSection === "connection" && !showChatGPT && testResult && (
						<div
							className={testResult.success ? "live-notice" : "live-error"}
							role={testResult.success ? "status" : "alert"}
						>
							<span>
								{testResult.message}
								{testResult.success && testResult.model ? ` · ${testResult.model}` : ""}
								{testResult.success && testResult.latencyMs !== undefined ? ` · ${testResult.latencyMs} ms` : ""}
							</span>
						</div>
					)}
					{activeSection === "connection" && !showChatGPT && balance && (
						<div
							className={balance.success ? "live-notice" : "live-error"}
							role={balance.success ? "status" : "alert"}
						>
							<span>{balanceText(balance)}</span>
						</div>
					)}
					{busy && connectionChanged && <p className="subtle-note">连接改动需等当前任务结束后保存。</p>}
					{error && (
						<div className="live-error" role="alert" id={errorId}>
							{error}
						</div>
					)}
					<p className="subtle-note live-settings-security">
						{showChatGPT ? "订阅请求失败时不会切换到计费 API。"
							: activeSection === "multi"
							? "仅保存不会切换方案。保存并应用会让后续任务使用新方案。"
							: activeSection === "connection"
								? "密钥仅在本机加密保存。测试会发送一条模型请求，可能产生用量。"
								: connectionChanged
									? `保存时将一并更新 ${preset.name} 的连接。`
									: generalSettingsChanged ? "标有圆点的分类中有未保存的更改。" : `${modifier}F 搜索设置 · ${modifier}S 保存`}
					</p>
					<div className="dialog-actions live-settings-actions">
						{!connectionOnly && activeSection === "connection" && !showChatGPT && <>
						<button
							type="button"
							className="secondary-button"
							disabled={pending}
							onClick={() => void testConnection()}
						>
							{testing ? "正在测试…" : "测试连接"}
						</button>
						<button
							type="button"
							className="secondary-button"
							disabled={pending || !hasKey}
							onClick={() => void checkBalance()}
						>
							{checkingBalance ? "正在查询…" : "查询余额"}
						</button>
						</>}
						<span />
						<button type="button" disabled={pending} className="secondary-button" onClick={() => void requestClose()}>
							取消
						</button>
						<div ref={setFooterActions} className="cc-profile-actions" />
						{activeSection !== "multi" && !showChatGPT && (
							<button
								type="submit"
								disabled={saveBlocked}
								className="primary-button"
							>
								{saving ? "正在保存…" : connectionOnly ? (testing ? "正在测试…" : "测试并连接") : connectionChanged && useAsDefault ? "保存并使用" : "保存设置"}
							</button>
						)}
					</div>
				</div>
				</div>
			</form>
		</Modal>
		{confirmation}
		</>
	);
}

function balanceText(result: ProviderBalanceResult): string {
	if (!result.supported || !result.success) return result.message ?? "余额查询失败。";
	const money = (currency: string, amount: number) =>
		`${currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `}${amount.toFixed(2)}`;
	const parts = (result.balances ?? []).map((item) => `余额 ${money(item.currency, item.amount)}`);
	if (result.usage !== undefined) parts.push(`该 Key 累计用量 $${result.usage.toFixed(2)}`);
	if (result.available === false) parts.push("服务商表示余额已不足以调用");
	if (result.note) parts.push(result.note);
	return parts.join("，") || "服务商没有返回余额。";
}
