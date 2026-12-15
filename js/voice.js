// Voice mode, written fresh for Caden.
// - Mic: one getUserMedia stream (echo cancellation on) feeding an analyser.
//   It gives the Field its listening level and watches for barge-in.
// - Listener: live speech-to-text with interim words (Web Speech).
// - Speaker: NVIDIA Magpie voice, sentence by sentence, with the next two
//   sentences fetched ahead so there are no gaps. Falls back to the
//   browser's voice if the network voice fails.

import { audio } from "./sfx.js";
import { API, accessCode } from "./brain.js";
import { speakable } from "./sentences.js";

const rms = (an, buf) => {
  an.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
};

export class Mic {
  constructor() {
    this.stream = null;
    this.an = null;
    this.buf = null;
    this.floor = 0.01;
  }
  async open() {
    if (this.stream) return true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      return false;
    }
    const a = audio();
    this.an = a.createAnalyser();
    this.an.fftSize = 1024;
    this.buf = new Float32Array(this.an.fftSize);
    a.createMediaStreamSource(this.stream).connect(this.an);
    return true;
  }
  level() {
    if (!this.an) return 0;
    const v = rms(this.an, this.buf);
    // Track the room's noise floor slowly, so loud rooms don't trigger barge-in.
    this.floor += (Math.min(v, 0.08) - this.floor) * (v < this.floor * 2 ? 0.02 : 0.002);
    return v;
  }
  close() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.an = null;
  }
}

// Watches the mic while Caden talks. Calls onBargeIn when the user clearly
// starts speaking over it (sustained energy well above the room and the echo).
export class BargeIn {
  constructor(mic, speaker, onBargeIn) {
    Object.assign(this, { mic, speaker, onBargeIn });
    this.raf = 0;
    this.hot = 0;
  }
  start() {
    this.stop();
    let last = performance.now();
    const tick = (t) => {
      const dt = t - last;
      last = t;
      const v = this.mic.level();
      const echo = this.speaker.level() * 0.35; // what leaks back despite echo cancellation
      const gate = Math.max(0.035, this.mic.floor * 3.5, echo);
      this.hot = v > gate ? this.hot + dt : Math.max(0, this.hot - dt * 2);
      if (this.hot > 170) {
        this.stop();
        this.onBargeIn();
        return;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  stop() {
    cancelAnimationFrame(this.raf);
    this.hot = 0;
  }
}

export const canListen = () => !!(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);

export class Listener {
  constructor({ onInterim, onFinal, onEnd }) {
    Object.assign(this, { onInterim, onFinal, onEnd });
    this.rec = null;
    this.text = "";
  }
  start(lang = navigator.language || "en-US") {
    const R = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    if (!R) return false;
    this.stop();
    const rec = new R();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    this.text = "";
    rec.onresult = (e) => {
      let fin = "";
      let interim = "";
      for (const r of e.results) (r.isFinal ? (fin += r[0].transcript) : (interim += r[0].transcript));
      this.text = (fin + interim).trim();
      this.onInterim?.(this.text, !!fin && !interim);
    };
    rec.onerror = (e) => {
      this.error = e.error;
    };
    rec.onend = () => {
      const t = this.text.trim();
      this.rec = null;
      if (t) this.onFinal?.(t);
      else this.onEnd?.(this.error);
    };
    this.rec = rec;
    this.error = null;
    try {
      rec.start();
    } catch {
      return false;
    }
    return true;
  }
  stop() {
    if (!this.rec) return;
    this.rec.onend = this.rec.onresult = this.rec.onerror = null;
    try {
      this.rec.abort();
    } catch {}
    this.rec = null;
  }
  finish() {
    try {
      this.rec?.stop();
    } catch {}
  }
}

export class Speaker {
  constructor({ onStart, onSentence, onIdle } = {}) {
    Object.assign(this, { onStart, onSentence, onIdle });
    this.queue = []; // {text, index, audio: Promise<AudioBuffer|null>}
    this.playing = null;
    this.an = null;
    this.buf = null;
    this.gen = 0;
    this.fallback = false;
    this.synthLevel = 0;
    this.voice = localStorage.getItem("caden.voice") || "";
  }
  ensureGraph() {
    if (this.an) return;
    const a = audio();
    this.an = a.createAnalyser();
    this.an.fftSize = 512;
    this.buf = new Float32Array(this.an.fftSize);
    this.an.connect(a.destination);
  }
  level() {
    if (this.fallback) return this.synthLevel;
    return this.an && this.playing ? Math.min(1, rms(this.an, this.buf) * 4) : 0;
  }
  get busy() {
    return !!this.playing || this.queue.length > 0;
  }
  fetchAudio(text) {
    const gen = this.gen;
    return fetch(API + "/v1/speech", {
      method: "POST",
      headers: { "content-type": "application/json", "x-caden-code": accessCode() },
      body: JSON.stringify({ text, ...(this.voice ? { voice: this.voice } : {}) }),
    })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => (b && gen === this.gen ? audio().decodeAudioData(b) : null))
      .catch(() => null);
  }
  say(text, index) {
    const clean = speakable(text);
    if (!clean) return;
    this.ensureGraph();
    const item = { text: clean, index, audio: null };
    this.queue.push(item);
    this.prefetch();
    if (!this.playing) this.next();
  }
  prefetch() {
    // Current + two ahead.
    for (const it of this.queue.slice(0, 3)) if (!it.audio && !this.fallback) it.audio = this.fetchAudio(it.text);
  }
  async next() {
    const item = this.queue.shift();
    if (!item) {
      this.playing = null;
      this.onIdle?.();
      return;
    }
    const gen = this.gen;
    this.playing = item;
    this.prefetch();
    const buf = this.fallback ? null : await (item.audio || this.fetchAudio(item.text));
    if (gen !== this.gen) return;
    if (!buf) {
      this.fallback = true;
      return this.synth(item, gen);
    }
    const a = audio();
    const src = a.createBufferSource();
    src.buffer = buf;
    src.connect(this.an);
    item.src = src;
    src.onended = () => gen === this.gen && this.next();
    if (item.index === 0) this.onStart?.();
    this.onSentence?.(item.index, item.text, buf.duration);
    src.start();
  }
  synth(item, gen) {
    const u = new SpeechSynthesisUtterance(item.text);
    u.rate = 1.02;
    let t = 0;
    const pulse = setInterval(() => {
      t += 0.05;
      this.synthLevel = 0.25 + 0.2 * Math.abs(Math.sin(t * 9)) * Math.abs(Math.sin(t * 2.3));
    }, 50);
    u.onboundary = () => (this.synthLevel = 0.6);
    u.onend = u.onerror = () => {
      clearInterval(pulse);
      this.synthLevel = 0;
      if (gen === this.gen) this.next();
    };
    if (item.index === 0) this.onStart?.();
    this.onSentence?.(item.index, item.text, item.text.split(/\s+/).length * 0.34);
    speechSynthesis.speak(u);
  }
  stop() {
    this.gen++;
    this.queue = [];
    try {
      this.playing?.src?.stop();
    } catch {}
    if (this.fallback) speechSynthesis.cancel();
    this.fallback = false; // try the network voice again next turn
    this.playing = null;
    this.synthLevel = 0;
  }
}
