// The network panel: the internet as Caden sees it while it works.
// Memories it recalls sit on the left and send packets in to the core; every
// real lookup (search, page read, weather, model call) opens a route out
// through a few internet hops to that host, packets go out while it waits and
// come back when it answers. Nothing here runs on its own: no events, no packets.
// Canvas 2D, a handful of shapes, capped at 30 fps and asleep when quiet.

import { hash, rng, css, PALETTE } from "./universe.js";
import { smoother } from "./spring.js";

const AMBER = PALETTE[0];
const ICE = PALETTE[1];
const DIM = PALETTE[2];
const FAIL = [1.0, 0.56, 0.56];

// Which host a tool talks to, from its name and the note on the event.
export function hostFor(name, note = "") {
  if (name === "model") return { key: "nvidia", label: "NVIDIA" };
  if (name === "get_weather") return { key: "open-meteo", label: "Open-Meteo" };
  if (name === "web_search") return { key: "search", label: "Search" };
  if (name === "read_page") {
    try {
      const h = new URL(/^https?:/i.test(note) ? note : `https://${note}`).hostname.replace(/^www\./, "");
      if (h && h.includes(".")) return { key: h, label: h.slice(0, 24) };
    } catch {}
    return { key: "web", label: "Web" };
  }
  return null; // calculate, get_time, memory: all local, no network
}

export class Net {
  constructor(canvas, { lite = false, onStats } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.lite = lite;
    this.onStats = onStats;
    this.hosts = new Map();
    this.open = new Map(); // host key → open requests
    this.mem = [];
    this.packets = [];
    this.sent = 0;
    this.running = false;
    this.quietSince = 0;
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const r = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layout();
    this.draw(0);
  }

  // A fixed little internet: two layers of routers between the core and the hosts.
  layout() {
    const r = rng(42);
    const { w, h } = this;
    this.core = { x: w * 0.27, y: h * 0.52 };
    this.routers = [];
    for (let i = 0; i < 12; i++) {
      const layer = i < 6 ? 0 : 1;
      this.routers.push({ x: w * (layer ? 0.62 : 0.45) + (r() - 0.5) * w * 0.1, y: h * (0.14 + ((i % 6) / 5) * 0.74) + (r() - 0.5) * h * 0.08, layer });
    }
    this.mesh = [];
    for (const a of this.routers)
      for (const b of this.routers)
        if (a !== b && a.layer <= b.layer && Math.hypot(a.x - b.x, a.y - b.y) < Math.max(w, h) * 0.24) this.mesh.push([a, b]);
    for (const [k, host] of this.hosts) Object.assign(host, this.placeHost(k));
    this.placeMem();
  }

  placeHost(key) {
    const r = rng(hash(key));
    const L0 = this.routers.filter((x) => !x.layer);
    const L1 = this.routers.filter((x) => x.layer);
    return { x: this.w * (0.82 + r() * 0.12), y: this.h * (0.12 + r() * 0.76), via: [L0[Math.floor(r() * L0.length)], L1[Math.floor(r() * L1.length)]] };
  }

  host(key, label) {
    let host = this.hosts.get(key);
    if (!host) {
      host = { key, label, born: performance.now(), ...this.placeHost(key) };
      this.hosts.set(key, host);
      if (this.hosts.size > 7) {
        const oldest = [...this.hosts.values()].filter((x) => !this.open.get(x.key)).sort((a, b) => a.last - b.last)[0];
        if (oldest) this.hosts.delete(oldest.key);
      }
    }
    host.last = performance.now();
    return host;
  }

  route(host) {
    return [this.core, ...host.via, host];
  }

  placeMem() {
    const n = this.mem.length;
    this.mem.forEach((m, i) => Object.assign(m, { x: this.w * (0.07 + (i % 2) * 0.05), y: this.h * (n === 1 ? 0.5 : 0.16 + (i / Math.max(1, n - 1)) * 0.68) }));
  }

  // ── events from the job ────────────────────────────────────────────────────
  recall(nodes, colorOf) {
    this.mem = nodes.slice(0, 7).map((n) => ({ id: n.id, title: n.title, color: colorOf?.(n) || ICE }));
    this.placeMem();
    for (const m of this.mem) for (let k = 0; k < 2; k++) this.send([m, this.core], m.color, -k * 0.35);
  }
  request(name, note) {
    const h = hostFor(name, note);
    if (!h) return;
    const host = this.host(h.key, h.label);
    this.open.set(h.key, (this.open.get(h.key) || 0) + 1);
    for (let k = 0; k < 3; k++) this.send(this.route(host), AMBER, -k * 0.18);
  }
  answer(name, note, ok = true) {
    const h = hostFor(name, note);
    if (!h) return;
    const host = this.host(h.key, h.label);
    this.open.set(h.key, Math.max(0, (this.open.get(h.key) || 1) - 1));
    for (let k = 0; k < (ok ? 4 : 1); k++) this.send(this.route(host).reverse(), ok ? ICE : FAIL, -k * 0.15);
  }
  // Model tokens streaming in: a trickle back from the model host.
  stream() {
    const now = performance.now();
    if (now - (this._lastStream || 0) < 220) return;
    this._lastStream = now;
    const host = this.host("nvidia", "NVIDIA");
    this.send(this.route(host).reverse(), DIM, 0);
  }
  think(on) {
    const host = this.host("nvidia", "NVIDIA");
    this.open.set("nvidia", on ? 1 : 0);
    if (on) this.send(this.route(host), AMBER, 0);
  }
  reset() {
    this.mem = [];
    this.open.clear();
    this.wake();
  }

  send(path, color, delay = 0) {
    const segs = [];
    let len = 0;
    for (let i = 1; i < path.length; i++) {
      const d = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      segs.push(d);
      len += d;
    }
    this.packets.push({ path, segs, len, t: delay, color, speed: 0.75 + Math.random() * 0.2 });
    if (this.packets.length > 160) this.packets.shift();
    this.sent++;
    this.wake();
  }

  at(p, f) {
    let d = f * p.len;
    for (let i = 0; i < p.segs.length; i++) {
      if (d <= p.segs[i]) {
        const a = p.path[i];
        const b = p.path[i + 1];
        const k = p.segs[i] ? d / p.segs[i] : 0;
        return [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k];
      }
      d -= p.segs[i];
    }
    const z = p.path.at(-1);
    return [z.x, z.y];
  }

  // ── loop ───────────────────────────────────────────────────────────────────
  wake() {
    this.quietSince = 0;
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      if (now - last < (this.lite ? 48 : 31)) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      this.draw(dt);
      const busy = this.packets.length || [...this.open.values()].some(Boolean);
      if (busy) this.quietSince = 0;
      else if (!this.quietSince) this.quietSince = now;
      else if (now - this.quietSince > 1500 || document.hidden) this.running = false;
    };
    requestAnimationFrame(loop);
  }

  draw(dt) {
    const c = this.ctx;
    const { w, h } = this;
    const now = performance.now();
    c.clearRect(0, 0, w, h);
    c.lineWidth = 1;
    // mesh
    c.strokeStyle = "rgba(160, 200, 255, 0.05)";
    c.beginPath();
    for (const [a, b] of this.mesh) {
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
    }
    c.stroke();
    // live routes
    for (const host of this.hosts.values()) {
      const live = this.open.get(host.key);
      const age = (now - host.last) / 1000;
      const a = live ? 0.42 : Math.max(0.06, 0.26 - age * 0.03);
      c.strokeStyle = css(live ? AMBER : ICE, a);
      c.beginPath();
      const r = this.route(host);
      c.moveTo(r[0].x, r[0].y);
      for (const p of r.slice(1)) c.lineTo(p.x, p.y);
      c.stroke();
    }
    // memory links
    for (let i = 0; i < this.mem.length; i++) {
      const m = this.mem[i];
      c.strokeStyle = css(m.color, 0.28);
      c.beginPath();
      c.moveTo(m.x, m.y);
      c.bezierCurveTo((m.x + this.core.x) / 2, m.y, (m.x + this.core.x) / 2, this.core.y, this.core.x, this.core.y);
      c.stroke();
      if (i) {
        const p = this.mem[i - 1];
        c.strokeStyle = css(m.color, 0.12);
        c.beginPath();
        c.moveTo(p.x, p.y);
        c.lineTo(m.x, m.y);
        c.stroke();
      }
    }
    // routers
    c.fillStyle = "rgba(170, 205, 255, 0.28)";
    for (const r of this.routers) {
      c.beginPath();
      c.arc(r.x, r.y, 1.2, 0, Math.PI * 2);
      c.fill();
    }
    // hosts
    c.font = "450 11px Geist, ui-sans-serif, system-ui, sans-serif";
    c.textBaseline = "middle";
    for (const host of this.hosts.values()) {
      const live = this.open.get(host.key);
      c.fillStyle = css(live ? AMBER : ICE, live ? 0.95 : 0.5);
      c.beginPath();
      c.arc(host.x, host.y, live ? 2.6 : 2, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = live ? "rgba(236, 240, 246, 0.92)" : "rgba(160, 172, 188, 0.6)";
      c.textAlign = host.x > w * 0.9 ? "right" : "left";
      c.fillText(host.label, host.x + (c.textAlign === "right" ? -7 : 7), host.y - 8);
    }
    // memories
    c.textAlign = "left";
    for (const m of this.mem) {
      c.fillStyle = css(m.color, 0.9);
      c.beginPath();
      c.arc(m.x, m.y, 2.4, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "rgba(160, 172, 188, 0.7)";
      c.fillText(m.title.length > 18 ? m.title.slice(0, 17) + "…" : m.title, m.x + 7, m.y - 8);
    }
    // core
    const busy = [...this.open.values()].some(Boolean);
    const glow = c.createRadialGradient(this.core.x, this.core.y, 0, this.core.x, this.core.y, 16);
    glow.addColorStop(0, css(busy ? AMBER : ICE, busy ? 0.42 : 0.28));
    glow.addColorStop(1, css(ICE, 0));
    c.fillStyle = glow;
    c.beginPath();
    c.arc(this.core.x, this.core.y, 16, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "rgba(240, 246, 255, 0.95)";
    c.beginPath();
    c.arc(this.core.x, this.core.y, 2.6, 0, Math.PI * 2);
    c.fill();
    // packets
    const keep = [];
    for (const p of this.packets) {
      p.t += (dt * p.speed * 220) / Math.max(60, p.len);
      if (p.t >= 1) continue;
      keep.push(p);
      if (p.t < 0) continue;
      // eased along the route: leaves gently, travels, arrives gently
      const e = smoother(p.t);
      const [x, y] = this.at(p, e);
      const [tx, ty] = this.at(p, smoother(Math.max(0, p.t - 0.07)));
      const g = c.createLinearGradient(tx, ty, x, y);
      g.addColorStop(0, css(p.color, 0));
      g.addColorStop(1, css(p.color, 0.6));
      c.strokeStyle = g;
      c.beginPath();
      c.moveTo(tx, ty);
      c.lineTo(x, y);
      c.stroke();
      c.fillStyle = css(p.color, 1);
      c.beginPath();
      c.arc(x, y, 1.6, 0, Math.PI * 2);
      c.fill();
    }
    this.packets = keep;
    this.onStats?.({ hosts: this.hosts.size, packets: this.sent, live: [...this.open.values()].reduce((a, b) => a + b, 0) });
  }
}
