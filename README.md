# Blueprint

---
#### ***Balatro Seed Tools***

* Based on [The Soul](https://github.com/MathIsFun0/The-Soul/blob/main/immolate.js) from [MathIsFun0](https://github.com/MathIsFun0)
* Built with Vite And Mantine for a clean and visually cohesive experience. 

## Roadmap
* Add the ability to select unlocked jokers to the project.
* Add the ability to tap cards to mark them as purchased and generate a shopping list so you can save it locally and map out seeds more easily
* polish the card displays.
* Suggestions ?

## Route Engine

The route engine lives on its own page - `engine/index.html`, no site chrome, no build step for the
page itself. Open it from the **Route Engine** button in the sidebar (or `/engine/index.html`), drop
the engine bundle onto it (`npm run engine:web` produces `public/engine/route-engine.web.mjs`,
and the bundled copy loads automatically), type a seed and let it plan.

* Type a seed and the engine builds a deterministic route space from it: shops, booster packs,
  tags, vouchers, bosses, stakes and decks all resolve the same way every time.
* It then does random things: every candidate decision gets a batch of uniform-random playouts
  appended to it, and the outcomes of those playouts are averaged in.
* Each position is scored in centipawns from weighted terms - survival margin over the next blind
  target, economy and interest, joker synergy, spare lives, positional development and the pressure
  of being under target - so routes can be compared the way engine lines are.

### Goals

The engine searches *toward* something. Pick the goal on the page:

| goal | what it optimises |
| --- | --- |
| `survive` | finish the run in the healthiest position |
| `score` | biggest single-blind score the route can reach |
| `naneinf` | push the score exponent toward Balatro's overflow point (1.8e308) |
| `size` | grow the deck while still clearing the blinds |

Each goal changes the objective the beam maximises (position is still valued, just traded against
the target) and adds its own readout: peak blind score, peak exponent (`10^x` and how many orders of
magnitude are still missing for naneinf), deck size, banked cash.

### Build plans (common sense)

The engine does not just pick the joker with the biggest number. Every deck tracks what it is
*made of* - Kings, Queens, face cards, even/odd ranks, suits - and every shape joker (Baron,
The Idol, Sock and Buskin, Ancient Joker, Even Steven, ...) carries the build it reads.

Find a Baron and the engine stops playing generically: it commits to a **King build**, and from
that point the packs it is offered follow the plan - `Death x4 Kings`, `Cryptid`, `The Star 3 →
Hearts` - so the line keeps buying copies instead of whatever else was in the pack. Composition is
worth xmult that grows with every matching card (and accelerates past the plan's target), so
committing early beats collecting good cards:

```
seed HOTEL66 · King build
  A2  Play Small Blind → Buffoon Pack: The Idol     The Idol reads xmult per King held in hand
  A4  Play Big Blind   → Spectral Pack: Cryptid     King 4 → 8   · composition x3.26
  A4  Play Boss Blind  → Standard Pack: Death x4 Kings   King 8 → 12  · x3.85
  ...
  A7  Play Big Blind   → Arcana Pack: Death x3 Kings     King 25 → 28 · x13.16
```

Once a plan exists the engine spends what is left of its clock following it: a plan-biased beam
search chases the build deeper than the main line and is adopted when it wins.

### Branch points (re-evaluating the route, not trusting one line)

A chess engine does not play one game start to finish: it stops, re-evaluates the position and picks
a different continuation when the search disagrees. The route engine does the same. After the main
search it walks the chosen route, and at several ante boundaries (spread across the run) it **throws
the continuation away and searches the position again** - wider beam, fresh budget, plan bias on -
then compares the two endings and splices in the better one:

```
BRANCH POINTS · the position was re-searched, not just trusted
   A2  eval +2.65 · line -11.74 → re-search -11.74   0.00
 * A5  eval +4.81 · line -11.74 → re-search +3.53  ADOPTED +15.27
 * A7  eval +6.66 · line +3.53 → re-search +3.68  ADOPTED +0.15
      was: Play Small Blind → Standard Pack: Death x4 Kings …
      now: Skip Small Blind → Play Big Blind → Arcana Pack: Tarot …
```

Same seed, same ante 5 position: the first pass was heading for a dead run, the re-search from that
position saved it. That is the whole point - the route is only kept if the position still likes it.

`Branch points` on the page (and `--branches` in the CLI) sets how many positions get re-searched;
`0` turns it off. The page shows them as a table with the line it had, what the re-search found, the
gain in eval and how many nodes each check cost.

### Starting mid-run (ante 5, 6, 7, …)

You usually need the engine when the run is already going. **Start at ante** plays the opening with a
short survival beam and hands that position to the search, so the plan starts at ante 5 (or 6, 7, …)
instead of replaying the first four antes:

```
seed HOTEL66 --from 6
branch    from ante 6 (opening simulated) · highest ante reached 8
result    CLEARED · reached ante 8 · highest ante 8 · 9 decisions
```

The page (and the CLI, and the JSON) always reports the **highest ante reached**, so you can see at a
glance how far the route actually got - shown as a big figure plus an ante ladder A1..A8 with the
starting point marked.

### Selective deepening

After the main iterative-deepening pass, the opening moves that are still within striking distance
of the leader are re-searched with a wider beam and a bigger rollout budget, using the time that is
left in the budget. Deeper information can change the answer - if a re-searched opening beats the
main line it is adopted, and the UI marks it. This is the engine spending its clock on the lines
that might actually win instead of every line equally.

The strategy card names the build, the anchor joker, when it turned up, every plan move the line
made, what the composition is currently worth (and its ceiling), and what to buy next.

The output mirrors a chess engine readout: an eval bar and score, the principal variation (the best
route, decision by decision), a candidate move table with win percentages and score deltas, the eval
curve over the run, the selective-deepening table, six raw random playouts, and a search log with
depth, sel-depth, nodes, playouts, transposition hits and nodes/second. The page runs the search in a
Web Worker (falling back to the main thread) and streams progress while the beam deepens.

### Routes always finish

A search that runs out of clock must not hand back a half-played run. If the budget expires before the
line reaches the final ante, a cheap deterministic lookahead plays the rest of the route out, so the
plan you are shown always ends at the last blind - cleared, or dead on it. `unfinished` is not a
result the engine reports.

Budgets are generous - effort presets are 10 s / 30 s / 90 s and `--time` goes up to 90 s - and any
clock left over after the beam converges goes into widening the search rather than idling. The report
always prints how much of the budget was actually spent.

Scoring is a planning model over Blueprint's card pools, not a dump of the in-game RNG.

## Standalone engine builds

```bash
npm run engine:web     # browser bundle for the standalone page -> public/engine/route-engine.web.mjs
npm run engine:build   # node bundle for the CLI            -> engine/dist/route-engine.mjs
```

The page auto-loads `public/engine/route-engine.web.mjs`; drop any other build onto it to swap.

## Standalone engine (headless)

The same engine runs from a terminal, no browser involved:

```bash
npm run engine -- --seed BLUEPRINT --goal naneinf --effort deep
npm run engine -- --seed 2K9H9HN --goal size --ante 6
npm run engine -- --seed AAAAAAAA --json > route.json
```

Bundle it into a single file that runs on plain node:

```bash
npm run engine:build          # -> engine/dist/route-engine.mjs
node engine/dist/route-engine.mjs --seed BLUEPRINT --goal score
```

Flags: `--seed/-s`, `--deck`, `--stake`, `--ante`, `--goal/-g`, `--effort`, `--time`,
`--breadth`, `--rollouts`, `--selective`, `--json`, `--help`. See `engine/README.md`.

Files:

* `src/modules/routeEngine/` - RNG, content tables, world generation, build plans, evaluation and the search
* `src/modules/routeEngine/build.ts` - deck composition, build detection and the plan a route is running
* `public/engine/index.html` - the standalone dark-mode page (drag and drop the engine bundle onto it)
* `engine/` - entries and CLIs: `web.ts` (browser bundle), `cli.ts` + `cli/report.ts` (terminal)
* `___tests___/routeEngine.spec.ts` - determinism, goals, build plans, mid-run branching, selective deepening, CLI, page and formatting tests

