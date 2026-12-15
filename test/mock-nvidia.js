// A fake NVIDIA API for tests: scripted SSE replies per model.
export function sse(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`));
      c.enqueue(enc.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
}
export const text = (t) => ({ choices: [{ delta: { content: t } }] });
export const call = (name, args, id = "c1", index = 0) => ({ choices: [{ delta: { tool_calls: [{ index, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
export const stop = (reason = "stop") => ({ choices: [{ delta: {}, finish_reason: reason }] });

// script: (body, key, n) => Response-like or {status} or array of chunks
export function install(script) {
  const log = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    const key = (init.headers?.authorization || "").replace("Bearer ", "");
    log.push({ url: String(url), model: body.model, key, body });
    const out = await script(body, key, log.length, init);
    if (out instanceof Response) return out;
    if (out && out.status) return new Response(out.text || "nope", { status: out.status });
    return new Response(sse(out), { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { log, restore: () => (globalThis.fetch = orig) };
}
