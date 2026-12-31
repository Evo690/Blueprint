import { describe, expect, test } from 'vitest';
import { think } from '../src/modules/routeEngine/engine';
import { SeedWorld } from '../src/modules/routeEngine/world';
import {
    blindScore,
    round2,
    evaluate,
    formatScore,
    goalObjective,
    strength,
    winRate,
    NANEINF_SCORE,
} from '../src/modules/routeEngine/evaluate';
import { initialState } from '../src/modules/routeEngine/engine';
import { EFFORT_PRESETS, MAX_TIME_BUDGET_MS, parseArgs, run, toConfig, USAGE } from '../engine/cli/report';
import { applyProfileDelta, focusOf, matchingCards } from '../src/modules/routeEngine/build';
import { applyMove, planOverview } from '../src/modules/routeEngine/engine';
import type { EngineConfig, Goal } from '../src/modules/routeEngine/types';

const baseConfig = (overrides: Partial<EngineConfig> = {}): EngineConfig => ({
    seed: 'BLUEPRINT',
    deck: 'Red Deck',
    stake: 'White Stake',
    maxAnte: 6,
    breadth: 5,
    rollouts: 4,
    timeBudgetMs: 4000,
    goal: 'survive',
    selectiveRoots: 2,
    startAnte: 1,
    branches: 2,
    ...overrides,
});

describe('route engine', () => {
    test('same seed and goal produce the same analysis (deterministic)', () => {
        const a = think(baseConfig());
        const b = think(baseConfig());
        expect(a.scoreCentipawns).toBe(b.scoreCentipawns);
        expect(a.pv.map(s => s.label)).toEqual(b.pv.map(s => s.label));
        expect(a.rootMoves.map(m => m.key)).toEqual(b.rootMoves.map(m => m.key));
        expect(a.stats.nodes).toBe(b.stats.nodes);
        expect(a.promisingPaths.map(p => p.key)).toEqual(b.promisingPaths.map(p => p.key));
    });

    test('different seeds explore different routes', () => {
        const a = think(baseConfig({ seed: 'AAAAAAAA' }));
        const b = think(baseConfig({ seed: 'ZZZZZZZZ' }));
        const sameLine = JSON.stringify(a.pv.map(s => s.label)) === JSON.stringify(b.pv.map(s => s.label));
        const sameScore = a.scoreCentipawns === b.scoreCentipawns;
        expect(sameLine && sameScore).toBe(false);
    });

    test('analysis is well formed', () => {
        const result = think(baseConfig());
        expect(result.pv.length).toBeGreaterThan(0);
        expect(result.rootMoves.length).toBeGreaterThan(1);
        expect(Number.isFinite(result.scorePawns)).toBe(true);
        expect(Number.isFinite(result.evalPawns)).toBe(true);
        expect(result.winRate).toBeGreaterThan(0);
        expect(result.winRate).toBeLessThan(1);
        expect(result.verdict.length).toBeGreaterThan(0);
        expect(result.anteSummaries.length).toBeGreaterThan(0);
        for (const step of result.pv) {
            expect(Number.isFinite(step.evalAfter)).toBe(true);
            expect(step.alternatives.length).toBeGreaterThan(0);
            expect(step.alternatives[0].best).toBe(true);
            expect(step.alternatives[0].delta).toBe(0);
            for (const alt of step.alternatives.slice(1)) {
                expect(alt.delta).toBeLessThanOrEqual(0);
            }
        }
        const best = result.rootMoves[0];
        expect(best.score).toBeGreaterThanOrEqual(result.rootMoves[result.rootMoves.length - 1].score);
    });

    test('starting position is evaluated and has a target to beat', () => {
        const world = new SeedWorld(baseConfig());
        const start = initialState(world);
        const evalResult = evaluate(start, world);
        expect(Number.isFinite(evalResult.total)).toBe(true);
        expect(strength(start)).toBeGreaterThan(0);
        expect(world.requirement(1, 0)).toBeGreaterThan(0);
        expect(winRate(0)).toBeCloseTo(0.5, 5);
        expect(blindScore(start)).toBeGreaterThan(0);
        expect(start.deckSize).toBeGreaterThan(0);
    });

    test('higher stakes raise the blind targets', () => {
        const white = new SeedWorld(baseConfig({ stake: 'White Stake' }));
        const gold = new SeedWorld(baseConfig({ stake: 'Gold Stake' }));
        expect(gold.requirement(4, 2)).toBeGreaterThan(white.requirement(4, 2));
    });

    test('stays within its time budget on a deep search', () => {
        const started = Date.now();
        const result = think(
            baseConfig({ seed: 'DEEPDIVE', maxAnte: 8, breadth: 6, rollouts: 5, timeBudgetMs: 3000 })
        );
        const elapsed = Date.now() - started;
        expect(elapsed).toBeLessThan(12000);
        expect(result.stats.nodes).toBeGreaterThan(50);
        expect(result.pv.length).toBeGreaterThan(3);
    }, 20000);
});

describe('goals', () => {
    const runGoal = (goal: Goal) =>
        think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 8, breadth: 5, rollouts: 4, timeBudgetMs: 2500, goal, selectiveRoots: 2 }));

    test('each goal reports its own objective and metrics', () => {
        for (const goal of ['survive', 'score', 'naneinf', 'size'] as Array<Goal>) {
            const result = runGoal(goal);
            expect(result.goal).toBe(goal);
            expect(result.goalMetrics.goal).toBe(goal);
            expect(result.goalMetrics.headline.length).toBeGreaterThan(0);
            expect(result.goalMetrics.naneinfProgress).toBeGreaterThanOrEqual(0);
            expect(result.goalMetrics.naneinfProgress).toBeLessThanOrEqual(1);
            expect(result.goalMetrics.ordersToNaneinf).toBeGreaterThanOrEqual(0);
            expect(result.goalMetrics.objective).toBeCloseTo(result.scorePawns, 1);
            // the reported objective is the goal's own function of the final state
            expect(result.goalMetrics.objective).toBeCloseTo(
                goalObjective(result.finalState, new SeedWorld(result.config), goal),
                1
            );
        }
    }, 60000);

    test('deck-size goal builds a bigger deck than pure survival', () => {
        const survive = runGoal('survive');
        const size = runGoal('size');
        expect(size.finalState.deckSize).toBeGreaterThan(survive.finalState.deckSize);
        expect(size.finalState.deckSize).toBeGreaterThanOrEqual(survive.finalState.deckSize);
        expect(size.goalMetrics.deckSize).toBe(size.finalState.deckSize);
    }, 40000);

    test('score and naneinf goals weight the peak score, survival does not', () => {
        const survive = runGoal('survive');
        const score = runGoal('score');
        const world = new SeedWorld(score.config);
        const state = score.finalState;
        expect(state.peakScore).toBeGreaterThan(0);
        expect(goalObjective(state, world, 'score')).toBeGreaterThan(goalObjective(state, world, 'survive'));
        expect(goalObjective(state, world, 'naneinf')).toBeGreaterThan(goalObjective(state, world, 'survive'));
        expect(survive.goalMetrics.naneinf).toBe(false);
        expect(score.goalMetrics.naneinf).toBe(false);
    });

    test('goal objective is monotone in the metric it chases', () => {
        const world = new SeedWorld(baseConfig());
        const start = initialState(world);
        const richer = { ...start, peakScore: start.peakScore + 1e9, deckSize: start.deckSize + 40 };
        expect(goalObjective(richer, world, 'score')).toBeGreaterThan(goalObjective(start, world, 'score'));
        expect(goalObjective(richer, world, 'naneinf')).toBeGreaterThan(goalObjective(start, world, 'naneinf'));
        expect(goalObjective(richer, world, 'size')).toBeGreaterThan(goalObjective(start, world, 'size'));
        expect(goalObjective(richer, world, 'survive')).toBeCloseTo(goalObjective(start, world, 'survive'), 2);
    });
});

describe('mid-run branching', () => {
    const branchConfig = (startAnte: number, overrides: Partial<EngineConfig> = {}): EngineConfig =>
        baseConfig({ seed: 'HOTEL66', maxAnte: 8, breadth: 5, rollouts: 4, timeBudgetMs: 4000, startAnte, ...overrides });

    test('a branch starts at the requested ante, not at ante 1', () => {
        const full = think(branchConfig(1));
        const branch = think(branchConfig(6));
        expect(full.startAnte).toBe(1);
        expect(full.pv[0].ante).toBe(1);
        expect(branch.startAnte).toBeGreaterThanOrEqual(6);
        expect(branch.pv[0].ante).toBe(branch.startAnte);
        // the opening is not replayed: fewer decisions, but the same end of run
        expect(branch.pv.length).toBeLessThan(full.pv.length);
        expect(branch.config.maxAnte).toBe(8);
        // the branch position is a real position: jokers/deck grew during the prelude
        expect(branch.finalState.ante).toBeGreaterThanOrEqual(branch.startAnte);
        expect(branch.finalState.deckSize).toBeGreaterThan(52);
    }, 40000);

    test('the branch carries a believable opening into the plan', () => {
        const branch = think(branchConfig(5));
        const root = branch.pv[0];
        expect(root).toBeTruthy();
        expect(branch.logs.some(line => line.startsWith('branch:'))).toBe(true);
        // strength at the branch point is in the same units as the blind targets
        expect(root.requirement).toBeGreaterThan(0);
        expect(Number.isFinite(root.strength)).toBe(true);
    }, 40000);

    test('highest ante reached is reported and bounded', () => {
        const result = think(branchConfig(4, { goal: 'survive' }));
        expect(result.highestAnte).toBeGreaterThanOrEqual(result.startAnte);
        expect(result.highestAnte).toBeLessThanOrEqual(result.config.maxAnte);
        const deepestAnte = Math.max(...result.pv.map(step => step.ante), result.reachedAnte);
        expect(result.highestAnte).toBeGreaterThanOrEqual(deepestAnte);
        expect(result.anteSummaries.every(summary => summary.ante <= result.highestAnte)).toBe(true);
    }, 40000);

    test('a branch is deterministic per seed', () => {
        const a = think(branchConfig(6));
        const b = think(branchConfig(6));
        expect(a.startAnte).toBe(b.startAnte);
        expect(a.highestAnte).toBe(b.highestAnte);
        expect(a.pv.map(step => step.label)).toEqual(b.pv.map(step => step.label));
    }, 60000);
});

describe('finishing the run', () => {
    test('a route always reaches the end of the run, even on a tiny clock', () => {
        for (const budget of [250, 400, 800]) {
            for (const seed of ['BLUEPRINT', 'HOTEL66']) {
                const result = think(
                    baseConfig({ seed, maxAnte: 8, breadth: 4, rollouts: 3, timeBudgetMs: budget, branches: 2, selectiveRoots: 2 })
                );
                // never "unfinished while still alive": a truncated search is not a plan
                expect(result.outcome).not.toBe('unfinished');
                expect(result.finalState.dead || result.finalState.completed).toBe(true);
                expect(result.pv.length).toBeGreaterThanOrEqual(18);
                expect(result.reachedAnte).toBeGreaterThanOrEqual(6);
                expect(result.highestAnte).toBe(result.reachedAnte);
            }
        }
    }, 60000);

    test('a budget of tens of seconds is spent on width, not idled away', () => {
        const result = think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 8, breadth: 5, rollouts: 4, timeBudgetMs: 9000 }));
        expect(result.logs.some((line) => line.startsWith('widening 1'))).toBe(true);
        expect(result.outcome).toBe('cleared');
        expect(result.pv).toHaveLength(24);
        expect(result.config.timeBudgetMs).toBe(9000);
    }, 60000);

    test('the completion pass keeps a clear run clear', () => {
        const result = think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 8, breadth: 6, rollouts: 5, timeBudgetMs: 3000 }));
        expect(result.outcome).toBe('cleared');
        expect(result.finalState.completed).toBe(true);
        expect(result.pv).toHaveLength(24);
        expect(result.goalMetrics.antesCleared).toBe(8);
    }, 30000);
});

describe('mid-route branching', () => {
    const branchRun = (overrides: Partial<EngineConfig> = {}) =>
        think(baseConfig({ seed: 'HOTEL66', maxAnte: 8, breadth: 6, rollouts: 5, timeBudgetMs: 6000, branches: 3, ...overrides }));

    test('the route is re-evaluated at several positions, not one pass', () => {
        const result = branchRun();
        expect(result.branches.length).toBeGreaterThan(0);
        expect(result.branches.length).toBeLessThanOrEqual(3);
        for (const branch of result.branches) {
            expect(branch.ante).toBeGreaterThan(1);
            expect(branch.ante).toBeLessThan(result.config.maxAnte);
            expect(branch.ply).toBeGreaterThan(0);
            expect(Number.isFinite(branch.eval)).toBe(true);
            expect(branch.baseline).toBeCloseTo(branch.baseline, 5);
            expect(branch.gain).toBeCloseTo(round2(branch.alternative - branch.baseline), 1);
            expect(branch.nodes).toBeGreaterThan(0);
            expect(branch.plies).toBeGreaterThan(0);
            expect(branch.baselineLine.length).toBeGreaterThan(0);
            expect(branch.alternativeLine.length).toBeGreaterThan(0);
            // a branch is only adopted when it actually improved the position
            if (branch.adopted) expect(branch.gain).toBeGreaterThan(0);
        }
        expect(result.stats.branchNodes).toBeGreaterThan(0);
    }, 60000);

    test('an adopted branch really replaces the continuation', () => {
        const result = branchRun();
        const adopted = result.branches.filter(branch => branch.adopted);
        for (const branch of adopted) {
            const step = result.pv[branch.ply];
            expect(step).toBeTruthy();
            expect(step.label).toBe(branch.label);
        }
        // with three branch points at least the engine has to try
        expect(result.branches.length).toBeGreaterThanOrEqual(2);
    }, 60000);

    test('branch points are deterministic and can be switched off', () => {
        const a = branchRun();
        const b = branchRun();
        expect(a.branches.map(branch => [branch.ante, branch.adopted, branch.gain])).toEqual(
            b.branches.map(branch => [branch.ante, branch.adopted, branch.gain])
        );
        expect(a.pv.map(step => step.label)).toEqual(b.pv.map(step => step.label));

        const off = branchRun({ branches: 0 });
        expect(off.branches).toHaveLength(0);
        expect(off.stats.branchNodes).toBe(0);
        expect(off.pv.length).toBeGreaterThan(0);
    }, 90000);
});

describe('standalone page', () => {
    const pagePath = new URL('../public/engine/index.html', import.meta.url);
    const bundlePath = new URL('../public/engine/route-engine.web.mjs', import.meta.url);

    test('the page is a self-contained html file with the controls it needs', async () => {
        const { readFile } = await import('node:fs/promises');
        const html = await readFile(pagePath, 'utf8');
        expect(html.startsWith('<!doctype html>')).toBe(true);
        for (const id of ['seed', 'deck', 'stake', 'from-ante', 'to-ante', 'branches', 'goal-seg', 'effort-seg', 'run', 'drop', 'file']) {
            expect(html).toContain(`id="${id}"`);
        }
        // drag and drop of the engine bundle is wired up
        expect(html).toContain("addEventListener('drop'");
        expect(html).toContain('route-engine.web.mjs');
        // it reports the highest ante it reached and the mid-route branch points
        expect(html).toContain('Highest ante reached');
        expect(html).toContain('Branch points');
        // no build step needed for the page itself
        expect(html).not.toContain('<script src=');
    });

    test('the shipped browser bundle exposes the engine api', async () => {
        const { readFile } = await import('node:fs/promises');
        const source = await readFile(bundlePath, 'utf8');
        expect(source.length).toBeGreaterThan(10000);
        expect(source).toContain('export');
        const engine = (await import(bundlePath.href)) as typeof import('../engine/web');
        expect(typeof engine.think).toBe('function');
        expect(typeof engine.formatScore).toBe('function');
        expect(engine.ENGINE_API).toBeGreaterThan(0);
        const result = engine.think(
            baseConfig({ seed: 'HOTEL66', maxAnte: 6, startAnte: 4, breadth: 3, rollouts: 2, timeBudgetMs: 900, selectiveRoots: 0 })
        );
        expect(result.startAnte).toBeGreaterThanOrEqual(4);
        expect(result.highestAnte).toBeLessThanOrEqual(6);
        expect(result.strategy.label.length).toBeGreaterThan(0);
    }, 30000);
});

describe('build plans', () => {
    const baronState = (): { state: ReturnType<typeof initialState>; world: SeedWorld } => {
        const world = new SeedWorld(baseConfig());
        const start = initialState(world);
        const baron = {
            name: 'Baron',
            rarity: 'uncommon' as const,
            traits: ['xmult'] as const,
            power: 12,
            edition: 'base' as const,
            cost: 8,
            synergy: 'king' as const,
        };
        return { state: { ...start, jokers: [baron] }, world };
    };

    test('a King joker turns the deck into a King build', () => {
        const { state, world } = baronState();
        expect(focusOf(state)).toBe('king');
        const plan = planOverview(state, world);
        expect(plan.archetype).toBe('king');
        expect(plan.label).toBe('King build');
        expect(plan.anchor).toBe('Baron');
        expect(plan.trigger).toContain('Baron');
        expect(plan.base).toBe(4);
        expect(plan.target).toBeGreaterThan(plan.base);
        expect(plan.next.join(' ')).toMatch(/King/i);
        expect(state.deck.kings).toBe(4);
    });

    test('copying the card the joker reads is worth more score', () => {
        const { state } = baronState();
        const rich = {
            ...state,
            deck: applyProfileDelta(state.deck, { kings: 12, faces: 12, odd: 12 }),
            deckSize: state.deckSize + 12,
        };
        expect(matchingCards(rich.deck, 'king')).toBe(16);
        expect(blindScore(rich)).toBeGreaterThan(blindScore(state) * 1.5);
        // and the composition is worth more than the same cards thrown in blind
        const random = {
            ...state,
            deck: applyProfileDelta(state.deck, { even: 12 }),
            deckSize: state.deckSize + 12,
        };
        expect(blindScore(rich)).toBeGreaterThan(blindScore(random));
    });

    test('packs stock the copies the plan is hunting for', () => {
        const { state, world } = baronState();
        const shopState = applyMove(state, world, { kind: 'play' });
        const offers = world.packs(shopState).flatMap(pack => pack.cards);
        const kingCards = offers.filter(card => card.synergy === 'king');
        expect(kingCards.length).toBeGreaterThan(0);
        expect(kingCards[0].label).toMatch(/King/i);
        expect(kingCards[0].profile?.kings).toBeGreaterThan(0);
        // and the pack really does change the composition
        const played = applyMove(shopState, world, {
            kind: 'macro',
            steps: [
                { kind: 'leave' },
            ],
        });
        expect(played.deck.kings).toBeGreaterThanOrEqual(state.deck.kings);
    });

    test('the search reports the plan it actually ran', () => {
        const result = think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 8, breadth: 6, rollouts: 5, timeBudgetMs: 4000, selectiveRoots: 3 }));
        const plan = result.strategy;
        expect(plan.archetype).not.toBeNull();
        expect(plan.label.length).toBeGreaterThan(0);
        expect(plan.trigger.length).toBeGreaterThan(0);
        expect(plan.blurb.length).toBeGreaterThan(0);
        expect(plan.steps.length).toBeGreaterThan(0);
        expect(plan.cards).toBeGreaterThanOrEqual(plan.base);
        expect(plan.cards).toBe(matchingCards(result.finalState.deck, plan.archetype ?? 'face'));
        expect(plan.multiplier).toBeGreaterThan(1);
        expect(plan.potentialMultiplier).toBeGreaterThanOrEqual(plan.multiplier);
        expect(plan.next.length).toBeGreaterThan(0);
        // the plan is executed, not just described: the line really changes the deck
        expect(plan.cards).toBeGreaterThan(plan.base);
        expect(result.stats.planNodes).toBeGreaterThan(0);
        expect(plan.pursuit).not.toBeNull();
    }, 30000);

    test('a line with no shape joker still explains itself', () => {
        const result = think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 3, breadth: 3, rollouts: 2, timeBudgetMs: 900, selectiveRoots: 0 }));
        expect(result.strategy.label.length).toBeGreaterThan(0);
        expect(Array.isArray(result.strategy.next)).toBe(true);
    }, 20000);
});

describe('selective deepening', () => {
    test('promising openings are re-searched deeper', () => {
        const result = think(baseConfig({ seed: 'BLUEPRINT', maxAnte: 8, breadth: 5, rollouts: 4, timeBudgetMs: 3500, selectiveRoots: 3 }));
        expect(result.promisingPaths.length).toBeGreaterThan(0);
        expect(result.promisingPaths.length).toBeLessThanOrEqual(3);
        expect(result.stats.selectiveDepth).toBeGreaterThan(0);
        expect(result.stats.selectiveNodes).toBeGreaterThan(0);
        for (const path of result.promisingPaths) {
            expect(path.plies).toBeGreaterThan(0);
            expect(path.nodes).toBeGreaterThan(0);
            expect(path.visits).toBeGreaterThan(0);
            expect(path.line.length).toBeGreaterThan(0);
            expect(Number.isFinite(path.score)).toBe(true);
        }
        const adopted = result.promisingPaths.filter(path => path.adopted);
        expect(adopted.length).toBeLessThanOrEqual(1);
    });

    test('selective deepening can be switched off', () => {
        const result = think(baseConfig({ selectiveRoots: 0, maxAnte: 4 }));
        expect(result.promisingPaths).toHaveLength(0);
        expect(result.stats.selectiveNodes).toBe(0);
        expect(result.pv.length).toBeGreaterThan(0);
    });
});

describe('standalone CLI', () => {
    test('parses flags and falls back to presets', () => {
        const options = parseArgs(['--seed', 'ABC123', '--goal', 'naneinf', '--effort', 'fast', '--ante', '5']);
        expect(options.seed).toBe('ABC123');
        expect(options.goal).toBe('naneinf');
        expect(options.maxAnte).toBe(5);
        const config = toConfig(options);
        expect(config.goal).toBe('naneinf');
        expect(config.timeBudgetMs).toBe(10000);
        expect(config.selectiveRoots).toBe(2);
        expect(() => parseArgs(['--goal', 'nonsense'])).toThrow();
        // effort presets spend real time now: 10s / 30s / 90s, and 90s is the ceiling
        expect(EFFORT_PRESETS.fast.budget).toBeLessThan(EFFORT_PRESETS.balanced.budget);
        expect(EFFORT_PRESETS.balanced.budget).toBeLessThan(EFFORT_PRESETS.deep.budget);
        expect(EFFORT_PRESETS.deep.budget).toBe(MAX_TIME_BUDGET_MS);
        expect(toConfig(parseArgs(['--time', '600000'])).timeBudgetMs).toBe(MAX_TIME_BUDGET_MS);
        expect(() => parseArgs(['--ante'])).toThrow();
    });

    test('parses the mid-run branch flag', () => {
        const options = parseArgs(['--seed', 'HOTEL66', '--from', '6']);
        expect(options.startAnte).toBe(6);
        expect(options.maxAnte).toBeGreaterThanOrEqual(7);
        expect(toConfig(options).startAnte).toBe(6);
        expect(() => parseArgs(['--from'])).toThrow();
    });

    test('renders a terminal report', () => {
        const result = run(['--seed', 'BLUEPRINT', '--goal', 'score', '--effort', 'fast', '--ante', '4']);
        expect(result.code).toBe(0);
        expect(result.output).toContain('Blueprint Route Engine');
        expect(result.output).toContain('ROUTE');
        expect(result.output).toContain('build');
        expect(result.output).toContain('highest ante');
        expect(result.output).toContain('ROOT CANDIDATES');
        expect(result.output).toContain('Max score');
        expect(result.output).toMatch(/STRATEGY|build/);
    });

    test('json output is machine readable', () => {
        const result = run(['--seed', 'BLUEPRINT', '--goal', 'size', '--effort', 'fast', '--ante', '3', '--json']);
        expect(result.code).toBe(0);
        const parsed = JSON.parse(result.output) as { goal: string; pv: Array<unknown>; goalMetrics: { deckSize: number } };
        expect(parsed.goal).toBe('size');
        expect(parsed.pv.length).toBeGreaterThan(0);
        expect(parsed.goalMetrics.deckSize).toBeGreaterThan(0);
    });

    test('help and bad flags are handled without throwing', () => {
        expect(run(['--help']).output).toBe(USAGE);
        expect(run(['--nope']).code).toBe(2);
    });
});

describe('formatting', () => {
    test('big scores are readable', () => {
        expect(formatScore(999)).toBe('999');
        expect(formatScore(12_345)).toContain('12,345');
        expect(formatScore(2.04e11)).toBe('2.04e11');
        expect(formatScore(NANEINF_SCORE)).toBe('naneinf');
    });
});
