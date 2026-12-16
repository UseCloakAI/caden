import { test } from "node:test";
import assert from "node:assert/strict";
import { clusterOrbit, orbitPos, nodeOffset, mat4, project, hash, PALETTE, MAX_CLUSTERS } from "../js/universe.js";
import { hostFor } from "../js/net.js";
import { wordmark } from "../js/wordmark.js";

test("orbits are stable per name and spread out by index", () => {
  const a = clusterOrbit("Projects", 0, 5);
  const b = clusterOrbit("Projects", 0, 5);
  assert.deepEqual(a, b);
  const far = clusterOrbit("People", 6, 5);
  assert.ok(far.radius > a.radius, "later worlds orbit further out");
  assert.ok(PALETTE.includes(a.color));
});

test("orbitPos stays on its ring", () => {
  const o = clusterOrbit("School", 2, 3);
  for (const t of [0, 1.3, 7.9, 100]) {
    const p = orbitPos(o, t);
    assert.ok(p.every(Number.isFinite));
    const r = Math.hypot(p[0], p[1], p[2]);
    assert.ok(Math.abs(r - o.radius) < o.radius * 0.35, `radius ${r} vs ${o.radius}`);
  }
});

test("memory nodes sit just outside their world, deterministically", () => {
  const a = nodeOffset("n1abc", 0.5);
  assert.deepEqual(a, nodeOffset("n1abc", 0.5));
  const d = Math.hypot(...a);
  assert.ok(d > 0.5 && d < 2, `offset ${d}`);
  assert.notDeepEqual(a, nodeOffset("n2xyz", 0.5));
});

test("projection puts the look-at point in the middle of the screen", () => {
  const proj = mat4.perspective(0.9, 16 / 9, 0.1, 200);
  const view = mat4.lookAt([0, 3, 12], [0, 0, 0]);
  const vp = mat4.mul(proj, view);
  const c = project(vp, [0, 0, 0], 1600, 900);
  assert.ok(Math.abs(c.x - 800) < 0.5 && Math.abs(c.y - 450) < 0.5);
  assert.equal(project(vp, [0, 3, 30], 1600, 900), null, "behind the camera");
  const up = project(vp, [0, 1, 0], 1600, 900);
  assert.ok(up.y < c.y, "up is up on screen");
});

test("hash and limits", () => {
  assert.equal(hash("x"), hash("x"));
  assert.notEqual(hash("x"), hash("y"));
  assert.equal(MAX_CLUSTERS, 16);
});

test("network hosts come from real tool calls only", () => {
  assert.equal(hostFor("model").label, "NVIDIA");
  assert.equal(hostFor("get_weather").key, "open-meteo");
  assert.equal(hostFor("read_page", "https://www.bbc.com/news").key, "bbc.com");
  assert.equal(hostFor("read_page", "garbage").key, "web");
  assert.equal(hostFor("calculate"), null);
  assert.equal(hostFor("recall_memory"), null);
});

test("wordmark draws lit and ghost cells", () => {
  const svg = wordmark("CADEN");
  assert.match(svg, /aria-label="CADEN"/);
  assert.ok((svg.match(/<rect/g) || []).length === 5 * 35);
});
