// Visual answers on screen. Takes a validated scene (see scene-schema.js) and
// animates it in: cards spring in, numbers count up, lines draw, bars grow,
// rows cascade. Only transform and opacity move, so it stays on the compositor.

import { springIn, springOut, Spring, SPRINGS, reducedMotion, springEasing } from "./spring.js";
import { validateScene } from "./scene-schema.js";

const SVGNS = "http://www.w3.org/2000/svg";

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}

export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k) el.append(k);
  return el;
}

// "−$1,234.5M" → {prefix:"−$", n:1234.5, suffix:"M", dp:1, commas:true}
export function parseFigure(v) {
  const m = String(v).match(/^([^\d\-−]*)([-−]?)([\d,]*\.?\d+)(.*)$/);
  if (!m) return null;
  const raw = m[3];
  const n = parseFloat(raw.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const dp = raw.includes(".") ? raw.split(".")[1].length : 0;
  return { prefix: m[1] + m[2], n, suffix: m[4], dp, commas: raw.includes(",") || n >= 10000 };
}

export function formatFigure(f, n) {
  const fixed = Math.abs(n).toFixed(f.dp);
  const [int, frac] = fixed.split(".");
  const body = f.commas ? int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : int;
  return `${f.prefix}${body}${frac ? "." + frac : ""}${f.suffix}`;
}

// Count a number up with a spring; the text keeps its final width (tabular).
function countUp(el, value, delay = 0) {
  const f = parseFigure(value);
  el.textContent = value;
  if (!f || reducedMotion()) return;
  const sp = new Spring(0, SPRINGS.soft);
  sp.set(f.n);
  el.textContent = formatFigure(f, 0);
  let last = 0;
  const go = (t) => {
    if (!last) last = t;
    const dt = (t - last) / 1000;
    last = t;
    sp.step(dt);
    el.textContent = formatFigure(f, sp.resting ? f.n : sp.value);
    if (!sp.resting) requestAnimationFrame(go);
  };
  setTimeout(() => requestAnimationFrame(go), delay);
}

function cascade(nodes, { start = 80, gap = 45, from } = {}) {
  [...nodes].forEach((n, i) => springIn(n, { delay: start + i * gap, from }));
}

function draw(path, { delay = 0, dur = 1100 } = {}) {
  path.setAttribute("pathLength", "1");
  path.style.strokeDasharray = "1";
  path.style.strokeDashoffset = reducedMotion() ? "0" : "1";
  if (reducedMotion()) return;
  path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: dur, delay, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" });
}

// ── weather icons (drawn, animated with CSS in app.css) ─────────────────────
export function weatherIcon(cond, size = 64) {
  const svg = s("svg", { viewBox: "0 0 64 64", width: size, height: size, class: `wx wx-${cond}`, "aria-hidden": "true" });
  const sun = () => s("g", { class: "wx-sun" }, s("circle", { cx: 32, cy: 32, r: 10 }), s("g", { class: "wx-rays" }, ...Array.from({ length: 8 }, (_, i) => s("line", { x1: 32, y1: 12, x2: 32, y2: 16, transform: `rotate(${i * 45} 32 32)` }))));
  const cloud = (x = 0, y = 0, cls = "wx-cloud") => s("path", { class: cls, transform: `translate(${x} ${y})`, d: "M20 44h25a9 9 0 0 0 0-18 13 13 0 0 0-25-2 10 10 0 0 0 0 20z" });
  const drops = (n, cls) => s("g", { class: cls }, ...Array.from({ length: n }, (_, i) => s("line", { x1: 24 + i * 8, y1: 48, x2: 22 + i * 8, y2: 54, style: `animation-delay:${i * 0.23}s` })));
  const flakes = () => s("g", { class: "wx-snow" }, ...Array.from({ length: 3 }, (_, i) => s("circle", { cx: 24 + i * 8, cy: 51, r: 1.6, style: `animation-delay:${i * 0.4}s` })));
  const parts = {
    clear: [sun()],
    night: [s("path", { class: "wx-moon", d: "M38 14a18 18 0 1 0 12 30A15 15 0 0 1 38 14z" })],
    partly: [s("g", { transform: "translate(-8 -8) scale(0.8)" }, sun()), cloud(4, 2)],
    cloudy: [cloud(-6, -6, "wx-cloud wx-back"), cloud(2, 0)],
    fog: [cloud(0, -6), s("g", { class: "wx-fog" }, s("line", { x1: 14, y1: 48, x2: 50, y2: 48 }), s("line", { x1: 18, y1: 54, x2: 46, y2: 54 }))],
    drizzle: [cloud(0, -4), drops(3, "wx-rain wx-drizzle")],
    rain: [cloud(0, -4), drops(4, "wx-rain")],
    storm: [cloud(0, -4), s("path", { class: "wx-bolt", d: "M33 42l-6 9h6l-3 8 9-11h-6l3-6z" })],
    snow: [cloud(0, -4), flakes()],
    wind: [s("g", { class: "wx-wind" }, s("path", { d: "M10 26h30a6 6 0 1 0-6-6" }), s("path", { d: "M10 36h40a6 6 0 1 1-6 6" }))],
  };
  for (const p of parts[cond] || parts.clear) svg.append(p);
  return svg;
}

// ── chart geometry (pure; tested) ───────────────────────────────────────────
export function niceRange(min, max) {
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const span = max - min;
  const step = 10 ** Math.floor(Math.log10(span / 3));
  const err = span / 3 / step;
  const unit = step * (err >= 5 ? 10 : err >= 2 ? 5 : err >= 1 ? 2 : 1);
  const lo = Math.floor(min / unit) * unit;
  const hi = Math.ceil(max / unit) * unit;
  const ticks = [];
  for (let v = lo; v <= hi + unit / 2; v += unit) ticks.push(+v.toPrecision(10));
  return { lo, hi, ticks };
}

export function smoothPath(pts) {
  if (pts.length < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : "";
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const t = 0.18;
    const c1 = [p1[0] + (p2[0] - p0[0]) * t, p1[1] + (p2[1] - p0[1]) * t];
    const c2 = [p2[0] - (p3[0] - p1[0]) * t, p2[1] - (p3[1] - p1[1]) * t];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

const fmt = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(+v.toPrecision(4)));

function chart(sc) {
  const W = 560, H = 240, L = 44, R = 12, T = 14, B = 28;
  const all = sc.series.flatMap((se) => se.points.map((p) => p.y));
  const xs = sc.series[0].points.map((p) => p.x);
  const { lo, hi, ticks } = niceRange(Math.min(...all, sc.type === "bar" ? 0 : Infinity), Math.max(...all));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1));
  const n = Math.max(...sc.series.map((se) => se.points.length));
  const x = (i) => L + ((W - L - R) * (n === 1 ? 0.5 : i / (n - 1)));
  const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": sc.title || "chart" });
  for (const t of ticks) {
    svg.append(s("line", { x1: L, x2: W - R, y1: y(t), y2: y(t), class: "grid" }));
    const lab = s("text", { x: L - 8, y: y(t) + 4, class: "tick", "text-anchor": "end" });
    lab.textContent = fmt(t) + (sc.unit && t === ticks[ticks.length - 1] ? ` ${sc.unit}` : "");
    svg.append(lab);
  }
  const labelIdx = n <= 6 ? [...Array(n).keys()] : [0, Math.floor((n - 1) / 2), n - 1];
  for (const i of labelIdx) {
    const lab = s("text", { x: sc.type === "bar" ? L + ((W - L - R) * (i + 0.5)) / n : x(i), y: H - 8, class: "tick", "text-anchor": "middle" });
    lab.textContent = xs[i] ?? "";
    svg.append(lab);
  }
  sc.series.forEach((se, k) => {
    const cls = `series s${k}`;
    if (sc.type === "bar") {
      const band = (W - L - R) / n;
      const bw = Math.min(36, (band * 0.66) / sc.series.length);
      se.points.forEach((p, i) => {
        const x0 = L + band * i + band / 2 - (bw * sc.series.length) / 2 + bw * k;
        const top = y(Math.max(p.y, 0));
        const r = s("rect", { x: x0, y: top, width: bw - 2, height: Math.max(1, Math.abs(y(p.y) - y(0))), rx: 3, class: cls });
        r.style.transformOrigin = `${x0}px ${y(0)}px`;
        r.style.transformBox = "view-box";
        svg.append(r);
        if (!reducedMotion()) {
          const { easing, duration } = springEasing("standard");
          r.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { duration: duration + 120, delay: 160 + i * 45, easing, fill: "backwards" });
        }
      });
      return;
    }
    const pts = se.points.map((p, i) => [x(i), y(p.y)]);
    const d = smoothPath(pts);
    if (sc.type === "area" || sc.series.length === 1) {
      const area = s("path", { d: `${d} L${pts[pts.length - 1][0]},${y(lo)} L${pts[0][0]},${y(lo)} Z`, class: `area ${cls}` });
      svg.append(area);
      if (!reducedMotion()) area.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 700, fill: "backwards", easing: "ease-out" });
    }
    const line = s("path", { d, class: `line ${cls}` });
    svg.append(line);
    draw(line, { delay: 120 + k * 140 });
    const end = pts[pts.length - 1];
    const dot = s("circle", { cx: end[0], cy: end[1], r: 3.5, class: `dot ${cls}` });
    svg.append(dot);
    if (!reducedMotion()) dot.animate([{ opacity: 0, transform: "scale(0)" }, { opacity: 1, transform: "scale(1)" }], { duration: 420, delay: 1100 + k * 140, fill: "backwards", easing: springEasing("micro").easing });
    dot.style.transformOrigin = `${end[0]}px ${end[1]}px`;
    dot.style.transformBox = "view-box";
  });
  const wrap = h("div", { class: "chart-wrap" }, svg);
  if (sc.series.length > 1) wrap.append(h("div", { class: "legend" }, sc.series.map((se, k) => h("span", { class: `key s${k}` }, se.name))));
  return wrap;
}

// ── templates ───────────────────────────────────────────────────────────────
const BUILD = {
  weather(sc) {
    const temp = h("span", { class: "wx-temp" }, sc.now.temp != null ? `${sc.now.temp}` : "–");
    const head = h("div", { class: "wx-head" }, weatherIcon(sc.now.condition, 72), h("div", {}, h("div", { class: "wx-now" }, temp, h("span", { class: "wx-unit" }, sc.unit)), h("div", { class: "wx-label" }, sc.now.label || sc.now.condition)));
    if (sc.now.temp != null) countUp(temp, String(sc.now.temp), 120);
    const out = [head];
    if (sc.high != null || sc.low != null) out.push(h("div", { class: "wx-hilo mono" }, `H ${sc.high ?? "–"}°  L ${sc.low ?? "–"}°`));
    if (sc.hours.length > 2) {
      const W = 300, H = 56;
      const t = sc.hours.map((x) => x.temp);
      const lo = Math.min(...t), hi = Math.max(...t);
      const pts = t.map((v, i) => [6 + (i * (W - 12)) / (t.length - 1), 8 + (H - 22) * (1 - (v - lo) / (hi - lo || 1))]);
      const path = s("path", { d: smoothPath(pts), class: "line s0" });
      const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "wx-spark" }, path);
      [0, Math.floor(t.length / 2), t.length - 1].forEach((i) => {
        const lab = s("text", { x: pts[i][0], y: H - 2, class: "tick", "text-anchor": i === 0 ? "start" : i === t.length - 1 ? "end" : "middle" });
        lab.textContent = `${sc.hours[i].t}  ${sc.hours[i].temp}°`;
        svg.append(lab);
      });
      draw(path, { delay: 260 });
      out.push(svg);
    }
    if (sc.days.length) out.push(h("div", { class: "wx-days" }, sc.days.slice(0, 7).map((d) => h("div", { class: "wx-day" }, h("span", { class: "mono" }, d.d), weatherIcon(d.condition, 22), h("span", { class: "mono" }, `${d.hi ?? "–"}°`), h("span", { class: "mono dim" }, `${d.lo ?? "–"}°`)))));
    return out;
  },
  stat(sc) {
    const val = h("div", { class: "stat-value" }, sc.value);
    countUp(val, sc.value, 100);
    return [
      val,
      sc.label && h("div", { class: "stat-label" }, sc.label),
      sc.delta && h("div", { class: `stat-delta ${sc.trend}` }, sc.trend === "up" ? "↑ " : sc.trend === "down" ? "↓ " : "", sc.delta),
      sc.sub && h("div", { class: "stat-sub" }, sc.sub),
    ];
  },
  list(sc) {
    return [h(sc.ordered ? "ol" : "ul", { class: "list" }, sc.items.map((it, i) => h("li", {}, h("span", { class: "idx mono" }, sc.ordered ? String(i + 1).padStart(2, "0") : "—"), h("div", {}, h("div", { class: "li-title" }, it.title, it.meta && h("span", { class: "li-meta mono" }, it.meta)), it.detail && h("div", { class: "li-detail" }, it.detail)))))];
  },
  table(sc) {
    return [h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, sc.columns.map((c) => h("th", {}, c)))), h("tbody", {}, sc.rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c)))))))];
  },
  chart(sc) {
    return [chart(sc)];
  },
  timeline(sc) {
    const rail = h("div", { class: "tl-rail" });
    return [h("div", { class: "timeline" }, rail, sc.events.map((e) => h("div", { class: "tl-ev" }, h("span", { class: "tl-dot" }), h("div", { class: "tl-when mono" }, e.when), h("div", { class: "tl-title" }, e.title), e.detail && h("div", { class: "tl-detail" }, e.detail))))];
  },
  compare(sc) {
    return [h("div", { class: `compare n${sc.items.length}` }, sc.items.map((it) => h("div", { class: "cmp" }, h("div", { class: "cmp-name" }, it.name), it.verdict && h("div", { class: "cmp-verdict" }, it.verdict), h("ul", {}, it.points.map((p) => h("li", {}, p))))))];
  },
  custom(sc) {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    const doc = `<!doctype html><meta charset="utf-8"><style>:root{--ion:${v("--ion")};--text:${v("--text")};--text-2:${v("--text-2")};--text-3:${v("--text-3")};--hairline:${v("--hairline-strong")};color:var(--text);font-family:${v("--font")}}html,body{margin:0;height:100%;background:transparent;overflow:hidden}body{display:grid;place-items:center}svg{width:100%;height:100%;max-height:100vh}</style>${sc.svg}`;
    const frame = h("iframe", { class: "custom", sandbox: "", title: sc.alt || sc.title || "visual", srcdoc: doc, loading: "eager" });
    return [frame];
  },
};

export function buildScene(input) {
  const v = validateScene(input);
  if (!v.ok) return null;
  const sc = v.scene;
  const card = h("section", { class: `scene scene-${sc.kind} layout-${sc.layout}`, "aria-label": sc.title || sc.kind });
  if (sc.title || sc.place) card.append(h("header", {}, h("span", { class: "scene-title" }, sc.title || sc.place), sc.kind === "weather" && sc.title && sc.place ? h("span", { class: "scene-meta mono" }, sc.place) : null));
  const body = h("div", { class: "scene-body" }, BUILD[sc.kind](sc));
  card.append(body);
  if (sc.caption) card.append(h("footer", { class: "scene-caption" }, sc.caption));
  card._scene = sc;
  return card;
}

// ── the stage: where scenes and cues live ───────────────────────────────────
export class Stage {
  constructor({ center, side, cues, onLayout }) {
    Object.assign(this, { center, side, cuesEl: cues, onLayout });
    this.pendingCues = [];
  }
  get hasCenter() {
    return !!this.center.querySelector(".scene:not(.leaving)");
  }
  show(scene) {
    const card = buildScene(scene);
    if (!card) return null;
    const sc = card._scene;
    const host = sc.layout === "center" ? this.center : this.side;
    const old = [...host.querySelectorAll(".scene:not(.leaving)")];
    const drop = sc.layout === "center" ? old : old.slice(0, Math.max(0, old.length - 1));
    for (const o of drop) this.remove(o);
    host.append(card);
    springIn(card, { from: sc.layout === "center" ? "translateY(18px) scale(0.975)" : "translateX(16px) scale(0.98)", speed: "standard" });
    const rows = card.querySelectorAll(".list li, tbody tr, .tl-ev, .cmp, .wx-day, .stat-label, .stat-delta, .stat-sub, .wx-hilo");
    cascade(rows, { start: 140, gap: sc.kind === "weather" ? 35 : 55 });
    if (sc.cues?.length) this.queueCues(sc.cues);
    this.onLayout?.();
    return card;
  }
  remove(el) {
    el.classList.add("leaving");
    springOut(el).then(() => {
      el.remove();
      this.onLayout?.();
    });
  }
  queueCues(cues) {
    for (const c of cues) this.pendingCues.push(c);
  }
  // Called as Caden reaches each sentence; reveals the next cue.
  nextCue() {
    const c = this.pendingCues.shift();
    if (!c) return false;
    const el = h("div", { class: "cue" }, h("span", { class: "cue-mark" }), c.text);
    this.cuesEl.append(el);
    springIn(el, { from: "translateX(10px)", speed: "soft" });
    const all = this.cuesEl.querySelectorAll(".cue:not(.leaving)");
    if (all.length > 5) this.remove(all[0]);
    return true;
  }
  flushCues() {
    while (this.nextCue());
  }
  clear() {
    this.pendingCues = [];
    for (const el of [...this.center.children, ...this.side.children, ...this.cuesEl.children]) if (!el.classList.contains("leaving")) this.remove(el);
  }
}
