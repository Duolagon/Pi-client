import { useEffect, useState } from "react";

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

		window.addEventListener("resize", onResize, { passive: true });
		window.addEventListener("scroll", sampleBurst, { passive: true, capture: true });
		document.addEventListener("visibilitychange", onVisibility);

		return () => {
			window.removeEventListener("resize", onResize);
			window.removeEventListener("scroll", sampleBurst, true);
			document.removeEventListener("visibilitychange", onVisibility);
			window.clearTimeout(resizeTimer);
			window.clearTimeout(calmTimer);
			if (probeRaf) cancelAnimationFrame(probeRaf);
			delete root.dataset.resizing;
			delete root.dataset.deepSea;
		};
	}, []);

	return null;
}
