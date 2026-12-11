import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";

/**
 * Drop-in segmented tab bar with a measured spring-animated sliding pill glider.
 * Tracks whichever child button currently has `aria-selected="true"`, `aria-pressed="true"`,
 * or `.active`, so existing `<button role="tab">` children work with zero API friction.
 */
export function SlidingTabList({
	children,
	className = "",
	variant = "modal",
	...rest
}: {
	children: ReactNode;
	className?: string;
	variant?: "modal" | "compact" | "pill" | "nav" | "list";
} & HTMLAttributes<HTMLDivElement>) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [glider, setGlider] = useState<{ x: number; y: number; w: number; h: number; ready: boolean }>({
		x: 0,
		y: 0,
		w: 0,
		h: 0,
		ready: false,
	});
	const hasMeasured = useRef(false);

	const measure = useCallback(() => {
		const root = containerRef.current;
		if (!root) return;
		const active = root.querySelector<HTMLElement>(
			'button[aria-selected="true"], button[aria-pressed="true"], button.active',
		);
		if (!active) {
			setGlider((prev) => (prev.w === 0 ? prev : { ...prev, w: 0 }));
			return;
		}
		const next = {
			x: active.offsetLeft,
			y: active.offsetTop,
			w: active.offsetWidth,
			h: active.offsetHeight,
			ready: hasMeasured.current,
		};
		hasMeasured.current = true;
		setGlider((prev) =>
			prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h && prev.ready === next.ready
				? prev
				: next,
		);
	}, []);

	useLayoutEffect(() => {
		measure();
	});

	useEffect(() => {
		const root = containerRef.current;
		if (!root || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => measure());
		observer.observe(root);
		const observedButtons = new Set<HTMLButtonElement>();
		const syncButtons = () => {
			const current = new Set(root.querySelectorAll("button"));
			for (const btn of observedButtons) {
				if (!current.has(btn)) {
					observer.unobserve(btn);
					observedButtons.delete(btn);
				}
			}
			for (const btn of current) {
				if (!observedButtons.has(btn)) {
					observer.observe(btn);
					observedButtons.add(btn);
				}
			}
		};
		syncButtons();
		const mut = new MutationObserver(() => {
			syncButtons();
			measure();
		});
		mut.observe(root, { childList: true });
		return () => {
			mut.disconnect();
			observer.disconnect();
		};
	}, [measure]);

	const { onKeyDown, ...divProps } = rest;

	return (
		<div
			ref={containerRef}
			className={`cc-sliding-tabs cc-sliding-tabs-${variant} ${className}`.trim()}
			{...divProps}
			onKeyDown={(event) => {
				onKeyDown?.(event);
				if (event.defaultPrevented || rest.role !== "tablist") return;
				if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
				const root = containerRef.current;
				if (!root) return;
				const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not([disabled])'));
				if (tabs.length < 2) return;
				const currentIdx = tabs.indexOf(document.activeElement as HTMLButtonElement);
				const activeIdx = currentIdx >= 0 ? currentIdx : Math.max(0, tabs.findIndex((btn) => btn.getAttribute("aria-selected") === "true"));
				event.preventDefault();
				const nextIdx =
					event.key === "Home" ? 0
					: event.key === "End" ? tabs.length - 1
					: event.key === "ArrowRight" ? (activeIdx + 1) % tabs.length
					: (activeIdx - 1 + tabs.length) % tabs.length;
				const target = tabs[nextIdx];
				target.focus();
				target.click();
			}}
		>
			{glider.w > 0 && (
				<span
					aria-hidden="true"
					className={`cc-seg-glider ${glider.ready ? "is-animated" : ""}`}
					style={
						{
							transform: `translate3d(${glider.x}px, ${glider.y}px, 0)`,
							width: `${glider.w}px`,
							height: `${glider.h}px`,
						} as CSSProperties
					}
				/>
			)}
			{children}
		</div>
	);
}
