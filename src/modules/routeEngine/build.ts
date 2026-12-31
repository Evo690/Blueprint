/**
 * Build planning ("common sense") for the Route Engine.
 *
 * A Balatro run is not won by picking the joker with the biggest number - it is
 * won by noticing what a joker *reads* and then bending the deck around it. Find
 * a Baron and the correct plan is to start duplicating Kings; find Sock and
 * Buskin and the plan is face cards; find the suit jokers and the plan is to
 * collapse the deck into one suit.
 *
 * This module owns that reasoning: what the deck is made of, which build the
 * held jokers point at, how much the composition is worth, and what a card that
 * advances the plan looks like.
 */

import { ARCHETYPES } from './content';
import type { Archetype } from './content';
import type { DeckProfile, GameState } from './types';

/** A standard 52-card deck: 4 Kings, 4 Queens, 12 faces, 20 even, 16 odd, 13 per suit. */
export const STANDARD_PROFILE: DeckProfile = {
    kings: 4,
    queens: 4,
    faces: 12,
    even: 20,
    odd: 16,
    suits: [13, 13, 13, 13],
};

export const emptyProfile = (): DeckProfile => ({
    kings: 0,
    queens: 0,
    faces: 0,
    even: 0,
    odd: 0,
    suits: [0, 0, 0, 0],
});

export function cloneProfile(profile: DeckProfile): DeckProfile {
    return {
        kings: profile.kings,
        queens: profile.queens,
        faces: profile.faces,
        even: profile.even,
        odd: profile.odd,
        suits: profile.suits.slice(),
    };
}

/** Apply a composition delta. Suit deltas are per suit; the others are counts. */
export function applyProfileDelta(base: DeckProfile, delta: Partial<DeckProfile>): DeckProfile {
    const next = cloneProfile(base);
    next.kings += delta.kings ?? 0;
    next.queens += delta.queens ?? 0;
    next.faces += delta.faces ?? 0;
    next.even += delta.even ?? 0;
    next.odd += delta.odd ?? 0;
    if (delta.suits) {
        for (let i = 0; i < 4; i++) next.suits[i] += delta.suits[i] ?? 0;
    }
    next.kings = Math.max(0, next.kings);
    next.queens = Math.max(0, next.queens);
    next.faces = Math.max(0, next.faces);
    next.even = Math.max(0, next.even);
    next.odd = Math.max(0, next.odd);
    for (let i = 0; i < 4; i++) next.suits[i] = Math.max(0, next.suits[i]);
    return next;
}

/** How many cards in the deck match a build. */
export function matchingCards(profile: DeckProfile, archetype: Archetype): number {
    switch (archetype) {
        case 'king':
            return profile.kings;
        case 'queen':
            return profile.queens;
        case 'face':
            return profile.faces;
        case 'suit':
            return Math.max(...profile.suits);
        case 'even':
            return profile.even;
        case 'odd':
            return profile.odd;
    }
}

/** Which suit the deck is deepest in - the suit build's target. */
export function dominantSuit(profile: DeckProfile): number {
    let best = 0;
    for (let i = 1; i < 4; i++) {
        if (profile.suits[i] > profile.suits[best]) best = i;
    }
    return best;
}

export interface SupportJoker {
    name: string;
    power: number;
    synergy: Archetype;
    index: number;
}

/** Every held joker that reads a deck shape. */
export function supportingJokers(state: GameState): Array<SupportJoker> {
    const rows: Array<SupportJoker> = [];
    state.jokers.forEach((joker, index) => {
        if (joker.synergy) rows.push({ name: joker.name, power: joker.power, synergy: joker.synergy, index });
    });
    return rows;
}

/**
 * The build the current jokers point at. Ties break toward the deck that is
 * already closest to ready - a Baron with 12 Kings beats a Baron with 4.
 */
export function focusOf(state: GameState): Archetype | null {
    const rows = supportingJokers(state);
    if (!rows.length) return null;
    const totals = new Map<Archetype, { weight: number; cards: number }>();
    for (const row of rows) {
        const entry = totals.get(row.synergy) ?? { weight: 0, cards: matchingCards(state.deck, row.synergy) };
        entry.weight += 6 + row.power * 0.6;
        totals.set(row.synergy, entry);
    }
    let best: Archetype | null = null;
    let bestScore = -Infinity;
    for (const [archetype, entry] of totals) {
        const info = ARCHETYPES[archetype];
        const score = entry.weight * info.efficiency + Math.min(entry.cards, info.target) * 0.45;
        if (score > bestScore) {
            bestScore = score;
            best = archetype;
        }
    }
    return best;
}

/**
 * xmult the deck composition is worth for one build: each supporting joker
 * multiplies by more the closer the deck is to being all that card.
 */
export function compositionMultiplier(state: GameState, archetype: Archetype): number {
    const rows = supportingJokers(state).filter(row => row.synergy === archetype);
    if (!rows.length) return 1;
    const cards = matchingCards(state.deck, archetype);
    const target = ARCHETYPES[archetype].target;
    // Linear while the deck is still being fixed, then accelerating: pushing
    // past the target is exactly what deep deck-fixing in Balatro does.
    const depth =
        ARCHETYPES[archetype].efficiency *
        (0.55 + 0.075 * Math.min(cards, target) + 0.16 * Math.max(0, cards - target));
    let product = 1;
    for (const row of rows) product *= 1 + (row.power / 11) * depth;
    return product;
}

/** What the same jokers would be worth with the deck fully fixed. */
export function potentialMultiplier(state: GameState, archetype: Archetype): number {
    const rows = supportingJokers(state).filter(row => row.synergy === archetype);
    if (!rows.length) return 1;
    const target = ARCHETYPES[archetype].target;
    const cards = Math.max(target + 6, matchingCards(state.deck, archetype) + 6);
    const depth =
        ARCHETYPES[archetype].efficiency *
        (0.55 + 0.075 * Math.min(cards, target) + 0.16 * Math.max(0, cards - target));
    let product = 1;
    for (const row of rows) product *= 1 + (row.power / 11) * depth;
    return product;
}

/** 0..1 - how much of the plan is already done. */
export function focusProgress(state: GameState, archetype: Archetype): number {
    const target = ARCHETYPES[archetype].target;
    return Math.min(1, matchingCards(state.deck, archetype) / target);
}

/** Composition delta for adding `count` cards of the build's shape. */
export function copyDelta(profile: DeckProfile, archetype: Archetype, count: number): Partial<DeckProfile> {
    switch (archetype) {
        case 'king':
            return { kings: count, faces: count, odd: count };
        case 'queen':
            return { queens: count, faces: count, even: count };
        case 'face':
            return { faces: count, odd: count, kings: count };
        case 'suit': {
            const suits = [0, 0, 0, 0];
            suits[dominantSuit(profile)] = count;
            return { suits };
        }
        case 'even':
            return { even: count };
        case 'odd':
            return { odd: count };
    }
}

/** Human name for "make more of this card" - the tarot that does the job. */
export function copyLabel(archetype: Archetype, count: number, profile: DeckProfile): string {
    switch (archetype) {
        case 'suit': {
            const suits = ['Hearts', 'Diamonds', 'Clubs', 'Spades'];
            return `The Star ${count} → ${suits[dominantSuit(profile)]}`;
        }
        case 'face':
            return `Death x${count} face cards`;
        case 'king':
            return `Death x${count} Kings`;
        case 'queen':
            return `Death x${count} Queens`;
        case 'even':
            return `Suit-changer ${count} even`;
        case 'odd':
            return `Suit-changer ${count} odd`;
    }
}

/** Spread generic deck additions over the ranks and suits of a real deck. */
export function genericDelta(profile: DeckProfile, count: number): Partial<DeckProfile> {
    if (count <= 0) return {};
    const suits = [0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
        let smallest = 0;
        for (let s = 1; s < 4; s++) {
            if (profile.suits[s] + suits[s] < profile.suits[smallest] + suits[smallest]) smallest = s;
        }
        suits[smallest] += 1;
    }
    return {
        kings: Math.round((count * 4) / 52),
        queens: Math.round((count * 4) / 52),
        faces: Math.round((count * 12) / 52),
        even: Math.round((count * 20) / 52),
        odd: Math.round((count * 16) / 52),
        suits,
    };
}

/** One-line description of a composition swing, e.g. "Kings 4 → 6". */
export function describeDelta(before: DeckProfile, after: DeckProfile, archetype: Archetype): string {
    const a = matchingCards(before, archetype);
    const b = matchingCards(after, archetype);
    if (a === b) return '';
    const info = ARCHETYPES[archetype];
    return `${info.card === 'card of the suit' ? 'suit' : info.card} ${a} → ${b}`;
}

export interface PlanCardOffer {
    label: string;
    cards: number;
    profile: Partial<DeckProfile>;
    synergy: Archetype;
}

/**
 * The cards a focused player is actually hunting: copies of the build's card.
 * The world uses these to stock packs, so a King build keeps seeing Death.
 */
export function planOffers(state: GameState, archetype: Archetype, sizes: Array<number>): Array<PlanCardOffer> {
    return sizes.map(cards => ({
        label: copyLabel(archetype, cards, state.deck),
        cards,
        profile: copyDelta(state.deck, archetype, cards),
        synergy: archetype,
    }));
}

/** True when a pack card pushes the deck further into the current plan. */
export function advancesPlan(before: GameState, after: GameState): boolean {
    const focus = focusOf(before);
    if (!focus) return false;
    return matchingCards(after.deck, focus) > matchingCards(before.deck, focus);
}
