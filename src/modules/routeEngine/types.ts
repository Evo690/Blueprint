import type { Edition, JokerDef, JokerTrait, PackKind, Rarity, TagEffect } from './content';

export interface EngineConfig {
    seed: string;
    deck: string;
    stake: string;
    maxAnte: number;
    /** how many candidate routes survive each ply (chess engines call this the beam) */
    breadth: number;
    /** random playouts evaluated per candidate move */
    rollouts: number;
    /** hard stop so the UI never hangs */
    timeBudgetMs: number;
}

export interface OwnedJoker {
    name: string;
    rarity: Rarity;
    traits: ReadonlyArray<JokerTrait>;
    power: number;
    edition: Edition;
    cost: number;
}

export interface GameState {
    ante: number;
    /** 0 = small blind, 1 = big blind, 2 = boss blind */
    blind: number;
    phase: 'blind' | 'shop';
    money: number;
    lives: number;
    jokers: Array<OwnedJoker>;
    handLevel: number;
    deckBonus: number;
    vouchers: number;
    /** rerolls used in the shop we are standing in */
    rerolls: number;
    /** slots already bought in this shop */
    bought: Array<number>;
    /** pack slots already opened in this shop */
    packsOpened: Array<number>;
    freeJoker: boolean;
    freeRerolls: number;
    pendingTag: TagEffect | null;
    skips: number;
    playCount: number;
    bossKills: number;
    packs: number;
    peakStrength: number;
    spent: number;
    earned: number;
    dead: boolean;
    /** beat the final ante - the run is over and won */
    completed: boolean;
}

export interface ShopOffer {
    slot: number;
    joker: JokerDef;
    edition: Edition;
    cost: number;
    free: boolean;
}

export interface PackCard {
    label: string;
    joker?: JokerDef;
    edition?: Edition;
    money?: number;
    handLevels?: number;
    deckBonus?: number;
    powerBoost?: number;
}

export interface PackOffer {
    slot: number;
    kind: PackKind;
    cost: number;
    label: string;
    cards: Array<PackCard>;
}

export type Move =
    /** a blind decision bundled with what you buy in the shop behind it */
    | { kind: 'macro'; steps: Array<Move> }
    | { kind: 'play' }
    | { kind: 'skip'; tag: TagEffect }
    | { kind: 'buy'; index: number; name: string; cost: number }
    | { kind: 'reroll'; cost: number }
    | { kind: 'openPack'; index: number; packKind: PackKind; pick: number; label: string; cost: number }
    | { kind: 'sell'; index: number; name: string; refund: number }
    | { kind: 'leave' };

export function moveKey(move: Move): string {
    switch (move.kind) {
        case 'macro':
            return move.steps.map(moveKey).join('>');
        case 'play':
            return 'play';
        case 'skip':
            return `skip:${move.tag.tag}`;
        case 'buy':
            return `buy:${move.index}`;
        case 'reroll':
            return 'reroll';
        case 'openPack':
            return `pack:${move.index}:${move.pick}`;
        case 'sell':
            return `sell:${move.index}`;
        case 'leave':
            return 'leave';
    }
}

export function stateKey(state: GameState): string {
    const jokers = state.jokers
        .map(j => `${j.name}#${j.edition}`)
        .sort()
        .join(',');
    return [
        state.ante,
        state.blind,
        state.phase,
        Math.round(state.money),
        state.lives,
        state.handLevel,
        state.deckBonus,
        state.vouchers,
        state.rerolls,
        state.bought.join('.'),
        state.packsOpened.join('.'),
        state.freeJoker ? 1 : 0,
        state.freeRerolls,
        jokers,
        state.dead ? 1 : 0,
        state.completed ? 1 : 0,
    ].join('|');
}

export interface EvalBreakdown {
    total: number;
    margin: number;
    economy: number;
    synergy: number;
    consistency: number;
    risk: number;
    position: number;
}

export interface MoveAnalysis {
    key: string;
    label: string;
    detail: string;
    score: number;
    rolloutMean: number;
    staticEval: number;
    visits: number;
    winRate: number;
    delta: number;
    best: boolean;
}

export interface RouteStep {
    ply: number;
    ante: number;
    blind: number;
    phase: 'blind' | 'shop';
    key: string;
    label: string;
    detail: string;
    evalBefore: number;
    evalAfter: number;
    strength: number;
    requirement: number;
    money: number;
    alternatives: Array<MoveAnalysis>;
    note: string;
}

export interface AnteSummary {
    ante: number;
    score: number;
    strength: number;
    requirement: number;
    money: number;
    jokers: Array<string>;
    skips: number;
    boss: string;
}

export interface EngineStats {
    depth: number;
    plies: number;
    nodes: number;
    rollouts: number;
    ttHits: number;
    elapsedMs: number;
    nodesPerSecond: number;
    linesExplored: number;
}

export interface EngineResult {
    seed: string;
    seedHash: string;
    config: EngineConfig;
    scorePawns: number;
    scoreCentipawns: number;
    breakdown: EvalBreakdown;
    winRate: number;
    pv: Array<RouteStep>;
    rootMoves: Array<MoveAnalysis>;
    evalHistory: Array<{ ply: number; eval: number }>;
    anteSummaries: Array<AnteSummary>;
    stats: EngineStats;
    logs: Array<string>;
    /** random playouts sampled from the root, for the "it tried random things" panel */
    randomLines: Array<{ path: Array<string>; score: number }>;
    finalState: GameState;
    reachedAnte: number;
    /** set when every continuation the engine tried loses from this point */
    collapsedAtAnte: number | null;
    outcome: 'cleared' | 'died' | 'unfinished';
    verdict: string;
}

export interface EngineProgress {
    phase: 'searching' | 'deepening' | 'done';
    depth: number;
    plies: number;
    score: number;
    bestLine: Array<string>;
    logs: Array<string>;
    nodes: number;
    rollouts: number;
    elapsedMs: number;
    nodesPerSecond: number;
}
