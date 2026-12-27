import { useEffect, useRef, useState } from "react";
import { subscriptionWindow, type SubscriptionStatus } from "../chatgpt-types.ts";
import { SelectPopover } from "./SelectPopover.tsx";

const notices = {
	missing: "未找到 Codex CLI。请先安装 Codex CLI，再刷新状态。",
	disabled: "本机的 Codex 执行器已停用。请先启用它，再刷新状态。",
	login: "登录 ChatGPT 后即可查看订阅可用的模型。",
	apiKey: "Codex 目前使用 API Key。继续登录会切换本机 Codex 的登录方式，影响其他使用它的应用。",
	incompatible: "当前 Codex CLI 版本不支持隔离执行，请升级后刷新。",
	unavailable: "未能读取订阅信息。请检查网络和 Codex 登录状态后重试。",
	ready: "已登录 ChatGPT · 额度缓存 5 分钟",
};

function windowName(minutes?: number) {
	if (!minutes) return "用量窗口";
	if (minutes === 10080) return "每周";
	if (minutes % 1440 === 0) return minutes / 1440 + " 天";
	if (minutes % 60 === 0) return minutes / 60 + " 小时";
	return minutes + " 分钟";
}

export function ChatGPTConnection({ connected, current, blocked, save }: {
	connected: boolean;
	current?: string;
	blocked?: string;
	save: (id: string | null) => void;
}) {
	const [status, setStatus] = useState<SubscriptionStatus>();
	const [model, setModel] = useState(current ?? "");
	const [loading, setLoading] = useState<"login" | "check">();
	const sequence = useRef(0);
	async function refresh(login = false, force = true) {
		const request = ++sequence.current;
		setLoading(login ? "login" : "check");
		const next = await window.pi.chatgptStatus(login, force).catch((): SubscriptionStatus => ({ state: "unavailable", models: [] }));
		if (request !== sequence.current) return;
		setStatus(next);
		setModel(previous => next.models.some(m => m.id === previous) ? previous : next.preferred ?? "");
		setLoading(undefined);
	}
	useEffect(() => {
		void refresh(false, false);
		return () => { sequence.current++; };
	}, []);
	const ready = status?.state === "ready";
	const selected = status?.models.find(m => m.id === model);
	return <div className="cc-subscription">
		<div className="live-settings-intro">
			<h3>用 ChatGPT 订阅对话</h3>
			<p className="subtle-note">通过本机 Codex CLI 使用文本和 Pi 工具。请求失败时不会自动切换到计费 API。</p>
		</div>
		<div className="cc-sub-account">
			<div className="cc-sub-row">
				<span role="status">{loading === "login" ? "请在浏览器中完成登录…" : loading ? "正在读取本机登录状态…" : status && notices[status.state]}</span>
				<button type="button" className="cc-mini-btn" disabled={!!loading} onClick={() => void refresh()}>刷新状态</button>
			</div>
			{(status?.state === "apiKey" || status?.state === "login") &&
				<button type="button" className="secondary-button" disabled={!!loading} onClick={() => void refresh(true)}>登录 ChatGPT</button>}
			{ready && (status.limits?.length ? status.limits.map(({ remaining, minutes, resetsAt }, i) =>
				<div className="cc-sub-usage" key={i}>
					<div className="cc-sub-row">
						<strong>{windowName(minutes)}剩余 {remaining}%</strong>
						{resetsAt && <span className="subtle-note">{new Date(resetsAt).toLocaleString("zh-CN", {
							month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
						})} 重置</span>}
					</div>
					<progress aria-label={windowName(minutes) + "剩余额度"} value={remaining} max={100} />
				</div>) : <p className="subtle-note">Codex 暂未返回剩余额度。</p>)}
		</div>
		{ready && <div className="field-label">订阅模型
			<SelectPopover field direction="down" ariaLabel="订阅模型" value={model} disabled={!!loading}
				options={status.models.map(m => ({ value: m.id, label: m.id, hint: m.id === current ? "当前默认" : undefined }))}
				onChange={setModel} />
			<div className="pi-window-summary" aria-live="polite">
				<strong>可用上下文 {subscriptionWindow(selected).toLocaleString("en-US")} Token</strong>
				{selected?.contextWindow
					? <span>{selected.contextSource === "cache" ? "Codex 本机目录" : "模型目录"} · 默认 {selected.contextWindow.toLocaleString("en-US")}
						{selected.effectiveContextWindowPercent ? " · 可用 " + selected.effectiveContextWindowPercent + "%" : ""}
						{selected.maxContextWindow && selected.maxContextWindow > selected.contextWindow
							? " · 可选上限 " + selected.maxContextWindow.toLocaleString("en-US") + "（未启用）" : ""}</span>
					: <span>未获取模型容量，暂用保守估值。可刷新状态后重新应用。</span>}
			</div>
			<p className="subtle-note">将用于当前普通会话和新会话。独立配置的子 Agent、评审和 Multi 仍按各自的模型计费。</p>
		</div>}
		{status?.blocked && <p className="live-error" role="alert">当前账号暂时无法使用普通订阅额度。</p>}
		{blocked && <p className="subtle-note" role="status">{blocked}</p>}
		<div className="cc-sub-row">
			{connected && <button type="button" className="secondary-button" disabled={!!blocked} onClick={() => save(null)}>断开订阅</button>}
			{ready && <button type="button" className="primary-button" disabled={!!loading || !!blocked || !model || status.blocked}
				onClick={() => save(model)}>{connected ? "设为默认并使用" : "连接并使用"}</button>}
		</div>
	</div>;
}
