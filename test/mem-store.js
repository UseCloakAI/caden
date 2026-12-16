// In-memory version of the Core's memory store interface, for agent tests.
export function memStore(nodes = [], edges = []) {
  const N = new Map(nodes.map((n) => [n.id, { ...n }]));
  const E = new Map(edges.map((e) => [[e.a, e.b].sort().join("|"), { ...e }]));
  return {
    N,
    E,
    graph: () => ({ nodes: [...N.values()], edges: [...E.values()] }),
    get: (id) => N.get(id) || null,
    put: (n) => N.set(n.id, { ...n }),
    link: (a, b, rel) => {
      const [x, y] = [a, b].sort();
      const k = `${x}|${y}`;
      const e = E.get(k);
      E.set(k, { a: x, b: y, rel, weight: Math.min(50, (e?.weight || 0) + 1) });
    },
    touch: (ids) => ids.forEach((id) => N.has(id) && (N.get(id).used = Date.now())),
  };
}
