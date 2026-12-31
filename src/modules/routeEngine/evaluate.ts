import type { EvalBreakdown, GameState } from './types';
import type { SeedWorld } from './world';

export const clamp = (value: number, min: number, max: number): number =>
    Math.min(max, Math.max(min, value));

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
    // Hand levels and deck quality help, but they hit diminishing returns -
    // joker quality is what actually decides late runs.
    const raw =
        20 +
        sum +
        Math.min(state.handLevel, 18) * 1.05 +
        Math.min(state.deckBonus, 18) * 0.6 +
        state.vouchers * 1.4;
    const synergy = 1 + 0.1 * Math.min(xmult, 4) + 0.04 * Math.min(retrigger, 3);
    return raw * synergy;
}

export function nextRequirement(state: GameState, world: SeedWorld): number {
    return world.requirement(Math.min(state.ante, world.config.maxAnte), state.blind);
}

/**
 * Static evaluation, in "pawns" (x100 = centipawns, exactly like a chess
 * engine readout). Positive means the route is winning.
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
    const synergy = 0.55 * Math.min(xmult, 4) / 4 + 0.25 * Math.min(retrigger, 3) / 3;

    // 4. Consistency - spare lives and a cash cushion are insurance.
    const consistency = 0.28 * state.lives + 0.12 * clamp(state.money / 20, 0, 1);

    // 5. Risk - variance cards and thin wallets wobble.
    const risk = 0.12 * variance + (state.money < 6 ? 0.3 : 0) + (state.jokers.length === 0 ? 0.45 : 0);

    // 6. Position - board development, the chess "piece activity" term.
    const capacity = 5 + (world.deck.jokerSlots - 5);
    const filled = Math.min(state.jokers.length, capacity) / capacity;
    const position = 0.45 * filled + 0.06 * Math.min(state.ante - 1, 8) + 0.08 * Math.min(state.vouchers, 4);

    // 7. Threat - being under the very next blind target is a mate-in-N.
    const threat = -2.2 * clamp((req - str) / Math.max(1, req), 0, 1.2);

    let total = marginTerm + economy + synergy + consistency + position - risk + threat;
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
