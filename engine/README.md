# Route Engine (standalone)

The headless version of Blueprint's Route Engine. It plans a whole Balatro run from a seed: it
builds a deterministic route space, plays random lines through it, scores every candidate in
centipawns, then re-searches the most promising openings deeper before printing the route it likes.

```bash
npm run engine -- --seed BLUEPRINT --goal naneinf --effort deep
npm run engine -- --seed 2K9H9HN --goal size --ante 6
npm run engine -- --seed AAAAAAAA --json > route.json
```

## Routes always finish

If the clock runs out before the line reaches the last ante, a deterministic lookahead plays the rest
of the route out. The reported route always ends on the final blind - cleared, or dead on it - instead
of stopping at ante 6 because the search was busy.

## Budget: seconds, not milliseconds

Effort presets spend real time - `fast` 10 s, `balanced` 30 s, `deep` 90 s - and `--time` overrides the
budget up to a 90 s ceiling. The budget is a ceiling, not a target: the beam converges long before it
is gone, and what is left is spent on **widening** - the whole route is re-searched with a beam four
lanes wider and three extra playouts per candidate per round (2 / 3 / 5 rounds for the 10 s / 30 s /
90 s tiers), and a wider line is kept only if it actually scores better. Widening rounds are fixed by
the budget tier, not by the wall clock, so a seed still replays identically.

The terminal report prints `spent of budget` (`7,526 ms of 90,000 ms budget`) and the page shows
`7.5s of 90s`, so an early finish reads as convergence rather than a silent cap. On the page a long
run can be stopped - the search runs in a worker and `Stop` terminates it.

## Branch points (re-evaluating the route)

The engine does not hand back one line and call it done. At several ante boundaries along the route
it re-searches the position (wider beam, plan bias, fresh slice of the clock), compares the new
continuation with the one the main search had, and splices in the better one:

```
BRANCH POINTS · the position was re-searched, not just trusted
   A2  eval +2.65 · line -11.74 → re-search -11.74   0.00
 * A5  eval +4.81 · line -11.74 → re-search +3.53  ADOPTED +15.27
 * A7  eval +6.66 · line +3.53 → re-search +3.68  ADOPTED +0.15
```

`--branches <n>` sets how many positions are re-searched (default per effort: 2/3/4, `0` disables).
Only a continuation that reaches at least as deep as the line it replaces can be adopted.

## Starting mid-run

Plan only the rest of the run instead of replaying the opening - useful when you are already at ante
5, 6 or 7:

```bash
npm run engine -- --seed HOTEL66 --from 6 --goal score
```

The opening is played out by a short survival beam, then the search starts planning from that
position. (Branch *points* - re-searching positions along the route - are on by default; see above.) The
report always prints both the ante the plan ended on and the highest ante any line reached.

## Browser bundle

```bash
npm run engine:web   # -> public/engine/route-engine.web.mjs
```

`engine/web.ts` is the browser entry point (same engine, exported for the standalone page at
`public/engine/index.html`). The page imports that bundle automatically and also accepts a bundle you
drag and drop onto it.

## Build a single file

```bash
npm run engine:build   # esbuild bundle -> engine/dist/route-engine.mjs
node engine/dist/route-engine.mjs --seed BLUEPRINT --goal score --effort fast
```

`engine/dist/` is git-ignored; the bundle has no runtime dependencies.

## Flags

| flag | default | meaning |
| --- | --- | --- |
| `-s`, `--seed` | `BLUEPRINT` | Balatro seed (a bare argument also works) |
| `--deck` | `Red Deck` | starting deck |
| `--stake` | `White Stake` | stake |
| `--ante` | `8` | how many antes to plan (2-12) |
| `-g`, `--goal` | `survive` | `survive`, `score`, `naneinf`, `size` |
| `--effort` | `balanced` | `fast` (4 lanes / 3 playouts / 10s), `balanced` (6 / 5 / 30s), `deep` (9 / 8 / 90s) |
| `--time` | effort | budget in ms, overrides the preset (capped at 90000) |
| `--breadth` | effort | routes kept per ply |
| `--rollouts` | effort | random playouts per candidate move |
| `--selective` | effort | promising openings to re-search deeper (`0` disables) |
| `--from <ante>` | `1` | start the plan at this ante (opening played out first) |
| `--branches <n>` | effort | mid-route positions re-searched (2/3/4, `0` disables) |
| `--json` | off | raw `EngineResult` as JSON |
| `-h`, `--help` | - | usage |

## Goals

| goal | optimises |
| --- | --- |
| `survive` | finishing the run in the healthiest position |
| `score` | biggest single-blind score (chips x mult x xmult chain) |
| `naneinf` | the score exponent, toward Balatro's overflow point at 1.8e308 |
| `size` | deck size, while still clearing the blinds |

Every goal still values survival - the objective trades some positional value for its target - and
every goal builds plan-first: the deck gets bent around whichever shape joker the route finds.

## Build plans

The report does not only say which blind to play - it says which *build* the line is running. Shape
jokers (Baron, The Idol, Sock and Buskin, Ancient Joker, Even Steven, ...) make the engine commit to
a deck composition (Kings, face cards, one suit, even ranks), packs start offering the copies that
build is hunting (`Death x4 Kings`), and composition is worth xmult that grows with every matching
card.

```
STRATEGY
 King build - duplicate Kings until half the deck is royalty
 The Idol (xmult per King held in hand) in the build by ante 2, deck has 32 Kings (started at 4)
 cards 4 -> 32 of 16 · composition x15.28 (ceiling x18.46)
  A2 Play Small Blind → Buffoon Pack: The Idol
      The Idol reads xmult per King held in hand - commit to that shape
  A4 Play Big Blind → Spectral Pack: Cryptid
      King 4 → 8 · composition x3.26
  ...
 plan pursuit explored · 21 plies · 805 nodes · -11.73
```

`--json` exposes the same thing as `result.strategy` (`archetype`, `anchor`, `cards`, `target`,
`multiplier`, `potentialMultiplier`, `steps`, `next`, `pursuit`).

## Output

The report has the same shape as a chess engine readout: objective and positional eval, an ASCII
eval bar, goal headline (peak score, `10^x`, deck size), search stats (depth, sel-depth, nodes,
playouts, transposition hits, n/s), the route decision by decision with score deltas, the
selective-deepening table (marked `*` when a re-searched opening was adopted), the opening candidate
table, the raw random playouts, and the tail of the engine log.

## Using it as a library

```ts
import { think } from '../src/modules/routeEngine/engine';

const result = think({
    seed: 'BLUEPRINT',
    deck: 'Red Deck',
    stake: 'White Stake',
    maxAnte: 8,
    breadth: 6,
    rollouts: 5,
    timeBudgetMs: 30000,
    goal: 'naneinf',
    selectiveRoots: 3,
});

console.log(result.goalMetrics.headline, result.pv.map(step => step.label));
```

Everything is deterministic: the same seed plus the same config always produces the same analysis.

Scoring is a planning model over Blueprint's card pools, not a replay of the in-game RNG.

## Layout

* `cli.ts` - tiny entry point (`process.argv` -> `run()`)
* `cli/report.ts` - argument parsing, effort presets and terminal formatting (side-effect free, so
  the tests import it directly)
* `../src/modules/routeEngine/` - the engine itself (shared with the web app)
