# Caden

A personal assistant for the web, at caden.usecloak.org (not live yet). Calm, sharp, voice-first, and it shows you things when seeing helps.

Plan and design decisions: the "Caden: plan" Claude Doc.

## What's here

| Path | What |
|---|---|
| `index.html`, `css/`, `js/` | The site. Vanilla ES modules, no build. |
| `css/tokens.css` | Design system tokens: Graphite (dark) and Paper (light), one accent (Ion), Geist type, 4px grid, three motion speeds. |
| `js/spring.js` | One spring family for all motion; bakes springs into CSS `linear()` easing so DOM motion runs on the compositor. |
| `js/field.js` | The Field: Caden's presence. A WebGL2 point sphere, all motion in the vertex shader, with a frame governor that trades point count and resolution before a frame drops. |
| `js/scene-schema.js` | Visual answers: the scene schema shared by the brain and the screen (validation, SVG cleaning, the `show` tool). |
| `js/scene.js` | Renders scenes: weather, stat, list, table, chart, timeline, compare, and the model's own SVG in a sandboxed frame. Numbers count up, lines draw, rows cascade. |
| `js/voice.js` | Voice mode: mic levels, live speech-to-text, NVIDIA Magpie voice sentence by sentence with prefetch, barge-in. |
| `js/sentences.js` | Splits streamed text into speakable sentences as they complete. |
| `js/sfx.js` | Synthesized UI sounds (no audio files). |
| `js/app.js` | Wires it all together. |
| `worker/` | The Cloudflare Worker: serves the site and the brain. |
| `gallery.html` | Design gallery: every visual template and the Field's states, for checking motion and layout. |
| `test/` | `node --test test/*.test.js` |

## The brain

Every turn: a fast model (Nemotron 3.5 Bolt) reads the ask and decides **quick** or **heavy**, and for heavy writes a short lead-in that Caden says right away. Quick goes to Nemotron Lightning; heavy goes to Kimi K2.6, then Nemotron 3 Ultra with thinking on, then MiniMax and DeepSeek. A model that 404s or misses its first-token deadline is benched for 10 minutes. Keys rotate, and rate-limited keys cool down. All on NVIDIA's API, no daily cap.

Tools: weather (Open-Meteo), web search (Tavily if `TAVILY_KEY` is set, else DuckDuckGo), read page, calculator, time, and `show` (visuals). Nothing Caden says is scripted: replies and lead-ins come from the models, and tests check that.

Override lineups with `QUICK_MODELS`, `HEAVY_MODELS`, `ROUTE_MODELS` (comma-separated ids).

## Run locally

```sh
node --test test/*.test.js              # tests
npx wrangler dev                        # site + brain on localhost (needs NVIDIA keys)
```

Put keys in `.dev.vars` as `NVIDIA_KEYS=key1,key2` for local runs. Open `/?stats` to see frame times, `/?lite` to force the low-end tier (30 fps cap), `/?full` to turn it off.

## Deploy

Pushing to `main` deploys through Cloudflare Workers Builds (`npx wrangler deploy`): the Worker, the `Core` Durable Object (memory graph and background jobs, SQLite storage) and caden.usecloak.org.

- Secret `ACCESS_CODE` is required: without it Caden stays closed. Set it in the dashboard (Worker > Settings > Variables and Secrets, type Secret).
- Optional secrets: `SESSION_SECRET` (otherwise the Core makes its own cookie key), `TAVILY_KEY`.

## Not in this slice yet

Integrations (email, calendar), NVIDIA speech-to-text (voice input uses the browser's for now: Chrome, Edge, Safari), and a live probe of which heavy models answer on our keys.
