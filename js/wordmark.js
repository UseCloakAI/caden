// A dot-matrix wordmark, drawn from a 5×7 bitmap font as SVG squares.
const GLYPHS = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
};

// Returns an SVG string. Every lit cell is a square; unlit cells are faint.
export function wordmark(text = "CADEN", { cell = 4, gap = 1, ghost = true } = {}) {
  const letters = [...String(text).toUpperCase()].filter((ch) => GLYPHS[ch]);
  const step = cell + gap;
  const w = letters.length * 6 * step - step;
  const h = 7 * step - gap;
  let lit = "";
  let dim = "";
  letters.forEach((ch, li) =>
    GLYPHS[ch].forEach((row, y) =>
      [...row].forEach((bit, x) => {
        const r = `<rect x="${(li * 6 + x) * step}" y="${y * step}" width="${cell}" height="${cell}"/>`;
        if (bit === "1") lit += r;
        else if (ghost) dim += r;
      }),
    ),
  );
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-label="${letters.join("")}" role="img"><g class="wm-dim">${dim}</g><g class="wm-lit">${lit}</g></svg>`;
}
