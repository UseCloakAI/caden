// The Field: Caden's face. A sphere of points drawn in one WebGL2 call.
// All motion runs on the GPU in the vertex shader. JavaScript only feeds a few
// springs (state weights, voice level) per frame, so it stays smooth on a
// Chromebook. A frame governor trades point count and resolution for frame
// time before a frame ever drops.

import { Spring, SPRINGS, reducedMotion } from "./spring.js";

export const STATES = ["idle", "listening", "thinking", "speaking"];

const MAX_POINTS = 7000;
const MIN_POINTS = 1200;

const VERT = `#version 300 es
precision highp float;
in vec3 aPos;
in float aSeed;
uniform float uTime, uIdle, uListen, uThink, uSpeak, uLevel, uAspect, uScale, uPx, uSpin, uDone;
out float vGlow;
out float vDepth;

// 3D simplex noise (Ashima Arts / Ian McEwan, MIT).
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}

mat3 rotY(float a){float c=cos(a),s=sin(a);return mat3(c,0.0,-s,0.0,1.0,0.0,s,0.0,c);}
mat3 rotX(float a){float c=cos(a),s=sin(a);return mat3(1.0,0.0,0.0,0.0,c,s,0.0,-s,c);}

void main(){
  vec3 p=aPos;
  float t=uTime;

  // Idle: slow breath and drift.
  float breath=0.022*sin(t*0.55+aSeed*0.4);
  float n=snoise(p*1.5+vec3(0.0,t*0.09,t*0.05));
  float r=1.0+breath*uIdle+n*(0.045+0.02*uIdle);

  // Listening: a lean toward you, ripples that follow your mic level.
  float facing=clamp(p.z,0.0,1.0);
  r+=uListen*(0.05*facing+uLevel*0.22*sin(dot(p,vec3(0.0,0.0,1.0))*14.0-t*7.0)*facing);

  // Speaking: the surface moves with Caden's actual voice.
  float sn=snoise(p*2.6+vec3(t*0.7));
  r+=uSpeak*uLevel*(0.16+0.22*sn);

  vec3 pos=normalize(p)*r;

  // Thinking: points stream into orbiting bands.
  float lat=asin(clamp(p.y,-1.0,1.0));
  float band=floor((lat+1.5708)/3.14159*7.0);
  float bandLat=(band+0.5)/7.0*3.14159-1.5708;
  float dir=mod(band,2.0)*2.0-1.0;
  float lon=atan(p.z,p.x)+dir*t*(0.35+0.08*band)+aSeed*0.02;
  float br=cos(bandLat)*1.08;
  vec3 orbit=vec3(cos(lon)*br,sin(bandLat)*1.04,sin(lon)*br);
  orbit+=0.03*vec3(snoise(p*3.0+t*0.5));
  pos=mix(pos,orbit,uThink*0.82);

  // Done: one soft exhale inward.
  pos*=1.0-0.05*uDone;

  pos=rotX(0.32)*rotY(uSpin+t*0.045)*pos;

  float z=pos.z+3.3;
  vec2 proj=pos.xy/z*3.0*uScale;
  proj.x/=uAspect;
  gl_Position=vec4(proj,0.0,1.0);

  float depth=clamp((pos.z+1.2)/2.4,0.0,1.0);
  vDepth=depth;
  vGlow=0.35+0.65*max(uSpeak*uLevel*1.4,uThink*0.5)+0.2*uListen*uLevel;
  float size=(1.1+1.5*depth)*(1.0+0.5*uSpeak*uLevel);
  gl_PointSize=size*uPx;
}`;

const FRAG = `#version 300 es
precision mediump float;
in float vGlow;
in float vDepth;
uniform vec3 uInk, uIon;
uniform float uTheme, uThink, uSpeak;
out vec4 o;
void main(){
  vec2 d=gl_PointCoord-0.5;
  float r=length(d);
  if(r>0.5) discard;
  float core=exp(-r*r*28.0);
  float halo=exp(-r*r*7.0)*0.35;
  float a=(core+halo)*(0.22+0.78*vDepth);
  vec3 c=mix(uInk,uIon,clamp(0.25+vGlow*0.75*max(uThink,uSpeak)+0.35*vDepth,0.0,1.0));
  o=vec4(c*a*(0.7+0.6*vGlow),a*(uTheme>0.5?0.9:0.75));
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader");
  return s;
}

// Fibonacci sphere: even spacing, no seams.
export function spherePoints(n) {
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const rr = Math.sqrt(1 - y * y);
    const th = ga * i;
    pos[i * 3] = Math.cos(th) * rr;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = Math.sin(th) * rr;
    seed[i] = (i * 0.6180339887) % 1 * 10;
  }
  // Shuffle draw order so a lower draw count still covers the whole sphere.
  const idx = Array.from({ length: n }, (_, i) => i);
  let s = 1234567;
  for (let i = n - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const P = new Float32Array(n * 3);
  const S = new Float32Array(n);
  idx.forEach((k, i) => {
    P.set(pos.subarray(k * 3, k * 3 + 3), i * 3);
    S[i] = seed[k];
  });
  return { pos: P, seed: S };
}

// Frame governor: pure logic, tested in test/governor.test.js.
export class Governor {
  constructor({ count = 5000, scale = 1, budgetMs = 16.7 } = {}) {
    this.count = count;
    this.scale = scale;
    this.budget = budgetMs;
    this.ema = budgetMs * 0.6;
    this.over = 0;
    this.under = 0;
    this.samples = [];
  }
  frame(ms) {
    if (!(ms > 0) || ms > 250) return false; // tab switch, debugger, etc.
    this.samples.push(ms);
    if (this.samples.length > 600) this.samples.shift();
    this.ema += (ms - this.ema) * 0.08;
    let changed = false;
    if (this.ema > this.budget * 1.08) {
      if (++this.over > 20) {
        if (this.scale > 0.6) this.scale = Math.max(0.6, this.scale - 0.1);
        else this.count = Math.max(MIN_POINTS, Math.round(this.count * 0.8));
        this.over = 0;
        changed = true;
      }
    } else this.over = 0;
    if (this.ema < this.budget * 0.6) {
      if (++this.under > 180) {
        if (this.count < MAX_POINTS) this.count = Math.min(MAX_POINTS, Math.round(this.count * 1.15));
        else if (this.scale < 1) this.scale = Math.min(1, this.scale + 0.1);
        this.under = 0;
        changed = true;
      }
    } else this.under = 0;
    return changed;
  }
  stats() {
    const s = [...this.samples].sort((a, b) => a - b);
    const q = (f) => (s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : 0);
    return { frames: s.length, avg: s.reduce((a, b) => a + b, 0) / (s.length || 1), p95: q(0.95), max: q(1), count: this.count, scale: this.scale };
  }
}

export class Field {
  constructor(canvas, { lite = false } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("webgl2");
    this.gl = gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link");
    this.prog = prog;
    gl.useProgram(prog);

    const { pos, seed } = spherePoints(MAX_POINTS);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = (data, name, size) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    buf(pos, "aPos", 3);
    buf(seed, "aSeed", 1);
    this.u = {};
    for (const n of ["uTime", "uIdle", "uListen", "uThink", "uSpeak", "uLevel", "uAspect", "uScale", "uPx", "uSpin", "uDone", "uInk", "uIon", "uTheme"])
      this.u[n] = gl.getUniformLocation(prog, n);

    const lowEnd = lite || (navigator.hardwareConcurrency || 4) <= 4 || /CrOS/.test(navigator.userAgent);
    this.gov = new Governor({ count: lowEnd ? 2200 : 5000, scale: lowEnd ? 0.75 : 1 });
    this.w = {
      idle: new Spring(1, SPRINGS.presence),
      listening: new Spring(0, SPRINGS.presence),
      thinking: new Spring(0, SPRINGS.presence),
      speaking: new Spring(0, SPRINGS.presence),
      done: new Spring(0, SPRINGS.soft),
    };
    this.level = new Spring(0, { stiffness: 300, damping: 22, mass: 1 });
    this.spin = new Spring(0, SPRINGS.presence);
    this.state = "idle";
    this.levelSource = null;
    this.t0 = performance.now();
    this.last = this.t0;
    this.running = false;
    this.readColors();
    this.resize();
    addEventListener("resize", () => this.resize());
    document.addEventListener("visibilitychange", () => (document.hidden ? this.stop() : this.start()));
    new MutationObserver(() => this.readColors()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    const hex = (v) => {
      const m = v.trim().match(/^#?([0-9a-f]{6})$/i);
      if (!m) return [1, 1, 1];
      const n = parseInt(m[1], 16);
      return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    };
    this.ink = hex(cs.getPropertyValue("--text"));
    this.ion = hex(cs.getPropertyValue("--ion"));
    this.dark = document.documentElement.dataset.theme !== "paper";
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2) * this.gov.scale;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr;
  }

  // state: idle | listening | thinking | speaking
  setState(s) {
    if (!STATES.includes(s) || s === this.state) return;
    const prev = this.state;
    this.state = s;
    for (const k of STATES) this.w[k].set(k === s ? 1 : 0);
    if (s === "idle" && (prev === "speaking" || prev === "thinking")) {
      // One soft exhale back to rest.
      this.w.done.snap(1);
      this.w.done.set(0);
    }
    this.spin.set(this.spin.target + (s === "thinking" ? 0.6 : 0.15));
  }

  // fn() → 0..1, read every frame (mic level while listening, voice level while speaking).
  setLevelSource(fn) {
    this.levelSource = fn;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      this.frame(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  stop() {
    this.running = false;
  }

  frame(now) {
    const dt = (now - this.last) / 1000;
    if (this.gov.frame(now - this.last)) this.resize();
    this.last = now;
    const still = reducedMotion();
    for (const k in this.w) this.w[k].step(dt);
    this.level.set(this.levelSource ? Math.min(1, Math.max(0, this.levelSource())) : 0);
    this.level.step(dt);
    this.spin.step(dt);

    const gl = this.gl;
    const W = this.canvas.width;
    const H = this.canvas.height;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    if (this.dark) gl.blendFunc(gl.ONE, gl.ONE);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const u = this.u;
    const t = still ? 0 : (now - this.t0) / 1000;
    gl.uniform1f(u.uTime, t);
    gl.uniform1f(u.uIdle, this.w.idle.value);
    gl.uniform1f(u.uListen, this.w.listening.value);
    gl.uniform1f(u.uThink, this.w.thinking.value);
    gl.uniform1f(u.uSpeak, this.w.speaking.value);
    gl.uniform1f(u.uDone, this.w.done.value);
    gl.uniform1f(u.uLevel, still ? 0 : this.level.value);
    gl.uniform1f(u.uAspect, W / H);
    gl.uniform1f(u.uScale, Math.min(1, (0.62 * Math.min(W, H)) / H));
    gl.uniform1f(u.uPx, Math.max(1, (Math.min(W, H) / 520) * 1.25));
    gl.uniform1f(u.uSpin, this.spin.value);
    gl.uniform3fv(u.uInk, this.ink);
    gl.uniform3fv(u.uIon, this.ion);
    gl.uniform1f(u.uTheme, this.dark ? 1 : 0);
    gl.drawArrays(gl.POINTS, 0, this.gov.count);
  }

  stats() {
    return this.gov.stats();
  }
}
