import { compositionMultiplier, focusOf, focusProgress, matchingCards, supportingJokers } from './build';
import type { EvalBreakdown, GameState, Goal, GoalMetrics } from './types';
import type { SeedWorld } from './world';

export const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

/** Balatro prints "naneinf" once a score stops being representable. */
export const NANEINF_SCORE = Number.MAX_VALUE;
/** log10 of the overflow point (~308.25) - the top of the naneinf chase. */
export const NANEINF_LOG10 = Math.log10(NANEINF_SCORE);

export function log10(value: number): number {
    return Math.log10(Math.max(1, value));
}

/** Jokers with a scaling trait keep growing, so they are worth more the later it gets. */
export function effectivePower(joker: { power: number; traits: ReadonlyArray<string> }, ante: number): number {
    const growth = joker.traits.includes('scaling') ? 1 + 0.09 * (ante - 1) : 1;
    return joker.power * growth;
}

/**
 * How much scoring muscle the build actually has, in the engine's own units.
 * Blind targets use the same units, which is what makes comparisons meaningful.
 */
export function strength(state: GameState): number {
    let sum = 0;
    let xmult = 0;
    let retrigger = 0;
    for (const joker of state.jokers) {
        sum += effectivePower(joker, state.ante);
        if (joker.traits.includes('xmult')) xmult++;
        if (joker.traits.includes('retrigger')) retrigger++;
    }
    // A deck that is actually made of what the jokers read hits harder.
    const focus = focusOf(state);
    const planStrength = focus
        ? Math.min(matchingCards(state.deck, focus), 34) * 0.42 * Math.min(supportingJokers(state).length, 2)
        : 0;
    const raw =
        20 +
        sum +
        planStrength +
        Math.min(state.handLevel, 18) * 1.05 +
        Math.min(state.deckBonus, 18) * 0.6 +
        state.vouchers * 1.4;
    const synergy = 1 + 0.1 * Math.min(xmult, 4) + 0.04 * Math.min(retrigger, 3);
    return raw * synergy;
}

/**
 * Projected blind score for the current build: chips x mult, with xmult stacked
 * through retriggers. This is the number the score / naneinf goals chase.
 */
export function blindScore(state: GameState): number {
    const power = strength(state);
    const chips = power * 5 + state.handLevel * 14 + state.deckSize * 0.9;
    let mult = 2;
    let xProduct = 1;
    let retriggers = 0;
    // Retriggers count no matter which build the joker belongs to - they are the
    // exponent on the xmult chain, not a xmult of their own.
    for (const joker of state.jokers) {
        if (joker.traits.includes('retrigger')) retriggers += 1;
    }
    for (const joker of state.jokers) {
        if (joker.synergy) continue; // paid for by the deck composition below
        const value = effectivePower(joker, state.ante);
        if (joker.traits.includes('mult')) mult += value * 0.55;
        if (joker.traits.includes('xmult')) xProduct *= 1 + value / 11;
    }
    // Shape jokers only pay out through the deck: a Baron is worth what the
    // Kings in the deck are worth, which is what makes duplicating them the plan.
    for (const archetype of new Set(supportingJokers(state).map(row => row.synergy))) {
        xProduct *= compositionMultiplier(state, archetype);
    }
    // Retriggers re-apply the xmult chain - that is how Balatro builds run away.
    const chain = Math.pow(xProduct, 1 + 0.6 * retriggers);
    const deckFactor = 1 + Math.max(0, state.deckSize - 52) * 0.02;
    const score = chips * mult * chain * deckFactor;
    return Number.isFinite(score) ? Math.round(score) : NANEINF_SCORE;
}

export function nextRequirement(state: GameState, world: SeedWorld): number {
    return world.requirement(Math.min(state.ante, world.config.maxAnte), state.blind);
}

/**
 * Static positional evaluation, in "pawns" (x100 = centipawns, exactly like a
 * chess engine readout). Positive means the route is winning.
 */
export function evaluate(state: GameState, world: SeedWorld): EvalBreakdown {
    const str = strength(state);
    const req = world.requirement(Math.min(state.ante, world.config.maxAnte), state.blind);

    // 1. Survival margin - the king safety of this game. Being far under the
    //    blind target is how runs actually die.
    const margin = (str - req) / Math.max(1, req);
    // Compression then a live tail: blowing the target out of the water is
    // still better than barely clearing it, but it cannot run away with the eval.
    const marginTerm = 2.4 * Math.tanh(margin * 1.1) + 0.55 * clamp(margin, 0, 2.5);

    // 2. Economy - money now, plus the interest it compounds into.
    const interest = Math.min(5, Math.floor(state.money / 5));
    const economy = 0.7 * clamp(state.money / 25, 0, 1) + 0.2 * interest;

    // 3. Synergy - xmult / retrigger stacks are worth more than their parts.
    let xmult = 0;
    let retrigger = 0;
    let variance = 0;
    for (const joker of state.jokers) {
        if (joker.traits.includes('xmult')) xmult++;
        if (joker.traits.includes('retrigger')) retrigger++;
        if (joker.traits.includes('variance')) variance++;
    }
    // A committed deck is worth more than a pile of good cards.
    const focus = focusOf(state);
    const plan = focus ? 0.5 * focusProgress(state, focus) : 0;
    const synergy = 0.55 * Math.min(xmult, 4) / 4 + 0.25 * Math.min(retrigger, 3) / 3 + plan;

    // 4. Consistency - spare lives and a cash cushion are insurance.
    const consistency = 0.28 * state.lives + 0.12 * clamp(state.money / 20, 0, 1);

    // 5. Risk - variance cards and thin wallets wobble.
    const risk = 0.12 * variance + (state.money < 6 ? 0.3 : 0) + (state.jokers.length === 0 ? 0.45 : 0);

    // 6. Position - board development, the chess "piece activity" term.
    const capacity = 5 + (world.deck.jokerSlots - 5);
    const filled = Math.min(state.jokers.length, capacity) / capacity;
    const position = 0.45 * filled + 0.06 * Math.min(state.ante - 1, 8) + 0.08 * Math.min(state.vouchers, 4);

    let total = marginTerm + economy + synergy + consistency + position - risk;

    // 7. Threat - being under the very next blind target is a mate-in-N.
    const threat = -2.2 * clamp((req - str) / Math.max(1, req), 0, 1.2);
    total += threat;

    if (state.completed) total += 0.6; // the run is banked
    if (state.dead) total -= 14;

    return {
        total: round2(total),
        margin: round2(marginTerm),
        economy: round2(economy),
        synergy: round2(synergy),
        consistency: round2(consistency),
        risk: round2(-risk + threat),
        position: round2(position),
    };
}

/**
 * The objective the search actually maximises. Every goal still cares about
 * surviving - it just trades some positional value for its own target.
 */
export function goalObjective(state: GameState, world: SeedWorld, goal: Goal): number {
    const base = evaluate(state, world).total;
    const peak = log10(state.peakScore);
    switch (goal) {
        case 'survive':
            return round2(base);
        case 'score':
            return round2(base * 0.4 + peak * 1.9);
        case 'naneinf':
            return round2(base * 0.28 + peak * 2.7);
        case 'size':
            return round2(base * 0.4 + state.deckSize * 0.08 + peak * 0.5);
    }
}

export function formatScore(value: number): string {
    if (!Number.isFinite(value) || value >= NANEINF_SCORE) return 'naneinf';
    if (value < 1000) return Math.round(value).toLocaleString('en-US');
    if (value < 1e6) return Math.round(value).toLocaleString('en-US');
    const exponent = Math.floor(Math.log10(value));
    const mantissa = value / Math.pow(10, exponent);
    return `${mantissa.toFixed(2)}e${exponent}`;
}

export function goalMetrics(state: GameState, world: SeedWorld, goal: Goal): GoalMetrics {
    const peak = state.peakScore;
    const logPeak = log10(peak);
    const naneinf = peak >= NANEINF_SCORE;
    const progress = clamp(logPeak / NANEINF_LOG10, 0, 1);
    const ordersToNaneinf = Math.max(0, NANEINF_LOG10 - logPeak);

    let headline: string;
    switch (goal) {
        case 'score':
            headline = `peak blind score ${formatScore(peak)}`;
            break;
        case 'naneinf':
            headline = naneinf
                ? 'naneinf reached'
                : `10^${logPeak.toFixed(2)} · ${ordersToNaneinf.toFixed(1)} orders short`;
            break;
        case 'size':
            headline = `${state.deckSize} cards in deck`;
            break;
        default:
            headline = `${state.jokers.length} jokers · ${state.lives} ${state.lives === 1 ? 'life' : 'lives'} left`;
            break;
    }

    return {
        goal,
        objective: goalObjective(state, world, goal),
        peakScore: peak,
        totalScore: state.totalScore,
        log10Peak: round2(logPeak),
        naneinf,
        naneinfProgress: progress,
        ordersToNaneinf: round2(ordersToNaneinf),
        deckSize: state.deckSize,
        money: state.money,
        antesCleared: Math.min(state.ante, world.config.maxAnte) - (state.completed ? 0 : 1),
        headline,
    };
}

export function round2(value: number): number {
    return Math.round(value * 100) / 100;
}

/** Engine eval -> "chance this route is the winning one". */
export function winRate(pawns: number): number {
    return 1 / (1 + Math.exp(-pawns * 0.75));
}

export function verdictFor(pawns: number): string {
    if (pawns >= 5) return 'Winning position - this line compounds hard';
    if (pawns >= 2.5) return 'Comfortable - you are ahead of the curve';
    if (pawns >= 0.8) return 'Playable - a solid but unspectacular route';
    if (pawns >= -0.8) return 'Knife edge - one bad shop and it tips over';
    if (pawns >= -3) return 'Shaky - the build falls behind the blinds';
    return 'Losing - this line collapses before the late antes';
}

export const GOAL_LABELS: Record<Goal, { label: string; blurb: string }> = {
    survive: { label: 'Survive', blurb: 'finish the run in the healthiest position' },
    score: { label: 'Max score', blurb: 'biggest single-blind score' },
    naneinf: { label: 'Naneinf', blurb: 'chase the score overflow at 1.8e308' },
    size: { label: 'Deck size', blurb: 'grow the deck while still clearing' },
};
