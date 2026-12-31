import type { RetryWait } from "../shared.ts";

// Reconstruct the same arc after reload, without treating a late mount as the start.
export function retryTick(wait: Pick<RetryWait, "until" | "delayMs">, now: number) {
	const ms = Number.isFinite(wait.until) ? Math.max(0, wait.until - now) : 0;
	const seconds = Math.ceil(ms / 1000);
	const duration = wait.delayMs;
	const fraction = ms && duration && Number.isFinite(duration) && duration > 0 ? Math.min(1, ms / duration) : undefined;
	return { seconds, fraction, next: ms ? ms - (seconds - 1) * 1000 : undefined };
}
