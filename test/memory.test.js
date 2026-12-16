import { test } from "node:test";
import assert from "node:assert/strict";
import { tokens, nodeId, cleanNode, recall, memoryBlock, parseConsolidation, mergeNode, graphSummary } from "../worker/memory.js";

const n = (title, body, extra = {}) => ({ ...cleanNode({ title, body, ...extra }), weight: 1, used: Date.now(), ...extra });

test("same title in a different case or plural is the same node", () => {
  assert.equal(nodeId("Ludo Games"), nodeId("ludo game"));
  assert.notEqual(nodeId("Ludo"), nodeId("Cloak"));
  assert.deepEqual(tokens("The Projects I'm building"), ["project", "building"]);
});

test("cleanNode rejects empty titles and fixes kind and cluster", () => {
  assert.equal(cleanNode({ title: "  " }), null);
  const c = cleanNode({ title: "Vela Keys", kind: "weird", cluster: "game dev!!" });
  assert.equal(c.kind, "fact");
  assert.equal(c.cluster, "Game Dev");
});

test("recall finds matches, follows links one hop, and brings self notes", () => {
  const ludo = n("Ludo", "Browser game console Weston is building", { kind: "project", cluster: "Projects" });
  const vela = n("Vela Keys", "Open world browser game", { kind: "project", cluster: "Projects" });
  const pizza = n("Pizza", "Likes pepperoni", { kind: "preference", cluster: "Food" });
  const me = n("Weston", "The user", { kind: "self", cluster: "People" });
  const edges = [{ a: ludo.id, b: vela.id, rel: "hosts", weight: 2 }];
  const r = recall([ludo, vela, pizza, me], edges, "how's ludo going");
  const ids = r.map((x) => x.id);
  assert.equal(ids[0], ludo.id);
  assert.ok(ids.includes(vela.id), "linked neighbour comes along");
  assert.ok(ids.includes(me.id), "self note always comes along");
  assert.ok(!ids.includes(pizza.id));
  assert.match(memoryBlock(r), /\[n[0-9a-z]+\] Ludo \(project, Projects\)/);
  assert.equal(memoryBlock([]), "Nothing relevant in memory yet.");
});

test("parseConsolidation reads JSON in chatter and drops junk", () => {
  const p = parseConsolidation('ok here: {"memories":[{"title":"Cloak","body":"AI platform","kind":"project","cluster":"projects"},{"title":""}],"links":[{"a":"Cloak","b":"Ludo","rel":"made by same team"},{"a":"x","b":"X"}]} done');
  assert.equal(p.memories.length, 1);
  assert.equal(p.memories[0].cluster, "Projects");
  assert.deepEqual(p.links, [{ a: "Cloak", b: "Ludo", rel: "made by same team" }]);
  assert.deepEqual(parseConsolidation("nope"), { memories: [], links: [] });
});

test("mergeNode bumps weight and keeps a good body", () => {
  const a = mergeNode(null, cleanNode({ title: "Ludo", body: "A long and useful description of Ludo" }), 1);
  assert.equal(a.weight, 1);
  const b = mergeNode(a, cleanNode({ title: "Ludo", body: "short" }), 2);
  assert.equal(b.weight, 2);
  assert.equal(b.body, a.body);
});

test("graphSummary counts clusters and ranks by links", () => {
  const a = n("A", "", { cluster: "X" });
  const b = n("B", "", { cluster: "X" });
  const c = n("C", "", { cluster: "Y" });
  const g = graphSummary([a, b, c], [{ a: a.id, b: b.id, rel: "r" }, { a: a.id, b: c.id, rel: "r" }]);
  assert.deepEqual(g.counts, { nodes: 3, links: 2, clusters: 2 });
  assert.equal(g.clusters[0].name, "X");
  assert.equal(g.top[0].title, "A");
});
