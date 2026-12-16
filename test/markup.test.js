import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { TextGuard, parseInlineCalls, stripMarkup } from "../js/markup.js";
import { runAgent } from "../worker/agent.js";
import { TOOLS } from "../worker/tools.js";
import { memStore } from "./mem-store.js";
import { _reset } from "../worker/keys.js";
import { install, text, stop } from "./mock-nvidia.js";

// The exact reply from the live bug (MiniMax writing its call as text).
const MINIMAX = ']<]minimax[>[<tool_call> ]<]minimax[>[[invoke name="web_search">]<]minimax[>[<query>"usecloak.org" OR "use cloak"]<]minimax[>[</query>]<]minimax[>[</invoke> ]<]minimax[>[</tool_call>';

// Feed text in awkward pieces and collect what the guard lets through.
function feed(s, size = 3) {
  const g = new TextGuard();
  let out = "";
  for (let i = 0; i < s.length; i += size) out += g.push(s.slice(i, i + size));
  const end = g.finish();
  return { out: out + end.text, markup: end.markup };
}

test("guard: plain text passes through whole, in any chunking", () => {
  const s = "It's a site for Cloak, an AI platform. 3 < 5 and <b> is fine.";
  for (const n of [1, 2, 5, 40]) assert.equal(feed(s, n).out, s);
});

test("guard: the live MiniMax markup never gets through, in any chunking", () => {
  for (const n of [1, 2, 3, 7, 500]) {
    const r = feed("Checking. " + MINIMAX, n);
    assert.equal(r.out, "Checking. ");
    assert.ok(!/minimax|invoke|tool_call|<query>/i.test(r.out));
    assert.ok(r.markup.length > 20);
  }
});

test("guard: thinking is dropped and the answer after it flows", () => {
  const r = feed("<think>user wants x, check y</think>It's x.", 4);
  assert.equal(r.out, "It's x.");
  assert.equal(r.markup, "");
});

test("parse: MiniMax inline call becomes a real web_search call", () => {
  const calls = parseInlineCalls(MINIMAX, TOOLS);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "web_search");
  assert.deepEqual(JSON.parse(calls[0].arguments), { query: '"usecloak.org" OR "use cloak"' });
});

test("parse: other common inline formats", () => {
  const a = parseInlineCalls('<minimax:tool_call><invoke name="read_page"><parameter name="url">https://usecloak.org</parameter></invoke></minimax:tool_call>', TOOLS);
  assert.deepEqual(JSON.parse(a[0].arguments), { url: "https://usecloak.org" });
  const b = parseInlineCalls('<tool_call>{"name": "calculate", "arguments": {"expression": "2+2"}}</tool_call>', TOOLS);
  assert.equal(b[0].name, "calculate");
  assert.deepEqual(JSON.parse(b[0].arguments), { expression: "2+2" });
  const c = parseInlineCalls("<function=get_time><parameter=timezone>Asia/Tokyo</parameter></function>", TOOLS);
  assert.deepEqual(JSON.parse(c[0].arguments), { timezone: "Asia/Tokyo" });
  assert.deepEqual(parseInlineCalls('<invoke name="rm_rf"><path>/</path></invoke>', TOOLS), []);
});

test("stripMarkup cleans old stored replies", () => {
  assert.equal(stripMarkup(MINIMAX), "");
  assert.equal(stripMarkup("Sure thing. " + MINIMAX), "Sure thing.");
  assert.equal(stripMarkup("<think>hmm</think>Yes."), "Yes.");
});

const env = { NVIDIA_KEYS: "k1" };
const isRoute = (b) => b.messages[0].content.startsWith("You are the fast front");
const collect = async (it) => {
  const out = [];
  for await (const e of it) out.push(e);
  return out;
};
beforeEach(() => _reset());

test("agent: a model that writes its call as text still runs the tool, and nothing raw is shown", async () => {
  const realFetch = globalThis.fetch;
  let n = 0;
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    n++;
    if (n === 1) return [text(MINIMAX.slice(0, 40)), text(MINIMAX.slice(40)), stop()];
    const res = b.messages.find((x) => x.role === "tool");
    assert.ok(res, "tool result went back to the model");
    return [text("It's Cloak's site."), stop()];
  });
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url).includes("nvidia") ? inner(url, init) : new Response("<rss><channel><item><title>Cloak</title><link>https://usecloak.org</link><description>AI platform</description></item></channel></rss>", { status: 200 }));
  const evs = await collect(runAgent(env, { prompt: "figure out what usecloak.org is", store: memStore() }));
  globalThis.fetch = realFetch;
  m.restore();
  const said = evs.filter((e) => e.type === "text").map((e) => e.text).join("");
  assert.equal(said, "It's Cloak's site.");
  const tool = evs.find((e) => e.type === "tool" && e.state === "start");
  assert.equal(tool.name, "web_search");
  assert.ok(evs.some((e) => e.type === "tool" && e.state === "done"));
});

test("agent: unreadable markup on quick hands the step to the heavy lineup", async () => {
  const models = [];
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    models.push(b.model);
    if (models.length === 1) return [text("<tool_call>garbage that is not a call</tool_call>"), stop()];
    return [text("Here you go."), stop()];
  });
  const evs = await collect(runAgent(env, { prompt: "hi", store: memStore() }));
  m.restore();
  assert.equal(evs.filter((e) => e.type === "text").map((e) => e.text).join(""), "Here you go.");
  assert.notEqual(models[0], models[1]);
  assert.match(models[1], /kimi/);
});
