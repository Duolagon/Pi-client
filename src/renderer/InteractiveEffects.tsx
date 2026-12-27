import { useEffect } from "react";

/** Keep grid transitions from lagging behind a manual window resize. */
export function InteractiveEffects() {
	useEffect(() => {
		if (typeof window === "undefined" || typeof document === "undefined") return;

		let resizeTimer = 0;
		const onResize = () => {
			document.documentElement.dataset.resizing = "true";
			window.clearTimeout(resizeTimer);
			resizeTimer = window.setTimeout(() => {
				delete document.documentElement.dataset.resizing;
			}, 150);
		};
		window.addEventListener("resize", onResize, { passive: true });

		return () => {
			window.removeEventListener("resize", onResize);
			window.clearTimeout(resizeTimer);
			delete document.documentElement.dataset.resizing;
		};
	}, []);

	return null;
}
