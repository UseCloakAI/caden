// NVIDIA key ring. Keys come from KV (PROVIDER_KEYS, JSON {"nvidia": [...]})
// or the NVIDIA_KEYS secret (comma-separated). Round-robin, with a short
// cooldown for a key that gets rate-limited or refused. Per isolate, in memory.

const cooldown = new Map(); // key -> until (ms)
const benched = new Map(); // model -> until (ms)
let turn = 0;
let cache = null;

export async function readKeys(env) {
  if (cache && Date.now() - cache.at < 60_000) return cache.keys;
  let keys = [];
  try {
    const raw = env.PROVIDER_KEYS ? await env.PROVIDER_KEYS.get("keys") : null;
    if (raw) keys = JSON.parse(raw).nvidia || [];
  } catch {}
  if (!keys.length && env.NVIDIA_KEYS) keys = String(env.NVIDIA_KEYS).split(",").map((k) => k.trim()).filter(Boolean);
  cache = { at: Date.now(), keys };
  return keys;
}

// Healthy keys first, starting at a rotating offset; cooled keys last.
export function orderKeys(keys, now = Date.now()) {
  if (!keys.length) return [];
  const start = turn++ % keys.length;
  const ring = keys.slice(start).concat(keys.slice(0, start));
  return [...ring.filter((k) => !(cooldown.get(k) > now)), ...ring.filter((k) => cooldown.get(k) > now)];
}

export function coolKey(key, ms = 30_000) {
  cooldown.set(key, Date.now() + ms);
}

export function benchModel(model, ms = 10 * 60_000) {
  benched.set(model, Date.now() + ms);
}

// Lineup order, benched models moved to the back (still tried as a last resort).
export function orderModels(list, now = Date.now()) {
  return [...list.filter((m) => !(benched.get(m.model) > now)), ...list.filter((m) => benched.get(m.model) > now)];
}

export function _reset() {
  cooldown.clear();
  benched.clear();
  turn = 0;
  cache = null;
}
