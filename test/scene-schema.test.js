import { test } from "node:test";
import assert from "node:assert/strict";
import { validateScene, cleanSvg, condition, KINDS } from "../js/scene-schema.js";

test("every kind accepts a reasonable scene", () => {
  const samples = {
    weather: { kind: "weather", data: { place: "Corona, CA", unit: "°F", now: { temp: 71, condition: "Partly cloudy" }, high: 75, low: 52, hours: [{ t: "14:00", temp: 71 }], days: [{ d: "Mon", hi: 75, lo: 52, condition: "sunny" }] } },
    stat: { kind: "stat", data: { value: "$1,240", label: "Rent", delta: "+3%", trend: "up" } },
    list: { kind: "list", data: { ordered: true, items: ["Pack", { title: "Drive", detail: "45 min" }] } },
    table: { kind: "table", data: { columns: ["Plan", "Price"], rows: [["Go5G", "$90"]] } },
    chart: { kind: "chart", data: { type: "bar", series: [{ name: "Sales", points: [{ x: "Jan", y: 3 }, ["Feb", "4.5"]] }] } },
    timeline: { kind: "timeline", data: { events: [{ when: "1969", title: "Moon landing" }] } },
    compare: { kind: "compare", data: { items: [{ name: "A", points: ["fast"] }, { name: "B", points: ["cheap"] }] } },
    custom: { kind: "custom", data: { svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' } },
  };
  for (const k of KINDS) {
    const v = validateScene(samples[k]);
    assert.ok(v.ok, `${k}: ${v.error}`);
    assert.equal(v.scene.kind, k);
  }
});

test("data can come flat or under data", () => {
  assert.ok(validateScene({ kind: "stat", value: "42", label: "Answer" }).ok);
});

test("rejects unknown kinds and empty scenes with a reason the model can act on", () => {
  assert.match(validateScene({ kind: "hologram" }).error, /unknown kind/);
  assert.match(validateScene({ kind: "list", data: { items: [] } }).error, /nothing to show/);
  assert.match(validateScene({ kind: "compare", data: { items: [{ name: "A" }] } }).error, /nothing to show/);
  assert.equal(validateScene(null).ok, false);
});

test("caps sizes so a runaway model can't flood the screen", () => {
  const v = validateScene({ kind: "list", data: { items: Array.from({ length: 50 }, (_, i) => `item ${i}`) } });
  assert.equal(v.scene.items.length, 12);
  const big = validateScene({ kind: "stat", data: { value: "1", label: "x".repeat(1000) } });
  assert.ok(big.scene.label.length <= 80);
});

test("layout defaults: small things go to the side, big things to the center", () => {
  assert.equal(validateScene({ kind: "weather", data: { now: { temp: 60 } } }).scene.layout, "side");
  assert.equal(validateScene({ kind: "table", data: { columns: ["a"], rows: [["b"]] } }).scene.layout, "center");
  assert.equal(validateScene({ kind: "weather", layout: "center", data: { now: { temp: 60 } } }).scene.layout, "center");
});

test("weather words map to drawn icons", () => {
  assert.equal(condition("Thunderstorms likely"), "storm");
  assert.equal(condition("Light rain showers"), "rain");
  assert.equal(condition("Mostly sunny"), "partly");
  assert.equal(condition("Overcast"), "cloudy");
  assert.equal(condition("whatever"), "clear");
});

test("custom SVGs are stripped of anything active", () => {
  const dirty = `<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><a href="javascript:x"><rect/></a>
    <image href="https://evil.example/x.png"/><use xlink:href="#a"/><foreignObject><div>hi</div></foreignObject>
    <rect style="fill:url(https://evil.example/x)" onclick='y()'/><circle fill="url(#g)"/></svg>`;
  const s = cleanSvg(dirty);
  for (const bad of ["script", "onload", "onclick", "javascript", "evil.example", "<image", "<use", "foreignObject", "<a "]) assert.ok(!s.includes(bad), `left ${bad}: ${s}`);
  assert.ok(s.includes('url(#g)'), "keeps local gradient refs");
  assert.ok(s.startsWith("<svg") && s.endsWith("</svg>"));
  assert.equal(cleanSvg("no svg here"), "");
});
