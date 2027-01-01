import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowUpRight, Check, Crosshair, ExternalLink, GitCommitHorizontal, LoaderCircle, MessageSquareWarning, Play, RotateCcw } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import { SurfacePresence } from "./Presence.tsx";
import { SlidingTabList } from "./SegmentedTabs.tsx";
import { MetricRingGauge, MoonWatchIcon, SeerEyeEmblem, VillagerSealEmblem, WolfFangEmblem } from "./WerewolfIcons.tsx";
import type { WerewolfClaim, WerewolfEvidence, WerewolfFact, WerewolfReview, WerewolfState } from "../werewolf-types.ts";
import {
	buildWerewolfConfrontPrompt,
	draftAction,
	factBrief,
	formatFact,
	findWolves,
	wolfSummary,
	reviewAuthor,
	classifyWerewolfClaim,
	parseProbeSignature,
	summarizeWerewolfSession,
	requirementCoverage,
	werewolfMetrics,
	type WerewolfClaimCategory,
} from "./werewolf-view.ts";
import { SophonColliderBadge, StarSpellCoordinateChip, SuspicionChainProvenance, WallbreakerFocusMotif } from "./three-body-motifs.tsx";
import "./werewolf.css";

const REVIEW_LABELS = {
	pending: "声明核验中",
	verified: "部分声明已核实",
	contradicted: "声明与证据矛盾",
	unverified: "声明待核验",
} satisfies Record<WerewolfReview["status"], string>;

function reviewTone(review: WerewolfReview) {
	if (review.status !== "contradicted") return review.status;
	return findWolves([review])[0]?.unresolved.length ? "contradicted" : "unverified";
}

function wolfStatus(wolf: ReturnType<typeof findWolves>[number]) {
	const disputed = wolf.claims.filter(c => c.disputedAt !== undefined).length;
	return [
		wolf.unresolved.length > 0 && `待处理 ${wolf.unresolved.length} 项`,
		disputed > 0 && `已标记误判 ${disputed} 项`,
		!disputed && !wolf.unresolved.length && "原反例已通过",
	].filter(Boolean).join(" · ");
}

function reviewLabel(review: WerewolfReview) {
	const wolf = findWolves([review])[0];
	if (wolf) return wolf.unresolved.length ? "发现狼人 · 声明与证据矛盾" : `${wolfStatus(wolf)} · 原声明与证据矛盾`;
	if (review.status === "contradicted") return "历史证据不完整 · 待核验";
	if (review.status === "unverified" && review.error) return review.claims.length ? "部分核验 · 模型未完成" :
		review.error.startsWith("未核验") ? "未核验" : "核验未完成";
	if (review.status !== "pending" && !review.claims.length) return "无可核验声明";
	return REVIEW_LABELS[review.status];
}

const HERO_SUBTITLES = {
	pending: "正在隔离快照中比对承诺原话、回执与可执行探针…",
	verified: "本次已提取的声明均有证据支持，仍可能存在未提取的要求。",
	contradicted: "以下仅核对该助手的表述，故障原因需另行排查。",
	unverified: "部分声明暂缺可直接绑定的确定性探针，或属于待补充的验收项。",
} satisfies Record<WerewolfReview["status"], string>;

const TAROT_ROLE = {
	pending: { en: "SEER", stamp: "夜查中" },
	verified: { en: "VILLAGER", stamp: "金水" },
	contradicted: { en: "WEREWOLF", stamp: "破绽" },
	unverified: { en: "SHROUDED", stamp: "迷雾" },
} satisfies Record<WerewolfReview["status"], { en: string; stamp: string }>;

const CLAIM_LABELS = {
	verified: "已核实",
	contradicted: "与证据矛盾",
	unverified: "待核验",
} satisfies Record<WerewolfClaim["status"], string>;

const REPLAY_LABELS = {
	verified: "断言通过",
	contradicted: "断言未通过",
	unverified: "结果待确认",
} satisfies Record<WerewolfClaim["status"], string>;

const percentage = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
type ReplayResult = { status: WerewolfClaim["status"]; evidence: WerewolfEvidence };
export type ReplayWerewolfClaim = (reviewId: string, claimId: string) => Promise<ReplayResult>;
export type DisputeWerewolfClaim = (reviewId: string, claimId: string, disputed: boolean) => Promise<void>;
export type JumpToWerewolf = (review: WerewolfReview, claim?: WerewolfClaim) => void;

function ReviewIcon({ status, size = 13 }: { status: WerewolfReview["status"]; size?: number }) {
	if (status === "contradicted") return <WolfFangEmblem size={size} />;
	if (status === "verified") return <VillagerSealEmblem size={size} />;
	if (status === "pending") return <SeerEyeEmblem size={size} animated />;
	return <SeerEyeEmblem size={size} />;
}

export function WerewolfBadge({ review, onOpen }: { review: WerewolfReview; onOpen: () => void }) {
	const metrics = werewolfMetrics(review.claims, review.requests);
	const tone = reviewTone(review);
	if (review.status === "pending") {
		const conflict = metrics.contradicted > 0;
		return (
			<button type="button" className={`cc-werewolf-badge ${conflict ? "contradicted" : "pending"}`} aria-haspopup="dialog" onClick={onOpen}>
				<ReviewIcon status={conflict ? "contradicted" : "pending"} size={13} />
				<span>{conflict ? "发现矛盾 · 核验中" : "声明核验中"}</span>
			</button>
		);
	}
	return (
		<button
			type="button"
			className={`cc-werewolf-badge ${tone}`}
			aria-haspopup="dialog"
			title={`${reviewLabel(review)} · 查看核验证据`}
			onClick={onOpen}
		>
			<ReviewIcon status={tone} size={13} />
			<span>{reviewLabel(review)}</span>
			{tone === "contradicted" ? (
				<small>破绽 {metrics.contradicted}</small>
			) : (
				metrics.total > 0 && <small>声明 {metrics.verified}/{metrics.total}</small>
			)}
		</button>
	);
}

function receiptLabel(review: WerewolfReview) {
	return factBrief(review.facts ?? []) + (review.omittedFacts ? ` · 另有 ${review.omittedFacts} 份未列出` : "");
}

export function WerewolfBrief({ review, onOpen }: { review: WerewolfReview; onOpen: () => void }) {
	if (!review.facts?.length) return null;
	const brief = receiptLabel(review);
	return (
		<button type="button" className="cc-ww-brief" aria-haspopup="dialog" onClick={onOpen} title={brief}>
			<strong>本机记录</strong>
			<span>{brief}</span>
			<ArrowUpRight size={13} aria-hidden="true" />
		</button>
	);
}

function ReceiptList({ review }: { review: WerewolfReview }) {
	if (!review.facts) return review.claims.length ? <p className="subtle-note">这份报告未保存独立回执清单。可在下方查看原始声明。</p> : null;
	if (!review.facts.length) return null;
	return (
		<details className="cc-ww-receipts" open={review.facts.length <= 3}>
			<summary>本机记录 · {review.facts.length === 1 ? "1 份执行回执" : receiptLabel(review)}</summary>
			<ol>
				{review.facts.map((fact, index) => {
					const { title, result } = formatFact(fact);
					return <li key={fact.id}>
						<span>回执 {index + 1}</span>
						<div><strong>{title}</strong> · 第 {fact.batch} 批
							<p className={fact.uncertainty || fact.stale ? "is-uncertain" : ""}>{result}</p>
						</div>
					</li>;
				})}
			</ol>
		</details>
	);
}

/** Inline alert strip rendered on turns where Werewolf caught an explicit factual contradiction. */
export function WerewolfCalloutStrip({
	review,
	onOpenReport,
	onConfront,
}: {
	review: WerewolfReview;
	onOpenReport: () => void;
	onConfront?: (prompt: string) => void;
}) {
	const confrontPrompt = useMemo(() => buildWerewolfConfrontPrompt(review), [review]);
	if (review.status !== "contradicted") return null;
	const wolf = findWolves([review])[0];
	const first = wolf?.unresolved[0];
	if (!first) return null;
	return (
		<div className="cc-werewolf-callout" role="region" aria-label="独立证据警示">
			<div className="cc-werewolf-callout-icon" aria-hidden="true">
				<WolfFangEmblem size={16} />
			</div>
			<div className="cc-werewolf-callout-body">
				<strong>
					发现狼人 · {reviewAuthor(review)} · {wolf.unresolved.length} 项待处理
				</strong>
				{first.context?.length ? <p>{first.context.join(" › ")}</p> : null}
				<p>原话「{first.quote}」</p>
				<p>实测　{first.evidence?.actual}</p>
			</div>
			<div className="cc-werewolf-callout-actions">
				<button type="button" className="cc-mini-btn" onClick={onOpenReport}>
					查看证据
				</button>
				{onConfront && confrontPrompt && (
					<button type="button" className="cc-mini-btn cc-ww-confront-btn" onClick={() => onConfront(confrontPrompt)}>
						{draftAction(review.claims).label}
					</button>
				)}
			</div>
		</div>
	);
}

/** Topbar Night-Watch radar pill & interactive session dossier popover. */
export function WerewolfRadarControl({
	model,
	state,
	toggling,
	disabled = false,
	onToggle,
	onConfigure,
	onJumpToReview,
	onOpenReview,
}: {
	model?: string;
	state?: WerewolfState;
	toggling: boolean;
	disabled?: boolean;
	onToggle: () => void;
	onConfigure: (options: { projectDefault?: boolean; budgetUsd?: number | null }) => void;
	onJumpToReview: JumpToWerewolf;
	onOpenReview: (review: WerewolfReview) => void;
}) {
	const [open, setOpen] = useState(false);
	const [wolvesOnly, setWolvesOnly] = useState(false);
	const wrapRef = useRef<HTMLDivElement>(null);
	const summary = useMemo(() => summarizeWerewolfSession(state?.reviews ?? []), [state?.reviews]);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("pointerdown", onPointer);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointer);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	if (!state) return null;
	const wolves = findWolves(state.reviews);
	const outstanding = wolves.reduce((n, item) => n + item.unresolved.length, 0);
	const tone = !state.enabled
		? "off"
		: summary.pendingCount > 0
			? "pending"
			: outstanding > 0
				? "contradicted"
				: summary.villagerTurns > 0
					? "verified"
					: "idle";

	const orderedReviews = wolvesOnly ? wolves.map(item => item.review) : [...state.reviews].reverse();

	return (
		<div className="cc-werewolf-radar-wrap" ref={wrapRef}>
			<button
				type="button"
				className={`cc-top-btn cc-werewolf-radar-btn tone-${tone} ${open ? "active" : ""}`.trim()}
				aria-label="自动核验"
				aria-expanded={open}
				aria-haspopup="dialog"
				disabled={disabled}
				title={
					!state.enabled
						? "独立证据核验已停用（点击查看设置）"
						: summary.pendingCount > 0
							? `正在后台核验 ${summary.pendingCount} 条回复…`
							: outstanding > 0
								? `本会话有 ${outstanding} 项证据矛盾待处理 · 查看核验记录`
								: "自动核验已开启 · 可能额外调用模型"
				}
				onClick={() => setOpen((v) => !v)}
			>
				{tone === "pending" ? (
					<SeerEyeEmblem size={14} animated />
				) : tone === "contradicted" ? (
					<WolfFangEmblem size={14} />
				) : tone === "verified" ? (
					<VillagerSealEmblem size={14} />
				) : (
					<MoonWatchIcon size={14} />
				)}
				<span className="cc-ww-radar-label">
					{!state.enabled ? "核验已关" : tone === "pending" ? "核验中" : outstanding ? "发现狼人" : "狼人杀"}
				</span>
				{state.enabled && (outstanding > 0 || summary.villagerTurns > 0 || summary.pendingCount > 0) && (
					<em className={`cc-top-count ${outstanding > 0 ? "danger" : summary.pendingCount > 0 ? "warn" : "ok"}`.trim()}>
						{outstanding > 0 ? outstanding : summary.pendingCount > 0 ? summary.pendingCount : summary.villagerTurns}
					</em>
				)}
			</button>
			<SurfacePresence show={open} direction="down">
				{(popRef) => (
					<div ref={popRef} className="cc-werewolf-popover" role="dialog" aria-label="自动核验面板">
						<div className="cc-ww-pop-head">
							<div className="cc-ww-pop-title">
								<MoonWatchIcon size={15} />
								<div>
									<strong>狼人杀 · 自动核验</strong>
									<small>{state.enabled ? "自动在检查点回复后独立取证" : "当前会话已暂停自动取证"}</small>
								</div>
							</div>
							<button
								type="button"
								role="switch"
								aria-checked={state.enabled}
								aria-label="切换自动核验开关"
								className={`cc-ww-switch ${state.enabled ? "on" : ""}`}
								disabled={toggling}
								onClick={onToggle}
							>
								<span className="cc-ww-switch-thumb" />
							</button>
						</div>

						<details className="cc-ww-options">
							<summary>核验设置 · 本会话已记录 ${(state.spentUsd ?? 0).toFixed(4)}</summary>
							<label><input type="checkbox" checked={state.projectDefault ?? true} disabled={toggling}
								onChange={event => onConfigure({ projectDefault: event.target.checked })} /> 项目默认开启（未单独设置的会话）</label>
							<label>会话累计预算 <select disabled={toggling} value={state.budgetUsd ?? ""}
								onChange={event => onConfigure({ budgetUsd: event.target.value ? Number(event.target.value) : null })}>
								<option value="">不限累计</option>
								{[0.03, 0.3, 1, 3, 10].map(n => <option key={n} value={n}>${n}</option>)}
							</select></label>
							<small className="cc-ww-usage">受信任项目可能调用 {model || "当前模型"}。单次预算 $0.03，按模型返回用量累计，最后一次请求可能超出预算。</small>
						</details>
						<div className="cc-ww-hunt">
							<button type="button" className="cc-mini-btn" aria-pressed={wolvesOnly} onClick={() => setWolvesOnly(value => !value)}>
								<Crosshair size={13} />{wolvesOnly ? "全部记录" : "找狼人"}
							</button>
							<small>{wolves.length ? `${wolves.length} 轮有反证 · ${outstanding} 项待处理` : "暂无直接反证"}</small>
						</div>
						{wolvesOnly && outstanding > 0 && <details className="cc-ww-options">
							<summary>待处理项按发言模型汇总</summary>
							{wolfSummary(state.reviews).map(([author, count]) =>
								<div key={author} className="cc-ww-hunt"><strong>{author}</strong><span>{count} 项</span></div>)}
						</details>}
						<small className="cc-ww-usage">{wolvesOnly ? "按待处理项排序。仅定位存在反证的回复，不推断故障责任。" : "只标记有直接反证的回复。"}最近 {state.reviews.length} 条记录，最多 30 条。</small>
						{!wolvesOnly && <div className="cc-ww-pop-stats">
							<div className="cc-ww-stat-box crimson">
								<span>声明矛盾</span>
								<strong>{summary.wolfTurns} 轮</strong>
							</div>
							<div className="cc-ww-stat-box emerald">
								<span>已核实</span>
								<strong>{summary.villagerTurns} 轮</strong>
							</div>
							<div className="cc-ww-stat-box indigo">
								<span>需求待确认</span>
								<strong>{summary.totalGapClaims} 项</strong>
							</div>
						</div>}

						{orderedReviews.length > 0 ? (
							<div className={`cc-ww-pop-list${wolvesOnly ? " is-hunting" : ""}`} role="list" aria-label="本会话查验记录">
								{orderedReviews.map((rev) => {
									const wolf = wolves.find(item => item.review.id === rev.id);
									const first = wolf?.unresolved[0] ?? wolf?.claims[0];
									return (
										<div key={rev.id} className={`cc-ww-pop-row ${reviewTone(rev)}`} role="listitem">
											<span className="cc-ww-pop-icon">
												<ReviewIcon status={reviewTone(rev)} size={14} />
											</span>
											<div className="cc-ww-pop-info">
												<strong title={reviewAuthor(rev)}>
													{reviewAuthor(rev)}
												</strong>
												<small>
													{wolf ? `${wolf.unresolved.length ? "狼人" : "原记录"} · ${wolf.claims.length} 处反证 · ${wolfStatus(wolf)}` : reviewLabel(rev)}
													{first?.context?.length ? <span className="cc-ww-scope">{first.context.join(" › ")}</span> : null}
													{first && <span className="cc-ww-quote">「{first.quote}」</span>}
													{wolvesOnly && first && <span className="cc-ww-observed">实测　{first.evidence?.actual}</span>}
												</small>
											</div>
											<div className="cc-ww-pop-actions">
												<button
													type="button"
													className="cc-mini-btn"
													title={first?.anchor ? "定位原话所在段落" : "定位该轮回复"}
													onClick={() => {
														setOpen(false);
														onJumpToReview(rev, first);
													}}
												>
													<Crosshair size={11} />
													{wolvesOnly && "定位"}
												</button>
												<button
													type="button"
													className="cc-mini-btn"
													onClick={() => {
														setOpen(false);
														onOpenReview(rev);
													}}
												>
													卷宗
												</button>
											</div>
										</div>
									);
								})}
							</div>
						) : (
							<p className="cc-ww-pop-empty">
								{wolvesOnly ? "没有找到与直接证据冲突的回复。证据不足和未提及的需求不计入狼人。" : state.enabled
									? "尚无查验记录。当模型产生带代码检查点的回复后，系统将自动在隔离快照中取证核实。"
									: "开启右上角开关后，系统将在每轮代码修改后独立抽检事实承诺。"}
							</p>
						)}
					</div>
				)}
			</SurfacePresence>
		</div>
	);
}

function isLikelyFilePath(source?: string): boolean {
	if (!source) return false;
	const clean = source.split(":")[0];
	return clean.includes("/") || /\.[a-z0-9]{1,6}$/i.test(clean);
}

function ClaimEvidence({
	claim,
	facts,
	onOpenFile,
}: {
	claim: WerewolfClaim;
	facts?: WerewolfFact[];
	onOpenFile?: (path: string, line?: number) => void;
}) {
	const { evidence, quote, requirements, context } = claim;
	const status = classifyWerewolfClaim(claim);
	const receiptIndex = facts?.findIndex(fact => fact.id === evidence?.source) ?? -1;
	const parsedSource = useMemo(() => {
		if (receiptIndex >= 0 || !evidence?.source || !isLikelyFilePath(evidence.source)) return undefined;
		const match = /^([^:]+?)(?::(\d+))?$/.exec(evidence.source.trim());
		if (!match) return undefined;
		return { path: match[1], line: match[2] ? Number(match[2]) : undefined };
	}, [evidence?.source, receiptIndex]);

	return (
		<dl className="cc-werewolf-evidence">
			{requirements && (
				<>
					<dt>验收要求</dt>
					<dd className="cc-ww-req-val">{requirements}</dd>
				</>
			)}
			{context?.length ? <><dt>原文范围</dt><dd>{context.join(" › ")}</dd></> : null}
			{quote && (
				<>
					<dt>回复原话</dt>
					<dd className="cc-ww-quote-val">
						<q>{quote}</q>
					</dd>
				</>
			)}
			{evidence && (
				<>
					<dt>证据</dt>
					<dd>{evidence.summary}</dd>
				</>
			)}
			{evidence?.expected !== undefined && (
				<>
					<dt>预期</dt>
					<dd className="cc-ww-expected-val">{evidence.expected}</dd>
				</>
			)}
			{evidence?.actual !== undefined && (
				<>
					<dt>实际</dt>
					<dd className={`cc-ww-actual-val ${status === "contradicted" ? "is-mismatch" : status === "verified" ? "is-match" : ""}`.trim()}>
						{evidence.actual}
					</dd>
				</>
			)}
			{evidence?.source && (
				<>
					<dt>来源</dt>
					<dd>
						{receiptIndex >= 0 && facts ? (
							<span title={evidence.source}>回执 {receiptIndex + 1} · {formatFact(facts[receiptIndex]).title}</span>
						) : parsedSource && onOpenFile ? (
							<button
								type="button"
								className="cc-ww-source-link"
								title="在编辑器中打开源码位置"
								onClick={() => onOpenFile(parsedSource.path, parsedSource.line)}
							>
								<code>{evidence.source}</code>
								<ExternalLink size={11} aria-hidden="true" />
							</button>
						) : (
							<code>{evidence.source}</code>
						)}
					</dd>
				</>
			)}
			{evidence?.reproduction && (
				<>
					<dt>复现</dt>
					<dd>
						<details><summary>查看复现步骤</summary><pre tabIndex={0} aria-label="复现步骤">{evidence.reproduction}</pre></details>
					</dd>
				</>
			)}
		</dl>
	);
}

function canReplay(claim: WerewolfClaim, review: WerewolfReview): boolean {
	if (!review.checkpointId || !claim.evidence?.reproduction) return false;
	try {
		const probe = JSON.parse(claim.evidence.reproduction) as { kind?: unknown } | null;
		return probe?.kind === "behavior";
	} catch {
		return false;
	}
}

function ReplayControl({
	replay,
	externalTrigger = 0,
}: {
	replay: () => Promise<ReplayResult>;
	externalTrigger?: number;
}) {
	const [replaying, setReplaying] = useState(false);
	const [result, setResult] = useState<ReplayResult>();
	const [error, setError] = useState<string>();
	const lastTrigger = useRef(0);

	const run = async () => {
		if (replaying) return;
		setReplaying(true);
		setResult(undefined);
		setError(undefined);
		try {
			setResult(await replay());
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		} finally {
			setReplaying(false);
		}
	};

	useEffect(() => {
		if (externalTrigger > lastTrigger.current) {
			lastTrigger.current = externalTrigger;
			void run();
		}
	}, [externalTrigger]);

	return (
		<div className="cc-werewolf-replay">
			<button type="button" className="secondary-button cc-ww-replay-btn" disabled={replaying} onClick={() => void run()}>
				{replaying ? <LoaderCircle size={13} className="spin" /> : <Play size={12} />}
				<span>{replaying ? "重放中…" : "重放证据"}</span>
			</button>
			{error && (
				<p className="cc-ww-replay-error" role="alert">
					{error}
				</p>
			)}
			{result && (
				<div className={`cc-ww-replay-result status-${result.status}`} role="status">
					<strong>重放结果 · {REPLAY_LABELS[result.status]}</strong>
					<p>{result.evidence.summary}</p>
					{result.evidence.actual && (
						<pre tabIndex={0} aria-label="重放实际结果">
							{result.evidence.actual}
						</pre>
					)}
				</div>
			)}
		</div>
	);
}

type ClaimFilter = "all" | WerewolfClaimCategory;

function DisputeControl({ claim, reviewId, onDispute }: { claim: WerewolfClaim; reviewId: string; onDispute: DisputeWerewolfClaim }) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const disputed = claim.disputedAt !== undefined;
	const update = async () => {
		setSaving(true);
		setError("");
		try {
			await onDispute(reviewId, claim.id, !disputed);
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "无法保存，请重试。");
		} finally {
			setSaving(false);
		}
	};
	return (
		<div className="cc-ww-dispute">
			<button type="button" className="cc-mini-btn" onClick={update} disabled={saving}>
				{saving ? "保存中…" : disputed ? "撤销误判标记" : "标记误判"}
			</button>
			<span>{disputed ? "已标记误判，保留原始结论，不计入待处理项。" : "仅在本地标注，保留原始证据。"}</span>
			{error && <span role="alert">{error}</span>}
		</div>
	);
}

export function WerewolfReportDialog({
	review,
	close,
	onReplay,
	onDispute,
	onJump,
	onConfront,
	onOpenCheckpoint,
	onOpenFile,
}: {
	review: WerewolfReview;
	close: () => void;
	onReplay?: ReplayWerewolfClaim;
	onDispute?: DisputeWerewolfClaim;
	onJump?: JumpToWerewolf;
	onConfront?: (prompt: string) => void;
	onOpenCheckpoint?: (checkpointId: string) => void;
	onOpenFile?: (path: string, line?: number) => void;
}) {
	const [filter, setFilter] = useState<ClaimFilter>("all");
	const [batchReplaySeq, setBatchReplaySeq] = useState(0);
	const [focusedClaimId, setFocusedClaimId] = useState<string>();
	const metrics = werewolfMetrics(review.claims, review.requests);
	const tone = reviewTone(review);
	const tarot = TAROT_ROLE[tone];

	const sortedClaims = useMemo(() => {
		const order: Record<WerewolfClaimCategory, number> = {
			contradicted: 0,
			gap: 1,
			unverified: 2,
			verified: 3,
		};
		return [...review.claims].sort((a, b) => order[classifyWerewolfClaim(a)] - order[classifyWerewolfClaim(b)]);
	}, [review.claims]);

	const counts = useMemo(() => {
		const map: Record<ClaimFilter, number> = {
			all: review.claims.length,
			contradicted: 0,
			gap: 0,
			verified: 0,
			unverified: 0,
		};
		for (const c of review.claims) map[classifyWerewolfClaim(c)]++;
		return map;
	}, [review.claims]);

	const visibleClaims = filter === "all" ? sortedClaims : sortedClaims.filter((c) => classifyWerewolfClaim(c) === filter);
	const replayableCount = useMemo(() => review.claims.filter((c) => canReplay(c, review)).length, [review]);
	const fullConfrontPrompt = useMemo(() => buildWerewolfConfrontPrompt(review), [review]);
	const action = draftAction(review.claims);
	const actionableCount = action.list.length;

	return (
		<Modal title="自动核验报告" close={close} wide className="cc-werewolf-modal">
			<div className="simple-dialog cc-werewolf-report">
				{/* 1. Identity Tarot Reveal Hero */}
				<div className={`cc-werewolf-hero status-${tone}`}>
					<div className={`cc-werewolf-tarot status-${tone}`} aria-hidden="true">
						<span className="cc-ww-tarot-role">{tarot.en}</span>
						<div className="cc-ww-tarot-crest">
							<ReviewIcon status={tone} size={30} />
						</div>
						<span className="cc-ww-tarot-stamp">{tarot.stamp}</span>
					</div>
					<div className="cc-werewolf-hero-main">
						<div className={`cc-werewolf-summary ${tone}`} role="status">
							<ReviewIcon status={tone} size={15} />
							<strong>{reviewLabel(review)}</strong>
							{review.revision && <code title={review.revision}>版本 {review.revision.slice(0, 12)}</code>}
							<small>{new Date(review.createdAt).toLocaleString("zh-CN")}</small>
						</div>
						<p className="cc-werewolf-hero-desc">
							{reviewAuthor(review)} · {review.status !== tone ? "以下保留核验当时的记录，统计按原判计算。" :
								review.status === "pending" || review.claims.length ? HERO_SUBTITLES[review.status] : reviewLabel(review)}
						</p>
						<p className="cc-werewolf-hero-desc">
							{review.reviewerModel && `核验模型 ${review.reviewerModel} · `}
							{review.costUsd !== undefined && `已记录 $${review.costUsd.toFixed(4)}`}
							{counts.gap > 0 && ` · 回复未提及 ${counts.gap} 项`}
							{review.claims.some(c => c.recheck) && ` · 新版本原用例通过 ${review.claims.filter(c => c.recheck?.status === "verified").length} 项`}
						</p>
						{review.checkpointId && onOpenCheckpoint && (
							<div className="cc-werewolf-hero-links">
								<button
									type="button"
									className="cc-mini-btn"
									onClick={() => {
										close();
										onOpenCheckpoint(review.checkpointId!);
									}}
								>
									<GitCommitHorizontal size={12} />
									<span>查看检查点快照</span>
								</button>
							</div>
						)}
					</div>
				</div>

				{review.error && (
					<div className="cc-ww-error-banner" role="alert">
						<span>{review.error}</span>
					</div>
				)}
				<div className="cc-evidence-overview">
					<strong>回答核验 · {counts.contradicted} 项矛盾 · {counts.unverified} 项待核验 · {counts.gap} 项未提及</strong>
					<p>{counts.contradicted ? "回答与证据不一致。先定位原话，再核对实测结果。" :
						counts.gap || counts.unverified ? "部分结论尚未验证，请补充对应的检查记录。" :
						review.status === "pending" ? "正在核对回答中的可验证声明。" : "核验仅覆盖提取到的声明，请另行检查代码质量。"}</p>
					{sortedClaims[0]?.evidence?.source && <span className="pi-review-source">首项证据 · {sortedClaims[0].evidence.source}</span>}
					{replayableCount > 0 && <small>可重放 {replayableCount} 项证据，核对原始快照。</small>}
				</div>
				<ReceiptList review={review} />
				{(() => {
					const withSources = review.claims.filter((c) => Boolean(c.evidence?.source));
					if (!withSources.length) return null;
					const bySrc = new Map<string, number>();
					for (const c of withSources) {
						const key = c.evidence!.source!;
						bySrc.set(key, (bySrc.get(key) ?? 0) + 1);
					}
					return (
						<SuspicionChainProvenance
							totalCitations={withSources.length}
							sources={[...bySrc.entries()].map(([id, count]) => ({ id, label: id, count }))}
						/>
					);
				})()}
				{review.scopeIncomplete && <p className="subtle-note">需求或回复超过核验容量，以下仅覆盖部分内容。</p>}
				{review.requests?.length ? (
					<details className="cc-ww-coverage">
						<summary>要求与证据对照 · {metrics.acceptanceTotal} 条输入</summary>
						<p>按用户消息核对。片段或单个用例不能证明整条要求已交付。</p>
						{requirementCoverage(review.claims, review.requests).map(item => <p key={item.text}>
							<strong>{item.covered ? "原文已核实" : item.linked ? "已关联，仍需核对" : "未关联声明"}</strong> · {item.text}
						</p>)}
						{review.facts?.map(fact => review.claims.some(c => c.evidence?.source === fact.id) ? null :
							<p key={fact.id}>未关联回执 · 第 {fact.batch} 批 · {fact.file ?? fact.kind} · 退出码 {fact.exitCode}</p>)}
					</details>
				) : null}

				{review.status !== "pending" && review.claims.length > 0 && (
					<div className="cc-ww-dist-section">
						<div className="cc-ww-dist-bar" aria-hidden="true">
							{counts.verified > 0 && (
								<span className="seg verified" style={{ flexGrow: counts.verified }} title={`已核实 ${counts.verified}`} />
							)}
							{counts.contradicted > 0 && (
								<span className="seg contradicted" style={{ flexGrow: counts.contradicted }} title={`与证据矛盾 ${counts.contradicted}`} />
							)}
							{counts.gap > 0 && (
								<span className="seg gap" style={{ flexGrow: counts.gap }} title={`回复未提及 ${counts.gap}`} />
							)}
							{counts.unverified > 0 && (
								<span className="seg unverified" style={{ flexGrow: counts.unverified }} title={`待核验 ${counts.unverified}`} />
							)}
						</div>
						{onReplay && replayableCount > 1 && (
							<div className="cc-ww-toolbar">
								<button
									type="button"
									className="cc-mini-btn"
									onClick={() => setBatchReplaySeq((n) => n + 1)}
								>
									<RotateCcw size={11} />
									<span>全部重放 ({replayableCount})</span>
								</button>
							</div>
						)}
						{review.claims.length > 1 && (
							<SlidingTabList variant="pill" className="cc-ww-filter-tabs" role="tablist" aria-label="筛选核验条目">
								{(
									[
										["all", `全部 (${counts.all})`],
										...(counts.contradicted > 0 ? [["contradicted", `证据矛盾 (${counts.contradicted})`]] : []),
										...(counts.gap > 0 ? [["gap", `回复未提及 (${counts.gap})`]] : []),
										...(counts.verified > 0 ? [["verified", `已核实 (${counts.verified})`]] : []),
										...(counts.unverified > 0 ? [["unverified", `待核验 (${counts.unverified})`]] : []),
									] as Array<[ClaimFilter, string]>
								).map(([id, label]) => (
									<button
										key={id}
										type="button"
										role="tab"
										aria-selected={filter === id}
										className={`cc-scope-pill-btn ${filter === id ? "active" : ""}`}
										onClick={() => setFilter(id)}
									>
										{label}
									</button>
								))}
							</SlidingTabList>
						)}
					</div>
				)}

				{/* 3. Forensic Claim Cards */}
				{visibleClaims.length > 0 && (
					<ul className="cc-werewolf-claims">
						{visibleClaims.map((claim, index) => {
							const cat = classifyWerewolfClaim(claim);
							const probeInfo = parseProbeSignature(claim.evidence?.reproduction);
							const itemAction = draftAction([claim]);
							const canConfrontItem = Boolean(onConfront && review.status !== "pending" && itemAction.list.length);
							return (
								<li
									key={claim.id}
									data-wallbreaker={focusedClaimId === claim.id ? "focused" : undefined}
									className={`cc-ww-claim-card cat-${cat}`}
									style={{ "--claim-i": index } as CSSProperties}
									onClick={() => setFocusedClaimId(claim.id)}
									onFocusCapture={() => setFocusedClaimId(claim.id)}
								>
									<div className="cc-ww-claim-head">
										<h3 style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
											<WallbreakerFocusMotif active={focusedClaimId === claim.id} />
											<span className={`cc-ww-claim-pill ${cat} ${cat === "gap" ? "is-gap" : ""}`.trim()}>
												{cat === "gap" ? "回复未提及" : CLAIM_LABELS[cat]}
											</span>
											{" · "}
											<span>{claim.description}</span>
										</h3>
										<div className="cc-ww-claim-actions">
											{claim.quote && onJump && (
												<button type="button" className="cc-mini-btn" onClick={() => { close(); onJump(review, claim); }}>
													<Crosshair size={12} />{claim.anchor ? "定位原话" : "定位回复"}
												</button>
											)}
											{canConfrontItem && (
												<button
													type="button"
													className="cc-mini-btn cc-ww-item-confront"
													title="将此项追加到输入框，不会自动发送"
													onClick={() => {
														const prompt = buildWerewolfConfrontPrompt(review, [claim]);
														if (prompt && onConfront) {
															close();
															onConfront(prompt);
														}
													}}
												>
													<ArrowUpRight size={12} />
													<span>{itemAction.repair ? "修复此项" : cat === "gap" ? "核对此项" : "更正此项"}</span>
												</button>
											)}
										</div>
									</div>
									{probeInfo && (
										<div className="cc-ww-probe-formula" aria-label="可执行探针签名">
											<span className="cc-ww-probe-kind">{probeInfo.badge}</span>
											<code>{probeInfo.formula}</code>
											<StarSpellCoordinateChip coordinate={`${review.revision?.slice(0, 12) ?? "HEAD"}:${probeInfo.formula}`} />
										</div>
									)}
									<ClaimEvidence claim={claim} facts={review.facts} onOpenFile={onOpenFile} />
									{cat === "contradicted" && review.status === "contradicted" && onDispute && (
										<DisputeControl reviewId={review.id} claim={claim} onDispute={onDispute} />
									)}
									{claim.recheck && <div className="cc-ww-recheck" role="status">
										<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
											<strong>新版本复测 · {claim.recheck.status === "verified" ? "原用例通过" : claim.recheck.status === "contradicted" ? "仍失败" : "不可确认"}</strong>
											<SophonColliderBadge
												consistent={claim.recheck.status === "verified"}
												label={claim.recheck.status === "verified" ? "复测轨迹收敛" : "多次运行仍存差异"}
											/>
										</div>
										<small>{new Date(claim.recheck.createdAt).toLocaleString()} · {claim.recheck.revision?.slice(0, 12) ?? "无版本"}</small>
										<span>{claim.recheck.evidence.summary} {claim.recheck.evidence.actual !== undefined && `实测 ${claim.recheck.evidence.actual}`}</span>
									</div>}
									{onReplay && canReplay(claim, review) && (
										<ReplayControl
											replay={() => onReplay(review.id, claim.id)}
											externalTrigger={batchReplaySeq}
										/>
									)}
								</li>
							);
						})}
					</ul>
				)}

				{/* Secondary statistics follow the evidence */}
				{review.status !== "pending" && (
					<dl className="cc-werewolf-metrics">
						<div className={metrics.contradicted > 0 ? "is-alert" : ""}>
							<div className="cc-ww-metric-copy">
								<dt title="被反证的声明占有明确结论的声明比例">已核声明矛盾率</dt>
								<dd>
									{metrics.hallucinationRate === undefined ? "样本不足" :
										<>{metrics.contradicted}/{metrics.checked} <small>· {percentage.format(metrics.hallucinationRate)}</small></>}
								</dd>
							</div>
							<MetricRingGauge
								value={metrics.hallucinationRate}
								tone={metrics.contradicted > 0 ? "crimson" : "emerald"}
							/>
						</div>
						<div>
							<div className="cc-ww-metric-copy">
								<dt title="有明确结论的声明占已提取声明的比例">已提取声明核验率</dt>
								<dd>
									{metrics.coverage === undefined ? "样本不足" :
										<>{metrics.checked}/{metrics.total} <small>· {percentage.format(metrics.coverage)}</small></>}
								</dd>
							</div>
							<MetricRingGauge value={metrics.coverage} tone="indigo" />
						</div>
						{metrics.acceptanceTotal > 0 && (
							<div>
								<div className="cc-ww-metric-copy">
									<dt>完整原文核实</dt>
									<dd>
										{metrics.acceptanceVerified}/{metrics.acceptanceTotal}
									</dd>
								</div>
								<MetricRingGauge
									value={metrics.acceptanceVerified / metrics.acceptanceTotal}
									tone={metrics.acceptanceVerified === metrics.acceptanceTotal ? "emerald" : "amber"}
								/>
							</div>
						)}
					</dl>
				)}

				{review.status !== "pending" && <p className="subtle-note">比例仅统计已提取的声明，回复未提及的需求仍需确认。</p>}
				{/* Dialog Footer Actions */}
				<div className="dialog-actions cc-ww-dialog-foot">
					{onConfront && actionableCount > 0 && fullConfrontPrompt ? (
						<button
							type="button"
							className="primary-button cc-ww-confront-all"
							title={action.repair ? "追加到草稿，启用核验并发送后在新快照复测可执行用例" : "追加到草稿，仅要求核对已有记录"}
							onClick={() => {
								close();
								onConfront(fullConfrontPrompt);
							}}
						>
							<MessageSquareWarning size={14} />
							<span>{action.label} ({actionableCount} 项)</span>
						</button>
					) : (
						<span />
					)}
					<button type="button" className={onConfront && fullConfrontPrompt && actionableCount > 0 ? "secondary-button" : "primary-button"} onClick={close}>
						<Check size={13} />
						<span>关闭</span>
					</button>
				</div>
			</div>
		</Modal>
	);
}
