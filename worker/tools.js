// Caden's tools. Each returns plain data for the model to reason over.
// `show` is special: it puts a visual on screen (handled in brain.js).

import { SHOW_TOOL } from "../js/scene-schema.js";

const fn = (name, description, properties, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const TOOLS = [
  fn("get_weather", "Current conditions, the next 12 hours and the next 7 days for a place. Leave place empty to use the user's approximate location.", {
    place: { type: "string", description: "City or place name, e.g. 'Corona, CA'" },
    units: { type: "string", enum: ["fahrenheit", "celsius"] },
  }),
  fn("web_search", "Search the web for current facts, news, prices, people, places. Returns titles, links and snippets.", { query: { type: "string" } }, ["query"]),
  fn("read_page", "Read the text of a web page, e.g. a search result, to get the details.", { url: { type: "string" } }, ["url"]),
  fn("calculate", "Exact arithmetic. Supports + - * / ^ %, parentheses, sqrt, abs, round, floor, ceil, log, ln, sin, cos, tan, min, max, pi, e.", { expression: { type: "string" } }, ["expression"]),
  fn("get_time", "The current date and time, optionally in another time zone (IANA name like 'Europe/London').", { timezone: { type: "string" } }),
  SHOW_TOOL,
];

export const TOOL_LABELS = {
  get_weather: "Checking the weather",
  web_search: "Searching",
  read_page: "Reading",
  calculate: "Calculating",
  get_time: "Checking the time",
};

// ── weather (Open-Meteo, free, no key) ──────────────────────────────────────
const WMO = {
  0: "clear", 1: "partly", 2: "partly", 3: "cloudy", 45: "fog", 48: "fog",
  51: "drizzle", 53: "drizzle", 55: "drizzle", 56: "drizzle", 57: "drizzle",
  61: "rain", 63: "rain", 65: "rain", 66: "rain", 67: "rain", 80: "rain", 81: "rain", 82: "rain",
  71: "snow", 73: "snow", 75: "snow", 77: "snow", 85: "snow", 86: "snow",
  95: "storm", 96: "storm", 99: "storm",
};
const WORDS = { clear: "clear", partly: "partly cloudy", cloudy: "cloudy", fog: "foggy", drizzle: "drizzle", rain: "rain", storm: "thunderstorms", snow: "snow" };

async function geocode(place) {
  const q = String(place).split(",")[0].trim();
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&language=en&format=json&name=${encodeURIComponent(q)}`);
  const j = await r.json();
  const hint = String(place).split(",").slice(1).join(" ").trim().toLowerCase();
  const list = j.results || [];
  const pick = (hint && list.find((p) => [p.admin1, p.country, p.country_code].some((v) => v && (v.toLowerCase() === hint || v.toLowerCase().startsWith(hint))))) || list[0];
  if (!pick) return null;
  return { lat: pick.latitude, lon: pick.longitude, name: [pick.name, pick.admin1].filter(Boolean).join(", "), tz: pick.timezone };
}

export async function getWeather({ place, units } = {}, ctx = {}) {
  let loc = null;
  if (place) loc = await geocode(place);
  else if (ctx.geo?.lat != null) loc = { lat: ctx.geo.lat, lon: ctx.geo.lon, name: ctx.geo.name || "your area" };
  if (!loc) return { error: place ? `Couldn't find "${place}".` : "No location: ask the user where." };
  const unit = units || (ctx.geo?.country === "US" || /,\s*(US|USA|[A-Z]{2})$/.test(place || "") ? "fahrenheit" : "celsius");
  const u = new URL("https://api.open-meteo.com/v1/forecast");
  u.search = new URLSearchParams({
    latitude: loc.lat, longitude: loc.lon, timezone: "auto", forecast_days: "7",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m,is_day",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    temperature_unit: unit, wind_speed_unit: unit === "fahrenheit" ? "mph" : "kmh",
  });
  const j = await (await fetch(u)).json();
  if (!j.current) return { error: "Weather service didn't answer." };
  const c = WMO[j.current.weather_code] || "cloudy";
  const nowIdx = Math.max(0, (j.hourly?.time || []).findIndex((t) => t >= j.current.time.slice(0, 13)));
  const hours = (j.hourly?.time || []).slice(nowIdx, nowIdx + 12).map((t, i) => ({
    t: t.slice(11, 16),
    temp: Math.round(j.hourly.temperature_2m[nowIdx + i]),
    condition: WMO[j.hourly.weather_code[nowIdx + i]] || "cloudy",
    rain: j.hourly.precipitation_probability?.[nowIdx + i],
  }));
  const days = (j.daily?.time || []).map((t, i) => ({
    d: new Date(t + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
    hi: Math.round(j.daily.temperature_2m_max[i]),
    lo: Math.round(j.daily.temperature_2m_min[i]),
    condition: WMO[j.daily.weather_code[i]] || "cloudy",
    rain: j.daily.precipitation_probability_max?.[i],
  }));
  return {
    place: loc.name,
    unit: unit === "fahrenheit" ? "°F" : "°C",
    now: { temp: Math.round(j.current.temperature_2m), feels: Math.round(j.current.apparent_temperature), condition: !j.current.is_day && c === "clear" ? "night" : c, words: WORDS[c], humidity: j.current.relative_humidity_2m, wind: Math.round(j.current.wind_speed_10m) },
    high: days[0]?.hi,
    low: days[0]?.lo,
    hours,
    days,
  };
}

// ── web ─────────────────────────────────────────────────────────────────────
export function safeUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^\[/.test(h)) return null;
  if (/^(10|127|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return null;
  return u;
}

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(b|i|em|strong|span|a|u|small|mark|code|sup|sub)\b[^>]*>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n[\s]*/g, "\n")
    .trim();
}

// Search runs several free sources so one blocked or empty source never ends
// the search: a keyed API when one is set (Tavily, Brave), Bing's RSS feed,
// DuckDuckGo's HTML page, and Wikipedia. A site named in the query (like
// "usecloak.org") is also opened directly, since that's the best source on it.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const DOMAIN_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|ai|app|dev|co|gg|me|xyz|edu|gov|us|uk|ca|de|fr|tv|so|sh|info|site|tech|games?))\b/i;

const decodeXml = (s) =>
  String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");

export function parseBingRss(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag) => decodeXml((new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[1]) || [])[1]);
    const url = get("link").trim();
    if (!/^https?:/.test(url)) continue;
    out.push({ title: htmlToText(get("title")), url, snippet: htmlToText(get("description")).slice(0, 400) });
  }
  return out;
}

export function parseDdgHtml(html) {
  const out = [];
  const links = [...String(html).matchAll(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*>[\s\S]*?<\/a>/g)];
  const snips = [...String(html).matchAll(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/g)].map((m) => m[1]);
  links.forEach((m, i) => {
    let url = (/href="([^"]+)"/.exec(m[0]) || [])[1] || "";
    const uddg = url.match(/uddg=([^&]+)/);
    if (uddg) url = decodeURIComponent(uddg[1]);
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) return;
    out.push({ title: htmlToText(m[0]), url: decodeXml(url), snippet: htmlToText(snips[i] || "").slice(0, 400) });
  });
  return out;
}

async function getText(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9", ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return r.text();
}

const SOURCES = {
  async tavily(query, env) {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: env.TAVILY_KEY, query, max_results: 6 }),
    });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    return (j.results || []).map((x) => ({ title: x.title, url: x.url, snippet: String(x.content || "").slice(0, 400) }));
  },
  async brave(query, env) {
    const r = await fetch("https://api.search.brave.com/res/v1/web/search?count=6&q=" + encodeURIComponent(query), { headers: { accept: "application/json", "x-subscription-token": env.BRAVE_KEY } });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    return (j.web?.results || []).map((x) => ({ title: htmlToText(x.title), url: x.url, snippet: htmlToText(x.description || "").slice(0, 400) }));
  },
  async bing(query) {
    return parseBingRss(await getText("https://www.bing.com/search?format=rss&setlang=en-US&cc=US&q=" + encodeURIComponent(query)));
  },
  async ddg(query) {
    return parseDdgHtml(await getText("https://html.duckduckgo.com/html/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "q=" + encodeURIComponent(query) }));
  },
  async wikipedia(query) {
    const j = JSON.parse(await getText("https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=4&utf8=1&srsearch=" + encodeURIComponent(query)));
    return (j.query?.search || []).map((x) => ({ title: x.title, url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(x.title.replace(/ /g, "_")), snippet: htmlToText(x.snippet) }));
  },
  // The site itself, when the query names one.
  async site(query) {
    const d = DOMAIN_RE.exec(query)?.[1];
    if (!d) return [];
    const page = await readPage({ url: "https://" + d.toLowerCase() });
    if (page.error) return [];
    return [{ title: page.title || d, url: page.url, snippet: [page.description, page.text.slice(0, 600)].filter(Boolean).join(" ").slice(0, 700), source: "the site itself" }];
  },
};

// Cleans the query for engines that don't do operators well.
const plain = (q) => String(q).replace(/["()]/g, " ").replace(/\s+OR\s+/g, " ").replace(/\s+/g, " ").trim();

export async function webSearch({ query } = {}, ctx = {}) {
  const env = ctx.env || {};
  query = String(query || "").trim().slice(0, 300);
  if (!query) return { error: "Search needs a query." };
  const seen = new Set();
  const results = [];
  const tried = [];
  const take = (list) => {
    for (const r of list || []) {
      const key = String(r.url).replace(/[#?].*$/, "").replace(/\/$/, "");
      if (!r.url || seen.has(key)) continue;
      seen.add(key);
      results.push(r);
    }
  };
  const run = async (name, q = query) => {
    tried.push(name);
    try {
      return await SOURCES[name](q, env);
    } catch {
      return [];
    }
  };
  // First wave in parallel: the named site, and the best engine available.
  const engine = env.TAVILY_KEY ? "tavily" : env.BRAVE_KEY ? "brave" : "bing";
  const [site, first] = await Promise.all([run("site"), run(engine)]);
  take(site);
  take(first);
  // Fill in from the next sources until there's enough to work with.
  for (const name of ["bing", "ddg", "wikipedia"]) {
    if (results.length >= 4) break;
    if (tried.includes(name)) continue;
    take(await run(name, name === "wikipedia" ? plain(query) : query));
  }
  if (!results.length && plain(query) !== query) take(await run("bing", plain(query)));
  return results.length ? { results: results.slice(0, 8) } : { error: `Nothing came back for "${query}". Try fewer words, or read_page on a site you expect to have it.` };
}

export async function readPage({ url }) {
  const u = safeUrl(url);
  if (!u) return { error: "That address can't be opened." };
  const r = await fetch(u, { headers: { "user-agent": UA, accept: "text/html,text/plain" }, redirect: "follow" });
  if (!r.ok) return { error: `The page answered ${r.status}.` };
  const type = r.headers.get("content-type") || "";
  if (!/text|html|json|xml/.test(type)) return { error: `Not a text page (${type}).` };
  const html = await r.text();
  const text = htmlToText(html);
  const title = htmlToText((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || "").slice(0, 200);
  const description = decodeXml((/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']*)["']/i.exec(html) || /<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["'](?:og:)?description["']/i.exec(html) || [])[1] || "").slice(0, 400);
  return { url: r.url || u.href, title, description, text: text.slice(0, 9000), truncated: text.length > 9000 };
}

// ── calculator: a small parser, no eval ─────────────────────────────────────
const FUNCS = { sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, log: Math.log10, ln: Math.log, sin: Math.sin, cos: Math.cos, tan: Math.tan, min: Math.min, max: Math.max };
const CONSTS = { pi: Math.PI, e: Math.E };

export function calculate({ expression }) {
  const src = String(expression || "").replace(/,(?=\d{3}\b)/g, "").replace(/×/g, "*").replace(/÷/g, "/");
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+|\*\*|[-+*/^%(),]/gi);
  if (!toks || toks.join("") !== src.replace(/\s+/g, "")) return { error: "I can only do arithmetic here." };
  let i = 0;
  const peek = () => toks[i];
  const take = (t) => (toks[i] === t ? (i++, true) : false);
  const expr = () => {
    let v = term();
    for (;;) {
      if (take("+")) v += term();
      else if (take("-")) v -= term();
      else return v;
    }
  };
  const term = () => {
    let v = power();
    for (;;) {
      if (take("*")) v *= power();
      else if (take("/")) v /= power();
      else if (take("%")) v %= power();
      else return v;
    }
  };
  const power = () => {
    const b = unary();
    if (take("^") || take("**")) return b ** power();
    return b;
  };
  const unary = () => (take("-") ? -unary() : take("+") ? unary() : atom());
  const atom = () => {
    const t = toks[i++];
    if (t === undefined) throw new Error("end");
    if (t === "(") {
      const v = expr();
      if (!take(")")) throw new Error(")");
      return v;
    }
    if (/^[\d.]/.test(t)) return parseFloat(t);
    const k = t.toLowerCase();
    if (k in CONSTS) return CONSTS[k];
    if (k in FUNCS) {
      if (!take("(")) throw new Error("(");
      const args = [expr()];
      while (take(",")) args.push(expr());
      if (!take(")")) throw new Error(")");
      return FUNCS[k](...args);
    }
    throw new Error(t);
  };
  try {
    const v = expr();
    if (i !== toks.length || !Number.isFinite(v)) return { error: "That expression doesn't work out." };
    return { expression: src, result: +v.toPrecision(12) };
  } catch {
    return { error: "That expression doesn't parse." };
  }
}

export function getTime({ timezone } = {}, ctx = {}) {
  const tz = timezone || ctx.timezone || "UTC";
  try {
    const now = ctx.now ? new Date(ctx.now) : new Date();
    return { timezone: tz, local: now.toLocaleString("en-US", { timeZone: tz, dateStyle: "full", timeStyle: "short" }) };
  } catch {
    return { error: `Unknown time zone "${tz}".` };
  }
}

export async function runTool(name, args, ctx) {
  try {
    switch (name) {
      case "get_weather": return await getWeather(args, ctx);
      case "web_search": return await webSearch(args, ctx);
      case "read_page": return await readPage(args, ctx);
      case "calculate": return calculate(args);
      case "get_time": return getTime(args, ctx);
      default: return { error: `No tool called ${name}.` };
    }
  } catch (e) {
    return { error: `${name} failed: ${e?.message || e}` };
  }
}
