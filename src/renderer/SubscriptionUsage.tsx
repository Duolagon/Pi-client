import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Gauge } from "lucide-react";
import { CHATGPT_PROVIDER, type SubscriptionStatus } from "../chatgpt-types.ts";
import { subscriptionSummary, type SubscriptionSummary } from "../model-budget.ts";
import { subscriptionAmount as amount, subscriptionTokens } from "./subscription-labels.ts";
import { sessionDollars } from "../session-usage.ts";
import type { Snapshot, UsageStatsReport } from "../shared.ts";
import type { UsageScope } from "../subscription-pricing.ts";
import "./subscription-usage.css";

export function ManagePlanUsage() {
	return <a className="pi-manage-plan" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">管理用量</a>;
}

export function useSubscriptionAccount(snapshot: Snapshot | null | undefined, open: boolean) {
	const enabled = snapshot?.settings.chatgpt?.enabled === true;
	const transport = snapshot?.settings.chatgpt?.transport ?? "codex";
	const visible = enabled && (snapshot?.state?.model?.provider === CHATGPT_PROVIDER || open);
	const cached = snapshot?.subscriptionAccount;
	const [local, setLocal] = useState<SubscriptionStatus>();
	const [loading, setLoading] = useState(false);
	const sequence = useRef(0);
	const refresh = useCallback(async (force: boolean) => {
		if (!enabled) return;
		const request = ++sequence.current;
		setLoading(true);
		const result = await window.pi.chatgptStatus(false, force).catch((): SubscriptionStatus =>
			({ state: "unavailable", models: [], checkedAt: Date.now() }));
		if (sequence.current === request) {
			setLocal(result);
			setLoading(false);
		}
	}, [enabled]);
	useEffect(() => {
		setLocal(undefined); setLoading(false); sequence.current++;
	}, [enabled, transport]);
	useEffect(() => {
		// Open the surface on demand. Never poll or re-query on token or tool updates.
		if (visible && (!cached?.checkedAt || Date.now() - cached.checkedAt >= 300000)) void refresh(false);
	}, [open, visible, refresh, transport]);
	const status = !enabled ? undefined : (cached?.checkedAt ?? 0) >= (local?.checkedAt ?? 0) ? cached ?? local : local;
	return { status, loading, refresh };
}
export type AccountView = ReturnType<typeof useSubscriptionAccount>;

function quotaName(minutes?: number) {
	if (minutes === 10080) return "周额度";
	if (!minutes) return "账号额度";
	if (minutes % 1440 === 0) return minutes / 1440 + " 天额度";
	return minutes % 60 === 0 ? minutes / 60 + " 小时额度" : minutes + " 分钟额度";
}
const noTokens: SubscriptionSummary = { tokens: 0, equivalent: 0, unpriced: 0 };
function quotaLabel({ status, loading }: AccountView) {
	if (loading) return "正在读取额度…";
	if (status?.blocked) return "额度暂不可用";
	if (status?.state === "login" || status?.state === "apiKey") return "需要重新登录";
	if (status?.transport === "direct") return status.state === "ready" ? "Pi 订阅用量" : "授权待检查";
	const first = status?.limits?.[0];
	const w = status?.limits?.find(item => item.bucket === first?.bucket && item.minutes === 10080) ?? first;
	return w ? (w.bucket ? w.bucket + " · " : "") + quotaName(w.minutes) + "剩余 " + w.remaining + "%" : "暂无额度数据";
}

export function SubscriptionStrip({ snapshot, account, open }: { snapshot: Snapshot; account: AccountView; open: () => void }) {
	const model = snapshot.state?.model;
	if (!snapshot.settings.chatgpt?.enabled || model?.provider !== CHATGPT_PROVIDER) return null;
	const row = subscriptionSummary(snapshot.modelUsage, snapshot.messages) ?? noTokens;
	return <button type="button" aria-label="查看订阅用量" className="pi-sub-strip" onClick={open}
		title={"本会话订阅用量 · " + subscriptionTokens(row, "full") + " · API 等值 " + amount(row)}>
		<span className="pi-sub-account"><Gauge size={15} aria-hidden />{quotaLabel(account)}<ChevronRight size={13} aria-hidden /></span>
		<span className="pi-sub-local"><span>本会话 {subscriptionTokens(row, "compact")}</span><span>API 等值 {amount(row, true)}</span></span>
	</button>;
}

export function SubscriptionDashboard({ snapshot, account, report, fees }: {
	snapshot: Snapshot; account: AccountView; report?: UsageStatsReport | null; fees: number;
}) {
	const { status } = account;
	const scope = subscriptionSummary(snapshot.modelUsage, snapshot.messages) ?? noTokens;
	const rows: [string, UsageScope | undefined][] = [
		["本次任务", snapshot.latestTaskUsage],
		["当前会话", { ...scope, fees }],
		["今天", report?.calendar?.today],
		["本周", report?.calendar?.week],
		["本月", report?.calendar?.month],
	];
	const time = (ts: number) => new Date(ts).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
	const meters = snapshot.modelUsage?.filter(m => m.provider === CHATGPT_PROVIDER) ?? [];
	const sum = (field: "input" | "cacheRead" | "cacheWrite" | "output") => meters.reduce((n, m) => n + m[field], 0);
	const input = sum("input"), cached = sum("cacheRead"), written = sum("cacheWrite");
	return <section className="pi-sub-dashboard" aria-label="ChatGPT 订阅明细">
		<div className="pi-sub-quota">
			<div className="cc-sub-row"><strong>{status?.transport === "direct" ? "Pi 独立授权" : "ChatGPT 账号额度"}</strong>
				{status?.checkedAt && <small>{time(status.checkedAt)} 更新</small>}</div>
			{status?.limits?.length ? status.limits.map((w, i) => <div className="cc-sub-usage" key={i}>
				<div className="cc-sub-row">
					<span>{w.bucket && w.bucket + " · "}{quotaName(w.minutes)}已用 {100 - w.remaining}% · 剩余 <b>{w.remaining}%</b></span>
					{w.resetsAt && <small>{time(w.resetsAt)} 重置</small>}
				</div>
				<progress value={w.remaining} max={100} aria-label={quotaName(w.minutes) + "剩余"} />
			</div>) : <span>{snapshot.settings.chatgpt?.enabled ? quotaLabel(account) : "订阅已断开"}</span>}
			{status?.transport === "direct" && <div><ManagePlanUsage /></div>}
			{status?.blocked && <span role="alert">{status.notice ?? "当前账号暂时无法使用普通订阅额度。"}</span>}
			<small>{status?.transport === "direct" ? "套餐限额和账户剩余量请在 ChatGPT 用量设置中查看。下方仅统计 Pi 的已确认用量。" : "百分比包含其他客户端的使用量，无法按会话精确分摊。"}</small>
		</div>
		<div className="pi-sub-summary">
			<div><small>本会话订阅 Token</small><strong>{subscriptionTokens(scope)}</strong></div>
			<div><small>API 等值 · 非扣费</small><strong>{amount(scope)}</strong></div>
			<div><small>会话计费估算</small><strong>{sessionDollars(fees)}</strong></div>
		</div>
		{(!scope.unconfirmed || scope.tokens > 0) && <small>未缓存输入 {input.toLocaleString()}　缓存读取 {cached.toLocaleString()}{written > 0 && "　缓存写入 " + written.toLocaleString()}　输出 {sum("output").toLocaleString()}
			{input + cached + written > 0 && <span title="缓存读取占全部输入 Token 的比例">　缓存命中率 {(cached / (input + cached + written) * 100).toFixed(1)}%</span>}
		</small>}
		{rows.some(([, row]) => row?.unconfirmed) && <small>部分请求用量未确认，可能已消耗订阅额度。这里只统计已确认的用量。</small>}
		{scope.estimated && <small>旧会话缺少分次记录，部分金额按基础档估算。</small>}
		<div className="pi-sub-scopes"><table aria-label="按范围统计订阅用量">
			<thead><tr><th>统计范围</th><th>订阅 Token</th><th>API 等值</th><th>计费估算</th></tr></thead>
			<tbody>{rows.map(([label, row]) => <tr key={label}>
				<th scope="row">{label}</th><td>{row ? subscriptionTokens(row) : "—"}</td>
				<td>{row ? amount(row) : "—"}</td><td>{row ? sessionDollars(row.fees) : "—"}</td>
			</tr>)}</tbody>
		</table></div>
		<small>本次任务只统计最后一条用户消息后的主模型调用。日、周、月汇总本机所有会话，本周从周一开始。各行范围重叠，请勿相加。</small>
		<small>API 等值按当前报价计算，不计入费用。{rows.some(([, row]) => row?.unpriced) && "缺少报价的 Token 未折算，可在「预算与通知」填写单价。"}</small>
		{(!!report?.skipped || !!report?.reviewCosts?.skipped) && <small role="alert">部分本地记录无法读取，统计可能不完整。</small>}
	</section>;
}
