// Caden's two tiers, all on NVIDIA's API (no daily cap; ~40 requests a minute
// per model per key, and keys rotate). Picked for intelligence first.
//
// - route: the fastest model reads the ask and decides quick vs heavy, and
//   writes the spoken lead-in while the heavy model works.
// - quick: small talk, simple lookups, short answers.
// - heavy: research, planning, reasoning, anything multi-step.
//
// Each lineup is tried in order. A model that 404s or misses its first-token
// deadline is benched for 10 minutes so the next turn skips straight past it.
// Kimi K2.6 leads heavy on benchmarks, but Blinks' Nov 14 probe saw it 404 on
// this key ring, so Ultra with thinking on stands right behind it.
// Override any lineup with env QUICK_MODELS / HEAVY_MODELS (comma-separated ids).

const NT = { chat_template_kwargs: { enable_thinking: false } };
const THINK = { chat_template_kwargs: { enable_thinking: true } };

export const MODELS = {
  BOLT: { model: "nvidia/nemotron-3.5-bolt-e4b", firstTokenMs: 6_000 },
  LIGHTNING: { model: "nvidia/nemotron-3.5-lightning-30b-a3b", firstTokenMs: 8_000, extra: NT },
  KIMI: { model: "moonshotai/kimi-k2.6", firstTokenMs: 25_000 },
  ULTRA: { model: "nvidia/nemotron-3-ultra-550b-a55b", firstTokenMs: 25_000, extra: THINK },
  MINIMAX: { model: "minimaxai/minimax-m3.1-flash", firstTokenMs: 15_000, extra: NT },
  DEEPSEEK: { model: "deepseek-ai/deepseek-v4.1-flash", firstTokenMs: 15_000 },
};

const { BOLT, LIGHTNING, KIMI, ULTRA, MINIMAX, DEEPSEEK } = MODELS;

export const LINEUPS = {
  route: [{ ...BOLT, temperature: 0.5 }, { ...LIGHTNING, temperature: 0.5 }],
  quick: [{ ...LIGHTNING, temperature: 0.7 }, { ...BOLT, temperature: 0.7 }, { ...MINIMAX, temperature: 0.7 }],
  heavy: [
    { ...KIMI, temperature: 0.6 },
    { ...ULTRA, temperature: 0.6 },
    { ...MINIMAX, temperature: 0.6 },
    { ...DEEPSEEK, temperature: 0.6 },
  ],
};

export function lineup(env, tier) {
  const custom = env?.[`${tier.toUpperCase()}_MODELS`];
  if (!custom) return LINEUPS[tier];
  const known = Object.values(MODELS);
  return String(custom)
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => ({ temperature: 0.6, firstTokenMs: 20_000, ...(known.find((m) => m.model === id) || { model: id }) }));
}
