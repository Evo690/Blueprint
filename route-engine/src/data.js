/*
 * Game content for the route engine.
 *
 * This is a *model* of Balatro's economy, not a frame-perfect simulator. The
 * numbers are tuned so that routes are interesting: skipping for tags competes
 * with cashing blinds, economy jokers compete with scoring jokers, and a build
 * that prints xMult outruns the escalating blind requirements.
 */

export const BLINDS = [
  { id: 'small', name: 'Small Blind', short: 'SM', reward: 3, mult: 1, skippable: true },
  { id: 'big', name: 'Big Blind', short: 'BG', reward: 4, mult: 1.5, skippable: true },
  { id: 'boss', name: 'Boss Blind', short: 'BS', reward: 5, mult: 2, skippable: false },
];

/** Base chip requirement per ante (Balatro's ramp). */
export const ANTE_BASE = [0, 300, 800, 2000, 6000, 17000, 45000, 110000, 260000];

export const MAX_ANTE = 8;
export const BASE_HANDS = 4;
export const BASE_DISCARDS = 3;
export const BASE_SLOTS = 5;
export const BASE_SHOP_SLOTS = 2;
export const BASE_INTEREST_CAP = 5;
export const BASE_REROLL_COST = 5;

/** Pair baseline at level 1. Other hands scale this by sqrt(k). */
export const HAND_BASE = { chips: 52, mult: 3, chipsPerLevel: 16, multPerLevel: 1.2 };

/**
 * Poker hands, weakest to strongest. High Card is left out: it can't be built
 * into a plan, and levelled it would outscore a level-1 Pair. `k` scales the Pair baseline (chips and
 * mult each get sqrt(k)). `unlock` is the hand level a hand needs before a run
 * can actually play it: Pair is always playable, the rest must be levelled up
 * by planets, celestial packs or tags first.
 */
export const HAND_TYPES = [
  { id: 'pair', name: 'Pair', k: 1, unlock: 1 },
  { id: 'two_pair', name: 'Two Pair', k: 1.4, unlock: 2 },
  { id: 'trips', name: 'Three of a Kind', k: 2, unlock: 3 },
  { id: 'straight', name: 'Straight', k: 2.5, unlock: 4 },
  { id: 'flush', name: 'Flush', k: 2.8, unlock: 4 },
  { id: 'full_house', name: 'Full House', k: 3.2, unlock: 4 },
  { id: 'quads', name: 'Four of a Kind', k: 4, unlock: 5 },
  { id: 'straight_flush', name: 'Straight Flush', k: 5, unlock: 6 },
  { id: 'five', name: 'Five of a Kind', k: 5.5, unlock: 6 },
  { id: 'flush_house', name: 'Flush House', k: 6, unlock: 7 },
  { id: 'flush_five', name: 'Flush Five', k: 6.5, unlock: 8 },
];
export const HAND_BY_ID = Object.fromEntries(HAND_TYPES.map((h) => [h.id, h]));

export const DECKS = [
  { id: 'red', name: 'Red Deck', blurb: '+1 discard per round', effect: { discards: 1 } },
  { id: 'blue', name: 'Blue Deck', blurb: '+1 hand per round', effect: { hands: 1 } },
  { id: 'yellow', name: 'Yellow Deck', blurb: 'Start with $10', effect: { money: 10 } },
  { id: 'green', name: 'Green Deck', blurb: 'No interest, +$2 per blind', effect: { noInterest: 1, blindBonus: 2 } },
  { id: 'black', name: 'Black Deck', blurb: '+1 joker slot', effect: { slots: 1 } },
  { id: 'checkered', name: 'Checkered Deck', blurb: 'Start at hand level 2', effect: { level: 1 } },
  { id: 'zodiac', name: 'Zodiac Deck', blurb: 'Start with a voucher', effect: { startVoucher: 1 } },
  { id: 'ghost', name: 'Ghost Deck', blurb: 'Start with a Negative joker', effect: { negative: 1 } },
];

export const STAKES = [
  { id: 'white', name: 'White Stake', blurb: 'The honest run', reqMult: 1 },
  { id: 'green', name: 'Green Stake', blurb: 'Blind requirements +8%', reqMult: 1.08 },
  { id: 'black', name: 'Black Stake', blurb: 'Blind requirements +16%', reqMult: 1.16 },
  { id: 'blue', name: 'Blue Stake', blurb: 'Blind requirements +25%', reqMult: 1.25 },
  { id: 'purple', name: 'Purple Stake', blurb: 'Blind requirements +35%', reqMult: 1.35 },
  { id: 'orange', name: 'Orange Stake', blurb: 'Blind requirements +45%', reqMult: 1.45 },
  { id: 'gold', name: 'Gold Stake', blurb: 'Blind requirements +55%', reqMult: 1.55 },
];

/**
 * Jokers. Effects are additive unless marked otherwise.
 *   chips / mult / xmult   flat scoring
 *   perJokerMult           +Mult for every joker held (synergy)
 *   perDeckChips           +Chips per card left in deck
 *   perLevelChips          +Chips per hand level
 *   scaleMult / scaleXmult / scaleEcon   growth per ante since purchase
 *   econ                   dollars per cleared blind
 *   copy                   'right' | 'leftmost' (blueprint / brainstorm)
 */
export const JOKERS = [
  { id: 'joker', name: 'Joker', rare: 'common', cost: 2, glyph: 'J', effect: { mult: 4 }, blurb: '+4 Mult' },
  { id: 'greedy', name: 'Greedy Joker', rare: 'common', cost: 5, glyph: '♥', effect: { mult: 3 }, blurb: '+3 Mult on Hearts' },
  { id: 'lusty', name: 'Lusty Joker', rare: 'common', cost: 5, glyph: '♦', effect: { mult: 3 }, blurb: '+3 Mult on Diamonds' },
  { id: 'wrathful', name: 'Wrathful Joker', rare: 'common', cost: 5, glyph: '♠', effect: { mult: 3 }, blurb: '+3 Mult on Spades' },
  { id: 'odd_todd', name: 'Odd Todd', rare: 'common', cost: 4, glyph: '3', effect: { chips: 31 }, blurb: '+31 Chips' },
  { id: 'even_steven', name: 'Even Steven', rare: 'common', cost: 4, glyph: '4', effect: { mult: 4 }, blurb: '+4 Mult' },
  { id: 'scholar', name: 'Scholar', rare: 'common', cost: 4, glyph: 'A', effect: { chips: 20, mult: 4 }, blurb: '+20 Chips, +4 Mult' },
  { id: 'scary_face', name: 'Scary Face', rare: 'common', cost: 4, glyph: 'K', effect: { chips: 30 }, blurb: '+30 Chips' },
  { id: 'golden', name: 'Golden Joker', rare: 'common', cost: 6, glyph: '$', effect: { econ: 4 }, blurb: 'Earn $4 per blind' },
  { id: 'business', name: 'Business Card', rare: 'common', cost: 4, glyph: '$$', effect: { econ: 2 }, blurb: 'Earn $2 per blind' },
  { id: 'egg', name: 'Egg', rare: 'common', cost: 4, glyph: '◍', effect: { econ: 1, sellBonus: 3 }, blurb: '$1 per blind, grows when sold' },

  { id: 'abstract', name: 'Abstract Joker', rare: 'uncommon', cost: 4, glyph: '⧉', effect: { perJokerMult: 3 }, blurb: '+3 Mult per joker' },
  { id: 'blue_joker', name: 'Blue Joker', rare: 'uncommon', cost: 5, glyph: '◈', effect: { perDeckChips: 2 }, blurb: '+2 Chips per deck card' },
  { id: 'half_joker', name: 'Half Joker', rare: 'uncommon', cost: 6, glyph: '◐', effect: { chips: 40 }, blurb: '+40 Chips' },
  { id: 'supernova', name: 'Supernova', rare: 'uncommon', cost: 5, glyph: '✳', effect: { mult: 5, scaleMult: 1.5 }, blurb: '+1 Mult per hand played, forever' },
  { id: 'green_joker', name: 'Green Joker', rare: 'uncommon', cost: 6, glyph: '◆', effect: { mult: 4, scaleMult: 2.2 }, blurb: 'Gains +5 Mult per ante' },
  { id: 'ride_bus', name: 'Ride the Bus', rare: 'uncommon', cost: 6, glyph: '🚌', effect: { mult: 3, scaleMult: 2.6 }, blurb: 'Gains +6 Mult per ante' },
  { id: 'hologram', name: 'Hologram', rare: 'uncommon', cost: 8, glyph: '⬡', effect: { xmult: 1.1, scaleXmult: 0.1 }, blurb: 'xMult grows each ante' },
  { id: 'card_sharp', name: 'Card Sharp', rare: 'uncommon', cost: 6, glyph: '✂', effect: { xmult: 1.6 }, blurb: 'x1.6 Mult' },
  { id: 'rocket', name: 'Rocket', rare: 'uncommon', cost: 6, glyph: '⇈', effect: { econ: 1, scaleEcon: 1 }, blurb: 'Earn $1 more per blind each ante' },
  { id: 'to_the_moon', name: 'To the Moon', rare: 'uncommon', cost: 5, glyph: '☾', effect: { interest: 1 }, blurb: '+$1 interest per $5 held' },

  { id: 'blackboard', name: 'Blackboard', rare: 'rare', cost: 8, glyph: '▣', effect: { xmult: 2.2 }, blurb: 'x2.2 Mult' },
  { id: 'cavendish', name: 'Cavendish', rare: 'rare', cost: 6, glyph: '◆', effect: { xmult: 3 }, blurb: 'x3 Mult' },
  { id: 'baron', name: 'Baron', rare: 'rare', cost: 8, glyph: '♛', effect: { xmult: 1.8 }, blurb: 'x1.8 Mult' },
  { id: 'obelisk', name: 'Obelisk', rare: 'rare', cost: 8, glyph: '▲', effect: { xmult: 1.3, scaleXmult: 0.12 }, blurb: 'xMult grows each ante' },
  { id: 'blueprint', name: 'Blueprint', rare: 'rare', cost: 10, glyph: '▤', effect: { copy: 'right' }, blurb: 'Copies the joker to the right' },
  { id: 'brainstorm', name: 'Brainstorm', rare: 'rare', cost: 10, glyph: '◉', effect: { copy: 'leftmost' }, blurb: 'Copies the leftmost joker' },
];

export const JOKER_BY_ID = Object.fromEntries(JOKERS.map((j) => [j.id, j]));
export const JOKERS_BY_RARITY = {
  common: JOKERS.filter((j) => j.rare === 'common'),
  uncommon: JOKERS.filter((j) => j.rare === 'uncommon'),
  rare: JOKERS.filter((j) => j.rare === 'rare'),
};

/** Booster packs: bought blind, contents are rolled (chance nodes). */
export const PACKS = [
  {
    id: 'buffoon', name: 'Buffoon Pack', cost: 4, blurb: '1 joker, rarity rolled',
    weight: 34,
  },
  {
    id: 'celestial', name: 'Celestial Pack', cost: 4, blurb: '+2 hand levels',
    weight: 28,
  },
  {
    id: 'arcana', name: 'Arcana Pack', cost: 4, blurb: 'a tarot — effect rolled',
    weight: 20,
  },
  {
    id: 'standard', name: 'Standard Pack', cost: 4, blurb: '+3 deck cards (+chips)',
    weight: 12,
  },
  {
    id: 'spectral', name: 'Spectral Pack', cost: 6, blurb: 'rare effect rolled',
    weight: 6,
  },
];
export const PACK_BY_ID = Object.fromEntries(PACKS.map((p) => [p.id, p]));

/** Tags: what a skipped blind pays out. */
export const TAGS = [
  { id: 'charm', name: 'Charm Tag', glyph: '✦', blurb: 'Free shop item next shop', effect: { freeItem: 1 } },
  { id: 'topup', name: 'Top-up Tag', glyph: '$', blurb: '+$10 now', effect: { money: 10 } },
  { id: 'investment', name: 'Investment Tag', glyph: '↗', blurb: '+$25 after the next boss', effect: { pendingMoney: 25 } },
  { id: 'voucher', name: 'Voucher Tag', glyph: '▦', blurb: 'Free voucher next shop', effect: { freeVoucher: 1 } },
  { id: 'coupon', name: 'Coupon Tag', glyph: '%', blurb: 'Shop items are free this ante', effect: { coupon: 1 } },
  { id: 'd6', name: 'D6 Tag', glyph: '⬢', blurb: 'Rerolls cost $2 less, permanently', effect: { rerollDiscount: 2 } },
  { id: 'rare', name: 'Rare Tag', glyph: '★', blurb: 'Gain a random Rare Joker', effect: { gainJoker: 'rare' } },
  { id: 'uncommon', name: 'Uncommon Tag', glyph: '☆', blurb: 'Gain a random Uncommon Joker', effect: { gainJoker: 'uncommon' } },
  { id: 'buffoon', name: 'Buffoon Tag', glyph: '✧', blurb: 'Gain a random Joker', effect: { gainJoker: 'any' } },
  { id: 'meteor', name: 'Meteor Tag', glyph: '☄', blurb: '+1 hand level', effect: { level: 1 } },
  { id: 'negative', name: 'Negative Tag', glyph: '◑', blurb: 'Next joker is Negative (+1 slot)', effect: { negative: 1 } },
  { id: 'handy', name: 'Handy Tag', glyph: '✋', blurb: '+$6 and +1 hand this ante', effect: { money: 6, tempHands: 1 } },
];
export const TAG_BY_ID = Object.fromEntries(TAGS.map((t) => [t.id, t]));

/** Boss blinds: what the seed puts in the way. */
export const BOSSES = [
  { id: 'wall', name: 'The Wall', glyph: '▮', blurb: 'Requirement x2', reqMult: 2 },
  { id: 'violet', name: 'Violet Vessel', glyph: '⬢', blurb: 'Requirement x3', reqMult: 3 },
  { id: 'needle', name: 'The Needle', glyph: '⌁', blurb: 'Only 1 hand this round', hands: -3 },
  { id: 'hook', name: 'The Hook', glyph: '⌒', blurb: 'Lose a hand each round', hands: -1 },
  { id: 'ox', name: 'The Ox', glyph: '⨂', blurb: 'Money set to $0 after the round', moneyZero: true },
  { id: 'house', name: 'The House', glyph: '⌂', blurb: 'First hand is debuffed', power: 0.8 },
  { id: 'manacle', name: 'The Manacle', glyph: '⛓', blurb: '-1 hand size', power: 0.85 },
  { id: 'arm', name: 'The Arm', glyph: '⊣', blurb: 'Lower hand levels', level: -1 },
  { id: 'clown', name: 'The Clown', glyph: '✺', blurb: '-1 joker slot', slots: -1 },
  { id: 'club', name: 'The Club', glyph: '♣', blurb: 'Clubs debuffed', power: 0.82 },
  { id: 'goad', name: 'The Goad', glyph: '♠', blurb: 'Spades debuffed', power: 0.82 },
  { id: 'head', name: 'The Head', glyph: '♥', blurb: 'Hearts debuffed', power: 0.82 },
  { id: 'plant', name: 'The Plant', glyph: '♦', blurb: 'Face cards debuffed', power: 0.86 },
  { id: 'psychic', name: 'The Psychic', glyph: '✵', blurb: 'Must play 5 cards', power: 0.9 },
  { id: 'eye', name: 'The Eye', glyph: '◉', blurb: 'No repeated hand types', power: 0.88 },
  { id: 'mouth', name: 'The Mouth', glyph: '◍', blurb: 'One hand type only', power: 0.9 },
  { id: 'serpent', name: 'The Serpent', glyph: '∿', blurb: 'Draws 3 cards after each hand', power: 0.92 },
];

/** Vouchers: one is offered per ante (first shop of the ante). */
export const VOUCHERS = [
  { id: 'overstock', name: 'Overstock', cost: 10, glyph: '▤', blurb: '+1 shop slot', effect: { shopSlots: 1 } },
  { id: 'clearance', name: 'Clearance Sale', cost: 10, glyph: '%', blurb: 'All prices -25%', effect: { priceMult: 0.75 } },
  { id: 'grabber', name: 'Grabber', cost: 10, glyph: '✋', blurb: '+1 hand per round', effect: { hands: 1 } },
  { id: 'wasteful', name: 'Wasteful', cost: 10, glyph: '⟲', blurb: '+1 discard per round', effect: { discards: 1 } },
  { id: 'seed_money', name: 'Seed Money', cost: 10, glyph: '$', blurb: 'Interest cap +$5', effect: { interestCap: 5 } },
  { id: 'reroll_surplus', name: 'Reroll Surplus', cost: 10, glyph: '✦', blurb: 'Rerolls cost $2 less', effect: { rerollDiscount: 2 } },
  { id: 'telescope', name: 'Telescope', cost: 10, glyph: '☄', blurb: '+1 hand level', effect: { level: 1 } },
  { id: 'paint', name: 'Paint Brush', cost: 10, glyph: '✎', blurb: '+10% hand size, +15% score', effect: { power: 1.15 } },
  { id: 'directors', name: "Director's Cut", cost: 10, glyph: '✂', blurb: '+1 reroll per shop', effect: { rerolls: 1 } },
];
export const VOUCHER_BY_ID = Object.fromEntries(VOUCHERS.map((v) => [v.id, v]));

export const RARITY_COLOR = {
  common: '#7fd1ff',
  uncommon: '#7cf5b1',
  rare: '#ffb454',
  legendary: '#ff5f8f',
};
