# Route Engine

A dark-mode, standalone web app that takes a Balatro seed and searches run
routes for it, the way a chess engine searches lines. It explores blind
play/skip choices, shop buys, packs, tags and vouchers across antes, rolls the
seed's RNG along each line, and scores every line with an eval (in centi-antes)
plus a best-move ranking.

It lives entirely in `route-engine/` and does not touch the Blueprint app at the
repository root.

## Run it

It is plain static ES modules, so any static server works:

```bash
cd route-engine
python3 -m http.server 3000 --bind 0.0.0.0
# or: npx serve -l 3000
```

Open `http://localhost:3000/`. Enter a seed (or press the dice) and choose deck
and stake. Press **Analyze** to run the search.

## Using it

- **Eval card**: the live eval, win chance, projected end ante, and search stats
  (nodes, nodes/second, evals, time). The terminal shows the search log.
- **Knobs**: depth (4–18, default 10), width (2–5, default 3), samples (1–6,
  default 3), think time (500–6000 ms, default 2500). Search also stops at
  600k nodes.
- **Route map**: the chosen line across antes 1–8. Legend: played, skipped,
  shop, died. The dashed ghost path is the projected continuation. Click a node
  to inspect it.
- **Timeline**: the principal variation, step by step, with projected `⋯` steps
  at the end.
- **Candidates / forks**: the ranked first moves with scores, and the forks
  along the main line where a different choice was close.
- **Seed manifest**: bosses, vouchers and tags for antes 1–8 for this seed.
- **Permalink**: state lives in the hash, e.g.
  `#seed=7LB9A1C&deck=red&stake=white&depth=10&width=3&samples=3&ms=2500`.

## Layout

| Path | Role |
| --- | --- |
| `index.html`, `styles.css` | Shell and dark theme |
| `src/main.js` | Controller: state, settings, hash routing, rendering |
| `src/worker.js` | Runs the search off the main thread (falls back in-page if workers are unavailable) |
| `src/search.js` | Line search with ranked alternatives |
| `src/sim.js` | Run simulator and `projectRun` (greedy continuation) |
| `src/rng.js` | Seeded RNG; the same seed always yields the same outcomes |
| `src/data.js` | Blinds, jokers, bosses, tags and vouchers tables |
| `src/ui/map.js` | SVG route map and sparkline |
| `src/ui/panels.js` | Eval, candidates, forks, timeline, rolls, inspector, manifest, terminal |
| `test/engine.test.mjs` | Engine checks: `node test/engine.test.mjs` |

## Scoring

- Eval is in centi-antes. Win chance is a logistic of `(eval − 60) / 130`.
- Dead lines score about `−1500 + 12 × ante`. Winning lines score about
  `1200 + min(400, money)`.
- A line's score comes from its best continuation. Alternatives are kept and
  ranked by the same scale.

## Caveats

This is a heuristic model of Balatro, not the game's exact code. Its
probabilities and scores are tuned for ranking choices within a run, not for
matching the game's real outcomes. Treat evals as relative guidance.

## Tests

```bash
node test/engine.test.mjs
```
