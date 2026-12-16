import { test } from "node:test";
import assert from "node:assert/strict";
import { calculate, safeUrl, htmlToText, getWeather, getTime, TOOLS, webSearch, parseBingRss, parseDdgHtml } from "../worker/tools.js";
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

const BING = `<?xml version="1.0"?><rss><channel><title>Bing</title>
<item><title>Cloak &amp; friends</title><link>https://usecloak.org/</link><description>An &lt;b&gt;AI&lt;/b&gt; platform.</description></item>
<item><title>Other</title><link>https://example.com/x</link><description>x</description></item></channel></rss>`;
const DDG = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fusecloak.org%2Fabout&amp;rut=1">About <b>Cloak</b></a>
<a class="result__snippet" href="#">Human centric <b>AI</b>.</a></div>`;

test("search parsers read Bing RSS and DuckDuckGo HTML", () => {
  assert.deepEqual(parseBingRss(BING)[0], { title: "Cloak & friends", url: "https://usecloak.org/", snippet: "An AI platform." });
  assert.deepEqual(parseDdgHtml(DDG)[0], { title: "About Cloak", url: "https://usecloak.org/about", snippet: "Human centric AI." });
});

test("search opens a site named in the query and falls through blocked engines", async () => {
  const orig = globalThis.fetch;
  const hits = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    hits.push(u);
    if (u.startsWith("https://usecloak.org")) return new Response('<html><head><title>Cloak</title><meta name="description" content="An AI human centric platform."></head><body><p>Hello</p></body></html>', { status: 200, headers: { "content-type": "text/html" } });
    if (u.includes("bing.com")) return new Response("blocked", { status: 403 });
    if (u.includes("duckduckgo")) return new Response(DDG, { status: 200 });
    if (u.includes("wikipedia")) return Response.json({ query: { search: [] } });
    return new Response("", { status: 404 });
  };
  const r = await webSearch({ query: '"usecloak.org" OR "use cloak"' }, { env: {} });
  globalThis.fetch = orig;
  assert.equal(r.results[0].title, "Cloak");
  assert.match(r.results[0].snippet, /human centric platform/);
  assert.ok(r.results.some((x) => x.url === "https://usecloak.org/about"));
  assert.ok(hits.some((u) => u.includes("duckduckgo")), "fell through to DuckDuckGo");
});

test("search with every source down says so plainly", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response("no", { status: 503 });
  const r = await webSearch({ query: "anything at all" }, { env: {} });
  globalThis.fetch = orig;
  assert.match(r.error, /Nothing came back/);
});
