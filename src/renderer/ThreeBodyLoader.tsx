import { createElement } from "react";
import "./three-body-loader.js";

// Pi's selected theme can differ from the system color scheme.
function followTheme(loader: HTMLElement | null) {
	if (!loader) return;
	const root = document.documentElement;
	const sync = () => loader.setAttribute("palette", root.dataset.theme === "light" ? "ink" : "chalk");
	sync();
	const observer = new MutationObserver(sync);
	observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
	return () => observer.disconnect();
}

export function ThreeBodyLoader({ size = 32 }: { size?: 24 | 32 }) {
	return createElement("three-body-loader", { ref: followTheme, size, active: true, "aria-hidden": "true" });
}
