import { subscriptionLabel } from "./subscription-labels.ts";
import { findModel, subscriptionSummary, unconfirmedSubscriptionUsage } from "../model-budget.ts";
import { activeSubscriptionWindow, CHATGPT_PROVIDER, unknownSubscriptionWindow } from "../chatgpt-types.ts";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Archive, BarChart3, Layers } from "lucide-react";
import type { Provider, ProviderBalanceResult, Snapshot } from "../shared.ts";
import { sessionDollars, type SessionUsage } from "../session-usage.ts";
import { cacheHitPercent, type ProviderMetrics } from "../provider-metrics.ts";
import { SurfacePresence } from "./Presence.tsx";
import { AnimatedNumber } from "./AnimatedNumber.tsx";
import { cachedBalance, desktopProvider, requestBalance, subscribeBalances } from "./status-line-state.ts";
import { useDeepSeaActive } from "./InteractiveEffects.tsx";
import { DeepSeaGuardBadge, EraStabilityCurve, HoloScreenMotif, TriSolarTelemetryStrip } from "./three-body-motifs.tsx";

/** Balance lookups run at most once per this interval per provider. */
export const BALANCE_REFRESH_MS = 60_000;

function money(currency: string, amount: number): string {
	return `${currency === "CNY" ? "¥" : currency === "USD" ? "$" : `${currency} `}${amount.toFixed(2)}`;
}

function balanceLabel(result: ProviderBalanceResult | undefined): { text: string; title: string } | undefined {
	if (!result?.supported || !result.success) return undefined;
	const first = result.balances?.[0];
	if (!first && result.usage === undefined) return undefined;
	const text = first ? money(first.currency, first.amount) : `已用 $${result.usage!.toFixed(2)}`;
	const details = (result.balances ?? []).map((item) => `余额 ${money(item.currency, item.amount)}`);
	if (result.usage !== undefined) details.push(`该 Key 累计用量 $${result.usage.toFixed(2)}`);
	if (result.available === false) details.push("服务商表示余额已不足以调用");
	if (result.checkedAt) details.push(`查询于 ${new Date(result.checkedAt).toLocaleTimeString()}`);
	return { text, title: `账户余额（自动查询间隔至少一分钟）\n${details.join("\n")}` };
}

function useProviderBalance(provider: Provider | undefined, enabled: boolean, running: boolean) {
	const result = useSyncExternalStore(subscribeBalances, () => provider && enabled ? cachedBalance(provider)?.result : undefined);
	const wasRunning = useRef(running);
	// Set when a settled turn asked for a refresh that has not run yet.
	const refreshWanted = useRef(false);
	const [tick, setTick] = useState(0);
	useEffect(() => {
		// A settled turn may have spent money; the 60 s limit still applies.
		if (wasRunning.current && !running) {
			refreshWanted.current = true;
			setTick((value) => value + 1);
		}
		wasRunning.current = running;
	}, [running]);
	useEffect(() => {
		if (!provider || !enabled) return;
		const entry = cachedBalance(provider);
		if (entry && Date.now() - entry.at < BALANCE_REFRESH_MS) {
			if (!refreshWanted.current) return;
			const timer = setTimeout(() => setTick(value => value + 1), entry.at + BALANCE_REFRESH_MS - Date.now());
			return () => clearTimeout(timer);
		}
		refreshWanted.current = false;
		void requestBalance(provider, () => window.pi.providerBalance({ provider }));
	}, [provider, enabled, tick, result]);
	return enabled ? result : undefined;
}

function ContextRing({ pct }: { pct: number }) {
	const clamped = Math.max(0, Math.min(100, pct));
	const r = 4.6;
	const c = 2 * Math.PI * r;
	const offset = c - (clamped / 100) * c;
	const tone = clamped >= 85 ? "danger" : clamped >= 65 ? "warn" : "ok";
	return (
		<svg className={`cc-ctx-ring ${tone}`} width="16" height="16" viewBox="0 0 12 12" aria-hidden="true">
			<circle className="cc-ctx-ring-track" cx="6" cy="6" r={r} fill="none" strokeWidth="1.6" />
			<circle
				className="cc-ctx-ring-fill"
				cx="6"
				cy="6"
				r={r}
				fill="none"
				strokeWidth="1.7"
				strokeDasharray={c}
				strokeDashoffset={offset}
				strokeLinecap="round"
			/>
		</svg>
	);
}

const outcomes: Record<ProviderMetrics["outcome"], string> = {
	stop: "完成", length: "输出截断", toolUse: "调用工具", aborted: "已取消", error: "失败", pending: "等待中", deferred: "已延后",
};

function latency(ms: number) {
	return ms < 1000 ? ms + " 毫秒" : (ms / 1000).toFixed(1) + " 秒";
}

function RequestHistory({
	samples,
	contextLabel,
	tokensLabel,
	costLabel,
}: {
	samples: ProviderMetrics[];
	contextLabel: string;
	tokensLabel: string;
	costLabel: string;
}) {
	const last = samples[0];
	const rate = cacheHitPercent(last.tokens);
	return (
		<details className="cc-request-history">
			<summary>
				<span>最近请求</span>
				<strong>{rate === undefined ? outcomes[last.outcome] : `缓存命中 ${rate.toFixed(1)}%`}</strong>
			</summary>
			<TriSolarTelemetryStrip contextLabel={contextLabel} tokensLabel={tokensLabel} costLabel={costLabel} />
			<EraStabilityCurve latenciesMs={samples.map((s) => s.firstDeltaMs ?? s.elapsedMs)} />
			<ol>
				{samples.map((sample, index) => {
					const tokens = sample.tokens;
					const cached = cacheHitPercent(tokens);
					return (
						<li key={index}>
							<div>
								<strong>{index ? `前 ${index} 次` : "最近一次"} · {outcomes[sample.outcome]}</strong>
								<span>{latency(sample.elapsedMs)}</span>
							</div>
							{sample.responseCount > 0 && <div className="cc-request-status">
								HTTP {sample.responseCount > sample.statuses.length ? "… → " : ""}{sample.statuses.join(" → ")}
							</div>}
							{sample.firstDeltaMs !== undefined && <span>首段 {latency(sample.firstDeltaMs)} · </span>}
							{tokens ? (
								<span>输入 {(tokens.input + tokens.cacheRead + tokens.cacheWrite).toLocaleString()} · 输出 {tokens.output.toLocaleString()}
									{cached !== undefined && ` · 缓存命中 ${cached.toFixed(1)}%`}</span>
							) : <span>未收到用量</span>}
							{sample.estimatedCostUsd !== undefined && <span> · 估算 {sessionDollars(sample.estimatedCostUsd)}</span>}
							{sample.shape && (
								<div className="cc-request-status">
									{sample.shape.messages} 条消息 · {sample.shape.tools} 个工具
									{sample.shape.core.length > 0 && "（" + sample.shape.core.join("、") + "）"}
									<br />系统 {sample.shape.systemChars.toLocaleString()} · 消息 {sample.shape.historyChars.toLocaleString()} · 工具定义 {sample.shape.toolChars.toLocaleString()} 字符
								</div>
							)}
							{sample.miss && <aside className="cc-request-miss">
								约 {sample.miss.tokens.toLocaleString()} 个输入 Token 未复用
								{sample.miss.extraUsd !== undefined && `，估计多花 ${sessionDollars(sample.miss.extraUsd)}`}
								<div>
									{sample.miss.modelChanged && "模型已切换 · "}
									距上次请求 {latency(sample.miss.gapSeconds * 1000)}
								</div>
							</aside>}
						</li>
					);
				})}
			</ol>
			<p>仅本次运行的当前对话，最多 8 条。首段含推理或工具参数。字符数按请求构造时的 JSON 统计，非 Token 数。部分服务不返回 HTTP 状态。</p>
			{samples.some(s => s.miss) && <p>未复用量按相邻请求的输入规模估算，可能包含提示词变化。费用差额已包含在请求估算中。</p>}
		</details>
	);
}

/** Compact status line: model, context usage ring, session cost, git branch, account balance & interactive Telemetry HUD. */
export function StatusLine({
	snapshot,
	running,
	gitBranch,
	usage,
	hideModel = false,
	canCompact = false,
	onCompact,
	onOpenContext,
	onOpenStats,
}: {
	snapshot: Snapshot;
	running: boolean;
	gitBranch?: string;
	usage: SessionUsage;
	hideModel?: boolean;
	canCompact?: boolean;
	onCompact?: () => void;
	onOpenContext?: () => void;
	onOpenStats?: () => void;
}) {
	const [hudOpen, setHudOpen] = useState(false);
	const deepSea = useDeepSeaActive();
	const rootRef = useRef<HTMLSpanElement>(null);

	useLayoutEffect(() => {
		if (!hudOpen) return;
		const trigger = rootRef.current;
		if (!trigger) return;
		const chat = trigger.closest(".cl-conversation");
		const measure = () => {
			const bounds = chat?.getBoundingClientRect();
			const anchor = trigger.getBoundingClientRect();
			const width = Math.min(348, (bounds?.width ?? window.innerWidth) - 24);
			const right = Math.max((bounds?.left ?? 0) + width + 12, Math.min(anchor.right, (bounds?.right ?? window.innerWidth) - 12));
			trigger.style.setProperty("--pi-hud-right", (anchor.right - right) + "px");
			trigger.style.setProperty("--pi-hud-width", width + "px");
			trigger.style.setProperty("--pi-hud-space", Math.max(92, anchor.top - (bounds?.top ?? 0) - 16) + "px");
		};
		measure();
		const observer = new ResizeObserver(measure);
		for (const node of [chat, trigger, trigger.closest(".cl-composer-box")]) if (node) observer.observe(node);
		const dismissOutside = (event: Event) => {
			if (!trigger.contains(event.target as Node)) setHudOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing) return;
			// End the panel's tab sequence at its opener. The next Tab can then
			// enter the composer, where Escape intentionally stops a running turn.
			const leaving = event.key === "Tab" && !event.shiftKey &&
				event.target === trigger.querySelector(".cc-telemetry-actions > button:last-child");
			if (event.key !== "Escape" && !leaving) return;
			event.preventDefault();
			event.stopPropagation();
			setHudOpen(false);
			trigger.querySelector<HTMLButtonElement>(".cc-status-hud-trigger")?.focus({ preventScroll: true });
		};
		window.addEventListener("mousedown", dismissOutside, true);
		window.addEventListener("focusin", dismissOutside, true);
		window.addEventListener("keydown", onKey, true);
		return () => {
			observer.disconnect();
			window.removeEventListener("mousedown", dismissOutside, true);
			window.removeEventListener("focusin", dismissOutside, true);
			window.removeEventListener("keydown", onKey, true);
		};
	}, [hudOpen]);

	const stats = snapshot.stats;
	const { btw, commit, delegated, pendingTaskUsage, cost: recordedCost, tokens, reviewCosts } = usage;
	const contextUsage = stats?.contextUsage;
	const contextPct = contextUsage?.percent ?? undefined;
	const contextPending = contextUsage?.tokens === null;
	const model = snapshot.state?.model;
	const sub = subscriptionSummary(snapshot.modelUsage, snapshot.messages);
	const current = model && findModel(snapshot.modelUsage, model);
	const limit = model && findModel(snapshot.settings.modelBudgets, model);
	const value = model?.provider === CHATGPT_PROVIDER ? current?.equivalent : current?.cost;
	const noReceipt = sub?.unconfirmed && !tokens?.total;
	const limitUnknown = limit && model?.provider === CHATGPT_PROVIDER && sub?.unconfirmed && !current?.tokens &&
		(current?.unconfirmed || snapshot.messages.some(m => m.role === "assistant" && m.model === model.id && unconfirmedSubscriptionUsage(m)));
	const contextWindow = contextUsage?.contextWindow ?? model?.contextWindow;
	const nominal = model?.provider === CHATGPT_PROVIDER
		? activeSubscriptionWindow(snapshot.settings.chatgpt?.models.find(m => m.id === model.id), contextWindow) : undefined;
	const capacity = nominal ? nominal / 1000 + "K" : undefined;
	const capacityTitle = capacity ? capacity + " 窗口 · 可用 " + contextWindow?.toLocaleString("en-US") + " Token · " : "";
	const estimatedWindow = model?.provider === CHATGPT_PROVIDER && contextWindow === unknownSubscriptionWindow &&
		!snapshot.settings.chatgpt?.models.find(m => m.id === model.id)?.contextWindow;
	const provider = desktopProvider(model?.provider);
	const balanceEnabled =
		snapshot.settings.statusBalance !== false && Boolean(provider && snapshot.settings.configuredProviders.includes(provider));
	const balance = balanceLabel(useProviderBalance(provider, balanceEnabled, running));
	const modelName = model ? model.name || model.id : undefined;
	const visibleModelName = hideModel ? undefined : modelName;
	const showUsage = Boolean(capacity || contextPending || contextPct !== undefined || tokens.total > 0 || recordedCost > 0 ||
		snapshot.reservedCostUsd || snapshot.recentRequests?.length);
	const interactive = Boolean(onOpenContext || onOpenStats || stats || showUsage || balance);
	const idle = hideModel && !showUsage && Boolean(snapshot.active && interactive);
	if (!visibleModelName && !showUsage && !gitBranch && !balance && !idle) return null;

	return (
		<span ref={rootRef} className={`cc-stats-pill cc-status-line ${hudOpen ? "is-open" : ""}`.trim()} role="status" aria-label="状态栏">
			<button
				type="button"
				className="cc-status-hud-trigger"
				aria-label={capacity || contextPct !== undefined ? capacityTitle + (contextPct !== undefined ? "上下文 " + Math.round(contextPct) + "%，" : "") + "查看用量与费用" : undefined}
				aria-expanded={interactive ? hudOpen : undefined}
				title={capacityTitle + (contextPct === undefined ? "" : "上下文 " + Math.round(contextPct) + "% · ") + "点击查看上下文与费用明细"}
				onClick={() => {
					if (interactive) setHudOpen((v) => !v);
				}}
			>
				{visibleModelName && (
					<span className="cc-status-model">
						{visibleModelName}
					</span>
				)}
				{idle && !balance && <span className="cc-status-item">用量详情</span>}
				{capacity ? (
					<span className="cc-status-item cc-status-ctx">
						{contextPct !== undefined && <ContextRing pct={contextPct} />}
						<span className="pi-window-badge">{capacity}</span>
						{contextPct !== undefined && contextPct >= 65 && <span className="pi-window-used">{Math.round(contextPct)}%</span>}
					</span>
				) : contextPct !== undefined && (
					<span className="cc-status-item cc-status-ctx">
						<ContextRing pct={contextPct} />
						{contextPct < 65 ? <span className="pi-usage-label">用量</span> : <span>上下文 {Math.round(contextPct)}%</span>}
					</span>
				)}
				{!capacity && contextPending && <span className="cc-status-item cc-status-ctx">上下文待更新</span>}
				{!capacity && showUsage && !contextPending && contextPct === undefined && tokens && tokens.total > 0 && (
					<span className="cc-status-item">
						累计 <AnimatedNumber value={tokens.total < 1000 ? tokens.total : Math.round(tokens.total / 1000) + "k"} /> tok
					</span>
				)}
				{recordedCost > 0 && (
					<span className="cc-status-item" title="会话估算费用，含子任务、独立核验、鉴定、侧问和提交说明">
						<AnimatedNumber value={sessionDollars(recordedCost)} />
					</span>
				)}
				{gitBranch && (
					<span className="cc-status-item cc-status-branch">
						⎇ {gitBranch}
					</span>
				)}
				{balance && (
					<span className="cc-status-item cc-status-balance">
						{balance.text}
					</span>
				)}
			</button>

			<SurfacePresence show={hudOpen} direction="up">
				{(hudRef) => (
					<div ref={hudRef} className="cc-telemetry-hud" data-tb-motif="37" role="region" aria-label="会话遥测明细">
						<div className="cc-telemetry-head">
							<strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
								<HoloScreenMotif />
								<span>会话用量</span>
							</strong>
							<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
								<DeepSeaGuardBadge active={deepSea} />
								{modelName && <span className="cc-source-tag">{modelName}</span>}
							</span>
						</div>
						<div className="cc-telemetry-meter">
							<div className="cc-telemetry-meter-row">
								<span>上下文窗口{capacity ? " · " + capacity : ""}{estimatedWindow ? "（估算）" : ""}</span>
								<strong>
									{contextPct !== undefined ? `${(contextPct > 0 && contextPct < 0.1 ? "<0.1" : contextPct.toFixed(1))}%` : contextPending ? "待更新" : "暂无用量"}
									{contextWindow && capacity ? " · 可用 " + contextWindow.toLocaleString("en-US") : contextWindow ? ` · ${Math.round(contextWindow / 1000)}k` : ""}
								</strong>
							</div>
							{contextPct !== undefined && (
								<div className="cc-telemetry-bar">
									<div
										className={`cc-telemetry-bar-fill ${contextPct >= 85 ? "danger" : contextPct >= 65 ? "warn" : ""}`}
										style={{ width: `${Math.max(2, Math.min(100, contextPct))}%` }}
									/>
								</div>
							)}
						</div>
						<div className="cc-telemetry-grid">
							<div>
								<span>输入 Token</span>
								<strong>{noReceipt ? "—" : (tokens?.input ?? 0).toLocaleString()}</strong>
							</div>
							<div>
								<span>输出 Token</span>
								<strong>{noReceipt ? "—" : (tokens?.output ?? 0).toLocaleString()}</strong>
							</div>
							<div>
								<span>缓存读取</span>
								<strong>{noReceipt ? "—" : (tokens?.cacheRead ?? 0).toLocaleString()}</strong>
							</div>
							<div>
								<span>会话估算合计</span>
								<strong>{stats || recordedCost > 0 ? sessionDollars(recordedCost) : "暂无记录"}</strong>
							</div>
						</div>
						{sub && <div className="cc-model-usage">
							<strong>订阅 {subscriptionLabel(sub)}</strong>
							<small>折算不计入会话费用。{sub.unpriced > 0 && sub.unpriced.toLocaleString() + " Token 缺少报价。"}</small>
						</div>}
						{limit && (limit.tokens || limit.usd) && <div className="cc-model-usage">
							<strong>{limit.id} · 本会话限额</strong>
							{limit.tokens && <span>{limitUnknown ? "—" : (current?.tokens ?? 0).toLocaleString()} / {limit.tokens.toLocaleString()} Token</span>}
							{limit.usd && <span>{model?.provider === CHATGPT_PROVIDER ? "API 折算" : "费用"} {current?.unpriced ? "暂无完整报价" : limitUnknown ? "—" : sessionDollars(value ?? 0)} / ${limit.usd}</span>}
						</div>}
						{reviewCosts && (reviewCosts.werewolf > 0 || reviewCosts.grail > 0 || reviewCosts.pending) && (
							<p className="cc-telemetry-balance">
								主会话 {stats ? sessionDollars(stats.cost) : "待更新"} · 核验 {sessionDollars(reviewCosts.werewolf)} · 鉴定 {sessionDollars(reviewCosts.grail)}
								{reviewCosts.pending && " · 评审进行中，费用待更新"}
							</p>
						)}
						{(btw > 0 || commit > 0) && (
							<p className="cc-telemetry-balance">侧问 ${btw.toFixed(6)} · 提交说明 ${commit.toFixed(6)}</p>
						)}
						{delegated > 0 && <p className="cc-telemetry-balance">子会话独立请求 ${delegated.toFixed(6)}</p>}
						{pendingTaskUsage && <p className="cc-telemetry-balance">
							子任务待入账 {pendingTaskUsage.tokens.total.toLocaleString()} tokens · {sessionDollars(pendingTaskUsage.cost)}（已计入合计）
						</p>}
						{snapshot.reservedCostUsd !== undefined && <p className="cc-telemetry-balance">
							并发预留 {sessionDollars(snapshot.reservedCostUsd)}（未计入合计）
						</p>}
						{snapshot.recentRequests?.length ? (
							<RequestHistory
								key={snapshot.active?.id}
								samples={snapshot.recentRequests}
								contextLabel={contextPct !== undefined ? `${Math.round(contextPct)}%` : contextPending ? "待更新" : "—"}
								tokensLabel={noReceipt ? "—" : `${(tokens?.total ?? 0).toLocaleString()}`}
								costLabel={stats || recordedCost > 0 ? sessionDollars(recordedCost) : "—"}
							/>
						) : null}
						{balance && <p className="cc-telemetry-balance">{balance.title.replace(/^账户余额（[^）]+）\n?/, "")}</p>}
						{(onOpenContext || onOpenStats || (onCompact && canCompact)) && (
							<div className="cc-telemetry-actions">
								{onCompact && canCompact && (
									<button
										type="button"
										className="cc-mini-btn"
										onClick={() => {
											setHudOpen(false);
											onCompact();
										}}
									>
										<Archive size={12} /> 压缩上下文
									</button>
								)}
								{onOpenContext && (
									<button
										type="button"
										className="cc-mini-btn"
										onClick={() => {
											setHudOpen(false);
											onOpenContext();
										}}
									>
										<Layers size={12} /> 上下文分析
									</button>
								)}
								{onOpenStats && (
									<button
										type="button"
										className="cc-mini-btn"
										onClick={() => {
											setHudOpen(false);
											onOpenStats();
										}}
									>
										<BarChart3 size={12} /> 30 天统计
									</button>
								)}
							</div>
						)}
					</div>
				)}
			</SurfacePresence>
		</span>
	);
}
