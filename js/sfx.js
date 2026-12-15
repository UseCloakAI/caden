// Caden's sounds, synthesized live (no audio files). Quiet, short, tonal:
// sine partials through a soft low-pass, never above a whisper.

let ctx = null;
let on = true;

export function audio() {
  if (!ctx) ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

export function setSounds(v) {
  on = !!v;
}

function tone(freqs, { dur = 0.22, gain = 0.05, attack = 0.012, delay = 0, glide = 0, type = "sine", cutoff = 4200 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const out = a.createGain();
  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = cutoff;
  out.gain.setValueAtTime(0, t);
  out.gain.linearRampToValueAtTime(gain, t + attack);
  out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  lp.connect(out).connect(a.destination);
  freqs.forEach((f, i) => {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (glide) o.frequency.exponentialRampToValueAtTime(f * glide, t + dur * 0.8);
    g.gain.value = 1 / (i + 1.6);
    o.connect(g).connect(lp);
    o.start(t);
    o.stop(t + dur + 0.05);
  });
}

function air({ dur = 0.08, gain = 0.03, freq = 5200, delay = 0 } = {}) {
  if (!on) return;
  const a = audio();
  const t = a.currentTime + delay;
  const n = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, n, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3;
  const src = a.createBufferSource();
  src.buffer = buf;
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = 1.4;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(a.destination);
  src.start(t);
}

export const sfx = {
  wake: () => { tone([1046.5, 1568], { dur: 0.32, gain: 0.04, glide: 1.02 }); tone([1318.5], { dur: 0.36, gain: 0.03, delay: 0.07 }); },
  heard: () => tone([1318.5, 987.8], { dur: 0.2, gain: 0.03, glide: 0.94 }),
  scene: () => { air({ gain: 0.025 }); tone([2093], { dur: 0.14, gain: 0.012, delay: 0.01 }); },
  tap: () => air({ dur: 0.03, gain: 0.02, freq: 3800 }),
  error: () => { tone([392], { dur: 0.22, gain: 0.04 }); tone([329.6], { dur: 0.3, gain: 0.04, delay: 0.12 }); },
};
