import { test } from "node:test";
import assert from "node:assert/strict";
import { carry, toks } from "../js/caption.js";
import { follow } from "../js/brain.js";
import { wordmark } from "../js/wordmark.js";

test("a period that arrives in its own chunk stays on its word", () => {
  let held = "";
  const words = [];
  for (const chunk of ["It's mild in To", "kyo", ". Tomorrow", " cools off", "."]) {
    const r = carry(held, chunk);
    held = r.held;
    words.push(...toks(r.out).filter((t) => t.trim()));
  }
  words.push(...toks(held).filter((t) => t.trim()));
  assert.deepEqual(words, ["It's", "mild", "in", "Tokyo.", "Tomorrow", "cools", "off."]);
});

test("wordmark draws lit and ghost cells", () => {
  const svg = wordmark("CADEN");
  assert.match(svg, /^<svg viewBox="0 0 \d+ \d+"/);
  const lit = svg.split('class="wm-lit"')[1].match(/<rect/g).length;
  assert.ok(lit > 60 && lit < 140);
});


const body = (blocks) => new Response(blocks.map((b) => `data: ${JSON.stringify(b)}\n\n`).join("")).body;

test("follow rejoins after a drop, from the last event it saw", async () => {
  const asked = [];
  let n = 0;
  const fetcher = async (url) => {
    asked.push(new URL(url, "http://x").searchParams.get("from"));
    n++;
    if (n === 1) return new Response(body([{ seq: 0, type: "recall", nodes: [] }, { seq: 1, type: "text", text: "Hi" }]), { status: 200 });
    if (n === 2) throw new Error("offline");
    return new Response(body([{ seq: 1, type: "text", text: "Hi" }, { seq: 2, type: "text", text: " there" }, { seq: 3, type: "done" }]), { status: 200 });
  };
  const got = [];
  for await (const ev of follow("j1", { fetcher })) got.push(ev);
  assert.deepEqual(got.map((e) => e.seq), [0, 1, 2, 3], "no repeats, nothing lost");
  assert.deepEqual(asked, ["0", "2", "2"]);
});

test("follow stops on 401 with an access error", async () => {
  const got = [];
  for await (const ev of follow("j1", { fetcher: async () => new Response("{}", { status: 401 }) })) got.push(ev);
  assert.equal(got[0].code, "access");
});
