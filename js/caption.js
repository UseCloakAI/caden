// Streaming text arrives in arbitrary chunks ("Tokyo" + "." or "To" + "kyo").
// Words are drawn as separate inline blocks, so a chunk boundary inside a word
// or before its punctuation would let the line break there. carry() holds back
// the trailing partial word until the whitespace after it arrives.
export function carry(held, text) {
  const all = held + text;
  const cut = all.search(/\S+$/);
  if (cut < 0) return { out: all, held: "" };
  return { out: all.slice(0, cut), held: all.slice(cut) };
}

// Split text into word and space tokens.
export const toks = (text) => String(text).split(/(\s+)/).filter(Boolean);
