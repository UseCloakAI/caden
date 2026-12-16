// Client side of Caden's API. A prompt becomes a job on the server; the tab
// follows the job's event stream and can drop off and rejoin at any time.

export const API = (globalThis.CADEN_API || "").replace(/\/$/, "");

async function call(path, body) {
  let r;
  try {
    r = await fetch(API + path, body === undefined ? { cache: "no-store", credentials: "same-origin" } : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { error: "I can't reach the network.", status: 0 };
  }
  const j = await r.json().catch(() => ({}));
  return r.ok ? j : { ...j, error: j.error || `http ${r.status}`, status: r.status };
}

export const health = () => call("/v1/health");
export const auth = (code) => call("/v1/auth", { code });
export const logout = () => call("/v1/logout", {});
export const ask = (prompt) => call("/v1/ask", { prompt, context: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } });
export const state = () => call("/v1/state");
export const brain = () => call("/v1/brain");
export const node = (id) => call("/v1/node?id=" + encodeURIComponent(id));
export const seen = (id) => call("/v1/seen", { id });
export const fresh = () => call("/v1/new", {});
export const forget = (id) => call("/v1/forget", { id });
export const cancel = (id) => call("/v1/cancel", { id });

// Parse an SSE body into {event, data} blocks. Exported for tests.
export async function* sse(body) {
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
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        yield { event, data: JSON.parse(data) };
      } catch {}
    }
  }
}

// Follow a job: replay from `from`, then live. Reconnects (from the last seq
// it saw) if the connection drops, until the job ends or `signal` aborts.
export async function* follow(job, { from = 0, signal, fetcher = fetch } = {}) {
  let next = from;
  let tries = 0;
  while (!signal?.aborted && tries < 12) {
    let res = null;
    try {
      res = await fetcher(`${API}/v1/events?job=${encodeURIComponent(job)}&from=${next}`, { cache: "no-store", credentials: "same-origin", signal });
    } catch {
      if (signal?.aborted) return;
    }
    if (res?.status === 401) {
      yield { type: "error", code: "access", message: "I need the access code first." };
      return;
    }
    if (res?.status === 404) return;
    if (res?.ok) {
      tries = 0;
      try {
        for await (const { event, data } of sse(res.body)) {
          if (event === "end") return;
          if (typeof data.seq === "number") {
            if (data.seq < next) continue;
            next = data.seq + 1;
          }
          yield data;
          if (data.type === "done" || data.type === "error") return;
        }
      } catch {
        if (signal?.aborted) return;
      }
    }
    // dropped: back off and rejoin where we left off
    await new Promise((r) => setTimeout(r, Math.min(8000, 400 * 2 ** tries++)));
  }
}
