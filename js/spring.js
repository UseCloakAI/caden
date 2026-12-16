// One spring family for all of Caden's motion.
// - Spring: a damped spring you can retarget at any time (motion is never
//   restarted, it blends from where it is).
// - springEasing(): bakes a spring into a CSS linear() easing so DOM motion
//   runs on the compositor (transform/opacity only) with real spring feel.

export const SPRINGS = {
  micro: { stiffness: 520, damping: 38, mass: 1 },     // taps, toggles (~120 ms)
  standard: { stiffness: 210, damping: 26, mass: 1 },  // panels, cards (~280 ms)
  presence: { stiffness: 60, damping: 15, mass: 1 },   // the Field changing state (~900 ms)
  soft: { stiffness: 120, damping: 20, mass: 1 },      // captions, cues
};

export class Spring {
  constructor(value = 0, cfg = SPRINGS.standard) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.cfg = cfg;
  }
  set(target, cfg) {
    this.target = target;
    if (cfg) this.cfg = cfg;
  }
  snap(v) {
    this.value = this.target = v;
    this.velocity = 0;
  }
  // Semi-implicit Euler with fixed substeps: stable at any frame time.
  step(dt) {
    const { stiffness: k, damping: c, mass: m } = this.cfg;
    let t = Math.min(dt, 0.064);
    const h = 1 / 240;
    while (t > 0) {
      const s = Math.min(h, t);
      const a = (-k * (this.value - this.target) - c * this.velocity) / m;
      this.velocity += a * s;
      this.value += this.velocity * s;
      t -= s;
    }
    return this.value;
  }
  get resting() {
    return Math.abs(this.value - this.target) < 1e-4 && Math.abs(this.velocity) < 1e-4;
  }
}

// Simulate a 0→1 spring and return { easing: "linear(...)", duration } for WAAPI/CSS.
const cache = new Map();
export function springEasing(name = "standard") {
  if (cache.has(name)) return cache.get(name);
  const cfg = SPRINGS[name] || SPRINGS.standard;
  const sp = new Spring(0, cfg);
  sp.set(1);
  const dt = 1 / 120;
  const pts = [0];
  let t = 0;
  for (; t < 3; t += dt) {
    sp.step(dt);
    pts.push(sp.value);
    if (sp.resting) break;
  }
  pts.push(1);
  // Thin to ~40 points; linear() interpolates between them.
  const step = Math.max(1, Math.floor(pts.length / 40));
  const kept = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  const out = { easing: `linear(${kept.map((v) => +v.toFixed(4)).join(", ")})`, duration: Math.round(t * 1000) };
  cache.set(name, out);
  return out;
}

export const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// Animate an element in with a spring (transform + opacity only).
export function springIn(el, { from = "translateY(10px) scale(0.985)", delay = 0, speed = "standard" } = {}) {
  if (!el.animate || reducedMotion()) return Promise.resolve();
  const { easing, duration } = springEasing(speed);
  const a = el.animate(
    [
      { opacity: 0, transform: from },
      { opacity: 1, transform: "none" },
    ],
    { duration, easing, delay, fill: "both" }
  );
  return a.finished.catch(() => {});
}

export function springOut(el, { to = "translateY(-6px) scale(0.99)", speed = "micro" } = {}) {
  if (!el.animate || reducedMotion()) return Promise.resolve();
  const { duration } = springEasing(speed);
  const a = el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: to }], {
    duration: Math.max(140, duration),
    easing: "cubic-bezier(0.65, 0, 0.35, 1)",
    fill: "both",
  });
  return a.finished.catch(() => {});
}

// Glide: ship-like motion for the camera and anything that travels in space.
// Two critically damped stages in series (target → lead → value), so a move
// eases out of rest, glides, and settles exactly on the target with no
// overshoot and no bounce. Retargeting mid-move keeps the current velocity,
// so a new destination bends the path instead of jerking it. Exact per step
// (no substeps needed), so it's smooth at 30 fps and 144 fps alike.
// `time` is roughly how long the move takes to land, in seconds.
function damp(s, v, target, time, dt) {
  const w = 2 / Math.max(1e-4, time);
  const x = w * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = s - target;
  const temp = (v + w * change) * dt;
  return [target + (change + temp) * e, (v - w * temp) * e];
}

export class Glide {
  constructor(value = 0, time = 0.9) {
    this.value = this.lead = this.target = value;
    this.v = this.lv = 0;
    this.time = time;
  }
  set(target, time) {
    this.target = target;
    if (time) this.time = time;
  }
  snap(v) {
    this.value = this.lead = this.target = v;
    this.v = this.lv = 0;
  }
  step(dt) {
    if (!(dt > 0)) return this.value;
    const half = this.time * 0.5;
    [this.lead, this.lv] = damp(this.lead, this.lv, this.target, half, dt);
    [this.value, this.v] = damp(this.value, this.v, this.lead, half, dt);
    return this.value;
  }
  get resting() {
    return Math.abs(this.value - this.target) < 1e-4 && Math.abs(this.v) < 1e-4 && Math.abs(this.lv) < 1e-4;
  }
}

// Ease for things that travel a fixed path (packets): soft start, soft land.
export const smoother = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));
