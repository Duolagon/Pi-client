import { useEffect } from "react";

export function TerminalDivider({ side, max, setSize }: {
	side: boolean;
	max: number;
	setSize: (size: number) => void;
}) {
	const storageKey = side ? "pi.terminalWidth" : "pi.terminalHeight";
	const clamp = (size: number) => Math.round(Math.max(side ? 420 : 160, Math.min(max, size)));
	const measure = (node: HTMLElement) => {
		const rect = node.parentElement!.getBoundingClientRect();
		return side ? rect.width : rect.height;
	};
	useEffect(() => () => document.body.classList.remove("cc-resizing"), []);
	return <div className="cc-terminal-resize" role="separator" tabIndex={0}
		aria-orientation={side ? "vertical" : "horizontal"}
		aria-label={side ? "调整终端面板宽度" : "调整终端面板高度"}
		title="拖动调整终端大小，双击恢复默认"
		onDoubleClick={() => { setSize(side ? 500 : 0); localStorage.removeItem(storageKey); }}
		onKeyDown={event => {
			const more = side ? "ArrowLeft" : "ArrowUp";
			const less = side ? "ArrowRight" : "ArrowDown";
			if (event.key !== more && event.key !== less) return;
			event.preventDefault();
			const next = clamp(measure(event.currentTarget) + (event.key === more ? 28 : -28));
			setSize(next);
			localStorage.setItem(storageKey, String(next));
		}}
		onPointerDown={event => {
			if (event.button !== 0) return;
			event.preventDefault();
			const handle = event.currentTarget;
			const axis = side ? "clientX" : "clientY";
			const start = event[axis];
			const size = measure(handle);
			let latest = size;
			handle.setPointerCapture(event.pointerId);
			document.body.classList.add("cc-resizing");
			const move = (e: PointerEvent) => {
				latest = clamp(size + start - e[axis]);
				setSize(latest);
			};
			const up = () => {
				handle.removeEventListener("pointermove", move);
				document.body.classList.remove("cc-resizing");
				localStorage.setItem(storageKey, String(latest));
			};
			handle.addEventListener("pointermove", move);
			handle.addEventListener("lostpointercapture", up, { once: true });
		}}
	/>;
}
