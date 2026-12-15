import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runTurn, parseRoute, cleanHistory } from "../worker/brain.js";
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
const ask = (q) => runTurn(env, { messages: [{ role: "user", content: q }], context: { timezone: "America/Los_Angeles", localTime: "Monday" } });

beforeEach(() => _reset());

test("parseRoute reads JSON even with chatter around it, and defaults to heavy", () => {
  assert.deepEqual(parseRoute('Sure! {"tier":"quick","lead":"ignored"} done'), { tier: "quick", lead: "" });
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
  const src = readFileSync(new URL("../worker/brain.js", import.meta.url), "utf8");
  for (const m of src.matchAll(/type: "(text|lead)", text: ([^}]+)}/g)) assert.match(m[2], /^(ev\.text|route\.lead)\s*$/, `canned ${m[1]}: ${m[2]}`);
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
  assert.match(prompts, /never a stock phrase/);
});
