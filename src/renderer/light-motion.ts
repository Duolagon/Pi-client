/**
 * Light-theme motion for Surface E.
 * `drawSophon` is the 智子展开 scene from the Codex motion study (四组交互动效.html),
 * kept numerically identical. `drawTriad` is the small three-star running mark.
 */
const { sin, cos, PI, abs } = Math;
const tau = 2 * PI;
const blue = "#315bea";
const ink = "#1e3155";

type Ctx = CanvasRenderingContext2D;
type Point = [number, number];

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => {
	const c = clamp(x);
	return c * c * (3 - 2 * c);
};
const step = (v: number, a: number, b: number) => smooth((v - a) / (b - a));
const mix = (a: number, b: number, x: number) => a + (b - a) * x;
const sample = <T>(n: number, fn: (u: number) => T) => Array.from({ length: n + 1 }, (_, i) => fn(i / n));

function line(g: Ctx, points: Point[], color: string, width = 1, alpha = 1, fill: string | false = false) {
	if (alpha < 0.001 || !points.length) return;
	g.beginPath();
	for (const [x, y] of points) g.lineTo(x, y);
	g.globalAlpha = clamp(alpha);
	g.lineWidth = width;
	g.strokeStyle = color;
	if (fill) {
		g.closePath();
		g.fillStyle = fill;
		g.fill();
	}
	if (width) g.stroke();
	g.globalAlpha = 1;
}

function dot(g: Ctx, x: number, y: number, r: number, color: string | CanvasGradient, alpha = 1) {
	if (r <= 0 || alpha <= 0) return;
	g.globalAlpha = clamp(alpha);
	g.fillStyle = color;
	g.beginPath();
	g.arc(x, y, r, 0, tau);
	g.fill();
	g.globalAlpha = 1;
}

function glow(g: Ctx, x: number, y: number, r: number, color: string, alpha = 1) {
	const gradient = g.createRadialGradient(x, y, 0, x, y, r);
	gradient.addColorStop(0, color);
	gradient.addColorStop(1, color + "00");
	dot(g, x, y, r, gradient, alpha);
}

function ellipse(g: Ctx, x: number, y: number, w: number, h: number, color: string, alpha = 1, width = 1, angle = 0) {
	if (w <= 0 || h <= 0) return;
	g.beginPath();
	g.ellipse(x, y, w, h, angle, 0, tau);
	g.strokeStyle = color;
	g.lineWidth = width;
	g.globalAlpha = clamp(alpha);
	g.stroke();
	g.globalAlpha = 1;
}

function shade(g: Ctx, x: number, y: number, w: number, h: number, alpha = 0.18) {
	g.save();
	g.translate(x, y);
	g.scale(w / h, 1);
	glow(g, 0, 0, h, "#4164ad", alpha);
	g.restore();
}

function ball(g: Ctx, x: number, y: number, r: number) {
	const gradient = g.createRadialGradient(x - r * 0.32, y - r * 0.54, 0.04 * r, x, y, r);
	["#ffffff", "#b1d5ff", blue, "#142a8f", "#7fa6ff"].forEach((color, i) => gradient.addColorStop([0, 0.24, 0.65, 0.9, 1][i], color));
	dot(g, x, y, r, gradient);
}

function sophon(g: Ctx, t: number) {
	const p = step(t, 0.66, 2.33) * (1 - step(t, 4.64, 5.8));
	const q = step(p, 0.11, 0.9);
	const f = step(t, 1.75, 3) * (1 - step(t, 4.43, 5.07));
	const r = 53 * (1 - 0.67 * p);
	const a = 0.68 + 0.075 * sin(t * 1.4);
	shade(g, 0, 116, 122 + p * 197, 20 + 12 * p, 0.22);
	glow(g, 0, 0, 166, "#95b8fb", 0.19);
	const uv = (u: number, v: number): Point => {
		const x = u - 0.5, y = v - 0.5, A = x * tau, B = y * PI, R = r * cos(B), k = a + 0.18 * (1 - p) * sin(t * 2);
		const xx = mix(R * sin(A), x * 495, p), zz = mix(R * cos(A), y * 247, p), yy = mix(r * sin(B), 10 * sin(x * 8 - t * 3 + y * 5) * (1 - q), p);
		const ang = 0.18 * sin(t * 1.5) * (1 - p) + p * 0.245;
		const X = xx * cos(ang) - zz * sin(ang), Z = zz * cos(ang) + xx * sin(ang);
		return [X, yy * cos(k) + Z * sin(k)];
	};
	for (let i = 0; i < 16; i++) {
		const pts = sample(48, u => uv(u, i / 16)).concat(sample(48, u => uv(1 - u, (i + 1) / 16)));
		line(g, pts, blue, 0, 0.17 + 0.15 * p, "#bdd2ff");
	}
	for (let i = 0; i <= 32; i++) line(g, sample(28, v => uv(i / 32, v)), i % 4 ? blue : ink, i % 4 ? 0.63 : 1, i % 4 ? 0.32 : 0.49);
	for (let i = 0; i <= 16; i++) line(g, sample(64, u => uv(u, i / 16)), i % 4 ? blue : ink, i % 4 ? 0.64 : 1, i % 4 ? 0.32 : 0.49);
	for (const i of [0, 1]) {
		line(g, sample(50, u => uv(i, u)), blue, 1.3, p);
		line(g, sample(50, u => uv(u, i)), blue, 1.3, p);
	}
	for (let j = 0; j < 4; j++) {
		const angle = j * 0.76 + t * 0.41;
		ellipse(g, 0, 0, 85 + j * 6, 25 + j * 6, blue, 0.43 * (1 - p), 0.9, angle);
		const ph = t * 2.3 + j * 1.57;
		const x = cos(ph) * (85 + 6 * j), y = sin(ph) * (25 + j * 6);
		dot(g, x * cos(angle) - y * sin(angle), x * sin(angle) + y * cos(angle), 3 * (1 - p), blue);
	}
	if (f > 0) {
		for (const sign of [-1, 1]) {
			for (let i = 0; i < 11; i++) {
				const yy = (i - 5) * 0.074, d = 0.155 + abs(i - 5) * 0.035;
				const path = ([
					[0.5 + sign * 0.058, 0.5 + yy * 0.344],
					[0.5 + sign * (d - 0.048), 0.5 + yy * 0.3],
					[0.5 + sign * d, 0.5 + yy],
					[0.5 + sign * (d + 0.09), 0.5 + yy],
				] as Point[]).map(([u, v]) => uv(u, v));
				line(g, path, blue, 1.55, f * 0.8);
				const [x, y] = path[3];
				dot(g, x, y, 2.3, blue, f);
				dot(g, x, y, 1.1, "white", f);
				const k = ((t * 1.32 + i * 0.37) % 1) * 3, m = Math.floor(k), n = path[m], b = path[m + 1];
				const px = mix(n[0], b[0], k - m), py = mix(n[1], b[1], k - m);
				glow(g, px, py, 7, "#507fff", f);
				dot(g, px, py, 1.65, "white", f);
			}
		}
	}
	line(g, ([[0.438, 0.355], [0.562, 0.355], [0.562, 0.645], [0.438, 0.645]] as Point[]).map(([u, v]) => uv(u, v)), blue, 1.6, f, "#e5eeff");
	glow(g, 0, 0, r * 1.05, blue, 0.4);
	ball(g, 0, 0, 16 - 8 * p);
	for (let i = 0; i < 72; i++) {
		const u = (i * 0.618) % 1, v = (i * 0.89) % 1, [x, y] = uv(u, v), h = sin(t * 2 + i) * 0.5 + 0.5;
		dot(g, x + (1 - p) * cos(i) * 65, y + (1 - p) * sin(i) * 73, 1.4 * h + 0.3, blue, 0.78);
	}
}

function prepare(canvas: HTMLCanvasElement): { g: Ctx; w: number; h: number; ratio: number } | undefined {
	const w = canvas.clientWidth, h = canvas.clientHeight;
	if (!w || !h) return;
	const ratio = Math.min(window.devicePixelRatio || 1, 2);
	const pw = Math.round(w * ratio), ph = Math.round(h * ratio);
	if (canvas.width !== pw || canvas.height !== ph) {
		canvas.width = pw;
		canvas.height = ph;
	}
	const g = canvas.getContext("2d");
	if (!g) return;
	g.resetTransform();
	g.clearRect(0, 0, pw, ph);
	return { g, w, h, ratio };
}

/** Draws 智子展开 fitted to the canvas. `t` runs 0–6; the sphere opens around 1–4.5. */
export function drawSophon(canvas: HTMLCanvasElement, t: number, fit = { w: 560, h: 300, dy: -6 }) {
	const frame = prepare(canvas);
	if (!frame) return;
	const { g, w, h, ratio } = frame;
	const z = Math.min(w / fit.w, h / fit.h) * ratio;
	g.setTransform(z, 0, 0, z, canvas.width / 2, canvas.height / 2 + fit.dy * z);
	g.lineJoin = "round";
	g.lineCap = "round";
	sophon(g, t);
}

const triadColors = ["#315bea", "#139786", "#cb7835"];

/** Three stars on a faint orbit: the running mark for threads and steps. */
export function drawTriad(canvas: HTMLCanvasElement, t: number) {
	const frame = prepare(canvas);
	if (!frame) return;
	const { g } = frame;
	const s = canvas.width, c = s / 2;
	g.setTransform(1, 0, 0, 1, 0, 0);
	g.strokeStyle = "rgba(49,91,234,.22)";
	g.lineWidth = s * 0.03;
	g.beginPath();
	g.ellipse(c, c, s * 0.34, s * 0.2, -0.5, 0, tau);
	g.stroke();
	for (let i = 0; i < 3; i++) {
		const a = t * 1.5 + i * 2.094 + sin(t * 0.8 + i * 1.3) * 0.45;
		const r = s * (0.27 + 0.06 * sin(t + i * 1.7));
		g.fillStyle = triadColors[i];
		g.beginPath();
		g.arc(c + cos(a) * r, c + sin(a) * r * 0.72, s * 0.085, 0, tau);
		g.fill();
	}
}
