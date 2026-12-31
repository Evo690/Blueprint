import { EDITION_POWER } from './content';
import { evaluate, round2, strength, verdictFor, winRate } from './evaluate';
import { Rng } from './rng';
import { BLIND_LABELS, SeedWorld } from './world';
import { moveKey, stateKey } from './types';
import type {
    AnteSummary,
    EngineConfig,
    EngineProgress,
    EngineResult,
    GameState,
    Move,
    MoveAnalysis,
    OwnedJoker,
    PackCard,
    RouteStep,
} from './types';
import type { Edition, JokerTrait, TagEffect } from './content';

const now = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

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
        spent: 0,
        earned: 0,
        dead: false,
        completed: false,
    };
}

const clone = (state: GameState): GameState => ({
    ...state,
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
    cost: number
): OwnedJoker {
    return { name, rarity, power: power + EDITION_POWER[edition], traits, edition, cost };
}

function freeJokerFor(world: SeedWorld, state: GameState, salt: string): OwnedJoker {
    const rng = new Rng([world.seed, 'free', salt, state.ante, state.blind, state.jokers.length]);
    const roll = rng.float();
    const rarity = roll < 0.62 ? 'common' : roll < 0.9 ? 'uncommon' : 'rare';
    const joker = rng.pick(world.rarityPool(rarity));
    return makeJoker(joker.name, joker.rarity, joker.power, joker.traits, 'base', 0);
}

function weakestIndex(state: GameState): number {
    let weakest = 0;
    for (let i = 1; i < state.jokers.length; i++) {
        if (state.jokers[i].power < state.jokers[weakest].power) weakest = i;
    }
    return weakest;
}

function cardValue(card: PackCard): number {
    if (card.joker) {
        return (
            card.joker.power +
            (EDITION_POWER[(card.edition ?? 'base')] ?? 0) +
            (card.joker.rarity === 'legendary' ? 8 : 0)
        );
    }
    if (card.handLevels) return card.handLevels * 1.7;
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
                .sort((a, b) => cardValue(b.card) - cardValue(a.card))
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
                makeJoker(offer.joker.name, offer.joker.rarity, offer.joker.power, offer.joker.traits, offer.edition, offer.cost)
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
                        0
                    )
                );
            }
            if (card.money) {
                next.money += card.money;
                next.earned += card.money;
            }
            if (card.handLevels) next.handLevel += card.handLevels;
            if (card.deckBonus) next.deckBonus += card.deckBonus;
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
        case 'openPack':
            return { label: `Open ${move.label}`, detail: `-$${move.cost}` };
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
        if (joker?.traits.includes('xmult')) return 'xmult is the currency of the late antes - priority pickup.';
        if (joker?.traits.includes('scaling')) return 'Scaling joker: it grows every ante you survive.';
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

function rolloutValue(state: GameState, world: SeedWorld, rng: Rng, steps: number): number {
    let current = state;
    for (let i = 0; i < steps; i++) {
        if (current.dead || current.completed || current.ante > world.config.maxAnte) break;
        const moves = legalMoves(current, world);
        if (!moves.length) break;
        current = applyMove(current, world, moves[rng.int(moves.length)]);
    }
    return evaluate(current, world).total;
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
    return { score: evaluate(current, world).total, path };
}

export interface ThinkOptions {
    onProgress?: (progress: EngineProgress) => void;
}

/**
 * Iterative deepening over a beam of routes. Every candidate move gets a batch
 * of random playouts appended to it; the average of where those playouts end up
 * is blended with the static evaluation. Scores are reported in centipawns.
 */
export function think(config: EngineConfig, options: ThinkOptions = {}): EngineResult {
    const started = now();
    const world = new SeedWorld(config);
    const root = initialState(world);
    const tt = new Map<string, number>();
    const logs: Array<string> = [];

    let nodes = 0;
    let rolloutsRun = 0;
    let ttHits = 0;
    let linesExplored = 0;
    let reachedPlies = 0;

    const maxPlies = config.maxAnte * 3;
    const step = 3;
    const outOfTime = (): boolean => now() - started > config.timeBudgetMs;

    const staticEval = (state: GameState): number => {
        const key = stateKey(state);
        const cached = tt.get(key);
        if (cached !== undefined) {
            ttHits += 1;
            return cached;
        }
        const value = evaluate(state, world).total;
        tt.set(key, value);
        return value;
    };

    let best: Line = {
        state: root,
        moves: [],
        score: staticEval(root),
        staticEval: staticEval(root),
        rolloutMean: staticEval(root),
    };
    let deepest: Line | null = null;
    let collapsedAtAnte: number | null = null;

    for (let depth = step; depth <= maxPlies; depth += step) {
        if (outOfTime()) break;

        let beam: Array<Line> = [
            {
                state: root,
                moves: [],
                score: staticEval(root),
                staticEval: staticEval(root),
                rolloutMean: staticEval(root),
            },
        ];
        let beamDied = false;

        for (let ply = 0; ply < depth; ply++) {
            if (outOfTime()) {
                beamDied = true;
                break;
            }
            const candidates: Array<Line> = [];
            for (const entry of beam) {
                if (entry.state.dead || entry.state.completed || entry.state.ante > config.maxAnte) {
                    candidates.push(entry);
                    continue;
                }
                for (const move of legalMoves(entry.state, world)) {
                    nodes += 1;
                    const child = applyMove(entry.state, world, move);
                    const childKey = stateKey(child);
                    const staticValue = staticEval(child);
                    const rng = new Rng([world.seed, 'roll', childKey]);
                    const horizon = Math.min(4, Math.max(2, config.maxAnte - Math.floor(ply / 3)));
                    let sum = 0;
                    for (let i = 0; i < config.rollouts; i++) {
                        sum += rolloutValue(child, world, rng, horizon);
                        rolloutsRun += 1;
                    }
                    const rolloutMean = sum / config.rollouts;
                    candidates.push({
                        state: child,
                        moves: [...entry.moves, move],
                        score: 0.62 * rolloutMean + 0.38 * staticValue,
                        staticEval: staticValue,
                        rolloutMean,
                    });
                }
            }

            if (!candidates.length) {
                beamDied = true;
                break;
            }


            candidates.sort((a, b) => b.score - a.score);
            // Dead lines can never come back, so they only survive the cut when
            // nothing at all is still alive - that is how a lost run is reported.
            const alive = candidates.filter(candidate => !candidate.state.dead);
            const pool = alive.length ? alive : candidates;
            if (!alive.length) collapsedAtAnte = candidates[0].state.ante;
            const seen = new Set<string>();
            const nextBeam: Array<Line> = [];
            for (const candidate of pool) {
                const key = stateKey(candidate.state);
                if (seen.has(key)) continue;
                seen.add(key);
                nextBeam.push(candidate);
                if (nextBeam.length >= config.breadth) break;
            }
            beam = nextBeam;
            linesExplored += candidates.length;
            reachedPlies = Math.max(reachedPlies, ply + 1);
        }

        // Only trust an iteration that actually ran to its full depth: its head
        // is the engine's best route at that search depth, death penalty included.
        if (beam.length && !beamDied) deepest = beam[0];
        if (beam.length && (beam[0].moves.length > best.moves.length ||
            (beam[0].moves.length === best.moves.length && beam[0].score > best.score))) {
            best = beam[0];
        }

        const elapsed = now() - started;
        logs.push(
            `depth ${depth} · ${Math.round(elapsed)}ms · ${nodes} nodes · best ${fmtPawns(best.score)} at ply ${best.moves.length}`
        );
        options.onProgress?.({
            phase: 'deepening',
            depth,
            plies: best.moves.length,
            score: best.score,
            bestLine: best.moves.map(m => describeMove(m, root, world).label),
            logs: logs.slice(-40),
            nodes,
            rollouts: rolloutsRun,
            elapsedMs: Math.round(elapsed),
            nodesPerSecond: elapsed > 0 ? Math.round(nodes / (elapsed / 1000)) : 0,
        });

        if (beamDied) break;
    }

    if (deepest && deepest.moves.length >= best.moves.length) {
        best = deepest;
    } else if (deepest && best.moves.length === 0) {
        best = deepest;
    }

    // Root move table, with the full rollout budget.
    const rootMoves = scoreMoves(root, world, config.rollouts);

    // Principal variation: walk the winning line and annotate every step.
    const pv: Array<RouteStep> = [];
    const anteSummaries: Array<AnteSummary> = [];
    let cursor = root;
    let evalBefore = evaluate(cursor, world).total;

    for (let i = 0; i < best.moves.length; i++) {
        const move = best.moves[i];
        const description = describeMove(move, cursor, world);
        const child = applyMove(cursor, world, move);
        const childEval = evaluate(child, world);
        const alternatives = i === 0 ? rootMoves : scoreMoves(cursor, world, 0);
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
            });
        }

        evalBefore = childEval.total;
        cursor = child;
    }

    const finalEval = evaluate(cursor, world);
    const finalScore = best.moves.length ? best.score : finalEval.total;

    // A few random playouts, kept so the search is auditable.
    const randomLines: Array<{ path: Array<string>; score: number }> = [];
    for (let i = 0; i < 6; i++) {
        const rng = new Rng([world.seed, 'sample', i]);
        const sample = sampleRollout(root, world, rng, Math.min(8, maxPlies));
        randomLines.push({ path: sample.path.slice(0, 5), score: round2(sample.score) });
        logs.push(
            `random line #${i + 1}: ${sample.path.slice(0, 4).join(' → ')} ⇒ ${fmtPawns(sample.score)}`
        );
        rolloutsRun += 1;
    }
    logs.push(`line locked: ${fmtPawns(finalScore)} after ${pv.length} decisions`);

    const elapsed = Math.max(1, now() - started);

    return {
        seed: world.seed,
        seedHash: world.hash,
        config,
        scorePawns: round2(finalScore),
        scoreCentipawns: Math.round(finalScore * 100),
        breakdown: finalEval,
        winRate: winRate(finalScore),
        pv,
        rootMoves,
        evalHistory: pv.map((entry, index) => ({ ply: index + 1, eval: entry.evalAfter })),
        anteSummaries,
        stats: {
            depth: reachedPlies,
            plies: best.moves.length,
            nodes,
            rollouts: rolloutsRun,
            ttHits,
            elapsedMs: Math.round(elapsed),
            nodesPerSecond: Math.round(nodes / (elapsed / 1000)),
            linesExplored,
        },
        logs,
        randomLines,
        collapsedAtAnte,
        finalState: cursor,
        reachedAnte: cursor.ante,
        outcome: cursor.completed ? 'cleared' : cursor.dead ? 'died' : 'unfinished',
        verdict: verdictFor(finalScore),
    };
}

/** Score every legal move at a position - the engine's move table. */
export function scoreMoves(state: GameState, world: SeedWorld, rollouts: number): Array<MoveAnalysis> {
    const moves = legalMoves(state, world);
    if (!moves.length) return [];
    const rows: Array<MoveAnalysis> = [];

    for (const move of moves) {
        const child = applyMove(state, world, move);
        const key = stateKey(child);
        const staticValue = evaluate(child, world).total;
        let rolloutMean = staticValue;
        if (rollouts > 0) {
            const rng = new Rng([world.seed, 'move', key]);
            let sum = 0;
            for (let i = 0; i < rollouts; i++) {
                sum += rolloutValue(child, world, rng, 4);
            }
            rolloutMean = sum / rollouts;
        }
        const score = rollouts > 0 ? 0.62 * rolloutMean + 0.38 * staticValue : staticValue;
        const description = describeMove(move, state, world);
        rows.push({
            key: moveKey(move),
            label: description.label,
            detail: description.detail,
            score: round2(score),
            rolloutMean: round2(rolloutMean),
            staticEval: round2(staticValue),
            visits: rollouts,
            winRate: winRate(score),
            delta: 0,
            best: false,
        });
    }

    rows.sort((a, b) => b.score - a.score);
    if (rows.length) {
        rows[0].best = true;
        for (const row of rows) row.delta = round2(row.score - rows[0].score);
    }
    return rows;
}

function fmtPawns(pawns: number): string {
    const sign = pawns > 0 ? '+' : '';
    return `${sign}${pawns.toFixed(2)}`;
}
