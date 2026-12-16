// Caden's sounds, synthesized live (no audio files). Caden should sound like
// something alive, not a device: breath, low hums shaped by vowel-like
// resonances, a heartbeat while it thinks, a purr when it finds something.
// No clean sine pings. Everything is quiet and short, and shares one small
// room so it all sits in the same body.

let ctx = null;
let bus = null;
let on = true;

export function audio() {
  if (!ctx) ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

export function setSounds(v) {
  on = !!v;
  if (!on) think(false);
}

// One shared chain: soft low-pass, a short dark room, gentle compression.
function out() {
  const a = audio();
  if (bus) return bus;
  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 3200;
  const comp = a.createDynamicsCompressor();
  comp.threshold.value = -22;
  comp.ratio.value = 3;
  const room = a.createConvolver();
  const len = Math.floor(a.sampleRate * 1.1);
  const ir = a.createBuffer(2, len, a.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 4;
  }
  room.buffer = ir;
  const wet = a.createGain();
  wet.gain.value = 0.22;
  lp.connect(comp);
  lp.connect(room).connect(wet).connect(comp);
  comp.connect(a.destination);
  bus = lp;
  return bus;
}

let noiseBuf = null;
function noise(a) {
  if (noiseBuf) return noiseBuf;
  const n = a.sampleRate * 2;
  noiseBuf = a.createBuffer(1, n, a.sampleRate);
  const d = noiseBuf.getChannelData(0);
  let b = 0;
  for (let i = 0; i < n; i++) {
    b = 0.97 * b + 0.03 * (Math.random() * 2 - 1); // brown-ish: softer, like air
    d[i] = b * 6;
  }
  return noiseBuf;
}

// Vowel-like resonances (F1, F2). "m" is a closed-mouth hum.
const V = { m: [260, 900], u: [330, 820], o: [480, 950], a: [720, 1180], e: [460, 1800] };

// A voiced sound: a buzzing source through two moving resonances, with a
// little vibrato and drift so no two are the same.
function voice({ f0 = 150, to = f0, dur = 0.4, gain = 0.06, from = "m", end = from, delay = 0, attack = 0.05, purr = 0, rough = 0 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const drift = 1 + (Math.random() - 0.5) * 0.04;
  const src = a.createOscillator();
  src.type = "sawtooth";
  src.frequency.setValueAtTime(f0 * drift, t);
  src.frequency.exponentialRampToValueAtTime(to * drift, t + dur * 0.85);
  const vib = a.createOscillator();
  const vibAmt = a.createGain();
  vib.frequency.value = 4.5 + Math.random() * 1.5;
  vibAmt.gain.value = f0 * 0.012;
  vib.connect(vibAmt).connect(src.frequency);

  const env = a.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(gain, t + attack);
  env.gain.setTargetAtTime(0.0001, t + Math.max(attack, dur * 0.55), dur * 0.18);

  // Purr or roughness: amplitude flutter, like a throat.
  let shaped = env;
  if (purr || rough) {
    const am = a.createGain();
    am.gain.value = 0.6;
    const lfo = a.createOscillator();
    const depth = a.createGain();
    lfo.frequency.value = purr || rough;
    depth.gain.value = 0.4;
    lfo.connect(depth).connect(am.gain);
    env.connect(am);
    shaped = am;
    lfo.start(t);
    lfo.stop(t + dur + 0.4);
  }

  const [a1, a2] = V[from];
  const [b1, b2] = V[end];
  [[a1, b1, 7, 1], [a2, b2, 9, 0.55]].forEach(([s, e, q, lvl]) => {
    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = q;
    bp.frequency.setValueAtTime(s, t);
    bp.frequency.exponentialRampToValueAtTime(e, t + dur * 0.8);
    const g = a.createGain();
    g.gain.value = lvl * 3;
    src.connect(bp).connect(g).connect(env);
  });
  shaped.connect(out());
  src.start(t);
  vib.start(t);
  src.stop(t + dur + 0.4);
  vib.stop(t + dur + 0.4);
}

// Breath: soft noise through a moving band, swelling in and out.
function breath({ dur = 0.9, gain = 0.05, from = 500, to = 1300, delay = 0 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const src = a.createBufferSource();
  src.buffer = noise(a);
  src.loop = true;
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 1.1;
  bp.frequency.setValueAtTime(from, t);
  bp.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.45);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp).connect(g).connect(out());
  src.start(t, Math.random());
  src.stop(t + dur + 0.05);
}

// A soft, deep beat, felt more than heard.
function beat({ gain = 0.09, delay = 0 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const o = a.createOscillator();
  o.frequency.setValueAtTime(78, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.16);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  o.connect(g).connect(out());
  o.start(t);
  o.stop(t + 0.25);
}

// A small wet click, like a tongue or a joint, for taps.
function click({ gain = 0.05, delay = 0 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const src = a.createBufferSource();
  src.buffer = noise(a);
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 900 + Math.random() * 300;
  bp.Q.value = 4;
  const g = a.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
  src.connect(bp).connect(g).connect(out());
  src.start(t, Math.random());
  src.stop(t + 0.05);
}

// Thinking: slow breathing with a quiet heartbeat under it, until stopped.
let thinking = 0;
function think(v) {
  if (!v) {
    thinking = 0;
    return;
  }
  if (thinking || !on) return;
  const id = (thinking = Date.now());
  let n = 0;
  const cycle = () => {
    if (thinking !== id || !on) return;
    breath({ dur: 1.2, gain: 0.032, from: 420, to: 1100 });
    breath({ dur: 1.5, gain: 0.026, from: 1000, to: 380, delay: 1.25 });
    if (n++ % 2 === 0) {
      beat({ gain: 0.07, delay: 0.3 });
      beat({ gain: 0.05, delay: 0.56 });
    }
    setTimeout(cycle, 3000);
  };
  cycle();
}

export const sfx = {
  // Waking up or coming back: a breath in and a rising hum.
  wake: () => { breath({ dur: 0.7, gain: 0.04, from: 400, to: 1200 }); voice({ f0: 130, to: 175, dur: 0.6, gain: 0.05, from: "m", end: "a", delay: 0.25 }); },
  // Heard you: a short closed-mouth "mm".
  heard: () => voice({ f0: 175, to: 150, dur: 0.26, gain: 0.05, from: "m", end: "u", attack: 0.03 }),
  tap: () => click(),
  // Status: thinking breath, reaching out, finding something, settling.
  think,
  reach: () => voice({ f0: 210, to: 290, dur: 0.18, gain: 0.03, from: "u", end: "e", attack: 0.02 }),
  found: () => voice({ f0: 105, to: 98, dur: 0.38, gain: 0.05, from: "o", end: "m", purr: 26 }),
  lead: () => breath({ dur: 0.5, gain: 0.035, from: 500, to: 1300 }),
  settle: () => { breath({ dur: 1.0, gain: 0.03, from: 1100, to: 400 }); voice({ f0: 165, to: 125, dur: 0.5, gain: 0.035, from: "m", end: "o", delay: 0.15 }); },
  scene: () => { breath({ dur: 0.45, gain: 0.03, from: 700, to: 1600 }); voice({ f0: 190, to: 235, dur: 0.3, gain: 0.03, from: "o", end: "a", delay: 0.06 }); },
  memory: () => { voice({ f0: 118, to: 124, dur: 0.55, gain: 0.035, from: "m", end: "o" }); voice({ f0: 150, to: 146, dur: 0.5, gain: 0.025, from: "m", end: "u", delay: 0.12 }); },
  error: () => voice({ f0: 160, to: 92, dur: 0.5, gain: 0.05, from: "a", end: "u", rough: 34 }),
};
