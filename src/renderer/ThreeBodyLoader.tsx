import { createElement } from "react";
import "./three-body-loader.js";

// Pi's selected theme can differ from the system color scheme.
function followTheme(loader: HTMLElement | null) {
	if (!loader) return;
	const root = document.documentElement;
	const sync = () => {
		const theme = getComputedStyle(root);
		const palette = ["--cl-clay", "--cl-text", "--cl-3"].map(token => theme.getPropertyValue(token).trim());
		// The canvas appends alpha bytes to the trail colors. Fall back safely
		// if an optional theme uses functional colors or isn't loaded yet.
		loader.setAttribute("palette", palette.every(color => /^#[a-f0-9]{6}$/i.test(color))
			? palette.join(",") : root.dataset.theme === "light" ? "ink" : "chalk");
	};
	sync();
	const observer = new MutationObserver(sync);
	observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
	return () => observer.disconnect();
}

export function ThreeBodyLoader({ size = 32, paused = false }: { size?: 24 | 32; paused?: boolean }) {
	return createElement("three-body-loader", { ref: followTheme, size, paused: paused || undefined, active: true, "aria-hidden": "true" });
}
