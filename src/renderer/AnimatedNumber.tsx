import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "./Presence.tsx";

/**
 * Tabular rolling number/metric ticker (`<AnimatedNumber value="$0.12" />`).
 * Preserves 100% synchronous DOM textContent (zero impact on ARIA, copy, or Playwright text assertions)
 * while triggering a subtle vertical slot-roll micro-animation whenever the numeric value ticks.
 */
export function AnimatedNumber({ value, className = "" }: { value: string | number; className?: string }) {
	const str = String(value);
	const prevRef = useRef(str);
	const spanRef = useRef<HTMLSpanElement>(null);

	useLayoutEffect(() => {
		const prev = prevRef.current;
		prevRef.current = str;
		const el = spanRef.current;
		if (
			prev === str ||
			!el ||
			typeof el.animate !== "function" ||
			prefersReducedMotion() ||
			document.documentElement.dataset.deepSea === "active" ||
			document.documentElement.dataset.resizing
		) {
			return;
		}
		const prevNum = Number.parseFloat(prev.replace(/[^0-9.-]/g, ""));
		const nextNum = Number.parseFloat(str.replace(/[^0-9.-]/g, ""));
		const dir = Number.isFinite(prevNum) && Number.isFinite(nextNum) && nextNum < prevNum ? -3 : 3;
		el.animate(
			[
				{ opacity: 0.52, transform: `translateY(${dir}px)` },
				{ opacity: 1, transform: "translateY(0)" },
			],
			{ duration: 175, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
		);
	}, [str]);

	return (
		<span ref={spanRef} className={`cc-tabular-ticker ${className}`.trim()}>
			{str}
		</span>
	);
}
