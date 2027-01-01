import { subscriptionLabel } from "./subscription-labels.ts";
import { SubscriptionDashboard, type AccountView } from "./SubscriptionUsage.tsx";
import { CHATGPT_PROVIDER } from "../chatgpt-types.ts";
import { useEffect, useState, type CSSProperties } from "react";
import { RefreshCw } from "lucide-react";
import { Modal } from "../prototype/ui.tsx";
import type { Snapshot, UsageBucket, UsageStatsReport } from "../shared.ts";
import { EraStabilityCurve } from "./three-body-motifs.tsx";

function tokens(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
	if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
	return String(value);
}

function recordedTokens(row: Omit<UsageBucket, "key">, ...values: number[]) {
	return row.unconfirmed && !row.tokens ? "—" : values.map(tokens).join(" / ");
}

function missingReceipt(row: UsageBucket) {
	return row.unconfirmed && !row.tokens && !row.cost;
}

function cost(value: number): string {
	return `$${value.toFixed(value >= 100 ? 2 : value > 0 && value < 0.001 ? 6 : 4)}`;
}

function UsageTable({ rows, label, bar }: { rows: UsageBucket[]; label: string; bar?: boolean }) {
	// The bar shows cost when any row has a price, else total tokens.
	const byCost = rows.some((row) => row.cost > 0);
	const max = Math.max(1e-9, ...rows.map((row) => (byCost ? row.cost : row.tokens)));
	return (
		<table className="cc-usage-table">
			<thead>
				<tr>
					<th scope="col">{label}</th>
					<th scope="col">输入</th>
					<th scope="col">输出</th>
					<th scope="col">缓存读/写</th>
					<th scope="col">费用</th>
					{bar && <th scope="col" aria-label={byCost ? "费用占比" : "Token 占比"} />}
				</tr>
			</thead>
			<tbody>
				{rows.map((row, idx) => (
					<tr key={row.key} style={{ "--row-i": idx } as CSSProperties}>
						<th scope="row" className="cc-usage-key" title={`${row.key} · ${row.messages} 条回复`}>
							{row.key}
						</th>
						<td>{recordedTokens(row, row.input)}</td>
						<td>{recordedTokens(row, row.output)}</td>
						<td>
							{recordedTokens(row, row.cacheRead, row.cacheWrite)}
						</td>
						<td>{missingReceipt(row) ? "—" : row.key.startsWith(CHATGPT_PROVIDER + "/")
							? row.equivalent === undefined ? "暂无报价" : "折算 " + cost(row.equivalent)
							: cost(row.cost)}</td>
						{bar && (
							<td className="cc-usage-bar-cell">
								<span
									className="cc-usage-bar"
									style={{ width: `${missingReceipt(row) ? 0 : Math.max(2, ((byCost ? row.cost : row.tokens) / max) * 100)}%` }}
								/>
							</td>
						)}
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** /stats: token usage and cost by day and model across all local sessions. */
export function UsageStatsDialog({ close, snapshot, account, fees }: {
	close: () => void; snapshot: Snapshot; account: AccountView; fees: number;
}) {
	const hasSubscription = !!snapshot.settings.chatgpt?.enabled || !!snapshot.modelUsage?.some(row => row.provider === CHATGPT_PROVIDER);
	const [subscription, setSubscription] = useState(hasSubscription && snapshot.state?.model?.provider === CHATGPT_PROVIDER);
	const [report, setReport] = useState<UsageStatsReport | null>(null);
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(true);
	const run = () => {
		setLoading(true);
		setError("");
		window.pi
			.usageStats({ days: 30 })
			.then(setReport)
			.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
			.finally(() => setLoading(false));
	};
	useEffect(run, []);
	const totals = report?.totals;
	return (
		<Modal title="用量统计" close={close} wide>
			<div className="simple-dialog cc-usage">
				{hasSubscription && <div className="cc-connection-switch" role="group" aria-label="用量视图">
					<button type="button" aria-pressed={subscription} onClick={() => setSubscription(true)}>订阅用量</button>
					<button type="button" aria-pressed={!subscription} onClick={() => setSubscription(false)}>全部用量 · 30 天</button>
				</div>}
				<div className="pi-usage-scroll" key={subscription ? "sub" : "all"}>
				{subscription && <SubscriptionDashboard snapshot={snapshot} report={report} fees={fees} account={account} />}
				{!subscription && <p className="subtle-note">
					近 30 天的本地记录，含子 Agent、压缩、分支摘要及已保存的核验和鉴定。美元费用按模型报价估算，缺少报价或用量的部分未计入。
				</p>}
				{loading && !report && <p className="subtle-note cc-shimmer-text">正在统计…</p>}
				{error && (
					<div className="live-error" role="alert">
						{error}
					</div>
				)}
				{!subscription && report && totals && (
					<>
						<dl className="cc-usage-totals">
							<div>
								<dt>{totals.unconfirmed ? "已确认 Token" : "总 Token"}</dt>
								<dd>{recordedTokens(totals, totals.tokens)}</dd>
							</div>
							<div>
								<dt>输入 / 输出</dt>
								<dd>
									{recordedTokens(totals, totals.input, totals.output)}
								</dd>
							</div>
							<div>
								<dt>缓存读 / 写</dt>
								<dd>
									{recordedTokens(totals, totals.cacheRead, totals.cacheWrite)}
								</dd>
							</div>
							<div>
								<dt>已记录费用</dt>
								<dd>{cost(totals.cost)}</dd>
							</div>
							<div>
								<dt>模型回复</dt>
								<dd>{totals.messages}</dd>
							</div>
						</dl>
						{snapshot.recentRequests && snapshot.recentRequests.length >= 2 && (
							<EraStabilityCurve latenciesMs={snapshot.recentRequests.map((s) => s.firstDeltaMs ?? s.elapsedMs)} />
						)}
						{report.subscription && <div className="cc-model-usage">
							<strong>ChatGPT 订阅 · {subscriptionLabel(report.subscription)}</strong>
							<small>{report.subscription.unconfirmed && "部分请求用量未确认。"}按当前报价估算，不计入已记录费用。{report.subscription.unpriced > 0 &&
								report.subscription.unpriced.toLocaleString() + " Token 缺少报价，未折算。"}</small>
						</div>}
						{report.reviewCosts && (report.reviewCosts.werewolf > 0 || report.reviewCosts.grail > 0) && (
							<p className="subtle-note">
								总费用中，狼人核验 {cost(report.reviewCosts.werewolf)} · 圣杯鉴定 {cost(report.reviewCosts.grail)}
								{report.reviewCosts.legacy > 0 && `。其中 ${report.reviewCosts.legacy} 份历史报告仅记录了金额。`}
							</p>
						)}
						{report.auxiliaryCosts && (report.auxiliaryCosts.btw > 0 || report.auxiliaryCosts.commit > 0) && (
							<p className="subtle-note">总费用中，侧问 {cost(report.auxiliaryCosts.btw)} · 提交说明 {cost(report.auxiliaryCosts.commit)}</p>
						)}
						{Boolean(report.reviewCosts?.skipped) && <p className="subtle-note">部分评审或辅助请求记录无法读取，费用可能不完整。</p>}
						{report.skipped > 0 && <p className="subtle-note">有 {report.skipped} 个会话文件无法读取，已跳过。</p>}
						{report.days.length === 0 ? (
							<p className="subtle-note">近 30 天没有用量记录。</p>
						) : (
							<>
								<h3 className="cc-usage-heading">按日（自 {report.since} 起）</h3>
								<UsageTable rows={report.days} label="日期" bar />
								<h3 className="cc-usage-heading">按模型</h3>
								<UsageTable rows={report.models} label="模型" bar />
							</>
						)}
					</>
				)}
				</div>
				<div className="dialog-actions">
					<button type="button" className="secondary-button" disabled={loading || account.loading} onClick={() => {
						run();
						if (subscription) void account.refresh(true);
					}}>
						<RefreshCw size={14} className={loading ? "cc-spin" : undefined} aria-hidden="true" /> {loading || account.loading ? "正在统计…" : subscription ? "刷新额度和用量" : "刷新"}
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
