// Client side of a turn: POST /v1/turn and read brain events as they stream.

export const API = (globalThis.CADEN_API || "").replace(/\/$/, "");

export function accessCode() {
  try {
    return localStorage.getItem("caden.code") || "";
  } catch {
    return "";
  }
}

export async function health() {
  const r = await fetch(API + "/v1/health", { cache: "no-store" });
  return r.ok ? r.json() : { ok: false };
}

// Parse `data: {...}` lines from an SSE body. Exported for tests.
export async function* events(body) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          yield JSON.parse(line.slice(5));
        } catch {}
      }
    }
  }
}

export async function* turn(messages, { signal } = {}) {
  let res;
  try {
    res = await fetch(API + "/v1/turn", {
      method: "POST",
      headers: { "content-type": "application/json", "x-caden-code": accessCode() },
      body: JSON.stringify({ messages, context: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) return;
    yield { type: "error", message: "I can't reach the network." };
    return;
  }
  if (res.status === 401) {
    yield { type: "error", code: "access", message: "I need the access code first." };
    return;
  }
  if (!res.ok) {
    yield { type: "error", message: res.status === 429 ? "Give me a second, that was a lot at once." : "I can't reach my brain right now." };
    return;
  }
  try {
    yield* events(res.body);
  } catch (e) {
    if (!signal?.aborted) yield { type: "error", message: "The connection dropped." };
  }
}
