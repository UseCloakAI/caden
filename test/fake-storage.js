// A stand-in for a Durable Object's ctx.storage on node:sqlite, so the Core's
// SQL runs for real in tests.
import { DatabaseSync } from "node:sqlite";

export function fakeCtx() {
  const db = new DatabaseSync(":memory:");
  let alarm = null;
  const sql = {
    exec(query, ...args) {
      const rows = db.prepare(query).all(...args.map((a) => (typeof a === "boolean" ? Number(a) : a ?? null))).map((r) => ({ ...r }));
      return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
    },
  };
  return {
    storage: {
      sql,
      getAlarm: async () => alarm,
      setAlarm: async (t) => (alarm = t),
      deleteAlarm: async () => (alarm = null),
    },
    get alarm() {
      return alarm;
    },
    db,
  };
}

// Read a text/event-stream Response into parsed events (stops at "event: end").
export async function readSse(res) {
  const out = [];
  const reader = res.body.getReader();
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
      if (block.startsWith("event: end")) return out;
      const data = block.split("\n").find((l) => l.startsWith("data: "));
      if (data) out.push(JSON.parse(data.slice(6)));
    }
  }
  return out;
}
