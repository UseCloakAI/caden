// Caden's memory brain: pure logic over nodes and links. Storage lives in the
// Core Durable Object (core.js); everything here is plain data in, data out,
// so it can be tested without a Worker.
//
// A node is one thing Caden knows: {id, title, body, kind, cluster, weight, used}.
// A link joins two nodes with a short relation: {a, b, rel, weight}.
// Clusters are broad areas of life ("Projects", "People", "School") that the
// model picks itself when it files a memory; the screen draws each as a world.

export const KINDS = ["fact", "person", "project", "preference", "event", "place", "idea", "self"];
export const MAX_BODY = 600;

const STOP = new Set(
  "a an the and or but if then so of to in on at for from by with about as is are was were be been being it its this that these those i me my you your we our they them their he she his her what which who whom when where why how do does did can could should would will just not no yes up down out over under again more most some any all each other than too very s t don now get got like want need please tell show".split(
    " ",
  ),
);

const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function tokens(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

// Same title, different spelling or case → same node.
export function titleKey(title) {
  return tokens(title).join(" ") || clean(title, 80).toLowerCase();
}

export function nodeId(title) {
  const k = titleKey(title);
  let h = 2166136261;
  for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619);
  return "n" + (h >>> 0).toString(36);
}

export function cleanCluster(c) {
  const s = clean(c, 32).replace(/[^\p{L}\p{N} &'-]/gu, "");
  if (!s) return "General";
  return s
    .split(" ")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export function cleanNode(n) {
  const title = clean(n?.title, 80);
  if (!title) return null;
  const kind = KINDS.includes(n?.kind) ? n.kind : "fact";
  return { id: nodeId(title), title, body: clean(n?.body, MAX_BODY), kind, cluster: cleanCluster(n?.cluster) };
}

// Score every node against a query. Title words count most, then body words;
// recent use and weight break ties. Returns [{node, score}] best first.
export function score(nodes, query, now = Date.now()) {
  const q = tokens(query);
  if (!q.length) return [];
  const qs = new Set(q);
  const out = [];
  for (const n of nodes) {
    const tt = tokens(n.title);
    const bt = tokens(n.body);
    let s = 0;
    for (const w of tt) if (qs.has(w)) s += 3;
    for (const w of new Set(bt)) if (qs.has(w)) s += 1;
    // Prefix matches ("weather" ~ "weath") help short or partial queries.
    if (!s) for (const w of tt) for (const x of qs) if (x.length > 3 && (w.startsWith(x) || x.startsWith(w))) s += 1;
    if (!s) continue;
    const ageDays = Math.max(0, (now - (n.used || n.updated || now)) / 86_400_000);
    s *= 1 + Math.min(1, (n.weight || 1) / 8) * 0.5;
    s *= 1 / (1 + ageDays / 60);
    out.push({ node: n, score: s });
  }
  return out.sort((a, b) => b.score - a.score);
}

// Recall: the best matches plus their direct neighbours (one hop along links).
// `self` nodes (what Caden knows about its user) always come along.
export function recall(nodes, edges, query, { k = 8, hops = 1, now } = {}) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const hits = score(nodes, query, now).slice(0, k);
  const picked = new Map(hits.map((h) => [h.node.id, { ...h.node, why: "match" }]));
  if (hops > 0) {
    const adj = new Map();
    for (const e of edges) {
      (adj.get(e.a) || adj.set(e.a, []).get(e.a)).push(e);
      (adj.get(e.b) || adj.set(e.b, []).get(e.b)).push(e);
    }
    for (const h of hits.slice(0, 4)) {
      const near = (adj.get(h.node.id) || []).sort((x, y) => (y.weight || 1) - (x.weight || 1)).slice(0, 3);
      for (const e of near) {
        const other = byId.get(e.a === h.node.id ? e.b : e.a);
        if (other && !picked.has(other.id)) picked.set(other.id, { ...other, why: `${e.rel} ${h.node.title}` });
      }
    }
  }
  for (const n of nodes) if (n.kind === "self" && !picked.has(n.id) && picked.size < k + 6) picked.set(n.id, { ...n, why: "about you" });
  return [...picked.values()];
}

// The memory block that goes into the system prompt.
export function memoryBlock(recalled) {
  if (!recalled.length) return "Nothing relevant in memory yet.";
  return recalled
    .map((n) => `- [${n.id}] ${n.title} (${n.kind}, ${n.cluster})${n.body ? `: ${n.body}` : ""}${n.why && n.why !== "match" ? ` (${n.why})` : ""}`)
    .join("\n");
}

// After a turn, the quick model writes what's worth keeping as JSON.
// Accepts {"memories":[...], "links":[...]} anywhere in the text.
export function parseConsolidation(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return { memories: [], links: [] };
  let j;
  try {
    j = JSON.parse(m[0]);
  } catch {
    return { memories: [], links: [] };
  }
  const memories = (Array.isArray(j.memories) ? j.memories : []).slice(0, 8).map(cleanNode).filter(Boolean);
  const links = (Array.isArray(j.links) ? j.links : [])
    .slice(0, 12)
    .map((l) => ({ a: clean(l?.a, 80), b: clean(l?.b, 80), rel: clean(l?.rel, 40) || "relates to" }))
    .filter((l) => l.a && l.b && titleKey(l.a) !== titleKey(l.b));
  return { memories, links };
}

// Merge an incoming node into an existing one (same id): keep the longer,
// newer body, bump weight. Returns the row to write.
export function mergeNode(existing, incoming, now = Date.now()) {
  if (!existing) return { ...incoming, weight: 1, created: now, updated: now, used: now };
  const body = incoming.body && incoming.body !== existing.body ? (incoming.body.length >= existing.body.length * 0.6 ? incoming.body : existing.body) : existing.body;
  return {
    ...existing,
    title: incoming.title || existing.title,
    body,
    kind: incoming.kind !== "fact" ? incoming.kind : existing.kind,
    cluster: incoming.cluster !== "General" ? incoming.cluster : existing.cluster,
    weight: Math.min(50, (existing.weight || 1) + 1),
    updated: now,
    used: now,
  };
}

// The graph the screen draws: clusters with counts, nodes, links.
export function graphSummary(nodes, edges) {
  const clusters = new Map();
  for (const n of nodes) {
    const c = clusters.get(n.cluster) || { name: n.cluster, count: 0, weight: 0 };
    c.count++;
    c.weight += n.weight || 1;
    clusters.set(n.cluster, c);
  }
  const degree = new Map();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) || 0) + 1);
    degree.set(e.b, (degree.get(e.b) || 0) + 1);
  }
  const top = nodes
    .map((n) => ({ id: n.id, title: n.title, cluster: n.cluster, links: degree.get(n.id) || 0 }))
    .sort((a, b) => b.links - a.links || a.title.localeCompare(b.title))
    .slice(0, 6);
  return {
    counts: { nodes: nodes.length, links: edges.length, clusters: clusters.size },
    clusters: [...clusters.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    top,
    nodes: nodes.map((n) => ({ id: n.id, title: n.title, cluster: n.cluster, kind: n.kind, weight: n.weight || 1, used: n.used || 0 })),
    edges: edges.map((e) => ({ a: e.a, b: e.b, rel: e.rel })),
  };
}
