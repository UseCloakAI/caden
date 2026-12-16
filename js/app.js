// Caden: the screen. The universe (memory as a solar system, labelled in 3D
// space), the network view, the history drawer, the gate, voice, and following
// jobs that run on the server whether or not this tab is open.

import { Universe, PALETTE, hash } from "./universe.js";
import { Net, hostFor } from "./net.js";
import * as api from "./brain.js";
import { Stage } from "./scene.js";
import { SentenceStream } from "./sentences.js";
import { Mic, Listener, Speaker, BargeIn, canListen } from "./voice.js";
import { sfx, setSounds, audio } from "./sfx.js";
import { carry, toks } from "./caption.js";
import { stripMarkup } from "./markup.js";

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
const mobile = () => matchMedia("(max-width: 760px)").matches;

// Low-end machines (Chromebooks, older phones) get the lite tier: 30 fps cap,
// fewer points, lower resolution. ?lite forces it, ?full turns it off.
const lite = params.has("lite") || (!params.has("full") && ((navigator.hardwareConcurrency || 8) <= 4 || /CrOS/.test(navigator.userAgent) || (navigator.deviceMemory || 8) <= 4));

if (lite) app.classList.add("lite");
setSounds(store.get("sounds", true));

let state = "idle";
let following = null; // { id, ctrl, job }: the job this tab is watching

// ── the universe ────────────────────────────────────────────────────────────
let uni = null;
let worldLabels = [];
let nodeSpans = [];
let nodeSet = [];
let byWeight = [];
let emptyEl = null;
let labelsAt = 0;
const NODE_LABELS = 14;
try {
  uni = new Universe($("universe"), { lite, onFrame: (u, now) => place(now) });
  uni.start();
} catch {
  app.classList.add("nogl");
}

const net = new Net($("net"), {
  lite,
  onStats: (s) => ($("netMeta").textContent = s.live ? (s.live > 1 ? `${s.live} requests out` : "1 request out") : ""),
});

// Colour of a memory world, matching the universe.
function colorOf(cluster) {
  const i = uni ? uni.clusters.findIndex((c) => c.name === cluster) : -1;
  if (i >= 0) return uni.orbits[i].color;
  return PALETTE[hash(String(cluster)) % PALETTE.length];
}

// Labels live in the 3D space: every world gets its name; memories get theirs
// when they matter right now (the one in view, what was just recalled, the
// world you're visiting, or the heaviest few from far out). They fade with
// distance and give way to each other instead of piling up.
function buildLabels() {
  const box = $("labels");
  box.textContent = "";
  worldLabels = uni.clusters.map((cl) => {
    const el = document.createElement("span");
    el.className = "wl";
    el.innerHTML = `${esc(cl.name)}<b>${cl.count || ""}</b>`;
    box.append(el);
    return el;
  });
  nodeSpans = Array.from({ length: NODE_LABELS }, () => {
    const el = document.createElement("span");
    el.className = "nl";
    el.style.opacity = "0";
    box.append(el);
    return el;
  });
  emptyEl = document.createElement("span");
  emptyEl.className = "empty";
  emptyEl.textContent = "Nothing remembered yet. Talk to me and I'll keep what matters.";
  emptyEl.hidden = uni.nodes.length > 0;
  box.append(emptyEl);
  byWeight = uni.nodes.map((_, i) => i).sort((a, b) => (uni.nodes[b].weight || 1) - (uni.nodes[a].weight || 1));
  labelsAt = 0;
}

function pickNodeLabels() {
  const out = [];
  const seen = new Set();
  const add = (ni, cls = "") => {
    if (ni == null || seen.has(ni) || out.length >= NODE_LABELS) return;
    seen.add(ni);
    out.push({ ni, cls });
  };
  add(uni.focusNode, "focus");
  for (const id of uni.recalled) add(uni.nodeIndex?.get(id), "hot");
  if (uni.focus != null) for (const ni of byWeight) uni.nodes[ni].ci === uni.focus && add(ni);
  else for (const ni of byWeight.slice(0, 5)) add(ni);
  return out;
}

const short = (t, n = 34) => (t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t);

function place(now) {
  if (app.dataset.locked === "true" || !uni) return;
  for (let i = 0; i < worldLabels.length; i++) {
    const s = uni.screenOf(i);
    const el = worldLabels[i];
    if (!s || s.depth < 0.5) {
      el.style.opacity = "0";
      continue;
    }
    el.style.opacity = uni.focus == null ? "0.85" : uni.focus === i ? (uni.focusNode != null ? "0.5" : "1") : "0.2";
    el.style.transform = `translate(${(s.x + 16).toFixed(1)}px, ${(s.y - 9).toFixed(1)}px)`;
  }
  if (now - labelsAt > 250) {
    labelsAt = now;
    nodeSet = pickNodeLabels();
  }
  const boxes = [];
  const near = uni.focus != null ? 5 : 16;
  for (let k = 0; k < nodeSpans.length; k++) {
    const el = nodeSpans[k];
    const item = nodeSet[k];
    const s = item && uni.screenOfNode(item.ni);
    if (!s || s.depth < 0.3) {
      el.style.opacity = "0";
      continue;
    }
    if (el._ni !== item.ni || el._cls !== item.cls) {
      el._ni = item.ni;
      el._cls = item.cls;
      el.textContent = short(uni.nodes[item.ni].title || "");
      el.className = "nl " + item.cls;
      el._w = el.textContent.length * 6.4;
    }
    const x = s.x + 10;
    const y = s.y - 8;
    const keep = !!item.cls;
    const hit = boxes.some((b) => x < b.x + b.w && x + el._w > b.x && Math.abs(y - b.y) < 15);
    if (hit && !keep) {
      el.style.opacity = "0";
      continue;
    }
    boxes.push({ x, y, w: el._w });
    const fade = keep ? 1 : Math.max(0.2, Math.min(0.85, 1.5 - s.depth / near));
    el.style.opacity = fade.toFixed(2);
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
  if (emptyEl && !emptyEl.hidden) {
    const c = uni.screenCore();
    if (c) emptyEl.style.transform = `translate(${c.x.toFixed(1)}px, ${(c.y + 70).toFixed(1)}px) translateX(-50%)`;
  }
  anchorInspector();
}

// The memory card rides beside its node while the camera glides to it.
function anchorInspector() {
  const el = $("inspector");
  if (el.hidden) return;
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (mobile()) {
    el.style.transform = `translate(8px, ${Math.round(innerHeight - h - 136)}px)`;
    return;
  }
  const ni = uni?.nodeIndex?.get(el.dataset.id);
  const s = ni != null ? uni.screenOfNode(ni) : null;
  const x = s ? s.x + 36 : (innerWidth - w) / 2;
  const y = s ? s.y - 46 : 120;
  const cx = Math.max(16, Math.min(innerWidth - w - 16, x));
  const cy = Math.max(72, Math.min(innerHeight - h - 140, y));
  el.style.transform = `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px)`;
}

function showHome(on) {
  $("homeView").hidden = !on;
}

// ── state ───────────────────────────────────────────────────────────────────
function setState(s) {
  state = s;
  app.dataset.state = s;
  uni?.setState(s);
  sfx.think(s === "thinking");
  app.dataset.busy = String(s === "thinking" || !!following);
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
    if (!$("inspector").hidden) {
      closeInspector();
      if (uni?.focus != null) uni.flyTo(uni.clusters[uni.focus]?.name);
      return;
    }
    if (app.dataset.history === "open") return setHistory(false);
    if (uni?.focus != null && !following && state === "idle") return goHome();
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

// ── memory ──────────────────────────────────────────────────────────────────
async function loadBrain() {
  const g = await api.brain();
  if (g.error) return g.status === 401 ? lock() : null;
  if (uni) {
    uni.setGraph(g);
    buildLabels();
  }
  return g;
}

function goHome() {
  uni?.home();
  closeInspector();
  showHome(false);
}
$("homeView").onclick = () => {
  goHome();
  sfx.tap();
};

if (uni) {
  uni.onCluster = (name) => {
    closeInspector();
    showHome(!!name);
  };
  uni.onPick = (n) => inspect(n.id);
  uni.onHover = (hit) => {
    const tag = $("hoverTag");
    if (!hit) return (tag.hidden = true);
    tag.hidden = false;
    tag.textContent = hit.type === "node" ? hit.node.title : hit.cluster;
    tag.style.left = hit.x + "px";
    tag.style.top = hit.y + "px";
  };
}

// ── inspector: one memory up close ──────────────────────────────────────────
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
};

async function inspect(id) {
  if (uni && !uni.flyToNode(id)) uni.flyTo(uni.nodes.find((x) => x.id === id)?.cluster);
  showHome(true);
  sfx.tap();
  const r = await api.node(id);
  if (r.error) return;
  const { node: n, links } = r;
  const el = $("inspector");
  el.innerHTML = `<button class="link x" data-close aria-label="Close">×</button>
    <p class="kind">${esc(n.cluster)}${n.kind ? ` · ${esc(n.kind)}` : ""}</p>
    <h3>${esc(n.title)}</h3>
    ${n.body ? `<p class="body">${esc(n.body)}</p>` : ""}
    ${links.length ? `<ul class="links">${links.map((l) => `<li><button data-id="${esc(l.id)}"><span>${esc(l.title)}</span><em>${esc(l.rel)}</em></button></li>`).join("")}</ul>` : ""}
    <div class="foot"><span>${n.used ? `Used ${ago(n.used)}` : "Not used yet"}</span><button class="link" data-forget>Forget</button></div>`;
  el.dataset.id = n.id;
  if (el.hidden) {
    el.hidden = false;
  } else {
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = "";
  }
  anchorInspector();
}
function closeInspector() {
  $("inspector").hidden = true;
}
$("inspector").onclick = async (e) => {
  if (e.target.closest("[data-close]")) {
    closeInspector();
    if (uni?.focus != null) uni.flyTo(uni.clusters[uni.focus]?.name);
    return;
  }
  const li = e.target.closest("[data-id]");
  if (li) return inspect(li.dataset.id);
  const f = e.target.closest("[data-forget]");
  if (!f) return;
  if (f.dataset.sure !== "1") {
    f.dataset.sure = "1";
    f.textContent = "Forget it for good?";
    return;
  }
  await api.forget($("inspector").dataset.id);
  closeInspector();
  if (uni?.focus != null) uni.flyTo(uni.clusters[uni.focus]?.name);
  loadBrain();
};

// ── history: what was asked, what Caden did, what it said ───────────────────
const host = (u) => {
  try {
    return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};
// What a tool did, in words. `now` for the live line, past tense for history.
function toolWords(t, now) {
  const q = short(String(t.query || t.note || ""), 48);
  switch (t.name) {
    case "web_search":
      return now ? `Searching for “${q}”` : `searched for “${q}”`;
    case "read_page":
      return now ? `Reading ${host(q)}` : `read ${host(q)}`;
    case "get_weather":
      return (now ? "Checking the weather" : "checked the weather") + (q ? ` in ${q}` : "");
    case "calculate":
      return now ? "Working it out" : "did the math";
    case "get_time":
      return now ? "Checking the time" : "checked the time";
    case "recall_memory":
      return now ? "Looking through memory" : "looked through memory";
    case "remember":
      return now ? "Making a note" : "made a note";
    default:
      return now ? t.label || "Working" : String(t.label || "worked").toLowerCase();
  }
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function didLine(steps = {}) {
  const parts = [];
  if (steps.recall?.length) parts.push(`recalled ${plural(steps.recall.length, "memory", "memories")}`);
  const seen = new Set();
  for (const t of (steps.tools || []).filter((t) => t.name !== "plan")) {
    const w = toolWords(t, false);
    if (!seen.has(w)) seen.add(w), parts.push(w);
  }
  if (steps.memory?.length) parts.push(`kept ${plural(steps.memory.length, "new note", "new notes")}`);
  if (parts.length > 4) parts.splice(3, parts.length - 3, `${parts.length - 3} more`);
  return cap(parts.join(", "));
}

function turnEl(job) {
  let el = $("transcript").querySelector(`.turn[data-job="${job.id}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "turn";
    el.dataset.job = job.id;
    el.innerHTML = `<div class="ask"><time></time><span></span></div><div class="did"></div><div class="reply"></div>`;
    el.querySelector(".ask span").textContent = job.prompt;
    el.querySelector(".ask time").textContent = new Date(job.created).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("transcript").append(el);
  }
  return el;
}

function renderJob(job) {
  const el = turnEl(job);
  const running = job.status === "queued" || job.status === "running";
  const did = el.querySelector(".did");
  const words = didLine(job.steps);
  if (did._t !== words) did.textContent = did._t = words;
  did.classList.toggle("live", running);
  did.hidden = !words;
  const msg = el.querySelector(".reply");
  const reply = stripMarkup(job.reply || "");
  msg.textContent = reply || (running ? "Working on it…" : job.status === "interrupted" ? "I was interrupted before I could finish." : job.error || "");
  msg.classList.toggle("err", !reply && !!job.error);
  return el;
}

function renderTranscript(jobs) {
  const keep = new Set(jobs.map((j) => j.id));
  for (const el of [...$("transcript").children]) if (!keep.has(el.dataset.job)) el.remove();
  for (const j of jobs) if (j.id !== following?.id) renderJob(j);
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

function setHistory(open) {
  app.dataset.history = open ? "open" : "";
  $("historyBtn").setAttribute("aria-expanded", String(open));
  if (open) scrollLog();
}
$("historyBtn").onclick = () => {
  setHistory(app.dataset.history !== "open");
  sfx.tap();
};
$("historyClose").onclick = () => setHistory(false);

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
          agentlog(`Recalling ${ev.nodes.length === 1 ? ev.nodes[0].title : plural(ev.nodes.length, "memory", "memories")}`);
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
        sfx.lead();
        if (speak) say(ev.text);
        else caption.stream(ev.text + " ");
        break;
      case "plan":
        if (ev.steps?.[ev.current]) agentlog(cap(ev.steps[ev.current]));
        break;
      case "tool":
        if (ev.state === "start") {
          net.request(ev.name, ev.note);
          sfx.reach();
          agentlog(toolWords(ev, true));
          if (hostFor(ev.name, ev.note)) uni?.jump(0.35);
        } else {
          const t = cur.job.steps.tools?.find((x) => x.id === ev.id);
          net.answer(ev.name || t?.name, t?.note, ev.state !== "error");
          if (ev.state !== "error") sfx.found();
        }
        break;
      case "memory":
        agentlog(`Keeping ${plural((ev.added || []).length, "new note", "new notes")}`);
        sfx.memory();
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
        if (!failed) sfx.settle();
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
  caption.stream(stripMarkup(job.reply || ""), { end: true });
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
  $("gateNote").textContent = text || "Enter your code";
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
  if (r.wait) gateNote(`Too many tries. Wait ${plural(Math.ceil(r.wait / 60000), "minute", "minutes")}.`, true);
  else if (r.status === 503) gateNote("Caden isn't set up yet.", true);
  else if (r.status === 0) gateNote("Can't reach Caden right now.", true);
  else gateNote(r.left != null ? `Wrong code. ${plural(r.left, "try", "tries")} left.` : "Wrong code.", true);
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
  setHistory(false);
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
  if (h.error) gateNote("Can't reach Caden right now.", true);
  else if (!h.ready) gateNote("Caden isn't set up yet.", true);
  clearDigits();
})();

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
