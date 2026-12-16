// Caden: the screen. The universe (memory as a solar system), the network
// panel, the session log, the gate, voice, and following jobs that run on the
// server whether or not this tab is open.

import { Universe, PALETTE, hash, css } from "./universe.js";
import { Net, hostFor } from "./net.js";
import * as api from "./brain.js";
import { Stage } from "./scene.js";
import { SentenceStream } from "./sentences.js";
import { Mic, Listener, Speaker, BargeIn, canListen } from "./voice.js";
import { sfx, setSounds, audio } from "./sfx.js";
import { carry, toks } from "./caption.js";
import { wordmark } from "./wordmark.js";

const $ = (id) => document.getElementById(id);
const app = $("app");
const params = new URLSearchParams(location.search);
const store = {
  get: (k, d) => {
    try {
      return JSON.parse(localStorage.getItem("caden." + k)) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem("caden." + k, JSON.stringify(v));
    } catch {}
  },
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const mobile = () => matchMedia("(max-width: 760px)").matches;
const cssVar = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;

// Low-end machines (Chromebooks, older phones) get the lite tier: 30 fps cap,
// fewer points, lower resolution. ?lite forces it, ?full turns it off.
const lite = params.has("lite") || (!params.has("full") && ((navigator.hardwareConcurrency || 8) <= 4 || /CrOS/.test(navigator.userAgent) || (navigator.deviceMemory || 8) <= 4));

$("wordmark").innerHTML = wordmark("CADEN", { cell: 3, gap: 1 });
$("gateMark").innerHTML = wordmark("CADEN", { cell: 5, gap: 1 });
setSounds(store.get("sounds", true));

let state = "idle";
let following = null; // { id, ctrl, job }: the job this tab is watching

// ── the universe ────────────────────────────────────────────────────────────
let uni = null;
let labels = [];
let wiresAt = 0;
try {
  uni = new Universe($("universe"), { lite, onFrame: (u, now) => place(now) });
  uni.start();
} catch {
  app.classList.add("nogl");
}

const net = new Net($("net"), {
  lite,
  onStats: (s) => ($("netMeta").textContent = s.live ? `${s.live} OPEN · ${s.packets} PKT` : s.packets ? `IDLE · ${s.packets} PKT` : "IDLE"),
});

// Colour of a memory world, matching the universe.
function colorOf(cluster) {
  const i = uni ? uni.clusters.findIndex((c) => c.name === cluster) : -1;
  if (i >= 0) return uni.orbits[i].color;
  return PALETTE[hash(String(cluster)) % PALETTE.length];
}

// Labels follow their worlds; wires run from the memory panel to each world.
function place(now) {
  if (app.dataset.locked === "true") return;
  for (let i = 0; i < labels.length; i++) {
    const s = uni.screenOf(i);
    const el = labels[i];
    if (!s || s.depth < 0.5) {
      el.style.opacity = "0";
      continue;
    }
    el.style.opacity = uni.focus == null || uni.focus === i ? "1" : "0.35";
    el.style.transform = `translate(${Math.round(s.x + 14)}px, ${Math.round(s.y - 9)}px)`;
  }
  if (now - wiresAt < (lite ? 120 : 50) || mobile()) return;
  wiresAt = now;
  const list = $("clusters");
  const top = list.getBoundingClientRect().top;
  const box = $("universe").getBoundingClientRect();
  const paths = [];
  for (let i = 0; i < Math.min(list.children.length, labels.length); i++) {
    const row = list.children[i];
    const r = row.getBoundingClientRect();
    const s = uni.screenOf(i);
    if (!s || !r.height || r.top < top - 2) continue;
    const x0 = r.right - box.left;
    const y0 = r.top + r.height / 2 - box.top;
    const mx = (x0 + s.x) / 2;
    paths.push(`<path d="M${x0.toFixed(1)},${y0.toFixed(1)} C${mx.toFixed(1)},${y0.toFixed(1)} ${mx.toFixed(1)},${s.y.toFixed(1)} ${s.x.toFixed(1)},${s.y.toFixed(1)}" stroke="${css(uni.orbits[i].color, row.classList.contains("on") ? 0.6 : 0.18)}"/>`);
  }
  $("wires").innerHTML = paths.join("");
}

// ── state ───────────────────────────────────────────────────────────────────
function setState(s) {
  state = s;
  app.dataset.state = s;
  uni?.setState(s);
  const busy = s === "thinking" || !!following;
  document.querySelector(".brand .dot").className = "dot " + (busy ? "busy" : "ok");
  $("coreState").textContent = s === "listening" ? "CORE LISTENING" : s === "speaking" ? "CORE SPEAKING" : busy ? "CORE WORKING" : "CORE ONLINE";
}

const stage = new Stage({ center: $("center"), side: $("side"), cues: $("cues"), onLayout: () => (app.dataset.scene = stage.hasCenter ? "center" : "") });

function agentlog(text) {
  $("agentlog").textContent = text || "";
}

// ── caption: words fade in at reading pace, or in time with the voice ───────
const caption = {
  el: $("said"),
  queue: [],
  held: "",
  raf: 0,
  line: null,
  reset() {
    this.queue = [];
    this.held = "";
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.el.textContent = "";
    this.el.classList.remove("error");
    this.line = null;
  },
  newLine() {
    this.line = document.createElement("span");
    this.line.className = "line";
    this.el.append(this.line);
    while (this.el.children.length > 4) this.el.firstChild.remove();
  },
  // Streamed text: hold back a trailing partial word so "Tokyo" + "." stays together.
  stream(text, { end = false } = {}) {
    const c = carry(this.held, text);
    this.held = end ? "" : c.held;
    for (const tok of toks(end ? c.out + c.held : c.out)) this.queue.push({ tok, at: 0 });
    this.pump();
  },
  end() {
    if (this.held) this.stream("", { end: true });
  },
  timed(text, seconds) {
    if (!this.line) this.newLine();
    const parts = toks(text + " ");
    const words = parts.filter((t) => t.trim()).length || 1;
    const per = Math.max(60, Math.min(420, ((seconds || words * 0.33) * 1000 * 0.92) / words));
    let t = performance.now();
    for (const tok of parts) {
      this.queue.push({ tok, at: t });
      if (tok.trim()) t += per;
    }
    this.pump();
  },
  pump() {
    if (this.raf) return;
    let last = 0;
    const tick = (now) => {
      this.raf = 0;
      if (!this.line) this.newLine();
      const backlog = this.queue.length;
      const gap = backlog > 60 ? 0 : backlog > 20 ? 12 : 26;
      while (this.queue.length) {
        const q = this.queue[0];
        if (q.at && q.at > now) break;
        if (!q.at && now - last < gap) break;
        this.queue.shift();
        if (q.tok.trim()) {
          last = now;
          const w = document.createElement("span");
          w.className = "w";
          w.textContent = q.tok;
          this.line.append(w);
          requestAnimationFrame(() => w.classList.add("in"));
        } else this.line.append(q.tok);
        if (!q.at && gap) break;
      }
      if (this.queue.length) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  },
  error(msg) {
    this.reset();
    this.el.classList.add("error");
    this.stream(msg, { end: true });
  },
};

// ── voice ───────────────────────────────────────────────────────────────────
let voiceOn = store.get("voice", false);
let handsFree = false;
const mic = new Mic();
const spoken = [];
const speaker = new Speaker({
  onStart: () => setState("speaking"),
  onSentence: (i, clean, seconds) => {
    caption.timed(spoken[i] || clean, seconds);
    if (i > 0) stage.nextCue();
  },
  onIdle: () => {
    if (!following) afterSpeaking();
  },
});
const barge = new BargeIn(mic, speaker, () => {
  hush();
  listen();
});

function setVoice(v) {
  voiceOn = v;
  store.set("voice", v);
  $("voiceToggle").setAttribute("aria-pressed", String(v));
}
setVoice(voiceOn);
$("voiceToggle").onclick = () => {
  audio();
  setVoice(!voiceOn);
  if (!voiceOn) {
    speaker.stop();
    handsFree = false;
  }
  sfx.tap();
};
uni?.setLevelSource(() => (state === "listening" ? Math.min(1, mic.level() * 7) : state === "speaking" ? speaker.level() : 0));

const listener = new Listener({
  onInterim: (t) => ($("you").textContent = t),
  onFinal: (t) => {
    sfx.heard();
    send(t, { byVoice: true });
  },
  onEnd: (err) => {
    if (state === "listening") setState("idle");
    handsFree = false;
    if (err === "not-allowed") caption.error("I need microphone access to hear you.");
  },
});

async function listen() {
  audio();
  if (!canListen()) return caption.error("Voice input needs Chrome, Edge or Safari for now. You can type to me.");
  hush();
  if (!(await mic.open())) return caption.error("I need microphone access to hear you.");
  setVoice(true);
  handsFree = true;
  stage.clear();
  caption.reset();
  $("you").textContent = "";
  $("away").hidden = true;
  setState("listening");
  sfx.wake();
  listener.start();
}
$("mic").onclick = () => (state === "listening" ? listener.finish() : listen());

let spaceHeld = false;
addEventListener("keydown", (e) => {
  if (app.dataset.locked === "true") return;
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "");
  if (e.code === "Space" && !e.repeat && !typing) {
    e.preventDefault();
    spaceHeld = true;
    listen();
  }
  if (e.key === "Escape") {
    if (!$("inspector").hidden) return closeInspector();
    hush();
    stage.clear();
    setState("idle");
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceHeld) {
    spaceHeld = false;
    listener.finish();
  }
});

// Stop talking and listening. The job itself keeps running on the server.
function hush() {
  speaker.stop();
  barge.stop();
  listener.stop();
}

function afterSpeaking() {
  barge.stop();
  stage.flushCues();
  if (handsFree && voiceOn) setTimeout(() => state === "idle" && !following && listen(), 350);
  setState("idle");
}

// ── memory panel ────────────────────────────────────────────────────────────
async function loadBrain() {
  const g = await api.brain();
  if (g.error) return g.status === 401 ? lock() : null;
  uni?.setGraph(g);
  renderMemory(g);
  return g;
}

function renderMemory(g) {
  const c = g.counts || { nodes: 0, links: 0, clusters: 0 };
  $("cNodes").textContent = c.nodes;
  $("cLinks").textContent = c.links;
  $("cClusters").textContent = c.clusters;
  $("memMeta").textContent = c.nodes ? `${c.nodes} NOTES` : "";
  $("memEmpty").hidden = c.nodes > 0;
  const shown = uni ? uni.clusters : g.clusters || [];
  $("clusters").innerHTML = shown.map((cl) => `<li data-cluster="${esc(cl.name)}" style="color:${css(colorOf(cl.name))}"><i></i><span>${esc(cl.name)}</span><em>${cl.count || ""}</em></li>`).join("");
  $("topNodes").innerHTML = (g.top || []).map((n) => `<li data-id="${esc(n.id)}"><span>${esc(n.title)}</span><em>${n.links}↔</em></li>`).join("");
  $("labels").innerHTML = uni ? shown.map((cl) => `<span class="lbl" style="color:${css(colorOf(cl.name))}">${esc(cl.name)}<b>${cl.count || ""}</b></span>`).join("") : "";
  labels = [...$("labels").children];
  if (uni?.focus != null) markCluster(uni.clusters[uni.focus]?.name);
}

function markCluster(name) {
  for (const li of $("clusters").children) li.classList.toggle("on", li.dataset.cluster === name);
}
$("clusters").onclick = (e) => {
  const li = e.target.closest("li");
  if (!li || !uni) return;
  sfx.tap();
  if (uni.focus != null && uni.clusters[uni.focus]?.name === li.dataset.cluster) {
    uni.home();
    markCluster(null);
  } else {
    uni.flyTo(li.dataset.cluster);
    markCluster(li.dataset.cluster);
  }
};
$("topNodes").onclick = (e) => {
  const li = e.target.closest("li");
  if (li) inspect(li.dataset.id);
};
$("homeView").onclick = () => {
  uni?.home();
  markCluster(null);
  closeInspector();
  sfx.tap();
};

if (uni) {
  uni.onCluster = (name) => markCluster(name);
  uni.onPick = (n) => inspect(n.id);
  uni.onHover = (hit) => {
    const tag = $("hoverTag");
    if (!hit) return (tag.hidden = true);
    tag.hidden = false;
    tag.textContent = hit.type === "node" ? hit.node.title : hit.cluster.toUpperCase();
    tag.style.left = hit.x + "px";
    tag.style.top = hit.y + "px";
  };
}

// ── inspector: one memory up close ──────────────────────────────────────────
async function inspect(id) {
  const r = await api.node(id);
  if (r.error) return;
  const { node: n, links } = r;
  const el = $("inspector");
  el.innerHTML = `<div class="ph"><span>■ MEMORY · ${esc(n.kind).toUpperCase()}</span><button class="key" data-close>CLOSE</button></div>
    <div class="body">
      <h3>${esc(n.title)}</h3>
      <p>${esc(n.body) || "No details yet."}</p>
      <div class="tags mono"><span style="color:${css(colorOf(n.cluster))}">${esc(n.cluster)}</span><span>USED ${n.used ? clock(n.used) : "NEVER"}</span><span>W ${Number(n.weight || 1).toFixed(1)}</span></div>
      ${links.length ? `<div class="ph sub" style="padding:8px 0 0;border:0"><span>■ LINKED</span><span class="dim">${links.length}</span></div><ul>${links.map((l) => `<li data-id="${esc(l.id)}"><span>${esc(l.title)}</span><em>${esc(l.rel)}</em></li>`).join("")}</ul>` : ""}
      <div class="row"><button class="key" data-forget>FORGET</button></div>
    </div>`;
  const ni = uni?.nodeIndex?.get(n.id);
  const s = ni != null ? uni.screenOf(uni.nodes[ni].ci) : null;
  const x = s ? Math.min(innerWidth - cssVar("--right-w") - 330, Math.max(cssVar("--left-w") + 30, s.x + 40)) : (innerWidth - 300) / 2;
  el.style.left = Math.max(8, x) + "px";
  el.style.top = Math.max(70, Math.min(innerHeight - 380, s ? s.y - 80 : 120)) + "px";
  el.hidden = false;
  el.dataset.id = n.id;
  uni?.flyTo(n.cluster);
  markCluster(n.cluster);
  sfx.tap();
}
function closeInspector() {
  $("inspector").hidden = true;
}
$("inspector").onclick = async (e) => {
  if (e.target.closest("[data-close]")) return closeInspector();
  const li = e.target.closest("li[data-id]");
  if (li) return inspect(li.dataset.id);
  const f = e.target.closest("[data-forget]");
  if (!f) return;
  if (f.dataset.sure !== "1") {
    f.dataset.sure = "1";
    f.textContent = "FORGET? CLICK AGAIN";
    return;
  }
  await api.forget($("inspector").dataset.id);
  closeInspector();
  loadBrain();
};

// ── session transcript ──────────────────────────────────────────────────────
const TYPES = { web_search: "net", read_page: "net", get_weather: "net", recall_memory: "mem", remember: "mem", calculate: "local", get_time: "local" };

function blocksHtml(steps = {}) {
  let out = "";
  if (steps.recall?.length) out += `<div class="blk recall done"><span class="g">◎</span><span class="n">recalled ${steps.recall.length}<small>${esc(steps.recall.map((n) => n.title).slice(0, 3).join(" · "))}</small></span><span class="t">mem</span><span class="s"></span></div>`;
  if (steps.plan?.steps?.length) out += `<div class="plan">${steps.plan.steps.map((s, i) => `<span class="${i < steps.plan.current ? "done" : i === steps.plan.current ? "now" : ""}">${i + 1} ${esc(s)}</span>`).join("<b>›</b>")}</div>`;
  for (const t of (steps.tools || []).filter((t) => t.name !== "plan")) out += `<div class="blk ${esc(t.state)}"><span class="g">&gt;_</span><span class="n">${esc(t.name)}<small>${esc(t.note || t.label || "")}</small></span><span class="t">${TYPES[t.name] || "tool"}</span><span class="s"></span></div>`;
  if (steps.memory?.length) out += `<div class="blk memo done"><span class="g">+</span><span class="n">filed ${steps.memory.length}<small>${esc(steps.memory.map((m) => m.title || m).slice(0, 3).join(" · "))}</small></span><span class="t">mem</span><span class="s"></span></div>`;
  return out;
}

function turnEl(job) {
  let el = $("transcript").querySelector(`.turn[data-job="${job.id}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "turn";
    el.dataset.job = job.id;
    el.innerHTML = `<div class="role you">YOU <time></time></div><div class="msg you"></div><div class="role caden">CADEN <time></time><span class="meta"></span></div><div class="blocks"></div><div class="msg caden"></div>`;
    el.querySelector(".msg.you").textContent = job.prompt;
    el.querySelector(".role.you time").textContent = clock(job.created);
    $("transcript").append(el);
  }
  return el;
}

function renderJob(job) {
  const el = turnEl(job);
  el.querySelector(".role.caden time").textContent = clock(job.updated || job.created);
  el.querySelector(".role .meta").textContent = [job.tier, job.model?.split("/").pop()].filter(Boolean).join(" · ").toUpperCase();
  const blocks = blocksHtml(job.steps);
  const b = el.querySelector(".blocks");
  if (b._html !== blocks) b.innerHTML = b._html = blocks;
  const msg = el.querySelector(".msg.caden");
  const running = job.status === "queued" || job.status === "running";
  msg.textContent = job.reply || (running ? "…" : job.status === "interrupted" ? "I was interrupted before I could finish." : job.error || "");
  msg.classList.toggle("err", !job.reply && !!job.error);
  return el;
}

function renderTranscript(jobs) {
  const keep = new Set(jobs.map((j) => j.id));
  for (const el of [...$("transcript").children]) if (!keep.has(el.dataset.job)) el.remove();
  for (const j of jobs) if (j.id !== following?.id) renderJob(j);
  $("logMeta").textContent = jobs.length ? `${jobs.length} TURNS` : "";
  scrollLog();
}
let scrollRaf = 0;
function scrollLog() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const t = $("transcript");
    t.scrollTop = t.scrollHeight;
  });
}

// ── following a job ─────────────────────────────────────────────────────────
// Events come from the server; this tab can leave and rejoin at any point.
function foldStep(s, ev) {
  if (ev.type === "recall") s.recall = ev.nodes;
  else if (ev.type === "plan") s.plan = { steps: ev.steps, current: ev.current };
  else if (ev.type === "tool") {
    s.tools ||= [];
    const t = s.tools.find((x) => x.id && x.id === ev.id);
    if (t) Object.assign(t, { state: ev.state, note: ev.note || t.note });
    else s.tools.push({ id: ev.id, name: ev.name, label: ev.label, state: ev.state, note: ev.note || "" });
  } else if (ev.type === "memory") (s.memory ||= []).push(...(ev.added || []));
}

let renderRaf = 0;
async function track(job, { speak = false, fresh = false } = {}) {
  following?.ctrl.abort();
  const ctrl = new AbortController();
  const cur = { id: job.id, ctrl, job: { ...job, steps: {}, reply: "", status: "running" } };
  following = cur;
  $("stop").hidden = false;
  net.reset();
  net.think(true);
  setState("thinking");
  if (!fresh) {
    stage.clear();
    caption.reset();
    $("away").hidden = true;
    $("you").textContent = job.prompt;
  }
  spoken.length = 0;
  const chunks = new SentenceStream();
  const say = (piece) => {
    spoken.push(piece);
    speaker.say(piece, spoken.length - 1);
  };
  if (speak && mic.stream) barge.start();
  const draw = () => {
    if (renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      if (following === cur) renderJob(cur.job), scrollLog();
    });
  };
  renderJob(cur.job);
  scrollLog();

  let failed = false;
  for await (const ev of api.follow(job.id, { signal: ctrl.signal })) {
    if (following !== cur) return;
    foldStep(cur.job.steps, ev);
    switch (ev.type) {
      case "recall":
        if (ev.nodes?.length) {
          uni?.setRecall(ev.nodes.map((n) => n.id));
          net.recall(ev.nodes, (n) => colorOf(n.cluster));
          agentlog(`recalled ${ev.nodes.length} · ${ev.nodes.map((n) => n.title).slice(0, 3).join(" · ")}`);
        }
        break;
      case "route":
        cur.job.tier = ev.tier;
        if (ev.tier === "heavy") uni?.jump(0.7);
        break;
      case "model":
        cur.job.model = ev.model;
        break;
      case "lead":
        if (speak) say(ev.text);
        else caption.stream(ev.text + " ");
        break;
      case "plan":
        agentlog(`plan · ${ev.steps?.[ev.current] || ""}`);
        break;
      case "tool":
        if (ev.state === "start") {
          net.request(ev.name, ev.note);
          agentlog(`${ev.name} · ${ev.label || ""}${ev.note ? " · " + ev.note : ""}`);
          if (hostFor(ev.name, ev.note)) uni?.jump(0.35);
        } else {
          const t = cur.job.steps.tools?.find((x) => x.id === ev.id);
          net.answer(ev.name || t?.name, t?.note, ev.state !== "error");
        }
        break;
      case "memory":
        agentlog(`filed ${(ev.added || []).length} memories`);
        sfx.scene();
        loadBrain();
        break;
      case "scene":
        agentlog("");
        if (stage.show(ev.scene)) sfx.scene();
        if (!speak) setTimeout(() => stage.flushCues(), 600);
        else stage.nextCue();
        break;
      case "text":
        agentlog("");
        if (state === "thinking" && !speak) setState("speaking");
        cur.job.reply += ev.text;
        net.stream();
        if (speak) for (const s of chunks.push(ev.text)) say(s);
        else caption.stream(ev.text);
        break;
      case "error":
        failed = true;
        cur.job.error = ev.message;
        if (ev.code === "access") return lock();
        sfx.error();
        caption.error(ev.message);
        break;
      case "done":
        cur.job.model = ev.model || cur.job.model;
        break;
    }
    draw();
  }
  if (following !== cur) return;
  following = null;
  $("stop").hidden = true;
  net.think(false);
  agentlog("");
  caption.end();
  if (speak) for (const s of chunks.flush()) say(s);
  cur.job.status = failed ? "error" : "done";
  renderJob(cur.job);
  if (!document.hidden) api.seen(job.id);
  if (!speak || failed || !speaker.busy) {
    stage.flushCues();
    if (speak && !speaker.busy) afterSpeaking();
    else setState("idle");
  }
  // Memory filing runs after the reply; pick it up when it lands.
  setTimeout(sync, 3000);
  setTimeout(sync, 10000);
}

async function send(text, { byVoice = false } = {}) {
  text = text.trim();
  if (!text) return;
  audio();
  hush();
  if (!byVoice) handsFree = false;
  stage.clear();
  caption.reset();
  closeInspector();
  $("away").hidden = true;
  $("you").textContent = text;
  setState("thinking");
  uni?.jump(1);
  const r = await api.ask(text);
  if (r.error) {
    if (r.status === 401) return lock();
    sfx.error();
    caption.error(r.error);
    setState("idle");
    return;
  }
  track({ id: r.id, prompt: text, created: Date.now() }, { speak: voiceOn, fresh: true });
}

$("composer").onsubmit = (e) => {
  e.preventDefault();
  const v = $("ask").value;
  $("ask").value = "";
  send(v);
};
$("stop").onclick = () => {
  if (following) api.cancel(following.id);
  hush();
  sfx.tap();
};
$("newChat").onclick = async () => {
  hush();
  following?.ctrl.abort();
  following = null;
  $("stop").hidden = true;
  await api.fresh();
  $("transcript").textContent = "";
  $("logMeta").textContent = "";
  stage.clear();
  caption.reset();
  $("you").textContent = "";
  $("away").hidden = true;
  net.reset();
  uni?.setRecall([]);
  uni?.jump(0.6);
  setState("idle");
  sfx.tap();
};

// ── coming back: pick up a running job, or show what finished while away ────
let syncing = null;
function sync() {
  if (app.dataset.locked === "true") return;
  if (syncing) return syncing;
  syncing = (async () => {
    const s = await api.state();
    if (s.error) return s.status === 401 ? lock() : null;
    renderTranscript(s.jobs || []);
    loadBrain();
    if (s.running && following?.id !== s.running) {
      const job = s.jobs.find((j) => j.id === s.running);
      if (job) track(job, { speak: false });
    } else if (s.unseen && !following) {
      const job = s.jobs.find((j) => j.id === s.unseen);
      if (job) showAway(job);
    }
  })().finally(() => (syncing = null));
  return syncing;
}

function showAway(job) {
  stage.clear();
  caption.reset();
  $("away").hidden = false;
  $("you").textContent = job.prompt;
  for (const sc of job.scenes || []) stage.show(sc);
  stage.flushCues();
  caption.stream(job.reply, { end: true });
  uni?.jump(0.5);
  sfx.wake();
  api.seen(job.id);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sync();
});

// ── the gate ────────────────────────────────────────────────────────────────
const digits = [...$("digits").querySelectorAll("input")];
function gateNote(text, err = false) {
  $("gateNote").textContent = text || " ";
  $("gateNote").classList.toggle("err", err);
}
function clearDigits() {
  for (const d of digits) d.value = "";
  digits[0].focus();
}
digits.forEach((d, i) => {
  d.addEventListener("input", () => {
    d.value = d.value.replace(/\D/g, "").slice(-1);
    if (d.value && i < digits.length - 1) digits[i + 1].focus();
    if (digits.every((x) => x.value)) tryCode();
  });
  d.addEventListener("keydown", (e) => {
    if (e.key === "Backspace" && !d.value && i > 0) digits[i - 1].focus();
  });
  d.addEventListener("paste", (e) => {
    const v = (e.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, digits.length);
    if (!v) return;
    e.preventDefault();
    [...v].forEach((c, k) => (digits[k].value = c));
    digits[Math.min(v.length, digits.length - 1)].focus();
    if (digits.every((x) => x.value)) tryCode();
  });
});
$("gateForm").onsubmit = (e) => e.preventDefault();

let trying = false;
async function tryCode() {
  if (trying) return;
  trying = true;
  audio();
  const r = await api.auth(digits.map((d) => d.value).join(""));
  trying = false;
  if (r.ok) return unlock();
  sfx.error();
  $("digits").classList.remove("bad");
  void $("digits").offsetWidth;
  $("digits").classList.add("bad");
  if (r.wait) gateNote(`TOO MANY TRIES · WAIT ${Math.ceil(r.wait / 60000)} MIN`, true);
  else if (r.status === 503) gateNote("CADEN ISN'T SET UP YET", true);
  else if (r.status === 0) gateNote("CAN'T REACH THE CORE", true);
  else gateNote(r.left != null ? `WRONG CODE · ${r.left} LEFT` : "WRONG CODE", true);
  setTimeout(clearDigits, 380);
}

function unlock() {
  app.dataset.locked = "false";
  gateNote("");
  document.activeElement?.blur();
  uni?.jump(1.4);
  sfx.wake();
  sync();
  if (!mobile()) setTimeout(() => $("ask").focus({ preventScroll: true }), 500);
}

function lock() {
  hush();
  following?.ctrl.abort();
  following = null;
  $("stop").hidden = true;
  app.dataset.locked = "true";
  closeInspector();
  clearDigits();
}
$("lock").onclick = async () => {
  await api.logout();
  lock();
  sfx.tap();
};

(async () => {
  const h = await api.health();
  if (h.authed && h.ready) return unlock();
  if (h.error) gateNote("CAN'T REACH THE CORE", true);
  else if (!h.ready) gateNote("CADEN ISN'T SET UP YET", true);
  clearDigits();
})();

// ── phone sheets ────────────────────────────────────────────────────────────
document.querySelector(".tabs").onclick = (e) => {
  const b = e.target.closest("[data-panel]");
  if (!b) return;
  const p = $(b.dataset.panel);
  const open = !p.classList.contains("open");
  for (const x of document.querySelectorAll(".panel")) x.classList.remove("open");
  for (const x of document.querySelectorAll(".tabs .key")) x.setAttribute("aria-pressed", "false");
  if (open) p.classList.add("open"), b.setAttribute("aria-pressed", "true");
  sfx.tap();
};

// ── the strip: clock, quality, frame rate ───────────────────────────────────
function tickStrip() {
  const s = uni?.stats();
  const fps = s?.avg ? Math.round(1000 / s.avg) : 0;
  $("stripMeta").innerHTML = `<b>${clock(Date.now())}</b><i>/</i><span class="wide">QUALITY <b>${lite ? "LITE" : "FULL"}</b><i>/</i></span>${uni ? `FPS <b>${fps}</b>` : "2D"}`;
}
tickStrip();
setInterval(tickStrip, 1000);

// ── frame stats (?stats) for checking smoothness on real devices ────────────
if (uni && params.has("stats")) {
  const box = document.createElement("pre");
  box.className = "mono";
  box.style.cssText = "position:fixed;left:8px;bottom:8px;margin:0;font-size:11px;color:var(--text-3);z-index:30;pointer-events:none";
  document.body.append(box);
  setInterval(() => {
    const s = uni.stats();
    box.textContent = `avg ${s.avg.toFixed(1)}ms  p95 ${s.p95.toFixed(1)}ms  max ${s.max.toFixed(1)}ms  pts ${s.count}  res ${s.scale.toFixed(2)}  ${lite ? "lite" : "full"}`;
  }, 500);
  globalThis.__caden = { uni, net, stage };
}
