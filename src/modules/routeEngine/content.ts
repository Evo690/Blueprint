/**
 * Content tables for the Route Engine.
 *
 * Names come from Balatro's real card pools. The numbers attached to them are
 * the engine's own approximations of how much a pickup is worth to a route -
 * they exist so paths can be compared, they are not frame-accurate sim data.
 */

export type Rarity = 'common' | 'uncommon' | 'rare' | 'legendary';

export type JokerTrait =
    | 'chips'
    | 'mult'
    | 'xmult'
    | 'econ'
    | 'scaling'
    | 'retrigger'
    | 'deck'
    | 'variance'
    | 'utility';

export interface JokerDef {
    readonly name: string;
    readonly rarity: Rarity;
    readonly power: number;
    readonly traits: ReadonlyArray<JokerTrait>;
    /** base shop price before edition/rarity adjustments */
    readonly cost: number;
}

const c = (
    name: string,
    power: number,
    traits: Array<JokerTrait>,
    cost = 5
): JokerDef => ({ name, rarity: 'common', power, traits, cost });
const u = (
    name: string,
    power: number,
    traits: Array<JokerTrait>,
    cost = 7
): JokerDef => ({ name, rarity: 'uncommon', power, traits, cost });
const r = (
    name: string,
    power: number,
    traits: Array<JokerTrait>,
    cost = 10
): JokerDef => ({ name, rarity: 'rare', power, traits, cost });

export const JOKERS: ReadonlyArray<JokerDef> = [
    // ---- common -------------------------------------------------------------
    c('Joker', 5, ['mult']),
    c('Greedy Joker', 5, ['mult']),
    c('Lusty Joker', 5, ['mult']),
    c('Wrathful Joker', 5, ['mult']),
    c('Gluttonous Joker', 5, ['mult']),
    c('Jolly Joker', 5, ['mult'], 4),
    c('Zany Joker', 5, ['mult'], 4),
    c('Mad Joker', 5, ['mult'], 4),
    c('Crazy Joker', 5, ['mult'], 4),
    c('Droll Joker', 5, ['mult'], 4),
    c('Sly Joker', 5, ['chips'], 4),
    c('Wily Joker', 5, ['chips'], 4),
    c('Clever Joker', 5, ['chips'], 4),
    c('Devious Joker', 5, ['chips'], 4),
    c('Crafty Joker', 5, ['chips'], 4),
    c('Half Joker', 6, ['chips'], 5),
    c('Banner', 7, ['chips'], 5),
    c('Mystic Summit', 6, ['mult'], 5),
    c('8 Ball', 5, ['deck'], 5),
    c('Misprint', 8, ['variance'], 4),
    c('Raised Fist', 5, ['variance'], 5),
    c('Scary Face', 6, ['chips'], 4),
    c('Abstract Joker', 8, ['mult'], 5),
    c('Even Steven', 6, ['mult'], 5),
    c('Odd Todd', 6, ['chips'], 5),
    c('Scholar', 5, ['chips'], 5),
    c('Supernova', 9, ['scaling', 'mult'], 5),
    c('Ride the Bus', 9, ['scaling', 'mult'], 6),
    c('Green Joker', 8, ['scaling', 'mult'], 5),
    c('Ice Cream', 9, ['scaling', 'chips'], 5),
    c('Runner', 7, ['scaling', 'chips'], 6),
    c('Square Joker', 7, ['scaling', 'chips'], 5),
    c('Blue Joker', 7, ['scaling', 'chips'], 5),
    c('Credit Card', 4, ['econ'], 3),
    c('Golden Joker', 6, ['econ'], 6),
    c('Golden Ticket', 5, ['econ'], 5),
    c('Business Card', 4, ['econ'], 4),
    c('Egg', 4, ['econ', 'scaling'], 4),
    c('Delayed Gratification', 5, ['econ'], 4),
    c('Chaos the Clown', 4, ['utility'], 4),
    c('Marble Joker', 6, ['deck'], 6),
    c('Splash', 5, ['retrigger'], 5),
    c('Mr. Bones', 5, ['utility'], 5),

    // ---- uncommon -----------------------------------------------------------
    u('Blueprint', 15, ['xmult', 'retrigger'], 10),
    u('Brainstorm', 15, ['xmult', 'retrigger'], 10),
    u('The Duo', 13, ['xmult'], 8),
    u('The Trio', 13, ['xmult'], 8),
    u('The Family', 13, ['xmult'], 8),
    u('The Order', 13, ['xmult'], 8),
    u('The Tribe', 13, ['xmult'], 8),
    u('Vampire', 12, ['xmult', 'scaling'], 8),
    u('Baron', 12, ['xmult'], 8),
    u('Campfire', 12, ['xmult', 'scaling'], 9),
    u('Obelisk', 12, ['xmult', 'scaling'], 9),
    u('Ancient Joker', 12, ['xmult'], 8),
    u('Hologram', 11, ['xmult', 'scaling'], 8),
    u('Baseball Card', 10, ['retrigger'], 8),
    u('Hiker', 11, ['scaling', 'chips'], 8),
    u('Sock and Buskin', 10, ['retrigger'], 8),
    u('Hanging Chad', 9, ['retrigger'], 7),
    u('Midas Mask', 8, ['econ'], 7),
    u('Rocket', 8, ['econ', 'scaling'], 6),
    u("To Do List", 9, ['mult'], 7),
    u('Throwback', 10, ['scaling', 'mult'], 8),
    u('Fortune Teller', 9, ['scaling', 'mult'], 7),
    u('Flash Card', 9, ['scaling', 'mult'], 7),
    u('Ceremonial Dagger', 10, ['scaling', 'xmult'], 8),

    // ---- rare ---------------------------------------------------------------
    r('DNA', 10, ['deck'], 12),
    r('Vagabond', 13, ['econ', 'utility'], 12),
    r('Wee Joker', 11, ['scaling', 'chips'], 12),
    r('Hit the Road', 12, ['scaling', 'xmult'], 12),
    r('Stuntman', 12, ['chips'], 12),
    r('Invisible Joker', 10, ['retrigger'], 12),
    r('Drivers License', 13, ['scaling', 'xmult'], 13),
    r('Burnt Joker', 11, ['scaling', 'mult'], 12),
    r('Caino', 14, ['xmult'], 14),

    // ---- legendary ----------------------------------------------------------
    {
        name: 'Perkeo',
        rarity: 'legendary',
        power: 22,
        traits: ['xmult', 'retrigger'],
        cost: 20,
    },
    {
        name: 'Triboulet',
        rarity: 'legendary',
        power: 24,
        traits: ['xmult', 'retrigger'],
        cost: 20,
    },
    {
        name: 'Canio',
        rarity: 'legendary',
        power: 23,
        traits: ['xmult', 'scaling'],
        cost: 20,
    },
    {
        name: 'Yorick',
        rarity: 'legendary',
        power: 25,
        traits: ['xmult', 'scaling'],
        cost: 20,
    },
    {
        name: 'Chicot',
        rarity: 'legendary',
        power: 20,
        traits: ['utility', 'xmult'],
        cost: 20,
    },
];

export const JOKERS_BY_RARITY: Record<Rarity, ReadonlyArray<JokerDef>> = {
    common: JOKERS.filter(j => j.rarity === 'common'),
    uncommon: JOKERS.filter(j => j.rarity === 'uncommon'),
    rare: JOKERS.filter(j => j.rarity === 'rare'),
    legendary: JOKERS.filter(j => j.rarity === 'legendary'),
};

export const RARITY_COLOR: Record<Rarity, string> = {
    common: 'gray',
    uncommon: 'teal',
    rare: 'cyan',
    legendary: 'grape',
};

/** Shop rarity weights. Rare+ only shows up once the run has some momentum. */
export function shopRarityWeights(ante: number, vouchers: number): Record<Rarity, number> {
    return {
        common: 68 - ante * 2,
        uncommon: 24 + ante * 1.2,
        rare: 7 + ante * 0.8 + vouchers * 1.5,
        legendary: 0.35 + ante * 0.12,
    };
}

// ---------------------------------------------------------------------------
// Editions
// ---------------------------------------------------------------------------

export type Edition = 'base' | 'foil' | 'holographic' | 'polychrome' | 'negative';

export const EDITION_POWER: Record<Edition, number> = {
    base: 0,
    foil: 2,
    holographic: 3,
    polychrome: 6,
    negative: 2,
};

export const EDITION_MULT: Record<Edition, number> = {
    base: 1,
    foil: 1,
    holographic: 1,
    polychrome: 1.45,
    negative: 1,
};

export function rollEdition(rngChance: (p: number) => boolean): Edition {
    if (rngChance(0.012)) return 'negative';
    if (rngChance(0.03)) return 'polychrome';
    if (rngChance(0.05)) return 'holographic';
    if (rngChance(0.07)) return 'foil';
    return 'base';
}

// ---------------------------------------------------------------------------
// Tags (what you get for skipping a blind)
// ---------------------------------------------------------------------------

export type TagEffect =
    | { kind: 'money'; tag: string; amount: number }
    | { kind: 'voucher'; tag: string; amount: number }
    | { kind: 'planet'; tag: string; handLevels: number }
    | { kind: 'joker'; tag: string; free: true }
    | { kind: 'deck'; tag: string; deckBonus: number }
    | { kind: 'reroll'; tag: string };

export type TagEffectBody =
    | { kind: 'money'; amount: number }
    | { kind: 'voucher'; amount: number }
    | { kind: 'planet'; handLevels: number }
    | { kind: 'joker'; free: true }
    | { kind: 'deck'; deckBonus: number }
    | { kind: 'reroll' };

export const TAGS: ReadonlyArray<{ name: string; weight: number; effect: TagEffectBody }> = [
    { name: 'Investment Tag', weight: 14, effect: { kind: 'money', amount: 25 } },
    { name: 'Economy Tag', weight: 12, effect: { kind: 'money', amount: 12 } },
    { name: 'Voucher Tag', weight: 10, effect: { kind: 'voucher', amount: 1 } },
    { name: 'Buffoon Tag', weight: 9, effect: { kind: 'joker', free: true } },
    { name: 'Orbital Tag', weight: 9, effect: { kind: 'planet', handLevels: 2 } },
    { name: 'Charm Tag', weight: 8, effect: { kind: 'money', amount: 8 } },
    { name: 'Meteor Tag', weight: 7, effect: { kind: 'planet', handLevels: 1 } },
    { name: 'Standard Tag', weight: 7, effect: { kind: 'deck', deckBonus: 3 } },
    { name: 'Speed Tag', weight: 6, effect: { kind: 'money', amount: 6 } },
    { name: 'Reroll Tag', weight: 6, effect: { kind: 'reroll' } },
    { name: 'Garbage Tag', weight: 5, effect: { kind: 'money', amount: 4 } },
    { name: 'Ethereal Tag', weight: 4, effect: { kind: 'joker', free: true } },
    { name: 'Handy Tag', weight: 4, effect: { kind: 'money', amount: 10 } },
    { name: 'D6 Tag', weight: 3, effect: { kind: 'reroll' } },
    { name: 'Top-up Tag', weight: 3, effect: { kind: 'joker', free: true } },
];

// ---------------------------------------------------------------------------
// Boss blinds
// ---------------------------------------------------------------------------

export const BOSS_BLINDS: ReadonlyArray<string> = [
    'The Hook',
    'The Ox',
    'The Club',
    'The Goad',
    'The Window',
    'The Head',
    'The Plant',
    'The Serpent',
    'The Pillar',
    'The Needle',
    'The Water',
    'The Wall',
    'The House',
    'The Mark',
    'The Fish',
    'The Psychic',
    'The Eye',
    'The Tooth',
    'The Manacle',
    'The Arm',
    'The Flint',
    'The Heart',
    'The Wheel',
    'The Mouth',
    'The Violet Vessel',
    'The Crimson Heart',
    'The Cerulean Bell',
    'The Amber Acorn',
];

export const BLIND_NAMES = ['Small Blind', 'Big Blind', 'Boss Blind'] as const;

// ---------------------------------------------------------------------------
// Booster packs
// ---------------------------------------------------------------------------

export type PackKind = 'buffoon' | 'arcana' | 'celestial' | 'standard' | 'spectral';

export const PACK_INFO: Record<PackKind, { label: string; cost: number; picks: [number, number]; blurb: string }> = {
    buffoon: { label: 'Buffoon Pack', cost: 4, picks: [2, 4], blurb: 'jokers' },
    arcana: { label: 'Arcana Pack', cost: 4, picks: [3, 5], blurb: 'tarots' },
    celestial: { label: 'Celestial Pack', cost: 4, picks: [3, 5], blurb: 'planets' },
    standard: { label: 'Standard Pack', cost: 4, picks: [3, 5], blurb: 'playing cards' },
    spectral: { label: 'Spectral Pack', cost: 4, picks: [2, 4], blurb: 'spectrals' },
};

export const VOUCHER_NAMES: ReadonlyArray<string> = [
    'Overstock',
    'Clearance Sale',
    'Hone',
    'Reroll Surplus',
    'Grabber',
    'Wasteful',
    'Telescope',
    'Observatory',
    'Seed Money',
    'Blank',
    'Magic Trick',
    'Tarot Merchant',
    'Planet Merchant',
    'Hieroglyph',
];
