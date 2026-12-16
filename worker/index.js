// Caden's Worker: serves the site (static assets) and fronts the Core.
//   GET  /v1/health                → {ok, gated, ready, authed}
//   POST /v1/auth   {code}         → sets the session cookie
//   POST /v1/logout                → clears it
// Everything below needs the session cookie:
//   POST /v1/ask    {prompt, context} → {id}   (the job runs on the server)
//   GET  /v1/events?job=&from=     → text/event-stream, replayed then live
//   GET  /v1/state                 → recent jobs, running job, brain summary
//   GET  /v1/brain                 → memory graph
//   GET  /v1/node?id=              → one memory and its links
//   POST /v1/seen | /v1/new | /v1/forget | /v1/cancel
//   POST /v1/speech {text, voice?} → audio/wav (NVIDIA Magpie)
// With no ACCESS_CODE secret set, Caden stays closed (fails closed).

import { handleSpeech } from "./speech.js";
import { authed, sessionCookie, clearCookie } from "./auth.js";

export { Core } from "./core.js";

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

// Per-isolate soft limit: keeps one runaway tab from draining the key ring.
const hits = new Map();
export function limited(key, max, now = Date.now()) {
  const h = (hits.get(key) || []).filter((t) => now - t < 60_000);
  h.push(now);
  hits.set(key, h);
  if (hits.size > 5000) hits.clear();
  return h.length > max;
}

export function context(request, body) {
  const cf = request.cf || {};
  const c = body?.context || {};
  const timezone = typeof c.timezone === "string" ? c.timezone.slice(0, 60) : cf.timezone || "UTC";
  let localTime = "";
  try {
    localTime = new Date().toLocaleString("en-US", { timeZone: timezone, dateStyle: "full", timeStyle: "short" });
  } catch {}
  const geo = cf.latitude ? { lat: Number(cf.latitude), lon: Number(cf.longitude), name: [cf.city, cf.region].filter(Boolean).join(", "), country: cf.country } : null;
  return { timezone, localTime, geo };
}

const CORE_ROUTES = new Set(["/v1/events", "/v1/state", "/v1/brain", "/v1/node", "/v1/seen", "/v1/new", "/v1/forget", "/v1/cancel"]);

const core = (env) => env.CORE.get(env.CORE.idFromName("caden"));

// Session cookies are signed with SESSION_SECRET if set, otherwise with a random
// key the Core makes once and keeps (fetched once per isolate).
const keys = new WeakMap();
async function keyed(env) {
  if (env.SESSION_SECRET || !env.ACCESS_CODE) return env;
  let k = keys.get(env.CORE);
  if (!k) {
    k = core(env)
      .fetch("https://core/session-key")
      .then((r) => r.json())
      .then((j) => j.key);
    keys.set(env.CORE, k);
    k.catch(() => keys.delete(env.CORE));
  }
  return { ...env, SESSION_SECRET: await k };
}

function sameOrigin(request, url) {
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return env.ASSETS.fetch(request);
    const ip = request.headers.get("cf-connecting-ip") || "local";

    if (url.pathname === "/v1/health") return json({ ok: true, gated: true, ready: !!env.ACCESS_CODE, authed: await authed(await keyed(env), request) });
    if (!env.ACCESS_CODE) return json({ error: "Caden isn't set up yet." }, 503);
    if (request.method === "POST" && !sameOrigin(request, url)) return json({ error: "wrong origin" }, 403);

    if (url.pathname === "/v1/auth" && request.method === "POST") {
      if (limited(`auth:${ip}`, 10)) return json({ error: "slow down a little" }, 429);
      const body = await request.json().catch(() => ({}));
      const r = await core(env).fetch("https://core/auth", { method: "POST", body: JSON.stringify({ code: body.code, ip }) });
      const out = await r.json();
      return json(out, r.status, out.ok ? { "set-cookie": await sessionCookie(await keyed(env)) } : {});
    }
    if (url.pathname === "/v1/logout" && request.method === "POST") return json({ ok: true }, 200, { "set-cookie": clearCookie() });

    if (!(await authed(await keyed(env), request))) return json({ error: "access code needed" }, 401);
    if (limited(ip, 120)) return json({ error: "slow down a little" }, 429);

    if (url.pathname === "/v1/ask" && request.method === "POST") {
      if (limited(`ask:${ip}`, 20)) return json({ error: "slow down a little" }, 429);
      const body = await request.json().catch(() => null);
      if (!body) return json({ error: "JSON body required" }, 400);
      return core(env).fetch("https://core/ask", { method: "POST", body: JSON.stringify({ prompt: body.prompt, context: context(request, body) }) });
    }
    if (CORE_ROUTES.has(url.pathname)) {
      const target = new URL(url.pathname.slice(3) + url.search, "https://core");
      return core(env).fetch(target, { method: request.method, body: request.method === "POST" ? await request.text() : undefined });
    }
    if (url.pathname.startsWith("/v1/speech")) return handleSpeech(env, request, ctx, { json, cors: {} });
    return json({ error: "not found" }, 404);
  },
};
