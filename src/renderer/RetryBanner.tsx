import { useEffect, useState } from "react";
import type { RetryWait } from "../shared.ts";
import { AnimatedNumber } from "./AnimatedNumber.tsx";
import { retryTick } from "./retry-tick.ts";
import { PendulumBeatMotif } from "./three-body-motifs.tsx";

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
			<span className="cc-retry-lead">
				{fraction !== undefined && (
					<>
						<PendulumBeatMotif seconds={seconds} active={seconds > 0} />
						<svg className="cc-retry-orbit" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none">
							<circle cx="12" cy="12" r="9.5" stroke="currentColor" opacity=".2" />
							<path d="M12 5v2m0 10v2M5 12h2m10 0h2" stroke="currentColor" opacity=".6" />
							<circle cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="1.6"
								transform="rotate(-90 12 12)" pathLength="1" strokeDasharray={`${fraction} 1`} />
							<circle className="cc-retry-tip" cx="12" cy="2.5" r="2.2" fill="currentColor"
								transform={`rotate(${360 * fraction} 12 12)`} />
							<path key={seconds} className="cc-retry-star" fill="currentColor" d="M12 8l1.1 2.9L16 12l-2.9 1.1L12 16l-1.1-2.9L8 12l2.9-1.1Z" />
						</svg>
					</>
				)}
				<span title={wait.reason}>
					<strong>自动重试 {wait.attempt}/{wait.maxAttempts}</strong>
					<span role="timer">{seconds > 0 ? <> · <AnimatedNumber value={seconds} /> 秒后重试</> : " · 正在重试"}</span>
					{wait.reason && ` · ${wait.reason}`}
				</span>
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
