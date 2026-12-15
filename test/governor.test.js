import { test } from "node:test";
import assert from "node:assert/strict";
import { Governor, spherePoints } from "../js/field.js";

test("drops resolution, then points, when frames run long", () => {
  const g = new Governor({ count: 5000, scale: 1 });
  for (let i = 0; i < 400; i++) g.frame(28);
  assert.ok(g.scale <= 0.6 + 1e-9, `scale ${g.scale}`);
  assert.ok(g.count < 5000, `count ${g.count}`);
});

test("climbs back slowly when there's headroom", () => {
  const g = new Governor({ count: 2200, scale: 0.75 });
  for (let i = 0; i < 2000; i++) g.frame(6);
  assert.ok(g.count > 2200);
});

test("ignores tab switches and debugger pauses", () => {
  const g = new Governor({ count: 5000, scale: 1 });
  for (let i = 0; i < 100; i++) g.frame(1000);
  assert.equal(g.scale, 1);
  assert.equal(g.stats().frames, 0);
});

test("a steady 60 fps never changes quality (no flicker)", () => {
  const g = new Governor({ count: 5000, scale: 1 });
  let changes = 0;
  for (let i = 0; i < 3000; i++) changes += g.frame(16.7 * (0.55 + Math.random() * 0.4)) ? 1 : 0;
  assert.ok(changes <= 3, `changed ${changes} times`);
});

test("sphere points are on the unit sphere", () => {
  const { pos } = spherePoints(500);
  for (let i = 0; i < 500; i++) {
    const r = Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    assert.ok(Math.abs(r - 1) < 1e-3);
  }
});
