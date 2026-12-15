import { test } from "node:test";
import assert from "node:assert/strict";
import { calculate, safeUrl, htmlToText, getWeather, getTime, TOOLS } from "../worker/tools.js";
import { install } from "./mock-nvidia.js";

test("calculator: precedence, functions, no eval", () => {
  assert.equal(calculate({ expression: "2 + 3 * 4" }).result, 14);
  assert.equal(calculate({ expression: "(2 + 3) * 4" }).result, 20);
  assert.equal(calculate({ expression: "2^10" }).result, 1024);
  assert.equal(calculate({ expression: "1,200 * 12" }).result, 14400);
  assert.equal(calculate({ expression: "sqrt(16) + max(1, 7)" }).result, 11);
  assert.equal(calculate({ expression: "-3 + 5" }).result, 2);
  assert.ok(calculate({ expression: "process.exit()" }).error);
  assert.ok(calculate({ expression: "1/0" }).error);
});

test("read_page refuses private and non-web addresses", () => {
  for (const bad of ["http://localhost:8787", "http://127.0.0.1", "http://10.0.0.2/x", "http://192.168.1.1", "file:///etc/passwd", "http://169.254.169.254/"]) assert.equal(safeUrl(bad), null, bad);
  assert.ok(safeUrl("https://example.com/a"));
});

test("htmlToText drops scripts and keeps text", () => {
  assert.equal(htmlToText("<p>Hi <b>there</b></p><script>bad()</script><p>bye</p>"), "Hi there\nbye");
});

test("weather: geocodes, picks the right state, maps codes, picks Fahrenheit in the US", async () => {
  const m = install((b, k, n, init) => null);
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("geocoding")) return Response.json({ results: [{ name: "Corona", admin1: "New York", latitude: 40.7, longitude: -73.8 }, { name: "Corona", admin1: "California", latitude: 33.87, longitude: -117.56 }] });
    assert.match(u, /latitude=33.87/);
    assert.match(u, /temperature_unit=fahrenheit/);
    return Response.json({
      current: { time: "2026-12-15T14:00", temperature_2m: 70.6, apparent_temperature: 69, weather_code: 2, wind_speed_10m: 5, relative_humidity_2m: 30, is_day: 1 },
      hourly: { time: ["2026-12-15T14:00", "2026-12-15T15:00"], temperature_2m: [70.6, 69], weather_code: [2, 3], precipitation_probability: [0, 5] },
      daily: { time: ["2026-12-15"], weather_code: [61], temperature_2m_max: [74.4], temperature_2m_min: [51], precipitation_probability_max: [40] },
    });
  };
  const w = await getWeather({ place: "Corona, CA" });
  m.restore();
  assert.equal(w.place, "Corona, California");
  assert.equal(w.now.temp, 71);
  assert.equal(w.now.condition, "partly");
  assert.equal(w.days[0].condition, "rain");
  assert.equal(w.unit, "°F");
});

test("time in another zone", () => {
  const t = getTime({ timezone: "Asia/Tokyo" }, { now: "2026-12-15T23:00:00Z" });
  assert.match(t.local, /December 16, 2026/);
  assert.ok(getTime({ timezone: "Mars/Olympus" }).error);
});

test("every tool has a valid schema", () => {
  for (const t of TOOLS) {
    assert.equal(t.type, "function");
    assert.ok(t.function.name && t.function.description);
    assert.equal(t.function.parameters.type, "object");
  }
});
