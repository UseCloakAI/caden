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
