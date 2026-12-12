import { useEffect, useState } from "react";
import type { RetryWait } from "../shared.ts";

export function RetryBanner({ wait, onCancel }: { wait: RetryWait; onCancel: () => Promise<void> }) {
	const [left, setLeft] = useState(() => Math.ceil((wait.until - Date.now()) / 1000));
	const [pending, setPending] = useState(false);
	useEffect(() => {
		const timer = window.setInterval(() => {
			const seconds = Math.ceil((wait.until - Date.now()) / 1000);
			setLeft(seconds);
			if (seconds <= 0) window.clearInterval(timer);
		}, 250);
		return () => window.clearInterval(timer);
	}, [wait.until]);
	return (
		<div className="cl-banner cc-retry-banner">
			<span title={wait.reason}>
				<strong>自动重试 {wait.attempt}/{wait.maxAttempts}</strong>
				<span role="timer">{left > 0 ? ` · ${left} 秒后重试` : " · 正在重试"}</span>
				{wait.reason && ` · ${wait.reason}`}
			</span>
			{left > 0 && <button type="button" className="cc-mini-btn" disabled={pending}
				onClick={() => {
					setPending(true);
					void onCancel().finally(() => setPending(false));
				}}>
				{pending ? "取消中…" : "取消重试"}
			</button>}
		</div>
	);
}
