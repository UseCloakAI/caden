// Turns streamed reply text into speakable chunks as soon as each is complete,
// so the voice starts on the first sentence instead of waiting for the reply.

const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|approx|No|U\.S|a\.m|p\.m)\.$/i;

export class SentenceStream {
  constructor({ min = 24, max = 260 } = {}) {
    this.buf = "";
    this.min = min;
    this.max = max;
    this.count = 0;
  }
  // Feed text; returns the chunks that are now complete.
  push(text) {
    this.buf += text;
    const out = [];
    for (;;) {
      const cut = this.findCut();
      if (cut < 0) break;
      const piece = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (piece) out.push(piece);
    }
    this.count += out.length;
    return out;
  }
  // Whatever is left at the end of the reply.
  flush() {
    const piece = this.buf.trim();
    this.buf = "";
    if (piece) this.count++;
    return piece ? [piece] : [];
  }
  findCut() {
    const b = this.buf;
    // The first chunk can be short, so the voice starts sooner.
    const min = this.count === 0 ? 8 : this.min;
    const re = /([.!?]+)["')\]]*(\s+)|(\n+)/g;
    let m;
    while ((m = re.exec(b))) {
      const end = m.index + m[0].length;
      const before = b.slice(0, m.index + (m[1] ? m[1].length : 0));
      if (m[1] === "." && (ABBR.test(before) || /\d\.$/.test(before) && /^\d/.test(b.slice(end)))) continue;
      if (before.trim().length >= min || m[3]) return end;
    }
    // A very long sentence: break at a comma or space so speech never stalls.
    if (b.length > this.max) {
      const soft = Math.max(b.lastIndexOf(", ", this.max), b.lastIndexOf("; ", this.max));
      const at = soft > this.min ? soft + 2 : b.lastIndexOf(" ", this.max);
      return at > 0 ? at : this.max;
    }
    return -1;
  }
}

// Make text sound right when spoken (no markdown symbols, no raw URLs).
export function speakable(text) {
  return String(text)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#`>|]+/g, "")
    .replace(/\s*[–—]\s*/g, ", ")
    .replace(/°F\b/g, " degrees")
    .replace(/°C\b/g, " degrees Celsius")
    .replace(/°/g, " degrees")
    .replace(/\s+/g, " ")
    .trim();
}
