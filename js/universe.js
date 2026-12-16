// The Universe: Caden's memory, drawn as a solar system in WebGL2.
// The core (Caden) sits at the centre inside glowing orbital rings. Each memory
// cluster is a world on its own tilted orbit; each memory is a moon around its
// world, and links between memories are faint lines across space. Recalled
// memories light up and send packets in to the core. The camera floats, can be
// dragged, and jumps between worlds at light speed.
//
// Everything that moves every frame moves on the GPU: cluster centres are 16
// uniforms, so a thousand memories cost one draw call and no buffer uploads.
// A frame governor trades point counts and resolution for frame time, and lite
// mode (Chromebooks, ?lite) caps the loop at 30 fps.

import { Spring, Glide, smoother, reducedMotion } from "./spring.js";
import { Governor, spherePoints } from "./field.js";

export const MAX_CLUSTERS = 16;
const STRIDE = 11; // pos3, col4, meta3 (cluster, size, seed), hi1
const HOME = { dist: 15, pitch: 0.32 };

// One warm accent for Caden's own activity (recall, packets, thinking), then
// restrained cool tints for the memory worlds. Low saturation on purpose.
export const PALETTE = [
  [1.0, 0.66, 0.38],
  [0.64, 0.82, 1.0],
  [0.56, 0.74, 0.9],
  [0.7, 0.76, 0.94],
  [0.6, 0.86, 0.84],
  [0.8, 0.85, 0.93],
  [0.72, 0.7, 0.88],
  [0.86, 0.92, 1.0],
];
export const TINTS = PALETTE.slice(1);
export const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;

// ── pure helpers (tested in test/universe.test.js) ──────────────────────────
export function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}
export function rng(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Each cluster gets its own orbit: radius by rank, tilt and phase by name.
export function clusterOrbit(name, index, count = 1) {
  const r = rng(hash(name));
  const radius = 4.2 + index * 1.05 + r() * 0.5;
  return {
    radius,
    tilt: (r() - 0.5) * 0.7,
    node: r() * Math.PI * 2,
    phase: r() * Math.PI * 2,
    speed: 0.16 / Math.sqrt(radius),
    size: 0.26 + 0.09 * Math.cbrt(count),
    color: TINTS[(hash(name) + index) % TINTS.length],
  };
}

export function orbitPos(o, t, out = [0, 0, 0]) {
  const a = o.phase + t * o.speed;
  const x = Math.cos(a) * o.radius;
  const z = Math.sin(a) * o.radius;
  // tilt about X, then rotate the orbit's line of nodes about Y
  const y1 = -z * Math.sin(o.tilt);
  const z1 = z * Math.cos(o.tilt);
  out[0] = x * Math.cos(o.node) + z1 * Math.sin(o.node);
  out[1] = y1;
  out[2] = -x * Math.sin(o.node) + z1 * Math.cos(o.node);
  return out;
}

// Where a memory sits around its world: a stable spot from its id.
export function nodeOffset(id, size) {
  const r = rng(hash(id));
  const u = r() * 2 - 1;
  const th = r() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  const d = size * (1.6 + r() * 1.8);
  return [Math.cos(th) * s * d, u * d * 0.6, Math.sin(th) * s * d];
}

export const mat4 = {
  perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  lookAt(eye, c, up = [0, 1, 0]) {
    let z = [eye[0] - c[0], eye[1] - c[1], eye[2] - c[2]];
    const zl = Math.hypot(...z) || 1;
    z = z.map((v) => v / zl);
    let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
    const xl = Math.hypot(...x) || 1;
    x = x.map((v) => v / xl);
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const d = (a) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -d(x), -d(y), -d(z), 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  },
  rotY(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  },
};

// World point → CSS pixels (null when behind the camera).
export function project(m, p, w, h) {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const cw = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (cw <= 0.05) return null;
  return { x: (x / cw * 0.5 + 0.5) * w, y: (1 - (y / cw * 0.5 + 0.5)) * h, depth: cw };
}

// ── shaders ─────────────────────────────────────────────────────────────────
const HEAD = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aCol;
layout(location=2) in vec3 aMeta;
layout(location=3) in float aHi;
uniform mat4 uVP, uView, uProj, uModel;
uniform vec3 uCenters[${MAX_CLUSTERS}];
uniform float uTime, uPx, uCore, uLevel, uThink, uWarp, uLite;
out vec4 vCol;
out float vHi;
vec3 place(vec3 p, float c) { return c > -0.5 ? p + uCenters[int(c)] : p; }
`;

const POINT_VERT =
  HEAD +
  `
float n3(vec3 p) { return sin(p.x * 1.7 + uTime * 0.9) * sin(p.y * 2.3 - uTime * 0.7) * sin(p.z * 1.3 + uTime * 1.1); }
void main() {
  float c = aMeta.x;
  vec3 p = place(aPos, c);
  float size = aMeta.y;
  float a = aCol.a;
  if (c < -2.5) {
    // the core: a breathing, turning sphere of light
    float spin = uTime * (0.08 + 0.45 * uThink);
    mat2 r = mat2(cos(spin), -sin(spin), sin(spin), cos(spin));
    p.xz = r * p.xz;
    float d = n3(p * 2.4 + aMeta.z) * (0.05 + 0.12 * uThink + 0.3 * uLevel);
    p *= uCore * (1.0 + d);
    a *= 0.55 + 0.45 * sin(uTime * 1.6 + aMeta.z * 7.0) * 0.5 + 0.25 * uThink;
  }
  vec4 clip = uVP * uModel * vec4(p, 1.0);
  gl_Position = clip;
  if (c > -2.5 && c < -1.5) {
    // stars: fixed size, slow twinkle, fade while warping (the streaks take over)
    gl_PointSize = size * uPx;
    a *= (0.55 + 0.45 * sin(uTime * (0.6 + aMeta.z) + aMeta.z * 40.0)) * (1.0 - 0.7 * uWarp);
  } else {
    gl_PointSize = clamp(size * uPx * 9.0 / max(clip.w, 0.1) * (1.0 + aHi * (0.8 + 0.25 * sin(uTime * 2.2))), 1.0, 64.0);
  }
  vCol = vec4(aCol.rgb, a);
  vHi = aHi;
}`;

const POINT_FRAG = `#version 300 es
precision mediump float;
in vec4 vCol;
in float vHi;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  float a = vCol.a * (exp(-r * 3.2) + vHi * 0.6 * exp(-r * 1.2));
  o = vec4(vCol.rgb * a, a);
}`;

const LINE_VERT =
  HEAD +
  `
void main() {
  vec3 p = place(aPos, aMeta.x);
  float a = aCol.a;
  if (aMeta.y > 0.5 && aMeta.y < 1.5) {
    // light-speed streaks: the tail end slides away down the view axis
    vec4 v = uView * vec4(p, 1.0);
    v.z *= 1.0 + uWarp * aMeta.z * 0.9;
    gl_Position = uProj * v;
    a *= uWarp;
  } else {
    gl_Position = uVP * uModel * vec4(p, 1.0);
    if (aMeta.y > 1.5) a *= 0.7 + 0.6 * uThink + 0.25 * sin(uTime * 0.8 + aMeta.z);
  }
  vCol = vec4(aCol.rgb, a);
  vHi = aHi;
}`;

const LINE_FRAG = `#version 300 es
precision mediump float;
in vec4 vCol;
in float vHi;
out vec4 o;
void main() { o = vec4(vCol.rgb * vCol.a, vCol.a); }`;

const SPRITE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aQ;
uniform mat4 uView, uProj;
uniform vec3 uC;
uniform float uS;
out vec2 vQ;
void main() {
  vec4 v = uView * vec4(uC, 1.0);
  v.xy += aQ * uS;
  gl_Position = uProj * v;
  vQ = aQ;
}`;

const SPRITE_FRAG = `#version 300 es
precision mediump float;
in vec2 vQ;
uniform vec3 uCol;
uniform float uA;
out vec4 o;
void main() {
  float r = length(vQ);
  float a = exp(-r * r * 5.0) * (1.0 - smoothstep(0.7, 1.0, r)) * uA;
  o = vec4(uCol * a, a);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, "");
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

// Interleaved vertex writer.
class Verts {
  constructor(n = 64) {
    this.a = new Float32Array(n * STRIDE);
    this.n = 0;
  }
  push(p, col, a, cluster = -1, size = 1, seed = 0, hi = 0) {
    if ((this.n + 1) * STRIDE > this.a.length) {
      const b = new Float32Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    const o = this.n++ * STRIDE;
    const A = this.a;
    A[o] = p[0];
    A[o + 1] = p[1];
    A[o + 2] = p[2];
    A[o + 3] = col[0];
    A[o + 4] = col[1];
    A[o + 5] = col[2];
    A[o + 6] = a;
    A[o + 7] = cluster;
    A[o + 8] = size;
    A[o + 9] = seed;
    A[o + 10] = hi;
  }
  get data() {
    return this.a.subarray(0, this.n * STRIDE);
  }
}

const ICE = PALETTE[1];
const AMBER = PALETTE[0];
const WHITE = [0.92, 0.95, 1];

export class Universe {
  constructor(canvas, { lite = false, onFrame } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: !lite, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("webgl2");
    this.gl = gl;
    this.lite = lite;
    this.onFrame = onFrame;
    this.pointProg = program(gl, POINT_VERT, POINT_FRAG);
    this.lineProg = program(gl, LINE_VERT, LINE_FRAG);
    this.spriteProg = program(gl, SPRITE_VERT, SPRITE_FRAG);
    this.maxPoint = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 64;

    this.gov = new Governor({ count: lite ? 1800 : 4200, scale: lite ? 0.7 : 1, budgetMs: lite ? 33 : 16.7 });
    this.vaos = {};
    this.sprite = this.quad();
    this.build();

    // Camera: every axis glides (soft start, steady travel, exact landing).
    // tx/ty/tz are the look-at point relative to an anchor: the core, or the
    // world being followed. That way the camera matches a moving world's
    // orbit and settles on it precisely instead of trailing behind.
    this.cam = {
      yaw: new Glide(0.6, 1.2),
      pitch: new Glide(HOME.pitch, 1.2),
      dist: new Glide(HOME.dist + 34, 2.4),
      tx: new Glide(0, 1.6),
      ty: new Glide(0, 1.6),
      tz: new Glide(0, 1.6),
      px: new Glide(0, 1.4),
      py: new Glide(0, 1.4),
    };
    this.cam.dist.set(HOME.dist);
    this.anchor = [0, 0, 0];
    this.warp = new Glide(0, 0.9);
    this.warpUntil = 0;
    this.think = new Glide(0, 0.9);
    this.level = new Spring(0, { stiffness: 300, damping: 22, mass: 1 });
    this.levelSource = null;
    this.focus = null; // index of the world the camera follows
    this.focusNode = null; // index of the memory it's looking at
    this.clusters = [];
    this.orbits = [];
    this.nodes = [];
    this.centers = new Float32Array(MAX_CLUSTERS * 3);
    this.packets = [];
    this.recalled = new Set();
    this.t0 = performance.now();
    this.last = this.t0;
    this.lastDraw = 0;
    this.running = false;
    this.vp = new Float32Array(16);
    this.resize();
    this.bind();
    addEventListener("resize", () => this.resize());
    document.addEventListener("visibilitychange", () => (document.hidden ? this.stop() : this.start()));
  }

  // ── geometry ──────────────────────────────────────────────────────────────
  vao(name, data, usage) {
    const gl = this.gl;
    let v = this.vaos[name];
    if (!v) {
      v = this.vaos[name] = { vao: gl.createVertexArray(), buf: gl.createBuffer(), count: 0, cap: 0 };
      gl.bindVertexArray(v.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, v.buf);
      const B = 4 * STRIDE;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, B, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, B, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, B, 28);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, B, 40);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, v.buf);
    if (data.length > v.cap || usage !== gl.DYNAMIC_DRAW) {
      gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
      v.cap = data.length;
    } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    v.count = data.length / STRIDE;
    return v;
  }

  quad() {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return vao;
  }

  build() {
    const r = rng(7);
    // stars: a deep shell, plus streak pairs for light speed
    const nStars = this.lite ? 900 : 2200;
    const stars = new Verts(nStars);
    const streaks = new Verts(nStars * 2);
    for (let i = 0; i < nStars; i++) {
      const u = r() * 2 - 1;
      const th = r() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const d = 70 + r() * 90;
      const p = [Math.cos(th) * s * d, u * d * 0.7, Math.sin(th) * s * d];
      const tint = r() < 0.25 ? ICE : WHITE;
      const a = 0.25 + r() * 0.6;
      stars.push(p, tint, a, -2, 0.8 + r() * 1.6, r());
      streaks.push(p, tint, a * 0.8, -1, 1, 0);
      streaks.push(p, tint, 0, -1, 1, 1);
    }
    // streak meta.y = 1 marks the light-speed lines
    for (let i = 0; i < streaks.n; i++) streaks.a[i * STRIDE + 8] = 1, (streaks.a[i * STRIDE + 9] = i % 2);
    this.vao("stars", stars.data);
    this.vao("streaks", streaks.data);

    // two thin orbital rings around the core
    const rings = new Verts(1000);
    const ring = (rad, tiltX, tiltZ, col, a, seg = 220, dash = 0) => {
      for (let i = 0; i < seg; i++) {
        if (dash && i % dash >= dash / 2) continue;
        for (const k of [i, i + 1]) {
          const t = (k / seg) * Math.PI * 2;
          let x = Math.cos(t) * rad;
          let y = 0;
          let z = Math.sin(t) * rad;
          [y, z] = [y * Math.cos(tiltX) - z * Math.sin(tiltX), y * Math.sin(tiltX) + z * Math.cos(tiltX)];
          [x, y] = [x * Math.cos(tiltZ) - y * Math.sin(tiltZ), x * Math.sin(tiltZ) + y * Math.cos(tiltZ)];
          rings.push([x, y, z], col, a, -1, 2, i * 0.05);
        }
      }
    };
    ring(2.2, 1.25, 0.18, WHITE, 0.26);
    ring(2.9, 1.45, -0.42, ICE, 0.14);
    this.vao("rings", rings.data);
  }

  // The memory graph from /v1/brain: {clusters, nodes, edges}.
  setGraph(g) {
    const clusters = (g?.clusters || []).slice(0, MAX_CLUSTERS - 1);
    if ((g?.clusters || []).length > clusters.length) clusters.push({ name: "Other", count: 0 });
    const index = new Map(clusters.map((c, i) => [c.name, i]));
    const other = index.get("Other") ?? clusters.length - 1;
    this.clusters = clusters;
    this.orbits = clusters.map((c, i) => clusterOrbit(c.name, i, c.count || 1));
    this.nodes = (g?.nodes || []).map((n) => {
      const ci = index.has(n.cluster) ? index.get(n.cluster) : other;
      return { ...n, ci, off: nodeOffset(n.id, this.orbits[ci]?.size || 0.3) };
    });
    this.nodeIndex = new Map(this.nodes.map((n, i) => [n.id, i]));
    // worlds: a small sphere of points per cluster
    const worlds = new Verts(4000);
    this.orbits.forEach((o, ci) => {
      const n = Math.min(260, 50 + (clusters[ci].count || 1) * 8);
      const { pos } = spherePoints(Math.max(8, n));
      for (let i = 0; i < n; i++) worlds.push([pos[i * 3] * o.size, pos[i * 3 + 1] * o.size, pos[i * 3 + 2] * o.size], o.color, 0.55, ci, 0.55, i * 0.37);
    });
    this.vao("worlds", worlds.data);
    // orbit paths
    const paths = new Verts(this.orbits.length * 260);
    for (const o of this.orbits) {
      const seg = 128;
      const pt = [0, 0, 0];
      for (let i = 0; i < seg; i++)
        for (const k of [i, i + 1]) {
          orbitPos({ ...o, phase: 0, speed: 1 }, (k / seg) * Math.PI * 2, pt);
          paths.push(pt, o.color, 0.06, -1, 0, 0);
        }
    }
    this.vao("paths", paths.data);
    this.writeNodes();
    // links between memories
    const edges = new Verts((g?.edges || []).length * 2);
    for (const e of g?.edges || []) {
      const a = this.nodes[this.nodeIndex.get(e.a)];
      const b = this.nodes[this.nodeIndex.get(e.b)];
      if (!a || !b) continue;
      edges.push(a.off, this.orbits[a.ci].color, 0.16, a.ci, 0, 0);
      edges.push(b.off, this.orbits[b.ci].color, 0.16, b.ci, 0, 0);
    }
    this.vao("edges", edges.data);
    this.writeRecall();
  }

  writeNodes() {
    const v = new Verts(this.nodes.length + 1);
    for (const n of this.nodes) {
      const o = this.orbits[n.ci];
      v.push(n.off, o.color, 0.95, n.ci, 1.1 + Math.min(2.2, Math.log2(1 + (n.weight || 1)) * 0.7), (hash(n.id) % 1000) / 1000, this.recalled.has(n.id) ? 1 : 0);
    }
    this.vao("nodes", v.data, this.gl.DYNAMIC_DRAW);
  }

  // Light up recalled memories with lines in to the core, and send packets.
  setRecall(ids) {
    this.recalled = new Set(ids || []);
    this.writeNodes();
    this.writeRecall();
    for (const id of this.recalled) for (let k = 0; k < 2; k++) this.packets.push({ id, t: -k * 0.45 - Math.random() * 0.5, speed: 0.42 + Math.random() * 0.12, lift: 0.18 + Math.random() * 0.2 });
  }

  writeRecall() {
    const v = new Verts(this.recalled.size * 2 + 1);
    for (const id of this.recalled) {
      const n = this.nodes[this.nodeIndex?.get(id)];
      if (!n) continue;
      const col = this.orbits[n.ci].color;
      v.push(n.off, AMBER, 0.32, n.ci, 0, 0);
      v.push([0, 0, 0], AMBER, 0.03, -1, 0, 0);
    }
    this.vao("recall", v.data, this.gl.DYNAMIC_DRAW);
  }

  // ── controls ───────────────────────────────────────────────────────────────
  setState(s) {
    this.think.set(s === "thinking" ? 1 : s === "speaking" ? 0.45 : 0);
  }
  setLevelSource(fn) {
    this.levelSource = fn;
  }
  // Light speed: the warp glides up, holds, glides back down. Streaks, a
  // wider lens and a slight push in all ride on it, so nothing snaps.
  jump(strength = 1) {
    if (reducedMotion()) return;
    this.warp.set(Math.max(this.warp.target, strength));
    this.warpUntil = performance.now() + 380 * strength;
  }

  // Move the look-at point to a new anchor (a world, or the core) without a
  // jump: re-express the current offset relative to the new anchor, keeping
  // its velocity, then glide the offset to where we want to end up.
  retarget(focus, offset, dist, pitch) {
    const C = this.cam;
    const next = focus == null ? [0, 0, 0] : this.centerOf(focus);
    const axes = [C.tx, C.ty, C.tz];
    const here = axes.map((g, k) => this.anchor[k] + g.value);
    const there = next.map((v, k) => v + offset[k]);
    // longer trips take longer, like a ship: about 1.3 s across a world,
    // up to 2.6 s across the system
    const trip = Math.hypot(there[0] - here[0], there[1] - here[1], there[2] - here[2]);
    const time = Math.min(2.6, 1.1 + Math.sqrt(trip) * 0.32);
    axes.forEach((g, k) => {
      const d = this.anchor[k] - next[k];
      g.value += d;
      g.lead += d;
      g.set(offset[k], time);
    });
    this.anchor = next;
    this.focus = focus;
    C.dist.set(dist, time * 1.1);
    if (pitch != null) C.pitch.set(pitch, time);
  }
  flyTo(name) {
    const i = this.clusters.findIndex((c) => c.name === name);
    if (i < 0) return this.home();
    this.focusNode = null;
    this.retarget(i, [0, 0, 0], 3.4 + this.orbits[i].size * 4, 0.22);
    this.jump(0.45);
  }
  // Glide to one memory and hold it in view.
  flyToNode(id) {
    const ni = this.nodeIndex?.get(id);
    if (ni == null) return false;
    const n = this.nodes[ni];
    this.focusNode = ni;
    this.retarget(n.ci, n.off, 1.5 + this.orbits[n.ci].size * 2.2, 0.16);
    return true;
  }
  home() {
    this.focusNode = null;
    this.retarget(null, [0, 0, 0], HOME.dist, HOME.pitch);
  }
  nodePos(ni) {
    const n = this.nodes[ni];
    if (!n) return null;
    const c = this.centerOf(n.ci);
    return [c[0] + n.off[0], c[1] + n.off[1], c[2] + n.off[2]];
  }
  screenOfNode(ni) {
    const p = this.nodePos(ni);
    return p && project(this.vp, p, this.cssW, this.cssH);
  }

  bind() {
    const c = this.canvas;
    let drag = null;
    c.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY, yaw: this.cam.yaw.target, pitch: this.cam.pitch.target, moved: 0 };
      this.cam.yaw.time = this.cam.pitch.time = 0.45;
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener("pointermove", (e) => {
      const r = c.getBoundingClientRect();
      this.cam.px.set(((e.clientX - r.left) / r.width - 0.5) * 2);
      this.cam.py.set(((e.clientY - r.top) / r.height - 0.5) * 2);
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
        this.cam.yaw.set(drag.yaw - dx * 0.006);
        this.cam.pitch.set(Math.max(-1.2, Math.min(1.25, drag.pitch + dy * 0.004)));
      } else this.hover(e.clientX - r.left, e.clientY - r.top);
    });
    c.addEventListener("pointerup", (e) => {
      const r = c.getBoundingClientRect();
      if (drag && drag.moved < 6) this.click(e.clientX - r.left, e.clientY - r.top);
      drag = null;
      this.cam.yaw.time = this.cam.pitch.time = 1.2;
    });
    c.addEventListener("pointerleave", () => {
      this.cam.px.set(0);
      this.cam.py.set(0);
      this.onHover?.(null);
    });
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.cam.dist.set(Math.max(1.2, Math.min(40, this.cam.dist.target * Math.exp(e.deltaY * 0.0012))), 0.8);
      },
      { passive: false },
    );
  }

  // Nearest thing on screen to (x, y) in CSS px: a memory, or a world.
  pick(x, y) {
    const r = this.canvas.getBoundingClientRect();
    let best = null;
    let bd = 18;
    const p = [0, 0, 0];
    for (const n of this.nodes) {
      const c = this.centerOf(n.ci);
      p[0] = c[0] + n.off[0];
      p[1] = c[1] + n.off[1];
      p[2] = c[2] + n.off[2];
      const s = project(this.vp, p, r.width, r.height);
      if (!s) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < bd) (bd = d), (best = { type: "node", node: n, x: s.x, y: s.y });
    }
    if (best) return best;
    for (let i = 0; i < this.orbits.length; i++) {
      const s = project(this.vp, this.centerOf(i), r.width, r.height);
      if (!s) continue;
      const rad = Math.max(16, (this.orbits[i].size / s.depth) * r.height * 1.1);
      if (Math.hypot(s.x - x, s.y - y) < rad) return { type: "cluster", cluster: this.clusters[i].name, x: s.x, y: s.y };
    }
    return null;
  }
  hover(x, y) {
    if (!this.onHover || this.nodes.length > 4000) return;
    const now = performance.now();
    if (now - (this._hoverAt || 0) < 60) return;
    this._hoverAt = now;
    const hit = this.pick(x, y);
    this.canvas.style.cursor = hit ? "pointer" : "grab";
    this.onHover(hit);
  }
  click(x, y) {
    const hit = this.pick(x, y);
    if (hit?.type === "node") this.onPick?.(hit.node);
    else if (hit?.type === "cluster") this.flyTo(hit.cluster), this.onCluster?.(hit.cluster);
    else if (this.focus != null) this.home(), this.onCluster?.(null);
  }

  centerOf(i) {
    return [this.centers[i * 3], this.centers[i * 3 + 1], this.centers[i * 3 + 2]];
  }
  // Screen position of a cluster's world, for labels and panel lines.
  // (Uses the size cached at resize, so callers can run it every frame.)
  screenOf(i) {
    return project(this.vp, this.centerOf(i), this.cssW, this.cssH);
  }
  screenCore() {
    return project(this.vp, [0, 0, 0], this.cssW, this.cssH);
  }

  // ── loop ──────────────────────────────────────────────────────────────────
  resize() {
    const dpr = Math.min(devicePixelRatio || 1, this.lite ? 1.25 : 2) * this.gov.scale;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.cssW = r.width;
    this.cssH = r.height;
    this.dpr = dpr;
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      // lite: hold a steady 30 fps instead of a ragged 40-60
      if (this.lite && now - this.lastDraw < 31) return;
      this.lastDraw = now;
      this.frame(now);
    };
    requestAnimationFrame(loop);
  }
  stop() {
    this.running = false;
  }

  frame(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    if (this.gov.frame(now - this.last)) this.resize();
    this.last = now;
    const still = reducedMotion();
    const t = still ? 0 : (now - this.t0) / 1000;
    const C = this.cam;

    // cluster centres move along their orbits
    const pt = [0, 0, 0];
    for (let i = 0; i < this.orbits.length; i++) {
      orbitPos(this.orbits[i], t, pt);
      this.centers.set(pt, i * 3);
    }
    if (this.focus != null && this.orbits[this.focus]) this.anchor = this.centerOf(this.focus);
    if (!still && this.focus == null) C.yaw.set(C.yaw.target + dt * 0.03);
    if (now > this.warpUntil) this.warp.set(0);
    const glides = [...Object.values(C), this.warp, this.think];
    for (const g of glides) still ? g.snap(g.target) : g.step(dt);
    this.level.set(this.levelSource ? Math.min(1, Math.max(0, this.levelSource())) : 0);
    this.level.step(dt);

    const gl = this.gl;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const warp = Math.max(0, Math.min(1.5, this.warp.value));
    const yaw = C.yaw.value + C.px.value * 0.06;
    const pitch = C.pitch.value + C.py.value * 0.04;
    const dist = Math.max(0.8, C.dist.value * (1 - 0.22 * Math.min(1, warp)));
    const target = [this.anchor[0] + C.tx.value, this.anchor[1] + C.ty.value, this.anchor[2] + C.tz.value];
    const eye = [target[0] + dist * Math.cos(pitch) * Math.sin(yaw), target[1] + dist * Math.sin(pitch), target[2] + dist * Math.cos(pitch) * Math.cos(yaw)];
    // a narrow screen pulls back so the system still fits
    const fov = Math.min(1.25, 0.82 + Math.max(0, 1 - W / H) * 0.45) + warp * 0.28;
    const proj = mat4.perspective(fov, W / H, 0.1, 500);
    const view = mat4.lookAt(eye, target);
    this.vp = mat4.mul(proj, view);
    this.view = view;
    this.proj = proj;

    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const px = Math.max(1, (Math.min(W, H) / 700) * 1.4);
    const I = mat4.rotY(0);

    const common = (P, model = I) => {
      gl.useProgram(P.p);
      gl.uniformMatrix4fv(P.u.uVP, false, this.vp);
      gl.uniformMatrix4fv(P.u.uView, false, view);
      gl.uniformMatrix4fv(P.u.uProj, false, proj);
      gl.uniformMatrix4fv(P.u.uModel, false, model);
      gl.uniform3fv(P.u.uCenters, this.centers);
      gl.uniform1f(P.u.uTime, t);
      gl.uniform1f(P.u.uPx, px);
      gl.uniform1f(P.u.uCore, 1.15 + this.level.value * 0.12);
      gl.uniform1f(P.u.uLevel, still ? 0 : this.level.value);
      gl.uniform1f(P.u.uThink, this.think.value);
      gl.uniform1f(P.u.uWarp, warp);
    };
    const draw = (P, name, mode, count) => {
      const v = this.vaos[name];
      if (!v || !v.count) return;
      gl.bindVertexArray(v.vao);
      gl.drawArrays(mode, 0, Math.min(v.count, count ?? v.count));
    };
    const sprite = (c, size, col, a) => {
      const S = this.spriteProg;
      gl.uniform3fv(S.u.uC, c);
      gl.uniform1f(S.u.uS, size);
      gl.uniform3fv(S.u.uCol, col);
      gl.uniform1f(S.u.uA, a);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // nebulae and glows
    gl.useProgram(this.spriteProg.p);
    gl.uniformMatrix4fv(this.spriteProg.u.uView, false, view);
    gl.uniformMatrix4fv(this.spriteProg.u.uProj, false, proj);
    gl.bindVertexArray(this.sprite);
    sprite([10, 40, 90], 90, ICE, 0.025);
    sprite([-70, -20, -80], 80, PALETTE[2], 0.02);
    // the core: a star, not a particle cloud. A wide cold halo, a bright body,
    // a white-hot centre. Voice swells the body; thinking warms it.
    const lv = this.level.value;
    const th = this.think.value;
    sprite([0, 0, 0], 7 + lv * 1.5, ICE, 0.07 + 0.05 * th);
    sprite([0, 0, 0], 2.1 + lv * 0.9, ICE, 0.32 + 0.2 * lv);
    sprite([0, 0, 0], 1.5 + th * 0.4, AMBER, 0.22 * th + 0.18 * lv);
    sprite([0, 0, 0], 0.55 + lv * 0.25, WHITE, 0.95);
    for (let i = 0; i < this.orbits.length; i++) sprite(this.centerOf(i), this.orbits[i].size * 4, this.orbits[i].color, 0.09);
    // halos on what matters: the memory in view, and what was just recalled
    if (this.focusNode != null) {
      const p = this.nodePos(this.focusNode);
      if (p) sprite(p, 0.42, WHITE, 0.35);
    }
    for (const id of this.recalled) {
      const p = this.nodePos(this.nodeIndex?.get(id));
      if (p) sprite(p, 0.5, AMBER, 0.22);
    }

    // lines
    common(this.lineProg);
    draw(this.lineProg, "paths", gl.LINES);
    draw(this.lineProg, "edges", gl.LINES);
    draw(this.lineProg, "recall", gl.LINES);
    if (warp > 0.02) draw(this.lineProg, "streaks", gl.LINES);
    common(this.lineProg, mat4.rotY(t * 0.05));
    draw(this.lineProg, "rings", gl.LINES);

    // points
    common(this.pointProg);
    draw(this.pointProg, "stars", gl.POINTS);
    draw(this.pointProg, "worlds", gl.POINTS);
    draw(this.pointProg, "nodes", gl.POINTS);
    this.drawPackets(dt);

    this.onFrame?.(this, now);
  }

  drawPackets(dt) {
    if (!this.packets.length) return;
    const v = new Verts(this.packets.length * 3);
    const keep = [];
    for (const k of this.packets) {
      k.t += dt * k.speed;
      if (k.t >= 1) continue;
      keep.push(k);
      if (k.t < 0) continue;
      const P = this.nodePos(this.nodeIndex?.get(k.id));
      if (!P) continue;
      // an arc from the memory in to the core: eased at both ends, with a tail
      const len = Math.hypot(P[0], P[1], P[2]);
      const ctl = [P[0] * 0.55, P[1] * 0.55 + len * k.lift, P[2] * 0.55];
      for (let j = 0; j < 3; j++) {
        const e = smoother(Math.max(0, k.t - j * 0.025));
        const a = (1 - e) * (1 - e);
        const b = 2 * (1 - e) * e;
        v.push([a * P[0] + b * ctl[0], a * P[1] + b * ctl[1], a * P[2] + b * ctl[2]], j ? AMBER : WHITE, j ? 0.45 / j : 0.95, -1, j ? 1.1 : 1.5, 0, j ? 0 : 0.5);
      }
    }
    this.packets = keep;
    if (!v.n) return;
    this.vao("packets", v.data, this.gl.DYNAMIC_DRAW);
    const gl = this.gl;
    gl.bindVertexArray(this.vaos.packets.vao);
    gl.drawArrays(gl.POINTS, 0, v.n);
  }

  stats() {
    return this.gov.stats();
  }
}
