# Route Engine (standalone)

The headless version of Blueprint's Route Engine. It plans a whole Balatro run from a seed: it
builds a deterministic route space, plays random lines through it, scores every candidate in
centipawns, then re-searches the most promising openings deeper before printing the route it likes.

```bash
npm run engine -- --seed BLUEPRINT --goal naneinf --effort deep
npm run engine -- --seed 2K9H9HN --goal size --ante 6
npm run engine -- --seed AAAAAAAA --json > route.json
```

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
| `--effort` | `balanced` | `fast` (4 lanes / 3 playouts / 1.5s), `balanced` (6 / 5 / 4s), `deep` (9 / 8 / 12s) |
| `--time` | effort | hard budget in ms, overrides the preset |
| `--breadth` | effort | routes kept per ply |
| `--rollouts` | effort | random playouts per candidate move |
| `--selective` | effort | promising openings to re-search deeper (`0` disables) |
| `--json` | off | raw `EngineResult` as JSON |
| `-h`, `--help` | - | usage |

## Goals

| goal | optimises |
| --- | --- |
| `survive` | finishing the run in the healthiest position |
| `score` | biggest single-blind score (chips x mult x xmult chain) |
| `naneinf` | the score exponent, toward Balatro's overflow point at 1.8e308 |
| `size` | deck size, while still clearing the blinds |

Every goal still values survival - the objective trades some positional value for its target.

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
    timeBudgetMs: 4000,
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
