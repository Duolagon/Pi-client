/**
 * Three Body Loader · 2.0.0
 * <three-body-loader active size="32" palette="ink"></three-body-loader>
 * Toggle .active for each request. The component runs entirely offline.
 */
(() => {
  "use strict";
  if (customElements.get("three-body-loader")) return;
  // Distances are in a 64-unit square, time in seconds.
  const tau = 2 * Math.PI,
    { sin, cos, PI, hypot, min, max } = Math;
  function smooth(x) {
    x = max(0, min(1, x));
    return x * x * x * (x * (6 * x - 15) + 10);
  }
  function segment(start, angle, order, random, first = false) {
    const lead = Math.floor(3 * random()),
      ids = [order[lead], order[(lead + 1) % 3], order[(lead + 2) % 3]];
    const hold = first ? 0.96 + random() * 0.37 : 1.15 + random() * 1.12;
    const length = 1.55 + random() * 0.6;
    return {
      start,
      angle: angle + (lead * tau) / 3,
      ids,
      hold,
      length,
      end: start + hold + length,
      spin: random() < 0.66 ? -1 : 1,
      drift: 0.5 + random() * 0.55,
      swing: random() * 0.4 + 0.34,
      skew: random() * 0.15 - 0.075,
      reach: random() * 1.2 + 21.65,
      near: 8.65 + 1.6 * random(),
    };
  }
  // Jacobi coordinates: one sun sweeps wide while the close pair exchange
  // places. Closed-form timing keeps the path independent of frame rate.
  function sample(s, time) {
    const t = time - s.start,
      u = (t - s.hold) / s.length;
    const open = smooth(u / 0.39),
      close = smooth((u - 0.6) / 0.4),
      weight = open - close;
    const whirl = smooth((u - 0.205 + s.skew) / 0.59);
    const angle = s.angle + t * 1.94 + smooth(u) * s.drift - s.swing * weight;
    const r = 19.8 + (s.reach - 19.8) * weight;
    const b = 17.147302995 + (s.near - 17.147302995) * weight;
    const a = 0.5 * PI + s.spin * PI * whirl;
    const x = cos(angle),
      y = sin(angle),
      dx = b * cos(angle + a),
      dy = b * sin(angle + a);
    const pts = [];
    pts[s.ids[0]] = [32 + r * x, 32 + r * y];
    pts[s.ids[1]] = [32 - r * 0.5 * x + dx, 32 - r * 0.5 * y + dy];
    pts[s.ids[2]] = [32 - r * 0.5 * x - dx, 32 - r * 0.5 * y - dy];
    return pts;
  }
  function follow(s, random) {
    const a = s.angle + (s.end - s.start) * 1.94 + s.drift;
    return segment(s.end, a % tau, [s.ids[0], s.ids[2], s.ids[1]], random);
  }
  function score(random = Math.random) {
    let current = segment(0, -1.16, [0, 1, 2], random, true),
      previous = current;
    return {
      advance(t) {
        while (t >= current.end) {
          previous = current;
          current = follow(current, random);
        }
      },
      at(t) {
        return sample(t < current.start ? previous : current, t);
      },
      era(t) {
        return t - current.start > current.hold ? "乱纪元" : "恒纪元";
      },
    };
  }
  const palettes = {
    ink: ["#FA5428", "#15161B", "#555763"],
    chalk: ["#FF744C", "#FCFAF7", "#ABADB8"],
    solar: ["#EF4708", "#FF8428", "#FFA238"],
    iris: ["#5241EB", "#855BFE", "#4686FF"],
    snow: ["#F4F4F7", "#F4F4F7", "#F4F4F7"],
    mono: ["#191A1E", "#191A1E", "#191A1E"],
  };
  function paint(ctx, track, time, colors, side) {
    ctx.setTransform(side / 64, 0, 0, side / 64, 0, 0);
    ctx.clearRect(0, 0, 64, 64);
    track.advance(time);
    const samples = [track.at(time)];
    for (let k = 1; k <= 44; k++) samples.push(track.at(time - k * 0.017));
    for (let i = 0; i < 3; i++) {
      const pts = [],
        tangents = [];
      let len = 0,
        charge = 0;
      for (let j = 0; j < samples.length - 1; j++) {
        const [x, y] = samples[j][i],
          [a, b] = samples[j + 1][i],
          vx = a - x,
          vy = b - y,
          d = hypot(vx, vy);
        if (d < 0.001) break;
        let ux = vx / d,
          uy = vy / d;
        if (j) {
          let [px, py] = tangents[j - 1];
          charge += max(0, hypot(ux - px, uy - py) * 12 - d * 0.7);
        }
        tangents.push([ux, uy]);
        pts.push([x, y, ux, uy, len + charge]);
        len += d;
        if (len + charge > 29) break;
      }
      if (len < 3 || pts.length < 2) continue;
      let left = [],
        right = [];
      const limit = min(len + charge, 29);
      for (let j = 0; j < pts.length; j++) {
        const [x, y, ux, uy, dist] = pts[j];
        const u = max(0, 1 - dist / limit),
          w = 5.75 * Math.pow(u, 1.58),
          off = (1 - u) * w * 0.48;
        left.push([x - uy * (w + off), y + ux * (w + off)]);
        right.push([x + uy * (w - off), y - ux * (w - off)]);
      }
      const end = pts[pts.length - 1],
        g = ctx.createLinearGradient(pts[0][0], pts[0][1], end[0], end[1]);
      g.addColorStop(0, colors[i]);
      g.addColorStop(0.34, colors[i] + "D8");
      g.addColorStop(1, colors[i] + "3F");
      ctx.globalAlpha = 0.84 * smooth((len - 3) / 15);
      ctx.fillStyle = g;
      ctx.beginPath();
      for (const q of left) ctx.lineTo(...q);
      for (let j = right.length - 1; j >= 0; j--) ctx.lineTo(...right[j]);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    for (let i = 2; i >= 0; i--) {
      const [x, y] = samples[0][i];
      ctx.beginPath();
      ctx.arc(x, y, 6.65, 0, tau);
      ctx.fillStyle = colors[i];
      ctx.fill();
    }
  }

  class ThreeBodyLoader extends HTMLElement {
    static get observedAttributes() {
      return ["active", "paused", "size", "palette", "label", "hidden", "show-era"];
    }
    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent =
        ":host{display:inline-flex;align-items:center;vertical-align:middle;line-height:1;gap:7px}:host(:not([active])),:host([hidden]){display:none!important}canvas{display:block;flex:none}span{display:none;font:inherit;font-size:12px;opacity:.74;white-space:nowrap}:host([show-era]) span{display:inline}";
      this.canvas = document.createElement("canvas");
      this.canvas.setAttribute("role", "img");
      this.caption = document.createElement("span");
      this.caption.setAttribute("aria-hidden", "true");
      root.append(style, this.canvas, this.caption);
      this.ctx = this.canvas.getContext("2d");
      this.dark = matchMedia("(prefers-color-scheme:dark)");
      this.reduce = matchMedia("(prefers-reduced-motion:reduce)");
      this.redraw = () => this.sync();
      this.visible = true;
      this.onFrame = (ts) => {
        this.frame = null;
        if (!this.running) return;
        if (this.last != null)
          this.time += max(0, min(0.066, (ts - this.last) / 1000));
        this.last = ts;
        this.draw();
        if (!this.reduce.matches)
          this.frame = requestAnimationFrame(this.onFrame);
      };
    }
    get active() {
      return this.hasAttribute("active");
    }
    set active(v) {
      this.toggleAttribute("active", !!v);
    }
    get running() {
      return (
        this.isConnected &&
        this.active &&
        !this.hasAttribute("paused") &&
        !this.hidden &&
        this.visible &&
        !document.hidden
      );
    }
    connectedCallback() {
      this.visible = true;
      for (const m of [this.dark, this.reduce])
        m.addEventListener("change", this.redraw);
      document.addEventListener("visibilitychange", this.redraw);
      window.addEventListener("resize", this.redraw);
      if ("IntersectionObserver" in window) {
        this.observer = new IntersectionObserver((entries) => {
          this.visible = entries[entries.length - 1].isIntersecting;
          this.sync();
        });
        this.observer.observe(this);
      }
      this.sync();
    }
    disconnectedCallback() {
      this.observer?.disconnect();
      for (const m of [this.dark, this.reduce])
        m.removeEventListener("change", this.redraw);
      document.removeEventListener("visibilitychange", this.redraw);
      window.removeEventListener("resize", this.redraw);
      this.stop();
    }
    attributeChangedCallback() {
      if (this.isConnected) this.sync();
    }
    stop() {
      if (this.frame != null) cancelAnimationFrame(this.frame);
      this.last = this.frame = null;
      if (!this.active || !this.isConnected) {
        this.track = null;
        this.removeAttribute("data-era");
      }
    }
    sync() {
      if (!this.isConnected || !this.active || this.hidden) {
        this.stop();
        return;
      }
      let n = max(16, min(128, parseFloat(this.getAttribute("size")) || 32));
      const side = Math.round(n * max(3, min(4, window.devicePixelRatio || 1)));
      if (this.canvas.width !== side || this.size !== n) {
        this.size = n;
        this.canvas.style.width = this.canvas.style.height = n + "px";
        this.canvas.width = this.canvas.height = side;
      }
      let p = this.getAttribute("palette");
      this.colors = /^(#[a-f0-9]{6},){2}#[a-f0-9]{6}$/i.test(p)
        ? p.split(",")
        : Object.prototype.hasOwnProperty.call(palettes, p)
          ? palettes[p]
          : palettes[this.dark.matches ? "chalk" : "ink"];
      this.canvas.setAttribute(
        "aria-label",
        this.getAttribute("label") || "正在执行",
      );
      if (!this.track) {
        this.track = score();
        this.time = 0;
        this.last = null;
      }
      if (!this.running || this.reduce.matches) this.stop();
      // Use a stable triangle for static activity and reduced motion, even if the
      // preference changes halfway through a close pass of two bodies.
      if ((this.reduce.matches || this.hasAttribute("paused")) && this.time !== 0) {
        this.time = 0;
        this.track = score();
      }
      this.draw();
      if (this.running && !this.reduce.matches && this.frame == null)
        this.frame = requestAnimationFrame(this.onFrame);
    }
    draw() {
      // Static points have no trails: a stopped request must not look in flight.
      if (this.hasAttribute("paused")) {
        const c = this.ctx, scale = this.canvas.width / 24;
        c.setTransform(scale, 0, 0, scale, 0, 0);
        c.clearRect(0, 0, 24, 24);
        [[6, 9], [17, 8], [11, 17]].forEach(([x, y], i) => {
          c.fillStyle = this.colors[i];
          c.beginPath();
          c.arc(x, y, 2, 0, tau);
          c.fill();
        });
        this.removeAttribute("data-era");
        return;
      }
      paint(this.ctx, this.track, this.time, this.colors, this.canvas.width);
      const name = this.track.era(this.time);
      if (this.dataset.era !== name) {
        this.dataset.era = name;
        this.caption.textContent = name;
      }
    }
  }
  customElements.define("three-body-loader", ThreeBodyLoader);
})();
