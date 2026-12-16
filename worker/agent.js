// Caden's agent: one job from prompt to answer.
//   recall memory → route (quick/heavy) → tool loop (web, weather, memory,
//   plan, visuals) → answer. Consolidation (filing what's worth keeping) runs
//   separately, after the answer, so it never slows the reply.
//
// Yields events for the screen; the Core Durable Object stores each one so a
// closed tab can replay the job when it comes back:
//   {type:'recall', nodes:[{id,title,cluster,why}]}
//   {type:'route', tier}            {type:'model', model}
//   {type:'lead', text}             spoken right away, before the work starts
//   {type:'plan', steps, current}   the agent's own plan for a multi-step job
//   {type:'tool', id, name, label, state:'start'|'done'|'error', note}
//   {type:'memory', added:[{id,title,cluster}], links}
//   {type:'scene', scene}           a visual to animate in
//   {type:'text', text}             reply text, streamed
//   {type:'done', model}            {type:'error', message}
//
// The memory store is an interface (see core.js) so this runs in tests too:
//   graph() → {nodes, edges}; get(id); put(row); link(a, b, rel); touch(ids)

import { streamChat, complete } from "./nvidia.js";
import { lineup } from "./models.js";
import { decide } from "./brain.js";
import { answerPrompt, consolidatePrompt } from "./prompts.js";
import { TOOLS, TOOL_LABELS, runTool } from "./tools.js";
import { validateScene } from "../js/scene-schema.js";
import { TextGuard, parseInlineCalls } from "../js/markup.js";
import { recall, memoryBlock, parseConsolidation, mergeNode, cleanNode, titleKey, KINDS } from "./memory.js";

export const STEPS = { quick: 4, heavy: 10 };
const MAX_SCENES = 3;

const fn = (name, description, properties, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const AGENT_TOOLS = [
  fn("recall_memory", "Search your long-term memory (linked notes about the user, their people, projects, preferences, and things you've learned together). Use it when the answer may depend on something said in an earlier conversation.", { query: { type: "string" } }, ["query"]),
  fn(
    "remember",
    "File something worth keeping in long-term memory right now: a fact about the user, a person, a project, a preference, a plan, a place. Only things that will still matter later. Link it to related notes by title.",
    {
      title: { type: "string", description: "Short name of the note, e.g. 'Ludo' or 'Prefers short answers'" },
      body: { type: "string", description: "One or two sentences: what's worth knowing." },
      kind: { type: "string", enum: KINDS },
      cluster: { type: "string", description: "Broad area of life, e.g. Projects, People, School, Health, Interests, Places" },
      related: { type: "array", items: { type: "string" }, description: "Titles of existing notes this connects to" },
    },
    ["title", "body"],
  ),
  fn(
    "plan",
    "For a job with several steps (research, comparisons, planning), lay out your plan before you start, and call again to move the marker as you go. Skip it for simple asks.",
    { steps: { type: "array", items: { type: "string" }, description: "2 to 6 short steps" }, current: { type: "integer", description: "Index of the step you're on" } },
    ["steps"],
  ),
];

const tidy = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// Write consolidated memories and links into the store. Returns what changed.
export function applyMemories(store, { memories = [], links = [] }, now = Date.now()) {
  const { nodes } = store.graph();
  const byKey = new Map(nodes.map((n) => [titleKey(n.title), n.id]));
  const ids = new Set(nodes.map((n) => n.id));
  const added = [];
  let updated = 0;
  for (const m of memories) {
    const existing = store.get(m.id);
    store.put(mergeNode(existing, m, now));
    byKey.set(titleKey(m.title), m.id);
    ids.add(m.id);
    if (existing) updated++;
    else added.push({ id: m.id, title: m.title, cluster: m.cluster });
  }
  const resolve = (ref) => (ids.has(ref) ? ref : byKey.get(titleKey(ref)) || null);
  let linked = 0;
  for (const l of links) {
    const a = resolve(l.a);
    const b = resolve(l.b);
    if (a && b && a !== b) {
      store.link(a, b, l.rel || "relates to");
      linked++;
    }
  }
  return { added, updated, links: linked };
}

// The answer card for weather comes straight from the tool data, so the
// forecast is always on screen when Caden talks about it.
export function weatherScene(data) {
  if (!data || data.error || !data.now) return null;
  const v = validateScene({
    kind: "weather",
    layout: "side",
    data: { place: data.place, unit: data.unit, now: { temp: data.now.temp, condition: data.now.condition, label: data.now.words }, high: data.high, low: data.low, hours: data.hours, days: data.days },
  });
  return v.ok ? v.scene : null;
}

const noBudget = () => Infinity;

export async function* runAgent(env, { history = [], prompt, context = {}, store, signal, budget = noBudget }) {
  prompt = tidy(prompt, 8000);
  if (!prompt) {
    yield { type: "error", message: "Nothing to answer." };
    return;
  }

  // 1. Recall: what Caden already knows that bears on this.
  const lastReply = history.filter((m) => m.role === "assistant").at(-1)?.content || "";
  const { nodes, edges } = store.graph();
  const recalled = recall(nodes, edges, `${prompt} ${lastReply.slice(0, 300)}`);
  if (recalled.length) {
    store.touch(recalled.map((n) => n.id));
    yield { type: "recall", nodes: recalled.map((n) => ({ id: n.id, title: n.title, cluster: n.cluster, why: n.why })) };
  }

  // 2. Route.
  const convoHistory = [...history, { role: "user", content: prompt }];
  let route;
  try {
    route = await decide(env, convoHistory, context, signal);
  } catch {
    return;
  }
  yield { type: "route", tier: route.tier };
  if (route.lead) yield { type: "lead", text: route.lead };

  // 3. Tool loop.
  const convo = [{ role: "system", content: answerPrompt(context, { ...route, memory: memoryBlock(recalled) }) }, ...convoHistory];
  const tools = [...TOOLS, ...AGENT_TOOLS];
  const maxSteps = STEPS[route.tier] || STEPS.quick;
  let model = null;
  let shown = 0;
  let wrote = false;
  let tier = route.tier;
  let rescued = false;
  for (let step = 0; step < maxSteps; step++) {
    if (budget() < 6) break;
    const last = step === maxSteps - 1 || budget() < 14;
    let text = "";
    let calls = [];
    // Plain text streams out; anything that looks like markup is held back.
    const guard = new TextGuard();
    const emit = function* (piece) {
      if (!piece) return;
      text += piece;
      wrote = true;
      yield { type: "text", text: piece };
    };
    try {
      for await (const ev of streamChat(env, lineup(env, tier), { messages: convo, tools: last ? undefined : tools, maxTokens: tier === "heavy" ? 4096 : 1200, signal })) {
        if (ev.type === "start" && ev.model !== model) {
          model = ev.model;
          yield { type: "model", model };
        }
        if (ev.type === "text") yield* emit(guard.push(ev.text));
        if (ev.type === "tool_calls") calls = ev.calls;
      }
    } catch (e) {
      if (e?.status === 499 || signal?.aborted) return;
      yield { type: "error", message: e?.status === 503 ? "I can't reach my models right now." : "I lost my train of thought there." };
      return;
    }
    const held = guard.finish();
    yield* emit(held.text);
    if (held.markup && !calls.length) {
      // The model wrote its tool calls as text. Read them back; if that fails
      // and nothing useful was said, hand the step to the heavy lineup once.
      calls = last ? [] : parseInlineCalls(held.markup, tools);
      if (!calls.length && !text.trim() && !rescued && tier !== "heavy") {
        rescued = true;
        tier = "heavy";
        step--;
        continue;
      }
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
        const v = shown >= MAX_SCENES ? { ok: false, error: "Three visuals is plenty for one reply." } : validateScene(args);
        if (v.ok) {
          shown++;
          yield { type: "scene", scene: v.scene };
          result = { shown: true };
        } else result = { error: v.error };
      } else if (c.name === "plan") {
        const steps = (Array.isArray(args.steps) ? args.steps : []).map((s) => tidy(s, 80)).filter(Boolean).slice(0, 6);
        const current = Math.max(0, Math.min(steps.length - 1, Number.isInteger(args.current) ? args.current : 0));
        if (steps.length) yield { type: "plan", steps, current };
        result = steps.length ? { ok: true } : { error: "steps must be a list of short strings" };
      } else if (c.name === "recall_memory") {
        yield { type: "tool", id: c.id, name: c.name, label: "Searching memory", state: "start", note: tidy(args.query, 80) };
        const g = store.graph();
        const found = recall(g.nodes, g.edges, String(args.query || ""), { k: 10 });
        store.touch(found.map((n) => n.id));
        result = { notes: memoryBlock(found) };
        yield { type: "tool", id: c.id, name: c.name, state: "done", note: `${found.length} notes` };
      } else if (c.name === "remember") {
        const node = cleanNode(args);
        if (!node) result = { error: "a note needs a title" };
        else {
          const related = (Array.isArray(args.related) ? args.related : []).slice(0, 6).map((r) => ({ a: node.title, b: tidy(r, 80), rel: "relates to" }));
          const r = applyMemories(store, { memories: [node], links: related });
          yield { type: "memory", added: r.added, links: r.links };
          result = { saved: node.id, links: r.links };
        }
      } else {
        const label = TOOL_LABELS[c.name] || "Working";
        const note = tidy(args.query || args.place || args.url || args.expression || args.timezone || "", 80);
        if (budget() < 16) {
          result = { error: "Out of lookups for this run. Answer with what you have." };
        } else {
          yield { type: "tool", id: c.id, name: c.name, label, state: "start", note };
          result = await runTool(c.name, args, { ...context, env });
          if (c.name === "get_weather" && shown < MAX_SCENES) {
            const scene = weatherScene(result);
            if (scene) {
              shown++;
              yield { type: "scene", scene };
              result = { ...result, card_on_screen: "A forecast card with this data is already on screen. Don't call show for it; just talk." };
            }
          }
          yield { type: "tool", id: c.id, name: c.name, state: result?.error ? "error" : "done", note: result?.error ? tidy(result.error, 80) : "" };
        }
      }
      convo.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result).slice(0, 12000) });
    }
    if (signal?.aborted) return;
  }
  if (!wrote && !signal?.aborted) {
    yield { type: "error", message: "I ran out of room before I could answer. Ask me again and I'll pick it up." };
    return;
  }
  yield { type: "done", model };
}

// After the answer: the quick model files what's worth keeping. Returns the
// changes, or null when nothing came back.
export async function consolidate(env, { prompt, reply, store, signal }) {
  if (!tidy(reply, 10)) return null;
  const { nodes, edges } = store.graph();
  const near = recall(nodes, edges, `${prompt} ${reply.slice(0, 600)}`, { k: 12 });
  const { text } = await complete(env, lineup(env, "quick"), {
    messages: [
      { role: "system", content: consolidatePrompt() },
      { role: "user", content: `Existing notes that may relate:\n${memoryBlock(near)}\n\nThe exchange:\nUser: ${tidy(prompt, 3000)}\nCaden: ${tidy(reply, 4000)}` },
    ],
    maxTokens: 900,
    signal,
  });
  const parsed = parseConsolidation(text);
  if (!parsed.memories.length && !parsed.links.length) return { added: [], updated: 0, links: 0 };
  return applyMemories(store, parsed);
}
