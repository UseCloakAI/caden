import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// Every named import in the client must exist in the module it comes from;
// a missing one stops the whole page in the browser.
test("client imports all resolve to real exports", async () => {
  for (const f of readdirSync(new URL("../js/", import.meta.url)).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(new URL(`../js/${f}`, import.meta.url), "utf8");
    for (const m of src.matchAll(/^import \{([^}]+)\} from "\.\/([\w-]+\.js)";/gm)) {
      const names = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      const dep = readFileSync(new URL(`../js/${m[2]}`, import.meta.url), "utf8");
      for (const n of names) assert.match(dep, new RegExp(`export (const|function\\*?|async function\\*?|class|let) ${n}\\b`), `${f} imports ${n} from ${m[2]}`);
    }
  }
});
