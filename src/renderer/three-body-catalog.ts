/**
 * Complete 48-concept Three-Body sci-fi motion catalog & procedural Retina Canvas renderer.
 * Every concept (01–48, across all four original survey tiers: 首批 / 详情 / 储备 / 舍弃)
 * is bound to a live functional surface in Pi Desktop with strict reduced-motion compliance.
 */

export type ThreeBodyDomain = "execution" | "workspace" | "session" | "review" | "delegation" | "safety";
export type ThreeBodyOriginTier = "首批" | "详情" | "储备" | "舍弃";

export interface ThreeBodyConcept {
	id: string;
	index: number;
	title: string;
	subtitle: string;
	role: string;
	domain: ThreeBodyDomain;
	originTier: ThreeBodyOriginTier;
	surface: string;
	lore: string;
	integration: string;
	guardrail: string;
	chapter: string;
	thumbTime: number;
	stages: [string, string, string];
}

type Pt = [number, number];

const { sin, cos, PI, abs, sqrt, hypot, pow } = Math;
const tau = 2 * PI;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const S = (x: number) => {
	const c = clamp(x);
	return c * c * (3 - 2 * c);
};
const step = (v: number, a: number, b: number) => S((v - a) / (b - a));
const mix = (a: number, b: number, x: number) => a + (b - a) * x;
const frac = (v: number) => v - Math.floor(v);
const rnd = (i: number) => frac(sin(i * 45.76 + 2) * 16534);
const pol = (x: number, y: number, r: number, a: number): Pt => [x + r * cos(a), y + r * sin(a)];

function samplePts(n: number, fn: (u: number, i: number) => Pt): Pt[] {
	return Array.from({ length: n + 1 }, (_, i) => fn(i / n, i));
}

const blue = "#315bea";
const ink = "#1e3155";
const muted = "#647fa9";
const ice = "#a8bef0";
const sky = "#a7cdfb";
const white = "#ffffff";
const cyan = "#7fe6fc";
const blue2 = "#569cff";
const orange = "#ff9b55";
const sunny = "#ffda8a";
const rose = "#ff6778";
const purple = "#b29aff";
const sea = "#56eac3";
const pale = "#e5f5ff";
const night = "#080f25";

interface Painter {
	g: CanvasRenderingContext2D;
	line(points: Pt[], col: string, w?: number, a?: number, fill?: string | false): void;
	dot(x: number, y: number, r: number, col: string | CanvasGradient, a?: number): void;
	glow(x: number, y: number, r: number, color: string, a?: number): void;
	ellipse(x: number, y: number, w: number, h: number, col: string, a?: number, l?: number, angle?: number): void;
	ball(x: number, y: number, r: number, col?: string): void;
	edge(x: number, y: number, X: number, Y: number, c?: string, w?: number, a?: number): void;
	bead(x: number, y: number, r: number, c?: string, a?: number): void;
	skyfield(t: number, n?: number, z?: number): void;
	arc(x: number, y: number, r: number, a: number, b: number, c: string, w?: number, o?: number): void;
	starburst(x: number, y: number, r: number, c?: string, a?: number): void;
	sol(x: number, y: number, r: number, t: number, a?: number, c?: string): void;
	planet(x: number, y: number, r: number, t?: number, band?: boolean): void;
	target(x: number, y: number, r: number, c?: string, k?: number): void;
	tr(x: number, y: number, a: number, s: number, f: () => void): void;
	txt(x: number, y: number, s: string, c?: string, z?: number, a?: number): void;
	panel(x: number, y: number, w: number, h: number, c?: string, f?: string, a?: number): void;
	trace(fn: (v: number) => Pt, t: number, c: string, len?: number, w?: number): void;
	craft(x: number, y: number, a: number, s?: number, c?: string): void;
}

function makePainter(g: CanvasRenderingContext2D): Painter {
	const line = (points: Pt[], col: string, w = 1, a = 1, fill: string | false = false) => {
		if (a < 0.001 || !points.length) return;
		g.beginPath();
		points.forEach(([x, y]) => g.lineTo(x, y));
		g.globalAlpha = clamp(a);
		g.lineWidth = w;
		g.strokeStyle = col;
		if (fill) {
			g.closePath();
			g.fillStyle = fill;
			g.fill();
		}
		if (w) g.stroke();
		g.globalAlpha = 1;
	};
	const dot = (x: number, y: number, r: number, col: string | CanvasGradient, a = 1) => {
		if (r <= 0 || a <= 0) return;
		g.globalAlpha = clamp(a);
		g.fillStyle = col;
		g.beginPath();
		g.arc(x, y, r, 0, tau);
		g.fill();
		g.globalAlpha = 1;
	};
	const glow = (x: number, y: number, r: number, color: string, a = 1) => {
		if (r <= 0 || a <= 0) return;
		const gr = g.createRadialGradient(x, y, 0, x, y, r);
		gr.addColorStop(0, color);
		gr.addColorStop(1, color + "00");
		dot(x, y, r, gr, a);
	};
	const ellipse = (x: number, y: number, w: number, h: number, col: string, a = 1, l = 1, angle = 0) => {
		if (w <= 0 || h <= 0) return;
		g.beginPath();
		g.ellipse(x, y, w, h, angle, 0, tau);
		g.strokeStyle = col;
		g.lineWidth = l;
		g.globalAlpha = clamp(a);
		g.stroke();
		g.globalAlpha = 1;
	};
	const ball = (x: number, y: number, r: number, col = blue) => {
		const grad = g.createRadialGradient(x - r * 0.32, y - r * 0.54, 0.04 * r, x, y, r);
		const stops = ["#ffffff", "#b1d5ff", col, "#142a8f", "#7fa6ff"];
		const offsets = [0, 0.24, 0.65, 0.9, 1];
		stops.forEach((c, i) => grad.addColorStop(offsets[i], c));
		dot(x, y, r, grad);
	};
	const edge = (x: number, y: number, X: number, Y: number, c = ink, w = 1, a = 1) => line([[x, y], [X, Y]], c, w, a);
	const bead = (x: number, y: number, r: number, c = blue, a = 1) => {
		glow(x, y, r * 3.6, c, 0.32 * a);
		dot(x, y, r, c, a);
		dot(x, y, 0.5 * r, white, 0.92 * a);
	};
	const skyfield = (t: number, n = 245, z = 1) => {
		for (let i = 0; i < n; i++) {
			const x = 690 * (frac(rnd(i * 23 + 9) + t * 0.003 * z * (0.23 + rnd(i + 31))) - 0.5);
			const y = 346 * (rnd(i + 132) - 0.5);
			const r = 0.33 + 1.2 * rnd(i + 241) ** 5;
			dot(x, y, r, i % 8 ? sky : sunny, 0.55 + 0.34 * cos(i + t * 0.85));
			if (i % 56 === 6) glow(x, y, 8, sky, 0.31);
		}
	};
	const arc = (x: number, y: number, r: number, a: number, b: number, c: string, w = 1, o = 1) => {
		if (r < 0.01) return;
		g.beginPath();
		g.arc(x, y, r, a, b);
		g.lineWidth = w;
		g.strokeStyle = c;
		g.globalAlpha = clamp(o);
		g.stroke();
		g.globalAlpha = 1;
	};
	const starburst = (x: number, y: number, r: number, c = cyan, a = 1) => {
		glow(x, y, 5 * r, c, 0.45 * a);
		for (let k = 0; k < 2; k++) {
			const w = (k ? 0.7 : 1) * r;
			line([[x - w * 4, y], [x, y - 0.16 * w], [x + w * 4, y], [x, y + 0.16 * w]], c, 0, a, c);
			line([[x, y - w * 3], [x + 0.16 * w, y], [x, y + w * 3], [x - 0.16 * w, y]], c, 0, a, c);
		}
		dot(x, y, r * 0.58, white, a);
	};
	const sol = (x: number, y: number, r: number, t: number, a = 1, c = orange) => {
		if (r < 0.1) return;
		glow(x, y, r * 3.15, c, a * 0.53);
		glow(x, y, r * 1.63, c, a * 0.97);
		const grad = g.createRadialGradient(x - r * 0.24, y - r * 0.29, 0, x, y, r);
		[white, c === cyan ? "#b9fbff" : "#ffefaa", c, white].forEach((u, j) => grad.addColorStop([0, 0.6, 0.94, 1][j], u));
		dot(x, y, r, grad, a);
		for (let j = 0; j < 126; j++) {
			const d = j * 2.39996;
			const l = r * (1.04 + 0.21 * rnd(j + 8) * (0.5 + 0.5 * sin(t * 1.6 + j)));
			edge(x + r * cos(d), y + r * sin(d), x + l * cos(d), y + l * sin(d), c, 1.7, a * 0.47);
		}
	};
	const planet = (x: number, y: number, r: number, t = 0, band = false) => {
		g.save();
		g.translate(x, y);
		g.rotate(band ? 0.15 : -0.45);
		glow(0, 0, r * 1.3, blue2, 0.3);
		dot(0, 0, r, night);
		g.beginPath();
		g.arc(0, 0, r, 0, tau);
		g.clip();
		if (band) {
			const cols = ["#df945f", "#edcca0", "#bb7954", "#efba81", "#ffebca", "#d4975a"];
			for (let j = -r; j <= r; j += 1.3) {
				const col = cols[Math.max(0, Math.min(5, Math.floor(3 + 2 * sin(j * 0.21) + 0.99 * cos(j * 0.08))))];
				line(samplePts(60, (k) => [(k - 0.5) * r * 2, j + 3.2 * sin(j * 0.096 + k * 7 + t * 0.21) + 0.9 * sin(k * 40 + j * 0.2)]), col, 2.3, 0.93);
			}
		} else {
			for (let i = 0; i < 570; i++) {
				const a = rnd(i) * tau + t * 0.14;
				const h = r * (rnd(i + 2) * 2 - 1);
				if (cos(a) > 0) dot(sqrt(Math.max(0, r * r - h * h)) * sin(a), h, Math.min(1.85, r * 0.023), cyan, 0.2);
			}
		}
		const gr = g.createRadialGradient(r * 0.55, r * 0.24, r * 0.1, r * 0.42, r * 0.12, r * 1.47);
		["#02091b", "#02091bfa", "#061638d6", "#24417740", "#f9c08999"].forEach((v, j) => gr.addColorStop([0, 0.35, 0.57, 0.85, 1][j], v));
		dot(0, 0, r * 1.3, gr);
		g.restore();
		arc(x, y, r, 1.95, 4.65, band ? sunny : cyan, 1.4, 0.8);
	};
	const target = (x: number, y: number, r: number, c = cyan, k = 0) => {
		for (let i = 0; i < 4; i++) {
			const a = k + (i * PI) / 2;
			arc(x, y, r, a, a + 0.89, c, 1.6, 0.84);
		}
		ellipse(x, y, r * 0.72, r * 0.72, c, 0.39, 0.9);
	};
	const tr = (x: number, y: number, a: number, s: number, f: () => void) => {
		g.save();
		g.translate(x, y);
		g.rotate(a);
		g.scale(s, s);
		f();
		g.restore();
	};
	const txt = (x: number, y: number, s: string, c = sky, z = 12, a = 1) => {
		g.save();
		g.font = `500 ${z}px Menlo,monospace`;
		g.textAlign = "center";
		g.fillStyle = c;
		g.globalAlpha = clamp(a);
		g.fillText(s, x, y);
		g.restore();
	};
	const panel = (x: number, y: number, w: number, h: number, c = cyan, f = "#10294e", a = 1) => {
		line([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], c, 1, a, f);
	};
	const trace = (fn: (v: number) => Pt, t: number, c: string, len = 1, w = 2) => {
		for (let i = 0; i < 38; i++) line(samplePts(4, (u) => fn(t - (len * (i + u)) / 38)), c, w, 0.84 - i * 0.022);
	};
	const craft = (x: number, y: number, a: number, s = 1, c = cyan) => {
		tr(x, y, a, s, () => {
			line([[-26, -5], [6, -8], [39, 0], [6, 8], [-26, 5]], c, 1, 1, "#315075");
			line([[-26, -5], [6, -8], [39, 0], [-25, 0]], pale, 0, 0.95, pale);
			for (const i of [-1, 1]) {
				line([[-17, 0], [-28, i * 16], [2, i * 6]], c, 1, 1, "#4785ae");
				bead(-27, 4 * i, 3, c);
			}
			edge(-31, 0, -59, 0, c, 2, 0.48);
		});
	};
	return { g, line, dot, glow, ellipse, ball, edge, bead, skyfield, arc, starburst, sol, planet, target, tr, txt, panel, trace, craft };
}

type SceneFn = (p: Painter, t: number) => void;

const scenes: SceneFn[] = [
	// 01 飞星不动
	(p, t) => {
		p.skyfield(t, 410, 0);
		p.planet(0, 590, 480, t);
		for (let i = -1; i <= 1; i++) {
			const f = (v: number): Pt => [i * 176 + (1 - step(v, 0, 2)) * (i === 1 ? -68 : 95), -41 + 45 * i * i + 31 * (1 - step(v, 0, 2)) * (i || -2)];
			const [x, y] = f(t);
			const q = step(t, 2, 6);
			const h = 3 + (i ? 23 : 44) * q;
			p.trace(f, Math.min(2, t), cyan, 2, 1);
			p.target(x, y, 29 + 1.16 * h, cyan, 0.13 * t);
			p.sol(x, y, h, t, 1, i < 0 ? cyan : orange);
			if (q < 0.6) p.starburst(x, y, 6, white, 1 - q);
		}
	},
	// 02 单摆
	(p, t) => {
		p.skyfield(t);
		const k = step(t, 0, 6);
		p.planet(285 - 486 * k, -81 + 35 * sin(t), 82, t, true);
		for (let i = -8; i <= 8; i++) {
			const a = i * 0.104;
			p.edge(248 * sin(a), 248 * cos(a) - 122, 258 * sin(a), 258 * cos(a) - 122, cyan, 1, 0.55);
		}
		p.arc(0, -122, 242, 0.73, 2.41, blue2, 1.4, 0.74);
		const f = (v: number): Pt => pol(0, -122, 226, PI / 2 + 0.79 * sin(v * 2.04 + v * v * 0.19));
		p.trace(f, t, cyan, 0.38, 3);
		const [x, y] = f(t);
		p.edge(-96, -122, 96, -122, sky, 3);
		p.edge(0, -122, x, y, pale, 2);
		p.bead(0, -122, 6, cyan);
		p.glow(x, y, 62, cyan, 0.34);
		p.ball(x, y, 20, blue2);
		p.ellipse(x, y, 21, 21, pale, 0.8);
	},
	// 03 大撕裂
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 1.7, 4.62);
		const a = -0.6 + step(t, 3.4, 6) * 2.75;
		for (let j = 0; j < 3; j++) {
			const f = (v: number): Pt => [-513 + (v - 0.71 * j) * 421, -109 + 30 * cos(v * 2 - j)];
			p.trace(f, t, orange, 0.4);
			const [sx, sy] = f(t);
			p.sol(sx, sy, 25, t);
		}
		const x = -56 * q;
		p.ellipse(x, 13, 177, 91, blue2, q * 0.65, 1.2);
		p.planet(x, 13, 88 - 20 * q, t);
		const X = x + 177 * q * cos(a);
		const Y = 13 + 91 * q * sin(a);
		for (let j = 0; j < 320; j++) {
			const k = rnd(j);
			const w = 42 * sin(PI * q) + 6;
			p.dot(mix(x, X, k) + w * cos(j * 13), mix(13, Y, k) + w * sin(j * 8), 1.5 * rnd(j + 1), j % 3 ? orange : cyan, sin(PI * q) * 0.9);
		}
		p.planet(X, Y, 33 * q + 0.1, t, true);
		p.arc(x, 13, 74, -1.6, 1, orange, 3, sin(q * PI));
	},
	// 04 纳米飞刃
	(p, t) => {
		p.skyfield(t, 120);
		p.glow(0, 50, 234, blue2, 0.26);
		for (let i = 0; i < 27; i++) p.line(samplePts(65, (u) => [630 * u - 315, 77 + i * 3 + 2 * sin(26 * u + t + i)]), blue2, 0.8, 0.4);
		const x = mix(-166, 113, step(t, 0, 4.7));
		for (const j of [-1, 1]) {
			const h = 142 * j;
			p.edge(h - 25, 92, h - 25, -112, sky, 4, 0.6);
		}
		for (let j = 0; j < 8; j++) {
			const y = 57 - j * 18;
			const k = step(t, 3.3, 5.9);
			const X = x + (j - 3) * k * 13;
			if (j < 3) p.panel(X - 121 - j * 14, y, 242 + j * 14, 16, sky, "#203e67");
			else if (j < 6) {
				p.panel(X - 83, y, 126, 16, blue2);
				for (let b = -3; b <= 3; b++) p.panel(X - 29 + b * 16, y + 4, 8, 4, sunny, sunny);
			} else p.panel(X - 47, y, 21, 16, sky);
			p.edge(-168, y, 117, y - 8, cyan, 1, 0.84);
			p.bead(117, y - 8, 2, cyan);
			if (t > 1 && t < 4.35) p.starburst(-15, y - 4, 3 + sin(j + t * 8), sunny);
		}
	},
	// 05 宇宙闪烁
	(p, t) => {
		p.skyfield(t, 126);
		const pulses = [1, 1, 1, 3, 3, 1, 1, 3, 3, 3];
		let v = -252;
		for (let j = 0; j < 24; j++) {
			p.line(samplePts(120, (u) => [(u - 0.5) * 556, j * 5 - 64 + 5 * sin(48 * u + t + j * 0.35) + 2 * cos(u * 98 + j) - 40 * Math.exp(-(((u - 0.14 * t - 0.09) * 16) ** 2))]), j % 4 ? blue2 : cyan, 1, 0.59);
		}
		pulses.forEach((len, i) => {
			if (i === 5) v += 30;
			const w = len * 15;
			p.edge(v, 102, v + w, 102, v < 92 * t - 260 ? sunny : muted, 6);
			v += w + 17;
		});
		p.edge(-260 + 92 * t, -113, -260 + 92 * t, 119, sky, 1, 0.64);
		p.starburst(-260 + 92 * t, 102, 5, sunny);
	},
	// 06 智子展开
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0.35, 2.4) * (1 - step(t, 4.04, 5.88));
		p.planet(198, 63, 52, t);
		p.tr(0, 0, -0.23 + t * 0.062, q + 0.014, () => {
			const pt = (i: number, j: number): Pt => [i * 24 + j * 7, j * 14 + 14 * cos(i * 0.36 + t) * sin(j * 0.28)];
			for (let i = -10; i <= 10; i++) p.line(samplePts(32, (u) => pt(i, u * 14 - 7)), blue2, 1, 0.74);
			for (let j = -7; j <= 7; j++) p.line(samplePts(42, (u) => pt(u * 20 - 10, j)), cyan, 1, 0.47);
			for (const s of [-1, 1]) {
				for (let i = -6; i <= 6; i++) {
					const k = step(t, 1.55 + abs(i) * 0.12, 3.6 + abs(i) * 0.1);
					const h = (6 + 3 * rnd(i)) * s * k;
					p.line([pt(0, 0), pt(h * 0.36, i * 0.3), pt(h * 0.67, i), pt(h, i)], cyan, 1.7, 0.89);
					const [bx, by] = pt(h, i);
					p.bead(bx, by, 2.8, sunny);
				}
			}
			p.panel(-28, -18, 56, 36, cyan);
			for (let i = -3; i <= 3; i++) p.edge(i * 6, -12, i * 6, 12, sky, 2);
		});
		p.starburst(0, 0, 8, cyan);
		p.glow(0, 0, 88, cyan, 0.34);
	},
	// 07 红岸信号
	(p, t) => {
		p.skyfield(t);
		p.planet(-199, 243, 173, t);
		p.tr(-180, 49, -0.6, 1, () => {
			for (let i = 0; i < 8; i++) p.ellipse(0, 0, 56, 7 + 3 * i, cyan, 0.66, 0.87);
			p.edge(-56, 0, 0, -45, pale, 1.5);
			p.edge(56, 0, 0, -45, pale, 1.5);
			p.edge(0, -45, 0, 53, sky, 3);
			p.bead(0, -45, 4, sunny);
		});
		const q = step(t, 0, 2.7);
		p.sol(31, -47, 46, t);
		const f = (u: number): Pt => [-205 + 236 * u, 12 - 59 * u + 12 * sin(44 * u)];
		p.line(samplePts(120, (k) => f(k * q)), cyan, 1.6, 0.93);
		const [fx, fy] = f(q);
		p.bead(fx, fy, 4, cyan);
		for (let i = 0; i < 10; i++) {
			const d = step(t, 1.86 + i * 0.21, 4.75 + i * 0.21);
			p.arc(31, -47, 52 + 274 * d, -0.34, 0.62, sunny, 2, sin(PI * d));
		}
	},
	// 08 人列计算机
	(p, t) => {
		p.skyfield(t, 95);
		for (let j = 0; j < 3; j++) {
			const x = j < 2 ? -146 : 146;
			const y = j === 0 ? -70 : j === 1 ? 70 : 0;
			for (let b = -3; b <= 3; b++) {
				for (let a = -6; a <= 6; a++) {
					const X = x + 12 * a + 4 * b;
					const Y = y + 13 * b - a * 1.9;
					const k = step(t, 0.1 + a * 0.02 + j * 1.23, 1.5 + j * 1.23);
					const v = j === 0 ? a >= 0 : j === 1 ? b >= 0 : a >= 0 && b >= 0;
					p.edge(X, Y + 5, X, Y - 6, cyan, 1, 0.61);
					p.panel(X, Y - 6, 8, 6, sky, v && k > 0.49 ? pale : night, 0.92);
					p.dot(X, Y + 4, 1.6, cyan);
				}
			}
			if (j < 2) {
				const k = step(t, 1.6 + j * 0.35, 3.3);
				p.line([[x + 100, y], [-26, y], [0, 0], [46, 0]], cyan, 1.5, 0.73);
				p.bead(mix(-46, 0, k), y * (1 - k), 4, sunny);
			}
		}
		p.txt(0, 33, "AND", sunny, 14);
		p.target(0, 0, 18, sunny, t);
	},
	// 09 水滴
	(p, t) => {
		p.skyfield(t);
		const pts: Pt[] = [[-178, 76], [211, -67], [-83, -94], [153, 93]];
		const pos = (v: number): Pt => {
			const u = clamp((v - 1.46) / 4.44) * 2.9999;
			const i = Math.floor(u);
			return [mix(pts[i][0], pts[i + 1][0], u - i), mix(pts[i][1], pts[i + 1][1], u - i)];
		};
		for (let i = 0; i < 3; i++) {
			for (let j = 1; j <= 3; j++) {
				const u = 1.46 + 1.48 * (i + j / 4);
				const [x, y] = pos(u);
				const d = step(t, u, u + 0.68);
				if (t < u) p.craft(x, y, 1.46, 0.49);
				else {
					for (let n = 0; n < 44; n++) {
						const [dx, dy] = pol(x, y, d * (15 + 54 * rnd(n)), n * 2.4);
						p.dot(dx, dy, 2 * rnd(n + 5), sunny, 1 - d);
					}
				}
			}
		}
		p.trace(pos, t, cyan, 1.5, 2.7);
		const [x, y] = pos(t);
		const [X, Y] = pos(Math.min(t, 5.82) + 0.04);
		p.tr(x, y, t < 1.46 ? -0.35 : t > 5.82 ? 0.67 : Math.atan2(Y - y, X - x), 1.42 - 1.12 * step(t, 0.7, 1.63), () => {
			const grad = p.g.createLinearGradient(0, -32, 0, 32);
			[cyan, white, "#426890", night, pale, "#458dc5", white].forEach((c, i) => grad.addColorStop(i / 6, c));
			p.g.beginPath();
			p.g.moveTo(-91, 0);
			p.g.bezierCurveTo(-22, -3, 0, -33, 24, -33);
			p.g.arc(24, 0, 33, -PI / 2, PI / 2);
			p.g.bezierCurveTo(0, 33, -22, 3, -91, 0);
			p.g.fillStyle = grad;
			p.g.fill();
			p.g.strokeStyle = pale;
			p.g.stroke();
			p.starburst(33, -25, 5);
		});
	},
	// 10 太空电梯
	(p, t) => {
		p.skyfield(t);
		p.planet(-201, 437, 340, t);
		const q = step(t, 0.22, 5.74);
		p.tr(0, 0, -0.49, 1, () => {
			for (const i of [-1, 1]) {
				p.edge(-205, 3 * i, 205, 3 * i, sky, 1);
				for (let k = 0; k < 7; k++) p.panel(193 + k * 4, i * 22 - (i < 0 ? 72 : 0), 3.8, 72, blue2, "#143372");
			}
			p.edge(206, -36, 206, 36, pale, 4);
			p.panel(177, -14, 55, 28, sky);
			p.bead(205, 0, 6, sunny);
			p.panel(-211, -25, 10, 50, cyan);
			p.starburst(-206, 0, 6);
			const x = -194 + 359 * q;
			p.panel(x, -10, 34, 20, cyan, "#3f6b9d");
			for (let i = 0; i < 4; i++) p.edge(x + 6 + i * 7, -8, x + 6 + i * 7, 8, pale, 2);
			p.bead(x, 0, 4, orange);
		});
	},
	// 11 地下树城
	(p, t) => {
		p.skyfield(t, 76);
		p.glow(0, 0, 224, sea, 0.22);
		for (let j = 0; j < 4; j++) p.line(samplePts(150, (u) => [(u - 0.5) * 710, -153 + j * 5 + 22 * sin(u * 8) + rnd(Math.round(u * 150)) * 9]), blue2, 1.2, 0.48);
		p.ellipse(0, 128, 202, 19, cyan, 0.6);
		p.ellipse(0, 128, 143, 11, blue2, 0.8);
		p.edge(0, 128, 0, -95, sky, 8);
		p.edge(2, 126, 2, -90, cyan, 1);
		for (let i = 0; i < 5; i++) {
			for (const s of [-1, 1]) {
				const y = 91 - i * 41;
				const h = 202 - i * 26;
				p.line([[0, y], [h * 0.42 * s, y - 36], [h * s, y - 43]], cyan, 2.6, 0.91);
				for (let j = 0; j < 4; j++) {
					const x = (h * 0.39 + h * 0.21 * j) * s;
					const Y = y - 34 - j * 2;
					const d = step(t, (4 - i) * 0.53 + j * 0.21, 1.4 + (4 - i) * 0.53 + j * 0.21);
					p.edge(x, Y, x, Y + 12, pale, 1.2);
					p.ellipse(x, Y + 17, 18, 6, cyan, 0.82, 1.3);
					for (let k = -2; k < 3; k++) p.edge(x + 5 * k, Y + 14, x + 5 * k, Y + 20, d > 0.63 ? sunny : blue2, 3, 0.9);
					p.glow(x, Y + 18, 24, orange, d * 0.46);
				}
			}
		}
	},
	// 12 雪地工程
	(p, t) => {
		p.skyfield(t);
		p.sol(0, 0, 71, t);
		for (let j = 0; j < 3; j++) p.ellipse(0, 0, 194 + j * 34, 89 + j * 20, blue2, 0.49, 1, -0.29);
		for (let i = 0; i < 56; i++) {
			const a = t * 0.14 + tau * rnd(i + 2);
			const r = 194 + (i % 3) * 34;
			const x = r * cos(a);
			const y = (89 + (i % 3) * 20) * sin(a) - 0.28 * x;
			p.bead(x, y, 2.6, sky);
			if (i % 3 === 1) p.target(x, y, 8, orange, t * 0.6);
		}
		const q = step(t, 2, 5.6);
		for (let i = 0; i < 650; i++) {
			const x = rnd(i) * 460 - 230;
			const y = 16 * sin(x * 0.03) + 0.28 * x + (rnd(i + 22) - 0.5) * 68;
			if (Math.floor((x + 248) / 21) % 4 !== 1) p.dot(x + 5 * sin(i + t), y, 1 + 1.4 * rnd(i + 1), i % 4 ? night : sky, 0.92 * q);
		}
		p.txt(0, 147, "执行回执核对", sky, 12, q);
	},
	// 13 深海状态
	(p, t) => {
		p.skyfield(t, 110);
		for (let j = -1; j <= 1; j++) {
			p.tr(j * 154, 0, 0, j ? 0.77 : 1, () => {
				p.glow(0, 0, 142, sea, 0.18);
				p.g.beginPath();
				p.g.roundRect(-63, -135, 126, 270, 62);
				p.g.strokeStyle = cyan;
				p.g.lineWidth = 2;
				p.g.stroke();
				p.g.clip();
				const h = 120 - 270 * step(t, 0.1, 3.7);
				p.panel(-65, h, 130, 301, cyan, "#135989", 0.73);
				p.dot(0, -61, 17, sky);
				p.line([[-14, -39], [-24, -22], [-13, 16], [0, 29], [13, 16], [24, -22], [14, -39]], sky, 1, 0.95, "#26476c");
				for (const s of [-1, 1]) {
					p.line([[16 * s, -30], [31 * s, -4], [34 * s, 32]], sky, 7);
					p.line([[8 * s, 18], [13 * s, 60], [17 * s, 98]], sky, 11);
					p.ellipse(8 * s, -16, 6, 12, sea, 0.99, 2);
					p.glow(8 * s, -16, 13 + 4 * sin(5 * t), sea, 0.78 * step(t, 2, 4));
				}
				for (let i = 0; i < 86; i++) {
					const y = 138 - frac(rnd(i) + t * 0.13) * 280;
					if (y > h) p.dot(116 * rnd(i + 4) - 58, y, 1.8 * rnd(i + 3), cyan, 0.83);
				}
				p.edge(0, -49, 0, -17, cyan, 2);
				p.bead(0, -46 + 28 * frac(t), 3, sea, step(t, 2.5, 4));
			});
		}
	},
	// 14 面壁与破壁
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 2, 5.6);
		for (let i = 0; i < 9; i++) {
			const a = (i * tau) / 9;
			const [x, y] = pol(0, 0, 125, a);
			p.bead(x, y, 5, cyan);
			const k = step(q, i / 14, (i + 4) / 14);
			p.line([[x, y], [x * 0.62, y * 0.62], [0, 0]], sunny, 1.5, k);
			for (let j = 0; j < 4; j++) {
				const [px, py] = pol(0, 0, 125, a + ((j + 1) * tau) / 9);
				p.edge(x, y, px, py, blue2, 1, 0.34);
			}
			p.dot(x * (1 - k), y * (1 - k), 3, orange);
		}
		p.target(0, 0, 65, cyan, t * 0.35);
		p.dot(0, 0, 45, night);
		p.line([[0, -23], [22, 0], [0, 23], [-22, 0]], sunny, 2, q, "#a65428");
		p.starburst(0, 0, 8, sunny, q);
		for (const s of [-1, 1]) {
			p.starburst(s * 232, 0, 9, s < 0 ? cyan : sunny);
			p.edge(s * 205, 0, s * 134, 0, sky, 1, 0.62);
		}
	},
	// 15 猜疑链
	(p, t) => {
		p.skyfield(t);
		for (const s of [-1, 1]) {
			p.sol(s * 193, 0, 23, t, 1, s < 0 ? cyan : orange);
			p.target(s * 193, 0, 48, sky, t * 0.18);
		}
		for (let j = 0; j < 10; j++) {
			const s = j % 2 ? 1 : -1;
			const h = 134 - j * 12;
			const q = step(t, 0.44 * j, 1.52 + 0.45 * j);
			const c = s > 0 ? sunny : cyan;
			const pt = (k: number): Pt => [-s * 193 * cos(k * PI), s * h * sin(k * PI)];
			p.line(samplePts(84, (v) => pt(v * q)), c, 1.44, 0.77);
			if (q < 1) {
				const [bx, by] = pt(q);
				p.bead(bx, by, 4, c);
			}
		}
		p.txt(0, 6, "?", pale, 22);
	},
	// 16 星舰地球
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0, 4.9);
		p.planet(-199 - 179 * q, 80, 112, t);
		p.ellipse(87, 0, 184, 118, cyan, 0.52 * q);
		const dx = [0, 1, 1, 2, 2];
		const dy = [0, -1, 1, -2, 2];
		for (let j = 0; j < 5; j++) {
			const x = 98 + 132 * q - dx[j] * 111;
			const y = dy[j] * (20 + 31 * q);
			p.edge(-200, y * 0.41, x, y, blue2, 0.9, 0.47);
			p.craft(x, y, -0.07, 1 - j * 0.065);
			if (j > 0) p.edge(x, y, 230, 0, sunny, 1, 0.67 * step(t, 4.2, 6));
		}
	},
	// 17 二向箔
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 1.03, 5.81);
		p.glow(0, 12, 214, cyan, 0.27);
		for (let j = 1; j <= 5; j++) p.ellipse(0, 0, j * 54, j * 25, blue2, 0.5, 1, -0.16);
		for (let i = 0; i < 16; i++) {
			const a = i * 2.41 + t * 0.14;
			const k = step(q, rnd(i) * 0.6, 0.63 + 0.36 * rnd(i));
			const r = 75 + 198 * rnd(i + 3);
			const x = r * cos(a);
			const y = r * 0.39 * sin(a) - 0.14 * x;
			p.tr(x, y, -0.17, 1, () => {
				p.g.scale(1 + k * 0.56, 1 - 0.81 * k);
				p.planet(0, 0, 9 + 17 * rnd(i + 9), t, i % 3 === 0);
			});
		}
		p.tr(0, 0, -0.17, 1, () => {
			p.g.scale(1, 0.97 - 0.86 * q);
			p.sol(0, 0, 48, t);
		});
		for (let j = 0; j < 14; j++) p.ellipse(0, 0, 28 + 290 * q - j, 11 + 117 * q, cyan, 0.22, 0.9, -0.17);
		p.panel(-20, -8, 40, 16, pale, pale, 1 - q);
	},
	// 18 曲率航迹
	(p, t) => {
		p.skyfield(t);
		const X = -258 + 526 * step(t, 0, 5.85);
		const at = (x: number, y: number): Pt => {
			const q = step(X, x - 43, x + 56) * Math.exp(-(y * y) / 2900);
			return [x + 12 * q * sin(x * 0.052), y * (1 - 0.68 * q) + q * 12 * sin(0.027 * x)];
		};
		for (let i = -10; i <= 10; i++) p.line(samplePts(120, (u) => at(u * 604 - 302, 13 * i)), cyan, 1, 0.49);
		for (let i = -19; i <= 19; i++) p.line(samplePts(65, (u) => at(16 * i, u * 260 - 130)), blue2, 1, 0.61);
		p.line(samplePts(120, (u) => at(-278 + (X + 278) * u, 0)), purple, 3, 0.85);
		p.craft(X, 0, 0, 1.09);
	},
	// 19 黑域
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0.2, 4.7);
		p.glow(0, 0, 168, blue2, 0.49);
		p.dot(0, 0, 137, night, 0.89);
		for (let i = 0; i < 17; i++) p.ellipse(0, 0, 109 + 1.7 * i, 109 + 1.7 * i, i % 4 ? blue2 : purple, 0.19 + 0.31 * q);
		p.sol(0, 0, 32, t);
		p.ellipse(0, 0, 94, 46, sky, 0.72, 1, -0.43);
		p.planet(82 * cos(t), 47 * sin(t) - 36 * cos(t), 12, t);
		for (let j = 0; j < 40; j++) {
			const a = j * 2.4;
			const r = 34 + 92 * (1 - Math.exp(-t * 0.25 * (0.5 + rnd(j) * 3)));
			const [x1, y1] = pol(0, 0, r - 12, a);
			const [x2, y2] = pol(0, 0, r, a);
			p.edge(x1, y1, x2, y2, sunny, 1, 0.57);
			p.dot(x2, y2, 1.4, white);
		}
	},
	// 20 阶梯计划
	(p, t) => {
		p.skyfield(t);
		p.tr(0, 0, -0.26, 1, () => {
			const u = clamp(t / 6);
			const x = -258 + 505 * pow(u, 1.38);
			const q = step(t, 4.18, 6);
			const y = 111 * q;
			p.edge(-300, 0, 306, 0, sky, 1, 0.5);
			for (let j = 0; j < 8; j++) {
				const X = j * 57 - 261;
				const d = step(x, X, X + 142);
				if (d === 0) p.bead(X, 0, 3, sky);
				else {
					p.starburst(X, 0, 15 * (1 - d), sunny);
					p.ellipse(X, 0, 7 + 42 * d, 12 + 84 * d, orange, 0.87 * (1 - d));
				}
			}
			p.tr(x, y, 0.48 * q, 1, () => {
				for (const s of [-1, 1]) {
					const broken = s < 0 ? 1 : 0;
					p.edge(-12, 47 * s, 39 - 46 * q * broken, s * q * 29 * broken, sky, 1.5);
				}
				for (let i = -8; i <= 8; i++) p.arc(68, 0, 87 + i, -3.76, -2.52, cyan, 1, 0.75);
				p.panel(36, -5, 21, 10, sunny);
				p.bead(48, 0, 4, sunny);
			});
		});
	},
	// 21 星环城
	(p, t) => {
		p.skyfield(t);
		p.planet(272, -136, 93, t);
		p.tr(0, 0, -0.22, 1, () => {
			for (let i = 0; i < 7; i++) p.ellipse(0, i * 4, 213, 89, cyan, 0.63);
			for (let i = 0; i < 96; i++) {
				const a = (i * tau) / 96 + t * 0.17;
				const x = 213 * cos(a);
				const y = 89 * sin(a);
				p.edge(x, y, x, y + 24, i % 7 ? blue2 : sunny, 3, 0.97);
				if (i % 6 === 0) {
					p.edge(0, 0, x, y, sky, 1.6);
					p.bead(x, y, 3.2, cyan);
					for (let j = 1; j < 6; j++) p.dot((x * j) / 6, (y * j) / 6, 1.5, sunny);
				}
			}
			p.planet(0, 0, 29, t);
			p.ellipse(0, 0, 49, 18, sky, 0.93, 2);
		});
	},
	// 22 小宇宙
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0.2, 5.1);
		for (const s of [-1, 1]) {
			const x = s * 159;
			const R = s < 0 ? 124 : 96;
			p.glow(x, 0, R * 1.34, s < 0 ? cyan : sea, 0.21);
			p.ellipse(x, 0, R, R, sky, 0.73);
			for (let j = 0; j < 7; j++) p.ellipse(x, 0, R, R * (0.18 + j * 0.112), s < 0 ? cyan : sea, 0.4, 1, t * 0.1 + j * 0.43);
		}
		for (let i = 0; i < 430; i++) {
			const a = i * 2.4;
			const d = sqrt(rnd(i));
			const k = step(q, rnd(i + 7) * 0.65, 0.32 + 0.67 * rnd(i + 7));
			const h = (1 - 0.83 * sin(PI * k)) * d;
			p.dot(mix(159, -159, k) + (88 + 32 * k) * cos(a) * h, 113 * h * sin(a), 2 * rnd(i + 82), i % 4 ? cyan : sunny, 0.96);
		}
		p.glow(135, -12, 32, sea, 0.6);
		p.ellipse(135, -12, 19, 19, sea, 0.9, 2);
		p.starburst(135, -12, 4, sea);
		p.tr(190, 18, 0.6, 1, () => {
			p.panel(-6, -11, 12, 22, sky);
			p.panel(-3, -17, 6, 6, sunny);
		});
	},
	// 23 肥皂船
	(p, t) => {
		p.skyfield(t, 86);
		p.sol(141, -57, 32, t);
		p.glow(0, 44, 210, sea, 0.15);
		const x = -182 + 348 * step(t, 0, 6);
		for (let i = 0; i < 30; i++) {
			p.line(samplePts(168, (u) => {
				const X = 675 * u - 337;
				return [X, 22 + i * 4 + 3 * sin(32 * u + t * 2 + i) + 9 * step(x, X, X + 49) * sin((x - X) * 0.1 + i * 0.7) * Math.exp(-i / 8)];
			}), i % 4 ? blue2 : cyan, 1, 0.67);
		}
		p.tr(x, 20 + 3 * sin(2 * t), 0.04 * cos(t * 2), 1, () => {
			p.line([[-86, -32], [-52, 0], [50, 0], [95, -35], [0, -10]], cyan, 1.7, 1, "#397bc3");
			p.line([[-54, -16], [-6, -80], [33, -19], [0, -10]], pale, 1, 1, "#b5e0ff");
			p.line([[-6, -80], [0, -10], [33, -19]], pale, 1, 1, "#4d8ed6");
			p.bead(-56, -2, 4, sea);
			for (let j = 0; j < 56; j++) p.dot(-56 - rnd(j) * 175, rnd(j + 80) * 26, 1 + 1.6 * sin(j + t * 3), sea, 0.63);
		});
	},
	// 24 四维透视
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 1.2, 5.45);
		const pt = (i: number, j: number, k: number): Pt => {
			const a = 0.32 + t * 0.24;
			const x = i * 74 * cos(a) + k * 74 * sin(a);
			const z = k * 74 * cos(a) - i * 74 * sin(a);
			return [x, j * 67 + 0.41 * z];
		};
		for (const s of [-1, 1]) {
			for (const v of [-1, 1]) {
				for (const w of [-1, 1]) {
					const [qx, qy] = pt(s, v, w);
					p.dot(qx, qy, 3, cyan);
					for (const [Px, Py] of [pt(-s, v, w), pt(s, -v, w), pt(s, v, -w)]) p.edge(qx, qy, Px, Py, sky, 1.42, 0.72);
				}
			}
		}
		for (let i = 0; i < 7; i++) p.ellipse(0, 0, 47, 12 + i * 4, purple, 0.66, 1, t * 0.22 + i * 0.46);
		const x = 211 * q;
		const y = -86 * sin(q * PI);
		p.starburst(x, y, 10, sunny);
		p.target(x, y, 32, sunny, t);
		p.glow(x, y, 68, orange, 0.35);
		for (let j = 0; j <= 26; j++) {
			const k = (j * q) / 26;
			p.dot(211 * k, -86 * sin(k * PI), 1.6, sunny, 0.8);
		}
	},
	// 25 三日连珠
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0, 4.9);
		for (const j of [-1, 1, 0]) p.sol(j * (180 - 166 * q), -57 + j * 38 * (1 - q), j ? 41 : 48, t, 1, j < 0 ? cyan : orange);
		for (let j = 0; j < 23; j++) p.line(samplePts(100, (u) => [u * 700 - 350, 104 + j * 4 - q * 38 * Math.exp(-(((u - 0.5) * 8) ** 2)) + 4 * sin(u * 42 + t + j)]), j % 4 ? blue2 : cyan, 1.1, 0.85);
		for (let j = 0; j < 349; j++) {
			const k = step(t, 2 + 1.73 * rnd(j), 6);
			const x = rnd(j + 90) * 610 - 305;
			p.dot(x * (1 - 0.25 * k), 109 - k * (32 + 135 * rnd(j + 37)), 0.5 + 2 * rnd(j + 14), cyan, k * 0.85);
		}
	},
	// 26 三日凌空
	(p, t) => {
		const q = step(t, 0, 5.3);
		p.skyfield(t, 164);
		p.glow(0, 69, 298, "#fc4e26", 0.2 + 0.46 * q);
		for (const i of [1, -1, 0]) {
			const k = step(t, i + 1, 4.8 + i * 0.68);
			p.sol(174 * i, 96 - 147 * k - (i === 0 ? 26 : 0), i ? 33 : 52, t, 1, i === 1 ? "#ff6c3c" : orange);
		}
		const fills = ["#b04724", "#6c302b", "#3f2231", "#1f1c31", "#090f22"];
		for (let i = 0; i < 5; i++) {
			const h = 63 + i * 25;
			const pts = samplePts(210, (k) => [k * 704 - 352, h - 16 * sin(k * 10 + i * 7) - 13 * cos(k * 21 + i) - 6 * sin(k * 75) - rnd(i * 211 + Math.floor(210 * k)) * 5]);
			p.line(pts.concat([[351, 180], [-351, 180]]), orange, 1.1, 1, fills[i]);
		}
		for (let i = 0; i < 70; i++) {
			const x = rnd(i) * 675 - 337;
			const y = 116 - frac(rnd(i + 6) + t * 0.19) * 120;
			p.dot(x + 9 * sin(t + i), y, 1.3 * rnd(i + 15), sunny, 0.75 * q);
		}
	},
	// 27 恒纪元与乱纪元
	(p, t) => {
		p.skyfield(t);
		const k = step(t, 1.75, 5.51);
		const f = (v: number): Pt => {
			const a = 2.54 * v;
			const q = step(v, 1.75, 5.51);
			return [mix(-123 + 96 * cos(a), 162 + 55 * cos(a * 0.6), q), mix(49 * sin(a), 81 * sin(a * 0.62), q)];
		};
		p.ellipse(-123, 0, 96, 49, sky, 0.55 * (1 - k));
		p.trace(f, t, cyan, 2.45);
		p.sol(-123, 0, 24, t);
		p.sol(246 - 143 * k, -76 + 58 * k, 28, t, 1, cyan);
		p.sol(290 - 69 * k, 77, 17, t);
		const [px, py] = f(t);
		p.planet(px, py, 14, t);
		p.line(samplePts(194, (u) => [523 * (u - 0.5), 133 - (9 + 13 * k) * sin(37 * u + k * 4 * cos(17 * u))]), cyan, 1, 0.78);
	},
	// 28 脱水与浸泡
	(p, t) => {
		const q = step(t, 0, 2.26) * (1 - step(t, 3.3, 5.86));
		p.skyfield(t, 84);
		p.glow(0, 8, 182, sea, 0.16);
		const surface = (u: number, v: number): Pt => {
			const k = u * PI;
			const a = sin(k);
			const w = cos(v * PI);
			const x = (u - 0.5) * (366 - 259 * q);
			return [x + w * a * 24, -a * 97 * w * (1 - q * 0.86) + 12 * cos(k * 10) * a * q + sin(u * tau + t) * 8 + 18 * sin(k * 2)];
		};
		for (let j = 0; j < 60; j++) {
			const c = j % 4 ? sea : cyan;
			p.line(samplePts(80, (u) => surface(u, j / 60)), c, j % 4 ? 0.75 : 1.38, 0.29 + 0.35 * sin((j / 60) * PI));
		}
		for (let i = 0; i <= 20; i++) p.line(samplePts(30, (v) => surface(i / 20, v)), cyan, 1, 0.54);
		for (let i = 0; i < 102; i++) {
			const [x, y] = surface(rnd(i), rnd(i + 41));
			const h = clamp(q * 1.23 - rnd(i + 90) * 0.23);
			const a = i * 2.4 + t * 0.14;
			p.dot(mix(x, 242 * cos(a), h), mix(y, 133 * sin(a), h), 0.8 + rnd(i) * 1.65, cyan, 0.69);
		}
		const r = step(t, 2.52, 3.55);
		if (r > 0) {
			const y = 147 - 255 * r;
			p.panel(-288, y, 576, 152 - y, cyan, "#14698f", 0.26);
			p.edge(-288, y, 288, y, cyan, 1.3, 0.88);
		}
		for (let j = 0; j < 3; j++) {
			const a = step(t, 3.48 + j * 0.25, 5.6 + j * 0.12);
			p.ellipse(0, 4, 276 * a, 103 * a, cyan, (1 - a) * 0.64, 1.2);
		}
	},
	// 29 智子干扰实验
	(p, t) => {
		p.skyfield(t, 108);
		for (const s of [-1, 1]) {
			for (let i = 0; i < 6; i++) p.ellipse(129 * s, 0, 121 + i * 4, 87 + i * 3, blue2, i % 2 ? 0.38 : 0.17, 1.3);
		}
		const q = frac(t / 3);
		if (t >= 3) {
			const z = step(q, 0.01, 0.43);
			p.bead(0, 102 * (1 - z), 7, rose);
			p.target(0, 102 * (1 - z), 15, rose, t);
			p.txt(0, 136, "结果偏离对照", rose);
		}
		for (const s of [-1, 1]) {
			const a = PI * step(q, 0.02, 0.49);
			for (let i = 0; i < 25; i++) {
				const b = a - i * 0.031;
				p.dot(s * (129 + 129 * cos(b)), s * 91 * sin(b), 3 - i * 0.1, s > 0 ? cyan : orange, 0.85 - i * 0.031);
			}
			p.bead(s * (129 + 129 * cos(a)), s * 91 * sin(a), 6, s > 0 ? cyan : orange, 1 - step(q, 0.48, 0.53));
		}
		const h = step(q, 0.48, 0.96);
		if (h > 0) {
			const cols = [cyan, purple, orange, sea];
			for (let i = 0; i < 56; i++) {
				const a = rnd(i + Math.floor(t / 3) * 57) * tau;
				const R = 35 + rnd(i + 190) * 182;
				const path = samplePts(26, (k) => [R * k * h * cos(a + k * h * sin(i)), 0.64 * R * k * h * sin(a + k * h * sin(i))]);
				p.line(path, cols[i % 4], 1.3, 1 - h * 0.84);
				const last = path[path.length - 1];
				p.dot(last[0], last[1], 2, white, 1 - h);
			}
		}
		p.glow(0, 0, 80, cyan, 0.2 + 0.55 * sin(h * PI));
		p.target(0, 0, 29, cyan, t * 0.24);
	},
	// 30 监听员
	(p, t) => {
		for (let i = 0; i <= 28; i++) p.edge(-245 + i * 17.5, -99, -245 + i * 17.5, 99, blue2, 0.75, 0.2);
		for (let i = -5; i <= 5; i++) p.edge(-245, i * 20, 245, i * 20, blue2, 0.75, 0.2);
		const x = -248 + 496 * step(t, 0, 3.4) - 496 * step(t, 3.4, 6);
		p.txt(0, 137, t < 3.4 ? "接收连接" : "核验范围", t < 3.4 ? cyan : sunny, 15);
		for (let i = 0; i < 158; i++) {
			const a = (i / 157 - 0.5) * 486;
			const k = step(t, 1.2, 4.3);
			const h = 4 + (0.4 + 0.6 * rnd(i)) * (27 + 10 * sin(i * 77 + t * 5)) * (1 - k * 0.7) + 83 * Math.exp(-(cos(i * 0.09) ** 2) * 9) * k;
			p.edge(a, -h, a, h, a < x ? cyan : blue2, 1.9, a < x ? 0.91 : 0.42);
		}
		p.edge(x, -114, x, 114, sunny, 1.65);
		p.bead(x, 0, 5, sunny);
		for (let j = 0; j < 3; j++) p.arc(-257, 0, 30 + j * 24, 2.28, 4.01, cyan, 1.6, 0.42 + 0.32 * sin(t * 3 - j));
	},
	// 31 倒计时
	(p, t) => {
		p.skyfield(t, 90);
		const u = t / 6;
		for (let i = 0; i < 90; i++) {
			const a = (i * tau) / 90 - PI / 2;
			const r = i % 5 ? 125 : 135;
			p.edge(117 * cos(a), 117 * sin(a), r * cos(a), r * sin(a), i < 90 * u ? muted : orange, 2, i < 90 * u ? 0.45 : 0.93);
		}
		p.arc(0, 0, 106, -PI / 2 + u * tau, 1.5 * PI, orange, 2);
		p.glow(0, 0, 157, orange, 0.19);
		p.g.save();
		p.g.textAlign = "center";
		p.g.fillStyle = "#ffd6aa";
		p.g.font = "300 68px Menlo,monospace";
		p.g.fillText("0" + Math.max(1, 7 - Math.floor(t)), 0, 16);
		p.g.font = "12px Menlo";
		p.g.fillText("−  T I M E  −", 0, 53);
		p.g.restore();
	},
	// 32 射手与农场主
	(p, t) => {
		p.skyfield(t, 62);
		for (let i = 0; i <= 12; i++) {
			const x = -259 + i * 43;
			p.edge(x, -100, x, -54, sky, 0.7, 0.34);
			p.dot(x, -82, 5, night);
			p.ellipse(x, -82, 6, 6, sunny, step(t, 0.13 * i, 0.13 * i + 0.31), 1.6);
		}
		for (let j = 0; j < 5; j++) p.line(samplePts(100, (k) => [-265 + k * 530, 70 - j * 17 - 43 * sin(k * 7)]), cyan, j === 2 ? 1.8 : 0.74, j === 2 ? 0.84 : 0.36);
		for (let i = 0; i <= 12; i++) {
			const x = -259 + i * 43;
			const y = 36 - 43 * sin(((x + 265) / 530) * 7);
			const q = step(t, i * 0.36, i * 0.36 + 0.56);
			const r = step(t, 4.52, 5.49);
			p.bead(x, y - (i === 12 ? r * 124 : 0), 5, i === 12 ? orange : cyan, q);
			if (i === 12) {
				p.edge(x, y, x, y - r * 124, orange, 1.1, r);
				p.target(x, y - r * 124, 18, orange, t * 0.2);
			} else p.edge(x, y, x, 121, blue2, 1, q * 0.45);
		}
		p.edge(-286, 121, 287, 121, blue2, 1, 0.52);
	},
	// 33 黑暗森林
	(p, t) => {
		p.skyfield(t, 145);
		const q = step(t, 0.9, 3.6);
		p.glow(0, 13, 220, "#23add0", 0.23 + 0.4 * q);
		const cols = ["#193859", "#112e46", "#0c1c36", "#050917"];
		for (let j = 0; j < 4; j++) {
			const c = cols[j];
			const X = 46 + j * 34;
			for (let i = -13; i <= 13; i++) {
				if (!i) continue;
				const s = Math.sign(i);
				const x = i * 27 + 8 * sin(i * 3.22 + j) + s * X + t * (j + 1) * 0.85;
				const h = Math.min(320, 63 + abs(x) * 0.61 + 72 * rnd(i + j * 33));
				const y = 80 + j * 36;
				for (let k = 0; k < 7; k++) {
					const a = k / 7;
					const w = (a + 0.38) * h * 0.118;
					p.line([[x, y - h + a * h * 0.59], [x - w, y - h + a * h * 0.59 + 0.34 * h], [x + w, y - h + a * h * 0.59 + 0.34 * h]], c, 0, 1, c);
				}
				p.edge(x, y - h * 0.45, x, y, c, 5);
			}
			p.line(samplePts(60, (k) => [k * 700 - 350, 58 + j * 33 + 9 * sin(k * 9 + j * 1.4)]).concat([[350, 175], [-350, 175]]), c, 0, 1, c);
		}
		p.starburst(6, 31, 4 + 4 * q, sunny, 0.48 + q * 0.52);
		for (let i = 0; i < 3; i++) {
			const r = clamp((t - 1 - i * 0.73) / 3.8);
			p.ellipse(6, 31, r * 237, r * 115, cyan, 0.54 * sin(r * PI), 1.12);
		}
		for (const [a, b] of [[-175, -53], [241, 17], [-95, -108]] as Pt[]) p.starburst(a, b, 3, orange, step(t, 3.5, 5.6));
	},
	// 34 技术爆炸
	(p, t) => {
		const grow = (x: number, y: number, l: number, a: number, n: number, start: number) => {
			if (n <= 0 || t < start) return;
			const d = step(t, start, start + n * 0.12);
			const X = x + l * cos(a) * d;
			const Y = y + l * sin(a) * d;
			p.edge(x, y, X, Y, n > 4 ? cyan : n > 2 ? sea : sunny, 0.45 + n * 0.37, 0.83);
			if (d > 0.45) p.dot(X, Y, n * 0.58 + 0.4, n > 2 ? cyan : sunny, 0.9);
			if (n < 3 && d > 0.8) p.glow(X, Y, 6, sunny, 0.3);
			if (d > 0.78) {
				for (const s of [-1, 1]) grow(X, Y, l * 0.714, a + s * (0.37 + 0.25 * sin(n * 3 + s + t * 0.1)), n - 1, start + n * 0.12);
			}
		};
		p.skyfield(t, 80);
		p.edge(76, -105, 76, 105, sky, 1, 0.65);
		p.starburst(76, -105, 5, sunny);
		p.g.save();
		p.g.scale(1, 0.455);
		for (const s of [-1, 1]) grow(-249, 0, 148, s * 0.18, 9, 0);
		p.g.restore();
	},
	// 35 咒语
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 0, 3.61);
		const r = step(t, 3.4, 5.45);
		for (const a of [-0.16, 0.33, 1.16]) p.ellipse(0, 0, 199, 58, cyan, 0.29, 0.91, a * 0.66);
		const pts: Pt[] = [[-182, 32], [-80, -75], [31, 71], [104, -55], [194, -95], [208, 52], [104, -55]];
		for (let i = 1; i < pts.length; i++) {
			const s = step(q, (i - 1) / 6, i / 6);
			const [x, y] = pts[i - 1];
			const [X, Y] = pts[i];
			p.edge(x, y, mix(x, X, s), mix(y, Y, s), cyan, 1.18, 0.89);
			p.starburst(x, y, 4);
		}
		const x = mix(-187, 104, q);
		const y = mix(32, -55, q);
		p.target(x, y, 83 - 46 * q, sunny, t * 0.7);
		p.edge(x, -143, x, 143, sunny, 0.83, 0.5);
		p.edge(-280, y, 280, y, sunny, 0.83, 0.52);
		p.sol(-182, 32, 15, t);
		for (let j = 0; j < 5; j++) {
			const u = step(t, 3.1 + j * 0.22, 5.3 + j * 0.23);
			p.ellipse(-182, 32, 440 * u, 176 * u, orange, 0.76 * sin(PI * u), 1.55);
		}
		p.txt(104, -110, "187J3X1", sunny, 14, q);
		p.glow(104, -55, 73, sunny, r * 0.69);
		p.starburst(104, -55, 7, sunny);
	},
	// 36 冬眠与苏醒
	(p, t) => {
		const q = step(t, 0, 2.38) * (1 - step(t, 3.1, 6));
		for (let j = 0; j < 160; j++) {
			const r = 23 + 208 * rnd(j);
			const a = j * 2.4 + t * 0.22;
			p.arc(0, 0, r, a, a + 0.035 + 0.63 * q * rnd(j + 63), sky, 0.58 + rnd(j), 0.44);
		}
		p.g.save();
		p.g.beginPath();
		p.g.arc(0, 0, 122, 0, tau);
		p.g.clip();
		for (let j = 0; j < 14; j++) {
			const a = (j * tau) / 14;
			const x = 122 * cos(a);
			const y = 122 * sin(a);
			const len = q * (65 + rnd(j) * 59);
			p.edge(x, y, x - len * cos(a), y - len * sin(a), pale, 2.25, 0.94);
			for (let k = 1; k < 9; k++) {
				for (const s of [-1, 1]) {
					const h = k / 10;
					const X = x - h * len * cos(a);
					const Y = y - h * len * sin(a);
					const d = a + s * 0.89;
					const l = (1 - h) * len * 0.48;
					p.edge(X, Y, X - l * cos(d), Y - l * sin(d), cyan, 1.56, 0.91);
					for (let z = 1; z < 5; z++) {
						const u = X - z * l * 0.19 * cos(d);
						const v = Y - z * l * 0.19 * sin(d);
						p.edge(u, v, u - l * 0.18 * cos(a), v - l * 0.18 * sin(a), sky, 0.85, 0.9);
					}
				}
			}
		}
		p.glow(0, 0, 154, cyan, 0.34 * q);
		p.g.restore();
		for (const r of [122, 127, 139]) p.ellipse(0, 0, r, r, cyan, 0.7, r === 127 ? 3.4 : 1);
		p.starburst(0, 0, 8, white, 1 - q);
	},
	// 37 无处不在的屏幕
	(p, t) => {
		p.skyfield(t, 57);
		const cols = [cyan, purple, sea];
		for (let j = 2; j >= 0; j--) {
			const q = step(t, 0.35 + j * 0.53, 3.01 + j * 0.68);
			const x = (j - 1) * 162 * q;
			const y = (j - 1) * -24 * q;
			const at = (u: number, v: number): Pt => [x + u * 151 + 23 * v, y + v * 167 + u * 29];
			const c = cols[j];
			p.line([at(-0.5, -0.5), at(0.5, -0.5), at(0.5, 0.5), at(-0.5, 0.5)], c, 1.24, 0.93, "#102645");
			for (let i = 0; i < 5; i++) p.line([at(-0.4, -0.36 + 0.072 * i), at(-0.39 + 0.77 * rnd(i + 51 * j), -0.36 + 0.072 * i)], c, 3, 0.65);
			if (j === 1) {
				for (let i = 0; i < 12; i++) p.line([at(i * 0.07 - 0.4, 0.4), at(i * 0.07 - 0.4, 0.3 - 0.3 * rnd(i) * (0.5 + 0.5 * sin(t * 3 + i)))], c, 5, 0.94);
			} else {
				p.line(samplePts(60, (k) => at(k * 0.8 - 0.4, 0.2 + sin(k * 13 + t) * 0.105)), c, 1.76);
			}
			const [bx, by] = at(-0.4 + 0.8 * frac(t * 0.48 + j * 0.3), -0.5);
			p.bead(bx, by, 3, c);
		}
	},
	// 38 思想钢印
	(p, t) => {
		p.skyfield(t);
		const q = step(t, 1, 3.2);
		for (let i = -13; i <= 13; i++) {
			for (let j = -6; j <= 6; j++) {
				const x = i * 19 + j * 4;
				const y = j * 17 - i * 2;
				if (hypot(x, y) > 73) {
					p.panel(x, y, 9, 8, blue2, "#1c4876", 0.57);
					p.dot(x, y, 1.6, cyan);
				}
			}
		}
		for (let j = 0; j < 6; j++) p.arc(0, 0, 46 + j * 3, t * 0.24 + j, t * 0.24 + j + 4, orange, 1.4, 0.88);
		p.glow(0, 0, 95, orange, 0.61);
		p.edge(-23, 0, 23, 0, sunny, 6);
		p.edge(0, -22, 0, 22, sunny, 6, 1 - q);
		p.txt(0, 148, q < 1 ? "偏好规则作用域" : "可逆记忆 · 随时撤销", pale, 14);
	},
	// 39 引力波广播
	(p, t) => {
		p.skyfield(t, 100);
		const at = (x: number, y: number): Pt => {
			const r = hypot(x, y);
			const d = 0.22 * sin(r * 0.076 - t * 3.2) * Math.exp(-r / 233);
			return [x * (1 + d), y * (1 - d)];
		};
		for (let i = -9; i <= 9; i++) p.line(samplePts(84, (k) => at(544 * k - 272, i * 14)), cyan, 0.83, 0.5);
		for (let i = -17; i <= 17; i++) p.line(samplePts(54, (k) => at(i * 16, k * 252 - 126)), blue2, 0.93, 0.58);
		for (let j = 0; j < 5; j++) {
			const r = frac(t * 0.32 + j * 0.2) * step(t, 0.7, 2.11);
			p.line(samplePts(120, (u) => at(r * 263 * cos(u * tau), r * 140 * sin(u * tau))), cyan, 1.65, 1 - r);
		}
		p.craft(0, 0, -0.18, 1.7, sunny);
		p.txt(0, 149, "合并事件波前", sky, 13, step(t, 0.5, 1.5));
	},
	// 40 群星计划
	(p, t) => {
		p.skyfield(t, 380);
		const ps: Pt[] = [[-235, -23], [-174, 38], [-83, 8], [-16, -84], [43, -23], [139, -58], [203, 31], [99, 80], [43, -23]];
		for (let i = 1; i < ps.length; i++) {
			const q = step(t, (i - 1) * 0.48, i * 0.48);
			const [a, b] = ps[i - 1];
			const [x, y] = ps[i];
			p.edge(a, b, mix(a, x, q), mix(b, y, q), cyan, 1.35, 0.78);
			p.starburst(x, y, 3 + (i % 3), white, 0.6 + 0.4 * q);
		}
		const q = step(t, 3.9, 5.1);
		p.starburst(139, -58, 5 + 7 * q, sunny);
		p.txt(139, -116, "DX3906", sunny, 14, q);
		if (q) p.target(139, -58, 61 - 22 * q, sunny, t);
	},
	// 41 执剑人
	(p, t) => {
		p.skyfield(t, 80);
		p.glow(0, 0, 165, orange, 0.19);
		for (let i = 0; i < 5; i++) {
			const r = 61 + i * 18;
			const a = (1 - step(t, 0.45 * i, 2.5 + 0.44 * i)) * (i % 2 ? -1 : 1) * (1 + i * 0.51);
			for (let j = 0; j < 6; j++) {
				const h = a + (j * PI) / 3;
				p.arc(0, 0, r, h + 0.04, h + 0.98, i % 2 ? muted : cyan, i % 2 ? 3.4 : 1.6, 0.85);
				p.dot(r * cos(h), r * sin(h), 3, sunny);
			}
			for (let k = 0; k < 60; k++) {
				const x = a + (k * tau) / 60;
				p.edge((r - 7) * cos(x), (r - 7) * sin(x), (r - 4) * cos(x), (r - 4) * sin(x), cyan, 0.8, 0.62);
			}
		}
		p.dot(0, 0, 43, "#633326");
		p.ellipse(0, 0, 43, 43, orange, 0.89, 2);
		const h = step(t, 0, 3.5);
		for (const j of [-1, 1]) {
			p.edge(174 * j, 0, 253 * j, 0, sky, 1);
			p.starburst(219 * j, 0, 9, cyan, j < 0 ? 1 - h : h);
		}
		p.bead(-219 + 438 * h, -72 * sin(h * PI), 5, sunny);
		p.ellipse(0, 0, 31, 31, sunny, 0.94, 2);
		p.txt(0, 158, "等待明确决定", sky, 13);
		p.dot(0, 9, 3, night);
	},
	// 42 智子盲区
	(p, t) => {
		const x = 15;
		const y = 0;
		for (let j = -6; j <= 6; j++) {
			for (let i = -15; i <= 15; i++) {
				const X = i * 18;
				const Y = j * 18;
				const q = step(hypot(X - x, Y - y), 72, 104);
				p.edge(X, Y, X + 17, Y, blue2, 0.9, 0.46 * q);
				p.edge(X, Y, X, Y + 17, blue2, 0.9, 0.44 * q);
				p.dot(X, Y, 1.53, cyan, q);
			}
		}
		for (let i = 0; i < 5; i++) p.arc(x, y, 84 + i * 4, t + i * 1.2, t + i * 1.2 + 1.54, cyan, 1, 0.58);
		const h = t * 90 - 255;
		const lost = h >= -69;
		p.edge(-271, 0, h, 0, cyan, 2, lost ? 0 : 1);
		p.bead(h, 0, 5, lost ? orange : cyan);
		p.txt(0, 147, lost ? "不可观测区间" : "观测同步中", lost ? sunny : cyan, 13);
		for (let i = -120; i < 120; i++) {
			const q = step(hypot(h - x, i - y), 76, 95);
			p.edge(h, i, h, i + 1, sea, 2, q);
		}
	},
	// 43 三个童话
	(p, t) => {
		p.skyfield(t, 80);
		const q = 0.13 * step(t, 0.54, 4.78);
		const cols = [cyan, sunny, sea];
		for (let j = 2; j >= 0; j--) {
			const x = (j - 1) * 174 * (1 - q);
			const y = 20 * sin((1 - q) * PI + j * PI * 0.66) * (1 - q);
			const c = cols[j];
			p.tr(x, y, (j - 1) * 0.16 * (1 - q), 1, () => {
				p.line([[-78, -107], [78, -107], [78, 107], [-78, 107]], c, 1.25, 0.95);
				for (let k = 0; k < 4; k++) p.edge(-67, 76 + k * 6, -26 + k * 16, 76 + k * 6, c, 0.94, 0.55);
				if (j === 0) {
					for (let i = 0; i < 5; i++) p.line(samplePts(50, (v) => [126 * v - 63, 33 + 6 * i + 4 * cos(v * 16 + t * 3 + i)]), c, 1.48, 0.82);
				} else if (j === 1) {
					p.line([[-50, -5], [0, -32], [55, -5], [0, -16]], c, 1.4, 0.87, "#bf6d40");
					p.line([[-50, -5], [55, -5], [24, 29], [-26, 29]], sunny, 1.6, 0.97, "#864637");
				} else {
					for (let i = 0; i < 4; i++) p.arc(0, 6, 49 + i * 8, PI + 0.31, 2 * PI - 0.31, c, 1.5, 0.91);
					p.starburst(0, -54, 6, c);
				}
			});
		}
		if (q > 0.08) p.glow(0, 0, 144, cyan, 0.26 * step(q, 0.08, 0.13));
	},
	// 44 掩体计划
	(p, t) => {
		p.skyfield(t, 181);
		p.sol(-254, -12, 39 + 41 * step(t, 3, 5.8), t);
		for (let j = 0; j < 12; j++) {
			const q = step(t, 2.93 + 0.12 * j, 4.51 + 0.12 * j);
			for (const s of [-1, 1]) p.edge(-236 + 495 * q, s * (68 + 85 * q), -210 + 495 * q, s * (72 + 85 * q), sunny, 2, sin(q * PI));
		}
		for (let j = -6; j <= 6; j++) p.edge(-239, -12, -48, 15 * j, orange, 1, 0.29);
		p.line([[-41, -91], [330, -33], [330, 87], [-37, 99]], blue2, 0.78, 0.36, "#010512");
		p.ellipse(-27, 0, 233, 91, cyan, 0.51, 0.9);
		p.planet(-24, 0, 96, t, true);
		for (let j = 0; j < 5; j++) {
			const a = -1.64 + step(t, 0.04 + j * 0.33, 4.51 + j * 0.34) * 1.56 + j * 0.118;
			const x = -27 + 233 * cos(a);
			const y = 91 * sin(a);
			p.bead(x, y, 4, j === 4 ? orange : cyan);
			p.ellipse(x, y, 12, 5, sky, 0.98, 1, -0.39);
		}
	},
	// 45 文明的石刻
	(p, t) => {
		p.skyfield(t, 145);
		const f = (u: number, v: number): Pt => [409 * u - 79 * v, 221 * v + 33 * u];
		const q = step(t, 0.08, 5.11);
		for (const d of [15, 11, 6, 0]) {
			const corners: Pt[] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
			p.line(corners.map(([u, v]) => {
				const [x, y] = f(u, v);
				return [x, y + d];
			}), muted, 1, 0.97, d ? "#142741" : "#314359");
		}
		for (let i = 0; i < 1700; i++) {
			const [dx, dy] = f(rnd(i) - 0.5, rnd(i + 79) - 0.5);
			p.dot(dx, dy, rnd(i + 1) * 1.35, ice, 0.16);
		}
		const glyphs: Pt[][] = [
			[[0, 0], [0.72, 0], [0, 0.58], [0.72, 0.58]],
			[[0, 0.61], [0.4, 0], [0.74, 0.61]],
			[[0, 0], [0, 0.62], [0.71, 0.62]],
			[[0, 0], [0.48, 0.62], [0.74, 0.2]],
		];
		for (let i = 0; i < 144; i++) {
			const a = clamp(144 * q - i);
			const u = (i % 18) * 0.05 - 0.439;
			const v = Math.floor(i / 18) * 0.09 - 0.38;
			if (a <= 0) break;
			const pts = glyphs[Math.floor(rnd(i + 63) * 4)].map(([x, y]) => f(u + 0.05 * x, v + 0.09 * y));
			p.line(pts, night, 3.5, 0.91);
			p.line(pts.map(([x, y]) => [x, y + 1]), sunny, 1.34, 0.82);
			if (a < 1) p.starburst(pts[2][0], pts[2][1], 6, sunny);
		}
	},
	// 46 太空前哨
	(p, t) => {
		p.skyfield(t, 164);
		p.planet(-253, 89, 107, t);
		const X = 335 - 94 * t;
		p.edge(X, -126, X + 29, -126, orange, 2);
		p.bead(X, -126, 5, orange);
		p.edge(X - 32, -145, X - 32, -103, cyan, 2);
		p.txt(21, 148, "本机前哨与能力边界", sky, 13);
		for (let j = 0; j < 3; j++) {
			const x = -124 + j * 141;
			const y = -28 + sin(j * 2.89 + t * 0.37) * 81;
			for (let i = 0; i < 3; i++) {
				const a = frac(0.39 * t - j * 0.25 + i / 3);
				p.arc(x, y, 117 * (1 - a), -1.4, 1.4, cyan, 1.48, a);
			}
			p.tr(x, y, -0.38 + 0.16 * t, 1, () => {
				for (const s of [-1, 1]) {
					p.edge(0, 0, 44 * s, 0, sky, 2.9);
					for (let i = 0; i < 5; i++) {
						const px = s * (17 + 8 * i);
						p.line([[px, -13], [px + 6, -13], [px + 6, 13], [px, 13]], cyan, 0.85, 1, "#215594");
					}
				}
				p.dot(0, 0, 11, sunny);
				p.edge(0, -7, 0, -26, pale, 2);
				p.arc(0, -29, 13, 0, PI, white, 2.47);
				p.bead(0, -29, 3, orange);
			});
		}
	},
	// 47 光粒打击
	(p, t) => {
		p.skyfield(t, 147);
		const q = step(t, 0, 2.09);
		const r = step(t, 2, 6);
		const x = 89;
		if (q < 1) {
			for (let i = 0; i < 43; i++) p.dot(-299 + 388 * q - i * 4, 31 - 31 * q + i * 0.32, 3 - 0.054 * i, cyan, 1 - i / 43);
		}
		if (r < 0.99) p.sol(x, 0, 53 * (1 - r) + 4, t, 1 - r * 0.6);
		if (r > 0) {
			const R = 51 + 116 * sqrt(r);
			p.ellipse(x, 0, R * 1.37, R * 0.51, cyan, 0.89 * (1 - r), 1.55, -0.19);
			for (let i = 0; i < 580; i++) {
				const a = i * 2.3999;
				const d = 41 + r * (23 + rnd(i) * 123);
				const b = d + 8 * sin(i) * r;
				const Y = d * 0.85 * sin(a);
				const X = d * cos(a) * 1.19;
				p.edge(x + X, Y, x + b * cos(a) * 1.19, b * 0.85 * sin(a), i % 4 ? orange : cyan, 1.52, 0.85 - r * 0.48);
				p.dot(x + X, Y, 0.4 + 1.37 * rnd(i + 7), i % 3 ? sunny : rose, 0.86 - r * 0.33);
			}
			p.glow(x, 0, 124, orange, 0.49 * (1 - r));
			p.dot(x, 0, 12 * r, night);
		}
	},
	// 48 死线与慢雾
	(p, t) => {
		const q = step(t, 1.21, 5.23);
		p.skyfield(t, 250);
		p.g.save();
		p.g.rotate(-0.24);
		const f = (x: number) => q * (31 + 63 * Math.exp(-(x * x) / 23999));
		for (let i = 0; i < 38; i++) {
			const z = (i / 37) * 2 - 1;
			p.line(samplePts(94, (u) => {
				const x = u * 620 - 310;
				return [x, f(x) * (z + 0.08 * cos(u * 15 + 4 * z + t * 0.67))];
			}), i % 3 ? blue2 : purple, 2.4, 0.11 + 0.084 * sin(i + t));
		}
		for (let i = 0; i < 310; i++) {
			const x = 620 * (rnd(i + 73) - 0.5);
			const y = f(x) * (2 * rnd(i) - 1);
			p.dot(x, y, 1.63 * rnd(i + 49), cyan, 0.55 * q);
		}
		for (let j = 0; j < 20; j++) {
			const y = 13 * j - 124;
			const x = 610 * (frac(t * 0.12 + rnd(j)) - 0.5);
			const w = 1 - step(f(x) - abs(y), 0, 19);
			const dest = mix(611 * (rnd(j) - 0.5), x, w);
			p.edge(dest, y, dest + 4 + 36 * w, y, cyan, 1.61, 0.74);
			p.dot(dest + 4 + w * 36, y, 1.62, white);
		}
		p.line([[-334, 0], [334, 0]], night, 5, 0.95 * (1 - q));
		p.edge(-334, 0, 334, 0, purple, 1.06, 1 - q);
		p.g.restore();
	},
];

export function renderThreeBodyScene(canvas: HTMLCanvasElement, index: number, time: number): void {
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const safeIndex = Math.max(0, Math.min(scenes.length - 1, index));
	const safeTime = Math.max(0, Math.min(6, time));
	ctx.resetTransform();
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	const grad = ctx.createRadialGradient(canvas.width * 0.48, canvas.height * 0.49, 0, canvas.width * 0.48, canvas.height * 0.49, canvas.width * 0.52);
	grad.addColorStop(0, "#122342");
	grad.addColorStop(1, "#080f22");
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.translate(canvas.width / 2, canvas.height / 2);
	ctx.scale(canvas.width / 690, canvas.width / 690);
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.save();
	scenes[safeIndex](makePainter(ctx), safeTime);
	ctx.restore();
}

export const THREE_BODY_CATALOG: readonly ThreeBodyConcept[] = [
	{ id: "01", index: 0, title: "飞星不动", subtitle: "风险预警", role: "订阅静默", domain: "execution", originTier: "首批", surface: "输入框上沿 · LiveComposer", lore: "飞星是远处的太阳。它相对星空停止横移，可能正在直冲行星而来。第 191 号文明看到三颗飞星同时停住。", integration: "订阅等待达到无进展阈值后，24px 三体轨道停驻并浮现星位锁定环，明确标注最后有效进展距今时长。", guardrail: "新正文立即解除静默锁定；心跳不冒充进展；停驻代表等待而非失败。", chapter: "《三体》 · 三体、爱因斯坦、单摆、大撕裂", thumbTime: 5.55, stages: ["星图追踪", "方位未变，亮度上升", "检查最后一次响应"] },
	{ id: "02", index: 1, title: "单摆", subtitle: "重试间隔", role: "重试节拍", domain: "execution", originTier: "舍弃", surface: "自动重试条 · RetryBanner", lore: "游戏早期伏羲提出用巨摆催眠太阳神；后来再现的巨摆兼具纪念碑意义，巨月改变当地重力使周期变化。", integration: "与倒计时圆弧协同：每次真实秒数跳变驱动一次微摆节拍，体现指数退避的非恒定周期，重试或取消即刻停摆。", guardrail: "仅跟随真实 wait.until 秒数节拍，绝不自行伪造匀速摆动；减少动态效果时隐藏。", chapter: "《三体》 · 周文王、长夜 ／ 单摆、大撕裂", thumbTime: 1.92, stages: ["请求中断", "等待下一次重试", "开始重试"] },
	{ id: "03", index: 2, title: "大撕裂", subtitle: "分支分歧", role: "分支分离", domain: "session", originTier: "舍弃", surface: "会话分支树 · SessionsDialog", lore: "三颗太阳接连近掠，母星被潮汐力分离，较小部分成为环绕母星的巨月。", integration: "在多分支分叉节点与非当前主线预览栏呈现双轨潮汐分流微标，直观标识分叉起点与并行演进分支。", guardrail: "采用中性星轨色而非错误红，普通分叉绝不暗示数据损坏；不改变节点伪元素层数。", chapter: "《三体》 · 三体、爱因斯坦、单摆、大撕裂", thumbTime: 4.32, stages: ["同一提交", "两条分支独立修改", "识别分叉起点"] },
	{ id: "04", index: 3, title: "纳米飞刃", subtitle: "局部变更", role: "差异范围", domain: "workspace", originTier: "详情", surface: "差异面板 · WorkspacePanel / DiffView", lore: "古筝行动在巴拿马运河两岸架设平行纳米丝切割“审判日”号，精准分离目标层段。", integration: "切换上一个/下一个差异块时，行号侧栏浮现平行纳米丝边界刻线，160ms 精准标定当前变更块起止。", guardrail: "平行细线仅驻留边栏，绝不横切代码正文；保留原有增删语法色，不暗示已暂存。", chapter: "《三体》 · 古筝行动", thumbTime: 3.96, stages: ["查看文件差异", "定位变更边界", "标定当前差异块"] },
	{ id: "05", index: 4, title: "宇宙闪烁", subtitle: "流式记录", role: "执行时间分布", domain: "execution", originTier: "详情", surface: "回合透视条 · TranscriptView", lore: "汪淼观测到的宇宙微波背景辐射起伏，波峰间隔可按莫尔斯电码解读。", integration: "回合底部透视面板按真实时间桶聚合请求、工具步骤与正文到达脉冲，保留长短莫尔斯节律。", guardrail: "流式期间绝不逐 Token 闪烁屏幕；无细粒度时间时优雅降级为阶段序列。", chapter: "《三体》 · 宇宙闪烁之一、之二", thumbTime: 4.55, stages: ["已建立连接", "正在接收正文", "查看响应间隔"] },
	{ id: "06", index: 5, title: "智子展开", subtitle: "工具详情", role: "工具展开", domain: "execution", originTier: "首批", surface: "工具详情 · SmoothCollapse / AnimatedDetails", lore: "三体人把质子二维展开蚀刻电路，再折叠回微观尺度得到智子。", integration: "点按工具或参数摘要时，左侧微光网格沿脊线 140ms 展开并在布局稳定后消散；嵌套展开仅最内层显影。", guardrail: "超过 480px 的长输出直接呈现不插值高度；保持键盘焦点与滚动锚点稳定。", chapter: "《三体》 · 智子", thumbTime: 3.82, stages: ["查看工具", "展开参数与结果", "收起详情"] },
	{ id: "07", index: 6, title: "红岸信号", subtitle: "请求回执", role: "连接反馈", domain: "safety", originTier: "储备", surface: "订阅连接设置 · ChatGPTConnection", lore: "叶文洁利用太阳能量镜面放大向外发射无线电信号，多年后收到三体监听员回执。", integration: "连接状态栏旁配置红岸抛物面与恒星放大弧：主动发起检查点亮发射端，真实收到服务回执才点亮远端星标。", guardrail: "严格区分发射中、已获授权回执与不可达；无真实回执绝不提前点亮接收端。", chapter: "《三体》 · 红岸之五、之六 ／ 监听员", thumbTime: 4.24, stages: ["发送检查请求", "等待服务回执", "确认可用状态"] },
	{ id: "08", index: 7, title: "人列计算机", subtitle: "并行任务", role: "并发状态", domain: "delegation", originTier: "详情", surface: "并行子任务 · AgentRows / TasksDrawer", lore: "秦始皇人列计算机由士兵举黑白旗组成逻辑门阵列，并行演算太阳轨道。", integration: "多子 Agent 并行或后台任务组展开时呈现二进制旗阵微格，每格对应一项真实任务，点按直接定位对应子任务。", guardrail: "排队与运行严格区分色阶，不自动重排跳动，不绘制虚构完成百分比。", chapter: "《三体》 · 牛顿、冯·诺伊曼、秦始皇、三日连珠", thumbTime: 4.8, stages: ["已派发多项", "并行阵列运行中", "逐项定位结果"] },
	{ id: "09", index: 8, title: "水滴", subtitle: "跳转定位", role: "代码定位", domain: "workspace", originTier: "首批", surface: "代码行号槽 · WorkspacePanel / CodeLines", lore: "强互作用力探测器水滴拥有绝对光滑镜面外壳，高速贯穿目标并锐角转向。", integration: "点击带行号链接跳转且目标行进入视口后，行号槽左侧浮现镜面水滴高光与扩散环，380ms 消退。", guardrail: "绝不遮挡行号数字；切换文件或连续跳转立即取消旧动画；目标行缺失不播放。", chapter: "《黑暗森林》 · 联合舰队接触探测器及末日战役", thumbTime: 0.53, stages: ["定位目标引用", "加载源文件", "行号槽镜面落点"] },
	{ id: "10", index: 9, title: "太空电梯", subtitle: "跨层导航", role: "跨层浏览", domain: "workspace", originTier: "舍弃", surface: "工作区文件层级与符号检视 · WorkspacePanel", lore: "运载舱沿纳米缆绳在海上基点与黄河配重空间站之间逐层升降。", integration: "文件浏览路径栏与代码符号检视条内嵌垂直天梯导轨，切换目录深度或跳转定义层时轿厢沿轨轻移 140ms。", guardrail: "仅在导航栏导轨内微移，绝不叠加全屏长距离升降动画或干扰代码区滚动锚点。", chapter: "《黑暗森林》 · 中部 · 咒语，天梯三号与黄河空间站", thumbTime: 3.32, stages: ["当前目录层级", "检视符号定义", "跨层平滑指示"] },
	{ id: "11", index: 10, title: "地下树城", subtitle: "会话分支", role: "分支关系", domain: "session", originTier: "首批", surface: "会话分支树 · SessionsDialog", lore: "危机纪元地下城市以巨树状支撑结构伸展，建筑如叶片悬挂枝条之上。", integration: "分支树中选中任意历史节点预览时，仅提亮其真实祖先链导轨并在节点处掠过叶片脉冲。", guardrail: "预览绝不改动当前活动叶节点或创建副本；相邻无关兄弟间不连假主干。", chapter: "《黑暗森林》 · 罗辑苏醒后进入地下城市", thumbTime: 5.58, stages: ["主会话树", "点选历史节点", "提亮真实祖先链"] },
	{ id: "12", index: 11, title: "雪地工程", subtitle: "执行取证", role: "执行证据", domain: "review", originTier: "详情", surface: "回合透视与工具回执 · TranscriptView", lore: "太阳轨道布置核弹尘埃云，使穿过的水滴在尘埃屏上留下可观测轨迹。", integration: "在回合诊断面板并列「工具请求 → 当轮清单 → 执行回执」三枚轨道尘埃节点，直观暴露缺失回执的调用。", guardrail: "缺少回执时如实留空并标注“未确认”，绝不从单次调用外推全局成功。", chapter: "《黑暗森林》 · 受命主持雪地工程及结尾摊牌", thumbTime: 5.4, stages: ["收到工具请求", "核对当轮清单", "查验执行回执"] },
	{ id: "13", index: 12, title: "深海状态", subtitle: "高负荷保护", role: "高负载节流", domain: "execution", originTier: "舍弃", surface: "全局帧率守护与遥测栏 · InteractiveEffects / StatusLine", lore: "乘员浸没于深海加速液并进行液体呼吸，以承受飞船极高过载加速度。", integration: "实时监测窗口后台态、缩放拖拽与连续长帧过载（>48ms），自动挂起非必要装饰动画并在遥测面板指示深海保护态。", guardrail: "过载时做减法暂停背景动效而非叠加气泡特效；停止与审批按钮保持零延迟响应。", chapter: "《黑暗森林》 · “自然选择”号加速前", thumbTime: 3.87, stages: ["监测帧率负载", "自动冻结装饰绘制", "保障停止与审批响应"] },
	{ id: "14", index: 13, title: "面壁与破壁", subtitle: "独立评审", role: "独立审查", domain: "review", originTier: "详情", surface: "狼人杀自动核验报告 · WerewolfReport", lore: "面壁者隐藏真实战略，破壁人依据公开行为链条反推并揭露破绽。", integration: "用户打开已启用的狼人杀核验报告并聚焦某条声明时，双环破壁矢量向心收敛，一次性关联点亮原话与实测反例。", guardrail: "仅在用户主动打开报告后运行，不改变默认关闭策略，不提前剧透盲审过程。", chapter: "《黑暗森林》 · 面壁者 ／ 咒语 ／ 黑暗森林", thumbTime: 4.88, stages: ["提取助手声明", "独立探针复核", "收敛标记矛盾证据"] },
	{ id: "15", index: 14, title: "猜疑链", subtitle: "证据溯源", role: "证据溯源", domain: "review", originTier: "详情", surface: "圣杯与狼人杀报告 · GrailReport / WerewolfReport", lore: "星际距离阻断即时澄清，对彼此善意判断的判断不断递归形成猜疑链。", integration: "自动按独立来源标识归并核验引用，展示「引用总数 ↔ 独立证据源数」双星桥接条，支持展开核查同源复用。", guardrail: "不做旋转星网；明确提示独立来源数量不等于结论正确率。", chapter: "《黑暗森林》 · 罗辑与史强讨论宇宙社会学", thumbTime: 5.4, stages: ["汇总多条评审引用", "追溯底层回执标识", "归并独立证据源"] },
	{ id: "16", index: 15, title: "星舰地球", subtitle: "任务交接", role: "委派与接管", domain: "delegation", originTier: "储备", surface: "外部任务时间线 · ExternalTaskTimeline", lore: "“自然选择”号与四艘追击舰组成独立星舰共同体，脱离母星独立承担延续任务。", integration: "外部执行器时间线顶部呈现五舰编队交接航道，严格分立「快照已提交 → 排队待命 → 远端已接管」三枚航标。", guardrail: "未收到外部执行器真实事件前航标停留在已提交/待命，保留完整本地记录。", chapter: "《黑暗森林》 · 五舰公民大会与黑暗战役", thumbTime: 5.56, stages: ["准备本地任务快照", "等待执行器接管", "独立环境运行回传"] },
	{ id: "17", index: 16, title: "二向箔", subtitle: "上下文压缩", role: "压缩前后", domain: "session", originTier: "详情", surface: "上下文分析与压缩摘要 · MemoryStatusDialog / TranscriptView", lore: "封装力场失效后，三维空间结构向二维平面不可逆跌落并铺展为巨幅画卷。", integration: "在同一会话具备压缩前（tokensBefore）与压缩后可比读数时，呈现双刻度降维折叠标尺与节流差值。", guardrail: "仅折叠用量标尺，绝不压扁或擦除聊天区原文；压缩失败或读数未知时不展示虚构比例。", chapter: "《死神永生》 · 掩体纪元 67 年，二维太阳系", thumbTime: 4.1, stages: ["记录压缩前规模", "生成结构化摘要", "并列降维前后刻度"] },
	{ id: "18", index: 17, title: "曲率航迹", subtitle: "跨文件返回", role: "返回来源", domain: "workspace", originTier: "储备", surface: "跨文件跳转返回栈 · WorkspacePanel", lore: "曲率驱动改变局部空间曲率，身后留下光速降低的可追溯航迹。", integration: "跨文件或跨符号定义跳转时自动压入来源文件、行号与滚动偏移，点按「返回原处」沿曲率航迹回退并轻亮原行号槽。", guardrail: "严格校验当前会话与路径，不把普通阅读滚动混同于显式跨文件导航栈。", chapter: "《死神永生》 · 弯曲空间的动力 ／ 二维太阳系", thumbTime: 4.49, stages: ["记录来源文件与行号", "跳转检视目标定义", "沿航迹精确返回原位"] },
	{ id: "19", index: 18, title: "黑域", subtitle: "网络隔离", role: "沙箱边界", domain: "safety", originTier: "舍弃", surface: "命令沙箱控制面板 · SandboxControl", lore: "降低恒星系局部光速至逃逸速度以下，以物理边界向宇宙发出安全隔离声明。", integration: "仅在确认 macOS Seatbelt 沙箱已生效时，在沙箱面板呈现低光速曲率视界环，离线模式下闭合内环视界。", guardrail: "紧邻视界环写明“仅隔离 Bash 与 Monitor”，绝不暗示整个客户端或模型离线；未开启时不显示保护罩。", chapter: "《死神永生》 · 宇宙安全声明、三条生路", thumbTime: 4.8, stages: ["核验 Seatbelt 支持", "确认网络与写入策略", "标定受限进程边界"] },
	{ id: "20", index: 19, title: "阶梯计划", subtitle: "多阶段执行", role: "执行阶段", domain: "delegation", originTier: "详情", surface: "任务清单与工作流 · TodoChecklist / WorkflowTree", lore: "沿航线预置核弹逐级起爆推进辐射帆，每级推进均需精确点火回执。", integration: "实际清单或工作流中某一步骤刚变为已完成时，仅对该节点触发一次 160ms 辐射帆脉冲描边；失败项原位定格。", guardrail: "绝不把已完成项占比伪装成剩余时间进度条；无清单时不自行脑补步骤。", chapter: "《死神永生》 · 火龙出水、连发弩和阶梯计划", thumbTime: 3.73, stages: ["确认阶段清单", "刚完成节点单次脉冲", "失败节点原位定格"] },
	{ id: "21", index: 20, title: "星环城", subtitle: "项目总览", role: "工作区总览", domain: "delegation", originTier: "舍弃", surface: "后台任务与工作区总览头 · TasksDrawer", lore: "星环集团建造的旋转轮辐式太空科学城，统筹多座空间实验舱。", integration: "在任务抽屉总览头部绘制轮辐式星环城微盘，按真实活跃任务与待确认事项点亮对应辐条，列表保持固定顺序。", guardrail: "侧栏项目列表维持绝对静态坐标以便肌肉记忆与键盘扫描，绝不改为旋转环形菜单。", chapter: "《死神永生》 · 掩体纪元 11 年，星环城", thumbTime: 3.61, stages: ["汇总并行工作区", "点亮活跃轮辐", "突出待确认事项"] },
	{ id: "22", index: 21, title: "小宇宙", subtitle: "工作树合并", role: "隔离工作树", domain: "workspace", originTier: "储备", surface: "独立工作树面板 · TasksDrawer (Worktrees)", lore: "独立于大宇宙之外的 647 号小宇宙，回归运动时需审慎决定是否将质量归还主宇宙。", integration: "Worktree 行展示小宇宙双膜隔离态微标：未合并前左右双腔保持分离，仅在真实合并完成后才呈现归还合流态。", guardrail: "绝不在存在冲突或用户未确认合并前播放球体合流动画，杜绝合并成功的虚假暗示。", chapter: "《死神永生》 · 第六部 · 时间之外，我们的宇宙", thumbTime: 3.34, stages: ["创建隔离工作树", "独立分支演进", "确认后归还主分支"] },
	{ id: "23", index: 22, title: "肥皂船", subtitle: "最小实验", role: "最小复现", domain: "review", originTier: "舍弃", surface: "失败命令复现条 · TranscriptView", lore: "程心与艾 AA 用饕餮海中的肥皂纸船小实验破译云天明关于曲率驱动的隐喻。", integration: "当命令或检查以非零退出码失败时，在操作栏提供带张力尾迹微标的「复制复现命令」胶囊，点击掠过一次曲率波纹。", guardrail: "保持紧凑工具栏尺寸，绝不在错误栈旁堆砌漂浮装饰干扰排障阅读。", chapter: "《死神永生》 · 云天明的童话及后续解读", thumbTime: 3.43, stages: ["捕获失败退出码", "提取最小复现命令", "一键复制重放"] },
	{ id: "24", index: 23, title: "四维透视", subtitle: "执行诊断", role: "等待诊断", domain: "execution", originTier: "详情", surface: "回合四维诊断面板 · TranscriptView / StatusLine", lore: "从四维碎块高维视角可同时直视三维封闭体内部各层结构，无需穿透外壳。", integration: "将本轮「请求、正文、工具、审批」四条轨道并置在同一时间透视轴上，一眼定位耗时发生在哪一层。", guardrail: "严格使用已有本地时间戳与回执，不猜测模型内部思考，不发起额外探测请求。", chapter: "《死神永生》 · “蓝色空间”号与“万有引力”号", thumbTime: 4.95, stages: ["读取本轮事件记录", "四轨并置对齐", "定位真实等待区间"] },
	{ id: "25", index: 24, title: "三日连珠", subtitle: "并排比较", role: "基线比较", domain: "delegation", originTier: "详情", surface: "多方案对比面板 · ExternalTaskComparisons", lore: "三颗太阳几乎严格共线重叠，同向引力叠加引发罕见连珠天象。", integration: "多方案候选均具备已核对检查点基线时，提供「基线对齐」开关与三日共线标尺，对齐展示路径变更。", guardrail: "不同基线或缺少检查点的候选保持分列说明；基线对齐绝不暗示方案已验证通过。", chapter: "《三体》 · 牛顿、冯·诺伊曼、秦始皇、三日连珠", thumbTime: 3.99, stages: ["收集多候选方案", "核对共同检查点基线", "共线并排对照"] },
	{ id: "26", index: 25, title: "三日凌空", subtitle: "负载总览", role: "三维遥测读数", domain: "execution", originTier: "舍弃", surface: "遥测浮层与运行状态 · StatusLine / MemoryStatusDialog", lore: "三颗太阳同时悬于天穹，三个独立热源共同决定地表能量状态。", integration: "在状态栏遥测浮层与运行状态页以三枚克制的轨道环并列呈现「上下文占用、Token 吞吐、会话费用」三项独立实测值。", guardrail: "杜绝刺眼红日告警色，绝不将上下文、额度与 CPU 混算成无依据的“综合健康分”。", chapter: "《三体》 · 哥白尼、宇宙橄榄球、三日凌空", thumbTime: 4.65, stages: ["分项读取真实指标", "三环独立映射", "查看分项明细"] },
	{ id: "27", index: 26, title: "恒纪元与乱纪元", subtitle: "响应稳定性", role: "响应节律曲线", domain: "execution", originTier: "储备", surface: "最近请求与用量统计 · StatusLine / UsageStatsDialog", lore: "单恒星捕获期日照平稳可预测为恒纪元；多恒星拉锯期昼夜失序为乱纪元。", integration: "基于当前对话已记录的真实首段延迟与总耗时样本绘制响应节律折线，平稳区间标恒纪元，显著长尾标明真实秒数。", guardrail: "样本不足时不伪造历史趋势曲线；所有波动点均对应真实请求耗时读数。", chapter: "《三体》 · 哥白尼、宇宙橄榄球、三日凌空", thumbTime: 4.2, stages: ["采集同口径耗时样本", "绘制真实间隔曲线", "标注长尾等待秒数"] },
	{ id: "28", index: 27, title: "脱水与浸泡", subtitle: "会话归档", role: "归档与复苏", domain: "session", originTier: "储备", surface: "侧栏已归档分区 · ConversationHistory", lore: "三体人脱水卷曲为干仓纤薄卷轴度过灾变，适宜纪元再浸泡复苏。", integration: "侧栏「已归档」分区标题配备干仓卷轴展开微标，展开/收起平滑折叠，重新打开归档会话时自动衔接保存的阅读锚点。", guardrail: "不挤占任何会话标题像素宽度；不把删除或隐藏混同于可逆归档。", chapter: "《三体》 · 周文王、长夜等游戏段落", thumbTime: 1.06, stages: ["卷起收纳归档会话", "干仓静态保存", "浸泡展开恢复阅读位置"] },
	{ id: "29", index: 28, title: "智子干扰实验", subtitle: "测试可信度", role: "复测一致性", domain: "review", originTier: "详情", surface: "圣杯区分能力与狼人复测 · GrailReport / WerewolfReport", lore: "智子主动替靶粒子承受撞击，令高能加速器相同实验产生矛盾结果。", integration: "在圣杯新旧实现对照与狼人杀探针重放区呈现对撞束一致性微标：多次复跑结果相悖时醒目标注“结果不一致 · 待复核”。", guardrail: "结果不同时只客观呈现差异输出，绝不自动甩锅给工具或模型。", chapter: "《三体》 · 智子", thumbTime: 5.19, stages: ["首次基准运行", "相同条件复跑重放", "核对轨迹是否一致"] },
	{ id: "30", index: 29, title: "监听员", subtitle: "首次连接", role: "授权范围核对", domain: "safety", originTier: "舍弃", surface: "连接授权与项目信任 · ChatGPTConnection / ProjectTrustDialog", lore: "1379 号监听员截获地球信号后审慎甄别来源与后果，发出理性警示。", integration: "在订阅登录授权与项目信任确认区配套静稳的监听频谱栅格头，清晰罗列授权来源、权限边界、所属账号与撤销方式。", guardrail: "静态克制，绝不用闪烁声波催促或诱导用户不经核对直接点确认。", chapter: "《三体》 · 红岸之六 ／ 监听员", thumbTime: 4.23, stages: ["识别连接与配置来源", "列明权限与影响范围", "等待用户理性授权"] },
	{ id: "31", index: 30, title: "倒计时", subtitle: "自动重试", role: "准确重试", domain: "execution", originTier: "首批", surface: "自动重试条 · RetryBanner", lore: "汪淼底片与视网膜上浮现精确跳动的剩余时间刻度。", integration: "仅在引擎具备明确 wait.until 截止时刻时，以圆周刻度环、端点星与星芒节拍每秒同步递减，支持随时键盘取消。", guardrail: "到期即刻切回“正在重试”，绝不把倒计时用于猜测模型思考完成时间。", chapter: "《三体》 · 射手和农场主 ／ 宇宙闪烁", thumbTime: 2.5, stages: ["已安排退避截止时刻", "逐秒同步圆弧与取消入口", "到点发起重试"] },
	{ id: "32", index: 31, title: "射手与农场主", subtitle: "寻找反例", role: "覆盖边界", domain: "review", originTier: "详情", surface: "回合检查清单与圣杯结论 · TranscriptView / GrailReport", lore: "靶面等距孔洞与火鸡每日喂食揭示：局部样本归纳不能替代边界反例检验。", integration: "在检查结果与圣杯逐条结论头呈现靶孔边界栅格，明确切分「已通过、发现反例（失败）、未执行/待复核」三类样本。", guardrail: "无完整需求全集时绝不绘制 100% 覆盖率圆环；单次通过不标全部可靠。", chapter: "《三体》 · 射手和农场主", thumbTime: 5.45, stages: ["汇总已执行检查", "分离未覆盖与跳过项", "突出边界反例"] },
	{ id: "33", index: 32, title: "黑暗森林", subtitle: "外发预览", role: "信息外发边界", domain: "safety", originTier: "舍弃", surface: "外发审批与外部协作头 · PermissionDialog / ExternalApprovalCard", lore: "宇宙如同静谧森林，任何向外暴露坐标的广播都需先评估接收方与暴露范围。", integration: "当审批涉及网络抓取、沙箱外执行或外部 Agent 时，在标题行内嵌零增高的星标外发徽记，标明目标域或执行器边界。", guardrail: "零额外行高保证 780×620 窄窗代码可见；绝不渲染恐惧氛围或呼吸闪烁。", chapter: "《黑暗森林》 · 罗辑向史强解释宇宙社会学推演", thumbTime: 4.96, stages: ["识别外发或跨界请求", "行内标明目的地与范围", "保持审批界面静止"] },
	{ id: "34", index: 33, title: "技术爆炸", subtitle: "能力变化", role: "模型能力枝晶", domain: "session", originTier: "舍弃", surface: "模型能力摘要卡 · SettingsDialog / MemoryStatusDialog", lore: "文明技术发展并非匀速线性，关键跃迁会分化出全新的能力分支。", integration: "在模型预设摘要卡旁渲染分形能力枝晶微标，切换模型时随「思考、视觉、上下文容量」三项已核实能力做一次 180ms 舒展。", guardrail: "仅映射配置中已核实的能力标签与窗口容量，绝不用生长动画暗示新版模型更强。", chapter: "《黑暗森林》 · 宇宙社会学推演", thumbTime: 5.32, stages: ["读取已核实模型规格", "映射思考/视觉/窗口分支", "切换模型单次舒展"] },
	{ id: "35", index: 34, title: "咒语", subtitle: "复现坐标", role: "快照复现坐标", domain: "review", originTier: "储备", surface: "探针签名与鉴定快照 · WerewolfReport / GrailReport", lore: "罗辑广播恒星 187J3X1 与周围星群的精确相对坐标以完成可验证实验。", integration: "在狼人杀可执行探针公式与圣杯鉴定快照区配备星图准星坐标徽记，一键复制本地版本、检查点与探针坐标供复跑。", guardrail: "纯本地剪贴板与定位操作，绝不向外广播或上传任何日志与提示词。", chapter: "《黑暗森林》 · 咒语 ／ 罗辑说明星图", thumbTime: 5.41, stages: ["锁定快照与检查点哈希", "绑定探针输入签名", "本地精确重放核验"] },
	{ id: "36", index: 35, title: "冬眠与苏醒", subtitle: "继续工作", role: "苏醒恢复阅读", domain: "session", originTier: "详情", surface: "恢复阅读与跳到最新条 · main.tsx (JumpLatestButton)", lore: "冬眠者跨越漫长纪元苏醒后，需先锚定停留在过去的记忆再衔接外部世界的新变化。", integration: "当用户停留在历史阅读位置且下方有新输出或待处理项时，跳转胶囊内嵌冰晶消融视界微标，仅在主动点击时平滑落回最新处。", guardrail: "绝不擅自把正在回看历史的用户滚到底部；无新变化时不无故闪烁。", chapter: "《黑暗森林》 · 罗辑和史强先后苏醒", thumbTime: 2.55, stages: ["保持历史阅读锚点", "标记离开期间新增输出", "主动点击平滑衔接"] },
	{ id: "37", index: 36, title: "无处不在的屏幕", subtitle: "就地预览", role: "原位全息展开", domain: "workspace", originTier: "详情", surface: "文件修改聚光灯与遥测浮层 · TranscriptView / StatusLine", lore: "未来地下城中动态信息视窗在任意日常表面原位浮现，阅毕即隐。", integration: "文件改动聚光灯（EditSpotlight）与状态栏遥测浮层采用全息折角视窗框线与 120ms 原位淡入，关闭后焦点精确归还触发器。", guardrail: "绝不跟随鼠标悬停乱飘，不遮挡输入框与审批按钮，不因悬停预读大文件。", chapter: "《黑暗森林》 · 苏醒中心及地下城市餐厅", thumbTime: 4.85, stages: ["点击或键盘触发对象", "120ms 原位全息展开", "关闭归还键盘焦点"] },
	{ id: "38", index: 37, title: "思想钢印", subtitle: "记忆管理", role: "可逆规则钢印", domain: "safety", originTier: "舍弃", surface: "项目记忆编辑器 · MemoryStatusDialog (/memory)", lore: "希恩斯的思想钢印固化信念不可撤销；作为工程反例，AI 记忆必须透明且随时可逆。", integration: "在记忆规则编辑栏呈现「可逆钢印」印记条，同屏列明规则来源路径、paths 作用域、最近回合载入态及一键放弃/删除入口。", guardrail: "视觉上以开环可解锁几何替代闭合死锁，强调用户对长期偏好的完全掌控。", chapter: "《黑暗森林》 · 思想钢印听证 ／ 希恩斯被破壁", thumbTime: 4.28, stages: ["检视记忆文件来源", "核对 paths 生效范围", "随时修改或撤销规则"] },
	{ id: "39", index: 38, title: "引力波广播", subtitle: "跨会话通知", role: "合并事件波前", domain: "delegation", originTier: "舍弃", surface: "侧栏任务动态信标 · TaskAttention", lore: "“万有引力”号船体即引力波天线，以简练波前跨越星际传递关键事件。", integration: "侧栏「任务动态」分组信标在待处理或运行计数变化时，仅向外扩散一道单次引力波前环，同类后台事件自动合并。", guardrail: "一次计数变化只发一道单次波前，绝不在侧栏会话列表间循环传播涟漪。", chapter: "《死神永生》 · 威慑后两舰表决 ／ 广播纪元", thumbTime: 3.84, stages: ["捕获后台跨会话事件", "合并同类重复提醒", "信标单次波前提示"] },
	{ id: "40", index: 39, title: "群星计划", subtitle: "收藏定位", role: "置顶星群锚点", domain: "session", originTier: "舍弃", surface: "侧栏已置顶分区标题 · ConversationHistory", lore: "云天明购下恒星 DX3906 赠予程心，在浩瀚星海中确立恒久可寻的坐标。", integration: "在既有「已置顶」分区标题栏嵌入折线星座连线微标，随置顶会话数量点亮对应星点，完全复用既有图钉与排序体系。", guardrail: "绝不另建第二套星标收藏概念；完全不触碰单行会话标题的窄窗布局宽度。", chapter: "《死神永生》 · 群星计划、危机纪元 4 年云天明", thumbTime: 5.7, stages: ["使用既有图钉置顶", "归入顶部星群分区", "保持固定跨项目排序"] },
	{ id: "41", index: 40, title: "执剑人", subtitle: "关键审批", role: "静稳威慑印记", domain: "safety", originTier: "舍弃", surface: "内联与弹窗审批头 · PermissionDialog / ExternalApprovalCard", lore: "执剑人掌握威慑开关启动权，真正的审慎在于按下前对后果与边界的清醒核对。", integration: "在审批卡标题图标处嵌入完全静止的同心威慑环徽记，固定呈现操作目标、作用域与拒绝/允许双按钮；待决期间抑制周边装饰动效。", guardrail: "零倒计时、零呼吸发光、绝不自动把焦点塞给“允许”按钮，零额外垂直高度。", chapter: "《死神永生》 · 威慑控制中心、最后十分钟", thumbTime: 4.58, stages: ["解析高风险操作", "清晰展示目标与作用域", "静止等待用户明确决定"] },
	{ id: "42", index: 41, title: "智子盲区", subtitle: "缺失记录", role: "不可观测区间", domain: "execution", originTier: "详情", surface: "回合诊断与无回执工具卡 · TranscriptView / ExternalTaskTimeline", lore: "智子进入宇宙盲区后量子联结中断，观测端只能确认进出边界而无法窥探内部。", integration: "当工具调用状态为 unknown 或外部执行器内部过程不可见时，以两端断开的量子点阵线明确标出「记录缺失 / 过程不可见」。", guardrail: "严格区分“有监控但暂无输出”与“记录本身缺失”；绝不在盲区内伪造虚假进度。", chapter: "《死神永生》 · 黑暗森林的另一个间接证据——智子盲区", thumbTime: 4.56, stages: ["记录调用起始边界", "标明内部不可观测空白", "展示终态回执或缺失"] },
	{ id: "43", index: 42, title: "三个童话", subtitle: "摘要溯源", role: "摘要原文溯源", domain: "session", originTier: "储备", surface: "上下文压缩与分支摘要卡 · TranscriptView", lore: "云天明在智子监视下用三个童话编码双层隐喻，人类需将线索逐一核对回物理证据。", integration: "展开上下文压缩摘要或分支摘要时，底部附带三卷童话溯源锚点条，列出当前分支可跳转核对的原始对话节点。", guardrail: "明确提示“摘要并非原话”，仅连接到当前分支真实存在的历史消息锚点。", chapter: "《死神永生》 · 广播纪元 7 年，云天明的童话", thumbTime: 3.64, stages: ["展开压缩或分支摘要", "关联当前分支原始节点", "点击回看上下文原话"] },
	{ id: "44", index: 43, title: "掩体计划", subtitle: "恢复范围", role: "恢复保护边界", domain: "safety", originTier: "详情", surface: "检查点恢复面板 · CheckpointsDialog (/rewind)", lore: "人类在木星等巨行星背阳阴影区内建造太空城躲避光粒爆发，但掩体有明确物理遮蔽边界。", integration: "在检查点详情头部绘制巨行星阴影掩体边界条，直观区分「纳入快照可恢复的工作区文件」与「排除路径 / Git 暂存区 / 外部副作用」。", guardrail: "确认恢复操作区保持绝对静止；绝不使用全封闭防护罩暗示“一切外部操作都能回滚”。", chapter: "《死神永生》 · 掩体计划——地球文明的方舟", thumbTime: 4.87, stages: ["读取检查点文件清单", "划分掩体内外边界", "静止确认恢复范围"] },
	{ id: "45", index: 44, title: "文明的石刻", subtitle: "离线交接", role: "离线导出回执", domain: "session", originTier: "舍弃", surface: "会话导出提示与 CLI 历史页 · main.tsx / SessionsDialog", lore: "冥王星地球文明博物馆最终发现：唯有把信息刻入岩石，才能跨越亿万年离线留存。", integration: "触发导出会话为 Markdown 或浏览本机 CLI 离线会话记录时，呈现石刻碑文微标并即时展示落盘路径与格式。", guardrail: "立即交付导出结果，绝不播放拖延打开文件的成功仪式动画。", chapter: "《死神永生》 · 掩体纪元 67 年，冥王星", thumbTime: 5.8, stages: ["整理当前会话记录", "写入独立离线文件", "即时回显落盘路径"] },
	{ id: "46", index: 45, title: "太空前哨", subtitle: "执行前检查", role: "本机前哨诊断", domain: "safety", originTier: "详情", surface: "环境诊断弹窗 · DoctorDialog (/doctor)", lore: "太阳系外围预警前哨阵试图在打击抵达前侦测异常辐射波束。", integration: "用户打开或重跑环境诊断时，顶部三座前哨雷达阵列随真实检查完成做一次脉冲扇扫，汇总正常、注意与异常项计数。", guardrail: "明确注明本机环境检查不等同于当轮模型实际收到的工具清单。", chapter: "《死神永生》 · 太空前哨——太阳系预警系统", thumbTime: 3.53, stages: ["用户主动触发诊断", "逐项核验本机配置", "标注状态与适用边界"] },
	{ id: "47", index: 46, title: "光粒打击", subtitle: "不可逆操作", role: "审慎销毁边界", domain: "safety", originTier: "舍弃", surface: "批量删除会话与还原文件确认 · ConversationHistory / WorkspacePanel", lore: "近光速光粒击穿恒星引发不可逆灾变，警示高能操作前的边界核查。", integration: "在批量删除会话与丢弃未暂存修改确认框顶部，采用克制的蚀相视界几何微标标明影响数量与废纸篓/检查点可恢复性；部分失败项保留供核查。", guardrail: "严禁任何爆炸、红光闪烁、粒子消散或庆祝特效，绝不用动画掩盖部分删除失败。", chapter: "《黑暗森林》 187J3X1 ／ 《死神永生》 广播纪元", thumbTime: 4.1, stages: ["列明选中范围与数量", "说明废纸篓/检查点可恢复性", "保留失败项供逐条核查"] },
	{ id: "48", index: 47, title: "死线与慢雾", subtitle: "链路停滞", role: "低光速停滞带", domain: "execution", originTier: "详情", surface: "回合透视与慢速区间 · TranscriptView / StatusLine", lore: "曲率引擎留下的零光速死线扩散为低光速慢雾区，光线穿行极其迟缓但尚未断绝。", integration: "在回合四维透视轴与请求耗时明细中，仅在真实时间戳显示响应间隔拉长时绘制斜向慢雾纹理带，区分“慢速等待”与“记录缺失”。", guardrail: "空白处不填无依据的装饰波形；不将无正文、工具运行中与智子盲区混为一谈。", chapter: "《死神永生》 · 银河系猎户旋臂 ／ 我们的星星", thumbTime: 4.88, stages: ["收到起始时间戳", "识别长尾低速区间", "区分慢雾等待与记录缺失"] },
];
