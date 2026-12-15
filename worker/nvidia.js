// NVIDIA chat client: OpenAI-style streaming, with failover across keys and
// models until the first token arrives. After that the stream is committed.

import { readKeys, orderKeys, coolKey, benchModel, orderModels } from "./keys.js";

export const NV_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

// Parse an SSE byte stream into JSON payloads.
export async function* sseJson(body) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        yield JSON.parse(data);
      } catch {}
    }
  }
}

class Upstream extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function open(attempt, key, { messages, tools, maxTokens, signal }, withExtra) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  const timer = setTimeout(() => ctrl.abort(), attempt.firstTokenMs || 20_000);
  const body = {
    model: attempt.model,
    messages,
    stream: true,
    temperature: attempt.temperature ?? 0.6,
    max_tokens: maxTokens || 2048,
    ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
    ...(withExtra ? attempt.extra || {} : {}),
  };
  let res;
  try {
    res = await fetch(NV_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw new Upstream(signal?.aborted ? 499 : 504, signal?.aborted ? "aborted" : `no answer from ${attempt.model}`);
  }
  if (!res.ok) {
    clearTimeout(timer);
    const text = await res.text().catch(() => "");
    throw new Upstream(res.status, text.slice(0, 200) || `http ${res.status}`);
  }
  return { res, timer, ctrl, cleanup: () => signal?.removeEventListener("abort", onAbort) };
}

// Yields {type:'start'|'text'|'tool_calls'|'end', ...}.
export async function* streamChat(env, list, opts) {
  const keys = await readKeys(env);
  if (!keys.length) throw new Upstream(503, "No NVIDIA keys configured");
  let last = null;
  for (const attempt of orderModels(list)) {
    let extra = !!attempt.extra;
    for (const key of orderKeys(keys).slice(0, 3)) {
      if (opts.signal?.aborted) throw new Upstream(499, "aborted");
      let conn;
      try {
        conn = await open(attempt, key, opts, extra);
      } catch (e) {
        last = e;
        if (e.status === 499) throw e;
        if (e.status === 400 && extra) {
          // Some models refuse the extra params: retry once without them.
          extra = false;
          try {
            conn = await open(attempt, key, opts, false);
          } catch (e2) {
            last = e2;
          }
        }
        if (!conn) {
          if (e.status === 429 || e.status === 401 || e.status === 403) {
            coolKey(key);
            continue;
          }
          // 404 / 5xx / timeout: the model is the problem, not the key.
          benchModel(attempt.model);
          break;
        }
      }
      // Stream. Failover is still possible until the first token.
      const calls = [];
      let started = false;
      let finish = null;
      try {
        for await (const chunk of sseJson(conn.res.body)) {
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          const d = choice.delta || {};
          if (!started && (d.content || d.tool_calls || d.reasoning_content)) {
            started = true;
            clearTimeout(conn.timer);
            yield { type: "start", model: attempt.model };
          }
          if (d.content) yield { type: "text", text: d.content };
          for (const tc of d.tool_calls || []) {
            const slot = (calls[tc.index ?? calls.length] ||= { id: "", name: "", arguments: "" });
            if (tc.id) slot.id = tc.id;
            if (tc.function?.name) slot.name += tc.function.name;
            if (tc.function?.arguments) slot.arguments += tc.function.arguments;
          }
          if (choice.finish_reason) finish = choice.finish_reason;
        }
      } catch (e) {
        clearTimeout(conn.timer);
        conn.cleanup();
        if (started) throw new Upstream(502, `${attempt.model} stopped mid-answer`);
        if (opts.signal?.aborted) throw new Upstream(499, "aborted");
        last = new Upstream(504, `${attempt.model} timed out`);
        benchModel(attempt.model);
        break;
      }
      clearTimeout(conn.timer);
      conn.cleanup();
      if (!started) {
        last = new Upstream(502, `${attempt.model} sent nothing`);
        benchModel(attempt.model);
        break;
      }
      const done = calls.filter((c) => c && c.name);
      if (done.length) yield { type: "tool_calls", calls: done.map((c, i) => ({ ...c, id: c.id || `call_${i}` })) };
      yield { type: "end", finish, model: attempt.model };
      return;
    }
  }
  throw last || new Upstream(503, "No model answered");
}

// Collect a whole reply (used for the route decision).
export async function complete(env, list, opts) {
  let text = "";
  let model = null;
  for await (const ev of streamChat(env, list, opts)) {
    if (ev.type === "start") model = ev.model;
    if (ev.type === "text") text += ev.text;
  }
  return { text, model };
}
