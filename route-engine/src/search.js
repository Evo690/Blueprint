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
  applyMove, createRun, evaluate, getShop, legalMoves, moveLabel, movePrior, stateKey,
} from './sim.js';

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
  const root = createRun(seed, opts);
  const ctx = {
    nodes: 0,
    leafEvals: 0,
    width: Math.max(1, Math.min(6, opts.width ?? 3)),
    samples: Math.max(1, Math.min(8, opts.samples ?? 3)),
    maxNodes: opts.maxNodes ?? 160000,
    maxMs: opts.maxMs ?? 2600,
    started: t0,
    stopped: false,
    evalCache: new Map(),
    best: null,
    iteration: 0,
  };

  const checkBudget = () => {
    if (ctx.stopped) throw new StopSearch();
    if (ctx.nodes >= ctx.maxNodes || Date.now() - t0 > ctx.maxMs) {
      ctx.stopped = true;
      throw new StopSearch();
    }
  };

  const maxDepth = clampDepth(opts.depth ?? 8);
  let lastComplete = null;
  let rootMoves = [];

  for (let depth = 1; depth <= maxDepth; depth++) {
    ctx.iteration = depth;
    if (ctx.stopped) break;
    try {
      const result = searchRoot(root, depth, ctx, checkBudget, rootMoves);
      lastComplete = result;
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

  if (!lastComplete) {
    // budget was too small for even one ply: fall back to static ordering
    const fallback = staticRoot(root, ctx);
    lastComplete = fallback;
    rootMoves = fallback.moves;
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
