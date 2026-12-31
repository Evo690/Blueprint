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

## Play a run

The **Play this run** panel is the game itself. You make every decision: play or
skip each blind, buy from the shop, reroll, or leave. **Ask engine** runs a
search from your current position and lists its top moves, and **Play** takes
one. **Undo** steps back. Play uses world 0 (the seed's first draw), the same
world the analysis and planner use, so the engine's numbers match your run.

Limits: the panel offers single shop purchases only (the search also considers
pairs), and it does not model cards in hand or discards.

## Using it

- **Eval card**: the live eval, win chance, projected end ante, and search stats
  (nodes, nodes/second, evals, time). The terminal shows the search log.
- **Knobs**: depth (4–18, default 10), width (2–5, default 3), samples (1–6,
  default 3), think time (500–6000 ms, default 2500). Search also stops at
  600k nodes.
- **Route map**: the chosen line across antes 1–8. Legend: played, skipped,
  shop, died. The dashed ghost path is the projected continuation. Click a node
  to inspect it.
- **Plan**: the strategy view. The verdict says how far the run is winnable
  (`Winnable through A6`). Each row is the strongest poker hand the best line can
  play before that ante, with the buys and skips that get it there. The boss
  strip shows power against each boss requirement (green ≥1.5×, amber ≥1×,
  red below 1×).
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

## Poker hands

Planets, celestial packs and tags level up a specific poker hand (Flush,
Four of a Kind, Flush Five, …). Each hand's chips and mult scale from the Pair
baseline by its tier. A hand only becomes playable once it reaches its unlock
level. Pair is always playable. The run plays the strongest playable hand, so a
planet bought for an unplayable hand is progress, not power, until it unlocks.

## Planner

The line search answers "what is the best move now". The planner answers the
pre-run question: the strongest hand reachable before each ante, and how far the
run stays winnable. It is a beam search over whole runs. It keeps the lines with
the strongest hand, with eval as a tiebreak, and records each boss checkpoint.

The planner follows world 0 (the seed's first draw), so each reported line
replays exactly. It does not pick the lucky draw after the fact. Its verdict is
"clears on paper" for that world, not a win probability.

## Search

Iterative deepening gets the first 60% of the budget. The remaining time goes to
selective deepening: the top two root lines within 1.2 antes of the best are
searched one ply deeper.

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
