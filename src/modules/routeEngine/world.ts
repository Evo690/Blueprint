import {
    BOSS_BLINDS,
    JOKERS_BY_RARITY,
    PACK_INFO,
    RARITY_COLOR,
    TAGS,
    VOUCHER_NAMES,
    rollEdition,
    shopRarityWeights,
} from './content';
import { Rng, hash32, normalizeSeed } from './rng';
import { STANDARD_PROFILE, cloneProfile, focusOf, planOffers } from './build';
import type { Edition, JokerDef, PackKind, TagEffect } from './content';
import type { DeckProfile, EngineConfig, GameState, PackCard, PackOffer, ShopOffer } from './types';

export interface DeckMods {
    startMoney: number;
    jokerSlots: number;
    handLevel: number;
    deckBonus: number;
    /** starting card count - the "deck size" goal grows this */
    deckSize: number;
    /** what the starting deck is made of */
    profile: DeckProfile;
    lives: number;
    blindReward: number;
    note: string;
}

export function deckMods(deck: string): DeckMods {
    const base: DeckMods = {
        startMoney: 4,
        jokerSlots: 5,
        handLevel: 0,
        deckBonus: 0,
        deckSize: 52,
        profile: cloneProfile(STANDARD_PROFILE),
        lives: 2,
        blindReward: 0,
        note: 'Standard deck',
    };
    switch (deck) {
        case 'Red Deck':
            return { ...base, lives: 3, note: 'Extra discard buys you one more life' };
        case 'Blue Deck':
            return { ...base, startMoney: 6, note: 'More hands = steadier economy' };
        case 'Yellow Deck':
            return { ...base, startMoney: 14, note: '+$10 start, fast interest' };
        case 'Green Deck':
            return { ...base, blindReward: 1, note: '+$1 per blind beaten' };
        case 'Black Deck':
            return { ...base, jokerSlots: 6, note: '+1 joker slot, +1 life' , lives: 3 };
        case 'Magic Deck':
            return { ...base, handLevel: 1, note: 'Starts with consumables' };
        case 'Nebula Deck':
            return { ...base, handLevel: 1, note: 'Telescope-style planet value' };
        case 'Ghost Deck':
            return { ...base, note: 'Spectrals are stronger' };
        case 'Abandoned Deck':
            return {
                ...base,
                deckBonus: 2,
                deckSize: 40,
                profile: { kings: 0, queens: 0, faces: 0, even: 20, odd: 16, suits: [10, 10, 10, 10] },
                note: 'No face cards, leaner deck',
            };
        case 'Checkered Deck':
            return {
                ...base,
                deckBonus: 3,
                profile: { ...cloneProfile(STANDARD_PROFILE), suits: [26, 26, 0, 0] },
                note: 'Two suits, flush value',
            };
        case 'Zodiac Deck':
            return { ...base, handLevel: 2, note: 'Starts with planet cards' };
        case 'Painted Deck':
            return {
                ...base,
                startMoney: 5,
                deckSize: 62,
                profile: { kings: 5, queens: 5, faces: 14, even: 24, odd: 19, suits: [16, 16, 15, 15] },
                note: '+2 hand size, bigger deck',
            };
        case 'Anaglyph Deck':
            return { ...base, note: 'Double tags when skipping' };
        case 'Plasma Deck':
            return { ...base, deckBonus: 1, note: 'Balanced chips and mult' };
        case 'Erratic Deck':
            return {
                ...base,
                deckBonus: 1,
                profile: { kings: 6, queens: 3, faces: 13, even: 22, odd: 14, suits: [14, 12, 13, 13] },
                note: 'Random ranks, high variance',
            };
        default:
            return base;
    }
}

export function stakeMods(stake: string): { requirementScale: number; startMoney: number; note: string } {
    const order = [
        'White Stake',
        'Red Stake',
        'Green Stake',
        'Black Stake',
        'Blue Stake',
        'Purple Stake',
        'Orange Stake',
        'Gold Stake',
    ];
    const index = Math.max(0, order.indexOf(stake));
    return {
        requirementScale: 1 + index * 0.035,
        startMoney: index >= 5 ? -2 : 0,
        note: index === 0 ? 'Baseline difficulty' : `+${(index * 3.5).toFixed(1)}% blind targets`,
    };
}

export const BLIND_LABELS = ['Small Blind', 'Big Blind', 'Boss Blind'] as const;

/**
 * A deterministic world for one seed. Every shop, pack and tag is a pure
 * function of (seed, ante, blind, ...) so the same route always sees the same
 * offers, no matter what order the search visits things in.
 */
export class SeedWorld {
    readonly seed: string;
    readonly config: EngineConfig;
    readonly deck: DeckMods;
    readonly stake: { requirementScale: number; startMoney: number; note: string };

    constructor(config: EngineConfig) {
        this.config = config;
        this.seed = normalizeSeed(config.seed) || 'AAAAAAA';
        this.deck = deckMods(config.deck);
        this.stake = stakeMods(config.stake);
    }

    get hash(): string {
        return hash32(this.seed).toString(16).padStart(8, '0');
    }

    startingMoney(): number {
        return Math.max(1, this.deck.startMoney + this.stake.startMoney);
    }

    requirement(ante: number, blind: number): number {
        const mult = blind === 0 ? 1 : blind === 1 ? 1.35 : 1.9;
        const raw = 20 * Math.pow(1.32, ante - 1) * mult * this.stake.requirementScale;
        return Math.round(raw * 10) / 10;
    }

    blindLabel(_ante: number, blind: number): string {
        return BLIND_LABELS[blind] ?? 'Blind';
    }

    bossName(ante: number): string {
        return BOSS_BLINDS[hash32(`${this.seed}|boss|${ante}`) % BOSS_BLINDS.length];
    }

    /** Money the blind itself pays out when beaten. */
    reward(ante: number, blind: number): number {
        const base = blind === 0 ? 3 : blind === 1 ? 4 : 5;
        return base + this.deck.blindReward + (ante >= 5 ? 1 : 0);
    }

    tag(ante: number, blind: number): TagEffect {
        const rng = new Rng([this.seed, 'tag', ante, blind]);
        const picked = rng.weighted(TAGS, t => t.weight);
        return { ...picked.effect, tag: picked.name } as TagEffect;
    }

    rerollCost(state: GameState): number {
        const base = 5 + 2 * state.rerolls - Math.min(2, Math.floor(state.vouchers / 2));
        return Math.max(0, base - state.freeRerolls * 5);
    }

    rarityPool(rarity: 'common' | 'uncommon' | 'rare' | 'legendary'): ReadonlyArray<JokerDef> {
        return JOKERS_BY_RARITY[rarity];
    }

    private rollJoker(rng: Rng, ante: number, state: GameState, luck: number): { joker: JokerDef; edition: Edition } {
        const weights = shopRarityWeights(ante, state.vouchers);
        const rarity = rng.weighted(
            ['common', 'uncommon', 'rare', 'legendary'] as const,
            rarityKey => weights[rarityKey] * (rarityKey === 'common' ? 1 : 1 + luck)
        );
        const joker = rng.pick(JOKERS_BY_RARITY[rarity]);
        const edition = rollEdition(p => rng.chance(p));
        return { joker, edition };
    }

    editionCost(edition: Edition): number {
        switch (edition) {
            case 'foil':
                return 2;
            case 'holographic':
                return 3;
            case 'polychrome':
                return 5;
            case 'negative':
                return 6;
            default:
                return 0;
        }
    }

    private shopCache = new Map<string, Array<ShopOffer>>();
    private packCache = new Map<string, Array<PackOffer>>();

    /** The shop sitting in front of you right now. */
    shop(state: GameState): Array<ShopOffer> {
        const cacheKey = `${state.ante}|${state.blind}|${state.rerolls}|${state.vouchers}`;
        const cached = this.shopCache.get(cacheKey);
        if (cached) return cached;
        const slots = 3 + (state.vouchers >= 2 ? 1 : 0);
        const rng = new Rng([this.seed, 'shop', state.ante, state.blind, state.rerolls, state.vouchers]);
        const offers: Array<ShopOffer> = [];
        for (let i = 0; i < slots; i++) {
            const { joker, edition } = this.rollJoker(rng, state.ante, state, 0.12);
            const free = state.freeJoker && i === 0;
            offers.push({
                slot: i,
                joker,
                edition,
                cost: free ? 0 : joker.cost + this.editionCost(edition),
                free,
            });
        }
        this.shopCache.set(cacheKey, offers);
        return offers;
    }

    /** Two booster packs next to the shop card row. */
    packs(state: GameState): Array<PackOffer> {
        // Packs respond to the build you are actually on, so the focus is part of
        // the seed for this shop (otherwise two routes with different jokers but
        // the same ante would be handed the same packs).
        const focus = focusOf(state);
        const cacheKey = `${state.ante}|${state.blind}|${state.rerolls}|${state.vouchers}|${focus ?? '-'}`;
        const cached = this.packCache.get(cacheKey);
        if (cached) return cached;
        const rng = new Rng([this.seed, 'packs', state.ante, state.blind, state.rerolls]);
        const kinds: Array<PackKind> = ['buffoon', 'arcana', 'celestial', 'standard', 'spectral'];
        const offers: Array<PackOffer> = [];
        for (let i = 0; i < 2; i++) {
            const kind = rng.weighted(kinds, k =>
                k === 'buffoon' ? 22 : k === 'celestial' ? 20 : k === 'arcana' ? 20 : k === 'spectral' ? 14 : 16
            );
            const info = PACK_INFO[kind];
            const count = rng.range(info.picks[0], info.picks[1]);
            const cards: Array<PackCard> = [];
            for (let c = 0; c < count; c++) {
                cards.push(this.rollPackCard(rng, kind, state, focus));
            }
            offers.push({
                slot: i,
                kind,
                cost: info.cost - (state.vouchers >= 3 ? 1 : 0),
                label: info.label,
                cards,
            });
        }
        this.packCache.set(cacheKey, offers);
        return offers;
    }

    private rollPackCard(rng: Rng, kind: PackKind, state: GameState, focus: PackCard['synergy'] | null): PackCard {
        switch (kind) {
            case 'buffoon': {
                const luck = 0.35;
                const { joker, edition } = this.rollJoker(rng, state.ante, state, luck);
                return { label: joker.name, joker, edition };
            }
            case 'celestial': {
                const levels = rng.weighted([1, 2], n => (n === 1 ? 72 : 28));
                return { label: levels === 2 ? 'Hand level +2' : 'Hand level +1', handLevels: levels };
            }
            case 'arcana': {
                if (focus && rng.chance(0.5)) {
                    const copies = rng.range(1, 3);
                    const offer = planOffers(state, focus, [copies])[0];
                    return { label: offer.label, deckBonus: copies, cards: copies, profile: offer.profile, synergy: offer.synergy };
                }
                if (rng.chance(0.4)) {
                    return { label: 'Tarot: money', money: rng.range(4, 8) };
                }
                const boost = rng.range(2, 5);
                return { label: `Tarot: +${boost} power`, powerBoost: boost };
            }
            case 'standard': {
                // A committed deck sees the card-copying tarots it is hunting for.
                if (focus && rng.chance(0.66)) {
                    const copies = rng.range(2, 4);
                    const offer = planOffers(state, focus, [copies])[0];
                    return { label: offer.label, deckBonus: copies, cards: copies, profile: offer.profile, synergy: offer.synergy };
                }
                const cards = rng.range(2, 4);
                return { label: `Deck +${cards} cards`, deckBonus: cards, cards };
            }
            case 'spectral': {
                if (rng.chance(0.16)) {
                    return { label: 'Legendary Joker', joker: rng.pick(JOKERS_BY_RARITY.legendary), edition: 'base' };
                }
                if (focus && rng.chance(0.4)) {
                    const copies = rng.range(2, 4);
                    const offer = planOffers(state, focus, [copies])[0];
                    return {
                        label: `Cryptid: ${copies} more`,
                        deckBonus: copies,
                        cards: copies,
                        profile: offer.profile,
                        synergy: offer.synergy,
                    };
                }
                const roll = rng.float();
                if (roll < 0.4) return { label: 'Spectral: money', money: rng.range(8, 16) };
                if (roll < 0.7) return { label: 'Spectral: +1 hand level', handLevels: 1 };
                return { label: 'Spectral: +power', powerBoost: rng.range(3, 6) };
            }
        }
    }

    voucherName(state: GameState): string {
        const rng = new Rng([this.seed, 'voucher', state.ante, state.blind, state.vouchers]);
        return rng.pick(VOUCHER_NAMES);
    }

    rarityColor(rarity: JokerDef['rarity']): string {
        return RARITY_COLOR[rarity];
    }
}
