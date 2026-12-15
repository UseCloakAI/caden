// Caden: the screen. Wires the Field, the brain, voice, sounds and visuals.

import { Field } from "./field.js";
import { springEasing, reducedMotion } from "./spring.js";
import { turn, health, accessCode } from "./brain.js";
import { Stage } from "./scene.js";
import { SentenceStream } from "./sentences.js";
import { Mic, Listener, Speaker, BargeIn, canListen } from "./voice.js";
import { sfx, setSounds, audio } from "./sfx.js";

const $ = (id) => document.getElementById(id);
const app = $("app");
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

// ── theme ───────────────────────────────────────────────────────────────────
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]').content = t === "paper" ? "#f4f3ef" : "#0b0c0e";
}
applyTheme(store.get("theme", matchMedia("(prefers-color-scheme: light)").matches ? "paper" : "graphite"));
$("themeToggle").onclick = () => {
  const t = document.documentElement.dataset.theme === "paper" ? "graphite" : "paper";
  applyTheme(t);
  store.set("theme", t);
  sfx.tap();
};

// Presence moves use the presence spring.
{
  const { easing, duration } = springEasing("presence");
  app.style.setProperty("--spring", easing);
  app.style.setProperty("--spring-dur", reducedMotion() ? "1ms" : `${duration}ms`);
}

// ── the Field ───────────────────────────────────────────────────────────────
let field = null;
try {
  field = new Field($("field"), { lite: new URLSearchParams(location.search).has("lite") });
  field.start();
} catch {
  $("presence").classList.add("nogl");
}

// ── state ───────────────────────────────────────────────────────────────────
let state = "idle";
function setState(s) {
  state = s;
  app.dataset.state = s;
  field?.setState(s);
}

const history = store.get("history", []);
const saveHistory = () => store.set("history", history.slice(-16));

const stage = new Stage({
  center: $("center"),
  side: $("side"),
  cues: $("cues"),
  onLayout: () => {
    app.dataset.scene = stage.hasCenter ? "center" : "";
  },
});

function activity(text) {
  const el = $("activity");
  if (text) el.textContent = text;
  el.classList.toggle("on", !!text);
}

// ── caption: words fade in at a steady pace, or in time with the voice ──────
const caption = {
  el: $("said"),
  queue: [],
  raf: 0,
  line: null,
  reset() {
    this.queue = [];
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
  // Streamed text: reveal words at reading pace, faster when it backs up.
  stream(text) {
    for (const tok of text.split(/(\s+)/)) if (tok) this.queue.push({ tok, at: 0 });
    this.pump();
  },
  // A spoken sentence: reveal its words over the time it takes to say them.
  timed(text, seconds) {
    if (!this.line) this.newLine();
    const toks = (text + " ").split(/(\s+)/).filter(Boolean);
    const words = toks.filter((t) => t.trim()).length || 1;
    const per = Math.max(60, Math.min(420, ((seconds || words * 0.33) * 1000 * 0.92) / words));
    let t = performance.now();
    for (const tok of toks) {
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
    this.stream(msg);
  },
};

// ── voice ───────────────────────────────────────────────────────────────────
let voiceOn = store.get("voice", false);
let handsFree = false;
const mic = new Mic();
const spoken = []; // original text of each spoken sentence (for the caption)
const speaker = new Speaker({
  onStart: () => setState("speaking"),
  onSentence: (i, _clean, seconds) => {
    caption.timed(spoken[i] || _clean, seconds);
    if (i > 0) stage.nextCue();
  },
  onIdle: () => {
    if (current) return; // more may still be coming
    afterSpeaking();
  },
});
const barge = new BargeIn(mic, speaker, () => {
  stopAll();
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

field?.setLevelSource(() => (state === "listening" ? Math.min(1, mic.level() * 7) : state === "speaking" ? speaker.level() : 0));

const listener = new Listener({
  onInterim: (t) => {
    $("you").textContent = t;
  },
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
  if (!canListen()) {
    caption.error("Voice input needs Chrome, Edge or Safari for now. You can type to me.");
    return;
  }
  stopAll();
  if (!(await mic.open())) {
    caption.error("I need microphone access to hear you.");
    return;
  }
  setVoice(true);
  handsFree = true;
  stage.clear();
  caption.reset();
  $("you").textContent = "";
  setState("listening");
  sfx.wake();
  listener.start();
}

$("mic").onclick = () => (state === "listening" ? listener.finish() : listen());

// Hold Space to talk (when not typing).
let spaceHeld = false;
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat && document.activeElement !== $("ask") && !$("gate").open) {
    e.preventDefault();
    spaceHeld = true;
    listen();
  }
  if (e.key === "Escape") {
    stopAll();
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

// ── a turn ──────────────────────────────────────────────────────────────────
let current = null; // AbortController of the turn in flight

function stopAll() {
  current?.abort();
  current = null;
  speaker.stop();
  barge.stop();
  listener.stop();
  activity("");
}

function afterSpeaking() {
  barge.stop();
  stage.flushCues();
  if (handsFree && voiceOn) {
    // Keep the conversation going: listen again, hands-free.
    setTimeout(() => state === "idle" && !current && listen(), 350);
  }
  setState("idle");
}

async function send(text, { byVoice = false } = {}) {
  text = text.trim();
  if (!text) return;
  audio();
  stopAll();
  if (!byVoice) handsFree = false;
  const ctrl = new AbortController();
  current = ctrl;
  stage.clear();
  caption.reset();
  spoken.length = 0;
  $("you").textContent = text;
  setState("thinking");
  history.push({ role: "user", content: text });

  const speak = voiceOn;
  const chunks = new SentenceStream();
  let reply = "";
  let failed = false;
  const say = (piece) => {
    spoken.push(piece);
    speaker.say(piece, spoken.length - 1);
  };
  if (speak && mic.stream) barge.start();

  for await (const ev of turn(history, { signal: ctrl.signal })) {
    if (ctrl !== current) return;
    switch (ev.type) {
      case "lead":
        reply += ev.text + " ";
        if (speak) say(ev.text);
        else caption.stream(ev.text + " ");
        break;
      case "tool":
        activity(ev.state === "start" ? ev.label : "");
        break;
      case "scene":
        activity("");
        if (stage.show(ev.scene)) sfx.scene();
        if (!speak) setTimeout(() => stage.flushCues(), 600);
        else stage.nextCue();
        break;
      case "text":
        activity("");
        if (state === "thinking" && !speak) setState("speaking");
        reply += ev.text;
        if (speak) for (const s of chunks.push(ev.text)) say(s);
        else caption.stream(ev.text);
        break;
      case "error":
        failed = true;
        activity("");
        sfx.error();
        caption.error(ev.message);
        if (ev.code === "access") $("gate").showModal();
        break;
    }
  }
  if (ctrl !== current) return;
  current = null;
  activity("");
  if (speak) for (const s of chunks.flush()) say(s);
  if (reply.trim()) {
    history.push({ role: "assistant", content: reply.trim() });
    saveHistory();
  } else {
    history.pop();
  }
  if (!speak || failed || !speaker.busy) {
    stage.flushCues();
    if (speak && !speaker.busy) afterSpeaking();
    else setState("idle");
  }
}

$("composer").onsubmit = (e) => {
  e.preventDefault();
  const v = $("ask").value;
  $("ask").value = "";
  send(v);
};

$("newChat").onclick = () => {
  stopAll();
  history.length = 0;
  saveHistory();
  stage.clear();
  caption.reset();
  $("you").textContent = "";
  setState("idle");
  sfx.tap();
};

// ── access gate ─────────────────────────────────────────────────────────────
$("gate").addEventListener("close", () => {
  const v = $("gateCode").value.trim();
  if (v) localStorage.setItem("caden.code", v);
});
health()
  .then((h) => h.gated && !accessCode() && $("gate").showModal())
  .catch(() => {});

setSounds(store.get("sounds", true));

// ── frame stats (?stats) for testing smoothness on real devices ─────────────
if (field && new URLSearchParams(location.search).has("stats")) {
  const box = document.createElement("pre");
  box.className = "mono";
  box.style.cssText = "position:fixed;left:8px;bottom:8px;margin:0;font-size:11px;color:var(--text-3);z-index:9;pointer-events:none";
  document.body.append(box);
  setInterval(() => {
    const s = field.stats();
    box.textContent = `avg ${s.avg.toFixed(1)}ms  p95 ${s.p95.toFixed(1)}ms  max ${s.max.toFixed(1)}ms  pts ${s.count}  res ${s.scale.toFixed(2)}`;
  }, 500);
  globalThis.__caden = { field, stage };
}
