import { test } from "node:test";
import assert from "node:assert/strict";
import { SentenceStream, speakable } from "../js/sentences.js";

const feed = (text, size = 3) => {
  const s = new SentenceStream();
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
  return [...out, ...s.flush()];
};

test("streams whole sentences as they complete, in any chunk size", () => {
  const text = "It's 71 degrees in Corona. Clear skies all afternoon, with a low of 52 tonight. Bring a light jacket.";
  for (const size of [1, 3, 7, 50]) {
    assert.deepEqual(feed(text, size), ["It's 71 degrees in Corona.", "Clear skies all afternoon, with a low of 52 tonight.", "Bring a light jacket."]);
  }
});

test("does not split on decimals or common abbreviations", () => {
  const out = feed("Dr. Lee said the rate is 4.5 percent this year. That is up from last year.");
  assert.equal(out[0], "Dr. Lee said the rate is 4.5 percent this year.");
});

test("the first chunk can be short so speech starts fast", () => {
  const s = new SentenceStream();
  assert.deepEqual(s.push("Sure thing. Here's the plan for tomorrow"), ["Sure thing."]);
});

test("very long sentences break at a comma so the voice never stalls", () => {
  const long = "This is a sentence that keeps going, " + "and going ".repeat(40);
  const s = new SentenceStream();
  const out = s.push(long);
  assert.ok(out.length >= 1 && out[0].length <= 262);
});

test("speakable strips markdown and URLs and says degrees", () => {
  assert.equal(speakable("**72°F** — see https://x.com/a"), "72 degrees, see");
});
