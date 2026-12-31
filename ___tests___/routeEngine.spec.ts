import { describe, expect, test } from 'vitest';
import { think } from '../src/modules/routeEngine/engine';
import { SeedWorld } from '../src/modules/routeEngine/world';
import {
    blindScore,
    evaluate,
    formatScore,
    goalObjective,
    strength,
    winRate,
    NANEINF_SCORE,
} from '../src/modules/routeEngine/evaluate';
import { initialState } from '../src/modules/routeEngine/engine';
import { parseArgs, run, toConfig, USAGE } from '../engine/cli/report';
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
            if (goal === 'survive') {
                expect(result.scorePawns).toBeCloseTo(result.evalPawns, 1);
            } else {
                expect(result.scorePawns).not.toBeCloseTo(result.evalPawns, 3);
            }
        }
    });

    test('deck-size goal builds a bigger deck than pure survival', () => {
        const survive = runGoal('survive');
        const size = runGoal('size');
        expect(size.finalState.deckSize).toBeGreaterThan(survive.finalState.deckSize);
        expect(size.finalState.deckSize).toBeGreaterThanOrEqual(survive.finalState.deckSize);
        expect(size.goalMetrics.deckSize).toBe(size.finalState.deckSize);
    });

    test('score and naneinf goals reach a higher score exponent than survival', () => {
        const survive = runGoal('survive');
        const score = runGoal('score');
        const naneinf = runGoal('naneinf');
        expect(score.goalMetrics.log10Peak).toBeGreaterThanOrEqual(survive.goalMetrics.log10Peak);
        expect(naneinf.goalMetrics.log10Peak).toBeGreaterThanOrEqual(survive.goalMetrics.log10Peak);
        expect(score.finalState.peakScore).toBeGreaterThan(0);
        expect(naneinf.goalMetrics.naneinf).toBe(false);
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
        expect(config.timeBudgetMs).toBe(1500);
        expect(config.selectiveRoots).toBe(2);
        expect(() => parseArgs(['--goal', 'nonsense'])).toThrow();
        expect(() => parseArgs(['--ante'])).toThrow();
    });

    test('renders a terminal report', () => {
        const result = run(['--seed', 'BLUEPRINT', '--goal', 'score', '--effort', 'fast', '--ante', '4']);
        expect(result.code).toBe(0);
        expect(result.output).toContain('Blueprint Route Engine');
        expect(result.output).toContain('ROUTE');
        expect(result.output).toContain('ROOT CANDIDATES');
        expect(result.output).toContain('Max score');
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
