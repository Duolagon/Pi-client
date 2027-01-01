import type { CSSProperties } from "react";
import { Modal } from "../prototype/ui.tsx";
import { GRAIL_CRITERIA, type GrailCheckOutcome, type GrailObjectiveResult, type GrailVerdict } from "../shared.ts";
import { betterApproach, citationText, comparisonText, formatCost, gradeTone, type GrailWording } from "./grail-view.ts";
import { AnimatedDetails } from "./SmoothCollapse.tsx";
import { ShooterFarmerLattice, SophonColliderBadge, StarSpellCoordinateChip, SuspicionChainProvenance } from "./three-body-motifs.tsx";

const CHECK_LABEL = { test: "测试", check: "项目检查", lint: "Lint" } as const;
const CHECK_STATUS = { pass: "通过", fail: "未通过", unavailable: "无法确认", skipped: "未执行" } as const;

function GrailChecks({ objective }: { objective: GrailObjectiveResult }) {
	const runs = new Map(objective.runs.map((run) => [run.name, run]));
	const checks: { name: GrailCheckOutcome["name"]; status?: GrailCheckOutcome["status"]; reason?: string }[] =
		objective.checks ?? objective.runs.map(({ name }) => ({ name }));
	const sharedReason = checks.length > 0 && checks.every((check) => check.reason === objective.reason);
	const passedChecks = checks.filter((c) => c.status === "pass").length;
	const failedChecks = checks.filter((c) => c.status === "fail").length;
	const uncoveredChecks = checks.length - passedChecks - failedChecks;
	return (
		<section>
			<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
				<h4>客观检查</h4>
				{checks.length > 0 && <ShooterFarmerLattice passed={passedChecks} failed={failedChecks} uncovered={uncoveredChecks} />}
			</div>
			{objective.reason && (sharedReason || !checks.some((check) => check.reason === objective.reason)) && <p className="subtle-note">{objective.reason}</p>}
			{checks.length > 0 && <ul className="cc-grail-checks">
				{checks.map(({ name, status, reason }) => {
					const run = runs.get(name);
					const summary = status === "skipped" && (run?.skippedCount ?? 0) > 0 ? "全部跳过"
						: status ? CHECK_STATUS[status] : "已记录";
					return (
						<li key={name} className={status}>
							<strong>{name === "check" && /^type-?check$/.test(run?.script ?? "") ? "类型检查" : CHECK_LABEL[name]} · {summary}</strong>
							{run && <>
								{" · "}<code>{run.command}</code> · {run.timedOut ? "超时" : `退出码 ${run.exitCode ?? "无"}`}
								{run.signal && ` · ${run.signal}`}
								{run.durationMs !== undefined && ` · ${(run.durationMs / 1000).toFixed(1)} 秒`}
								{run.testCount !== undefined && ` · ${run.testCount} 个测试`}
								{run.passedCount !== undefined && ` · 通过 ${run.passedCount} 个`}
								{run.failedCount ? ` · 失败 ${run.failedCount} 个` : ""}
								{run.skippedCount ? ` · 跳过 ${run.skippedCount} 个` : ""}
								{run.errorCount ? ` · ${run.errorCount} 条类型错误` : ""}
							</>}
						{reason && !sharedReason && <p className="subtle-note">{reason}</p>}
						{run && (run.output || run.scriptBody) && <AnimatedDetails summary="查看命令输出">
								{run.scriptBody && <p className="subtle-note">快照中的项目脚本 <code>{run.scriptBody}</code></p>}
								{run.outputTruncated && <p className="subtle-note">输出共 {Math.ceil((run.outputBytes ?? 0) / 1024)} KiB，记录末尾 64 KiB。</p>}
							{run.output && <pre tabIndex={0} aria-label="命令输出">{run.output}</pre>}
							</AnimatedDetails>}
						</li>
					);
				})}
			</ul>}
		</section>
	);
}

/** Badge for one verdict; clicking it opens the report. */
export function GrailBadge({ verdict, wording, onOpen }: { verdict: GrailVerdict; wording: GrailWording; onOpen: () => void }) {
	return (
		<button
			type="button"
			className={`cc-grail-badge tone-${gradeTone(verdict.grade)}`}
			title={`${wording.report}：${verdict.reasons[0] ?? wording.grades[verdict.grade]}`}
			onClick={onOpen}
		>
			{wording.grades[verdict.grade]}
		</button>
	);
}

export function GrailReportDialog({
	verdict,
	history,
	onSelect,
	wording,
	busy,
	canRejudge,
	canSeal,
	onRejudge,
	onSeal,
	close,
}: {
	verdict: GrailVerdict;
	history: GrailVerdict[];
	onSelect: (id: string) => void;
	wording: GrailWording;
	busy: boolean;
	canRejudge: boolean;
	canSeal: boolean;
	onRejudge: () => void;
	onSeal: () => void;
	close: () => void;
}) {
	const { objective, distortion, blind, comparison } = verdict.steps;
	const previous = comparisonText(verdict, wording);
	const better = betterApproach(verdict);
	const evidence = verdict.evidence?.source;
	return (
		<Modal title={wording.report} close={close} wide>
			<div className="simple-dialog cc-grail-report">
				<div className="cc-grail-report-head">
					<span className={`cc-grail-grade tone-${gradeTone(verdict.grade)}`}>{wording.grades[verdict.grade]}</span>
					<small className="subtle-note">
						第 {verdict.wish + 1} 个需求 · {new Date(verdict.finishedAt).toLocaleString()}
						{verdict.blindCharge && ` · 盲解 ${verdict.blindCharge.model}（${formatCost(verdict.blindCharge.usage.cost)}）`}
						{verdict.model && (!verdict.blindCharge || verdict.steps.comparison) && ` · ${verdict.blindCharge ? "对照" : "评审"} ${verdict.model.provider}/${verdict.model.id}`} · 花费 {formatCost(verdict.costUsd)}
					</small>
				</div>
				<div className="cc-evidence-overview">
					<strong>代码质量 · {verdict.files.length} 个文件 · {objective?.runs.length ?? 0} 项检查记录</strong>
					{verdict.files.length > 0 && <span className="pi-review-source">
						{verdict.files.slice(0, 3).map(file => file.path).join(" · ")}{verdict.files.length > 3 ? " 等" : ""}
						{evidence && ` · 快照 ${evidence.selectedTree.slice(0, 8)}`}
					</span>}
					<p>{verdict.reasons[0] ?? "请核对下方检查记录和需求覆盖情况。"}</p>
					<small>{verdict.grade === "unjudgeable" ? "证据不足，补齐检查后再鉴定。" :
						verdict.grade === "granted" || verdict.grade === "grail" ? "请对照需求与改动，确认后再封存。" :
						"请先检查下方未通过项和对应文件，修改后再鉴定。"}</small>
				</div>
				<label className="cc-grail-history">鉴定历史
					<select value={verdict.id} onChange={event => onSelect(event.target.value)}>
						{[...history].reverse().map(item => <option value={item.id} key={item.id}>
							#{item.wish + 1} · {new Date(item.finishedAt).toLocaleString()} · {wording.grades[item.grade]} · {item.evidence?.source.selectedTree.slice(0, 8) ?? "无快照"}
						</option>)}
					</select>
				</label>
				{verdict.requirement.length > 0 && <AnimatedDetails summary="查看需求原文">
					{verdict.requirement.map((text, index) => <pre key={index}>{text}</pre>)}
				</AnimatedDetails>}
				{previous && <p className="cc-grail-previous">{previous}</p>}
				{verdict.reasons.length > 1 && (
					<ul className="cc-grail-reasons">
						{verdict.reasons.slice(1).map((reason, index) => (
							<li key={index}>{reason}</li>
						))}
					</ul>
				)}
				{objective && <GrailChecks objective={objective} />}
				{evidence && <AnimatedDetails summary="查看鉴定快照" className="cc-grail-evidence-source">
					<div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
						<StarSpellCoordinateChip coordinate={[evidence.revision ?? "HEAD", evidence.checkpointId, evidence.selectedTree.slice(0, 12)].join("@")} />
					</div>
					<dl className="cc-grail-blind">
						<dt>Git HEAD</dt><dd><code>{evidence.revision ?? "无提交"}</code></dd>
						<dt>检查点</dt><dd><code>{evidence.checkpointId}</code></dd>
						<dt>原始源码</dt><dd><code>{evidence.baselineTree}</code></dd>
						<dt>复核源码</dt><dd><code>{evidence.selectedTree}</code></dd>
						{evidence.testedTree && <>
							<dt>客观检查源码</dt><dd><code>{evidence.testedTree}</code></dd>
							<dt>检查目录</dt><dd><code>{evidence.project}</code></dd>
						</>}
					</dl>
				</AnimatedDetails>}
				{objective?.challenge && <section>
					<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
						<h4>测试区分能力 · {objective.challenge.status === "detected" ? "发现差异" :
							objective.challenge.status === "survived" ? "未区分" : "证据不足"}</h4>
						<SophonColliderBadge
							consistent={objective.challenge.status === "detected"}
							label={objective.challenge.status === "detected" ? "对照重放可区分旧实现" : "新旧实现输出未拉开差异 · 待复核"}
						/>
					</div>
					<p>{objective.challenge.reason}</p>
					{objective.challenge.files.length > 0 && <small>对照文件 · {objective.challenge.files.join("、")}</small>}
					{objective.challenge.failed !== undefined && <p>旧实现失败 {objective.challenge.failed} 项 · 退出码 {objective.challenge.exitCode}</p>}
				</section>}
				{comparison?.coverage?.length ? <AnimatedDetails summary="逐条需求对照">
					{comparison.coverage.map(item => <p key={item.request}>第 {item.request} 条
						{item.supersededBy && "（由第 " + item.supersededBy + " 条修订）"} · {item.assessment}</p>)}
				</AnimatedDetails> : null}
				{better && (
					<section>
						<h4>评审指出的更好写法</h4>
						<p style={{ whiteSpace: "pre-line" }}>{better}</p>
					</section>
				)}
				{comparison?.protocol === 1 && <p className="subtle-note">评审模型只返回了旧版判定标记，本次不据此评级。</p>}
				{comparison?.status === "ok" && comparison.protocol !== 1 && (
					<section>
						<h4>逐条结论</h4>
						{(() => {
							const allCites = comparison.findings.flatMap((f) => f.citations);
							const byFile = new Map<string, number>();
							for (const c of allCites) {
								const formatted = citationText(c);
								const key = formatted.split(":", 1)[0] || formatted;
								byFile.set(key, (byFile.get(key) ?? 0) + 1);
							}
							return allCites.length > 0 ? (
								<SuspicionChainProvenance
									totalCitations={allCites.length}
									sources={[...byFile.entries()].map(([id, count]) => ({ id, label: id, count }))}
								/>
							) : null;
						})()}
						<ul className="cc-grail-findings">
							{comparison.findings.map((finding, index) => (
								<li key={index} className={finding.uncertain ? "uncertain" : finding.pass ? "pass" : "fail"} style={{ "--row-i": index } as CSSProperties}>
									<strong>
										{finding.uncertain ? "待复核" : finding.pass ? "通过" : "未通过"} · {GRAIL_CRITERIA[finding.criterion] ?? finding.criterion}
									</strong>
									{finding.uncertain ? <p>{finding.uncertain}</p> : finding.note && <p>{finding.note}</p>}
									{finding.witness && <p>第 {finding.witness.request} 条 · 预期 {finding.witness.expectation} · 观察到 {finding.witness.observed}</p>}
									<span className="cc-grail-cites">
										{finding.citations.map((cite, n) => (
											<code key={n}>{citationText(cite)}</code>
										))}
									</span>
								</li>
							))}
						</ul>
						{comparison.dropped > 0 && <small className="subtle-note">另有 {comparison.dropped} 条格式或引用无效的意见已丢弃。</small>}
					</section>
				)}
				{blind?.solution && (
					<AnimatedDetails summary="盲解要点 · 仅依据需求和改动前的仓库">
						<dl className="cc-grail-blind">
							<dt>根因</dt>
							<dd>{blind.solution.rootCause}</dd>
							<dt>修改位置</dt>
							<dd>{blind.solution.cutPoint}</dd>
							<dt>规模</dt>
							<dd>
								{blind.solution.sizeEstimate}
								{blind.solution.files.length > 0 && <>（{blind.solution.files.join("、")}）</>}
							</dd>
							{blind.solution.hardSpots.length > 0 && (
								<>
									<dt>难点</dt>
									<dd>{blind.solution.hardSpots.join("；")}</dd>
								</>
							)}
							{blind.solution.tests.length > 0 && (
								<>
									<dt>需要的测试</dt>
									<dd>{blind.solution.tests.join("；")}</dd>
								</>
							)}
						</dl>
					</AnimatedDetails>
				)}
				{distortion && distortion.hits.length > 0 && (
					<section>
						<h4>扭曲扫描命中</h4>
						<ul className="cc-grail-hits">
							{distortion.hits.map((hit, index) => (
								<li key={index}>
									<code>{citationText(hit)}</code> {hit.rule}{hit.review ? " · 待评审" : ""}
									<pre>{hit.text}</pre>
								</li>
							))}
						</ul>
					</section>
				)}
				{verdict.files.length > 0 && (
					<AnimatedDetails summary={`涉及 ${verdict.files.length} 个文件`}>
						<ul className="cc-grail-files">
							{verdict.files.map((file) => (
								<li key={file.path}>
									<code>{file.path}</code> {file.status}
								</li>
							))}
						</ul>
					</AnimatedDetails>
				)}
				<div className="dialog-actions">
					<button type="button" className="secondary-button" disabled={busy || !canRejudge} onClick={onRejudge}>
						重新鉴定
					</button>
					<button type="button" className="secondary-button" disabled={busy || !canSeal} onClick={onSeal} title="封存后的改动算下一个需求">
						{wording.seal}
					</button>
					<span />
					<button type="button" className="primary-button" onClick={close}>
						关闭
					</button>
				</div>
			</div>
		</Modal>
	);
}

/** Original rising-chalice reveal for 圣杯显灵. Decorative only: no pointer events, no focus. */
export function GrailReveal({ label }: { label: string }) {
	return (
		<div className="grail-reveal" aria-hidden="true">
			<div className="grail-reveal-light" />
			<svg className="grail-reveal-cup" viewBox="0 0 64 64" width="88" height="88" fill="none" stroke="currentColor" strokeWidth="2.2">
				<path d="M18 16C18 31 23 39 32 39C41 39 46 31 46 16Z" fill="currentColor" fillOpacity="0.18" strokeLinejoin="round" />
				<path d="M15 16H49" strokeLinecap="round" />
				<path d="M32 39V51M24 52H40" strokeLinecap="round" />
				<path className="grail-reveal-overflow" d="M22 16C26 11 38 11 42 16" strokeLinecap="round" />
			</svg>
			{[0, 1, 2, 3, 4, 5].map((n) => (
				<span key={n} className={`grail-reveal-spark s${n}`} />
			))}
			<span className="grail-reveal-label">{label}</span>
		</div>
	);
}
