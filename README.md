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

The **Engine** tab plans a whole run from a seed, the way a chess engine plans a game.

* Type a seed and the engine builds a deterministic route space from it: shops, booster packs,
  tags, vouchers, bosses, stakes and decks all resolve the same way every time.
* It then does random things: every candidate decision gets a batch of uniform-random playouts
  appended to it, and the outcomes of those playouts are averaged in.
* Each position is scored in centipawns from weighted terms - survival margin over the next blind
  target, economy and interest, joker synergy, spare lives, positional development and the pressure
  of being under target - so routes can be compared the way engine lines are.

### Goals

The engine searches *toward* something. Pick the goal in the Engine tab:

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
depth, sel-depth, nodes, playouts, transposition hits and nodes/second. Everything runs in a Web
Worker, so the UI keeps streaming while the beam deepens.

Scoring is a planning model over Blueprint's card pools, not a dump of the in-game RNG.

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
* `src/components/blueprint/engineView/` - the dark-mode UI
* `engine/` - standalone CLI (`cli.ts` entry, `cli/report.ts` parsing + formatting)
* `___tests___/routeEngine.spec.ts` - determinism, goals, selective deepening, CLI and formatting tests

