import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { prefersReducedMotion } from "./Presence.tsx";
import { InterruptibleSpringGroup } from "./spring.ts";

/**
 * Drop-in segmented tab bar with a real 2nd-order velocity-preserving spring glider.
 * Rapidly switching tabs mid-flight preserves instantaneous velocity and reverses smoothly.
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
	const gliderRef = useRef<HTMLSpanElement>(null);
	const springRef = useRef<InterruptibleSpringGroup | null>(null);
	const hasMeasured = useRef(false);
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		const spring = new InterruptibleSpringGroup(
			(vals) => {
				const el = gliderRef.current;
				if (!el) return;
				el.style.transform = `translate3d(${vals.x ?? 0}px, ${vals.y ?? 0}px, 0)`;
				el.style.width = `${Math.max(0, vals.w ?? 0)}px`;
				el.style.height = `${Math.max(0, vals.h ?? 0)}px`;
			},
			{ stiffness: 480, damping: 35, mass: 1 },
		);
		springRef.current = spring;
		return () => {
			spring.dispose();
			springRef.current = null;
		};
	}, []);

	const measure = useCallback(() => {
		const root = containerRef.current;
		if (!root) return;
		const active = root.querySelector<HTMLElement>(
			'button[aria-selected="true"], button[aria-pressed="true"], button.active',
		);
		if (!active || active.offsetWidth === 0) {
			setVisible(false);
			hasMeasured.current = false;
			return;
		}
		const target = {
			x: active.offsetLeft,
			y: active.offsetTop,
			w: active.offsetWidth,
			h: active.offsetHeight,
		};
		const immediate =
			!hasMeasured.current ||
			prefersReducedMotion() ||
			document.documentElement.dataset.deepSea === "active" ||
			Boolean(document.documentElement.dataset.resizing);
		hasMeasured.current = true;
		setVisible(true);
		// Apply immediately if glider element just appeared
		requestAnimationFrame(() => {
			springRef.current?.setTargets(target, immediate);
		});
		if (immediate && gliderRef.current) {
			gliderRef.current.style.transform = `translate3d(${target.x}px, ${target.y}px, 0)`;
			gliderRef.current.style.width = `${target.w}px`;
			gliderRef.current.style.height = `${target.h}px`;
		}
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
			<span
				ref={gliderRef}
				aria-hidden="true"
				className="cc-sliding-tab-glider"
				style={{
					position: "absolute",
					left: 0,
					top: 0,
					opacity: visible ? 1 : 0,
					display: visible ? undefined : "none",
					pointerEvents: "none",
					transition: "none",
				} as CSSProperties}
			/>
			{children}
		</div>
	);
}
