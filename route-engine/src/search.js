/*
 * The engine.
 *
 * Expectimax + alpha-beta, iterative deepening, beam-limited move ordering and
 * sampled chance nodes — the same shape as a chess engine that has to deal with
 * dice. Player nodes are maximising; chance nodes (a draw, a booster pack)
 * average over S sampled worlds.
 *
 * Output mirrors a chess engine's `info` stream: depth, score, nodes, nps, pv.
 */

import {
  applyMove, bestHand, cloneState, createRun, evaluate, getShop, legalMoves, moveLabel,
  movePrior, projectRun, snapshot, stateKey,
} from './sim.js';
import { HAND_TYPES } from './data.js';

const INF = 1e9;

class StopSearch extends Error {}

function clampDepth(d) {
  return Math.max(1, Math.min(24, d | 0));
}

/** Whether the move's outcome depends on sampled luck. */
function sampled(move, shopItems) {
  if (move.t === 'play') return true;
  if (move.t !== 'buy') return false;
  return move.idx.some((i) => shopItems?.[i]?.kind === 'pack');
}

export function analyzeRun(seed, opts = {}, hooks = {}) {
  const t0 = Date.now();
  // `from` analyses a position mid-run (the play panel's hint) instead of a fresh seed
  const root = opts.from ? cloneState(opts.from) : createRun(seed, opts);
  const ctx = {
    nodes: 0,
    leafEvals: 0,
    width: Math.max(1, Math.min(6, opts.width ?? 3)),
    samples: Math.max(1, Math.min(8, opts.samples ?? 3)),
    maxNodes: opts.maxNodes ?? 160000,
    maxMs: opts.maxMs ?? 2600,
    started: t0,
    stopped: false,
    // iterative deepening gets the first 60% of the budget; the rest is kept
    // for deepening the most promising lines (see deepenPromising)
    deadline: t0 + (opts.maxMs ?? 2600) * 0.6,
    evalCache: new Map(),
    best: null,
    iteration: 0,
  };

  const checkBudget = () => {
    if (ctx.stopped) throw new StopSearch();
    if (ctx.nodes >= ctx.maxNodes || Date.now() > ctx.deadline) {
      ctx.stopped = true;
      throw new StopSearch();
    }
  };

  const maxDepth = clampDepth(opts.depth ?? 8);
  let lastComplete = null;
  let rootMoves = [];
  let completedDepth = 0;

  for (let depth = 1; depth <= maxDepth; depth++) {
    ctx.iteration = depth;
    if (ctx.stopped) break;
    try {
      const result = searchRoot(root, depth, ctx, checkBudget, rootMoves);
      lastComplete = result;
      completedDepth = depth;
      rootMoves = result.moves;
      hooks.onInfo?.({
        depth,
        score: result.score,
        nodes: ctx.nodes,
        evals: ctx.leafEvals,
        nps: Math.round(ctx.nodes / Math.max(0.001, (Date.now() - t0) / 1000)),
        ms: Date.now() - t0,
        pv: result.pv,
        moves: result.moves,
        firstMove: result.moves[0],
      });
    } catch (err) {
      if (!(err instanceof StopSearch)) throw err;
      break;
    }
    if (Date.now() - t0 > ctx.maxMs * 0.6) break;
  }
  ctx.iteration = completedDepth || ctx.iteration;

  if (!lastComplete) {
    // budget was too small for even one ply: fall back to static ordering
    const fallback = staticRoot(root, ctx);
    lastComplete = fallback;
    rootMoves = fallback.moves;
  } else if (rootMoves.length > 1) {
    // selective deepening: spend the rest of the budget on the few lines that
    // are close to the best, searching them deeper than the rest
    ctx.stopped = false;
    ctx.deadline = t0 + (opts.maxMs ?? 2600);
    const deep = deepenPromising(root, rootMoves, ctx, checkBudget, DEEPEN_EXTRA, completedDepth);
    if (deep.deepened.length) {
      rootMoves = deep.moves;
      lastComplete = { score: rootMoves[0].score, pv: rootMoves[0].pv, moves: rootMoves };
      hooks.onInfo?.({
        depth: completedDepth + DEEPEN_EXTRA,
        score: lastComplete.score,
        nodes: ctx.nodes,
        evals: ctx.leafEvals,
        nps: Math.round(ctx.nodes / Math.max(0.001, (Date.now() - t0) / 1000)),
        ms: Date.now() - t0,
        pv: lastComplete.pv,
        moves: rootMoves,
        firstMove: rootMoves[0],
        deepened: deep.deepened,
      });
    }
  }

  return {
    root,
    depth: ctx.iteration,
    score: lastComplete.score,
    pv: lastComplete.pv,
    moves: rootMoves,
    nodes: ctx.nodes,
    evals: ctx.leafEvals,
    ms: Date.now() - t0,
    nps: Math.round(ctx.nodes / Math.max(0.001, (Date.now() - t0) / 1000)),
    aborted: ctx.stopped,
    seed: root.seed,
    deck: root.deckId,
    stake: root.stakeId,
  };
}

const DEEPEN_EXTRA = 1;
const DEEPEN_TOP = 2;
const DEEPEN_MARGIN = 120; // centi-antes: only lines this close to the best

/**
 * Re-search the root moves that are close to the best, DEEPEN_EXTRA plies
 * deeper than the iterative pass reached. Each move is updated only once its
 * deeper search completes, so an abort leaves a consistent list behind.
 */
function deepenPromising(root, rootMoves, ctx, checkBudget, extra, depth) {
  const best = rootMoves[0].score;
  const targets = rootMoves
    .slice(0, DEEPEN_TOP)
    .filter((m) => m.score >= best - DEEPEN_MARGIN);
  const shop = getShop(root);
  const deepened = [];
  const moves = rootMoves.slice();
  if (!targets.length) return { moves, deepened };
  try {
    for (const entry of targets) {
      checkBudget();
      const { score, pv, sample } = scoreRootMove(root, entry.move, depth + extra, ctx, checkBudget, shop);
      const idx = moves.indexOf(entry);
      moves[idx] = {
        ...entry,
        score,
        deep: depth + extra,
        pv: [{ ...entry.pv[0], sample }].concat(pv),
      };
      deepened.push(entry.label);
    }
  } catch (err) {
    if (!(err instanceof StopSearch)) throw err;
  } finally {
    moves.sort((a, b) => b.score - a.score);
    const rootAlts = moves.slice(0, 4).map((m) => ({ label: m.label, score: m.score, type: m.move.t }));
    for (const m of moves) if (m.pv[0]) m.pv[0] = { ...m.pv[0], alts: rootAlts };
  }
  return { moves, deepened };
}

/** Score one root move at a fixed depth (chance moves average their samples). */
function scoreRootMove(root, move, depth, ctx, checkBudget, shop) {
  if (sampled(move, shop)) {
    let sum = 0;
    let bestChild = null;
    let bestSample = 0;
    for (let s = 0; s < ctx.samples; s++) {
      const { state: next } = applyMove(root, move, s);
      const child = searchMax(next, depth - 1, -INF, INF, ctx, checkBudget);
      sum += child.score;
      if (!bestChild || child.score > bestChild.score) {
        bestChild = child;
        bestSample = s;
      }
    }
    return { score: sum / ctx.samples, pv: bestChild?.pv || [], sample: bestSample };
  }
  const { state: next } = applyMove(root, move, 0);
  const child = searchMax(next, depth - 1, -INF, INF, ctx, checkBudget);
  return { score: child.score, pv: child.pv, sample: 0 };
}

function staticRoot(root, ctx) {
  const moves = legalMoves(root);
  const scored = moves.map((move) => {
    const { state: next } = applyMove(root, move, 0);
    return {
      move,
      label: moveLabel(root, move),
      score: evaluate(next),
      prior: evaluate(next),
      pv: [{ type: move.t, label: moveLabel(root, move), ante: root.ante, blind: root.blind }],
      chance: sampled(move, getShop(root)),
    };
  });
  scored.sort((a, b) => b.score - a.score);
  ctx.nodes += scored.length;
  return {
    score: scored[0]?.score ?? evaluate(root),
    pv: scored[0]?.pv ?? [],
    moves: scored,
  };
}

function searchRoot(root, depth, ctx, checkBudget, previousMoves) {
  const moves = legalMoves(root);
  const shop = getShop(root);
  const priors = new Map();
  const sampleByMove = new Map();
  const scoredMoves = [];
  let alpha = -INF;
  const beta = INF;
  let best = null;
  const bestSampleFor = (move) => sampleByMove.get(moveKey(move)) || 0;

  // order by the previous iteration's scores when available
  const prevByKey = new Map((previousMoves || []).map((m) => [moveKey(m.move), m.score]));
  const ordered = moves
    .map((move) => {
      const prior = movePrior(root, move);
      priors.set(moveKey(move), prior);
      return { move, prior };
    })
    .sort((a, b) => {
      const pa = prevByKey.get(moveKey(a.move));
      const pb = prevByKey.get(moveKey(b.move));
      if (pa != null && pb != null && pa !== pb) return pb - pa;
      return b.prior - a.prior;
    });

  for (const { move, prior } of ordered) {
    checkBudget();
    const chance = sampled(move, shop);
    let score;
    let pv = [];

    if (chance) {
      let sum = 0;
      let counted = 0;
      let bestChild = null;
      let bestSample = 0;
      for (let s = 0; s < ctx.samples; s++) {
        const { state: next } = applyMove(root, move, s);
        const child = searchMax(next, depth - 1, alpha, beta, ctx, checkBudget);
        sum += child.score;
        counted++;
        if (!bestChild || child.score > bestChild.score) {
          bestChild = child;
          bestSample = s;
        }
        // star-style cutoff: even perfect luck can't rescue this move
        const remaining = ctx.samples - counted;
        if ((sum + remaining * 1400) / ctx.samples <= alpha) break;
      }
      score = sum / counted;
      pv = bestChild?.pv || [];
      sampleByMove.set(moveKey(move), bestSample);
    } else {
      const { state: next } = applyMove(root, move, 0);
      const child = searchMax(next, depth - 1, alpha, beta, ctx, checkBudget);
      score = child.score;
      pv = child.pv;
    }

    if (!best || score > best.score) {
      best = { move, score, pv: [entry(root, move, bestSampleFor(move, score))].concat(pv) };
    }
    if (score > alpha) alpha = score;
    scoredMoves.push({
      move,
      label: moveLabel(root, move),
      score,
      prior,
      pv: [entry(root, move)].concat(pv),
      chance,
    });
  }

  scoredMoves.sort((a, b) => b.score - a.score);
  const rootAlts = scoredMoves.slice(0, 4).map((m) => ({ label: m.label, score: m.score, type: m.move.t }));
  for (const m of scoredMoves) {
    if (m.pv[0]) m.pv[0] = { ...m.pv[0], alts: rootAlts };
  }
  return {
    score: scoredMoves[0]?.score ?? evaluate(root),
    pv: scoredMoves[0]?.pv ?? [],
    moves: scoredMoves,
  };
}

function entry(state, move, sample = 0) {
  return {
    type: move.t,
    label: moveLabel(state, move),
    ante: state.ante,
    blind: state.blind,
    idx: Array.isArray(move.idx) ? move.idx.slice() : move.idx,
    sample,
  };
}

function moveKey(move) {
  return `${move.t}:${(move.idx || []).join(',')}`;
}

function searchMax(state, depth, alpha, beta, ctx, checkBudget) {
  ctx.nodes++;
  if ((ctx.nodes & 255) === 0) checkBudget();

  if (depth <= 0 || state.phase === 'dead' || state.phase === 'done') {
    return { score: leafEval(state, ctx), pv: [] };
  }

  const key = stateKey(state);
  let moves = legalMoves(state);
  if (moves.length === 0) return { score: leafEval(state, ctx), pv: [] };

  const shop = getShop(state);
  const scored = moves
    .map((move) => ({ move, prior: movePrior(state, move) }))
    .sort((a, b) => b.prior - a.prior)
    .slice(0, ctx.width);

  let bestScore = -INF;
  let bestPv = null;
  let localAlpha = alpha;
  const alternatives = [];

  for (const { move } of scored) {
    const chance = sampled(move, shop);
    let score;
    let pv;
    let moveSample = 0;

    if (chance) {
      let sum = 0;
      let counted = 0;
      let bestChild = null;
      for (let s = 0; s < ctx.samples; s++) {
        const { state: next } = applyMove(state, move, s);
        const child = searchMax(next, depth - 1, localAlpha, beta, ctx, checkBudget);
        sum += child.score;
        counted++;
        if (!bestChild || child.score > bestChild.score) {
          bestChild = child;
          moveSample = s;
        }
        const remaining = ctx.samples - counted;
        if ((sum + remaining * 1400) / ctx.samples <= localAlpha) break;
      }
      score = sum / counted;
      pv = bestChild?.pv || [];
    } else {
      const { state: next } = applyMove(state, move, 0);
      const child = searchMax(next, depth - 1, localAlpha, beta, ctx, checkBudget);
      score = child.score;
      pv = child.pv;
    }

    alternatives.push({ label: moveLabel(state, move), score, type: move.t });
    if (score > bestScore) {
      bestScore = score;
      bestPv = [entry(state, move, moveSample)].concat(pv);
    }
    if (score > localAlpha) localAlpha = score;
    if (localAlpha >= beta) break; // fail-high cutoff
  }

  if (bestPv && bestPv[0]) {
    bestPv[0] = { ...bestPv[0], alts: alternatives.sort((a, b) => b.score - a.score).slice(0, 4) };
  }
  return { score: bestScore, pv: bestPv || [] };
}

function leafEval(state, ctx) {
  ctx.leafEvals++;
  const key = stateKey(state);
  const hit = ctx.evalCache.get(key);
  if (hit !== undefined) return hit;
  const v = evaluate(state);
  if (ctx.evalCache.size > 200000) ctx.evalCache.clear();
  ctx.evalCache.set(key, v);
  return v;
}

/**
 * Project a searched line to the end of the run (greedy continuation) and
 * package the numbers the UI shows. `pv` is a list of search entries.
 */
export function projectLine(seed, opts, pv) {
  const line = pv.map((p) => ({ t: p.type, idx: p.idx, sample: p.sample }));
  const traced = traceLine(seed, opts, line);
  const proj = projectRun(traced.state);
  const best = bestHand(proj.state);
  return {
    ante: proj.ante,
    phase: proj.phase,
    reason: proj.reason || '',
    money: proj.state.money,
    handName: best?.hand.name || '',
    handLevel: best?.level || 0,
    jokers: proj.state.jokers.map((j) => j.id),
    endAnte: traced.state.ante,
    endPhase: traced.state.phase,
    steps: proj.steps,
  };
}

/* ------------------------------------------------------------------ *
 * Replay a line (used to draw the map and the RNG log)
 * ------------------------------------------------------------------ */

/**
 * Walk a line of moves from a fresh run, returning one frame per decision.
 * Uses sample 0 so the numbers match what the engine reported for that line.
 */
export function traceLine(seed, opts, moves, { sample = 0 } = {}) {
  let state = createRun(seed, opts);
  const frames = [
    {
      index: 0,
      state,
      label: 'Run start',
      event: null,
      shop: null,
      eval: evaluate(state),
    },
  ];
  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    const before = state;
    const shop = before.phase === 'shop' ? getShop(before) : null;
    const moveSample = move.sample ?? sample;
    const { state: next, event } = applyMove(before, move, moveSample);
    state = next;
    frames.push({
      index: i + 1,
      state,
      label: moveLabel(before, move),
      event,
      shop,
      eval: evaluate(state),
    });
    if (state.phase === 'dead' || state.phase === 'done') break;
  }
  return { state, frames };
}

/* ------------------------------------------------------------------ *
 * Strategic planner
 *
 * The line search above answers "what is the best move now". The planner
 * answers the questions a player asks before a run: what is the strongest
 * poker hand this seed can get me before each ante, and how far down the
 * ladder can the run still win?
 *
 * It is a beam search over whole runs. Every node is a run state; the beam
 * keeps the lines whose best hand is strongest (eval breaks ties). Each
 * boss checkpoint records how much power the line has against that boss, and
 * the last boss that a surviving line clears with power to spare is where the
 * seed stops being winnable.
 * ------------------------------------------------------------------ */

const PLAN_WIDTH = 48;
const PLAN_STEPS = 400;

function lineOf(node) {
  const moves = [];
  for (let n = node; n && n.move; n = n.parent) moves.push({ t: n.move.t, idx: n.move.idx, sample: n.sample });
  return moves.reverse();
}

function handRank(state) {
  const best = bestHand(state, 0);
  return best ? best.value : 0;
}

/**
 * How close the run is to unlocking a stronger hand, 0..1. Levels put into a
 * hand that can't be played yet still count, so the beam can see progress.
 */
function handProgress(state) {
  let top = 0;
  for (const h of HAND_TYPES) {
    if (h.unlock <= 1) continue;
    const lvl = Math.min(state.handLevels[h.id] || 1, h.unlock);
    top = Math.max(top, (lvl - 1) / (h.unlock - 1));
  }
  return top;
}

export function planHorizon(seed, opts = {}, hooks = {}) {
  const t0 = Date.now();
  const maxMs = opts.planMs ?? 1500;
  const width = opts.planWidth ?? PLAN_WIDTH;
  const root = createRun(seed, opts);
  const rootNode = { parent: null, move: null, sample: 0, state: root };

  let frontier = [rootNode];
  let nodes = 0;
  let steps = 0;
  // best alive node per ante (by hand value), and best boss checkpoint per ante
  const bestByAnte = new Map();
  const bossByAnte = new Map();
  let finished = null;

  const record = (node) => {
    const st = node.state;
    if (st.phase === 'dead') return;
    const value = handRank(st);
    const cur = bestByAnte.get(st.ante);
    if (!cur || value > cur.value) bestByAnte.set(st.ante, { value, node });
    if (st.blind === 2 && st.phase === 'blind') {
      const snap = snapshot(st);
      const margin = snap.power / Math.max(1, snap.bossReq);
      const bcur = bossByAnte.get(st.ante);
      if (!bcur || margin > bcur.margin) bossByAnte.set(st.ante, { margin, snap, node });
    }
    if (st.phase === 'done') finished = node;
  };

  while (frontier.length && steps < PLAN_STEPS && Date.now() - t0 < maxMs) {
    steps++;
    const children = [];
    for (const node of frontier) {
      const st = node.state;
      const moves = legalMoves(st);
      for (const move of moves) {
        // the planner follows world 0 (the seed's primary draw) so every line
        // it reports replays exactly; it never picks the lucky world after the fact
        const { state: next } = applyMove(st, move, 0);
        nodes++;
        const child = { parent: node, move, sample: 0, state: next };
        record(child);
        if (next.phase !== 'dead') children.push(child);
      }
    }
    // rank by hand first, economy and eval second; drop duplicate positions
    const seen = new Set();
    const ranked = [];
    for (const c of children) {
      if (c.state.phase === 'done') { ranked.push({ c, key: Infinity }); continue; }
      const k = stateKey(c.state) + '#' + handRank(c.state).toFixed(0);
      if (seen.has(k)) continue;
      seen.add(k);
      ranked.push({
        c,
        key: 100 * Math.log2(Math.max(1, handRank(c.state)))
          + 25 * handProgress(c.state)
          + 0.25 * evaluate(c.state),
      });
    }
    ranked.sort((a, b) => b.key - a.key);
    frontier = ranked.slice(0, width).map((r) => r.c);
    hooks.onProgress?.({ steps, nodes, ante: frontier[0]?.state.ante ?? 0 });
    if (finished) break;
  }

  // hand milestones: strongest hand reached before each ante starts
  const rows = [];
  let running = null;
  for (let ante = 2; ante <= 8; ante++) {
    const cand = bestByAnte.get(ante - 1);
    if (cand && (!running || cand.value > running.value)) running = cand;
    const snap = running ? snapshot(running.node.state) : null;
    rows.push({
      ante,
      hand: snap?.hand || null,
      handId: snap?.handId || null,
      level: snap?.level || 0,
      value: running?.value || 0,
      line: running ? lineOf(running.node) : [],
    });
  }

  // boss checkpoints: how much power the best line brings to each boss
  const bosses = [];
  let winnableThrough = 0;
  for (let ante = 1; ante <= 8; ante++) {
    const b = bossByAnte.get(ante);
    const row = b
      ? {
        ante,
        reached: true,
        power: b.snap.power,
        req: b.snap.bossReq,
        margin: b.margin,
        hand: b.snap.hand,
        level: b.snap.level,
        line: lineOf(b.node),
      }
      : { ante, reached: false, power: 0, req: 0, margin: 0, hand: null, level: 0, line: [] };
    bosses.push(row);
    if (b && b.margin >= 1 && winnableThrough === ante - 1) winnableThrough = ante;
  }
  if (finished) winnableThrough = 8;

  // replay each reported line once to get its human-readable steps
  const withSteps = (line) => traceLine(seed, opts, line).frames.slice(1).map((f) => f.label);
  for (const r of rows) r.steps = r.line.length ? withSteps(r.line) : [];
  for (const b of bosses) b.steps = b.line.length ? withSteps(b.line) : [];

  return {
    seed: root.seed,
    rows,
    bosses,
    winnableThrough,
    finished: !!finished,
    nodes,
    steps,
    ms: Date.now() - t0,
  };
}
