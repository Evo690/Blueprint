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

The output mirrors a chess engine readout: an eval bar and score, the principal variation (the best
route, decision by decision), a candidate move table with win percentages and score deltas, the eval
curve over the run, six raw random playouts, and a search log with depth, nodes, playouts and
nodes/second. Everything runs in a Web Worker, so the UI keeps streaming while the beam deepens.

Scoring is a planning model over Blueprint's card pools, not a dump of the in-game RNG.

Files:

* `src/modules/routeEngine/` - RNG, content tables, world generation, evaluation and the search
* `src/components/blueprint/engineView/` - the dark-mode UI
* `___tests___/routeEngine.spec.ts` - determinism, well-formedness and time-budget tests

