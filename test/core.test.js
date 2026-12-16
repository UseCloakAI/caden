import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Core, fold } from "../worker/core.js";
import { _reset } from "../worker/keys.js";
import { install, text, call, stop } from "./mock-nvidia.js";
import { fakeCtx, readSse } from "./fake-storage.js";

const env = { NVIDIA_KEYS: "key-a", ACCESS_CODE: "1234" };
const isRoute = (b) => b.messages[0].content.startsWith("You are the fast front");
const isMemo = (b) => b.messages[0].content.startsWith("You file memories");
const req = (core, path, body) => core.fetch(new Request("https://core" + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }));
const j = async (p) => (await p).json();

beforeEach(() => _reset());

function script() {
  return install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    if (isMemo(b)) return [text('{"memories":[{"title":"Ludo","body":"Weston\'s game console","kind":"project","cluster":"Projects"},{"title":"Encore","body":"Music app on Ludo","kind":"project","cluster":"Projects"}],"links":[{"a":"Encore","b":"Ludo","rel":"runs on"}]}')];
    return [text("Ludo "), text("sounds "), text("great."), stop()];
  });
}

test("a job runs in the alarm, survives the tab, and files memory afterwards", async () => {
  const ctx = fakeCtx();
  const core = new Core(ctx, env);
  const m = script();
  const { id } = await j(req(core, "/ask", { prompt: "I'm building Ludo with an app called Encore", context: { localTime: "now" } }));
  assert.ok(id);
  assert.ok(ctx.alarm != null, "alarm set to run the job");
  let st = await j(req(core, "/state"));
  assert.equal(st.running, id);

  await core.alarm(); // the answer
  st = await j(req(core, "/state"));
  assert.equal(st.running, null);
  assert.equal(st.jobs[0].status, "done");
  assert.equal(st.jobs[0].reply, "Ludo sounds great.");
  assert.equal(st.unseen, id, "tab that comes back sees the answer it missed");
  assert.ok(ctx.alarm != null, "another alarm queued to file memory");

  await core.alarm(); // memory
  m.restore();
  const brain = await j(req(core, "/brain"));
  assert.deepEqual(brain.counts, { nodes: 2, links: 1, clusters: 1 });
  const ludo = brain.nodes.find((n) => n.title === "Ludo");
  const node = await j(req(core, `/node?id=${ludo.id}`));
  assert.equal(node.links[0].title, "Encore");
  assert.equal(node.links[0].rel, "runs on");

  await req(core, "/seen", { id });
  assert.equal((await j(req(core, "/state"))).unseen, null);

  // Replay after the fact: the stored log is complete and in order.
  const evs = await readSse(await req(core, `/events?job=${id}&from=0`));
  assert.deepEqual(evs.map((e) => e.seq), evs.map((_, i) => i));
  assert.equal(evs.filter((e) => e.type === "text").map((e) => e.text).join(""), "Ludo sounds great.");
  assert.equal(evs.at(-1).type, "done");

  await req(core, "/forget", { id: ludo.id });
  assert.deepEqual((await j(req(core, "/brain"))).counts, { nodes: 1, links: 0, clusters: 1 });
});

test("a tab that joins mid-job gets the replay then the live stream", async () => {
  const ctx = fakeCtx();
  const core = new Core(ctx, env);
  let release;
  const gate = new Promise((r) => (release = r));
  const m = install(async (b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    if (isMemo(b)) return [text("{}")];
    await gate;
    return [text("All "), text("done."), stop()];
  });
  const { id } = await j(req(core, "/ask", { prompt: "hello" }));
  const running = core.alarm();
  await new Promise((r) => setTimeout(r, 30));
  const sse = readSse(await req(core, `/events?job=${id}&from=0`));
  release();
  await running;
  const evs = await sse;
  m.restore();
  assert.deepEqual(evs.map((e) => e.type).filter((t) => t !== "model"), ["route", "text", "done"]);
  assert.equal(evs.find((e) => e.type === "text").text, "All done.", "text coalesced into one event");
});

test("history: the next job sees the last answer; New starts fresh", async () => {
  const ctx = fakeCtx();
  const core = new Core(ctx, env);
  let seen = [];
  const m = install((b) => {
    if (isRoute(b)) return [text('{"tier":"quick"}')];
    if (isMemo(b)) return [text("{}")];
    seen = b.messages.slice(1).map((x) => x.content);
    return [text("reply"), stop()];
  });
  await req(core, "/ask", { prompt: "one" });
  await core.alarm();
  await core.alarm();
  await new Promise((r) => setTimeout(r, 2));
  await req(core, "/ask", { prompt: "two" });
  await core.alarm();
  assert.deepEqual(seen, ["one", "reply", "two"]);
  await new Promise((r) => setTimeout(r, 2));
  await req(core, "/new", {});
  await new Promise((r) => setTimeout(r, 2));
  await req(core, "/ask", { prompt: "three" });
  await core.alarm();
  m.restore();
  assert.deepEqual(seen, ["three"]);
  assert.equal((await j(req(core, "/state"))).jobs.length, 1);
});

test("a job cut off mid-run is marked interrupted on the next alarm, and cancel works", async () => {
  const ctx = fakeCtx();
  const core = new Core(ctx, env);
  const now = Date.now();
  ctx.storage.sql.exec(`INSERT INTO jobs (id, status, prompt, created, updated) VALUES ('old', 'running', 'x', ?, ?)`, now, now);
  ctx.storage.sql.exec(`INSERT INTO jobs (id, status, prompt, created, updated) VALUES ('q', 'queued', 'y', ?, ?)`, now + 1, now + 1);
  await req(core, "/cancel", { id: "q" });
  await core.alarm();
  const st = await j(req(core, "/state"));
  assert.equal(st.jobs.find((x) => x.id === "old").status, "error");
  assert.match(st.jobs.find((x) => x.id === "old").error, /interrupted/);
  assert.equal(st.jobs.find((x) => x.id === "q").status, "cancelled");
});

test("access code: right code passes, five wrong codes lock the address", async () => {
  const core = new Core(fakeCtx(), env);
  assert.equal((await req(core, "/auth", { code: "1234", ip: "1.1.1.1" })).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await req(core, "/auth", { code: "0000", ip: "2.2.2.2" })).status, 401);
  assert.equal((await req(core, "/auth", { code: "0000", ip: "2.2.2.2" })).status, 429);
  assert.equal((await req(core, "/auth", { code: "1234", ip: "2.2.2.2" })).status, 429, "locked even with the right code");
  assert.equal((await req(core, "/auth", { code: "1234", ip: "3.3.3.3" })).status, 200);
  const closed = new Core(fakeCtx(), { NVIDIA_KEYS: "k" });
  assert.equal((await req(closed, "/auth", { code: "", ip: "4.4.4.4" })).status, 401, "no code configured: nothing gets in");
});

test("fold keeps a compact summary of tool steps", () => {
  const s = {};
  fold(s, { type: "tool", id: "a", name: "web_search", label: "Searching", state: "start", note: "q" });
  fold(s, { type: "tool", id: "a", name: "web_search", state: "done", note: "" });
  fold(s, { type: "plan", steps: ["x"], current: 0 });
  assert.deepEqual(s.tools, [{ id: "a", name: "web_search", label: "Searching", state: "done", note: "q" }]);
  assert.deepEqual(s.plan, { steps: ["x"], current: 0 });
});
