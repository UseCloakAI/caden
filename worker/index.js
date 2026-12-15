// Caden's Worker: serves the site (static assets) and the brain.
//   POST /v1/turn    {messages, context} → text/event-stream of brain events
//   POST /v1/speech  {text, voice?}      → audio/wav (NVIDIA Magpie)
//   GET  /v1/health
// Optional ACCESS_CODE secret: when set, /v1/* needs header x-caden-code.

import { runTurn } from "./brain.js";
import { handleSpeech } from "./speech.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Per-isolate soft limit: keeps one runaway tab from draining the key ring.
const hits = new Map();
function limited(ip, max = 30) {
  const now = Date.now();
  const h = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  h.push(now);
  hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.length > max;
}

function context(request, body) {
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

function turnStream(env, request, body) {
  const enc = new TextEncoder();
  const ctrl = new AbortController();
  request.signal?.addEventListener?.("abort", () => ctrl.abort());
  const stream = new ReadableStream({
    async start(out) {
      const send = (ev) => out.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      const ping = setInterval(() => out.enqueue(enc.encode(": ping\n\n")), 10_000);
      try {
        for await (const ev of runTurn(env, { messages: body.messages, context: context(request, body), signal: ctrl.signal })) send(ev);
      } catch (e) {
        send({ type: "error", message: "Something went wrong on my side." });
        console.error("[caden] turn", e?.stack || e);
      } finally {
        clearInterval(ping);
        out.close();
      }
    },
    cancel() {
      ctrl.abort();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) return env.ASSETS.fetch(request);

    if (url.pathname === "/v1/health") return json({ ok: true, gated: !!env.ACCESS_CODE });
    if (env.ACCESS_CODE && request.headers.get("x-caden-code") !== env.ACCESS_CODE) return json({ error: "access code needed" }, 401);
    const ip = request.headers.get("cf-connecting-ip") || "local";
    if (limited(ip)) return json({ error: "slow down a little" }, 429);

    if (url.pathname === "/v1/turn" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "JSON body required" }, 400);
      }
      return turnStream(env, request, body);
    }
    if (url.pathname.startsWith("/v1/speech")) return handleSpeech(env, request, ctx, { json, cors: {} });
    return json({ error: "not found" }, 404);
  },
};
