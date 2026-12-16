import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, verify, same, judge, readCookie, sessionCookie, MAX_FAILS, LOCK_MS } from "../worker/auth.js";

const env = { ACCESS_CODE: "1234", SESSION_SECRET: "s3cret" };

test("a signed session verifies, a tampered or expired one doesn't", async () => {
  const now = Date.now();
  const tok = await sign(env, now + 60_000);
  assert.ok(await verify(env, tok, now));
  assert.ok(!(await verify(env, tok.slice(0, -1) + (tok.endsWith("0") ? "1" : "0"), now)));
  assert.ok(!(await verify(env, tok, now + 120_000)), "expired");
  assert.ok(!(await verify({ ...env, SESSION_SECRET: "other" }, tok, now)), "other key");
  assert.ok(!(await verify(env, "", now)));
});

test("cookie is HttpOnly, Secure, SameSite=Strict and readable back", async () => {
  const c = await sessionCookie(env);
  assert.match(c, /HttpOnly; Secure; SameSite=Strict/);
  const req = new Request("https://x/", { headers: { cookie: `a=1; ${c.split(";")[0]}; b=2` } });
  assert.ok(await verify(env, readCookie(req)));
});

test("same() compares exactly", () => {
  assert.ok(same("1234", "1234"));
  assert.ok(!same("1234", "12345"));
  assert.ok(!same("1234", "1235"));
});

test("lockout after repeated wrong codes, then it clears", () => {
  let row = null;
  const t = 1_000_000;
  for (let i = 1; i < MAX_FAILS; i++) {
    const r = judge(row, false, t);
    assert.equal(r.allowed, false);
    assert.equal(r.left, MAX_FAILS - i);
    row = r.row;
  }
  const locked = judge(row, false, t);
  assert.equal(locked.wait, LOCK_MS);
  row = locked.row;
  assert.equal(judge(row, true, t + 1000).allowed, false, "right code is refused while locked");
  assert.equal(judge(row, true, t + LOCK_MS + 1).allowed, true);
});
