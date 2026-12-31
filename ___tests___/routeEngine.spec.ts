import { describe, expect, test } from 'vitest';
import { think } from '../src/modules/routeEngine/engine';
import { SeedWorld } from '../src/modules/routeEngine/world';
import { evaluate, strength, winRate } from '../src/modules/routeEngine/evaluate';
import { initialState } from '../src/modules/routeEngine/engine';
import type { EngineConfig } from '../src/modules/routeEngine/types';

const baseConfig = (overrides: Partial<EngineConfig> = {}): EngineConfig => ({
    seed: 'BLUEPRINT',
    deck: 'Red Deck',
    stake: 'White Stake',
    maxAnte: 6,
    breadth: 5,
    rollouts: 4,
    timeBudgetMs: 4000,
    ...overrides,
});

describe('route engine', () => {
    test('same seed produces the same analysis (deterministic)', () => {
        const a = think(baseConfig());
        const b = think(baseConfig());
        expect(a.scoreCentipawns).toBe(b.scoreCentipawns);
        expect(a.pv.map(s => s.label)).toEqual(b.pv.map(s => s.label));
        expect(a.rootMoves.map(m => m.key)).toEqual(b.rootMoves.map(m => m.key));
        expect(a.stats.nodes).toBe(b.stats.nodes);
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
        expect(elapsed).toBeLessThan(9000);
        expect(result.stats.nodes).toBeGreaterThan(50);
        expect(result.pv.length).toBeGreaterThan(3);
    }, 20000);
});
