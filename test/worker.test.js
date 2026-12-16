import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { Core } from "../worker/index.js";
import { fakeCtx } from "./fake-storage.js";

function makeEnv(extra = {}) {
  const core = new Core(fakeCtx(), { ACCESS_CODE: "1234", ...extra });
  return { ACCESS_CODE: "1234", SESSION_SECRET: "x", ASSETS: { fetch: () => new Response("site") }, CORE: { idFromName: (n) => n, get: () => ({ fetch: (u, i) => core.fetch(new Request(u, i)) }) }, ...extra };
}
const call = (env, path, init = {}) => worker.fetch(new Request("https://caden.test" + path, init), env, {});

test("closed without an access code, gated with one", async () => {
  const open = await call(makeEnv({ ACCESS_CODE: "" }), "/v1/state");
  assert.equal(open.status, 503);
  const env = makeEnv();
  assert.deepEqual(await (await call(env, "/v1/health")).json(), { ok: true, gated: true, ready: true, authed: false });
  assert.equal((await call(env, "/v1/state")).status, 401);
  assert.equal(await (await call(env, "/")).text(), "site", "the site itself loads so the gate can show");
});

test("the right code sets a session cookie that opens the API", async () => {
  const env = makeEnv();
  const bad = await call(env, "/v1/auth", { method: "POST", body: JSON.stringify({ code: "9999" }), headers: { "cf-connecting-ip": "9.9.9.9" } });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get("set-cookie"), null);
  const good = await call(env, "/v1/auth", { method: "POST", body: JSON.stringify({ code: "1234" }) });
  const cookie = good.headers.get("set-cookie").split(";")[0];
  const st = await call(env, "/v1/state", { headers: { cookie } });
  assert.equal(st.status, 200);
  assert.ok(Array.isArray((await st.json()).jobs));
  const foreign = await call(env, "/v1/new", { method: "POST", body: "{}", headers: { cookie, origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
});

test("without SESSION_SECRET the Core makes and keeps its own cookie key", async () => {
  const env = makeEnv({ SESSION_SECRET: "" });
  const r = await call(env, "/v1/auth", { method: "POST", body: JSON.stringify({ code: "1234" }) });
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  assert.equal((await call(env, "/v1/state", { headers: { cookie } })).status, 200);
  const derived = `caden_s=${Date.now() + 1e6}.00`;
  assert.equal((await call(env, "/v1/state", { headers: { cookie: derived } })).status, 401);
  const other = makeEnv({ SESSION_SECRET: "" });
  assert.equal((await call(other, "/v1/state", { headers: { cookie } })).status, 401, "another Core's key doesn't fit");
});
