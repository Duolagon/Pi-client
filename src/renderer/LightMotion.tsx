import { useEffect, useRef, type ReactNode } from "react";
import { drawSophon, drawTriad } from "./light-motion.ts";
import { prefersReducedMotion } from "./Presence.tsx";

function useCanvasLoop(draw: (canvas: HTMLCanvasElement, seconds: number) => void, still: number) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const canvas = ref.current;
		if (!canvas) return;
		if (prefersReducedMotion()) {
			draw(canvas, still);
			return;
		}
		let frame = 0;
		const start = performance.now();
		const tick = (now: number) => {
			draw(canvas, (now - start) / 1000);
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [draw, still]);
	return ref;
}

/** Three orbiting stars: marks a running thread or step. */
export function TriadMark({ size = 18 }: { size?: number }) {
	const ref = useCanvasLoop(drawTriad, 1.2);
	return <canvas ref={ref} className="cc-e-mini" width={size * 2} height={size * 2} style={{ width: size, height: size }} aria-hidden="true" />;
}

const sophonLoop = (canvas: HTMLCanvasElement, seconds: number) => drawSophon(canvas, Math.min(1.1 + (seconds % 4.6), 4.5));

/** Expanded panel under the running step: the 智子展开 stage beside live tool output. */
export function RunningStepDetail({ children }: { children: ReactNode }) {
	const ref = useCanvasLoop(sophonLoop, 2.6);
	return (
		<div className="cc-e-detail">
			<div className="cc-e-stage" aria-hidden="true">
				<canvas ref={ref} />
				<span className="cc-e-stage-tag">智子展开 · 工具执行</span>
			</div>
			<div className="cc-e-live">{children}</div>
		</div>
	);
}
