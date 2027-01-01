/**
 * 2nd-Order Mass-Stiffness-Damping Interruptible Spring Physics Engine.
 *
 * Unlike fixed-duration CSS cubic-bezier curves, retargeting mid-flight preserves
 * the current instantaneous velocity v(t), producing physically continuous reversals.
 */

export interface SpringConfig {
	stiffness?: number;
	damping?: number;
	mass?: number;
	restDelta?: number;
	restSpeed?: number;
}

const DEFAULT_SPRING: Required<SpringConfig> = {
	stiffness: 440,
	damping: 34,
	mass: 1,
	restDelta: 0.35,
	restSpeed: 4,
};

export interface SpringState {
	position: number;
	velocity: number;
	target: number;
	settled: boolean;
}

/** Advance a single 1D spring by `dtSeconds` (sub-stepped at <= 4ms for unconditional stability). */
export function stepSpring1D(state: SpringState, dtSeconds: number, config?: SpringConfig): SpringState {
	const cfg = { ...DEFAULT_SPRING, ...config };
	if (state.settled) return state;
	const clampedDt = Math.min(0.064, Math.max(0.0005, dtSeconds));
	const steps = Math.max(1, Math.ceil(clampedDt / 0.004));
	const h = clampedDt / steps;

	let x = state.position;
	let v = state.velocity;
	const target = state.target;

	for (let i = 0; i < steps; i++) {
		const displacement = x - target;
		const force = -cfg.stiffness * displacement - cfg.damping * v;
		const accel = force / cfg.mass;
		v += accel * h;
		x += v * h;
	}

	if (Math.abs(x - target) <= cfg.restDelta && Math.abs(v) <= cfg.restSpeed) {
		return { position: target, velocity: 0, target, settled: true };
	}
	return { position: x, velocity: v, target, settled: false };
}

export class InterruptibleSpringGroup {
	private channels = new Map<string, SpringState>();
	private raf = 0;
	private lastTs = 0;
	private config: SpringConfig;
	private onUpdate: (values: Record<string, number>, settled: boolean) => void;

	constructor(
		onUpdate: (values: Record<string, number>, settled: boolean) => void,
		config?: SpringConfig,
	) {
		this.onUpdate = onUpdate;
		this.config = config ?? {};
	}

	setImmediate(values: Record<string, number>): void {
		for (const [key, val] of Object.entries(values)) {
			this.channels.set(key, { position: val, velocity: 0, target: val, settled: true });
		}
		this.cancelLoop();
		this.onUpdate(this.snapshot(), true);
	}

	setTargets(targets: Record<string, number>, immediate = false): void {
		if (immediate || typeof requestAnimationFrame !== "function") {
			this.setImmediate(targets);
			return;
		}
		let needsTick = false;
		for (const [key, target] of Object.entries(targets)) {
			const prev = this.channels.get(key);
			if (!prev) {
				this.channels.set(key, { position: target, velocity: 0, target, settled: true });
			} else if (Math.abs(prev.position - target) > (this.config.restDelta ?? DEFAULT_SPRING.restDelta) || Math.abs(prev.velocity) > 0.5) {
				// Preserve live velocity `prev.velocity` on mid-flight retarget!
				this.channels.set(key, { position: prev.position, velocity: prev.velocity, target, settled: false });
				needsTick = true;
			} else {
				this.channels.set(key, { position: target, velocity: 0, target, settled: true });
			}
		}
		if (!needsTick) {
			this.onUpdate(this.snapshot(), true);
			return;
		}
		if (!this.raf) {
			this.lastTs = 0;
			this.raf = requestAnimationFrame(this.tick);
		}
	}

	getVelocity(key: string): number {
		return this.channels.get(key)?.velocity ?? 0;
	}

	getPosition(key: string): number | undefined {
		return this.channels.get(key)?.position;
	}

	stop(): void {
		this.cancelLoop();
		for (const [k, s] of this.channels) {
			this.channels.set(k, { position: s.position, velocity: 0, target: s.position, settled: true });
		}
	}

	dispose(): void {
		this.cancelLoop();
		this.channels.clear();
	}

	private snapshot(): Record<string, number> {
		const out: Record<string, number> = {};
		for (const [k, s] of this.channels) out[k] = s.position;
		return out;
	}

	private cancelLoop(): void {
		if (this.raf && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.raf);
		}
		this.raf = 0;
		this.lastTs = 0;
	}

	private tick = (ts: number) => {
		const dt = this.lastTs > 0 ? (ts - this.lastTs) / 1000 : 1 / 60;
		this.lastTs = ts;
		let allSettled = true;
		for (const [k, state] of this.channels) {
			if (!state.settled) {
				const next = stepSpring1D(state, dt, this.config);
				this.channels.set(k, next);
				if (!next.settled) allSettled = false;
			}
		}
		this.onUpdate(this.snapshot(), allSettled);
		if (!allSettled) {
			this.raf = requestAnimationFrame(this.tick);
		} else {
			this.raf = 0;
			this.lastTs = 0;
		}
	};
}
