/*
 * RouteLab — app shell.
 *
 * Owns the UI state, talks to the engine worker, and turns the engine's
 * principal variation into the map, the timeline, the roll log and the
 * inspector.
 */

import { DECKS, MAX_ANTE, STAKES } from './data.js';
import { analyzeRun, planHorizon, projectLine, traceLine } from './search.js';
import { applyMove, createRun, moveLabel, projectRun } from './sim.js';
import { gameActionFrom, renderGame } from './ui/game.js';
import * as P from './ui/panels.js';
import { buildRouteModel, renderRouteMap, renderSpark } from './ui/map.js';

const $ = (id) => document.getElementById(id);
const SEED_CHARS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const dom = {
  form: $('seed-form'),
  seed: $('seed-input'),
  deck: $('deck-select'),
  stake: $('stake-select'),
  analyze: $('analyze-btn'),
  stale: $('stale-dot'),
  dice: $('dice-btn'),

  depth: $('depth-input'),
  width: $('width-input'),
  samples: $('samples-input'),
  budget: $('budget-input'),
  depthVal: $('depth-val'),
  widthVal: $('width-val'),
  samplesVal: $('samples-val'),
  budgetVal: $('budget-val'),
  depthBadge: $('depth-badge'),

  evalNumber: $('eval-number'),
  evalSub: $('eval-sub'),
  evalBarFill: $('eval-bar-fill'),
  evalState: $('eval-state'),
  statWin: $('stat-win'),
  statProjection: $('stat-projection'),
  statEnd: $('stat-end'),

  statsNodes: $('stats-nodes'),
  statsNps: $('stats-nps'),
  statsEvals: $('stats-evals'),
  statsTime: $('stats-time'),
  thinkingDot: $('thinking-dot'),

  terminal: $('terminal'),
  clearLog: $('clear-log'),

  map: $('map'),
  mapCaption: $('map-caption'),
  spark: $('eval-spark'),

  timeline: $('timeline'),
  lineBadge: $('line-badge'),
  copyLine: $('copy-line'),

  rolls: $('rolls'),
  rollsCount: $('rolls-count'),
  candidates: $('candidates'),
  forks: $('forks'),
  plan: $('plan'),
  game: $('game'),
  inspector: $('inspector'),
  inspectorWhere: $('inspector-where'),
  manifest: $('manifest'),
};

const state = {
  status: 'idle',
  result: null,
  live: null,
  projection: null,
  plan: null,
  game: null,
  trace: null,
  selectedMove: 0,
  selectedFrame: -1,
  selectedNode: null,
  selectedNodeKey: null,
  worker: null,
  busy: false,
  lastPayload: null,
  startedAt: 0,
  timer: null,
  source: 'worker',
};

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

function init() {
  for (const deck of DECKS) {
    const opt = document.createElement('option');
    opt.value = deck.id;
    opt.textContent = deck.name;
    opt.title = deck.blurb;
    dom.deck.appendChild(opt);
  }
  for (const stake of STAKES) {
    const opt = document.createElement('option');
    opt.value = stake.id;
    opt.textContent = stake.name;
    opt.title = stake.blurb;
    dom.stake.appendChild(opt);
  }

  const fromHash = readHash();
  if (fromHash.seed) {
    dom.seed.value = fromHash.seed;
    if (fromHash.deck) dom.deck.value = fromHash.deck;
    if (fromHash.stake) dom.stake.value = fromHash.stake;
    if (fromHash.depth) dom.depth.value = fromHash.depth;
    if (fromHash.width) dom.width.value = fromHash.width;
    if (fromHash.samples) dom.samples.value = fromHash.samples;
    if (fromHash.ms) dom.budget.value = fromHash.ms;
  }

  syncSliderLabels();
  bindEvents();
  renderAll();

  // first impression: analyze the default seed straight away
  const seed = sanitize(dom.seed.value) || '7LB9A1C';
  dom.seed.value = seed;
  setTimeout(() => analyze(), 120);
}

function bindEvents() {
  dom.form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    analyze();
  });

  dom.dice.addEventListener('click', () => {
    dom.seed.value = randomSeed();
    markStale();
    analyze();
  });

  dom.seed.addEventListener('input', () => {
    dom.seed.value = dom.seed.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    markStale();
  });

  for (const input of [dom.depth, dom.width, dom.samples, dom.budget]) {
    input.addEventListener('input', () => {
      syncSliderLabels();
      markStale();
    });
  }

  dom.deck.addEventListener('change', markStale);
  dom.stake.addEventListener('change', markStale);

  dom.clearLog.addEventListener('click', () => P.clearTerminal(dom.terminal));

  dom.copyLine.addEventListener('click', copyLine);
  dom.game.addEventListener('click', (ev) => {
    const hit = gameActionFrom(ev.target);
    if (!hit) return;
    if (hit.act === 'new') gameNew();
    else if (hit.act === 'undo') gameUndo();
    else if (hit.act === 'hint') gameHint();
    else if (hit.act === 'play') gameMove({ t: 'play' });
    else if (hit.act === 'skip') gameMove({ t: 'skip' });
    else if (hit.act === 'reroll') gameMove({ t: 'reroll' });
    else if (hit.act === 'leave') gameMove({ t: 'leave' });
    else if (hit.act === 'buy') gameMove({ t: 'buy', idx: [hit.i] });
    else if (hit.act === 'hint-move') {
      const m = state.game?.hint?.moves?.[hit.i];
      if (m) gameMove(m.move);
    }
  });

  for (const [el, key] of [[dom.depth], [dom.width], [dom.samples], [dom.budget]]) {
    el.addEventListener('change', () => {
      // re-run immediately when the user commits a setting change
      if (state.result && !state.busy) analyze();
    });
    el.dataset.key = key;
  }
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

function readSettings() {
  return {
    seed: sanitize(dom.seed.value) || 'BLUEPRINT',
    deck: dom.deck.value,
    stake: dom.stake.value,
    depth: Number(dom.depth.value),
    width: Number(dom.width.value),
    samples: Number(dom.samples.value),
    maxMs: Number(dom.budget.value),
    maxNodes: 600000,
  };
}

function syncSliderLabels() {
  dom.depthVal.textContent = dom.depth.value;
  dom.widthVal.textContent = dom.width.value;
  dom.samplesVal.textContent = dom.samples.value;
  dom.budgetVal.textContent = `${(Number(dom.budget.value) / 1000).toFixed(2).replace(/0$/, '')}s`;
}

function markStale() {
  if (state.result) dom.stale.classList.add('on');
}

function sanitize(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function randomSeed() {
  let s = '';
  for (let i = 0; i < 7; i++) s += SEED_CHARS[Math.floor(Math.random() * SEED_CHARS.length)];
  return s;
}

/* ------------------------------------------------------------------ *
 * Analysis
 * ------------------------------------------------------------------ */

function analyze() {
  const payload = readSettings();
  state.lastPayload = payload;
  state.status = 'thinking';
  state.busy = true;
  state.live = null;
  state.result = null;
  state.projection = null;
  state.plan = null;
  state.trace = null;
  state.selectedMove = 0;
  state.selectedFrame = -1;
  state.selectedNode = null;
  state.selectedNodeKey = null;
  state.startedAt = performance.now();
  dom.seed.value = payload.seed;
  dom.stale.classList.remove('on');
  writeHash(payload);
  setBusy(true);

  P.pushTerminal(dom.terminal,
    `<span class="ln-dim">── analyze  seed ${escapeHtml(payload.seed)} · ${payload.deck} · ${payload.stake} · depth ${payload.depth}</span>`);

  if (state.timer) clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (state.busy) dom.statsTime.textContent = `${((performance.now() - state.startedAt) / 1000).toFixed(2)}s`;
  }, 100);

  renderAll();

  // fresh worker each run so a stale search can never race a new one
  ensureWorker();
  if (state.worker) {
    state.source = 'worker';
    state.worker.postMessage({ type: 'analyze', payload });
  } else {
    runFallback(payload);
  }
}

function ensureWorker() {
  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
  }
  try {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'info') handleInfo(msg.info);
      else if (msg.type === 'done') handleDone(msg.result, msg.projection);
      else if (msg.type === 'plan') handlePlan(msg.plan);
      else if (msg.type === 'error') handleError(msg.message);
    };
    worker.onerror = () => {
      if (state.busy && !state.result) {
        P.pushTerminal(dom.terminal, '<span class="ln-dim">worker unavailable — running in-page</span>');
        state.worker?.terminate();
        state.worker = null;
        state.source = 'inline';
        runFallback(state.lastPayload);
      }
    };
    state.worker = worker;
  } catch {
    state.worker = null;
  }
}

async function runFallback(payload) {
  if (!payload) return;
  state.source = 'inline';
  await new Promise((resolve) => setTimeout(resolve, 40));
  try {
    const result = analyzeRun(payload.seed, payload, { onInfo: handleInfo });
    const best = result.moves?.[0];
    const projection = best ? projectLine(payload.seed, payload, best.pv) : null;
    handleDone(result, projection);
    const planMs = Math.max(400, Math.min(1500, (payload.maxMs || 2500) * 0.5));
    handlePlan(planHorizon(payload.seed, payload, { planMs }));
  } catch (err) {
    handleError(err?.message || String(err));
  }
}

function handleInfo(info) {
  if (!state.busy) return;
  state.live = info;
  P.pushTerminal(dom.terminal, P.infoLine(info));
  if (info.moves?.[0]?.pv) {
    state.trace = traceOf(info.moves[0].pv);
  }
  renderAll();
}

/* ------------------------------------------------------------------ *
 * Play mode: you make the decisions, the engine offers hints
 * ------------------------------------------------------------------ */

function gameNew() {
  const payload = readSettings();
  state.game = {
    seed: payload.seed,
    opts: payload,
    states: [createRun(payload.seed, payload)],
    log: [],
    hint: null,
    hintBusy: false,
  };
  renderAll();
}

function gameCurrent() {
  const g = state.game;
  return g ? g.states[g.states.length - 1] : null;
}

function gameMove(move) {
  const g = state.game;
  const cur = gameCurrent();
  if (!g || !cur) return;
  const label = moveLabel(cur, move);
  // world 0 throughout, so the play matches the analysis and the planner
  const { state: next, event } = applyMove(cur, move, 0);
  g.states.push(next);
  g.log.push({ text: label, detail: event?.text || '' });
  g.hint = null;
  renderAll();
}

function gameUndo() {
  const g = state.game;
  if (!g || g.states.length < 2) return;
  g.states.pop();
  g.log.pop();
  g.hint = null;
  renderAll();
}

function gameHint() {
  const g = state.game;
  const cur = gameCurrent();
  if (!g || !cur || g.hintBusy) return;
  g.hintBusy = true;
  g.hint = null;
  renderAll();
  // yield so the "thinking" state paints before the search blocks the page
  setTimeout(() => {
    try {
      const res = analyzeRun(g.seed, { ...g.opts, from: cur, maxMs: 900, depth: 6 });
      if (state.game === g) {
        g.hint = {
          depth: res.depth,
          moves: res.moves.slice(0, 4).map((m) => ({ label: m.label, score: m.score, move: { t: m.move.t, idx: m.move.idx } })),
        };
      }
    } finally {
      if (state.game === g) g.hintBusy = false;
      renderAll();
    }
  }, 30);
}

function handlePlan(plan) {
  state.plan = plan;
  renderAll();
}

function handleDone(result, projection) {
  state.busy = false;
  state.status = 'ready';
  state.result = result;
  state.live = {
    depth: result.depth,
    score: result.score,
    nodes: result.nodes,
    evals: result.evals,
    nps: result.nps,
    ms: result.ms,
    moves: result.moves,
  };
  state.projection = projection;
  state.selectedMove = 0;
  state.selectedFrame = -1;
  state.selectedNode = null;
  state.selectedNodeKey = null;
  state.trace = traceOf(result.moves[0]?.pv);
  setBusy(false);
  if (state.timer) clearInterval(state.timer);

  P.pushTerminal(dom.terminal,
    `<span class="ln-ok">bestmove ${escapeHtml(result.moves[0]?.label || '—')}</span> <span class="ln-dim">` +
    `score ${P.fmtEval(result.score)} · depth ${result.depth} · ${P.infoNumbers(result)}</span>`);

  renderAll();
}

function handleError(message) {
  state.busy = false;
  state.status = 'idle';
  setBusy(false);
  if (state.timer) clearInterval(state.timer);
  P.pushTerminal(dom.terminal, `<span class="ln-dim">error: ${escapeHtml(message)}</span>`);
  renderAll();
}

function traceOf(pv) {
  if (!state.lastPayload || !pv) return null;
  const line = pv.map((p) => ({ t: p.type, idx: p.idx, sample: p.sample }));
  try {
    return traceLine(state.lastPayload.seed, state.lastPayload, line);
  } catch {
    return null;
  }
}

function setBusy(busy) {
  dom.analyze.disabled = busy;
  dom.thinkingDot.classList.toggle('on', busy);
  const label = busy ? 'Thinking…' : 'Analyze route';
  dom.analyze.querySelector('.btn-text').textContent = label;
  if (!busy) dom.statsTime.textContent = state.result ? `${(state.result.ms / 1000).toFixed(2)}s` : '—';
}

/* ------------------------------------------------------------------ *
 * Interactions
 * ------------------------------------------------------------------ */

function selectMove(index) {
  if (!state.result?.moves?.[index]) return;
  state.selectedMove = index;
  state.selectedFrame = -1;
  state.selectedNode = null;
  state.trace = traceOf(state.result.moves[index].pv);
  recomputeProjection();
  renderAll();
}

/** Greedy continuation from the end of the displayed line. */
function recomputeProjection() {
  if (!state.trace) {
    state.projection = null;
    return;
  }
  try {
    const proj = projectRun(state.trace.state);
    state.projection = {
      ante: proj.ante,
      phase: proj.phase,
      reason: proj.reason || '',
      steps: proj.steps,
      endAnte: state.trace.state.ante,
      endPhase: state.trace.state.phase,
    };
  } catch {
    state.projection = null;
  }
}

function selectFrame(index) {
  if (!state.trace || index < 0 || index >= state.trace.frames.length) return;
  state.selectedFrame = index;
  state.selectedNode = null;
  const before = index > 0 ? state.trace.frames[index - 1].state : state.trace.frames[index].state;
  state.selectedNodeKey = `${before.ante}-${before.blind}`;
  renderAll();
}

function selectNode(node) {
  if (!node) return;
  // if the line passes through this blind, select that decision
  const trace = state.trace;
  if (trace) {
    for (let i = 1; i < trace.frames.length; i++) {
      const before = trace.frames[i - 1].state;
      if (`${before.ante}-${before.blind}` === node.key) {
        state.selectedFrame = i;
        state.selectedNode = null;
        state.selectedNodeKey = node.key;
        renderAll();
        return;
      }
    }
  }
  state.selectedFrame = -1;
  state.selectedNode = node;
  state.selectedNodeKey = node.key;
  renderAll();
}

async function copyLine() {
  if (!state.trace) return;
  const p = state.lastPayload || {};
  const lines = [
    `RouteLab — seed ${p.seed} (${p.deck} deck, ${p.stake} stake)`,
    `Engine eval ${P.fmtEval(state.result?.moves?.[state.selectedMove]?.score ?? 0)} · depth ${state.result?.depth ?? '?'}`,
  ];
  state.trace.frames.forEach((frame, i) => {
    if (i === 0) return;
    const before = state.trace.frames[i - 1].state;
    const where = `A${before.ante} ${['Small', 'Big', 'Boss'][before.blind]}`;
    lines.push(`${where.padEnd(9)} ${frame.label}${frame.event ? ` — ${frame.event.text}` : ''}`);
  });
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    dom.copyLine.textContent = 'copied';
  } catch {
    dom.copyLine.textContent = 'failed';
  }
  setTimeout(() => { dom.copyLine.textContent = 'copy'; }, 1400);
}

/* ------------------------------------------------------------------ *
 * Render
 * ------------------------------------------------------------------ */

function renderAll() {
  const selected = state.result?.moves?.[state.selectedMove] || state.live?.moves?.[0] || null;

  // eval card
  P.renderEval(dom, {
    live: state.live,
    trace: state.trace,
    projection: state.projection,
    status: state.status,
    selectedMove: selected,
  });

  // engine stats
  const live = state.live;
  dom.statsNodes.textContent = live ? P.fmtShort(live.nodes) : '—';
  dom.statsNps.textContent = live ? P.fmtShort(live.nps || 0) : '—';
  dom.statsEvals.textContent = live ? P.fmtShort(live.evals || 0) : '—';
  dom.statsTime.textContent = state.busy
    ? `${((performance.now() - state.startedAt) / 1000).toFixed(2)}s`
    : state.result ? `${(state.result.ms / 1000).toFixed(2)}s` : '—';
  dom.depthBadge.textContent = live ? `d${live.depth} / ${dom.depth.value}` : '—';

  // map
  const model = state.trace
    ? buildRouteModel({
      trace: state.trace,
      seed: state.lastPayload?.seed || dom.seed.value,
      deck: state.lastPayload?.deck || dom.deck.value,
      stake: state.lastPayload?.stake || dom.stake.value,
      selectedFrame: state.selectedNodeKey,
      projected: state.projection?.steps,
    })
    : null;

  if (model) {
    dom.map.classList.toggle('thinking', state.busy);
    renderRouteMap(dom.map, model, {
      thinking: state.busy,
      onSelect: selectNode,
    });
    dom.mapCaption.innerHTML = captionFor(model, state);
    renderSpark(dom.spark, state.trace.frames.map((f) => f.eval), {
      dead: state.trace.state.phase === 'dead',
    });
  } else {
    dom.map.innerHTML = '<div class="map-empty">Enter a seed and hit analyze — the engine will search eight antes of decisions.</div>';
    dom.mapCaption.textContent = 'Enter a seed to map its route.';
    renderSpark(dom.spark, []);
  }

  // timeline
  P.renderTimeline(dom.timeline, {
    trace: state.trace,
    selectedFrame: state.selectedFrame,
    onSelect: selectFrame,
    projection: state.projection,
    onProjected: (step) => selectNode({
      key: `${step.ante}-${step.blind}`,
      ante: step.ante,
      blind: step.blind,
      projected: true,
      status: 'idle',
    }),
  });

  const alt = state.selectedMove > 0;
  dom.lineBadge.textContent = alt ? `alt line · ${P.fmtEval(selected?.score ?? 0)}` : 'best line';
  dom.lineBadge.className = `line-badge ${alt ? 'alt' : ''}`;

  // candidates
  P.renderCandidates(dom.candidates, {
    moves: state.result?.moves || state.live?.moves || [],
    selected: state.selectedMove,
    onSelect: selectMove,
  });

  // play panel
  renderGame(dom.game, { game: state.game });

  // strategic plan
  P.renderPlan(dom.plan, { plan: state.plan, busy: state.busy });

  // forks
  P.renderForks(dom.forks, {
    pv: state.result?.moves?.[state.selectedMove]?.pv || state.live?.moves?.[0]?.pv,
    onSelect: selectFrame,
  });

  // rolls
  P.renderRolls(dom.rolls, { trace: state.trace });
  dom.rollsCount.textContent = state.trace ? `${Math.max(0, state.trace.frames.length - 1)} decisions` : '';

  // inspector
  P.renderInspector(dom.inspector, {
    trace: state.trace,
    selectedFrame: state.selectedFrame,
    node: state.selectedNode,
    seed: state.lastPayload?.seed || dom.seed.value,
    deck: state.lastPayload?.deck || dom.deck.value,
    stake: state.lastPayload?.stake || dom.stake.value,
    pv: state.result?.moves?.[state.selectedMove]?.pv || state.live?.moves?.[0]?.pv,
  });

  const frame = state.selectedFrame >= 0 ? state.trace?.frames?.[state.selectedFrame] : null;
  dom.inspectorWhere.textContent = state.selectedNode
    ? `A${state.selectedNode.ante} · blind`
    : frame
      ? `A${frame.state.ante} · step ${state.selectedFrame}`
      : 'nothing selected';

  // manifest
  P.renderManifest(dom.manifest, {
    seed: state.lastPayload?.seed || dom.seed.value,
    deck: state.lastPayload?.deck || dom.deck.value,
    stake: state.lastPayload?.stake || dom.stake.value,
    trace: state.trace,
  });
}

function captionFor(model, st) {
  const last = model.last;
  const endState = st.trace?.state;
  const parts = [];
  const cleared = model.nodes.filter((n) => n.status === 'played').length;
  const skipped = model.nodes.filter((n) => n.status === 'skipped').length;
  parts.push(`<strong>${cleared}</strong> blind${cleared === 1 ? '' : 's'} played · <strong>${skipped}</strong> skipped`);
  if (endState?.phase === 'dead') {
    parts.push(`line dies at <strong>${'A' + last.ante + ' ' + ['Small', 'Big', 'Boss'][last.blind]}</strong>`);
  } else if (endState?.phase === 'done') {
    parts.push('<strong>clears all eight antes</strong>');
  } else if (last) {
    parts.push(`line runs to <strong>A${last.ante} ${['Small', 'Big', 'Boss'][last.blind]}</strong>`);
  }
  if (st.projection) {
    const proj = st.projection;
    parts.push(proj.phase === 'dead' ? `greedy finish: dies A${proj.ante}` : `greedy finish: A${Math.min(proj.ante, MAX_ANTE)}`);
  }
  return parts.join(' · ');
}

/* ------------------------------------------------------------------ *
 * Hash routing
 * ------------------------------------------------------------------ */

function readHash() {
  const out = {};
  const raw = location.hash.replace(/^#/, '');
  if (!raw) return out;
  for (const part of raw.split('&')) {
    const [k, v] = part.split('=');
    if (k && v) out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

function writeHash(payload) {
  const hash = `seed=${encodeURIComponent(payload.seed)}&deck=${payload.deck}&stake=${payload.stake}` +
    `&depth=${payload.depth}&width=${payload.width}&samples=${payload.samples}&ms=${payload.maxMs}`;
  try {
    history.replaceState(null, '', `#${hash}`);
  } catch {
    /* ignore */
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

init();
