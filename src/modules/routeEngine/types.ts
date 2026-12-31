import type { Archetype, Edition, JokerDef, JokerTrait, PackKind, Rarity, TagEffect } from './content';

/**
 * What the engine is trying to maximise.
 *
 * - `survive`  finish the run with the healthiest possible position
 * - `score`    highest single-blind score the route can reach
 * - `naneinf`  push the score exponent toward Balatro's overflow point (1.8e308)
 * - `size`     biggest deck you can build while still finishing
 */
export type Goal = 'survive' | 'score' | 'naneinf' | 'size';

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
    goal: Goal;
    /** how many promising opening moves get a second, deeper search */
    selectiveRoots: number;
    /**
     * Which ante to start planning from. `1` plans the whole run; `5` models the
     * opening greedily and then branches from the ante-5 position, which is what
     * you need when the run is already in progress.
     */
    startAnte: number;
    /**
     * How many positions along the chosen route get re-searched from scratch and
     * compared against the continuation the main line took - the chess-engine
     * habit of re-evaluating the position instead of trusting one line.
     */
    branches: number;
}

export interface OwnedJoker {
    name: string;
    rarity: Rarity;
    traits: ReadonlyArray<JokerTrait>;
    power: number;
    edition: Edition;
    cost: number;
    /** the build this joker wants the deck to be made of */
    synergy?: Archetype;
}

/**
 * What the deck is made of. Real runs are won by concentrating the deck on one
 * shape (Kings behind a Baron, face cards behind Sock and Buskin), so the engine
 * tracks the composition, not just the card count.
 */
export interface DeckProfile {
    kings: number;
    queens: number;
    faces: number;
    even: number;
    odd: number;
    /** hearts, diamonds, clubs, spades */
    suits: Array<number>;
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
    /** number of playing cards in the deck - the "size" goal chases this */
    deckSize: number;
    /** rank/suit composition of the deck - the build plan reads this */
    deck: DeckProfile;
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
    /** best single-blind score the route has reached */
    peakScore: number;
    /** sum of every blind score along the route */
    totalScore: number;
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
    /** playing cards added to the deck */
    cards?: number;
    /** composition change (Kings copied, deck converted to a suit, ...) */
    profile?: Partial<DeckProfile>;
    /** the build this card feeds */
    synergy?: Archetype;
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
        state.deckSize,
        `${state.deck.kings}.${state.deck.queens}.${state.deck.faces}.${state.deck.suits.join('-')}`,
        state.vouchers,
        state.rerolls,
        state.bought.join('.'),
        state.packsOpened.join('.'),
        state.freeJoker ? 1 : 0,
        state.freeRerolls,
        jokers,
        Math.round(state.peakScore),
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
    blindScore: number;
    deckSize: number;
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
    /** deepest ply reached while re-searching promising opening moves */
    selectiveDepth: number;
    selectiveNodes: number;
    /** nodes spent on the plan-biased search */
    planNodes: number;
    /** nodes spent re-searching mid-route branch positions */
    branchNodes: number;
}

export interface GoalMetrics {
    goal: Goal;
    objective: number;
    peakScore: number;
    totalScore: number;
    log10Peak: number;
    /** true when the route's score passes Balatro's overflow point */
    naneinf: boolean;
    /** 0..1 progress toward naneinf on a log scale */
    naneinfProgress: number;
    /** how many orders of magnitude are still missing */
    ordersToNaneinf: number;
    deckSize: number;
    money: number;
    antesCleared: number;
    headline: string;
}

export interface BranchPoint {
    /** ante the branch starts from */
    ante: number;
    /** how deep into the line the branch position sits */
    ply: number;
    /** positional evaluation of the branch position */
    eval: number;
    /** objective the original continuation reached from here */
    baseline: number;
    /** objective the re-searched continuation reaches */
    alternative: number;
    gain: number;
    /** first move of the re-searched line */
    label: string;
    baselineLine: Array<string>;
    alternativeLine: Array<string>;
    plies: number;
    nodes: number;
    adopted: boolean;
    note: string;
}

export interface PromisingPath {
    key: string;
    label: string;
    detail: string;
    score: number;
    /** plies the engine got through when it re-searched this opening */
    plies: number;
    nodes: number;
    visits: number;
    line: Array<string>;
    adopted: boolean;
}

export interface StrategyStep {
    ante: number;
    label: string;
    note: string;
}

export interface StrategyPlan {
    /** the build the engine committed to, if it found one */
    archetype: Archetype | null;
    label: string;
    blurb: string;
    /** the joker that made the plan make sense */
    anchor: string | null;
    trigger: string;
    /** matching cards now vs what a finished deck wants */
    cards: number;
    target: number;
    /** cards of that shape the deck started with */
    base: number;
    /** xmult the composition is currently worth */
    multiplier: number;
    /** xmult ceiling if the deck gets fully fixed */
    potentialMultiplier: number;
    /** every plan move the chosen line actually made */
    steps: Array<StrategyStep>;
    /** what the engine would do next to keep the plan going */
    next: Array<string>;
    /** the deeper plan-biased search, when it ran */
    pursuit: { adopted: boolean; score: number; plies: number; nodes: number } | null;
}

export interface EngineResult {
    seed: string;
    seedHash: string;
    config: EngineConfig;
    goal: Goal;
    /** the objective the search maximised (goal dependent) */
    scorePawns: number;
    scoreCentipawns: number;
    /** positional evaluation, independent of the goal */
    evalPawns: number;
    breakdown: EvalBreakdown;
    winRate: number;
    pv: Array<RouteStep>;
    rootMoves: Array<MoveAnalysis>;
    promisingPaths: Array<PromisingPath>;
    /** mid-route re-searches: the position was re-evaluated, not just the line trusted */
    branches: Array<BranchPoint>;
    /** the build plan the search settled on */
    strategy: StrategyPlan;
    goalMetrics: GoalMetrics;
    evalHistory: Array<{ ply: number; eval: number }>;
    anteSummaries: Array<AnteSummary>;
    stats: EngineStats;
    logs: Array<string>;
    /** random playouts sampled from the root, for the "it tried random things" panel */
    randomLines: Array<{ path: Array<string>; score: number }>;
    finalState: GameState;
    /** ante the chosen line ended on */
    reachedAnte: number;
    /** the ante the plan started from (config.startAnte) */
    startAnte: number;
    /** highest ante any explored line got to */
    highestAnte: number;
    /** set when every continuation the engine tried loses from this point */
    collapsedAtAnte: number | null;
    outcome: 'cleared' | 'died' | 'unfinished';
    verdict: string;
}

export interface EngineProgress {
    phase: 'searching' | 'deepening' | 'selective' | 'done';
    depth: number;
    plies: number;
    score: number;
    bestLine: Array<string>;
    logs: Array<string>;
    nodes: number;
    rollouts: number;
    elapsedMs: number;
    nodesPerSecond: number;
    /** root move currently being re-searched, when in the selective pass */
    selective?: string;
}
