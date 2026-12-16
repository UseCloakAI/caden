// The access code gate. The code (env.ACCESS_CODE) is checked once by the Core
// (which keeps the lockout count); a good code earns a signed session cookie,
// so the code itself never rides along on later requests.
//
// Cookie: caden_s=<expiry ms>.<hex HMAC-SHA256(expiry)>, HttpOnly, Secure,
// SameSite=Strict, 30 days. Key: SESSION_SECRET, or one derived from the code.

export const COOKIE = "caden_s";
export const SESSION_MS = 30 * 24 * 3600_000;
export const MAX_FAILS = 5;
export const LOCK_MS = 10 * 60_000;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function key(env) {
  const secret = env.SESSION_SECRET || `caden-session:${env.ACCESS_CODE || ""}`;
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

// Constant-time compare for equal-length strings.
export function same(a, b) {
  a = String(a ?? "");
  b = String(b ?? "");
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

export async function sign(env, exp) {
  return `${exp}.${hex(await crypto.subtle.sign("HMAC", await key(env), enc.encode(String(exp))))}`;
}

export async function verify(env, token, now = Date.now()) {
  const [exp, mac] = String(token || "").split(".");
  if (!exp || !mac || !(Number(exp) > now)) return false;
  return same(mac, (await sign(env, exp)).split(".")[1]);
}

export function readCookie(request, name = COOKIE) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

export async function sessionCookie(env, now = Date.now()) {
  return `${COOKIE}=${await sign(env, now + SESSION_MS)}; Path=/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

export async function authed(env, request) {
  if (!env.ACCESS_CODE) return false;
  return verify(env, readCookie(request));
}

// Lockout bookkeeping, pure so it can be tested: given the row for this
// address ({n, until}) and whether the code was right, what happens.
export function judge(row, ok, now = Date.now()) {
  if (row && row.until > now) return { allowed: false, wait: row.until - now, row };
  if (ok) return { allowed: true, row: null };
  const n = (row && row.until && row.until <= now ? 0 : row?.n || 0) + 1;
  const locked = n >= MAX_FAILS;
  return { allowed: false, wait: locked ? LOCK_MS : 0, left: locked ? 0 : MAX_FAILS - n, row: { n: locked ? 0 : n, until: locked ? now + LOCK_MS : 0 } };
}
