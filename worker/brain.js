// One turn: route (fast model) → answer (quick or heavy) with a tool loop.
// Yields events for the screen:
//   {type:'route', tier, model}      who's answering
//   {type:'lead', text}              spoken right away while heavy works
//   {type:'tool', name, label, state} start/done of a tool
//   {type:'scene', scene}            a visual to animate in
//   {type:'text', text}              reply text, streamed
//   {type:'done', model}             end of turn
//   {type:'error', message}

import { streamChat, complete } from "./nvidia.js";
import { lineup } from "./models.js";
import { routePrompt, answerPrompt } from "./prompts.js";
import { TOOLS, TOOL_LABELS, runTool } from "./tools.js";
import { validateScene } from "../js/scene-schema.js";

const MAX_STEPS = 6;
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

export async function* runTurn(env, { messages, context = {}, signal }) {
  const history = cleanHistory(messages);
  if (!history.length || history[history.length - 1].role !== "user") {
    yield { type: "error", message: "Nothing to answer." };
    return;
  }
  const route = await decide(env, history, context, signal);
  yield { type: "route", tier: route.tier };
  if (route.lead) yield { type: "lead", text: route.lead };

  const convo = [{ role: "system", content: answerPrompt(context, route) }, ...history];
  let model = null;
  let shown = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    const last = step === MAX_STEPS - 1;
    let text = "";
    let calls = [];
    try {
      for await (const ev of streamChat(env, lineup(env, route.tier), { messages: convo, tools: last ? undefined : TOOLS, maxTokens: route.tier === "heavy" ? 4096 : 1024, signal })) {
        if (ev.type === "start" && ev.model !== model) {
          model = ev.model;
          yield { type: "model", model };
        }
        if (ev.type === "text") {
          text += ev.text;
          yield { type: "text", text: ev.text };
        }
        if (ev.type === "tool_calls") calls = ev.calls;
      }
    } catch (e) {
      if (e?.status === 499) return;
      yield { type: "error", message: e?.status === 503 ? "I can't reach my models right now." : "I lost my train of thought there." };
      return;
    }
    if (!calls.length) break;
    convo.push({ role: "assistant", content: text || null, tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments || "{}" } })) });
    for (const c of calls) {
      let args = {};
      try {
        args = JSON.parse(c.arguments || "{}");
      } catch {}
      let result;
      if (c.name === "show") {
        const v = shown >= 3 ? { ok: false, error: "Three visuals is plenty for one reply." } : validateScene(args);
        if (v.ok) {
          shown++;
          yield { type: "scene", scene: v.scene };
          result = { shown: true };
        } else result = { error: v.error };
      } else {
        yield { type: "tool", name: c.name, label: TOOL_LABELS[c.name] || "Working", state: "start" };
        result = await runTool(c.name, args, { ...context, env });
        yield { type: "tool", name: c.name, state: "done" };
      }
      convo.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result).slice(0, 12000) });
    }
    if (signal?.aborted) return;
  }
  yield { type: "done", model };
}
