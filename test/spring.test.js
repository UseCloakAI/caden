import { test } from "node:test";
import assert from "node:assert/strict";
import { Spring, SPRINGS, springEasing } from "../js/spring.js";

test("every spring settles, and is frame-rate independent", () => {
  for (const [name, cfg] of Object.entries(SPRINGS)) {
    const at = (fps) => {
      const s = new Spring(0, cfg);
      s.set(1);
      for (let i = 0; i < fps * 0.2; i++) s.step(1 / fps);
      return s.value;
    };
    assert.ok(Math.abs(at(30) - at(120)) < 0.03, `${name} drifts with fps`);
    const s = new Spring(0, cfg);
    s.set(1);
    for (let i = 0; i < 600; i++) s.step(1 / 60);
    assert.ok(s.resting, `${name} never rests`);
  }
});

test("retargeting mid-flight blends instead of jumping", () => {
  const s = new Spring(0, SPRINGS.standard);
  s.set(1);
  for (let i = 0; i < 6; i++) s.step(1 / 60);
  const before = s.value;
  s.set(0);
  s.step(1 / 60);
  assert.ok(Math.abs(s.value - before) < 0.1);
});

test("springEasing bakes a CSS linear() curve ending at 1", () => {
  const { easing, duration } = springEasing("standard");
  assert.match(easing, /^linear\(0, .*, 1\)$/);
  assert.ok(duration > 150 && duration < 1500, `duration ${duration}`);
});

import { Glide, smoother } from "../js/spring.js";

test("glide: eases out of rest, never overshoots, lands exactly", () => {
  const g = new Glide(0, 1);
  g.set(10);
  const xs = [];
  for (let i = 0; i < 240; i++) xs.push(g.step(1 / 60));
  assert.ok(xs[0] > 0 && xs[0] < 0.01, `soft start: first step moved ${xs[0]}`);
  for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] - 1e-9, "monotonic: no bounce");
  assert.ok(Math.max(...xs) <= 10 + 1e-6, "no overshoot");
  assert.ok(Math.abs(xs.at(-1) - 10) < 0.01, `lands: ${xs.at(-1)}`);
  // speed rises then falls: an S-curve, not a jump
  const v = xs.map((x, i) => x - (xs[i - 1] ?? 0));
  const peak = v.indexOf(Math.max(...v));
  assert.ok(peak > 3 && peak < 60, `peak speed mid-move at step ${peak}`);
});

test("glide: same path at 30 and 144 fps", () => {
  const run = (fps) => {
    const g = new Glide(0, 0.8);
    g.set(1);
    for (let i = 0; i < Math.round(0.5 * fps); i++) g.step(1 / fps);
    return g.value;
  };
  assert.ok(Math.abs(run(30) - run(144)) < 0.03, `${run(30)} vs ${run(144)}`);
});

test("glide: retarget mid-move keeps going smoothly", () => {
  const g = new Glide(0, 1);
  g.set(10);
  for (let i = 0; i < 30; i++) g.step(1 / 60);
  const before = g.value;
  const vBefore = g.v;
  g.set(-5);
  g.step(1 / 60);
  assert.ok(Math.abs(g.v - vBefore) < Math.abs(vBefore) * 0.25 + 0.5, "velocity carries over");
  assert.ok(g.value > before - 0.5);
});

test("smoother: 0 to 1 with flat ends", () => {
  assert.equal(smoother(0), 0);
  assert.equal(smoother(1), 1);
  assert.ok(smoother(0.05) < 0.002 && smoother(0.5) === 0.5);
});
