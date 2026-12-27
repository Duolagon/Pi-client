import { useLayoutEffect } from "react";

// Only aggregate flags cross the process boundary. No editor contents, credentials
// or task descriptions leave the renderer. Multiple stacked editors can be dirty.
type Risk = "draft" | "work";
const active = new Map<symbol, Risk>();
let last = "";
function publish() {
	const risks = new Set(active.values());
	const draft = risks.has("draft"), work = risks.has("work");
	const state = [draft, work].join();
	if (last === state) return;
	last = state;
	void window.pi.setExitState(draft, work).catch(() => { last = ""; });
}

export function useExitGuard(enabled: boolean, risk: Risk = "draft") {
	useLayoutEffect(() => {
		const key = Symbol();
		if (enabled) active.set(key, risk);
		publish();
		return () => {
			if (active.delete(key)) queueMicrotask(publish);
		};
	}, [enabled, risk]);
}
