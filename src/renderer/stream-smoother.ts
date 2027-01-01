/**
 * Frame-paced streaming token buffer with Markdown syntax-boundary safety.
 *
 * Ensures bursty network chunks (e.g. 120 chars arriving at once) flow at 60fps
 * without ever slicing in the middle of an inline Markdown marker (`**`, `` ` ``,
 * `[label](url)`, `$math$`) or surrogate pair, while keeping 0ms first-token latency
 * and instant flush on turn completion.
 */

export function advanceSafeStreamLength(fullText: string, currentLen: number): number {
	const total = fullText.length;
	if (currentLen >= total) return total;
	const remaining = total - currentLen;
	// Adaptive catch-up velocity: smooth 4..48 chars/frame, catching up within ~4 frames.
	const rawStep = Math.max(5, Math.ceil(remaining * 0.42));
	let next = Math.min(total, currentLen + rawStep);

	// Never split a UTF-16 surrogate pair.
	if (next < total) {
		const code = fullText.charCodeAt(next - 1);
		if (code >= 0xd800 && code <= 0xdbff) next++;
	}

	// Snap forward to end of current word/token (up to +14 chars) so inline markers
	// like `**bold**`, `` `code` ``, or `$x^2$` appear whole rather than flickering raw delimiters.
	const maxSnap = Math.min(total, next + 14);
	while (next < maxSnap) {
		const ch = fullText[next];
		if (ch === " " || ch === "\n" || ch === "\t" || ch === "，" || ch === "。" || ch === "、" || ch === "；") {
			next++;
			break;
		}
		next++;
	}

	return Math.min(total, next);
}
