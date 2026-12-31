import { useEffect, useState } from "react";
import type { RetryWait } from "../shared.ts";
import { retryTick } from "./retry-tick.ts";

export function RetryBanner({ wait, onCancel }: { wait: RetryWait; onCancel: () => Promise<void> }) {
	const [now, setNow] = useState(Date.now);
	const [pending, setPending] = useState(false);
	const { seconds, fraction } = retryTick(wait, now);
	useEffect(() => {
		let timer: number | undefined;
		function tick() {
			window.clearTimeout(timer);
			if (document.hidden) return;
			const current = Date.now();
			setNow(current);
			const { next } = retryTick(wait, current);
			if (next !== undefined) timer = window.setTimeout(tick, next);
		}
		tick();
		document.addEventListener("visibilitychange", tick);
		return () => {
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", tick);
		};
	}, [wait.until, wait.delayMs]);
	return (
		<div className="cl-banner cc-retry-banner">
			{fraction !== undefined && (
				<svg className="cc-retry-orbit" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
					<circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" opacity=".22" />
					<circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.7"
						transform="rotate(-90 10 10)" pathLength="1" strokeDasharray={`${fraction} 1`} />
					<circle cx="10" cy="10" r="1.7" fill="currentColor" />
				</svg>
			)}
			<span title={wait.reason}>
				<strong>自动重试 {wait.attempt}/{wait.maxAttempts}</strong>
				<span role="timer">{seconds > 0 ? ` · ${seconds} 秒后重试` : " · 正在重试"}</span>
				{wait.reason && ` · ${wait.reason}`}
			</span>
			{seconds > 0 && <button type="button" className="cc-mini-btn" disabled={pending}
				onClick={() => {
					setPending(true);
					void onCancel().finally(() => setPending(false));
				}}>
				{pending ? "取消中…" : "取消重试"}
			</button>}
		</div>
	);
}
