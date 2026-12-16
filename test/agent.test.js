import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRoute, cleanHistory } from "../worker/brain.js";
import { runAgent, applyMemories, weatherScene } from "../worker/agent.js";
import { memStore } from "./mem-store.js";
import { streamChat } from "../worker/nvidia.js";
import { MODELS } from "../worker/models.js";
import { _reset } from "../worker/keys.js";
import { install, text, call, stop } from "./mock-nvidia.js";

const env = { NVIDIA_KEYS: "key-a,key-b" };
const isRoute = (b) => b.messages[0].content.startsWith("You are the fast front");
const collect = async (it) => {
  const out = [];
  for await (const ev of it) out.push(ev);
  return out;
};
const ask = (q, store = memStore()) => runAgent(env, { prompt: q, context: { timezone: "America/Los_Angeles", localTime: "Monday" }, store });

beforeEach(() => _reset());

test("parseRoute reads JSON even with chatter around it, and defaults to heavy", () => {
  assert.deepEqual(parseRoute('Sure! {"tier":"quick","lead":"Checking the weather, one sec."} done'), { tier: "quick", lead: "Checking the weather, one sec." });
  assert.deepEqual(parseRoute('{"tier":"quick","lead":""}'), { tier: "quick", lead: "" });
  assert.deepEqual(parseRoute('{"tier":"heavy","lead":"Let me dig into flights."}'), { tier: "heavy", lead: "Let me dig into flights." });
  assert.deepEqual(parseRoute("I think quick"), { tier: "heavy", lead: "" });
  assert.deepEqual(parseRoute('{"tier":"medium"}'), { tier: "heavy", lead: "" });
});

test("quick tier answers straight away with no lead-in", async () => {
  const m = install((b) => (isRoute(b) ? [text('{"tier":"quick","lead":""}')] : [text("Hey "), text("Weston."), stop()]));
  const evs = await collect(ask("hi"));
  m.restore();
  assert.deepEqual(evs.filter((e) => e.type === "route"), [{ type: "route", tier: "quick" }]);
  assert.equal(evs.filter((e) => e.type === "lead").length, 0);
  assert.equal(evs.filter((e) => e.type === "text").map((e) => e.text).join(""), "Hey Weston.");
  assert.equal(m.log[1].model, MODELS.LIGHTNING.model);
  assert.equal(evs.at(-1).type, "done");
});

test("heavy tier: lead-in first, Kimi 404 fails over to Ultra, and Kimi is benched for the next turn", async () => {
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"heavy","lead":"Give me a second to compare those."}')];
    if (b.model === MODELS.KIMI.model) return { status: 404 };
    return [text("Ultra here."), stop()];
  });
  const evs = await collect(ask("compare two phone plans for me"));
  assert.equal(evs.find((e) => e.type === "lead").text, "Give me a second to compare those.");
  assert.equal(evs.find((e) => e.type === "model").model, MODELS.ULTRA.model);
  const answer = m.log.find((l) => l.model === MODELS.ULTRA.model);
  assert.match(answer.body.messages[0].content, /You already said out loud: "Give me a second/);
  assert.deepEqual(answer.body.chat_template_kwargs, { enable_thinking: true });

  m.log.length = 0;
  await collect(ask("and a third plan?"));
  m.restore();
  const answering = m.log.filter((l) => !isRoute(l.body));
  assert.equal(answering[0].model, MODELS.ULTRA.model, "benched Kimi is skipped first");
});

test("a rate-limited key rotates to the next key on the same model", async () => {
  const m = install((b, key) => (key === "key-a" ? { status: 429 } : [text("ok"), stop()]));
  const evs = await collect(streamChat(env, [{ model: "m1", firstTokenMs: 1000 }], { messages: [] }));
  m.restore();
  assert.equal(evs.find((e) => e.type === "start").model, "m1");
  assert.deepEqual(m.log.map((l) => l.key), ["key-a", "key-b"]);
});

test("a model that misses its first-token deadline is skipped", async () => {
  const m = install((b, key, n, init) => {
    if (b.model === "slow") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    return [text("fast"), stop()];
  });
  const t0 = Date.now();
  const evs = await collect(streamChat(env, [{ model: "slow", firstTokenMs: 60 }, { model: "fast", firstTokenMs: 1000 }], { messages: [] }));
  m.restore();
  assert.equal(evs.find((e) => e.type === "start").model, "fast");
  assert.ok(Date.now() - t0 < 1000);
});

test("models that refuse extra params get retried without them", async () => {
  const m = install((b) => (b.chat_template_kwargs ? { status: 400 } : [text("fine"), stop()]));
  const evs = await collect(streamChat(env, [{ model: "m", firstTokenMs: 1000, extra: { chat_template_kwargs: { enable_thinking: true } } }], { messages: [] }));
  m.restore();
  assert.equal(evs.find((e) => e.type === "text").text, "fine");
});

test("tool loop: runs tools, shows a visual, then answers", async () => {
  let step = 0;
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    step++;
    if (step === 1) return [call("calculate", { expression: "1200*12" }, "a"), stop("tool_calls")];
    if (step === 2) {
      const toolMsg = b.messages.at(-1);
      assert.equal(toolMsg.role, "tool");
      assert.match(toolMsg.content, /14400/);
      return [call("show", { kind: "stat", data: { value: "$14,400", label: "Rent per year" } }, "b"), stop("tool_calls")];
    }
    return [text("That's fourteen thousand four hundred a year."), stop()];
  });
  const evs = await collect(ask("what's 1200 a month over a year"));
  m.restore();
  const types = evs.map((e) => e.type);
  assert.ok(types.indexOf("tool") < types.indexOf("scene"));
  assert.ok(types.indexOf("scene") < types.indexOf("text"), "visual lands before the words about it");
  const scene = evs.find((e) => e.type === "scene").scene;
  assert.equal(scene.kind, "stat");
  assert.equal(scene.value, "$14,400");
});

test("a bad visual is bounced back to the model with a reason, not shown", async () => {
  let step = 0;
  let feedback = "";
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    step++;
    if (step === 1) return [call("show", { kind: "hologram", data: {} }), stop("tool_calls")];
    feedback = b.messages.at(-1).content;
    return [text("Here's the short version."), stop()];
  });
  const evs = await collect(ask("show me something"));
  m.restore();
  assert.equal(evs.filter((e) => e.type === "scene").length, 0);
  assert.match(feedback, /unknown kind/);
});

test("when every model is down, the user hears a plain error", async () => {
  const m = install(() => ({ status: 503 }));
  const evs = await collect(ask("hello?"));
  m.restore();
  assert.equal(evs.at(-1).type, "error");
});

test("history is cleaned and capped", () => {
  const h = cleanHistory([{ role: "system", content: "x" }, ...Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "m" + i })), { role: "user", content: "" }]);
  assert.equal(h.length, 16);
  assert.ok(h.every((m) => m.role !== "system"));
});

// Nothing Caden says is canned: every spoken/written word comes from a model.
test("not hard-coded: replies and lead-ins only come from model output", async () => {
  const src = readFileSync(new URL("../worker/agent.js", import.meta.url), "utf8");
  for (const m of src.matchAll(/type: "(text|lead)", text: ([^}]+)}/g)) assert.match(m[2], /^(ev\.text|route\.lead|piece)\s*$/, `canned ${m[1]}: ${m[2]}`);
  const leads = [];
  for (const lead of ["Let me look into that for you.", "Pulling up the numbers now."]) {
    _reset();
    const mm = install((b) => (isRoute(b) ? [text(JSON.stringify({ tier: "heavy", lead }))] : [text("ok"), stop()]));
    const evs = await collect(ask("plan my week"));
    mm.restore();
    leads.push(evs.find((e) => e.type === "lead").text);
  }
  assert.notEqual(leads[0], leads[1]);
  const prompts = readFileSync(new URL("../worker/prompts.js", import.meta.url), "utf8");
  assert.match(prompts, /never a stock phrase/i);
});

test("agent: recalls memory into the prompt and files a note with remember", async () => {
  const store = memStore();
  applyMemories(store, { memories: [{ id: "nludo", title: "Ludo", body: "Weston's browser game console", kind: "project", cluster: "Projects" }] });
  let step = 0;
  let system = "";
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    step++;
    system = b.messages[0].content;
    if (step === 1) return [call("remember", { title: "Encore", body: "A music app in Ludo", kind: "project", cluster: "Projects", related: ["Ludo"] }), stop("tool_calls")];
    return [text("Noted."), stop()];
  });
  const evs = await collect(ask("Ludo is getting an app called Encore", store));
  m.restore();
  assert.match(system, /Ludo \(project, Projects\): Weston's browser game console/);
  assert.equal(evs[0].type, "recall");
  const mem = evs.find((e) => e.type === "memory");
  assert.equal(mem.added[0].title, "Encore");
  assert.equal(mem.links, 1);
  assert.equal(store.E.size, 1);
});

test("agent: weather tool puts its own card on screen, and the model is told", async () => {
  let toolMsg = "";
  let step = 0;
  const m = install((b, key, n, init) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    step++;
    if (step === 1) return [call("get_weather", { place: "Tokyo" }), stop("tool_calls")];
    toolMsg = b.messages.at(-1).content;
    return [text("Mild in Tokyo."), stop()];
  });
  const orig = globalThis.fetch;
  const fakeWeather = async (url, init) => {
    const u = String(url);
    if (u.includes("geocoding-api")) return Response.json({ results: [{ latitude: 35.7, longitude: 139.7, name: "Tokyo", admin1: "Tokyo" }] });
    if (u.includes("api.open-meteo.com"))
      return Response.json({
        current: { time: "2026-12-16T10:00", temperature_2m: 12.4, apparent_temperature: 11, weather_code: 2, wind_speed_10m: 8, relative_humidity_2m: 50, is_day: 1 },
        hourly: { time: ["2026-12-16T10:00", "2026-12-16T11:00"], temperature_2m: [12, 13], weather_code: [2, 3], precipitation_probability: [0, 10] },
        daily: { time: ["2026-12-16", "2026-12-17"], weather_code: [2, 61], temperature_2m_max: [14, 11], temperature_2m_min: [6, 5], precipitation_probability_max: [5, 70] },
      });
    return orig(url, init);
  };
  globalThis.fetch = fakeWeather;
  const evs = await collect(ask("weather in tokyo"));
  globalThis.fetch = orig;
  m.restore();
  const scene = evs.find((e) => e.type === "scene")?.scene;
  assert.equal(scene.kind, "weather");
  assert.equal(scene.now.temp, 12);
  assert.equal(scene.days.length, 2);
  assert.match(toolMsg, /already on screen/);
  const tools = evs.filter((e) => e.type === "tool");
  assert.deepEqual(tools.map((t) => t.state), ["start", "done"]);
  assert.equal(tools[0].note, "Tokyo");
});

test("agent: plan events, and the step budget stops tools before the allowance runs out", async () => {
  let step = 0;
  let toolsOffered = [];
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"heavy","lead":"On it."}')];
    step++;
    toolsOffered.push(!!b.tools);
    if (step === 1) return [call("plan", { steps: ["Search", "Compare", "Answer"], current: 0 }), stop("tool_calls")];
    if (step === 2) return [call("web_search", { query: "x" }), stop("tool_calls")];
    return [text("Done."), stop()];
  });
  let left = 15;
  const evs = await collect(runAgent(env, { prompt: "research x", store: memStore(), budget: () => left }));
  m.restore();
  assert.deepEqual(evs.find((e) => e.type === "plan"), { type: "plan", steps: ["Search", "Compare", "Answer"], current: 0 });
  assert.equal(evs.filter((e) => e.type === "tool").length, 0, "no lookups once the allowance is low");
  assert.equal(evs.at(-1).type, "done");
  assert.ok(toolsOffered.includes(true));
  left = 10;
  step = 0;
  toolsOffered = [];
  const m2 = install((b) => (isRoute(b) ? [text('{"tier":"quick"}')] : (toolsOffered.push(!!b.tools), [text("Short."), stop()])));
  await collect(runAgent(env, { prompt: "hi", store: memStore(), budget: () => left }));
  m2.restore();
  assert.deepEqual(toolsOffered, [false], "low allowance: answer without tools");
});

test("weatherScene ignores errors", () => {
  assert.equal(weatherScene({ error: "x" }), null);
  assert.equal(weatherScene(null), null);
});
