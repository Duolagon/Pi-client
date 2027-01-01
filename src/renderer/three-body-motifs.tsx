import { useState } from "react";
import { copyText } from "./clipboard.ts";

/**
 * 02 · 单摆 (Giant Pendulum) — Gravity-perturbed backoff rhythm companion in RetryBanner.
 * Swings once per real displayed second change and stops immediately on retry/cancel/reduced-motion.
 */
export function PendulumBeatMotif({ seconds, active }: { seconds: number; active: boolean }) {
	return (
		<span className="cc-tb-motif cc-tb-pendulum" data-tb-motif="02" data-active={active || undefined} aria-hidden="true">
			<svg width="20" height="20" viewBox="0 0 22 22" fill="none">
				<path d="M5 3.5h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity=".55" />
				<path d="M4.5 16.2a9.5 9.5 0 0 0 13 0" stroke="currentColor" strokeWidth="1" strokeDasharray="1.8 2" opacity=".38" />
				<g key={seconds} className="cc-tb-pendulum-arm">
					<line x1="11" y1="3.5" x2="11" y2="15" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
					<circle cx="11" cy="15.6" r="2.5" fill="currentColor" />
					<circle cx="10.3" cy="14.9" r=".7" fill="var(--cl-surface)" opacity=".85" />
				</g>
				<circle cx="11" cy="3.5" r="1.4" fill="currentColor" />
			</svg>
		</span>
	);
}

/**
 * 03 · 大撕裂 (Great Rip) — Neutral tidal bifurcation glyph for session tree split nodes & branch divergence.
 * Pure SVG (no CSS pseudo-elements) so .cc-tree-node pseudo-element animation counts stay unchanged.
 */
export function TidalBifurcationMotif({ branches = 2 }: { branches?: number }) {
	return (
		<span className="cc-tb-motif cc-tb-rip" data-tb-motif="03" aria-hidden="true">
			<svg width="16" height="14" viewBox="0 0 18 16" fill="none">
				<ellipse cx="7" cy="8.5" rx="5.2" ry="3.2" stroke="currentColor" strokeWidth="1.1" opacity=".45" />
				<circle cx="6.2" cy="8.5" r="2.7" fill="currentColor" opacity=".82" />
				<path d="M8.5 7.4c1.6-.9 3.1-1.6 4.8-1.9" stroke="currentColor" strokeWidth="1.1" strokeDasharray="1.5 1.5" opacity=".7" />
				<g className="cc-tb-rip-moon">
					<circle cx="13.8" cy="5.2" r="1.7" fill="currentColor" />
					{branches > 2 && <circle cx="14.4" cy="11.2" r="1.25" fill="currentColor" opacity=".75" />}
				</g>
			</svg>
		</span>
	);
}

/** 04 · 纳米飞刃 (Nano Flying Blade) — Parallel nano-filament emblem for active diff hunk boundaries. */
export function NanoBladeMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="04" aria-hidden="true">
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none">
				<line x1="2.5" y1="2.5" x2="2.5" y2="13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".65" />
				<line x1="13.5" y1="2.5" x2="13.5" y2="13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".65" />
				<line x1="3" y1="5.2" x2="13" y2="4.4" stroke="currentColor" strokeWidth="1.1" />
				<line x1="3" y1="8.2" x2="13" y2="7.4" stroke="currentColor" strokeWidth="1.1" />
				<line x1="3" y1="11.2" x2="13" y2="10.4" stroke="currentColor" strokeWidth="1.1" opacity=".75" />
				<circle cx="8" cy="7.8" r="1.2" fill="currentColor" />
			</svg>
		</span>
	);
}

export interface TurnDiagStepSample {
	id: string;
	name: string;
	durationMs?: number;
	outcome: "done" | "error" | "unknown" | "running" | "waiting" | "queued";
	hasReceipt: boolean;
}

/**
 * Unified 4D Turn Execution Diagnostics combining:
 * - 05 · 宇宙闪烁 (CMB time-bucketed event pulse strip)
 * - 12 · 雪地工程 (3-node forensic triad: 请求 → 当轮清单 → 执行回执)
 * - 24 · 四维透视 (4-lane projection: 请求 / 工具 / 正文 / 核验)
 * - 42 · 智子盲区 (Severed link marker for unknown/missing tool receipts)
 * - 48 · 死线与慢雾 (Low-lightspeed mist band for long response intervals)
 */
export function TurnFourDimDiagnosticsTrigger({
	open,
	onToggle,
}: {
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<button
			type="button"
			className={`cc-tb-diag-trigger ${open ? "is-open" : ""}`.trim()}
			data-tb-motif="24"
			aria-expanded={open}
			title="四维透视：查看本轮请求、工具、正文与回执时间分布"
			onClick={onToggle}
		>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="12" height="12" viewBox="0 0 16 16" fill="none">
					<rect x="2" y="4" width="7.5" height="7.5" rx="1" stroke="currentColor" strokeWidth="1.2" opacity=".72" />
					<rect x="6.5" y="2" width="7.5" height="7.5" rx="1" stroke="currentColor" strokeWidth="1.2" />
					<line x1="2" y1="4" x2="6.5" y2="2" stroke="currentColor" strokeWidth="1" opacity=".55" />
					<line x1="9.5" y1="11.5" x2="14" y2="9.5" stroke="currentColor" strokeWidth="1" opacity=".55" />
				</svg>
			</span>
			<span>透视</span>
		</button>
	);
}

export function TurnFourDimDiagnostics({
	promptAt,
	answerAt,
	steps,
	hasText,
	hadApproval,
	inputTokens,
	outputTokens,
}: {
	promptAt?: number;
	answerAt?: number;
	steps: readonly TurnDiagStepSample[];
	hasText: boolean;
	hadApproval?: boolean;
	inputTokens: number;
	outputTokens: number;
}) {
	const totalMs = promptAt && answerAt && answerAt >= promptAt ? answerAt - promptAt : undefined;
	const toolTotalMs = steps.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
	const unconfirmedSteps = steps.filter((item) => !item.hasReceipt || item.outcome === "unknown");
	const residualMs = totalMs !== undefined ? Math.max(0, totalMs - toolTotalMs) : undefined;
	const hasSlowMist = residualMs !== undefined && residualMs >= 15_000;

	const buckets: Array<{ key: string; kind: "req" | "tool" | "text" | "slow" | "blind"; height: number; label: string }> = [
		{ key: "req", kind: "req", height: 42, label: `请求发出${inputTokens > 0 ? ` (${inputTokens.toLocaleString()} tok)` : ""}` },
	];
	steps.slice(0, 10).forEach((s, idx) => {
		if (!s.hasReceipt || s.outcome === "unknown") {
			buckets.push({ key: `blind-${s.id}-${idx}`, kind: "blind", height: 26, label: `${s.name} · 记录缺失（智子盲区）` });
		} else {
			const h = s.durationMs ? Math.min(100, Math.max(30, Math.round(28 + Math.log10(Math.max(10, s.durationMs)) * 18))) : 52;
			buckets.push({
				key: `step-${s.id}-${idx}`,
				kind: "tool",
				height: h,
				label: `${s.name}${s.durationMs !== undefined ? ` · ${(s.durationMs / 1000).toFixed(2)}s` : ""}`,
			});
		}
	});
	if (hasSlowMist && residualMs !== undefined) {
		buckets.push({
			key: "mist",
			kind: "slow",
			height: 46,
			label: `等待区间 ${(residualMs / 1000).toFixed(1)}s（慢雾带）`,
		});
	}
	if (hasText) {
		buckets.push({
			key: "text",
			kind: "text",
			height: outputTokens > 0 ? Math.min(100, Math.max(44, Math.round(34 + Math.log10(Math.max(10, outputTokens)) * 20))) : 60,
			label: `正文交付${outputTokens > 0 ? ` (${outputTokens.toLocaleString()} tok)` : ""}`,
		});
	}

	const denom = Math.max(1, totalMs ?? (toolTotalMs + 1000));
	const toolShare = Math.min(100, Math.max(steps.length ? 12 : 0, Math.round((toolTotalMs / denom) * 100)));
	const slowShare = hasSlowMist && residualMs !== undefined ? Math.min(100, Math.max(14, Math.round((residualMs / denom) * 100))) : 0;
	const textShare = hasText ? Math.max(16, 100 - Math.min(80, toolShare)) : 0;

	return (
		<div className="cc-tb-turn-diag-panel" data-tb-motif="24" role="region" aria-label="本轮四维执行透视">
			{/* 05 · 宇宙闪烁 CMB pulse strip */}
			<div data-tb-motif="05">
				<div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
					<strong>执行脉冲分布</strong>
					<span>{totalMs !== undefined ? `总跨度 ${(totalMs / 1000).toFixed(1)}s` : `${steps.length} 项工具步骤`}</span>
				</div>
				<div className="cc-tb-cmb-strip" role="img" aria-label="回合阶段事件刻线">
					{buckets.map((b) => (
						<span
							key={b.key}
							className={`cc-tb-cmb-bar kind-${b.kind}`}
							style={{ height: `${b.height}%` }}
							title={b.label}
						/>
					))}
				</div>
			</div>

			{/* 24 · 四维透视 + 48 · 死线与慢雾 */}
			<div className="cc-tb-4d-lanes" data-tb-motif="48">
				<span>请求回执</span>
				<div className="cc-tb-4d-track"><div className="cc-tb-4d-fill" style={{ width: "100%" }} /></div>
				<span>{inputTokens > 0 ? `${inputTokens.toLocaleString()} tok` : "已记录"}</span>

				<span>工具执行</span>
				<div className="cc-tb-4d-track"><div className="cc-tb-4d-fill" style={{ width: `${toolShare}%` }} /></div>
				<span>{steps.length ? `${steps.length} 步${toolTotalMs > 0 ? ` · ${(toolTotalMs / 1000).toFixed(1)}s` : ""}` : "无调用"}</span>

				<span>正文输出</span>
				<div className="cc-tb-4d-track"><div className="cc-tb-4d-fill is-text" style={{ width: `${textShare}%` }} /></div>
				<span>{hasText ? (outputTokens > 0 ? `${outputTokens.toLocaleString()} tok` : "已输出") : "无正文"}</span>

				{(hasSlowMist || hadApproval) && (
					<>
						<span>{hadApproval ? "等待确认" : "慢雾区间"}</span>
						<div className="cc-tb-4d-track">
							<div className="cc-tb-4d-fill is-slow" style={{ width: `${hadApproval ? 45 : slowShare}%` }} />
						</div>
						<span>{hadApproval ? "待人工决定" : `${((residualMs ?? 0) / 1000).toFixed(1)}s 间隔`}</span>
					</>
				)}
			</div>

			{/* 12 · 雪地工程 3-node forensic triad */}
			<div className="cc-tb-snow-triad" data-tb-motif="12">
				<span className="cc-tb-snow-node is-confirmed">● 请求已记录</span>
				<span aria-hidden="true">→</span>
				<span className={`cc-tb-snow-node ${steps.length > 0 ? "is-confirmed" : ""}`}>
					{steps.length > 0 ? `● 调用 ${steps.length} 项` : "○ 本轮未调工具"}
				</span>
				<span aria-hidden="true">→</span>
				<span className={`cc-tb-snow-node ${unconfirmedSteps.length === 0 && steps.length > 0 ? "is-confirmed" : "is-unconfirmed"}`}>
					{steps.length === 0
						? "○ 无工具回执"
						: unconfirmedSteps.length === 0
							? `● 回执齐全 (${steps.length}/${steps.length})`
							: `◌ 未确认回执 ${unconfirmedSteps.length} 项`}
				</span>
			</div>

			{/* 42 · 智子盲区 severed link gap */}
			{unconfirmedSteps.length > 0 && (
				<div className="cc-tb-blind-gap" data-tb-motif="42">
					<BlindZoneMotif />
					<span>记录缺失：{unconfirmedSteps.map((s) => s.name).slice(0, 3).join("、")} 缺少完成回执，不推断内部状态。</span>
				</div>
			)}
		</div>
	);
}

/** 07 · 红岸信号 (Red Coast Signal) — Two-endpoint transmission & verified receipt glyph. */
export function RedCoastSignalMotif({ state }: { state: "idle" | "transmitting" | "received" | "lost" }) {
	return (
		<span className="cc-tb-motif cc-tb-redcoast" data-tb-motif="07" data-state={state} aria-hidden="true">
			<svg width="26" height="16" viewBox="0 0 26 16" fill="none">
				<path d="M2.5 13.5l3-4.5M5.5 9c-2.2-.8-3.2-2.9-2.2-5l5.4 5.4c-2.1 1-4.2 0-3.2-.4Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
				<circle cx="6.2" cy="5.8" r="1.15" fill={state !== "idle" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1" />
				<path
					className="cc-tb-rc-wave"
					d="M9.8 6.8c2.6-2.4 5.4-2.4 8 0"
					stroke="currentColor"
					strokeWidth="1.2"
					strokeDasharray={state === "lost" ? "1.6 2" : undefined}
					opacity={state === "idle" ? 0.28 : state === "lost" ? 0.45 : 0.88}
				/>
				<g className="cc-tb-rc-star" opacity={state === "received" ? 1 : 0.25}>
					<circle cx="21" cy="5.5" r="2.1" fill={state === "received" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.1" />
					{state === "received" && <path d="M21 1.8v1.5M21 7.7v1.5M17.3 5.5h1.5M23.2 5.5h1.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />}
				</g>
			</svg>
		</span>
	);
}

export interface ComputerFlagCell {
	id: string;
	label: string;
	state: "run" | "ok" | "wait" | "err" | "queued";
}

/** 08 · 人列计算机 (Human-Formation Computer) — Interactive binary flag grid for parallel sub-tasks. */
export function HumanComputerMatrix({
	cells,
	onSelect,
	onHover,
}: {
	cells: readonly ComputerFlagCell[];
	onSelect?: (id: string) => void;
	onHover?: (id: string | null) => void;
}) {
	if (cells.length < 2) return null;
	return (
		<span className="cc-tb-computer-matrix" data-tb-motif="08" role="group" aria-label="并行任务阵列">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="13" height="13" viewBox="0 0 14 14" fill="none">
					<rect x="1.5" y="2" width="4" height="4" rx=".8" fill="currentColor" opacity=".85" />
					<rect x="8.5" y="2" width="4" height="4" rx=".8" stroke="currentColor" strokeWidth="1.1" opacity=".6" />
					<rect x="5" y="8" width="4" height="4" rx=".8" fill="currentColor" />
					<path d="M3.5 6v1.2L7 8M10.5 6v1.2L7 8" stroke="currentColor" strokeWidth="1" opacity=".65" />
				</svg>
			</span>
			{cells.slice(0, 16).map((cell) => (
				<button
					key={cell.id}
					type="button"
					className={`cc-tb-flag-cell is-${cell.state}`}
					title={cell.label}
					aria-label={cell.label}
					onMouseEnter={() => onHover?.(cell.id)}
					onMouseLeave={() => onHover?.(null)}
					onFocus={() => onHover?.(cell.id)}
					onBlur={() => onHover?.(null)}
					onClick={(e) => {
						e.stopPropagation();
						onSelect?.(cell.id);
					}}
				/>
			))}
		</span>
	);
}

/** 10 · 太空电梯 (Space Elevator) — Vertical tether carriage indicator for directory/symbol depth navigation. */
export function SpaceElevatorMotif({ depth, label }: { depth: number; label?: string }) {
	const clamped = Math.max(0, Math.min(4, depth));
	const y = 12 - clamped * 2.2;
	return (
		<span className="cc-tb-elevator-pill" data-tb-motif="10" title={label ?? `当前目录层级 L${depth}`}>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="12" height="15" viewBox="0 0 12 16" fill="none">
					<line x1="6" y1="1.5" x2="6" y2="14.5" stroke="currentColor" strokeWidth="1.1" opacity=".45" />
					<circle cx="6" cy="2" r="1.2" fill="currentColor" opacity=".7" />
					<rect key={depth} className="cc-tb-elevator-car" x="3.2" y={y} width="5.6" height="2.6" rx=".9" fill="currentColor" />
				</svg>
			</span>
			<span>L{depth}</span>
		</span>
	);
}

/** 13 · 深海状态 (Deep-Sea State) — High-load frame protection status pill. */
export function DeepSeaGuardBadge({ active }: { active: boolean }) {
	if (!active) return null;
	return (
		<span className="cc-tb-deepsea-pill" data-tb-motif="13" title="深海保护已激活：高负载或后台期间自动冻结装饰绘制，优先保障停止与审批响应">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="12" height="13" viewBox="0 0 14 15" fill="none">
					<rect x="3" y="1.5" width="8" height="12" rx="4" stroke="currentColor" strokeWidth="1.2" />
					<path d="M3.5 8.2c1.8-.9 3.2.9 7 0" stroke="currentColor" strokeWidth="1.1" opacity=".8" />
					<circle cx="7" cy="5.2" r="1.2" fill="currentColor" />
				</svg>
			</span>
			<span>深海节流保护</span>
		</span>
	);
}

/** 14 · 面壁与破壁 (Wallfacer & Wallbreaker) — Converging radial arcs onto inspected claim evidence. */
export function WallbreakerFocusMotif({ active }: { active?: boolean }) {
	return (
		<span className="cc-tb-motif" data-tb-motif="14" aria-hidden="true">
			<svg width="15" height="15" viewBox="0 0 16 16" fill="none">
				<circle className="cc-tb-wallbreaker-ring" cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.1" strokeDasharray="3 2" opacity={active ? 0.95 : 0.48} />
				<path d="M8 2.2L8 5.2M13.8 8H10.8M8 13.8v-3M2.2 8h3" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" opacity={active ? 0.9 : 0.45} />
				<path d="M8 5.6L10.4 8 8 10.4 5.6 8Z" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.15" />
			</svg>
		</span>
	);
}

/** 15 · 猜疑链 (Chain of Suspicion) — Deduplicated evidence provenance bridge (citations -> unique independent sources). */
export function SuspicionChainProvenance({
	totalCitations,
	sources,
}: {
	totalCitations: number;
	sources: readonly { id: string; label: string; count: number }[];
}) {
	if (totalCitations === 0 && sources.length === 0) return null;
	return (
		<details className="cc-tb-provenance-details" data-tb-motif="15">
			<summary>
				<span className="cc-tb-motif" aria-hidden="true">
					<svg width="18" height="13" viewBox="0 0 20 14" fill="none">
						<circle cx="3.5" cy="7" r="2.1" fill="currentColor" />
						<circle cx="16.5" cy="7" r="2.1" stroke="currentColor" strokeWidth="1.3" />
						<path d="M5.5 5.6c3-2.6 6-2.6 9 0M14.5 8.4c-3 2.6-6 2.6-9 0" stroke="currentColor" strokeWidth="1.1" opacity=".78" />
					</svg>
				</span>
				<span>证据溯源 · {totalCitations} 处引用归并为 {sources.length} 个独立来源</span>
			</summary>
			<ul className="cc-tb-provenance-list">
				{sources.map((src) => (
					<li key={src.id}>
						<code>{src.label}</code> · 被引用 {src.count} 次
					</li>
				))}
				{!sources.length && <li>当前评审未附带独立来源标识，请结合原始检查输出核对。</li>}
			</ul>
		</details>
	);
}

/** 16 · 星舰地球 (Starship Earth) — 3-stage verified delegation handoff track in ExternalTaskTimeline. */
export function StarshipHandoffTrack({
	status,
	hasEvents,
	executor,
}: {
	status: string;
	hasEvents: boolean;
	executor: string;
}) {
	const queued = status === "queued" || status === "starting";
	const takenOver = hasEvents || status === "running" || status === "waiting_for_input" || status === "completed" || status === "failed" || status === "cancelled";
	return (
		<div className="cc-tb-handoff-track" data-tb-motif="16" role="status" aria-label="外部执行器交接状态">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="20" height="14" viewBox="0 0 22 15" fill="none">
					<path d="M2 7.5h13" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.8" opacity=".55" />
					<path d="M13 4l6.5 3.5L13 11l1.8-3.5Z" fill="currentColor" />
					<circle cx="3.2" cy="7.5" r="1.8" fill="currentColor" opacity=".65" />
				</svg>
			</span>
			<div className="cc-tb-handoff-steps">
				<span className="cc-tb-handoff-node is-reached">● 本地快照已记录</span>
				<span aria-hidden="true">›</span>
				<span className={`cc-tb-handoff-node ${queued || takenOver ? "is-reached" : ""}`}>
					{queued && !takenOver ? "◉ 队列待命" : "● 通道就绪"}
				</span>
				<span aria-hidden="true">›</span>
				<span className={`cc-tb-handoff-node ${takenOver ? "is-reached" : ""}`}>
					{takenOver ? `● ${executor} 已接管` : `○ 等待 ${executor} 接管回执`}
				</span>
			</div>
		</div>
	);
}

/** 17 · 二向箔 (Dual-Vector Foil) — Proportional before/after context compaction scale without squashing chat text. */
export function DualVectorFoilMeter({
	beforeTokens,
	afterTokens,
}: {
	beforeTokens: number;
	afterTokens?: number | null;
}) {
	if (!Number.isFinite(beforeTokens) || beforeTokens <= 0) return null;
	const validAfter = typeof afterTokens === "number" && Number.isFinite(afterTokens) && afterTokens >= 0 && afterTokens < beforeTokens
		? afterTokens
		: undefined;
	const ratio = validAfter !== undefined ? Math.max(3, Math.round((validAfter / beforeTokens) * 100)) : undefined;
	const saved = validAfter !== undefined ? beforeTokens - validAfter : undefined;
	return (
		<div className="cc-tb-foil-card" data-tb-motif="17" aria-label="上下文压缩前后对比">
			<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 500 }}>
					<span className="cc-tb-motif" aria-hidden="true">
						<svg width="16" height="13" viewBox="0 0 18 14" fill="none">
							<ellipse cx="9" cy="7" rx="7.5" ry="4.5" stroke="currentColor" strokeWidth="1" opacity=".4" />
							<rect x="4" y="5.8" width="10" height="2.4" rx=".8" fill="currentColor" />
						</svg>
					</span>
					<span>二向箔降维刻度</span>
				</span>
				<span>
					{saved !== undefined
						? `腾出 ${saved.toLocaleString()} tokens (${100 - ratio!}%)`
						: `压缩前 ${beforeTokens.toLocaleString()} tokens`}
				</span>
			</div>
			{validAfter !== undefined && (
				<div className="cc-tb-foil-scales">
					<div className="cc-tb-foil-row">
						<span>压缩前</span>
						<div className="cc-tb-foil-bar"><span style={{ width: "100%" }} /></div>
						<span>{beforeTokens.toLocaleString()}</span>
					</div>
					<div className="cc-tb-foil-row">
						<span>压缩后</span>
						<div className="cc-tb-foil-bar is-after"><span style={{ width: `${ratio}%` }} /></div>
						<span>{validAfter.toLocaleString()}</span>
					</div>
				</div>
			)}
		</div>
	);
}

/** 18 · 曲率航迹 (Curvature Propulsion Wake) — Cross-file navigation return wake icon. */
export function WarpTrailMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="18" aria-hidden="true">
			<svg width="15" height="13" viewBox="0 0 16 14" fill="none">
				<path className="cc-tb-warp-wake" d="M14 4.5C10 4.5 9 9.5 4.5 9.5" stroke="currentColor" strokeWidth="1.25" strokeDasharray="14" strokeLinecap="round" />
				<path d="M14 9.5C10 9.5 9 4.5 4.5 4.5" stroke="currentColor" strokeWidth="1" opacity=".45" strokeLinecap="round" />
				<path d="M5.5 2.5L2.2 4.6l3.3 2.1" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
			</svg>
		</span>
	);
}

/** 19 · 黑域 (Black Domain) — Confirmed OS Seatbelt / offline command sandbox horizon boundary. */
export function BlackDomainMotif({ enabled, offline }: { enabled: boolean; offline: boolean }) {
	if (!enabled) return null;
	return (
		<span
			className={`cc-tb-motif cc-tb-black-domain ${offline ? "is-offline" : ""}`.trim()}
			data-tb-motif="19"
			aria-hidden="true"
		>
			<svg width="16" height="16" viewBox="0 0 18 18" fill="none">
				<circle cx="9" cy="9" r="7.2" stroke="currentColor" strokeWidth="1.2" strokeDasharray={offline ? undefined : "2.4 1.8"} />
				<ellipse cx="9" cy="9" rx="5.2" ry="2.6" transform="rotate(-22 9 9)" stroke="currentColor" strokeWidth="1" opacity=".68" />
				<circle cx="9" cy="9" r={offline ? 2.4 : 1.8} fill="currentColor" />
			</svg>
		</span>
	);
}

/** 21 · 星环城 (Ring City) — Rotating-spoke hub overview in TasksDrawer header. */
export function RingCityHubMotif({ activeCount, approvalCount }: { activeCount: number; approvalCount: number }) {
	return (
		<span className="cc-tb-ringcity-bar" data-tb-motif="21" title={`活跃任务 ${activeCount} 项 · 待确认 ${approvalCount} 项`}>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="16" height="16" viewBox="0 0 18 18" fill="none">
					<ellipse cx="9" cy="9" rx="7.2" ry="4.4" transform="rotate(-14 9 9)" stroke="currentColor" strokeWidth="1.2" />
					<line x1="9" y1="4.8" x2="9" y2="13.2" stroke="currentColor" strokeWidth="1" opacity=".6" />
					<line x1="2.2" y1="9" x2="15.8" y2="9" stroke="currentColor" strokeWidth="1" opacity=".6" />
					<circle cx="9" cy="9" r="2" fill="currentColor" />
					{approvalCount > 0 && <circle cx="15.2" cy="7.4" r="1.9" fill="#d89628" />}
				</svg>
			</span>
			{approvalCount > 0 ? <span>{approvalCount} 项待确认</span> : activeCount > 0 ? <span>{activeCount} 项运行中</span> : null}
		</span>
	);
}

/** 22 · 小宇宙 (Pocket Universe) — Isolated worktree vs main branch membrane indicator. */
export function PocketUniverseMotif({ merged }: { merged: boolean }) {
	return (
		<span className="cc-tb-pocket-badge" data-tb-motif="22" aria-hidden="true">
			<span className="cc-tb-motif">
				<svg width="18" height="13" viewBox="0 0 20 14" fill="none">
					<circle cx={merged ? "8.2" : "5.5"} cy="7" r="4.5" stroke="currentColor" strokeWidth="1.2" />
					<circle cx={merged ? "11.8" : "14.5"} cy="7" r="3.4" stroke="currentColor" strokeWidth="1.2" strokeDasharray={merged ? undefined : "2 1.5"} />
					<circle cx={merged ? "10" : "14.5"} cy="7" r="1.3" fill="currentColor" />
				</svg>
			</span>
		</span>
	);
}

/** 23 · 肥皂船 (Soap Boat) — Surface-tension minimal reproduction command action for failed shell runs. */
export function SoapBoatReproButton({ command }: { command: string }) {
	const [copied, setCopied] = useState(false);
	const trimmed = command.trim();
	if (!trimmed) return null;
	return (
		<button
			type="button"
			data-tb-motif="23"
			className={`cc-codeblock-copy cc-tb-soapboat-btn ${copied ? "is-copied" : ""}`.trim()}
			title="复制最小复现命令到剪贴板"
			onClick={() => {
				void copyText(trimmed).then((ok) => {
					if (!ok) return;
					setCopied(true);
					window.setTimeout(() => setCopied(false), 1600);
				});
			}}
		>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="13" height="12" viewBox="0 0 15 13" fill="none">
					<path d="M1.5 9.5c2-.8 3.6.8 5.4 0" stroke="currentColor" strokeWidth="1" opacity=".55" strokeLinecap="round" />
					<path d="M5.5 8.8h7.8L11.2 11H6.8L5.5 8.8Z" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
					<path d="M9.2 3.2L11.8 8.6H7.2L9.2 3.2Z" fill="currentColor" opacity=".82" />
				</svg>
			</span>
			<span>{copied ? "已复制复现" : "最小复现"}</span>
		</button>
	);
}

/** 25 · 三日连珠 (Three-Sun Syzygy) — Collinear baseline alignment bar in ExternalTaskComparisons. */
export function SyzygyAlignmentBar({
	count,
	canAlign,
	aligned,
	onToggle,
}: {
	count: number;
	canAlign: boolean;
	aligned: boolean;
	onToggle: () => void;
}) {
	return (
		<div className="cc-tb-syzygy-bar" data-tb-motif="25">
			<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
				<span className="cc-tb-motif" aria-hidden="true">
					<svg width="20" height="13" viewBox="0 0 22 14" fill="none">
						<line x1="2" y1="7" x2="20" y2="7" stroke="currentColor" strokeWidth="1" strokeDasharray={aligned ? undefined : "2 2"} opacity=".6" />
						<circle cx={aligned ? "6" : "4.5"} cy={aligned ? "7" : "4.5"} r="2.1" fill="currentColor" opacity=".75" />
						<circle cx="11" cy="7" r="2.6" fill="currentColor" />
						<circle cx={aligned ? "16" : "17.5"} cy={aligned ? "7" : "9.5"} r="1.9" stroke="currentColor" strokeWidth="1.2" />
					</svg>
				</span>
				<span>
					{canAlign
						? `${count} 组候选具备可核对检查点基线（对齐仅辅助对照，不代表验证通过）`
						: "候选方案基线未完全就绪，保持分列对照"}
				</span>
			</span>
			{canAlign && (
				<button type="button" className="cc-mini-btn" aria-pressed={aligned} onClick={onToggle}>
					{aligned ? "已校准共同基线" : "校准基线"}
				</button>
			)}
		</div>
	);
}

/** 26 · 三日凌空 (Three Suns High) — Truthful 3-metric telemetry strip without synthetic health scores. */
export function TriSolarTelemetryStrip({
	contextLabel,
	tokensLabel,
	costLabel,
}: {
	contextLabel: string;
	tokensLabel: string;
	costLabel: string;
}) {
	const items = [
		{ title: "上下文", value: contextLabel, r: 4.2 },
		{ title: "Token 吞吐", value: tokensLabel, r: 3.6 },
		{ title: "费用与委派", value: costLabel, r: 3.9 },
	];
	return (
		<div className="cc-tb-trisolar-strip" data-tb-motif="26" aria-label="三项独立实测读数">
			{items.map((item) => (
				<div key={item.title} className="cc-tb-trisolar-cell">
					<span className="cc-tb-motif" aria-hidden="true">
						<svg width="14" height="14" viewBox="0 0 16 16" fill="none">
							<circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1" opacity=".32" />
							<circle cx="8" cy="8" r={item.r} fill="currentColor" opacity=".82" />
						</svg>
					</span>
					<div style={{ minWidth: 0 }}>
						<small>{item.title}</small>
						<strong title={item.value}>{item.value}</strong>
					</div>
				</div>
			))}
		</div>
	);
}

/** 27 · 恒纪元与乱纪元 (Stable & Chaotic Eras) — Real latency/cadence sparkline from recorded request samples. */
export function EraStabilityCurve({ latenciesMs }: { latenciesMs: readonly number[] }) {
	if (latenciesMs.length < 2) return null;
	const vals = latenciesMs.slice(0, 12);
	const maxVal = Math.max(100, ...vals);
	const minVal = Math.min(...vals);
	const chaotic = maxVal >= Math.max(8000, minVal * 2.8);
	const pts = vals
		.map((v, idx) => {
			const x = 3 + (idx / (vals.length - 1)) * 66;
			const y = 17 - (v / maxVal) * 13;
			return `${x.toFixed(1)},${y.toFixed(1)}`;
		})
		.join(" ");
	return (
		<div className="cc-tb-era-spark" data-tb-motif="27">
			<span>
				响应节律 · <strong>{chaotic ? "乱纪元波动" : "恒纪元平稳"}</strong>（{vals.length} 次样本，峰值 {(maxVal / 1000).toFixed(1)}s）
			</span>
			<svg width="72" height="20" viewBox="0 0 72 20" fill="none" aria-hidden="true">
				<line x1="2" y1="17.5" x2="70" y2="17.5" stroke="currentColor" strokeWidth=".8" opacity=".28" />
				<polyline points={pts} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
			</svg>
		</div>
	);
}

/** 28 · 脱水与浸泡 (Dehydration & Rehydration) — Parchment-scroll glyph for archived session section. */
export function DehydrateScrollMotif({ open }: { open: boolean }) {
	return (
		<span className="cc-tb-motif cc-tb-section-glyph" data-tb-motif="28" aria-hidden="true">
			<svg width="14" height="12" viewBox="0 0 16 14" fill="none">
				{open ? (
					<>
						<path d="M2.5 4.2c3-1.4 8 1.4 11 0v5.6c-3 1.4-8-1.4-11 0V4.2Z" stroke="currentColor" strokeWidth="1.15" />
						<line x1="5.5" y1="6.8" x2="10.5" y2="6.8" stroke="currentColor" strokeWidth="1" opacity=".65" />
					</>
				) : (
					<>
						<ellipse cx="5" cy="7" rx="2.2" ry="4.2" stroke="currentColor" strokeWidth="1.15" />
						<path d="M5 2.8h6.2c1.2 0 2.1 1.9 2.1 4.2s-.9 4.2-2.1 4.2H5" stroke="currentColor" strokeWidth="1.15" />
					</>
				)}
			</svg>
		</span>
	);
}

/** 29 · 智子干扰实验 (Sophon Collider Interference) — Multi-run check consistency indicator. */
export function SophonColliderBadge({ consistent, label }: { consistent: boolean; label: string }) {
	return (
		<span className="cc-tb-target-lattice" data-tb-motif="29">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="16" height="13" viewBox="0 0 18 14" fill="none">
					<ellipse cx="5.5" cy="7" rx="4" ry="3.2" stroke="currentColor" strokeWidth="1.1" opacity=".65" />
					<ellipse cx="12.5" cy="7" rx="4" ry="3.2" stroke="currentColor" strokeWidth="1.1" opacity=".65" />
					<circle cx="9" cy="7" r="1.9" fill={consistent ? "currentColor" : "#d89628"} />
					{!consistent && <path d="M9 2.2v2.2M9 9.6v2.2" stroke="#d89628" strokeWidth="1.2" strokeLinecap="round" />}
				</svg>
			</span>
			<span>{label}</span>
		</span>
	);
}

/** 30 · 监听员 (Listener) — Calm frequency-grid authorization scope bar. */
export function ListenerGridBar({ scopeText }: { scopeText: string }) {
	return (
		<div className="cc-tb-listener-bar" data-tb-motif="30">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="16" height="14" viewBox="0 0 18 15" fill="none">
					<path d="M2 11.5h14M4 9V6m3.2 4.5v-6m3.2 6V4.5m3.2 5.5V7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
					<circle cx="10.4" cy="3.2" r="1.3" fill="currentColor" />
				</svg>
			</span>
			<span>{scopeText}</span>
		</div>
	);
}

/** 32 · 射手与农场主 (Shooter & Farmer) — Target-hole boundary lattice separating passed, failed counterexamples, and uncovered items. */
export function ShooterFarmerLattice({
	passed,
	failed,
	uncovered,
}: {
	passed: number;
	failed: number;
	uncovered: number;
}) {
	return (
		<span className="cc-tb-target-lattice" data-tb-motif="32" title="区分已执行通过、反例失败与未覆盖/待复核边界">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="18" height="12" viewBox="0 0 20 12" fill="none">
					<circle cx="3.5" cy="6" r="1.8" fill="currentColor" opacity=".82" />
					<circle cx="9.5" cy="6" r="1.8" fill="currentColor" opacity=".82" />
					<circle cx="15.8" cy="4.2" r="2.2" stroke={failed > 0 ? "#d14d41" : "currentColor"} strokeWidth="1.2" />
					{failed > 0 && <circle cx="15.8" cy="4.2" r=".9" fill="#d14d41" />}
				</svg>
			</span>
			<span>
				已测通过 {passed}{failed > 0 ? ` · 反例 ${failed}` : ""}{uncovered > 0 ? ` · 待核/未覆盖 ${uncovered}` : ""}
			</span>
		</span>
	);
}

/** 33 · 黑暗森林 (Dark Forest) — Inline zero-height-growth outbound destination marker. */
export function DarkForestScopeBadge({ target }: { target: string }) {
	return (
		<span className="cc-tb-outbound-tag" data-tb-motif="33" title={`外发目标边界：${target}`}>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="11" height="11" viewBox="0 0 14 14" fill="none">
					<circle cx="7" cy="7" r="1.7" fill="currentColor" />
					<ellipse cx="7" cy="7" rx="5.5" ry="2.8" stroke="currentColor" strokeWidth="1" opacity=".68" />
				</svg>
			</span>
			<span>{target}</span>
		</span>
	);
}

/** 34 · 技术爆炸 (Technological Explosion) — Fractal capability branch glyph on verified model specs. */
export function TechExplosionMotif({
	reasoning,
	vision,
	largeWindow,
}: {
	reasoning: boolean;
	vision: boolean;
	largeWindow: boolean;
}) {
	return (
		<span className="cc-tb-motif cc-tb-tech-bloom" data-tb-motif="34" aria-hidden="true">
			<svg width="18" height="15" viewBox="0 0 20 16" fill="none">
				<path d="M2 8h5.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
				<path d="M7.5 8L13 3.5" stroke="currentColor" strokeWidth="1.2" opacity={reasoning ? 1 : 0.3} strokeLinecap="round" />
				<path d="M7.5 8H15" stroke="currentColor" strokeWidth="1.2" opacity={largeWindow ? 1 : 0.45} strokeLinecap="round" />
				<path d="M7.5 8L13 12.5" stroke="currentColor" strokeWidth="1.2" opacity={vision ? 1 : 0.3} strokeLinecap="round" />
				{reasoning && <circle cx="14.2" cy="3.2" r="1.5" fill="currentColor" />}
				{largeWindow && <circle cx="16.4" cy="8" r="1.5" fill="currentColor" />}
				{vision && <circle cx="14.2" cy="12.8" r="1.5" fill="currentColor" />}
			</svg>
		</span>
	);
}

/** 35 · 咒语 (Star Spell Coordinate) — Local reproduction coordinate reticle chip. */
export function StarSpellCoordinateChip({ coordinate }: { coordinate: string }) {
	const [copied, setCopied] = useState(false);
	if (!coordinate.trim()) return null;
	return (
		<button
			type="button"
			className="cc-tb-spell-chip"
			data-tb-motif="35"
			title="复制本地快照复现坐标（纯本地操作，不上传任何数据）"
			onClick={() => {
				void copyText(coordinate).then((ok) => {
					if (!ok) return;
					setCopied(true);
					window.setTimeout(() => setCopied(false), 1500);
				});
			}}
		>
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="12" height="12" viewBox="0 0 14 14" fill="none">
					<circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2.2 1.6" />
					<path d="M7 1.2v2.2M7 10.6v2.2M1.2 7h2.2M10.6 7h2.2" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
					<circle cx="7" cy="7" r="1.4" fill="currentColor" />
				</svg>
			</span>
			<span>{copied ? "坐标已复制" : "复现坐标"}</span>
		</button>
	);
}

/** 36 · 冬眠与苏醒 (Hibernation & Awakening) — Frost-crystal to thaw horizon glyph inside JumpLatestButton. */
export function HibernationThawMotif({ hasUnread }: { hasUnread?: boolean }) {
	return (
		<span className="cc-tb-motif cc-tb-thaw-glyph" data-tb-motif="36" aria-hidden="true">
			<svg width="13" height="13" viewBox="0 0 14 14" fill="none">
				<circle cx="7" cy="7" r="5.3" stroke="currentColor" strokeWidth="1.15" opacity=".72" />
				<path d="M7 3v8M3.5 5l7 4M10.5 5l-7 4" stroke="currentColor" strokeWidth="1" strokeLinecap="round" opacity={hasUnread ? 0.95 : 0.65} />
				{hasUnread && <circle cx="7" cy="7" r="1.6" fill="currentColor" />}
			</svg>
		</span>
	);
}

/** 37 · 无处不在的屏幕 (Ubiquitous Screens) — Holographic floating pane corner reticle. */
export function HoloScreenMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="37" aria-hidden="true">
			<svg width="13" height="13" viewBox="0 0 15 15" fill="none">
				<rect x="2" y="3.5" width="8.5" height="8.5" rx="1.2" stroke="currentColor" strokeWidth="1.1" opacity=".6" />
				<rect x="4.8" y="1.8" width="8.2" height="8.2" rx="1.2" stroke="currentColor" strokeWidth="1.2" fill="var(--cl-surface)" />
				<line x1="6.5" y1="4.5" x2="11.2" y2="4.5" stroke="currentColor" strokeWidth="1" />
				<line x1="6.5" y1="7" x2="9.8" y2="7" stroke="currentColor" strokeWidth="1" opacity=".7" />
			</svg>
		</span>
	);
}

/** 38 · 思想钢印 (Reversible Mental Seal) — User-controlled reversible memory rule scope & provenance bar. */
export function ReversibleMentalSealBar({
	sourcePath,
	scope,
	promptState,
	dirty,
}: {
	sourcePath: string;
	scope?: string;
	promptState?: string;
	dirty: boolean;
}) {
	return (
		<div className="cc-tb-mental-seal" data-tb-motif="38">
			<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
				<span className="cc-tb-motif" aria-hidden="true">
					<svg width="15" height="15" viewBox="0 0 16 16" fill="none">
						<path d="M12.8 5.2A5.5 5.5 0 1 0 13.3 9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
						<line x1="5.2" y1="8" x2="10.8" y2="8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
						{dirty && <line x1="8" y1="5.2" x2="8" y2="10.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity=".55" />}
					</svg>
				</span>
				<span>
					可逆规则来源 <code>{sourcePath}</code>
					{scope ? ` · 作用域 ${scope}` : " · 作用域 当前项目"}
				</span>
			</span>
			<span>{dirty ? "草稿未落盘，可随时放弃" : promptState ?? "可随时编辑或撤销"}</span>
		</div>
	);
}

/** 39 · 引力波广播 (Gravitational Wave Broadcast) — Single coalesced wave-front beacon on TaskAttention count update. */
export function GravitationalWaveBeacon({ count, state }: { count: number; state: "approval" | "running" }) {
	return (
		<span className={`cc-tb-grav-beacon is-${state}`} data-tb-motif="39" aria-hidden="true">
			<svg width="12" height="12" viewBox="0 0 14 14" fill="none">
				<circle
					key={count}
					className="cc-tb-grav-wave-ring"
					cx="7"
					cy="7"
					r="4.2"
					stroke={state === "approval" ? "#d89628" : "var(--cl-clay)"}
					strokeWidth="1.2"
				/>
				<circle cx="7" cy="7" r="2.5" fill={state === "approval" ? "#d89628" : "var(--cl-clay)"} />
			</svg>
		</span>
	);
}

/** 40 · 群星计划 (Stars Project) — Constellation link glyph in ConversationHistory pinned section header. */
export function StarsConstellationMotif({ count }: { count: number }) {
	return (
		<span className="cc-tb-motif cc-tb-section-glyph" data-tb-motif="40" aria-hidden="true">
			<svg width="18" height="11" viewBox="0 0 20 12" fill="none">
				<polyline points="2.5,8.5 7.5,3.5 13,7 17.5,2.8" stroke="currentColor" strokeWidth="1" opacity=".62" />
				<circle cx="2.5" cy="8.5" r="1.3" fill="currentColor" />
				<circle cx="7.5" cy="3.5" r="1.4" fill="currentColor" opacity={count >= 2 ? 1 : 0.45} />
				<circle cx="17.5" cy="2.8" r="1.6" fill="currentColor" opacity={count >= 3 ? 1 : 0.55} />
			</svg>
		</span>
	);
}

/** 41 · 执剑人 (Swordholder) — Stationary concentric deterrence-seal glyph for high-stakes approval headers. */
export function SwordholderSealMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="41" aria-hidden="true">
			<svg width="15" height="15" viewBox="0 0 16 16" fill="none">
				<circle cx="8" cy="8" r="6.3" stroke="currentColor" strokeWidth="1.15" strokeDasharray="3.2 1.6" opacity=".78" />
				<circle cx="8" cy="8" r="3.7" stroke="currentColor" strokeWidth="1.2" />
				<circle cx="8" cy="8" r="1.35" fill="currentColor" />
			</svg>
		</span>
	);
}

/** 42 · 智子盲区 (Sophon Blind Zone) — Severed quantum-link vector glyph for unobservable/missing execution segments. */
export function BlindZoneMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="42" aria-hidden="true">
			<svg width="16" height="12" viewBox="0 0 18 12" fill="none">
				<line x1="1.5" y1="6" x2="6" y2="6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
				<circle cx="6.2" cy="6" r="1.4" fill="currentColor" />
				<circle cx="11.8" cy="6" r="1.4" stroke="currentColor" strokeWidth="1.1" />
				<line x1="12.2" y1="6" x2="16.5" y2="6" stroke="currentColor" strokeWidth="1.3" strokeDasharray="1.6 1.6" strokeLinecap="round" opacity=".6" />
			</svg>
		</span>
	);
}

/** 43 · 三个童话 (Three Fairy Tales) — Summary-to-original-turn provenance links inside compaction/branch summary cards. */
export function ThreeTalesProvenanceBar({
	anchors,
	onJump,
}: {
	anchors: readonly { key: string; label: string }[];
	onJump?: (key: string) => void;
}) {
	return (
		<div className="cc-tb-tales-bar" data-tb-motif="43">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="15" height="13" viewBox="0 0 16 14" fill="none">
					<rect x="1.5" y="2.5" width="3.8" height="9" rx=".7" stroke="currentColor" strokeWidth="1.05" opacity=".7" />
					<rect x="6.1" y="1.8" width="3.8" height="9.7" rx=".7" stroke="currentColor" strokeWidth="1.15" />
					<rect x="10.7" y="2.5" width="3.8" height="9" rx=".7" stroke="currentColor" strokeWidth="1.05" opacity=".7" />
				</svg>
			</span>
			<span>摘要溯源（摘要并非原话，以下为当前分支保留的上下文节点）：</span>
			{anchors.length > 0 ? (
				anchors.map((a) =>
					onJump ? (
						<button key={a.key} type="button" className="cc-mini-btn" onClick={() => onJump(a.key)}>
							{a.label}
						</button>
					) : (
						<code key={a.key}>{a.label}</code>
					),
				)
			) : (
				<span>切换或分叉后可继续在会话分支树核对原始记录</span>
			)}
		</div>
	);
}

/** 44 · 掩体计划 (Bunker Project) — Planetary shadow recovery coverage boundary in CheckpointsDialog. */
export function BunkerCoverageBar({
	coveredFiles,
	excludedFiles,
}: {
	coveredFiles: number;
	excludedFiles: number;
}) {
	return (
		<div className="cc-tb-bunker-bar" data-tb-motif="44">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="18" height="14" viewBox="0 0 20 14" fill="none">
					<circle cx="7" cy="7" r="4.2" fill="currentColor" opacity=".82" />
					<path d="M9.2 3.2L18.5 1.8v10.4L9.2 10.8" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2 1.6" opacity=".6" />
					<circle cx="14.5" cy="7" r="1.4" fill="currentColor" />
				</svg>
			</span>
			<span>
				掩体保护范围：可恢复工作区文件 <strong>{coveredFiles}</strong> 个
				{excludedFiles > 0 ? ` · 未纳入快照 ${excludedFiles} 个` : ""} · Git 暂存区、对话历史与外部系统副作用不在回滚范围内
			</span>
		</div>
	);
}

/** 45 · 文明的石刻 (Stone Carving of Civilization) — Durable offline export / CLI archive glyph. */
export function StoneCarvingMotif() {
	return (
		<span className="cc-tb-motif" data-tb-motif="45" aria-hidden="true">
			<svg width="14" height="14" viewBox="0 0 16 16" fill="none">
				<path d="M3.2 2.5h8.4l1.4 1.6v9.4H3.2V2.5Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
				<path d="M5.5 6h5M5.5 8.8h5M5.5 11.4h3.2" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
			</svg>
		</span>
	);
}

/** 46 · 太空前哨 (Space Outpost) — Deep-space radar sweep header for DoctorDialog host checks. */
export function SpaceOutpostRadar({
	runSeq,
	loading,
	ok,
	warn,
	error,
}: {
	runSeq: number;
	loading: boolean;
	ok: number;
	warn: number;
	error: number;
}) {
	return (
		<div className="cc-tb-outpost-bar" data-tb-motif="46">
			<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
				<span className="cc-tb-motif" aria-hidden="true">
					<svg key={runSeq} width="22" height="16" viewBox="0 0 24 18" fill="none">
						<g className="cc-tb-outpost-sweep">
							<path d="M15 4.2a6.5 6.5 0 0 1 0 9.6" stroke="currentColor" strokeWidth="1.15" opacity=".75" strokeLinecap="round" />
							<path d="M17.8 2.4a9.5 9.5 0 0 1 0 13.2" stroke="currentColor" strokeWidth="1.1" opacity=".45" strokeLinecap="round" />
						</g>
						<rect x="2.5" y="7.2" width="4.2" height="3.6" rx=".7" stroke="currentColor" strokeWidth="1.1" />
						<circle cx="9.8" cy="9" r="2.2" fill="currentColor" />
						<line x1="6.7" y1="9" x2="13" y2="9" stroke="currentColor" strokeWidth="1.2" />
					</svg>
				</span>
				<span>
					<strong>太空前哨预检</strong> · {loading ? "正在扫描本机环境与沙箱依赖…" : `已核验 ${ok + warn + error} 项本机前哨指标`}
				</span>
			</span>
			<small className="subtle-note" style={{ margin: 0 }}>
				注：环境诊断仅反映本机依赖状态，不等同于单轮对话模型实际获授的工具清单
			</small>
		</div>
	);
}

/** 47 · 光粒打击 (Photoid Strike) — Sober, non-celebratory eclipse boundary bar for destructive confirmations. */
export function PhotoidBoundaryBar({ scopeLabel, recoverability }: { scopeLabel: string; recoverability: string }) {
	return (
		<div className="cc-tb-photoid-bar" data-tb-motif="47">
			<span className="cc-tb-motif" aria-hidden="true">
				<svg width="16" height="16" viewBox="0 0 18 18" fill="none">
					<circle cx="10" cy="9" r="5.4" stroke="currentColor" strokeWidth="1.2" />
					<circle cx="10" cy="9" r="2.2" fill="currentColor" opacity=".82" />
					<line x1="1.5" y1="9" x2="6.2" y2="9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
				</svg>
			</span>
			<span>
				<strong>{scopeLabel}</strong> · {recoverability}
			</span>
		</div>
	);
}

/** Compact universal 18px vector badge for any of the 48 concepts (01–48), used in ThreeBodyAtlasDialog cards. */
export function ThreeBodyConceptGlyph({ id }: { id: string }) {
	const n = Number(id);
	const variant = n % 6;
	return (
		<span className="cc-tb-motif" data-tb-motif={id} aria-hidden="true">
			<svg width="16" height="16" viewBox="0 0 18 18" fill="none">
				{variant === 1 && (
					<>
						<circle cx="9" cy="9" r="6.2" stroke="currentColor" strokeWidth="1.15" opacity=".55" />
						<circle cx="6.2" cy="7.5" r="1.7" fill="currentColor" />
						<circle cx="12.2" cy="7.2" r="1.5" fill="currentColor" opacity=".8" />
						<circle cx="9.3" cy="12.3" r="1.6" fill="currentColor" opacity=".65" />
					</>
				)}
				{variant === 2 && (
					<>
						<line x1="4" y1="3" x2="14" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
						<line x1="9" y1="3" x2="11.8" y2="12.8" stroke="currentColor" strokeWidth="1.2" />
						<circle cx="11.8" cy="13" r="2.2" fill="currentColor" />
					</>
				)}
				{variant === 3 && (
					<>
						<ellipse cx="7.5" cy="9" rx="5.2" ry="3.2" stroke="currentColor" strokeWidth="1.15" opacity=".65" />
						<circle cx="6.8" cy="9" r="2.3" fill="currentColor" />
						<circle cx="13.8" cy="6" r="1.5" fill="currentColor" opacity=".8" />
					</>
				)}
				{variant === 4 && (
					<>
						<rect x="2.8" y="3.5" width="12.4" height="11" rx="1.6" stroke="currentColor" strokeWidth="1.15" opacity=".6" />
						<path d="M5 7h8M5 10.5h5.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
					</>
				)}
				{variant === 5 && (
					<>
						<path d="M2.5 11.5c3-5 5.5 3 8.5-3s3.2 2 4.5 0" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
						<circle cx="11" cy="8.5" r="1.6" fill="currentColor" />
					</>
				)}
				{variant === 0 && (
					<>
						<rect x="3" y="5" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.15" opacity=".6" />
						<rect x="8" y="3" width="7" height="7" rx="1" stroke="currentColor" strokeWidth="1.2" />
						<circle cx="11.5" cy="6.5" r="1.4" fill="currentColor" />
					</>
				)}
			</svg>
		</span>
	);
}
