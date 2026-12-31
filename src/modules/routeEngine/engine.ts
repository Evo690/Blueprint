import { ARCHETYPES, EDITION_POWER } from './content';
import {
    applyProfileDelta,
    cloneProfile,
    compositionMultiplier,
    copyLabel,
    describeDelta,
    focusOf,
    genericDelta,
    matchingCards,
    potentialMultiplier,
    supportingJokers,
} from './build';
import {
    blindScore,
    evaluate,
    goalMetrics,
    goalObjective,
    log10,
    round2,
    strength,
    verdictFor,
    winRate,
} from './evaluate';
import { Rng } from './rng';
import { BLIND_LABELS, SeedWorld } from './world';
import { moveKey, stateKey } from './types';
import type {
    AnteSummary,
    BranchPoint,
    EngineConfig,
    EngineProgress,
    EngineResult,
    GameState,
    Goal,
    Move,
    MoveAnalysis,
    OwnedJoker,
    PackCard,
    PromisingPath,
    RouteStep,
    StrategyPlan,
    StrategyStep,
} from './types';
import type { Archetype, Edition, JokerTrait, TagEffect } from './content';

const now = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

const fmtPawns = (pawns: number): string => `${pawns > 0 ? '+' : ''}${pawns.toFixed(2)}`;

const cellPrice = (cost: number): string => (cost === 0 ? 'free' : `-$${cost}`);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export function initialState(world: SeedWorld): GameState {
    return {
        ante: 1,
        blind: 0,
        phase: 'blind',
        money: world.startingMoney(),
        lives: world.deck.lives,
        jokers: [],
        handLevel: world.deck.handLevel,
        deckBonus: world.deck.deckBonus,
        deckSize: world.deck.deckSize,
        deck: cloneProfile(world.deck.profile),
        vouchers: 0,
        rerolls: 0,
        bought: [],
        packsOpened: [],
        freeJoker: false,
        freeRerolls: 0,
        pendingTag: null,
        skips: 0,
        playCount: 0,
        bossKills: 0,
        packs: 0,
        peakStrength: 0,
        peakScore: 0,
        totalScore: 0,
        spent: 0,
        earned: 0,
        dead: false,
        completed: false,
    };
}

const clone = (state: GameState): GameState => ({
    ...state,
    deck: cloneProfile(state.deck),
    jokers: state.jokers.map(j => ({ ...j, traits: j.traits.slice() })),
    bought: state.bought.slice(),
    packsOpened: state.packsOpened.slice(),
});

export function jokerCapacity(world: SeedWorld): number {
    return world.deck.jokerSlots;
}

export function canTakeJoker(world: SeedWorld, state: GameState, edition: Edition): boolean {
    if (edition === 'negative') return true;
    const used = state.jokers.filter(j => j.edition !== 'negative').length;
    return used < jokerCapacity(world);
}

export function isTerminal(state: GameState, config: EngineConfig): boolean {
    return state.dead || state.completed || state.ante > config.maxAnte;
}

// ---------------------------------------------------------------------------
// Joker helpers
// ---------------------------------------------------------------------------

function makeJoker(
    name: string,
    rarity: OwnedJoker['rarity'],
    power: number,
    traits: ReadonlyArray<JokerTrait>,
    edition: Edition,
    cost: number,
    synergy?: Archetype
): OwnedJoker {
    return { name, rarity, power: power + EDITION_POWER[edition], traits, edition, cost, synergy };
}

function freeJokerFor(world: SeedWorld, state: GameState, salt: string): OwnedJoker {
    const rng = new Rng([world.seed, 'free', salt, state.ante, state.blind, state.jokers.length]);
    const roll = rng.float();
    const rarity = roll < 0.62 ? 'common' : roll < 0.9 ? 'uncommon' : 'rare';
    const joker = rng.pick(world.rarityPool(rarity));
    return makeJoker(joker.name, joker.rarity, joker.power, joker.traits, 'base', 0, joker.synergy);
}

function weakestIndex(state: GameState): number {
    let weakest = 0;
    for (let i = 1; i < state.jokers.length; i++) {
        if (state.jokers[i].power < state.jokers[weakest].power) weakest = i;
    }
    return weakest;
}

function cardValue(card: PackCard, state?: GameState): number {
    if (card.joker) {
        const base =
            card.joker.power +
            (EDITION_POWER[(card.edition ?? 'base')] ?? 0) +
            (card.joker.rarity === 'legendary' ? 8 : 0);
        // A joker that opens a build is worth more than its stat line: it gives
        // every future card-copy a target.
        const synergy = card.joker.synergy;
        if (!synergy) return base;
        const already = state ? matchingCards(state.deck, synergy) : 4;
        const startBonus = state && focusOf(state) === synergy ? 0 : 4.5;
        return base + startBonus + Math.min(already, 16) * 0.25;
    }
    if (card.handLevels) return card.handLevels * 1.7;
    if (card.profile && card.synergy) {
        // Copies count double early (they unlock the payoff) and keep counting.
        const cards = matchingCards(
            state?.deck ?? { kings: 4, queens: 4, faces: 12, even: 20, odd: 16, suits: [13, 13, 13, 13] },
            card.synergy
        );
        const target = ARCHETYPES[card.synergy].target;
        const progress = Math.min(1, cards / target);
        return (card.deckBonus ?? 0) * 1.2 + 2.6 + (1 - progress) * 5.2;
    }
    if (card.deckBonus) return card.deckBonus * 1.2;
    if (card.money) return card.money * 0.85;
    if (card.powerBoost) return card.powerBoost;
    return 0;
}

// ---------------------------------------------------------------------------
// Move generation
//
// A move is a whole blind decision: play or skip, plus at most one purchase in
// the shop behind that blind. That keeps the tree shallow enough for the beam
// to reach ante 8 while still letting the route make real economic choices.
// ---------------------------------------------------------------------------

/**
 * Model the opening when the plan starts mid-run ("branch from ante 5"). The
 * early antes still happened, so the branch needs a believable position to start
 * from - a short survival beam plays them out deterministically instead of
 * handing the search a fresh deck.
 */
export function preludeState(world: SeedWorld, startAnte: number, budgetMs = 500): GameState {
    const target = Math.max(1, Math.min(startAnte, world.config.maxAnte));
    const root = initialState(world);
    if (target <= 1) return root;

    const started = now();
    const ctx: SearchContext = {
        world,
        config: world.config,
        goal: 'survive',
        tt: new Map<string, number>(),
        deadline: started + budgetMs,
        nodes: 0,
        rollouts: 0,
        ttHits: 0,
        linesExplored: 0,
        collapsedAtAnte: null,
        planBias: 0,
        focusOverride: null,
        highestAnte: 1,
    };

    const plies = (target - 1) * 3;
    const result = beamSearch(
        root,
        plies,
        Math.max(5, world.config.breadth),
        Math.max(3, world.config.rollouts),
        ctx
    );
    if (!result.best) return root;

    // Never hand the search a dead position: fall back to the last live state
    // along the prelude line, even if that is an earlier ante.
    let cursor = root;
    for (const move of result.best.moves) {
        const next = applyMove(cursor, world, move);
        if (next.dead) break;
        cursor = next;
    }
    return cursor;
}

export function legalMoves(state: GameState, world: SeedWorld): Array<Move> {
    if (state.dead || state.completed || state.ante > world.config.maxAnte) return [];

    const moves: Array<Move> = [];
    const play: Move = { kind: 'play' };
    const leave: Move = { kind: 'leave' };
    const afterPlay = applyMove(state, world, play);

    moves.push({ kind: 'macro', steps: [play, leave] });

    if (!afterPlay.dead) {
        const shop = world.shop(afterPlay);
        for (const offer of shop) {
            if (offer.cost > afterPlay.money) continue;
            const buy: Move = {
                kind: 'buy',
                index: offer.slot,
                name: offer.joker.name,
                cost: offer.cost,
            };
            if (canTakeJoker(world, afterPlay, offer.edition)) {
                moves.push({ kind: 'macro', steps: [play, buy, leave] });
            } else if (afterPlay.jokers.length > 0) {
                // At the joker cap: trading up is the only way to improve.
                const weakest = afterPlay.jokers[weakestIndex(afterPlay)];
                const refund = Math.floor(weakest.cost / 2);
                if (offer.cost - refund <= afterPlay.money) {
                    moves.push({
                        kind: 'macro',
                        steps: [
                            play,
                            { kind: 'sell', index: weakestIndex(afterPlay), name: weakest.name, refund },
                            buy,
                            leave,
                        ],
                    });
                }
            }
        }

        const packs = world.packs(afterPlay);
        for (const pack of packs) {
            if (pack.cost > afterPlay.money) continue;
            const ranked = pack.cards
                .map((card, index) => ({ card, index }))
                .filter(({ card }) => !card.joker || canTakeJoker(world, afterPlay, (card.edition ?? 'base')))
                .sort((a, b) => cardValue(b.card, afterPlay) - cardValue(a.card, afterPlay))
                .slice(0, 2);
            for (const { card, index } of ranked) {
                moves.push({
                    kind: 'macro',
                    steps: [
                        play,
                        {
                            kind: 'openPack',
                            index: pack.slot,
                            packKind: pack.kind,
                            pick: index,
                            label: `${pack.label}: ${card.label}`,
                            cost: pack.cost,
                        },
                        leave,
                    ],
                });
            }
        }
    }

    if (state.blind < 2) {
        moves.push({ kind: 'macro', steps: [{ kind: 'skip', tag: world.tag(state.ante, state.blind) }] });
    }

    return moves;
}

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------

function advanceBlind(state: GameState, world: SeedWorld): void {
    if (state.blind === 2) {
        if (state.ante >= world.config.maxAnte) {
            state.completed = true;
            state.phase = 'blind';
            state.peakStrength = Math.max(state.peakStrength, strength(state));
            return;
        }
        state.money += Math.min(5, Math.floor(state.money / 5)); // end of ante interest
        state.ante += 1;
        state.blind = 0;
    } else {
        state.blind += 1;
    }
    state.phase = 'blind';
    state.rerolls = 0;
    state.bought = [];
    state.packsOpened = [];
    state.freeJoker = false;
    state.freeRerolls = 0;
    state.peakStrength = Math.max(state.peakStrength, strength(state));
}

function applyTag(state: GameState, tag: TagEffect, world: SeedWorld): void {
    state.pendingTag = tag;
    switch (tag.kind) {
        case 'money':
            state.money += tag.amount;
            state.earned += tag.amount;
            break;
        case 'voucher':
            state.vouchers += tag.amount;
            break;
        case 'planet':
            state.handLevel += tag.handLevels;
            break;
        case 'deck':
            state.deckBonus += tag.deckBonus;
            state.deckSize += tag.deckBonus;
            state.deck = applyProfileDelta(state.deck, genericDelta(state.deck, tag.deckBonus));
            break;
        case 'joker':
            if (canTakeJoker(world, state, 'base')) {
                state.jokers.push(freeJokerFor(world, state, tag.tag));
            } else {
                state.money += 6;
                state.earned += 6;
            }
            break;
        case 'reroll':
            state.freeRerolls += 1;
            break;
    }
}

/** Score the blind you are standing in front of, and compound the deck. */
function bookBlind(state: GameState): void {
    const score = blindScore(state);
    state.totalScore += score;
    state.peakScore = Math.max(state.peakScore, score);
    // Deck-trait jokers keep adding cards every blind they survive.
    const growth = state.jokers.filter(j => j.traits.includes('deck')).length;
    if (growth > 0) state.deckSize += growth;
}

export function applyMove(state: GameState, world: SeedWorld, move: Move): GameState {
    if (move.kind === 'macro') {
        let current = state;
        for (const step of move.steps) {
            if (current.dead || current.completed) break;
            current = applyMove(current, world, step);
        }
        return current;
    }

    const next = clone(state);

    switch (move.kind) {
        case 'play': {
            const req = world.requirement(state.ante, state.blind);
            const str = strength(state);
            const beaten = str >= req;
            bookBlind(next);
            if (beaten) {
                const gained = world.reward(state.ante, state.blind);
                next.money += gained;
                next.earned += gained;
                next.playCount += 1;
                if (state.blind === 2) next.bossKills += 1;
            } else {
                next.lives -= 1;
                next.money = Math.max(0, next.money - 4);
                if (next.jokers.length > 0) next.jokers.splice(weakestIndex(next), 1);
                if (next.lives <= 0) next.dead = true;
            }
            next.phase = 'shop';
            next.rerolls = 0;
            next.bought = [];
            next.packsOpened = [];
            next.peakStrength = Math.max(next.peakStrength, str);
            break;
        }
        case 'skip': {
            applyTag(next, move.tag, world);
            next.skips += 1;
            advanceBlind(next, world);
            break;
        }
        case 'buy': {
            const offer = world.shop(state)[move.index];
            if (!offer || offer.cost > next.money) break;
            next.money -= offer.cost;
            next.spent += offer.cost;
            next.jokers.push(
                makeJoker(
                    offer.joker.name,
                    offer.joker.rarity,
                    offer.joker.power,
                    offer.joker.traits,
                    offer.edition,
                    offer.cost,
                    offer.joker.synergy
                )
            );
            next.bought.push(offer.slot);
            if (offer.free) next.freeJoker = false;
            next.peakStrength = Math.max(next.peakStrength, strength(next));
            break;
        }
        case 'reroll': {
            next.money -= world.rerollCost(state);
            next.spent += world.rerollCost(state);
            next.rerolls += 1;
            next.bought = [];
            next.packsOpened = [];
            if (next.freeRerolls > 0) next.freeRerolls -= 1;
            break;
        }
        case 'openPack': {
            const pack = world.packs(state)[move.index];
            const card = pack?.cards[move.pick];
            if (!pack || !card || pack.cost > next.money) break;
            next.money -= pack.cost;
            next.spent += pack.cost;
            next.packsOpened.push(pack.slot);
            next.packs += 1;
            if (card.joker) {
                next.jokers.push(
                    makeJoker(
                        card.joker.name,
                        card.joker.rarity,
                        card.joker.power,
                        card.joker.traits,
                        (card.edition ?? 'base'),
                        0,
                        card.joker.synergy
                    )
                );
            }
            if (card.money) {
                next.money += card.money;
                next.earned += card.money;
            }
            if (card.handLevels) next.handLevel += card.handLevels;
            if (card.deckBonus) next.deckBonus += card.deckBonus;
            if (card.cards) {
                next.deckSize += card.cards;
                next.deck = applyProfileDelta(
                    next.deck,
                    card.profile ?? genericDelta(next.deck, card.cards)
                );
            }
            if (card.powerBoost && next.jokers.length > 0) {
                let best = 0;
                for (let i = 1; i < next.jokers.length; i++) {
                    if (next.jokers[i].power > next.jokers[best].power) best = i;
                }
                next.jokers[best].power += card.powerBoost;
            }
            next.peakStrength = Math.max(next.peakStrength, strength(next));
            break;
        }
        case 'sell': {
            const joker = next.jokers[move.index];
            if (!joker) break;
            next.money += Math.floor(joker.cost / 2);
            next.jokers.splice(move.index, 1);
            break;
        }
        case 'leave': {
            advanceBlind(next, world);
            break;
        }
    }

    next.money = Math.round(next.money);
    return next;
}

// ---------------------------------------------------------------------------
// Descriptions
// ---------------------------------------------------------------------------

export function tagSummary(tag: TagEffect): string {
    switch (tag.kind) {
        case 'money':
            return `+$${tag.amount}`;
        case 'voucher':
            return 'free voucher';
        case 'planet':
            return `hand level +${tag.handLevels}`;
        case 'joker':
            return 'free joker';
        case 'deck':
            return `deck +${tag.deckBonus}`;
        case 'reroll':
            return 'free reroll';
    }
}

function describeMicro(move: Move, state: GameState, world: SeedWorld): { label: string; detail: string } {
    const blindName = BLIND_LABELS[state.blind] ?? 'Blind';
    switch (move.kind) {
        case 'play': {
            const req = world.requirement(state.ante, state.blind);
            const str = strength(state);
            const beats = str >= req;
            return {
                label: `Play ${blindName}`,
                detail: beats
                    ? `${str.toFixed(1)} vs ${req.toFixed(1)} · wins +$${world.reward(state.ante, state.blind)}`
                    : `${str.toFixed(1)} vs ${req.toFixed(1)} · short by ${(req - str).toFixed(1)} → lose a life`,
            };
        }
        case 'skip':
            return {
                label: `Skip ${blindName}`,
                detail: `${move.tag.tag} → ${tagSummary(move.tag)}`,
            };
        case 'buy': {
            const offer = world.shop(state).find(o => o.slot === move.index);
            const edition = offer && offer.edition !== 'base' ? ` · ${offer.edition}` : '';
            const power = offer ? offer.joker.power + EDITION_POWER[offer.edition] : 0;
            return {
                label: `Buy ${move.name}`,
                detail: `${move.cost === 0 ? 'free' : `-$${move.cost}`} · power ${power}${edition}`,
            };
        }
        case 'reroll':
            return { label: 'Reroll shop', detail: `-$${move.cost}` };
        case 'openPack': {
            const pack = world.packs(state).find(entry => entry.slot === move.index);
            const card = pack?.cards[move.pick];
            const swing =
                card?.profile && card.synergy
                    ? describeDelta(state.deck, applyProfileDelta(state.deck, card.profile), card.synergy)
                    : '';
            return {
                label: `Open ${move.label}`,
                detail: `${cellPrice(move.cost)}${swing ? ` · ${swing}` : ''}`,
            };
        }
        case 'sell':
            return { label: `Sell ${move.name}`, detail: `+$${move.refund}` };
        case 'leave':
            return { label: 'Leave shop', detail: '→ next blind' };
        case 'macro':
            return { label: 'Plan', detail: '' };
    }
}

export function describeMove(move: Move, state: GameState, world: SeedWorld): { label: string; detail: string } {
    if (move.kind !== 'macro') return describeMicro(move, state, world);

    const first = move.steps[0];
    if (!first) return { label: 'Wait', detail: '' };

    if (first.kind === 'skip') {
        const head = describeMicro(first, state, world);
        return { label: head.label, detail: `${head.detail} · no shop` };
    }

    const head = describeMicro(first, state, world);
    const purchases = move.steps.filter(step => step.kind === 'buy' || step.kind === 'openPack');
    const swaps = move.steps.some(step => step.kind === 'sell');
    if (!purchases.length) return head;

    const purchase = purchases[purchases.length - 1];
    let cursor = applyMove(state, world, first);
    for (const step of move.steps.slice(1)) {
        if (step === purchase) break;
        cursor = applyMove(cursor, world, step);
    }

    if (purchase.kind === 'buy') {
        const offer = world.shop(cursor).find(o => o.slot === purchase.index);
        const power = offer ? offer.joker.power + EDITION_POWER[offer.edition] : 0;
        const edition = offer && offer.edition !== 'base' ? ` ${offer.edition}` : '';
        return {
            label: `${head.label} → ${swaps ? 'Swap for ' : ''}${purchase.name}`,
            detail: `${head.detail} · ${purchase.cost === 0 ? 'free' : `-$${purchase.cost}`} · power ${power}${edition}`,
        };
    }

    const [packLabel, cardLabel] = purchase.label.split(':');
    return {
        label: `${head.label} → ${packLabel.trim()}${cardLabel ? `: ${cardLabel.trim()}` : ''}`,
        detail: `${head.detail} · -$${purchase.cost}`,
    };
}

function noteFor(move: Move, before: GameState, after: GameState, world: SeedWorld): string {
    const steps = move.kind === 'macro' ? move.steps : [move];
    const first = steps[0];
    const purchases = steps.filter(
        step => step.kind === 'buy' || step.kind === 'openPack' || step.kind === 'sell'
    );

    if (first?.kind === 'skip') {
        const tag = first.tag;
        switch (tag.kind) {
            case 'money':
                return 'Skipping trades tempo for cash - the right call while interest is compounding.';
            case 'voucher':
                return 'A voucher compounds for the rest of the run, worth more than one blind reward.';
            case 'joker':
                return 'A free joker without spending a dollar - strongest while the build is still empty.';
            case 'planet':
                return 'Permanent hand levels with no shop visit attached.';
            case 'deck':
                return 'Deck quality is permanent scoring and never gets taxed.';
            case 'reroll':
                return 'Free rerolls buy flexibility in the next shop.';
        }
    }

    if (purchases.length) {
        const joker = after.jokers[after.jokers.length - 1];
        const soldOrBought = purchases.some(p => p.kind === 'sell');
        if (soldOrBought) return 'Trading up: the weakest joker makes way for real power.';
        if (joker?.traits.includes('retrigger')) return 'Retriggers multiply the xmult chain - the core of any naneinf chase.';
        if (joker?.traits.includes('xmult')) return 'xmult is the currency of the late antes - priority pickup.';
        if (joker?.traits.includes('scaling')) return 'Scaling joker: it grows every ante you survive.';
        if (joker?.traits.includes('deck')) return 'Deck-trait joker: it keeps feeding the deck size every blind.';
        if (joker?.traits.includes('econ')) return 'Economy pickup that feeds interest and rerolls.';
        if (joker && joker.power >= 13) return 'Big stat stick, straight into the strength total.';
        if (joker) return 'Cheap strength now, keeps the tempo up.';
        return 'Pack pickup - better value than a full-price joker.';
    }

    if (first?.kind === 'play') {
        const req = world.requirement(before.ante, before.blind);
        const str = strength(before);
        if (str < req) return 'Desperation play: the build is under target, this bleeds a life.';
        const headroom = (str - req) / req;
        if (headroom > 0.8) return 'Free money - huge headroom over the blind target.';
        if (headroom > 0.25) return 'Comfortable clear, keeps the interest chain alive.';
        return 'Thin margin. It clears now, but the next boss gets tighter.';
    }

    return 'Banking the blind reward and moving on.';
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

interface Line {
    state: GameState;
    moves: Array<Move>;
    score: number;
    staticEval: number;
    rolloutMean: number;
}

interface SearchContext {
    world: SeedWorld;
    config: EngineConfig;
    goal: Goal;
    tt: Map<string, number>;
    deadline: number;
    nodes: number;
    rollouts: number;
    ttHits: number;
    linesExplored: number;
    collapsedAtAnte: number | null;
    /** >0 turns the beam into a plan follower (used by the plan pursuit pass) */
    planBias: number;
    /** the build the pursuit is chasing, even before the anchor joker shows up */
    focusOverride: Archetype | null;
    /** highest ante any line in the search got to */
    highestAnte: number;
}

const outOfTime = (ctx: SearchContext): boolean => now() > ctx.deadline;

/**
 * How much a move advances the build plan. The search uses this to follow a
 * plan line even when a detour looks marginally better in the short term -
 * that is the "if I find the King joker I go and make more Kings" behaviour.
 */
function planAdvanceWeight(before: GameState, after: GameState, ctx: SearchContext): number {
    const focus = ctx.focusOverride ?? focusOf(before) ?? focusOf(after);
    if (!focus) return 0;
    const gained = matchingCards(after.deck, focus) - matchingCards(before.deck, focus);
    const anchors = supportingJokers(after).length - supportingJokers(before).length;
    const focusJokers = supportingJokers(after).filter(row => row.synergy === focus).length;
    const focusJokersBefore = supportingJokers(before).filter(row => row.synergy === focus).length;
    return gained + anchors * 2.5 + (focusJokers - focusJokersBefore) * 2;
}

function staticEvalOf(state: GameState, ctx: SearchContext): number {
    const key = stateKey(state);
    const cached = ctx.tt.get(key);
    if (cached !== undefined) {
        ctx.ttHits += 1;
        return cached;
    }
    const value = goalObjective(state, ctx.world, ctx.goal);
    ctx.tt.set(key, value);
    return value;
}

function rolloutValue(state: GameState, ctx: SearchContext, rng: Rng, steps: number): number {
    let current = state;
    for (let i = 0; i < steps; i++) {
        if (current.dead || current.completed || current.ante > ctx.config.maxAnte) break;
        const moves = legalMoves(current, ctx.world);
        if (!moves.length) break;
        current = applyMove(current, ctx.world, moves[rng.int(moves.length)]);
        if (current.ante > ctx.highestAnte) ctx.highestAnte = current.ante;
    }
    return goalObjective(current, ctx.world, ctx.goal);
}

interface SampleRollout {
    score: number;
    path: Array<string>;
}

function sampleRollout(state: GameState, world: SeedWorld, rng: Rng, steps: number): SampleRollout {
    let current = state;
    const path: Array<string> = [];
    for (let i = 0; i < steps; i++) {
        if (current.dead || current.completed || current.ante > world.config.maxAnte) break;
        const moves = legalMoves(current, world);
        if (!moves.length) break;
        const move = moves[rng.int(moves.length)];
        path.push(describeMove(move, current, world).label.replace(/\s+/g, ' '));
        current = applyMove(current, world, move);
    }
    return { score: goalObjective(current, world, world.config.goal), path };
}

interface BeamResult {
    best: Line | null;
    completed: boolean;
    depthReached: number;
}

/**
 * The line a beam should report: the best *endpoint* it holds, not just the top
 * of the last ply. The beam ranks candidates by blended score while searching,
 * which is the right thing mid-search but the wrong thing to hand back - a line
 * that ends dead must never be preferred to one that finishes the run.
 */
function bestEndpoint(beam: Array<Line>, ctx: SearchContext): Line | null {
    if (!beam.length) return null;
    let best = beam[0];
    let bestValue = staticEvalOf(best.state, ctx);
    for (let i = 1; i < beam.length; i++) {
        const candidate = beam[i];
        const value = staticEvalOf(candidate.state, ctx);
        const betterAlive = best.state.dead && !candidate.state.dead;
        if (betterAlive || (!candidate.state.dead === !best.state.dead && value > bestValue)) {
            best = candidate;
            bestValue = value;
        }
    }
    return best;
}

/**
 * Beam search from any position. Every candidate move is scored by blending its
 * static evaluation with the average endpoint of a batch of random playouts.
 * Dead lines are dropped from the beam unless nothing is left alive.
 */
function beamSearch(
    rootState: GameState,
    plies: number,
    breadth: number,
    rollouts: number,
    ctx: SearchContext
): BeamResult {
    const rootScore = staticEvalOf(rootState, ctx);
    let beam: Array<Line> = [
        { state: rootState, moves: [], score: rootScore, staticEval: rootScore, rolloutMean: rootScore },
    ];
    let depthReached = 0;

    for (let ply = 0; ply < plies; ply++) {
        if (outOfTime(ctx)) return { best: bestEndpoint(beam, ctx), completed: false, depthReached };

        const candidates: Array<Line> = [];
        for (const entry of beam) {
            if (entry.state.dead || entry.state.completed || entry.state.ante > ctx.config.maxAnte) {
                candidates.push(entry);
                continue;
            }
            for (const move of legalMoves(entry.state, ctx.world)) {
                ctx.nodes += 1;
                const child = applyMove(entry.state, ctx.world, move);
                if (child.ante > ctx.highestAnte) ctx.highestAnte = child.ante;
                const childKey = stateKey(child);
                const staticValue = staticEvalOf(child, ctx);
                const bias = ctx.planBias > 0 ? ctx.planBias * planAdvanceWeight(entry.state, child, ctx) : 0;
                const rng = new Rng([ctx.world.seed, 'roll', childKey]);
                const horizon = Math.min(4, Math.max(2, ctx.config.maxAnte - Math.floor(ply / 3)));
                let sum = 0;
                for (let i = 0; i < rollouts; i++) {
                    sum += rolloutValue(child, ctx, rng, horizon);
                    ctx.rollouts += 1;
                }
                const rolloutMean = rollouts > 0 ? sum / rollouts : staticValue;
                candidates.push({
                    state: child,
                    moves: [...entry.moves, move],
                    score: (rollouts > 0 ? 0.62 * rolloutMean + 0.38 * staticValue : staticValue) + bias,
                    staticEval: staticValue,
                    rolloutMean,
                });
            }
        }

        if (!candidates.length) return { best: bestEndpoint(beam, ctx), completed: false, depthReached };

        candidates.sort((a, b) => b.score - a.score);
        ctx.linesExplored += candidates.length;
        const alive = candidates.filter(candidate => !candidate.state.dead);
        const pool = alive.length ? alive : candidates;
        if (!alive.length) ctx.collapsedAtAnte = candidates[0].state.ante;
        const seen = new Set<string>();
        const nextBeam: Array<Line> = [];
        for (const candidate of pool) {
            const key = stateKey(candidate.state);
            if (seen.has(key)) continue;
            seen.add(key);
            nextBeam.push(candidate);
            if (nextBeam.length >= breadth) break;
        }
        beam = nextBeam;
        depthReached = ply + 1;
    }

    return { best: bestEndpoint(beam, ctx), completed: true, depthReached };
}

/** Greedy lookahead value of a position: best objective reachable in `depth` decisions. */
function lookaheadValue(state: GameState, ctx: SearchContext, depth: number): number {
    if (depth <= 0 || state.dead || state.completed || state.ante > ctx.config.maxAnte) {
        return goalObjective(state, ctx.world, ctx.goal);
    }
    const moves = legalMoves(state, ctx.world);
    if (!moves.length) return goalObjective(state, ctx.world, ctx.goal);
    let best = -Infinity;
    for (const move of moves) {
        const value = lookaheadValue(applyMove(state, ctx.world, move), ctx, depth - 1);
        if (value > best) best = value;
    }
    return best;
}

/**
 * Whatever the clock did, an answer has to reach the end of the run. A partial
 * line that simply stops at ante 6 with lives in hand is not a plan - it is a
 * search that ran out of time. This walks the rest of the route with a cheap
 * deterministic lookahead so the reported route always finishes (or dies trying).
 */
function completeLine(line: Line, ctx: SearchContext): Line {
    let state = line.state;
    const moves = line.moves.slice();
    let guard = 0;
    while (!state.dead && !state.completed && state.ante <= ctx.config.maxAnte && guard < 60) {
        guard += 1;
        const legal = legalMoves(state, ctx.world);
        if (!legal.length) break;
        let bestMove = legal[0];
        let bestValue = -Infinity;
        for (const move of legal) {
            const child = applyMove(state, ctx.world, move);
            ctx.nodes += 1;
            const value = lookaheadValue(child, ctx, 1);
            if (value > bestValue) {
                bestValue = value;
                bestMove = move;
            }
        }
        state = applyMove(state, ctx.world, bestMove);
        moves.push(bestMove);
    }
    const score = goalObjective(state, ctx.world, ctx.goal);
    return { state, moves, score, staticEval: score, rolloutMean: score };
}

/** Where a line first stands at the start of an ante. */
function anteEntry(
    root: GameState,
    moves: Array<Move>,
    world: SeedWorld,
    ante: number
): { ply: number; state: GameState } | null {
    let cursor = root;
    for (let i = 0; i < moves.length; i++) {
        cursor = applyMove(cursor, world, moves[i]);
        if (cursor.dead || cursor.completed) break;
        if (cursor.ante === ante && cursor.blind === 0 && cursor.phase === 'blind') {
            return { ply: i + 1, state: cursor };
        }
    }
    return null;
}

function walkLine(start: GameState, moves: Array<Move>, world: SeedWorld): GameState {
    let cursor = start;
    for (const move of moves) {
        if (cursor.dead || cursor.completed) break;
        cursor = applyMove(cursor, world, move);
    }
    return cursor;
}

/**
 * Positions along the route worth re-evaluating: the start of each ante that the
 * line actually reached in decent shape. A chess engine re-checks a position it
 * does not like; this re-searches from these points instead of trusting the one
 * line the beam produced.
 */
function branchCandidates(
    root: GameState,
    moves: Array<Move>,
    world: SeedWorld,
    count: number
): Array<{ ante: number; ply: number; state: GameState }> {
    const rows: Array<{ ante: number; ply: number; state: GameState }> = [];
    for (let ante = 2; ante <= world.config.maxAnte - 1; ante++) {
        const entry = anteEntry(root, moves, world, ante);
        if (!entry) continue;
        const positional = evaluate(entry.state, world).total;
        const solid = positional >= -0.8 || strength(entry.state) >= world.requirement(ante, 0) * 0.95;
        if (!solid) continue;
        rows.push({ ante, ply: entry.ply, state: entry.state });
    }
    if (rows.length <= count) return rows;
    // spread the branch points across the run instead of clustering them early
    const picked: Array<{ ante: number; ply: number; state: GameState }> = [];
    for (let i = 0; i < count; i++) {
        const index = Math.round((i * (rows.length - 1)) / Math.max(1, count - 1));
        picked.push(rows[index]);
    }
    return picked.filter((row, index, list) => list.findIndex(other => other.ante === row.ante) === index);
}

/** The first build the chosen line commits to, if any. */
function focusAlongLine(root: GameState, moves: Array<Move>, world: SeedWorld): Archetype | null {
    let cursor = root;
    let focus: Archetype | null = focusOf(cursor);
    for (const move of moves) {
        cursor = applyMove(cursor, world, move);
        if (!focus) focus = focusOf(cursor);
        if (cursor.dead || cursor.completed) break;
    }
    return focus;
}

/**
 * Read the chosen line back and explain the plan it is actually running: which
 * build it committed to, when the anchor joker turned up, how much deck fixing
 * it did, what that composition is worth, and what to do next.
 */
function buildStrategy(
    root: GameState,
    finalState: GameState,
    moves: Array<Move>,
    world: SeedWorld,
    pursuit: StrategyPlan['pursuit']
): StrategyPlan {
    // Which build did the line end up holding? That is the plan. If the run never
    // held a shape joker, fall back to the first one it did hold on the way.
    let archetype: Archetype | null = focusOf(finalState);
    if (!archetype) {
        let probe = root;
        for (const move of moves) {
            probe = applyMove(probe, world, move);
            archetype = focusOf(probe);
            if (archetype) break;
        }
    }

    const steps: Array<StrategyStep> = [];
    let anchor: string | null = null;
    let anchorReads: Archetype | null = null;
    let anchorAnte = 0;
    let cursor = root;

    for (const move of moves) {
        if (cursor.dead || cursor.completed) break;
        const before = cursor;
        const after = applyMove(cursor, world, move);
        const description = describeMove(move, before, world);
        const beforeNames = new Set(before.jokers.map(j => j.name));
        const added = after.jokers.filter(j => !beforeNames.has(j.name));

        const newAnchor = added.find(j => j.synergy && (!archetype || j.synergy === archetype));
        if (newAnchor && newAnchor.synergy) {
            if (!anchor) {
                anchor = newAnchor.name;
                anchorReads = newAnchor.synergy;
                anchorAnte = before.ante;
                archetype = archetype ?? newAnchor.synergy;
            }
            steps.push({
                ante: before.ante,
                label: description.label,
                note: `${newAnchor.name} reads ${ARCHETYPES[newAnchor.synergy].reads} - commit to that shape`,
            });
        } else if (archetype && matchingCards(after.deck, archetype) > matchingCards(before.deck, archetype)) {
            steps.push({
                ante: before.ante,
                label: description.label,
                note: `${describeDelta(before.deck, after.deck, archetype)} · composition x${compositionMultiplier(after, archetype).toFixed(2)}`,
            });
        }

        cursor = after;
    }

    if (archetype && !anchor) {
        // The line may start with the anchor already in hand.
        const held = finalState.jokers.find(j => j.synergy === archetype);
        if (held && held.synergy) {
            anchor = held.name;
            anchorReads = held.synergy;
            anchorAnte = finalState.ante;
        }
    }

    if (!archetype) {
        const xmultJokers = finalState.jokers.filter(j => j.traits.includes('xmult'));
        if (xmultJokers.length > 0) {
            const retrigger = finalState.jokers.filter(j => j.traits.includes('retrigger')).length;
            return {
                archetype: null,
                label: retrigger > 1 ? 'xmult + retrigger stack' : 'xmult stack',
                blurb: retrigger
                    ? 'retriggers re-apply the xmult chain, which is how scores run away'
                    : 'stack plain xmult jokers - they multiply instead of adding',
                anchor: xmultJokers[0].name,
                trigger: `${xmultJokers.length} xmult joker${xmultJokers.length === 1 ? '' : 's'}${retrigger ? ` and ${retrigger} retrigger${retrigger === 1 ? '' : 's'}` : ''} doing the work`,
                cards: 0,
                target: 0,
                base: 0,
                multiplier: 1,
                potentialMultiplier: 1,
                steps,
                next: [
                    'add a retrigger joker (Sock and Buskin, Hanging Chad) to exponentiate the chain',
                    'a joker that reads the deck (Baron, the suit jokers) would give every copy a payoff',
                    'keep the bank above $15 so a rare xmult can be bought outright',
                ],
                pursuit,
            };
        }
        return {
            archetype: null,
            label: 'No build committed',
            blurb: 'No joker in this line reads a card shape, so the deck stays generic.',
            anchor: null,
            trigger: 'nothing to build around yet',
            cards: 0,
            target: 0,
            base: 0,
            multiplier: 1,
            potentialMultiplier: 1,
            steps,
            next: [
                'hunt a joker that reads cards (Baron, Sock and Buskin, a suit joker)',
                'keep cash for the pack that follows the first anchor',
            ],
            pursuit,
        };
    }

    const info = ARCHETYPES[archetype];
    const cards = matchingCards(finalState.deck, archetype);
    const base = matchingCards(root.deck, archetype);
    const multiplier = compositionMultiplier(finalState, archetype);
    const potential = potentialMultiplier(finalState, archetype);

    const next: Array<string> = [];
    if (cards < info.target) {
        next.push(`copy ${info.target - cards} more ${info.card}s (${copyLabel(archetype, info.target - cards, finalState.deck)})`);
    } else {
        next.push(`${cards} ${info.card}s is already past target - extra copies still multiply the chain`);
    }
    const plainXmult = finalState.jokers.filter(j => j.traits.includes('xmult') && !j.synergy).length;
    if (plainXmult === 0) next.push('add a plain xmult joker so the copies compound instead of stacking flat');
    if (finalState.money < 8) next.push('bank cash - deck-fixing packs cost $4 a visit');
    const freeSlots = Math.max(0, jokerCapacity(world) - finalState.jokers.filter(j => j.edition !== 'negative').length);
    if (freeSlots > 0) {
        next.push(`fill ${freeSlots} open joker slot${freeSlots === 1 ? '' : 's'} with ${info.label.toLowerCase()} pieces`);
    }

    const anchorReadsLabel = anchorReads ? ARCHETYPES[anchorReads].reads : info.reads;
    return {
        archetype,
        label: info.label,
        blurb: info.plan,
        anchor,
        trigger: anchor
            ? `${anchor} (${anchorReadsLabel}) in the build by ante ${anchorAnte}, deck has ${cards} ${info.card}${cards === 1 ? '' : 's'} (started at ${base})`
            : `${info.reads} - the pieces came from packs, no single anchor joker`,
        cards,
        target: info.target,
        base,
        multiplier: round2(multiplier),
        potentialMultiplier: round2(potential),
        steps: steps.slice(0, 8),
        next,
        pursuit,
    };
}

/** The build plan for a single position - used by tests and the CLI. */
export function planOverview(state: GameState, world: SeedWorld): StrategyPlan {
    return buildStrategy(state, state, [], world, null);
}

export interface ThinkOptions {
    onProgress?: (progress: EngineProgress) => void;
}

/**
 * The engine.
 *
 * 1. Iterative deepening over a beam, with random playouts attached to every
 *    candidate move, all judged by the goal objective.
 * 2. The opening moves are then ranked and the promising ones are re-searched
 *    deeper with a wider beam and a bigger rollout budget ("selective
 *    deepening") - the same trick a chess engine uses when it spends its clock
 *    on the lines that might actually win.
 */
export function think(config: EngineConfig, options: ThinkOptions = {}): EngineResult {
    const started = now();
    const world = new SeedWorld(config);
    const startAnte = Math.max(1, Math.min(config.startAnte ?? 1, config.maxAnte));
    const preludeBudget = Math.min(1500, Math.max(400, config.timeBudgetMs * 0.22));
    const root = startAnte > 1 ? preludeState(world, startAnte, preludeBudget) : initialState(world);
    const logs: Array<string> = [];
    const maxPlies = (config.maxAnte - root.ante + 1) * 3;

    const ctx: SearchContext = {
        world,
        config,
        goal: config.goal,
        tt: new Map<string, number>(),
        deadline: started + config.timeBudgetMs * 0.18,
        nodes: 0,
        rollouts: 0,
        ttHits: 0,
        linesExplored: 0,
        collapsedAtAnte: null,
        planBias: 0,
        focusOverride: null,
        highestAnte: root.ante,
    };

    if (startAnte > 1) {
        logs.push(
            `branch: antes 1-${root.ante - 1} played out by a survival beam, planning from ante ${root.ante} · ${root.jokers.length} jokers · $${root.money} · deck ${root.deckSize}`
        );
    }

    const rootScore = staticEvalOf(root, ctx);
    let best: Line = {
        state: root,
        moves: [],
        score: rootScore,
        staticEval: rootScore,
        rolloutMean: rootScore,
    };
    let completedDepth = 0;

    for (let depth = 3; depth <= maxPlies; depth += 3) {
        if (outOfTime(ctx)) break;
        const result = beamSearch(root, depth, config.breadth, config.rollouts, ctx);
        if (result.best) {
            const candidate = result.best;
            if (
                candidate.moves.length > best.moves.length ||
                (candidate.moves.length === best.moves.length && candidate.score > best.score)
            ) {
                best = candidate;
            }
        }
        if (result.completed) completedDepth = depth;

        const elapsed = now() - started;
        logs.push(
            `depth ${depth}${result.completed ? '' : ' (clock)'} · ${Math.round(elapsed)}ms · ${ctx.nodes} nodes · best ${fmtPawns(best.score)} at ply ${best.moves.length}`
        );
        options.onProgress?.({
            phase: 'deepening',
            depth,
            plies: best.moves.length,
            score: best.score,
            bestLine: best.moves.map(m => describeMove(m, root, world).label),
            logs: logs.slice(-40),
            nodes: ctx.nodes,
            rollouts: ctx.rollouts,
            elapsedMs: Math.round(elapsed),
            nodesPerSecond: elapsed > 0 ? Math.round(ctx.nodes / (elapsed / 1000)) : 0,
        });
        if (!result.completed) break;
    }

    // Opening move table, judged by the goal objective.
    let rootTable = scoreMoves(root, world, config.rollouts, config.goal, ctx);

    // ---- selective deepening ------------------------------------------------
    ctx.deadline = started + config.timeBudgetMs * 0.32;
    const selective: Array<PromisingPath> = [];
    let adoptedKey: string | null = null;
    let selectiveDepth = 0;
    let selectiveNodes = 0;
    const nodesBeforeSelective = ctx.nodes;

    const leader = rootTable[0];
    if (leader && config.selectiveRoots > 0) {
        const margin = config.goal === 'survive' ? 1.2 : 2.5;
        const promising = rootTable
            .filter(entry => entry.analysis.score >= leader.analysis.score - margin)
            .slice(0, Math.max(1, config.selectiveRoots));

        for (const candidate of promising) {
            if (outOfTime(ctx)) break;
            const child = applyMove(root, world, candidate.move);
            const nodesBefore = ctx.nodes;
            const visitsBefore = ctx.rollouts;

            options.onProgress?.({
                phase: 'selective',
                depth: maxPlies,
                plies: best.moves.length,
                score: best.score,
                bestLine: best.moves.map(m => describeMove(m, root, world).label),
                logs: logs.slice(-40),
                nodes: ctx.nodes,
                rollouts: ctx.rollouts,
                elapsedMs: Math.round(now() - started),
                nodesPerSecond: 0,
                selective: candidate.analysis.label,
            });

            const deep = beamSearch(child, maxPlies - 1, config.breadth + 2, config.rollouts + 2, ctx);
            if (!deep.best) continue;

            const line: Line = {
                state: deep.best.state,
                moves: [candidate.move, ...deep.best.moves],
                score: deep.best.score,
                staticEval: deep.best.staticEval,
                rolloutMean: deep.best.rolloutMean,
            };
            selectiveDepth = Math.max(selectiveDepth, line.moves.length);

            const pathLabels: Array<string> = [];
            let walker = root;
            for (const step of line.moves.slice(0, 4)) {
                pathLabels.push(describeMove(step, walker, world).label);
                walker = applyMove(walker, world, step);
            }

            const entry: PromisingPath = {
                key: candidate.analysis.key,
                label: candidate.analysis.label,
                detail: candidate.analysis.detail,
                score: round2(deep.best.score),
                plies: line.moves.length,
                nodes: ctx.nodes - nodesBefore,
                visits: ctx.rollouts - visitsBefore,
                line: pathLabels,
                adopted: false,
            };

            if (
                line.moves.length > best.moves.length ||
                (line.moves.length === best.moves.length && line.score > best.score)
            ) {
                best = line;
                adoptedKey = entry.key;
                logs.push(`selective: ${entry.label} · deeper search wins with ${fmtPawns(line.score)}`);
            } else {
                logs.push(`selective: ${entry.label} · ${fmtPawns(deep.best.score)} at ply ${line.moves.length}`);
            }
            selective.push(entry);
        }
    }
    for (const entry of selective) entry.adopted = entry.key === adoptedKey;
    selectiveNodes = ctx.nodes - nodesBeforeSelective;

    // ---- budget widening ----------------------------------------------------
    // A narrow beam converges long before a generous clock is gone, so the rest
    // of the budget is spent on width: widen the beam, re-search the whole
    // route, and keep the wider line only when it actually scores better. The
    // number of rounds is fixed by the budget tier (not by the wall clock) so a
    // seed still replays identically.
    const widenRounds =
        config.timeBudgetMs >= 60000 ? 5 : config.timeBudgetMs >= 20000 ? 3 : config.timeBudgetMs >= 8000 ? 2 : 0;
    const widenCap = started + config.timeBudgetMs * 0.66;
    for (let widenRound = 1; widenRound <= widenRounds; widenRound++) {
        if (now() > widenCap) break;
        const breadth = config.breadth + widenRound * 4;
        const rollouts = Math.min(40, config.rollouts + widenRound * 3);
        ctx.deadline = widenCap;
        let widened: Line | null = null;
        for (let depth = 3; depth <= maxPlies; depth += 3) {
            if (now() > widenCap) break;
            const pass = beamSearch(root, depth, breadth, rollouts, ctx);
            if (pass.best && (!widened || pass.best.moves.length >= widened.moves.length)) widened = pass.best;
            if (!pass.completed) break;
        }
        if (!widened) break;
        const endpoint = goalObjective(widened.state, world, config.goal);
        const current = goalObjective(best.state, world, config.goal);
        const longer = widened.moves.length > best.moves.length;
        if (longer || (widened.moves.length === best.moves.length && endpoint > current + 0.02)) {
            best = {
                state: widened.state,
                moves: widened.moves,
                score: endpoint,
                staticEval: endpoint,
                rolloutMean: widened.rolloutMean,
            };
            logs.push(
                `widening ${widenRound}: beam ${breadth} / ${rollouts} playouts finds ${fmtPawns(endpoint)} at ply ${widened.moves.length}${endpoint > current ? ` (+${(endpoint - current).toFixed(2)})` : ''}`
            );
        } else {
            logs.push(`widening ${widenRound}: beam ${breadth} / ${rollouts} playouts found nothing better than ${fmtPawns(current)}`);
            break;
        }
    }

    // ---- plan pursuit -------------------------------------------------------
    // Once the line has found a shape to build around, the engine stops looking
    // at everything equally and follows that build as deep as the clock allows:
    // copy the cards it reads, buy the pieces that multiply them, and only then
    // compare the result with the line it already had.
    const nodesBeforePlan = ctx.nodes;
    let pursuit: StrategyPlan['pursuit'] = null;
    const lineFocus = focusAlongLine(root, best.moves, world);
    if (lineFocus) {
        // give the plan pass its own slice before deciding whether there is time
        ctx.deadline = started + config.timeBudgetMs * 0.78;
    }
    if (lineFocus && !outOfTime(ctx)) {
        ctx.focusOverride = lineFocus;
        ctx.planBias = 2.4;
        options.onProgress?.({
            phase: 'selective',
            depth: maxPlies,
            plies: best.moves.length,
            score: best.score,
            bestLine: best.moves.map(m => describeMove(m, root, world).label),
            logs: logs.slice(-40),
            nodes: ctx.nodes,
            rollouts: ctx.rollouts,
            elapsedMs: Math.round(now() - started),
            nodesPerSecond: 0,
            selective: `plan: ${ARCHETYPES[lineFocus].label}`,
        });
        const planRun = beamSearch(root, maxPlies, config.breadth + 2, config.rollouts + 2, ctx);
        ctx.planBias = 0;
        ctx.focusOverride = null;

        if (planRun.best) {
            const endpoint = planRun.best.staticEval;
            const current = staticEvalOf(best.state, ctx);
            const longer = planRun.best.moves.length > best.moves.length;
            const adopted = longer || (planRun.best.moves.length === best.moves.length && endpoint > current);
            if (adopted) {
                best = {
                    state: planRun.best.state,
                    moves: planRun.best.moves,
                    score: endpoint,
                    staticEval: endpoint,
                    rolloutMean: planRun.best.rolloutMean,
                };
                logs.push(
                    `plan pursuit: ${ARCHETYPES[lineFocus].label} · the plan line wins with ${fmtPawns(endpoint)} at ply ${planRun.best.moves.length}`
                );
            } else {
                logs.push(
                    `plan pursuit: ${ARCHETYPES[lineFocus].label} · plan line reached ${fmtPawns(endpoint)}, main line keeps ${fmtPawns(current)}`
                );
            }
            pursuit = {
                adopted,
                score: round2(endpoint),
                plies: planRun.best.moves.length,
                nodes: ctx.nodes - nodesBeforePlan,
            };
            selectiveDepth = Math.max(selectiveDepth, planRun.best.moves.length);
        }
    }
    const planNodes = ctx.nodes - nodesBeforePlan;

    // ---- mid-route branching -------------------------------------------------
    // The line is not taken on faith: the position at the start of several antes
    // is re-searched from scratch (wider beam, fresh transposition table entry,
    // the plan bias if a build is live) and compared with the continuation the
    // main line chose. Better continuations are spliced in.
    ctx.deadline = started + config.timeBudgetMs;
    const nodesBeforeBranches = ctx.nodes;
    const branches: Array<BranchPoint> = [];
    const branchLimit = Math.max(0, Math.min(config.branches ?? 0, 6));
    if (branchLimit > 0 && !outOfTime(ctx)) {
        const targets = branchCandidates(root, best.moves, world, branchLimit).map(row => row.ante);
        for (let index = 0; index < targets.length; index++) {
            if (outOfTime(ctx)) break;
            const ante = targets[index];
            const pointsLeft = targets.length - index;
            const remaining = started + config.timeBudgetMs - now();
            if (remaining < 150) break;
            ctx.deadline = now() + remaining / pointsLeft;

            const entry = anteEntry(root, best.moves, world, ante);
            if (!entry) continue;
            const head = best.moves.slice(0, entry.ply);
            const baselineMoves = best.moves.slice(entry.ply);
            const baselineEnd = walkLine(entry.state, baselineMoves, world);
            const baseline = goalObjective(baselineEnd, world, config.goal);
            const pliesLeft = maxPlies - entry.ply;
            if (pliesLeft <= 0) continue;

            const focusAtBranch = focusOf(entry.state);
            ctx.focusOverride = focusAtBranch;
            ctx.planBias = focusAtBranch ? 1.2 : 0;
            const nodesBefore = ctx.nodes;
            const deep = beamSearch(entry.state, pliesLeft, config.breadth + 4, Math.max(2, config.rollouts - 1), ctx);
            ctx.focusOverride = null;
            ctx.planBias = 0;
            if (!deep.best) continue;

            const alternativeEnd = deep.best.state;
            const alternative = goalObjective(alternativeEnd, world, config.goal);
            const gain = alternative - baseline;
            // Only a continuation that actually goes as deep as the line it is
            // replacing is comparable - a shorter search must not "win" by dying
            // early, and it must not lose just because the clock ran out.
            const comparable = alternativeEnd.ante >= baselineEnd.ante;
            const adopted = comparable && gain > 0.02;
            if (adopted) {
                best = {
                    state: alternativeEnd,
                    moves: [...head, ...deep.best.moves],
                    score: alternative,
                    staticEval: alternative,
                    rolloutMean: deep.best.rolloutMean,
                };
                logs.push(
                    `branch ante ${ante}: the position was re-searched and the plan improved by ${fmtPawns(gain)} (${deep.best.moves.length} plies from here)`
                );
            } else {
                logs.push(
                    `branch ante ${ante}: re-search confirmed the continuation (${fmtPawns(alternative)} vs ${fmtPawns(baseline)})`
                );
            }

            const labelOf = (move: Move, before: GameState): string => describeMove(move, before, world).label;
            const baselineLabels: Array<string> = [];
            let walker = entry.state;
            for (const move of baselineMoves.slice(0, 3)) {
                baselineLabels.push(labelOf(move, walker));
                walker = applyMove(walker, world, move);
            }
            const alternativeLabels: Array<string> = [];
            walker = entry.state;
            for (const move of deep.best.moves.slice(0, 3)) {
                alternativeLabels.push(labelOf(move, walker));
                walker = applyMove(walker, world, move);
            }

            branches.push({
                ante,
                ply: entry.ply,
                eval: evaluate(entry.state, world).total,
                baseline: round2(baseline),
                alternative: round2(alternative),
                gain: round2(gain),
                label: deep.best.moves.length ? labelOf(deep.best.moves[0], entry.state) : '—',
                baselineLine: baselineLabels,
                alternativeLine: alternativeLabels,
                plies: deep.best.moves.length,
                nodes: ctx.nodes - nodesBefore,
                adopted,
                note: adopted
                    ? `re-searching this position found a better continuation (${fmtPawns(gain)})`
                    : !comparable
                      ? `the re-search could not reach ante ${baselineEnd.ante}, so the line stands`
                      : baselineEnd.dead && alternativeEnd.dead
                        ? 'every continuation loses from this position - the position is the problem'
                        : alternativeEnd.dead
                          ? 'the re-search lost the run here - the line stands'
                        : `re-searching this position found nothing better (${fmtPawns(gain)}) - the line stands`,
            });
        }
    }
    const branchNodes = ctx.nodes - nodesBeforeBranches;

    // ---- completion pass ----------------------------------------------------
    if (!best.state.dead && !best.state.completed && best.state.ante <= config.maxAnte) {
        const before = best.moves.length;
        const finished = completeLine(best, ctx);
        if (finished.moves.length > before) {
            best = finished;
            logs.push(
                `completed: the search stopped at ${before} decisions, lookahead finished the run (ante ${finished.state.ante}${finished.state.dead ? ', lost' : ', cleared'})`
            );
        }
    }

    // Final root table (deeper information can change the order).
    rootTable = scoreMoves(root, world, Math.max(3, config.rollouts), config.goal, ctx);

    // ---- principal variation ------------------------------------------------
    const pv: Array<RouteStep> = [];
    const anteSummaries: Array<AnteSummary> = [];
    let cursor = root;
    let evalBefore = evaluate(cursor, world).total;

    for (let i = 0; i < best.moves.length; i++) {
        const move = best.moves[i];
        const description = describeMove(move, cursor, world);
        const child = applyMove(cursor, world, move);
        const childEval = evaluate(child, world);
        const alternatives =
            i === 0
                ? rootTable.map(entry => entry.analysis)
                : scoreMoves(cursor, world, 0, config.goal).map(entry => entry.analysis);
        const stepStrength = strength(cursor);
        const stepRequirement = world.requirement(cursor.ante, cursor.blind);

        pv.push({
            ply: i + 1,
            ante: cursor.ante,
            blind: cursor.blind,
            phase: cursor.phase,
            key: moveKey(move),
            label: description.label,
            detail: description.detail,
            evalBefore,
            evalAfter: childEval.total,
            strength: stepStrength,
            requirement: stepRequirement,
            money: cursor.money,
            alternatives,
            note: noteFor(move, cursor, child, world),
        });

        if (!anteSummaries.some(a => a.ante === cursor.ante)) {
            anteSummaries.push({
                ante: cursor.ante,
                score: round2(childEval.total),
                strength: round2(stepStrength),
                requirement: round2(stepRequirement),
                money: cursor.money,
                jokers: cursor.jokers.map(j => j.name),
                skips: cursor.skips,
                boss: world.bossName(cursor.ante),
                blindScore: blindScore(cursor),
                deckSize: cursor.deckSize,
            });
        }

        evalBefore = childEval.total;
        cursor = child;
    }

    const finalEval = evaluate(cursor, world);
    const metrics = goalMetrics(cursor, world, config.goal);
    const strategy = buildStrategy(root, cursor, best.moves, world, pursuit);
    const finalScore = best.moves.length ? best.score : metrics.objective;

    // A few random playouts, kept so the search is auditable.
    const randomLines: Array<{ path: Array<string>; score: number }> = [];
    for (let i = 0; i < 6; i++) {
        const rng = new Rng([world.seed, 'sample', i]);
        const sample = sampleRollout(root, world, rng, Math.min(8, maxPlies));
        randomLines.push({ path: sample.path.slice(0, 5), score: round2(sample.score) });
        logs.push(
            `random line #${i + 1}: ${sample.path.slice(0, 4).join(' → ')} ⇒ ${fmtPawns(sample.score)}`
        );
    }
    logs.push(
        `line locked: ${fmtPawns(finalScore)} · ${config.goal} objective · ${pv.length} decisions · ${log10(cursor.peakScore).toFixed(2)} peak exponent`
    );

    const elapsed = Math.max(1, now() - started);

    return {
        seed: world.seed,
        seedHash: world.hash,
        config,
        goal: config.goal,
        scorePawns: round2(finalScore),
        scoreCentipawns: Math.round(finalScore * 100),
        evalPawns: finalEval.total,
        breakdown: finalEval,
        winRate: winRate(finalEval.total),
        pv,
        rootMoves: rootTable.map(entry => entry.analysis),
        promisingPaths: selective,
        branches,
        strategy,
        goalMetrics: metrics,
        evalHistory: pv.map((entry, index) => ({ ply: index + 1, eval: entry.evalAfter })),
        anteSummaries,
        stats: {
            depth: completedDepth,
            plies: best.moves.length,
            nodes: ctx.nodes,
            rollouts: ctx.rollouts,
            ttHits: ctx.ttHits,
            elapsedMs: Math.round(elapsed),
            nodesPerSecond: Math.round(ctx.nodes / (elapsed / 1000)),
            linesExplored: ctx.linesExplored,
            selectiveDepth,
            selectiveNodes,
            planNodes,
            branchNodes,
        },
        logs,
        randomLines,
        finalState: cursor,
        reachedAnte: cursor.ante,
        startAnte: root.ante,
        highestAnte: Math.max(ctx.highestAnte, cursor.ante),
        collapsedAtAnte: ctx.collapsedAtAnte,
        outcome: cursor.completed ? 'cleared' : cursor.dead ? 'died' : 'unfinished',
        verdict: verdictFor(finalEval.total),
    };
}

export interface ScoredMove {
    move: Move;
    analysis: MoveAnalysis;
}

/** Score every legal move at a position - the engine's move table. */
export function scoreMoves(
    state: GameState,
    world: SeedWorld,
    rollouts: number,
    goal: Goal,
    ctx?: SearchContext
): Array<ScoredMove> {
    const moves = legalMoves(state, world);
    if (!moves.length) return [];
    const rows: Array<ScoredMove> = [];

    for (const move of moves) {
        const child = applyMove(state, world, move);
        const key = stateKey(child);
        const staticValue = goalObjective(child, world, goal);
        const positional = evaluate(child, world).total;
        let rolloutMean = staticValue;
        if (rollouts > 0) {
            const rng = new Rng([world.seed, 'move', key]);
            let sum = 0;
            for (let i = 0; i < rollouts; i++) {
                sum += ctx ? rolloutValue(child, ctx, rng, 4) : sampleValue(child, world, rng, 4, goal);
                if (ctx) ctx.rollouts += 1;
            }
            rolloutMean = sum / rollouts;
        }
        if (ctx) ctx.nodes += 1;
        const score = rollouts > 0 ? 0.62 * rolloutMean + 0.38 * staticValue : staticValue;
        const description = describeMove(move, state, world);
        rows.push({
            move,
            analysis: {
                key: moveKey(move),
                label: description.label,
                detail: description.detail,
                score: round2(score),
                rolloutMean: round2(rolloutMean),
                staticEval: round2(staticValue),
                visits: rollouts,
                winRate: winRate(positional),
                delta: 0,
                best: false,
            },
        });
    }

    rows.sort((a, b) => b.analysis.score - a.analysis.score);
    if (rows.length) {
        rows[0].analysis.best = true;
        for (const row of rows) row.analysis.delta = round2(row.analysis.score - rows[0].analysis.score);
    }
    return rows;
}

function sampleValue(state: GameState, world: SeedWorld, rng: Rng, steps: number, goal: Goal): number {
    let current = state;
    for (let i = 0; i < steps; i++) {
        if (current.dead || current.completed || current.ante > world.config.maxAnte) break;
        const moves = legalMoves(current, world);
        if (!moves.length) break;
        current = applyMove(current, world, moves[rng.int(moves.length)]);
    }
    return goalObjective(current, world, goal);
}
