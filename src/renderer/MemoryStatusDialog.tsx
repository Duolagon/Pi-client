import { PERMISSION_LABEL, THINKING_HINT } from "./model-labels.ts";
import { useExitGuard } from "./useExitGuard.ts";
import { activeSubscriptionWindow, CHATGPT_PROVIDER, unknownSubscriptionWindow } from "../chatgpt-types.ts";
import { useReducer, useEffect, useRef, useState } from "react";
import { Archive, BookOpen, Info, Layers, Plus, Save, Sparkles, Trash2 } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import "./utility-panel.css";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { sessionDollars, type SessionUsage } from "../session-usage.ts";
import type { ContextBreakdown, ContextMemorySource, DesktopToolInfo, Snapshot } from "../shared.ts";
import { DualVectorFoilMeter, ReversibleMentalSealBar, TechExplosionMotif, TriSolarTelemetryStrip } from "./three-body-motifs.tsx";

const promptStateLabels: Record<NonNullable<ContextMemorySource["promptState"]>, string> = {
	native: "最近回合由 Pi 原生加载",
	included: "最近回合已载入",
	truncated: "最近回合只载入前段，已截断",
	conditional: "按文件路径规则加载",
	untrusted: "项目未信任，桌面端跳过",
	"not-observed": "最近回合未见此来源",
};

export function MemoryStatusDialog({
	initialTab = "memory",
	drafts,
	snapshot,
	usage,
	gitBranch,
	onInitPrompt,
	onCompact,
	onToggleAutoCompaction,
	onToggleAutoRetry,
	onOpenThreeBodyAtlas,
	onNotice,
	close,
	fail,
}: {
	drafts: Map<string, string>;
	initialTab?: "memory" | "context" | "status";
	snapshot: Snapshot;
	usage: SessionUsage;
	gitBranch?: string;
	onInitPrompt: () => void;
	onCompact?: (instructions?: string) => Promise<void>;
	onToggleAutoCompaction?: (enabled: boolean) => Promise<void>;
	onToggleAutoRetry?: (enabled: boolean) => Promise<void>;
	onOpenThreeBodyAtlas?: () => void;
	onNotice: (msg: string) => void;
	close: () => void;
	fail: (error: unknown) => void;
}) {
	const [tab, setTab] = useState<"memory" | "context" | "status">(initialTab);
	const [report, setReport] = useState<ContextBreakdown | null>(null);
	const [sources, setSources] = useState<ContextMemorySource[]>([]);
	const [activePath, setActivePath] = useState<string>("AGENTS.md");
	const [, refreshDrafts] = useReducer((n: number) => n + 1, 0);
	const [newRuleName, setNewRuleName] = useState("");
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [confirmRuleDelete, setConfirmRuleDelete] = useState(false);
	const [compactInstructions, setCompactInstructions] = useState("");
	const [tools, setTools] = useState<DesktopToolInfo[]>([]);
	useExitGuard(drafts.size > 0 || saving);
	const [reportRevision, setReportRevision] = useState(0);
	const loadedConversation = useRef<string | undefined>(undefined);
	const activeId = snapshot.active?.id;
	const stats = snapshot.stats;
	const ctxUsage = stats?.contextUsage;
	const model = snapshot.state?.model;
	const liveContext = tab === "context" ? ctxUsage : undefined;
	const liveModel = tab === "context" ? model : undefined;

	const refreshReport = async (conversationId: string, isCurrent: () => boolean) => {
		if (loadedConversation.current === conversationId) {
			const ctx = await window.pi.contextReport(conversationId);
			if (isCurrent()) setReport(ctx);
			return;
		}
		const [ctx, toolList] = await Promise.all([
			window.pi.contextReport(conversationId).catch(() => null),
			window.pi.tools.list(conversationId).catch(() => []),
		]);
		if (!isCurrent()) return;
		if (ctx) {
			setReport(ctx);
			setSources(ctx.sources);
			const preferred =
				ctx.sources.find((s) => s.relativePath === activePath) ??
				ctx.sources.find((s) => s.relativePath === "AGENTS.md") ??
				ctx.sources[0];
			if (preferred) setActivePath(preferred.relativePath);
		} else {
			const fallback = await window.pi.readMemory(conversationId);
			if (!isCurrent()) return;
			const mapped: ContextMemorySource[] = fallback.map((m) => ({
				id: m.file,
				relativePath: m.file,
				path: m.path,
				scope: "project",
				exists: m.exists,
				editable: true,
				bytes: m.content.length,
				estimatedTokens: Math.ceil(m.content.length / 3.5),
				content: m.content,
				imports: [],
			}));
			setSources(mapped);
			const preferred = mapped.find((s) => s.relativePath === "AGENTS.md") ?? mapped[0];
			if (preferred) setActivePath(preferred.relativePath);
		}
		setTools(toolList);
		loadedConversation.current = conversationId;
	};

	useEffect(() => {
		if (!activeId) return;
		let current = true;
		if (loadedConversation.current !== activeId) {
			setReport(null);
			setLoading(true);
		}
		void refreshReport(activeId, () => current)
			.catch((error) => { if (current) fail(error); })
			.finally(() => { if (current) setLoading(false); });
		return () => { current = false; };
	}, [activeId, liveModel?.provider, liveModel?.id, liveContext?.contextWindow, liveContext?.tokens, reportRevision]);

	const activeSource = sources.find((s) => s.relativePath === activePath);
	// Use the absolute source path, so the same relative name in other projects stays independent.
	const draft = activeSource ? drafts.get(activeSource.path) ?? activeSource.content : "";
	const switchSource = (rel: string) => {
		setActivePath(rel);
		setConfirmRuleDelete(false);
	};
	const editDraft = (text: string) => {
		if (!activeSource) return;
		if (text === activeSource.content) drafts.delete(activeSource.path);
		else drafts.set(activeSource.path, text);
		refreshDrafts();
	};

	const saveMemory = async () => {
		if (!activeId || !activeSource?.editable || loading || saving) return;
		setSaving(true);
		try {
			const updated = await window.pi.writeMemoryFile(activePath, draft, activeId);
			if (drafts.get(activeSource.path) === draft) drafts.delete(activeSource.path);
			setSources((prev) => {
				const exists = prev.some((s) => s.relativePath === updated.relativePath);
				return exists ? prev.map((s) => (s.relativePath === updated.relativePath ? updated : s)) : [...prev, updated];
			});
			onNotice(`已保存 ${activePath}`);
		} catch (error) {
			fail(error);
		} finally {
			setSaving(false);
		}
	};

	const slug = newRuleName.trim().normalize("NFC").replace(/\.md$/i, "");
	const rel = `.claude/rules/${slug}.md`;
	const validName = /^[\p{L}\p{M}\p{N}._-]{1,120}$/u.test(slug) && new TextEncoder().encode(slug).length <= 210;
	const existing = sources.find(source => source.relativePath === rel);
	const createRule = async () => {
		if (!activeId || !validName) return;
		if (existing) {
			switchSource(rel);
			setNewRuleName("");
			return;
		}
		setSaving(true);
		try {
			const template = `---\npaths: src/**\n---\n\n# ${slug}\n\n`;
			const created = await window.pi.createMemoryRule(rel, template, activeId);
			setSources((prev) => [...prev, created]);
			switchSource(created.relativePath);
			setNewRuleName("");
			onNotice(`已创建规则 ${rel}`);
		} catch (error) {
			fail(error);
		} finally {
			setSaving(false);
		}
	};

	const deleteRule = async () => {
		if (!activeId || !activeSource || !activePath.includes("/rules/")) return;
		setSaving(true);
		try {
			const next = await window.pi.deleteMemoryRule(activePath, activeId);
			drafts.delete(activeSource.path);
			setReport(next);
			setSources(next.sources);
			const fallback = next.sources.find((s) => s.relativePath === "AGENTS.md") ?? next.sources[0];
			if (fallback) switchSource(fallback.relativePath);
			onNotice(`已删除 ${activePath}`);
		} catch (error) {
			fail(error);
		} finally {
			setSaving(false);
		}
	};

	const restricted = snapshot.settings.permission === "read" || snapshot.settings.permission === "plan";
	const canEdit = !loading && !saving && !restricted && Boolean(activeSource?.editable);
	const mcpCount = tools.filter((t) => t.source === "mcp").length;
	const activeToolsCount = tools.filter((t) => t.enabled && t.modelVisible).length;
	const deferredToolNames = report?.deferredToolNames ?? tools.filter((tool) => tool.deferred).map((tool) => tool.name);

	const totalWindow = ctxUsage?.contextWindow ?? report?.contextWindow ?? model?.contextWindow ?? null;
	const totalTokens = ctxUsage ? ctxUsage.tokens : report?.totalTokens ?? null;
	const contextPercent = ctxUsage ? ctxUsage.percent : report?.percent ?? null;
	const remainingTokens = totalTokens !== null && totalWindow !== null ? Math.max(0, totalWindow - totalTokens) : null;
	const estimatedInstructions = report?.estimatedInstructionsTokens ?? 0;
	const estimatedTools = report?.estimatedToolsTokens ?? 0;
	const subscription = model?.provider === CHATGPT_PROVIDER;
	const advertised = subscription ? (snapshot.subscriptionAccount?.models.find(m => m.id === model.id)
		?? snapshot.settings.chatgpt?.models.find(m => m.id === model.id)) : undefined;
	const nominal = subscription ? activeSubscriptionWindow(snapshot.settings.chatgpt?.models.find(m => m.id === model.id), totalWindow) : undefined;
	const fallback = subscription && totalWindow === unknownSubscriptionWindow && !advertised?.contextWindow;
	const autoCompactionEnabled = report?.autoCompactionEnabled ?? snapshot.state?.autoCompactionEnabled ?? null;
	const compactionThreshold = report?.compactionThreshold ?? null;
	const waitingForUsage = totalTokens === null && (ctxUsage?.tokens === null || snapshot.messages.some((message) => message.role === "compactionSummary"));
	const usageLabel = contextPercent !== null && totalTokens !== null && totalWindow !== null
		? `上下文占用 ${contextPercent > 0 && contextPercent < 1 ? "<1" : Math.round(contextPercent)}%（${totalTokens.toLocaleString()} / ${totalWindow.toLocaleString()} tokens）`
		: waitingForUsage ? "上下文占用待更新" : "暂无上下文用量";

	return (
		<Modal title="项目记忆与会话状态" close={close} wide>
			<div className={"simple-dialog pi-utilities" + (tab === "memory" ? " pi-memory" : "")}>
				<SlidingTabList className="cc-modal-tabs" role="tablist">
					<button type="button" role="tab" aria-selected={tab === "memory"} onClick={() => setTab("memory")}>
						<BookOpen size={14} /> 项目记忆 (/memory)
					</button>
					<button type="button" role="tab" aria-selected={tab === "context"} onClick={() => setTab("context")}>
						<Layers size={14} /> 上下文分析 (/context)
					</button>
					<button type="button" role="tab" aria-selected={tab === "status"} onClick={() => setTab("status")}>
						<Info size={14} /> 运行状态 (/status)
					</button>
				</SlidingTabList>

				<div key={tab} className="cc-tab-panel">
				{tab === "memory" && (
					<div className="cc-controls-body">
						<div className="pi-memory-scroll">
						<div className="cc-rewind-head">
							<SlidingTabList variant="pill" className="cc-memory-switch">
								{sources.map((entry) => (
									<button
										type="button"
										key={entry.id}
										aria-pressed={activePath === entry.relativePath}
										className={`cc-mini-btn ${activePath === entry.relativePath ? "active" : ""}`}
										onClick={() => switchSource(entry.relativePath)}
										disabled={saving}
										title={entry.path}
									>
										{entry.relativePath}{drafts.has(entry.path) ? " · 未保存" : ""} {entry.exists ? `(${entry.estimatedTokens}t)` : "(新建)"}
									</button>
								))}
							</SlidingTabList>
							<button
								type="button"
								className="secondary-button"
								onClick={() => {
									onInitPrompt();
									close();
								}}
								disabled={!snapshot.active}
							>
								<Sparkles size={13} /> /init AI 生成指南
							</button>
						</div>
						<div className="cc-rule-create-bar">
							<input
								aria-label="新建规则文件名"
								placeholder="新增规则名 (保存到 .claude/rules/<name>.md)…"
								value={newRuleName}
								onChange={(e) => setNewRuleName(e.target.value)}
								disabled={loading || saving || !snapshot.active || restricted}
							/>
							<button
								type="button"
								className="cc-mini-btn"
								disabled={loading || saving || !validName || !snapshot.active || restricted}
								onClick={() => void createRule()}
							>
								<Plus size={12} /> {existing ? "打开已有规则" : "新建规则"}
							</button>
							{activePath.includes("/rules/") && activeSource?.exists && (
								confirmRuleDelete ? (
									<>
										<button type="button" className="cc-mini-btn" disabled={saving} onClick={() => setConfirmRuleDelete(false)}>
											取消
										</button>
										<button
											type="button"
											className="cc-mini-btn danger"
											disabled={saving || restricted}
											onClick={() => {
												setConfirmRuleDelete(false);
												void deleteRule();
											}}
										>
											确认删除规则
										</button>
									</>
								) : (
									<button type="button" className="cc-mini-btn danger" disabled={saving || restricted} onClick={() => setConfirmRuleDelete(true)}>
										<Trash2 size={12} /> 删除此规则
									</button>
								)
							)}
						</div>
						{newRuleName.trim() && <p className="subtle-note" role="status">
							{validName ? (existing ? `${rel} 已存在，打开不会覆盖内容。` : rel) : "请使用较短的字母、汉字、数字、点、下划线或连字符。"}
						</p>}
						{activeSource && activeSource.imports.length > 0 && (
							<div className="cc-imports-row">
								<span className="subtle-note">@import 引用：</span>
								{activeSource.imports.map((imp) => (
									<span key={imp.target} className={`cc-source-tag ${imp.exists ? "" : "muted"}`}>
										@{imp.target} · {imp.exists ? "已解析" : "缺失"}
									</span>
								))}
							</div>
						)}
						{activeSource?.pathsPattern && (
							<p className="subtle-note">作用域 paths 匹配：{activeSource.pathsPattern}</p>
						)}
						{activeSource?.promptState && <p className="subtle-note">{promptStateLabels[activeSource.promptState]}</p>}
						{activeSource?.previewTruncated && <p className="subtle-note">此处仅预览文件前 256 KiB。请在编辑器中修改完整文件。</p>}
						{sources.some(source => drafts.has(source.path)) && <p className="subtle-note">
							草稿仅在当前窗口保留，退出前请保存。未保存文件：{sources.filter(source => drafts.has(source.path)).map(source => source.relativePath).join("、")}
						</p>}
						{loading && <p className="subtle-note" role="status">正在加载项目记忆…</p>}
						<ReversibleMentalSealBar
							sourcePath={activePath}
							scope={activeSource?.pathsPattern}
							promptState={activeSource?.promptState ? promptStateLabels[activeSource.promptState] : undefined}
							dirty={Boolean(activeSource && drafts.has(activeSource.path))}
						/>
						<textarea
							className="cc-memory-editor"
							aria-label={`编辑 ${activePath}`}
							placeholder={`在此编写 ${activePath} 项目规范、构建命令与架构约定…`}
							value={draft}
							onChange={(e) => editDraft(e.target.value)}
							disabled={!canEdit}
						/>
						</div>
						<div className="dialog-actions">
							{activeSource && drafts.has(activeSource.path) && (
								<button type="button" className="cc-mini-btn" disabled={saving} onClick={() => editDraft(activeSource.content)}>放弃当前草稿</button>
							)}
							<button type="button" className="secondary-button" onClick={close}>
								关闭
							</button>
							<button
								type="button"
								className="primary-button"
								disabled={!canEdit}
								onClick={() => void saveMemory()}
							>
								<Save size={13} />{" "}
								{restricted
									? "只读或 Plan 模式下不可保存"
									: activeSource?.editable === false
										? "全局只读视图"
										: `保存 ${activePath}`}
							</button>
						</div>
					</div>
				)}

				{tab === "context" && (
					<div className="cc-controls-body pi-context-panel">
						<div className="cc-context-meter-wrap">
							<div className="cc-context-head">
								<strong>{usageLabel}</strong>
								{remainingTokens !== null
									? <span>可用余量 {remainingTokens.toLocaleString()} tokens</span>
									: totalWindow !== null && <span>窗口 {totalWindow.toLocaleString()} tokens</span>}
							</div>
							{waitingForUsage && <span className="subtle-note">模型下次回复后会更新占用量。</span>}
							{totalTokens !== null && (
								<div className="cc-context-bar" aria-label="上下文分段占用条">
									<div className="cc-ctx-seg conv" style={{ width: `${Math.min(100, Math.max(0, contextPercent ?? 0))}%` }} />
								</div>
							)}
							{subscription && <div className="pi-context-meta">
								{fallback ? "未获取模型容量，使用保守估值。" : nominal ? "订阅窗口 " + nominal / 1000 + "K" : "订阅模型"}
								{report?.cacheHitPercent !== undefined && <span>缓存命中率 {report.cacheHitPercent.toFixed(1)}%</span>}
							</div>}
						</div>
						{(() => {
							const lastCompaction = [...snapshot.messages].reverse().find(
								(m): m is Extract<typeof m, { role: "compactionSummary" }> => m.role === "compactionSummary",
							);
							return lastCompaction ? (
								<DualVectorFoilMeter beforeTokens={lastCompaction.tokensBefore} afterTokens={totalTokens} />
							) : null;
						})()}
						{report && <details className="pi-context-details">
							<summary>下次请求开销估算{subscription ? "与传输限制" : ""}</summary>
							<div>指令与规则约 {estimatedInstructions.toLocaleString()} Token · 工具与 MCP 约 {estimatedTools.toLocaleString()} Token（{report.activeToolsCount ?? activeToolsCount} 个工具）</div>
							{deferredToolNames.length > 0 && <div title={deferredToolNames.join("、")}>延迟加载 {deferredToolNames.length} 个工具</div>}
							{!subscription && <div>会话累计缓存命中率 {report.cacheHitPercent === undefined ? "暂无数据" : report.cacheHitPercent.toFixed(1) + "%"}</div>}
							{subscription && <div>单次传输上限为 1,048,576 个字符。超限时先缩短工具输出，再精简早期记录。原始会话保留。</div>}
						</details>}
						<div className="cc-context-controls">
							<label className="live-setting-toggle">
								<input
									type="checkbox"
									checked={autoCompactionEnabled === true}
									disabled={autoCompactionEnabled === null || !onToggleAutoCompaction}
									onChange={(e) => void onToggleAutoCompaction?.(e.target.checked).then(() => setReportRevision((current) => current + 1)).catch(fail)}
								/>
								自动压缩上下文
							</label>
							<label className="live-setting-toggle">
								<input
									type="checkbox"
									checked={report?.autoRetryEnabled ?? true}
									onChange={(e) => void onToggleAutoRetry?.(e.target.checked).then(() => setReportRevision((current) => current + 1)).catch(fail)}
								/>
								临时错误自动重试
							</label>
						</div>
						{autoCompactionEnabled && compactionThreshold !== null && (
							<span className="subtle-note">占用超过 {compactionThreshold.toLocaleString()} tokens 时自动压缩。</span>
						)}

						<div className="cc-compact-row">
							<input
								aria-label="自定义压缩指令"
								placeholder="希望压缩后保留哪些内容？（选填）"
								value={compactInstructions}
								onChange={(e) => setCompactInstructions(e.target.value)}
							/>
							<button
								type="button"
								className="primary-button"
								disabled={!snapshot.active || snapshot.messages.length === 0 || !onCompact}
								onClick={() => void onCompact?.(compactInstructions.trim() || undefined).then(() => { setCompactInstructions(""); close(); })}
							>
								<Archive size={13} /> 立即压缩
							</button>
						</div>

						{report && report.optimizationTips.length > 0 && (
							<div className="cc-context-tips">
								<strong>优化建议</strong>
								<ul>
									{report.optimizationTips.map((tip) => (
										<li key={tip}>{tip}</li>
									))}
								</ul>
							</div>
						)}
					</div>
				)}

				{tab === "status" && (
					<div className="cc-controls-body">
						<TriSolarTelemetryStrip
							contextLabel={contextPercent !== null ? `${Math.round(contextPercent)}%` : "待统计"}
							tokensLabel={`${usage.tokens.total.toLocaleString()} tok`}
							costLabel={sessionDollars(usage.cost)}
						/>
						<div className="cc-status-grid">
							<div className="cc-status-card">
								<span>当前模型</span>
								<strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
									<TechExplosionMotif
										reasoning={Boolean(snapshot.state?.thinkingLevel && snapshot.state.thinkingLevel !== "off")}
										vision={Boolean(snapshot.state?.model?.input?.includes("image"))}
										largeWindow={(totalWindow ?? 0) >= 128_000}
									/>
									<span>{snapshot.state?.model?.name || snapshot.state?.model?.id || "未连接"}</span>
								</strong>
								<small>{snapshot.state?.model?.provider ?? "-"}</small>
							</div>
							<div className="cc-status-card">
								<span>权限与思考强度</span>
								<strong>{PERMISSION_LABEL[snapshot.active?.permissionMode ?? snapshot.settings.permission]}</strong>
								<small>思考：{THINKING_HINT[snapshot.state?.thinkingLevel ?? "off"] ?? snapshot.state?.thinkingLevel}{snapshot.settings.sandbox ? " · Seatbelt 沙箱" : ""}</small>
							</div>
							<div className="cc-status-card">
								<span>上下文使用</span>
									<strong>{contextPercent !== null ? contextPercent > 0 && contextPercent < 1 ? "<1%" : `${Math.round(contextPercent)}%` : "待统计"}</strong>
								<small>
										{totalTokens !== null && totalWindow !== null ? `${totalTokens.toLocaleString()} / ${totalWindow.toLocaleString()} tokens` : "等待统计"}
								</small>
							</div>
							<div className="cc-status-card">
								<span>费用与 Token 汇总</span>
								<strong>{sessionDollars(usage.cost)}</strong>
								<small>
									输入 {usage.tokens.input} · 输出 {usage.tokens.output} · 总计 {usage.tokens.total} tokens
								</small>
							</div>
							<div className="cc-status-card">
								<span>工作目录与分支</span>
								<strong>{gitBranch || "非 Git 仓库"}</strong>
								<small title={snapshot.active?.project} className="pi-status-path">{snapshot.active?.project ?? "未打开项目"}</small>
							</div>
							<div className="cc-status-card">
								<span>工具与 MCP 挂载</span>
								<strong>{activeToolsCount} 个模型可见工具</strong>
								<small>总计 {tools.length} 个工具 · MCP {mcpCount} 个</small>
							</div>
						</div>
						{onOpenThreeBodyAtlas && (
							<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 10 }}>
								<span className="subtle-note">三体交互动效体系 · 全部 48 组科幻概念动效已融入客户端</span>
								<button
									type="button"
									className="secondary-button"
									onClick={() => {
										close();
										onOpenThreeBodyAtlas();
									}}
								>
									查看 48 组三体动效图鉴
								</button>
							</div>
						)}
					</div>
				)}
				</div>
			</div>
		</Modal>
	);
}
