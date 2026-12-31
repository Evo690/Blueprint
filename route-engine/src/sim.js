/*
 * The run model.
 *
 * A "route" is a sequence of decisions: play or skip each blind, then what to
 * do with the money in the shop. The seed fixes the terrain (bosses, vouchers,
 * shop inventory, tags). What it does *not* fix is how the draws land and what
 * comes out of a booster pack — those are the chance nodes the engine samples.
 */

import { hashString, makeStream } from './rng.js';
import {
  ANTE_BASE, BASE_DISCARDS, BASE_HANDS, BASE_INTEREST_CAP, BASE_REROLL_COST,
  BASE_SHOP_SLOTS, BASE_SLOTS, BLINDS, BOSSES, DECKS, HAND_BASE, HAND_TYPES, JOKER_BY_ID,
  JOKERS, JOKERS_BY_RARITY, MAX_ANTE, PACKS, PACK_BY_ID, STAKES, TAGS,
  TAG_BY_ID, VOUCHERS, VOUCHER_BY_ID,
} from './data.js';

const INF = 1e9;
const MAX_BUYS_PER_SHOP = 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ------------------------------------------------------------------ *
 * Seed-derived terrain
 * ------------------------------------------------------------------ */

const terrainCache = new Map();

export function terrain(seedHash) {
  let t = terrainCache.get(seedHash);
  if (t) return t;
  const s = makeStream(seedHash, 'terrain');
  const bossOrder = s.shuffle(BOSSES);
  const voucherOrder = s.shuffle(VOUCHERS);
  t = { bossOrder, voucherOrder };
  if (terrainCache.size > 512) terrainCache.clear();
  terrainCache.set(seedHash, t);
  return t;
}

export function bossFor(seedHash, ante) {
  const { bossOrder } = terrain(seedHash);
  if (ante < 1) return null;
  return bossOrder[(ante - 1) % bossOrder.length];
}

export function voucherFor(seedHash, ante) {
  const { voucherOrder } = terrain(seedHash);
  if (ante < 1) return null;
  return voucherOrder[(ante - 1) % voucherOrder.length];
}

export function tagFor(seedHash, ante, blind) {
  const s = makeStream(seedHash, 'tag', ante, blind);
  return TAG_BY_ID[s.pick(TAGS).id];
}

function normalizeSeed(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'BLUEPRINT';
}

/* ------------------------------------------------------------------ *
 * Run creation
 * ------------------------------------------------------------------ */

export function createRun(seed, opts = {}) {
  const clean = normalizeSeed(seed);
  const seedHash = hashString(clean);
  const deck = DECKS.find((d) => d.id === opts.deck) || DECKS[0];
  const stake = STAKES.find((s) => s.id === opts.stake) || STAKES[0];
  const d = deck.effect;

  const state = {
    seed: clean,
    seedHash,
    deckId: deck.id,
    deckName: deck.name,
    stakeId: stake.id,
    stakeName: stake.name,
    stakeReqMult: stake.reqMult,

    ante: 1,
    blind: 0,
    phase: 'blind', // blind | shop | done | dead

    money: 4 + (d.money || 0),
    handLevels: Object.fromEntries(HAND_TYPES.map((h) => [h.id, 1 + (h.id === 'pair' ? (d.level || 0) : 0)])),
    handsBonus: d.hands || 0,
    discards: BASE_DISCARDS + (d.discards || 0),
    slots: BASE_SLOTS + (d.slots || 0),
    shopSlots: BASE_SHOP_SLOTS,
    interestCap: d.noInterest ? 0 : BASE_INTEREST_CAP,
    noInterest: !!d.noInterest,
    blindBonus: d.blindBonus || 0,
    priceMult: 1,
    rerollDiscount: 0,
    rerollsUsed: 0,
    buysThisShop: 0,
    freeItems: 0,
    freeVoucher: 0,
    coupon: 0,
    negativeNext: 0,
    pendingMoney: 0,
    deckCards: 52,
    voucherTaken: 0,
    jokers: [],
    boughtIds: [],
    dead: false,
    reason: '',
  };

  if (d.startVoucher) {
    const v = voucherFor(seedHash, 1);
    applyVoucherEffect(state, v);
    state.voucherTaken = 1;
  }
  if (d.negative) {
    const s = makeStream(seedHash, 'ghost-start');
    const j = s.pick(JOKERS);
    state.jokers.push({ id: j.id, ante: 1, negative: true });
  }
  return state;
}

function applyVoucherEffect(state, voucher) {
  const e = voucher.effect;
  if (e.hands) state.handsBonus += e.hands;
  if (e.discards) state.discards += e.discards;
  if (e.shopSlots) state.shopSlots += e.shopSlots;
  if (e.priceMult) state.priceMult *= e.priceMult;
  if (e.interestCap) state.interestCap += e.interestCap;
  if (e.rerollDiscount) state.rerollDiscount += e.rerollDiscount;
  if (e.level) addLevel(state, seededHand(state.seedHash, 'voucher', state.ante).id, e.level);
  if (e.power) state.powerBonus = (state.powerBonus || 1) * e.power;
  if (e.rerolls) state.rerollCap = (state.rerollCap || 2) + e.rerolls;
}

/* ------------------------------------------------------------------ *
 * Poker hands
 * ------------------------------------------------------------------ */

/** A hand picked by the seed: planets, packs and tags level one of these. */
export function seededHand(seedHash, ...parts) {
  return makeStream(seedHash, 'hand', ...parts).pick(HAND_TYPES);
}

/** Replaces the levels object so cloned states never share it. */
export function addLevel(state, handId, n) {
  const cur = state.handLevels[handId] || 1;
  state.handLevels = { ...state.handLevels, [handId]: cur + n };
}

function levelSig(s) {
  return HAND_TYPES.map((h) => s.handLevels[h.id] || 1).join('.');
}

export function levelSum(s) {
  return HAND_TYPES.reduce((a, h) => a + (s.handLevels[h.id] || 1), 0);
}

/**
 * The strongest hand the run can play: the highest-valued hand that has been
 * levelled to its unlock level (Pair is always available). `drop` lowers every
 * hand's level (The Arm).
 */
export function bestHand(state, drop = 0) {
  let best = null;
  for (const h of HAND_TYPES) {
    const level = Math.max(1, (state.handLevels[h.id] || 1) - drop);
    if (level < h.unlock) continue;
    const root = Math.sqrt(h.k);
    const chips = (HAND_BASE.chips + HAND_BASE.chipsPerLevel * (level - 1)) * root;
    const mult = (HAND_BASE.mult + HAND_BASE.multPerLevel * (level - 1)) * root;
    const value = chips * mult;
    if (!best || value > best.value) best = { hand: h, level, chips, mult, value };
  }
  return best;
}

export function cloneState(s) {
  const out = { ...s };
  out.jokers = s.jokers.map((j) => ({ ...j }));
  out.boughtIds = s.boughtIds.slice();
  return out;
}

export function stateKey(s) {
  const js = s.jokers.map((j) => `${j.id}:${j.ante}${j.negative ? 'n' : ''}`).join('|');
  return [
    s.ante, s.blind, s.phase, s.money, levelSig(s), s.handsBonus, s.slots, s.shopSlots,
    s.interestCap, s.priceMult.toFixed(2), s.rerollDiscount, s.rerollsUsed, s.buysThisShop,
    s.freeItems, s.freeVoucher, s.coupon, s.negativeNext, s.pendingMoney,
    s.deckCards, s.voucherTaken, s.powerBonus || 1, jokersSig(s), s.boughtIds.length,
    s.noInterest ? 1 : 0, s.blindBonus, s.stakeReqMult,
  ].join('/');
}

/** Cheap build signature, used to key draw rolls. */
function jokersSig(s) {
  let h = 2166136261;
  for (const j of s.jokers) {
    h = (Math.imul(h ^ (JOKER_BY_ID[j.id]?.cost || 7), 16777619) >>> 0);
    h = (h + j.ante * 31 + (j.negative ? 7 : 0)) >>> 0;
  }
  return h.toString(36);
}

/* ------------------------------------------------------------------ *
 * Scoring math
 * ------------------------------------------------------------------ */

function resolveCopy(jokers, index, mode) {
  if (mode === 'right') {
    const t = jokers[index + 1];
    return t && !JOKER_BY_ID[t.id]?.effect.copy ? t : null;
  }
  const t = jokers[0];
  return t && index !== 0 && !JOKER_BY_ID[t.id]?.effect.copy ? t : null;
}

/** Build stats, optionally projected to a future ante (scaling jokers grow). */
export function buildStats(state, anteOverride) {
  const ante = anteOverride ?? state.ante;
  const boss = state.blind === 2 && ante === state.ante ? bossFor(state.seedHash, ante) : null;
  const drop = state.ante === ante ? Math.max(0, -(boss?.level || 0)) : 0;
  const best = bestHand(state, drop);
  const level = best.level;
  const jokers = state.jokers;
  const count = jokers.length;

  let chips = best.chips;
  let mult = best.mult;
  let xmult = 1;
  let econ = 0;
  let interestBonus = 0;
  let sellBonus = 0;
  let growth = 1; // multiplier gained per ante from scaling jokers

  for (let i = 0; i < jokers.length; i++) {
    const inst = jokers[i];
    let joker = JOKER_BY_ID[inst.id];
    if (!joker) continue;
    if (joker.effect.copy) {
      const target = resolveCopy(jokers, i, joker.effect.copy);
      if (!target) continue;
      joker = JOKER_BY_ID[target.id];
      if (!joker) continue;
    }
    const e = joker.effect;
    const age = Math.max(0, ante - inst.ante);
    const negativeMult = inst.negative ? 1.15 : 1;

    if (e.chips) chips += e.chips * negativeMult;
    if (e.perDeckChips) chips += e.perDeckChips * state.deckCards * negativeMult;
    if (e.perLevelChips) chips += e.perLevelChips * level * negativeMult;
    if (e.perJokerMult) mult += e.perJokerMult * count * negativeMult;
    if (e.mult) mult += e.mult * negativeMult;
    if (e.scaleMult) {
      mult += e.scaleMult * age * negativeMult;
      growth *= 1 + 0.11;
    }
    if (e.xmult) xmult *= Math.pow(e.xmult, negativeMult > 1 ? 1.1 : 1);
    if (e.scaleXmult) {
      xmult *= 1 + e.scaleXmult * age;
      growth *= 1 + e.scaleXmult * 0.9;
    }
    if (e.econ) econ += e.econ + (e.scaleEcon || 0) * age;
    if (e.interest) interestBonus += e.interest;
    if (e.sellBonus) sellBonus += e.sellBonus;
  }

  const activeBoss = state.blind === 2 ? bossFor(state.seedHash, state.ante) : null;
  const multiplier = (state.powerBonus || 1) * (activeBoss?.power || 1);

  const perHand = Math.max(1, chips * mult * xmult * multiplier);
  const hands = Math.max(1, BASE_HANDS + state.handsBonus + (activeBoss?.hands || 0));

  return {
    level,
    hand: best.hand.name,
    handId: best.hand.id,
    chips,
    mult,
    xmult,
    perHand,
    hands,
    econ,
    interestBonus,
    sellBonus,
    growth,
    jokerCount: count,
    slots: state.slots,
    boss: activeBoss,
  };
}

export function requirement(state, ante = state.ante, blind = state.blind) {
  let base;
  if (ante <= MAX_ANTE) base = ANTE_BASE[ante];
  else base = ANTE_BASE[MAX_ANTE] * Math.pow(1.9, ante - MAX_ANTE);
  const boss = blind === 2 ? bossFor(state.seedHash, ante) : null;
  return Math.round(base * BLINDS[blind].mult * (boss?.reqMult || 1) * state.stakeReqMult);
}

function interestOf(state, interestBonus) {
  if (state.noInterest) return 0;
  const base = Math.floor(state.money / 5);
  return Math.min(state.interestCap + 5 * interestBonus, base * (1 + interestBonus));
}

/* ------------------------------------------------------------------ *
 * Draw resolution (chance)
 * ------------------------------------------------------------------ */

/**
 * Resolve playing the current blind under a sampled draw.
 * Draw variance is keyed by the build signature, so replays of the same route
 * always land on the same numbers.
 */
export function resolvePlay(state, sample = 0) {
  const stats = buildStats(state);
  const req = requirement(state);
  const raw = stats.perHand * stats.hands;
  const stream = makeStream(state.seedHash, 'draw', state.ante, state.blind, jokersSig(state), sample);
  const variance = 1 + 0.16 * stream.gauss();
  const score = raw * clamp(variance, 0.6, 1.45);
  const cleared = score >= req;
  const perHandSafe = Math.max(1, stats.perHand);
  const handsUsed = clamp(Math.ceil(req / perHandSafe), 1, stats.hands);
  const leftover = cleared ? stats.hands - handsUsed : 0;
  const interest = interestOf(state, stats.interestBonus);
  let reward = 0;
  if (cleared) {
    reward = BLINDS[state.blind].reward + leftover + interest + state.blindBonus + stats.econ;
  }
  return {
    score: Math.round(score),
    raw: Math.round(raw),
    req,
    cleared,
    handsUsed,
    leftover,
    interest,
    reward,
    perHand: stats.perHand,
    stats,
  };
}

/** What a booster pack yields. Called once per sampled world. */
export function openPack(state, item, sample = 0) {
  const stream = makeStream(state.seedHash, 'pack', item.key, sample);
  const pack = PACK_BY_ID[item.packId];
  const out = { joker: null, hands: [], money: 0, deckCards: 0, label: '' };

  if (pack.id === 'buffoon') {
    const rarity = stream.weighted([['common', 46], ['uncommon', 38], ['rare', 16]]);
    const pool = JOKERS_BY_RARITY[rarity];
    out.joker = { id: stream.pick(pool).id, negative: stream.chance(0.12) };
    out.label = `${JOKER_BY_ID[out.joker.id].name}${out.joker.negative ? ' (Negative)' : ''}`;
  } else if (pack.id === 'celestial') {
    const hand = stream.pick(HAND_TYPES);
    out.hands.push({ id: hand.id, n: 2 });
    out.label = `+2 ${hand.name}`;
  } else if (pack.id === 'arcana') {
    if (stream.chance(0.55)) {
      const hand = stream.pick(HAND_TYPES);
      out.hands.push({ id: hand.id, n: 1 });
      out.label = `+1 ${hand.name}`;
    } else {
      out.money = 10;
      out.label = '+$10';
    }
  } else if (pack.id === 'standard') {
    out.deckCards = 3;
    out.money = 2;
    out.label = '+3 deck cards, +$2';
  } else if (pack.id === 'spectral') {
    const roll = stream.f();
    if (roll < 0.45) {
      const pool = JOKERS_BY_RARITY.rare;
      out.joker = { id: stream.pick(pool).id, negative: stream.chance(0.2) };
      out.label = `${JOKER_BY_ID[out.joker.id].name}${out.joker.negative ? ' (Negative)' : ''}`;
    } else if (roll < 0.8) {
      out.money = 15;
      out.label = '+$15';
    } else {
      const hand = stream.pick(HAND_TYPES);
      out.hands.push({ id: hand.id, n: 2 });
      out.label = `+2 ${hand.name}`;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Shops
 * ------------------------------------------------------------------ */

const shopCache = new Map();

function baseShop(seedHash, ante, blind, reroll, shopSlots) {
  const key = `${seedHash}:${ante}:${blind}:${reroll}:${shopSlots}`;
  const hit = shopCache.get(key);
  if (hit) return hit;

  const stream = makeStream(seedHash, 'shop', ante, blind, reroll);
  const items = [];
  for (let i = 0; i < shopSlots; i++) {
    const roll = stream.f();
    const id = `a${ante}b${blind}r${reroll}i${i}`;
    if (roll < 0.58) {
      const rarity = stream.weighted([
        ['common', Math.max(34, 66 - ante * 3)],
        ['uncommon', 27 + ante],
        ['rare', 7 + ante * 2],
      ]);
      const joker = stream.pick(JOKERS_BY_RARITY[rarity]);
      items.push({
        kind: 'joker', key: id, jokerId: joker.id, name: joker.name,
        glyph: joker.glyph, rarity, cost: joker.cost, blurb: joker.blurb,
        negative: stream.chance(0.05 + ante * 0.004),
      });
    } else if (roll < 0.85) {
      const pack = stream.pick(PACKS);
      items.push({
        kind: 'pack', key: id, packId: pack.id, name: pack.name, glyph: '▣',
        rarity: 'pack', cost: pack.cost, blurb: pack.blurb,
      });
    } else {
      const planet = stream.chance(0.6);
      const hand = planet ? stream.pick(HAND_TYPES) : null;
      items.push({
        kind: planet ? 'planet' : 'tarot', key: id,
        name: planet ? `${hand.name} Planet` : 'Tarot Card', glyph: planet ? '☄' : '✦',
        rarity: 'consumable', cost: 3, hand: hand?.id,
        blurb: planet ? `+1 level for ${hand.name}` : '+$8',
      });
    }
  }

  if (blind === 0) {
    const v = voucherFor(seedHash, ante);
    items.unshift({
      kind: 'voucher', key: `a${ante}v`, voucherId: v.id, name: v.name,
      glyph: v.glyph, rarity: 'voucher', cost: v.cost, blurb: v.blurb, ante,
    });
  }

  const out = { items };
  if (shopCache.size > 4000) shopCache.clear();
  shopCache.set(key, out);
  return out;
}

/** Shop for the current state, with this run's prices / freebies applied. */
export function getShop(state) {
  const base = baseShop(state.seedHash, state.ante, state.blind, state.rerollsUsed, state.shopSlots);
  const bought = new Set(state.boughtIds);
  const items = [];
  let freeLeft = state.freeItems;

  for (const b of base.items) {
    if (b.kind === 'voucher' && state.voucherTaken === state.ante) continue;
    const item = { ...b };
    let cost = Math.max(0, Math.round(item.cost * state.priceMult));
    if (b.kind === 'voucher' && state.freeVoucher > 0) cost = 0;
    else if (state.coupon > 0 && b.kind !== 'voucher') cost = 0;
    else if (freeLeft > 0 && b.kind !== 'voucher') {
      cost = 0;
      freeLeft--;
    }
    item.cost = cost;
    item.free = cost === 0 && (b.cost || 0) > 0;
    item.bought = bought.has(b.key);
    if (item.bought) continue;
    items.push(item);
  }
  return items;
}

export function rerollCost(state) {
  return Math.max(1, BASE_REROLL_COST + state.rerollsUsed * 3 - state.rerollDiscount);
}

export function rerollCap(state) {
  return state.rerollCap || 2;
}

/* ------------------------------------------------------------------ *
 * Moves
 * ------------------------------------------------------------------ */

function canSocket(state, negative) {
  if (negative) return true;
  return state.jokers.length < state.slots;
}

export function legalMoves(state) {
  if (state.phase === 'dead' || state.phase === 'done') return [];

  if (state.phase === 'blind') {
    const moves = [{ t: 'play' }];
    if (BLINDS[state.blind].skippable) moves.push({ t: 'skip' });
    return moves;
  }

  // shop
  const shop = getShop(state);
  const moves = [];
  const buys = [];
  const canBuyMore = state.buysThisShop < MAX_BUYS_PER_SHOP;
  for (let i = 0; canBuyMore && i < shop.length; i++) {
    const item = shop[i];
    if (!affordable(state, item)) continue;
    if (item.kind === 'voucher' && state.voucherTaken === state.ante) continue;
    if (item.kind === 'joker' && !canSocket(state, item.negative)) continue;
    buys.push({ t: 'buy', idx: [i] });
  }
  // pair purchases (keeps branching readable while allowing real combos)
  for (let i = 0; canBuyMore && i < shop.length; i++) {
    for (let k = i + 1; canBuyMore && k < shop.length; k++) {
      const a = shop[i];
      const b = shop[k];
      if (!affordable(state, a) || !affordable(state, b)) continue;
      if (a.cost + b.cost > state.money) continue;
      const newJokers = (a.kind === 'joker' && !a.negative ? 1 : 0) + (b.kind === 'joker' && !b.negative ? 1 : 0);
      if (state.jokers.length + newJokers > state.slots) continue;
      if (a.kind === 'voucher' || b.kind === 'voucher') continue;
      buys.push({ t: 'buy', idx: [i, k] });
    }
  }
  moves.push(...buys);
  if (state.rerollsUsed < rerollCap(state) && state.money >= rerollCost(state)) {
    moves.push({ t: 'reroll' });
  }
  moves.push({ t: 'leave' });
  return moves;
}

function affordable(state, item) {
  return item.cost <= state.money;
}

export function sellValue(state, index) {
  const inst = state.jokers[index];
  if (!inst) return 0;
  const joker = JOKER_BY_ID[inst.id];
  if (!joker) return 1;
  let value = Math.max(1, Math.floor(joker.cost / 2));
  if (joker.effect.sellBonus) value += joker.effect.sellBonus * Math.max(0, state.ante - inst.ante);
  if (inst.negative) value += 3;
  return value;
}

/**
 * Apply a move. For chance moves pass the sampled world index.
 * Returns { state, event } — event is a human-readable log line.
 */
export function applyMove(state, move, sample = 0) {
  const next = cloneState(state);
  let event = null;

  if (move.t === 'play') {
    const res = resolvePlay(next, sample);
    if (!res.cleared) {
      next.phase = 'dead';
      next.dead = true;
      next.reason = `ante ${next.ante} ${BLINDS[next.blind].name.toLowerCase()} — scored ${fmt(res.score)} of ${fmt(res.req)}`;
      event = { type: 'fail', text: next.reason, res };
    } else {
      next.money += res.reward;
      next.phase = 'shop';
      if (next.blind === 2 && next.pendingMoney) {
        next.money += next.pendingMoney;
        next.pendingMoney = 0;
      }
      event = { type: 'clear', text: `cleared for $${res.reward} (${fmt(res.score)} / ${fmt(res.req)})`, res };
    }
    return { state: next, event };
  }

  if (move.t === 'skip') {
    const tag = tagFor(next.seedHash, next.ante, next.blind);
    applyTag(next, tag, sample);
    event = { type: 'tag', text: `skipped for ${tag.name} — ${tag.blurb}`, tag };
    advanceBlind(next);
    return { state: next, event };
  }

  if (move.t === 'buy') {
    const shop = getShop(next);
    const chosen = move.idx.map((i) => shop[i]).filter(Boolean);
    let totalCost = 0;
    const labels = [];
    const rolls = [];
    for (const item of chosen) {
      if (!item || item.bought) continue;
      next.buysThisShop += 1;
      totalCost += item.cost;
      next.money -= item.cost;
      labels.push(item.name);
      next.boughtIds.push(item.key);
      const rolled = applyItem(next, item, sample);
      if (rolled) rolls.push(rolled);
      if (item.free) next.freeItems = Math.max(0, next.freeItems - 1);
    }
    event = {
      type: 'buy',
      text: `bought ${labels.join(' + ')}${totalCost ? ` for $${totalCost}` : ' for free'}`,
      detail: rolls.join(' · '),
    };
    return { state: next, event };
  }

  if (move.t === 'reroll') {
    const cost = rerollCost(next);
    next.money -= cost;
    next.rerollsUsed += 1;
    next.buysThisShop = 0;
    event = { type: 'reroll', text: `rerolled the shop for $${cost}` };
    return { state: next, event };
  }

  if (move.t === 'sell') {
    const index = move.idx;
    const inst = next.jokers[index];
    if (inst) {
      const value = sellValue(next, index);
      next.money += value;
      next.jokers.splice(index, 1);
      event = { type: 'sell', text: `sold ${JOKER_BY_ID[inst.id]?.name || 'joker'} for $${value}` };
    }
    return { state: next, event };
  }

  if (move.t === 'leave') {
    advanceBlind(next);
    event = { type: 'leave', text: 'left the shop' };
    return { state: next, event };
  }

  return { state: next, event };
}

/** Apply a purchased item; returns a description of anything rolled. */
function applyItem(state, item, sample) {
  if (item.kind === 'joker') {
    if (state.negativeNext > 0) {
      state.slots += 1;
      state.negativeNext = 0;
      state.jokers.push({ id: item.jokerId, ante: state.ante, negative: true });
    } else {
      state.jokers.push({ id: item.jokerId, ante: state.ante, negative: !!item.negative });
    }
    return null;
  } else if (item.kind === 'pack') {
    const out = openPack(state, item, sample);
    if (out.joker) {
      if (canSocket(state, out.joker.negative)) {
        state.jokers.push({ id: out.joker.id, ante: state.ante, negative: out.joker.negative });
      } else {
        state.money += 3;
      }
    }
    for (const h of out.hands) addLevel(state, h.id, h.n);
    state.money += out.money;
    state.deckCards += out.deckCards;
    return `${item.name} rolled: ${out.label}`;
  } else if (item.kind === 'planet') {
    addLevel(state, item.hand, 1);
    return null;
  } else if (item.kind === 'tarot') {
    state.money += 8;
  } else if (item.kind === 'voucher') {
    const v = VOUCHER_BY_ID[item.voucherId];
    applyVoucherEffect(state, v);
    state.voucherTaken = state.ante;
    if (state.freeVoucher > 0) state.freeVoucher -= 1;
  }
  return null;
}

function applyTag(state, tag, sample) {
  const e = tag.effect;
  if (e.money) state.money += e.money;
  if (e.pendingMoney) state.pendingMoney += e.pendingMoney;
  if (e.freeItem) state.freeItems += e.freeItem;
  if (e.freeVoucher) state.freeVoucher += e.freeVoucher;
  if (e.coupon) state.coupon += 1;
  if (e.rerollDiscount) state.rerollDiscount += e.rerollDiscount;
  if (e.level) addLevel(state, seededHand(state.seedHash, 'tag', state.ante, state.blind).id, e.level);
  if (e.negative) state.negativeNext += 1;
  if (e.tempHands) state.handsBonus += e.tempHands;
  if (e.gainJoker) {
    const pool = e.gainJoker === 'any' ? JOKERS : JOKERS_BY_RARITY[e.gainJoker];
    const stream = makeStream(state.seedHash, 'tag-joker', state.ante, state.blind, sample);
    const joker = stream.pick(pool);
    if (canSocket(state, false)) {
      state.jokers.push({ id: joker.id, ante: state.ante, negative: false });
    } else {
      state.money += 4;
    }
  }
}

function advanceBlind(state) {
  state.phase = 'blind';
  state.rerollsUsed = 0;
  state.buysThisShop = 0;
  state.coupon = 0;
  if (state.blind < 2) {
    state.blind += 1;
  } else {
    state.ante += 1;
    state.blind = 0;
    if (state.ante > MAX_ANTE) {
      state.phase = 'done';
    }
  }
}

/* ------------------------------------------------------------------ *
 * Static evaluation
 * ------------------------------------------------------------------ */

/** Requirement for the nearest boss blind after the current node. */
export function nextBossReq(state) {
  let ante = state.ante;
  if (state.blind < 2) return requirement(state, ante, 2);
  return requirement(state, Math.min(ante + 1, MAX_ANTE + 3), 2);
}

/**
 * Static eval in centi-antes. +100 means "about one doubling of scoring power
 * of headroom over the next boss", 0 means coin-flip, negative means dying.
 */
export function evaluate(state) {
  if (state.phase === 'dead') return -1500 + state.ante * 12;
  if (state.phase === 'done') return 1200 + Math.min(400, state.money);

  const stats = buildStats(state);
  const power = stats.perHand * stats.hands;
  const req = nextBossReq(state);
  const growth = Math.pow(stats.growth, 1.5);
  const margin = Math.max(0.02, (power * growth) / Math.max(1, req));

  let v = 62 * Math.log2(margin);
  v += state.money * 1.05;
  v += stats.econ * 3;
  v += (state.slots - state.jokers.length) * 4;
  // tags waiting to pay out, vouchers held, deck efficiency
  v += state.pendingMoney * 0.4;
  v += state.freeItems * 6 + state.freeVoucher * 8;
  v += (state.deckCards - 52) * 0.25;
  // levels into hands the run can't play yet still count a little: they're progress
  v += (levelSum(state) - HAND_TYPES.length) * 0.6;
  return v;
}

export function winChance(state) {
  const v = evaluate(state);
  return 1 / (1 + Math.exp(-(v - 60) / 130));
}

/** Cheap prior used to order moves before searching them. */
export function movePrior(state, move) {
  if (move.t === 'leave') {
    const next = cloneState(state);
    advanceBlind(next);
    return evaluate(next);
  }
  let best = -INF;
  const samples = move.t === 'play' || move.t === 'buy' ? 2 : 1;
  for (let s = 0; s < samples; s++) {
    const { state: next } = applyMove(state, move, s);
    const v = evaluate(next);
    if (v > best) best = v;
  }
  return best;
}

export function moveLabel(state, move) {
  if (move.t === 'play') return `Play ${BLINDS[state.blind].name}`;
  if (move.t === 'skip') {
    const tag = tagFor(state.seedHash, state.ante, state.blind);
    return `Skip for ${tag.name}`;
  }
  if (move.t === 'reroll') return `Reroll ($${rerollCost(state)})`;
  if (move.t === 'leave') return 'Leave shop';
  if (move.t === 'sell') {
    const inst = state.jokers[move.idx];
    return `Sell ${JOKER_BY_ID[inst?.id]?.name || 'joker'} ($${sellValue(state, move.idx)})`;
  }
  if (move.t === 'buy') {
    const shop = getShop(state);
    const names = move.idx.map((i) => shop[i]?.name).filter(Boolean);
    return `Buy ${names.join(' + ')}`;
  }
  return move.t;
}

/**
 * Play the rest of the run out with a greedy policy, so the UI can say where a
 * line is *projected* to end. Cheap: static evals only, no search.
 */
export function projectRun(state, opts = {}) {
  let s = cloneState(state);
  const steps = [];
  let guard = 0;
  const limit = opts.maxSteps ?? 160;
  while (guard++ < limit && s.phase !== 'dead' && s.phase !== 'done') {
    const moves = legalMoves(s);
    if (!moves.length) break;
    let best = null;
    for (const m of moves) {
      const v = movePrior(s, m);
      if (!best || v > best.v) best = { m, v };
    }
    if (!best) break;
    const { ante, blind, phase } = s;
    const { state: next } = applyMove(s, best.m, 0);
    steps.push({
      ante,
      blind,
      phase,
      kind: best.m.t,
      label: moveLabel(s, best.m),
      money: next.money,
      dead: next.phase === 'dead',
      snap: snapshot(next),
    });
    s = next;
  }
  return { ante: s.ante, phase: s.phase, reason: s.reason, state: s, steps };
}

/**
 * Compact numbers for one point in a run: what hand it can play and how its
 * power compares with the boss it is facing (or would face).
 */
export function snapshot(state) {
  const stats = buildStats(state);
  return {
    ante: state.ante,
    blind: state.blind,
    phase: state.phase,
    money: state.money,
    hand: stats.hand,
    handId: stats.handId,
    level: stats.level,
    perHand: stats.perHand,
    hands: stats.hands,
    power: stats.perHand * stats.hands,
    bossReq: requirement(state, state.ante, 2),
    jokers: state.jokers.length,
  };
}

/** Numbers for the inspector card. */
export function describeState(state) {
  const stats = buildStats(state);
  const power = stats.perHand * stats.hands;
  const req = state.phase === 'blind' ? requirement(state) : nextBossReq(state);
  const boss = state.ante <= MAX_ANTE ? bossFor(state.seedHash, state.ante) : null;
  const voucher = state.ante <= MAX_ANTE ? voucherFor(state.seedHash, state.ante) : null;
  const nextBoss = state.ante <= MAX_ANTE ? bossFor(state.seedHash, state.blind === 2 ? Math.min(state.ante + 1, MAX_ANTE) : state.ante) : null;
  return {
    stats, power, req, boss, voucher, nextBoss,
    eval: evaluate(state),
    win: winChance(state),
    rerollCost: rerollCost(state),
  };
}

export function fmt(n) {
  const x = Math.round(n);
  if (Math.abs(x) >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (Math.abs(x) >= 1e4) return `${(x / 1e3).toFixed(1)}K`;
  return x.toLocaleString('en-US');
}
