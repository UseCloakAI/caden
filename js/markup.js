// Some models (MiniMax, Qwen, Hermes-style) write their tool calls into the
// reply text instead of the structured tool_calls field, and some leak their
// thinking. None of that may ever reach the caption, the voice or the log.
//
// - TextGuard sits on a streamed reply: it passes plain text through and holds
//   everything from the first sign of markup, so nothing raw is ever shown.
// - parseInlineCalls() turns the held markup back into real tool calls.
// - stripMarkup() cleans a finished reply (used by the screen for old replies).
// Shared by the worker and the page.

// Things that start markup. Matched case-insensitively.
const STARTS = [
  "<tool_call", "</tool_call", "<tool_calls", "<invoke", "<function=", "<function_call", "<|tool", "<｜tool", "<|im_start", "<|python_tag",
  "[tool_calls]", "[tool_call", "<minimax", "]<]minimax", "minimax[>[", "minimax:tool_call", "<think", "<parameter",
];
const LONGEST = Math.max(...STARTS.map((s) => s.length));
const START_RE = new RegExp(STARTS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");

// Index of the first markup start in s, or -1.
export function markupAt(s) {
  const m = START_RE.exec(s);
  return m ? m.index : -1;
}

// Length of a tail of s that could still grow into a markup start.
function partialTail(s) {
  const low = s.slice(-LONGEST).toLowerCase();
  for (let n = Math.min(low.length, LONGEST - 1); n > 0; n--) {
    const tail = low.slice(-n);
    if (STARTS.some((st) => st.startsWith(tail))) return n;
  }
  return 0;
}

export class TextGuard {
  constructor() {
    this.pending = ""; // text not yet released (a possible markup start)
    this.held = ""; // markup, never released
    this.tripped = false;
  }
  // Feed streamed text; returns the part that is safe to show now.
  push(text) {
    if (!text) return "";
    if (this.tripped) {
      this.held += text;
      return this.resume();
    }
    const s = this.pending + text;
    const at = markupAt(s);
    if (at >= 0) {
      this.tripped = true;
      this.held = s.slice(at);
      this.pending = "";
      return s.slice(0, at) + this.resume();
    }
    const keep = partialTail(s);
    this.pending = s.slice(s.length - keep);
    return s.slice(0, s.length - keep);
  }
  // A closed <think>…</think> block is dropped and plain text flows again.
  resume() {
    const m = /^<think\b[\s\S]*?<\/think>\s*/i.exec(this.held);
    if (!m) return "";
    const rest = this.held.slice(m[0].length);
    this.held = "";
    this.tripped = false;
    return this.push(rest);
  }
  // End of stream: the last safe text, and any markup that was held.
  finish() {
    const out = this.tripped ? "" : this.pending;
    this.pending = "";
    return { text: out, markup: this.held };
  }
}

// Strip the noise some providers wrap around special tokens, e.g. MiniMax's
// "]<]minimax[>[" or "<minimax:tool_call>".
function denoise(s) {
  return String(s)
    .replace(/[\]\[<]*minimax[\]\[>:]*(?:tool_call)?>?/gi, "")
    .replace(/<\|[^|>]*\|>/g, "")
    .replace(/<｜[^｜>]*｜>/g, "");
}

function coerce(raw, schema) {
  let v = String(raw).trim();
  const type = schema?.type;
  if (type && type !== "string") {
    try {
      return JSON.parse(v);
    } catch {
      if (type === "integer" || type === "number") return Number(v);
      if (type === "array") return v.split(/\s*[,\n]\s*/).filter(Boolean);
      return v;
    }
  }
  // Strings: drop one layer of wrapping quotes only if the whole value is quoted.
  if (/^"[^"]*"$/.test(v) && !/"\s+\w+\s+"/.test(v)) v = v.slice(1, -1);
  return v;
}

function objectArgs(text) {
  const i = text.indexOf("{");
  const j = text.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
}

// Parse tool calls out of markup. `tools` is the OpenAI-style tool list, so
// bare <query>…</query> tags can be matched to real parameter names.
export function parseInlineCalls(markup, tools = []) {
  const byName = new Map(tools.map((t) => [t.function?.name, t.function?.parameters?.properties || {}]));
  const text = denoise(markup);
  const calls = [];
  const add = (name, args) => {
    name = String(name || "").trim();
    if (!byName.has(name) || !args || typeof args !== "object") return;
    calls.push({ id: `inline_${calls.length}`, name, arguments: JSON.stringify(args) });
  };
  const paramsFrom = (name, body) => {
    const props = byName.get(name) || {};
    const json = objectArgs(body.replace(/^[^{<]*/, ""));
    if (json && Object.keys(json).every((k) => k in props || k === "arguments" || k === "parameters")) return json.arguments || json.parameters || json;
    const args = {};
    // <parameter name="query">…</parameter> and <parameter=query>…</parameter>
    for (const m of body.matchAll(/<parameter(?:\s+name\s*=\s*["']?|=)([\w-]+)["']?\s*>([\s\S]*?)<\/parameter>/gi)) args[m[1]] = coerce(m[2], props[m[1]]);
    // <query>…</query>, for any real parameter of this tool
    for (const key of Object.keys(props)) {
      if (key in args) continue;
      const m = new RegExp(`<${key}>([\\s\\S]*?)</${key}>`, "i").exec(body);
      if (m) args[key] = coerce(m[1], props[key]);
    }
    return args;
  };

  // MiniMax / Anthropic-style: invoke name="tool" … /invoke
  const invokes = [...text.matchAll(/invoke\s+name\s*=\s*["']?([\w.-]+)["']?\s*>?/gi)];
  invokes.forEach((m, i) => {
    const end = i + 1 < invokes.length ? invokes[i + 1].index : text.length;
    const body = text.slice(m.index + m[0].length, end).split(/<\/invoke>|\/invoke/i)[0];
    add(m[1], paramsFrom(m[1], body));
  });
  if (calls.length) return calls;

  // Qwen3-coder style: <function=tool> … </function>
  for (const m of text.matchAll(/<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/gi)) add(m[1], paramsFrom(m[1], m[2]));
  if (calls.length) return calls;

  // Hermes / Qwen style: <tool_call>{"name":…,"arguments":{…}}</tool_call>, or a bare JSON list
  for (const m of text.matchAll(/<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/gi)) {
    const o = objectArgs(m[1]);
    if (o?.name) add(o.name, typeof o.arguments === "string" ? objectArgs(o.arguments) || {} : o.arguments || o.parameters || {});
  }
  if (calls.length) return calls;
  const list = /\[\s*\{[\s\S]*\}\s*\]/.exec(text);
  if (list) {
    try {
      for (const o of JSON.parse(list[0])) if (o?.name) add(o.name, o.arguments || o.parameters || {});
    } catch {}
  }
  return calls;
}

// A finished reply, safe to show: thinking dropped, markup cut off.
export function stripMarkup(s) {
  let t = String(s ?? "").replace(/<think\b[\s\S]*?<\/think>\s*/gi, "");
  const at = markupAt(t);
  if (at >= 0) t = t.slice(0, at);
  return t.trimEnd();
}
