// The Core: one Durable Object that holds Caden's memory graph and runs jobs.
// A prompt becomes a job; the job runs in the object's alarm, on the server,
// so it keeps going after the tab closes. Every event is stored, so a tab
// that comes back can replay a running job or read the finished answer.
//
// Free-plan friendly: SQLite storage, one job per alarm invocation (each
// invocation gets its own subrequest allowance), memory filing in its own
// invocation after the answer, text deltas coalesced before they're stored.

import { runAgent, consolidate } from "./agent.js";
import { cleanHistory } from "./brain.js";
import { graphSummary } from "./memory.js";
import { judge, same } from "./auth.js";

const SUBREQUESTS = 46; // of 50 per invocation, minus a little headroom
const TEXT_MS = 150; // coalesce streamed text this long before it becomes an event
const FLUSH_MS = 400; // write buffered events this often
const KEEP_EVENTS = 3; // finished jobs whose event logs are kept for replay
const HISTORY_JOBS = 8;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS nodes (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', cluster TEXT NOT NULL, weight REAL NOT NULL DEFAULT 1, created INTEGER NOT NULL, updated INTEGER NOT NULL, used INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS edges (a TEXT NOT NULL, b TEXT NOT NULL, rel TEXT NOT NULL, weight REAL NOT NULL DEFAULT 1, PRIMARY KEY (a, b))`,
  `CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, prompt TEXT NOT NULL, context TEXT NOT NULL DEFAULT '{}', reply TEXT NOT NULL DEFAULT '', scenes TEXT NOT NULL DEFAULT '[]', steps TEXT NOT NULL DEFAULT '{}', model TEXT, tier TEXT, error TEXT, memo INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS jobs_created ON jobs (created)`,
  `CREATE TABLE IF NOT EXISTS events (job TEXT NOT NULL, seq INTEGER NOT NULL, ev TEXT NOT NULL, PRIMARY KEY (job, seq))`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)`,
];

const FINAL = new Set(["done", "error", "cancelled"]);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const parse = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};

export function jobId(now = Date.now()) {
  return now.toString(36) + Math.random().toString(36).slice(2, 8);
}

// The transcript view of a job: what a tab needs to draw it.
export function jobView(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    prompt: row.prompt,
    reply: row.reply,
    scenes: parse(row.scenes, []),
    steps: parse(row.steps, {}),
    model: row.model,
    tier: row.tier,
    error: row.error,
    seen: !!row.seen,
    created: row.created,
    updated: row.updated,
  };
}

// Fold one event into the job's running summary (steps: recall, plan, tools, memory).
export function fold(summary, ev) {
  const s = summary;
  if (ev.type === "recall") s.recall = ev.nodes;
  else if (ev.type === "plan") s.plan = { steps: ev.steps, current: ev.current };
  else if (ev.type === "lead") s.lead = ev.text;
  else if (ev.type === "tool") {
    s.tools ||= [];
    const t = s.tools.find((x) => x.id === ev.id && ev.id);
    if (t) Object.assign(t, { state: ev.state, note: ev.note || t.note });
    else s.tools.push({ id: ev.id, name: ev.name, label: ev.label, state: ev.state, note: ev.note || "" });
  } else if (ev.type === "memory") {
    s.memory ||= [];
    s.memory.push(...(ev.added || []));
  }
  return s;
}

export class Core {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    for (const q of SCHEMA) this.sql.exec(q);
    this.subs = new Map(); // job → Set<{write, close}>
    this.live = null; // the running job's in-memory state
  }

  q(query, ...args) {
    return this.sql.exec(query, ...args).toArray();
  }
  one(query, ...args) {
    return this.q(query, ...args)[0] || null;
  }
  meta(k, v) {
    if (v === undefined) return this.one(`SELECT v FROM meta WHERE k = ?`, k)?.v ?? null;
    this.sql.exec(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, k, String(v));
  }

  // The key that signs session cookies: random, made once, kept here.
  sessionKey() {
    let k = this.meta("skey");
    if (!k) {
      k = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, "0")).join("");
      this.meta("skey", k);
    }
    return k;
  }

  // ── memory store (the interface agent.js expects) ──────────────────────────
  get store() {
    const self = this;
    return {
      graph: () => ({ nodes: self.q(`SELECT * FROM nodes`), edges: self.q(`SELECT * FROM edges`) }),
      get: (id) => self.one(`SELECT * FROM nodes WHERE id = ?`, id),
      put: (n) =>
        self.sql.exec(
          `INSERT OR REPLACE INTO nodes (id, title, kind, body, cluster, weight, created, updated, used) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          n.id, n.title, n.kind, n.body || "", n.cluster, n.weight || 1, n.created || Date.now(), n.updated || Date.now(), n.used || Date.now(),
        ),
      link: (a, b, rel) => {
        const [x, y] = a < b ? [a, b] : [b, a];
        self.sql.exec(`INSERT INTO edges (a, b, rel, weight) VALUES (?, ?, ?, 1) ON CONFLICT (a, b) DO UPDATE SET weight = MIN(weight + 1, 50), rel = excluded.rel`, x, y, String(rel).slice(0, 40));
      },
      touch: (ids) => {
        const now = Date.now();
        for (const id of ids) self.sql.exec(`UPDATE nodes SET used = ? WHERE id = ?`, now, id);
      },
    };
  }

  // ── requests (already authenticated by the Worker) ─────────────────────────
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
    switch (path) {
      case "/auth":
        return this.auth(body);
      case "/session-key":
        return json({ key: this.sessionKey() });
      case "/ask":
        return this.ask(body);
      case "/events":
        return this.events(url.searchParams.get("job"), Number(url.searchParams.get("from")) || 0);
      case "/state":
        return json(this.state());
      case "/brain":
        return json(this.brain());
      case "/node":
        return this.node(url.searchParams.get("id"));
      case "/seen":
        this.sql.exec(`UPDATE jobs SET seen = 1 WHERE id = ?`, String(body.id || ""));
        return json({ ok: true });
      case "/new":
        this.meta("since", Date.now());
        return json({ ok: true });
      case "/forget":
        return this.forget(String(body.id || ""));
      case "/cancel":
        return this.cancel(String(body.id || ""));
      default:
        return json({ error: "not found" }, 404);
    }
  }

  auth({ code, ip }) {
    const now = Date.now();
    const key = String(ip || "unknown").slice(0, 64);
    const row = this.one(`SELECT n, until FROM fails WHERE ip = ?`, key);
    const r = judge(row, !!this.env.ACCESS_CODE && same(String(code || ""), this.env.ACCESS_CODE), now);
    if (r.row) this.sql.exec(`INSERT INTO fails (ip, n, until) VALUES (?, ?, ?) ON CONFLICT (ip) DO UPDATE SET n = excluded.n, until = excluded.until`, key, r.row.n, r.row.until);
    else if (r.allowed) this.sql.exec(`DELETE FROM fails WHERE ip = ?`, key);
    this.sql.exec(`DELETE FROM fails WHERE until > 0 AND until < ? AND n = 0`, now - 86_400_000);
    return json({ ok: r.allowed, wait: r.wait || 0, left: r.left ?? null }, r.allowed ? 200 : r.wait ? 429 : 401);
  }

  async ask({ prompt, context }) {
    const text = String(prompt || "").trim().slice(0, 8000);
    if (!text) return json({ error: "Nothing to answer." }, 400);
    const busy = this.one(`SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued', 'running')`).n;
    if (busy >= 4) return json({ error: "I've got a few things going already. Give me a moment." }, 429);
    const now = Date.now();
    const id = jobId(now);
    this.sql.exec(`INSERT INTO jobs (id, status, prompt, context, created, updated) VALUES (?, 'queued', ?, ?, ?, ?)`, id, text, JSON.stringify(context || {}).slice(0, 2000), now, now);
    await this.wake(0);
    return json({ id });
  }

  async wake(ms) {
    const at = Date.now() + ms;
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  state() {
    const since = Number(this.meta("since")) || 0;
    const jobs = this.q(`SELECT * FROM jobs WHERE created >= ? ORDER BY created DESC LIMIT 12`, since).reverse().map(jobView);
    const running = jobs.find((j) => j.status === "queued" || j.status === "running") || null;
    const lastDone = [...jobs].reverse().find((j) => FINAL.has(j.status)) || null;
    const { counts, clusters, top } = this.brain();
    return { jobs, running: running?.id || null, unseen: lastDone && !lastDone.seen && lastDone.status === "done" ? lastDone.id : null, brain: { counts, clusters, top }, now: Date.now() };
  }

  brain() {
    const g = this.store.graph();
    return graphSummary(g.nodes, g.edges);
  }

  node(id) {
    const n = this.one(`SELECT * FROM nodes WHERE id = ?`, String(id || ""));
    if (!n) return json({ error: "not found" }, 404);
    const links = this.q(
      `SELECT e.rel AS rel, e.weight AS weight, n.id AS id, n.title AS title, n.cluster AS cluster FROM edges e JOIN nodes n ON n.id = CASE WHEN e.a = ? THEN e.b ELSE e.a END WHERE e.a = ? OR e.b = ? ORDER BY e.weight DESC LIMIT 24`,
      n.id, n.id, n.id,
    );
    return json({ node: n, links });
  }

  forget(id) {
    const n = this.one(`SELECT id FROM nodes WHERE id = ?`, id);
    if (!n) return json({ error: "not found" }, 404);
    this.sql.exec(`DELETE FROM edges WHERE a = ? OR b = ?`, id, id);
    this.sql.exec(`DELETE FROM nodes WHERE id = ?`, id);
    return json({ ok: true });
  }

  cancel(id) {
    const row = this.one(`SELECT status FROM jobs WHERE id = ?`, id);
    if (!row) return json({ error: "not found" }, 404);
    if (row.status === "queued") {
      this.sql.exec(`UPDATE jobs SET status = 'cancelled', updated = ? WHERE id = ?`, Date.now(), id);
      this.close(id);
    } else if (row.status === "running" && this.live?.id === id) this.live.ctrl.abort();
    return json({ ok: true });
  }

  // ── event log + live subscribers ───────────────────────────────────────────
  events(job, from) {
    const row = job && this.one(`SELECT status FROM jobs WHERE id = ?`, job);
    if (!row) return json({ error: "not found" }, 404);
    const enc = new TextEncoder();
    let sub;
    const stream = new ReadableStream({
      start: (out) => {
        const write = (rec) => out.enqueue(enc.encode(`id: ${rec.seq}\ndata: ${JSON.stringify({ ...rec.ev, seq: rec.seq })}\n\n`));
        const ping = setInterval(() => out.enqueue(enc.encode(`: ping\n\n`)), 15_000);
        const close = () => {
          clearInterval(ping);
          try {
            out.enqueue(enc.encode(`event: end\ndata: {}\n\n`));
            out.close();
          } catch {}
        };
        sub = { write, close, ping };
        // Replay what's stored, then what's buffered, then go live. No await in
        // between, so nothing can slip through the gap.
        let last = from - 1;
        for (const r of this.q(`SELECT seq, ev FROM events WHERE job = ? AND seq >= ? ORDER BY seq`, job, from)) {
          write({ seq: r.seq, ev: JSON.parse(r.ev) });
          last = r.seq;
        }
        if (this.live?.id === job) for (const rec of this.live.buf) if (rec.seq > last) write(rec);
        const status = this.one(`SELECT status FROM jobs WHERE id = ?`, job).status;
        if (FINAL.has(status)) return close();
        (this.subs.get(job) || this.subs.set(job, new Set()).get(job)).add(sub);
      },
      cancel: () => {
        clearInterval(sub?.ping);
        this.subs.get(job)?.delete(sub);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  close(job) {
    for (const s of this.subs.get(job) || []) s.close();
    this.subs.delete(job);
  }

  emit(ev) {
    const L = this.live;
    if (ev.type === "text") {
      L.text += ev.text;
      L.reply += ev.text;
      if (!L.textTimer) L.textTimer = setTimeout(() => this.flushText(), TEXT_MS);
      return;
    }
    this.flushText();
    this.push(ev);
  }

  flushText() {
    const L = this.live;
    if (!L) return;
    clearTimeout(L.textTimer);
    L.textTimer = null;
    if (!L.text) return;
    const text = L.text;
    L.text = "";
    this.push({ type: "text", text });
  }

  push(ev) {
    const L = this.live;
    const rec = { seq: L.seq++, ev };
    L.buf.push(rec);
    if (ev.type === "scene") L.scenes.push(ev.scene);
    if (ev.type === "model") L.model = ev.model;
    if (ev.type === "route") L.tier = ev.tier;
    fold(L.steps, ev);
    for (const s of this.subs.get(L.id) || []) s.write(rec);
    if (!L.flushTimer) L.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  flush() {
    const L = this.live;
    if (!L) return;
    clearTimeout(L.flushTimer);
    L.flushTimer = null;
    for (const rec of L.buf) this.sql.exec(`INSERT OR REPLACE INTO events (job, seq, ev) VALUES (?, ?, ?)`, L.id, rec.seq, JSON.stringify(rec.ev));
    L.buf = [];
    this.sql.exec(
      `UPDATE jobs SET reply = ?, scenes = ?, steps = ?, model = ?, tier = ?, updated = ? WHERE id = ?`,
      L.reply, JSON.stringify(L.scenes), JSON.stringify(L.steps), L.model, L.tier, Date.now(), L.id,
    );
  }

  // ── the job runner ─────────────────────────────────────────────────────────
  async alarm() {
    const now = Date.now();
    // Only an alarm runs jobs, and alarms never overlap: a job still marked
    // running here was cut off (a deploy, an eviction).
    this.sql.exec(`UPDATE jobs SET status = 'error', error = 'I was interrupted. Ask me again and I''ll pick it up.', updated = ? WHERE status = 'running'`, now);
    const next = this.one(`SELECT * FROM jobs WHERE status = 'queued' ORDER BY created LIMIT 1`);
    if (next) await this.run(next);
    else {
      const memo = this.one(`SELECT * FROM jobs WHERE status = 'done' AND memo = 0 ORDER BY created LIMIT 1`);
      if (memo) await this.file(memo);
    }
    this.tidy();
    const more = this.one(`SELECT (SELECT COUNT(*) FROM jobs WHERE status = 'queued') AS q, (SELECT COUNT(*) FROM jobs WHERE status = 'done' AND memo = 0) AS m`);
    if (more.q || more.m) await this.ctx.storage.setAlarm(Date.now() + (more.q ? 0 : 300));
  }

  history(before) {
    const since = Number(this.meta("since")) || 0;
    const rows = this.q(`SELECT prompt, reply FROM jobs WHERE created >= ? AND created < ? AND status = 'done' ORDER BY created DESC LIMIT ?`, since, before, HISTORY_JOBS).reverse();
    return cleanHistory(rows.flatMap((r) => [{ role: "user", content: r.prompt }, { role: "assistant", content: r.reply }]));
  }

  // Count outbound requests so a job stays inside one invocation's allowance.
  async metered(work) {
    const base = globalThis.fetch;
    let used = 0;
    globalThis.fetch = (...a) => {
      used++;
      return base(...a);
    };
    try {
      return await work(() => SUBREQUESTS - used);
    } finally {
      globalThis.fetch = base;
    }
  }

  async run(row) {
    const ctrl = new AbortController();
    this.live = { id: row.id, ctrl, seq: 0, buf: [], text: "", reply: "", scenes: [], steps: {}, model: null, tier: null, textTimer: null, flushTimer: null };
    this.sql.exec(`UPDATE jobs SET status = 'running', updated = ? WHERE id = ?`, Date.now(), row.id);
    let status = "done";
    let error = null;
    try {
      await this.metered(async (budget) => {
        const it = runAgent(this.env, { history: this.history(row.created), prompt: row.prompt, context: parse(row.context, {}), store: this.store, signal: ctrl.signal, budget });
        for await (const ev of it) {
          if (ev.type === "error") {
            status = "error";
            error = ev.message;
          }
          this.emit(ev);
        }
      });
      if (ctrl.signal.aborted) {
        status = "cancelled";
        this.emit({ type: "error", message: "Stopped." });
      }
    } catch (e) {
      console.error("[caden] job", e?.stack || e);
      status = ctrl.signal.aborted ? "cancelled" : "error";
      error = "Something went wrong on my side.";
      this.emit({ type: "error", message: error });
    }
    this.flushText();
    this.flush();
    this.sql.exec(`UPDATE jobs SET status = ?, error = ?, memo = ?, updated = ? WHERE id = ?`, status, error, status === "done" ? 0 : 2, Date.now(), row.id);
    this.live = null;
    this.close(row.id);
  }

  // File the finished exchange into memory, in its own invocation.
  async file(row) {
    let mark = 1;
    try {
      await this.metered(() => consolidate(this.env, { prompt: row.prompt, reply: row.reply, store: this.store }));
    } catch (e) {
      console.error("[caden] memory", e?.stack || e);
      mark = 2;
    }
    this.sql.exec(`UPDATE jobs SET memo = ? WHERE id = ?`, mark, row.id);
  }

  tidy() {
    const keep = this.q(`SELECT id FROM jobs WHERE status IN ('done', 'error', 'cancelled') ORDER BY created DESC LIMIT ?`, KEEP_EVENTS).map((r) => r.id);
    const active = this.q(`SELECT id FROM jobs WHERE status IN ('queued', 'running')`).map((r) => r.id);
    const ids = [...keep, ...active];
    if (ids.length) this.sql.exec(`DELETE FROM events WHERE job NOT IN (${ids.map(() => "?").join(", ")})`, ...ids);
    else this.sql.exec(`DELETE FROM events`);
  }
}
