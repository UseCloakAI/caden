// Routing: the fast model reads the ask and picks quick or heavy, and writes
// the spoken lead-in while heavy works. The agent loop lives in agent.js.

import { complete } from "./nvidia.js";
import { lineup } from "./models.js";
import { routePrompt } from "./prompts.js";

const MAX_HISTORY = 16;

export function cleanHistory(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
}

// Pull {"tier","lead"} out of whatever the route model wrote.
export function parseRoute(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]);
      const tier = j.tier === "quick" ? "quick" : j.tier === "heavy" ? "heavy" : null;
      if (tier) return { tier, lead: tier === "heavy" ? String(j.lead || "").replace(/\s+/g, " ").trim().slice(0, 140) : "" };
    } catch {}
  }
  // Can't tell: give it to the smartest model, with no lead-in.
  return { tier: "heavy", lead: "" };
}

export async function decide(env, history, ctx, signal) {
  try {
    const { text } = await complete(env, lineup(env, "route"), {
      messages: [{ role: "system", content: routePrompt(ctx) }, ...history.slice(-6)],
      maxTokens: 80,
      signal,
    });
    return parseRoute(text);
  } catch (e) {
    if (e?.status === 499) throw e;
    return { tier: "heavy", lead: "" };
  }
}
