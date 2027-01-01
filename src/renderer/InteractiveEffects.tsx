import { useEffect, useState } from "react";

const SCROLL_MASK_SELECTOR = ".cc-list-scroll, .cc-settings-fields, .cc-tb-atlas-grid";

function updateScrollEdgeMask(el: HTMLElement): void {
	const maxScroll = el.scrollHeight - el.clientHeight;
	const hasTop = maxScroll > 6 && el.scrollTop > 4;
	const hasBottom = maxScroll > 6 && maxScroll - el.scrollTop > 4;
	if (hasTop) el.dataset.scrollTop = "true";
	else delete el.dataset.scrollTop;
	if (hasBottom) el.dataset.scrollBottom = "true";
	else delete el.dataset.scrollBottom;
}

/** Subscribe to whether 13 · 深海状态 (Deep-Sea high-load frame protection) is currently engaged. */
export function useDeepSeaActive(): boolean {
	const [active, setActive] = useState(
		() => typeof document !== "undefined" && document.documentElement.dataset.deepSea === "active",
	);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		const sync = () => setActive(root.dataset.deepSea === "active");
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-deep-sea"] });
		return () => observer.disconnect();
	}, []);
	return active;
}

/**
 * Global resize & 13 · 深海状态 (Deep-Sea high-load frame pacing guard).
 * Keeps grid transitions from lagging behind a manual window resize and pauses
 * decorative ambient motion during backgrounding or sustained frame overload (>55ms),
 * preserving zero-latency Stop and Approval responsiveness.
 */
export function InteractiveEffects() {
	useEffect(() => {
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const root = document.documentElement;

		let resizeTimer = 0;
		let calmTimer = 0;
		let probeRaf = 0;
		let probeCount = 0;
		let slowStreak = 0;
		let lastTs = 0;

		const engageDeepSea = (holdMs = 1600) => {
			root.dataset.deepSea = "active";
			window.clearTimeout(calmTimer);
			if (!document.hidden) {
				calmTimer = window.setTimeout(() => {
					if (!document.hidden && !root.dataset.resizing) delete root.dataset.deepSea;
				}, holdMs);
			}
		};

		const sampleBurst = () => {
			if (probeRaf || document.hidden) return;
			probeCount = 6;
			lastTs = 0;
			const step = (ts: number) => {
				if (lastTs > 0) {
					const dt = ts - lastTs;
					if (dt > 55) {
						slowStreak++;
						if (slowStreak >= 3) {
							engageDeepSea(1800);
							slowStreak = 0;
						}
					} else {
						slowStreak = 0;
					}
				}
				lastTs = ts;
				if (--probeCount > 0 && !document.hidden) {
					probeRaf = requestAnimationFrame(step);
				} else {
					probeRaf = 0;
				}
			};
			probeRaf = requestAnimationFrame(step);
		};

		const onResize = () => {
			root.dataset.resizing = "true";
			engageDeepSea(450);
			window.clearTimeout(resizeTimer);
			resizeTimer = window.setTimeout(() => {
				delete root.dataset.resizing;
			}, 150);
		};

		const onVisibility = () => {
			if (document.hidden) {
				root.dataset.deepSea = "active";
				if (probeRaf) {
					cancelAnimationFrame(probeRaf);
					probeRaf = 0;
				}
			} else {
				delete root.dataset.deepSea;
			}
		};

		const onScrollCapture = (event: Event) => {
			sampleBurst();
			const target = event.target;
			if (target instanceof HTMLElement && target.matches(SCROLL_MASK_SELECTOR)) {
				updateScrollEdgeMask(target);
			}
		};

		const syncAllMasks = () => {
			for (const el of document.querySelectorAll<HTMLElement>(SCROLL_MASK_SELECTOR)) {
				updateScrollEdgeMask(el);
			}
		};

		let maskRaf = 0;
		const scheduleMaskSync = () => {
			if (maskRaf) return;
			maskRaf = requestAnimationFrame(() => {
				maskRaf = 0;
				syncAllMasks();
			});
		};

		const domObserver = new MutationObserver(scheduleMaskSync);
		domObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden"] });
		scheduleMaskSync();

		window.addEventListener("resize", onResize, { passive: true });
		window.addEventListener("resize", scheduleMaskSync, { passive: true });
		window.addEventListener("scroll", onScrollCapture, { passive: true, capture: true });
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			domObserver.disconnect();
			window.removeEventListener("resize", onResize);
			window.removeEventListener("resize", scheduleMaskSync);
			window.removeEventListener("scroll", onScrollCapture, true);
			document.removeEventListener("visibilitychange", onVisibility);
			window.clearTimeout(resizeTimer);
			window.clearTimeout(calmTimer);
			if (probeRaf) cancelAnimationFrame(probeRaf);
			if (maskRaf) cancelAnimationFrame(maskRaf);
			delete root.dataset.resizing;
			delete root.dataset.deepSea;
		};
	}, []);

	return null;
}
