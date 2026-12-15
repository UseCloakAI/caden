// Visual answers: the scene schema, shared by the brain (worker) and the
// screen (browser). The model calls the `show` tool with a scene; this module
// checks and cleans it. Nothing here picks what to show: the model decides
// whether a visual helps, which kind, and what goes in it.

export const KINDS = ["weather", "stat", "list", "table", "chart", "timeline", "compare", "custom"];
export const LAYOUTS = ["center", "side"];

const MAX_TEXT = 280;
const MAX_ITEMS = 12;
const MAX_ROWS = 14;
const MAX_POINTS = 120;
const MAX_SVG = 40_000;

const str = (v, n = MAX_TEXT) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim().slice(0, n));
const num = (v) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[, ]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

// Weather conditions map to Caden's own drawn icons.
export const CONDITIONS = ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "storm", "snow", "wind", "night"];
export function condition(v) {
  const s = str(v, 40).toLowerCase();
  if (CONDITIONS.includes(s)) return s;
  if (/thunder|storm/.test(s)) return "storm";
  if (/snow|sleet|ice/.test(s)) return "snow";
  if (/drizzle/.test(s)) return "drizzle";
  if (/rain|shower/.test(s)) return "rain";
  if (/fog|mist|haze/.test(s)) return "fog";
  if (/partly|few|scattered|mostly sunny/.test(s)) return "partly";
  if (/cloud|overcast/.test(s)) return "cloudy";
  if (/wind/.test(s)) return "wind";
  if (/night|moon/.test(s)) return "night";
  return "clear";
}

// Strip anything active from a model-made SVG. It is also rendered inside a
// sandboxed iframe with no scripts, so this is the second fence, not the only one.
export function cleanSvg(svg) {
  let s = String(svg || "").slice(0, MAX_SVG);
  const start = s.search(/<svg[\s>]/i);
  const end = s.toLowerCase().lastIndexOf("</svg>");
  if (start < 0 || end < start) return "";
  s = s.slice(start, end + 6);
  s = s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|foreignObject|iframe|object|embed|image|use|a)\b[\s\S]*?(<\/\1\s*>|\/>)/gi, "")
    .replace(/<(script|foreignObject|iframe|object|embed|image|use|a)\b[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/url\(\s*['"]?\s*(?!#)[^)]*\)/gi, "none")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/javascript:/gi, "");
  return s;
}

function cues(v) {
  return arr(v, 6)
    .map((c) => (typeof c === "string" ? { text: str(c, 90) } : { text: str(c?.text, 90), at: num(c?.at) }))
    .filter((c) => c.text);
}

const CLEAN = {
  weather(s) {
    const now = s.now || {};
    return {
      place: str(s.place, 60),
      unit: str(s.unit || now.unit || "°", 3),
      now: { temp: num(now.temp ?? s.temp), condition: condition(now.condition ?? s.condition), label: str(now.label ?? now.condition ?? s.condition, 40) },
      high: num(s.high),
      low: num(s.low),
      hours: arr(s.hours, 12).map((h) => ({ t: str(h?.t ?? h?.time, 8), temp: num(h?.temp), condition: condition(h?.condition) })).filter((h) => h.temp != null),
      days: arr(s.days, 7).map((d) => ({ d: str(d?.d ?? d?.day, 10), hi: num(d?.hi ?? d?.high), lo: num(d?.lo ?? d?.low), condition: condition(d?.condition) })).filter((d) => d.d),
    };
  },
  stat(s) {
    return { value: str(s.value, 24), label: str(s.label, 80), delta: str(s.delta, 24), trend: ["up", "down", "flat"].includes(s.trend) ? s.trend : "", sub: str(s.sub, 140) };
  },
  list(s) {
    return { ordered: !!s.ordered, items: arr(s.items, MAX_ITEMS).map((i) => (typeof i === "string" ? { title: str(i, 120) } : { title: str(i?.title, 120), detail: str(i?.detail, 200), meta: str(i?.meta, 40) })).filter((i) => i.title) };
  },
  table(s) {
    const columns = arr(s.columns, 6).map((c) => str(c, 40));
    const rows = arr(s.rows, MAX_ROWS).map((r) => arr(r, columns.length || 6).map((c) => str(c, 80)));
    return { columns, rows: rows.filter((r) => r.some(Boolean)) };
  },
  chart(s) {
    const type = ["line", "bar", "area"].includes(s.type) ? s.type : "line";
    const series = arr(s.series, 4)
      .map((se) => ({
        name: str(se?.name, 40),
        points: arr(se?.points, MAX_POINTS)
          .map((p) => (Array.isArray(p) ? { x: str(p[0], 24), y: num(p[1]) } : { x: str(p?.x, 24), y: num(p?.y) }))
          .filter((p) => p.y != null),
      }))
      .filter((se) => se.points.length);
    return { type, unit: str(s.unit, 12), series };
  },
  timeline(s) {
    return { events: arr(s.events, MAX_ITEMS).map((e) => ({ when: str(e?.when, 40), title: str(e?.title, 120), detail: str(e?.detail, 200) })).filter((e) => e.title) };
  },
  compare(s) {
    return {
      items: arr(s.items, 4)
        .map((i) => ({ name: str(i?.name, 50), verdict: str(i?.verdict, 60), points: arr(i?.points, 6).map((p) => str(p, 120)).filter(Boolean) }))
        .filter((i) => i.name),
    };
  },
  custom(s) {
    return { svg: cleanSvg(s.svg), alt: str(s.alt, 200) };
  },
};

// Returns { ok: true, scene } or { ok: false, error }.
export function validateScene(input) {
  if (!input || typeof input !== "object") return { ok: false, error: "scene must be an object" };
  const kind = String(input.kind || "").toLowerCase();
  if (!KINDS.includes(kind)) return { ok: false, error: `unknown kind "${kind}"; use one of ${KINDS.join(", ")}` };
  const body = CLEAN[kind](input.data && typeof input.data === "object" ? { ...input, ...input.data } : input);
  const empty = {
    weather: () => body.now.temp == null && !body.days.length,
    stat: () => !body.value,
    list: () => !body.items.length,
    table: () => !body.columns.length || !body.rows.length,
    chart: () => !body.series.length,
    timeline: () => !body.events.length,
    compare: () => body.items.length < 2,
    custom: () => !body.svg,
  }[kind]();
  if (empty) return { ok: false, error: `the ${kind} scene has nothing to show` };
  const layout = LAYOUTS.includes(input.layout) ? input.layout : kind === "weather" || kind === "stat" ? "side" : "center";
  return { ok: true, scene: { kind, layout, title: str(input.title, 90), caption: str(input.caption, 160), cues: cues(input.cues), ...body } };
}

// JSON Schema for the `show` tool, given to the model.
export const SHOW_TOOL = {
  type: "function",
  function: {
    name: "show",
    description:
      "Put a visual on Caden's screen while you speak. Use it only when seeing something helps more than hearing it: numbers to compare, a forecast, steps, a timeline, a trend, a table. Most replies need no visual. " +
      "Pick the kind that fits the content. If none of the templates fits, use kind 'custom' and draw your own clean SVG (viewBox, no scripts, no images, no external links; use currentColor and the CSS vars --ion and --text-2). " +
      "layout 'side' is a small card beside the conversation; 'center' takes the stage. cues are up to 6 short side notes that appear as you say them.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: KINDS },
        layout: { type: "string", enum: LAYOUTS },
        title: { type: "string" },
        caption: { type: "string" },
        cues: { type: "array", items: { type: "string" } },
        data: {
          type: "object",
          description:
            "weather: {place, unit, now:{temp, condition}, high, low, hours:[{t, temp, condition}], days:[{d, hi, lo, condition}]}. " +
            "stat: {value, label, delta, trend:'up'|'down'|'flat', sub}. list: {ordered, items:[{title, detail, meta}]}. " +
            "table: {columns:[...], rows:[[...]]}. chart: {type:'line'|'bar'|'area', unit, series:[{name, points:[{x, y}]}]}. " +
            "timeline: {events:[{when, title, detail}]}. compare: {items:[{name, verdict, points:[...]}]} (2 to 4 items). custom: {svg, alt}.",
        },
      },
      required: ["kind", "data"],
    },
  },
};
