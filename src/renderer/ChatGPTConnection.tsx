import { Modal } from "../prototype/ui.tsx";
import { ManagePlanUsage } from "./SubscriptionUsage.tsx";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { subscriptionWindow, subscriptionWindowOptions, withWindowPreference, type SubscriptionModel, type SubscriptionTransport, type SubscriptionStatus } from "../chatgpt-types.ts";
import { SelectPopover } from "./SelectPopover.tsx";
import { ListenerGridBar, RedCoastSignalMotif } from "./three-body-motifs.tsx";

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

export function ChatGPTConnection({ connected, active, current, savedModels, actions, blocked, save }: {
	connected: boolean;
	active: SubscriptionTransport;
	current?: string;
	blocked?: string;
	savedModels?: SubscriptionModel[];
	actions: HTMLDivElement | null;
	save: (id: string | null, window?: number | null, transport?: SubscriptionTransport) => void;
}) {
	const [transport, setTransport] = useState<SubscriptionTransport>(connected ? active : "direct");
	const direct = transport === "direct";
	const loggingIn = useRef(false);
	const [welcome, setWelcome] = useState(false);
	const welcomeKey = "pi.siwc.welcome.v1";
	const dismiss = () => {
		setWelcome(false);
		try { localStorage.setItem(welcomeKey, "seen"); } catch { /* UI preference only */ }
	};
	const [choice, setChoice] = useState<number>();
	const [status, setStatus] = useState<SubscriptionStatus>();
	const [profile, setProfile] = useState<string>();
	const [model, setModel] = useState(current ?? "");
	const [loading, setLoading] = useState<"login" | "check">();
	const sequence = useRef(0);
	async function refresh(login = false, force = true) {
		const request = ++sequence.current;
		loggingIn.current = login;
		setLoading(login ? "login" : "check");
		const next = await window.pi.chatgptStatus(login, force, transport, login && direct ? profile : undefined).catch((): SubscriptionStatus => ({ state: "unavailable", models: [] }));
		if (request !== sequence.current) return;
		loggingIn.current = false;
		setStatus(next);
		if (direct && next.state === "ready") {
			try { setWelcome(localStorage.getItem(welcomeKey) !== "seen"); } catch { setWelcome(true); }
		}
		setProfile(next.profiles?.[0]?.id);
		setChoice(undefined);
		setModel(previous => next.models.some(m => m.id === previous) ? previous : next.preferred ?? "");
		setLoading(undefined);
	}
	useEffect(() => {
		void refresh(false, false);
		return () => {
			sequence.current++;
			if (loggingIn.current) void window.pi.cancelChatgptLogin();
		};
	}, [transport]);
	const ready = status?.state === "ready";
	const offer = status?.models.find(m => m.id === model);
	const saved = connected && active === transport ? savedModels?.find(m => m.id === model)?.windowOverride : undefined;
	const selected = offer && withWindowPreference(offer, choice ?? saved);
	const windows = offer ? subscriptionWindowOptions(offer) : [];
	const nominal = selected?.windowOverride ?? selected?.contextWindow;
	return <div className="cc-subscription">
		{welcome && <Modal title="已授权 Pi 使用 ChatGPT 套餐" close={dismiss}>
			<div className="simple-dialog cc-confirmation">
				<p>应用订阅模型后，使用它的请求会消耗你的 ChatGPT 套餐额度。你可以在 ChatGPT 中管理 Pi 的用量限制。</p>
				<div className="dialog-actions"><ManagePlanUsage />
					<button type="button" className="primary-button" data-autofocus onClick={dismiss}>知道了</button>
				</div>
			</div>
		</Modal>}
		<div className="cc-sub-row">
			<strong>{direct ? "Pi 独立授权" : "本机 Codex · 兼容模式"}</strong>
			<button type="button" className="cc-mini-btn" disabled={!!loading || !!blocked}
				onClick={() => { setStatus(undefined); setTransport(direct ? "codex" : "direct"); }}>
				{direct ? "改用本机 Codex" : "改用独立授权"}
			</button>
		</div>
		<div className="live-settings-intro">
			<p className="subtle-note">{direct ? "在浏览器中授权 Pi 使用 ChatGPT 套餐。无需 API Key，不影响 Codex 登录。"
				: "沿用本机 Codex 登录。订阅失败时不会自动切换到计费 API。"}</p>
			<ListenerGridBar scopeText={direct ? "授权边界：独立 OAuth 令牌仅由主进程保管，渲染端与模型均不可读，可随时撤销" : "授权边界：复用本机 Codex CLI 会话并强制只读隔离，不改写其他应用登录态"} />
		</div>
		<div className="cc-sub-account">
			<div className="cc-sub-row">
				<span className="cc-tb-redcoast-wrap">
					<RedCoastSignalMotif state={loading ? "transmitting" : ready ? "received" : status?.state === "unavailable" ? "lost" : "idle"} />
					<span role="status">{loading === "login" ? "请在浏览器中完成授权…" : loading ? "正在检查连接…" :
						direct ? ready ? "已授权" + (status.label ? " · " + status.label : "") : status?.state === "unavailable" ? "无法连接 ChatGPT" : "等待授权"
						: status && notices[status.state]}</span>
				</span>
				{direct && (ready || status?.pendingGrant) && (!connected || active !== "direct") &&
					<button type="button" className="cc-mini-btn" disabled={!!blocked || !!loading} onClick={() => save(null, undefined, "direct")}>撤销未应用的授权</button>}
				{connected && active === transport &&
					<button type="button" className="cc-mini-btn" disabled={!!blocked || !!loading} onClick={() => save(null, undefined, active)}>断开订阅</button>}
				{loading === "login" ? <button type="button" className="cc-mini-btn" onClick={() => void window.pi.cancelChatgptLogin()}>取消登录</button>
					: <button type="button" className="cc-mini-btn" disabled={!!loading} onClick={() => void refresh()}>刷新状态</button>}
			</div>
			{status?.notice && <p className="subtle-note" role="alert">{status.notice}</p>}
			{direct && !ready && !!status?.profiles?.length && !(connected && active === "direct") &&
				<SelectPopover field direction="down" ariaLabel="ChatGPT 账户" value={profile ?? ""} disabled={!!loading}
					options={[...status.profiles.map(a => ({ value: a.id, label: a.label })), { value: "new", label: "使用其他账户" }]}
					onChange={setProfile} />}
			{!ready && (direct || status?.state === "apiKey" || status?.state === "login") &&
				<button type="button" data-oai-siwc-button={direct ? "" : undefined} className="secondary-button" disabled={!!loading || !!blocked} onClick={() => void refresh(true)}>
					{direct ? "使用 ChatGPT 登录" : "登录 ChatGPT"}
				</button>}
			{ready && (status.limits?.length ? status.limits.map(({ remaining, minutes, resetsAt, bucket }, i) =>
				<div className="cc-sub-usage" key={i}>
					<div className="cc-sub-row">
						<strong>{bucket && bucket + " · "}{windowName(minutes)}剩余 {remaining}%</strong>
						{resetsAt && <span className="subtle-note">{new Date(resetsAt).toLocaleString("zh-CN", {
							month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
						})} 重置</span>}
					</div>
					<progress aria-label={windowName(minutes) + "剩余额度"} value={remaining} max={100} />
				</div>) : <p className="subtle-note">{direct ? <>可单独设置 Pi 的套餐限额。<ManagePlanUsage /></> : "Codex 暂未返回剩余额度。"}</p>)}
		</div>
		{ready && <div className="field-label">订阅模型
			<SelectPopover field direction="down" ariaLabel="订阅模型" value={model} disabled={!!loading}
				options={status.models.map(m => ({ value: m.id, label: m.displayName || m.id, hint: m.id === current ? "当前默认" : undefined }))}
				onChange={id => { setModel(id); setChoice(undefined); }} />
			{windows.length > 1 && <div className="pi-window-controls">
				<div className="cc-sub-row">
					<span>上下文窗口</span>
					<strong aria-live="polite">{direct ? "Pi 上下文预算" : "可用上下文"} {subscriptionWindow(selected).toLocaleString("en-US")} Token</strong>
				</div>
				<div className="pi-window-options" role="group" aria-label="上下文窗口">
					{windows.map(n => <button key={n} type="button" aria-pressed={n === nominal}
						disabled={!!loading || !!blocked} onClick={() => setChoice(n)}>
						{n / 1000}K{n === offer?.contextWindow ? " · 默认" : ""}
					</button>)}
				</div>
			</div>}
			<div className="pi-window-summary" aria-live="polite">
				{windows.length <= 1 && <strong>{direct ? "Pi 上下文预算" : "可用上下文"} {subscriptionWindow(selected).toLocaleString("en-US")} Token</strong>}
				{selected?.contextWindow
					? <span>{selected.contextSource === "cache" ? "Codex 本机目录" : "模型目录"} · 窗口 {nominal?.toLocaleString("en-US")}
						{selected.effectiveContextWindowPercent ? " · 可用 " + selected.effectiveContextWindowPercent + "%" : ""}
						{selected.windowOverride && selected.windowOverride > selected.contextWindow ? " · 长上下文可能消耗更多额度" : ""}</span>
					: <span>未获取模型容量，暂用保守估值。可刷新状态后重新应用。</span>}
			</div>
			<p className="subtle-note">{connected && active === "direct" && !direct ? "保存将断开 Pi 的独立授权，切换到本机 Codex。" : "应用后将切换当前会话和新会话的模型。"}</p>
		</div>}
		{!direct && status?.blocked && <p className="live-error" role="alert">当前账号暂时无法使用普通订阅额度。</p>}
		{blocked && <p className="subtle-note" role="status">{blocked}</p>}
		{actions && ready && createPortal(
			<button type="button" data-save-subscription className="primary-button" disabled={!!loading || !!blocked || !model || status.blocked}
				onClick={() => save(model, selected?.windowOverride ?? null, transport)}>{connected ? "设为默认并使用" : "连接并使用"}</button>, actions)}
	</div>;
}
