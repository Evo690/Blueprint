/*
 * Panel renderers. Everything is plain DOM so the app stays dependency-free.
 */

import { JOKER_BY_ID, MAX_ANTE, RARITY_COLOR } from '../data.js';
import { bossFor, buildStats, describeState, fmt, requirement, tagFor, voucherFor, winChance } from '../sim.js';

export const fmtEval = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v / 100).toFixed(2)}`;
export const evalClass = (v) => (v >= 0 ? 'pos' : 'neg');

const h = (tag, className, html) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html != null) node.innerHTML = html;
  return node;
};

export const fmtShort = (n) => {
  const v = Math.round(Number(n) || 0);
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e4) return `${(v / 1e3).toFixed(0)}k`;
  if (v >= 1000) return `${(v / 1e3).toFixed(1)}k`;
  return String(v);
};

export const infoNumbers = (result) =>
  `${fmtShort(result.nodes)} nodes · ${fmtShort(result.nps)} nps · ${(result.ms / 1000).toFixed(2)}s`;

const short = (s, n) => {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
};

const blink = (blind) => (blind === 0 ? 'SM' : blind === 1 ? 'BG' : 'BS');

/* ------------------------------------------------------------------ *
 * Eval card
 * ------------------------------------------------------------------ */

export function renderEval(doc, view) {
  const { live, trace, projection, status } = view;
  const finalState = trace?.state;
  const score = view.selectedMove?.score ?? live?.score ?? null;

  const numEl = doc.evalNumber;
  const barFill = doc.evalBarFill;
  const subEl = doc.evalSub;

  if (score == null) {
    numEl.textContent = '—';
    numEl.className = 'eval-number';
    subEl.textContent = status === 'thinking' ? 'searching the run…' : 'run a seed to begin';
  } else {
    numEl.textContent = fmtEval(score);
    numEl.className = `eval-number ${evalClass(score)}`;
    const pct = Math.min(100, (Math.abs(score) / 900) * 50);
    if (score >= 0) {
      barFill.style.left = '50%';
      barFill.style.width = `${pct}%`;
      barFill.className = 'eval-bar-fill pos';
    } else {
      barFill.style.left = `${50 - pct}%`;
      barFill.style.width = `${pct}%`;
      barFill.className = 'eval-bar-fill';
    }
    subEl.textContent = phraseFor(finalState, score);
  }

  const win = finalState ? winChance(finalState) : null;
  doc.statWin.textContent = win == null ? '—' : `${Math.round(win * 100)}%`;
  doc.statWin.style.color = win == null ? '' : win > 0.6 ? 'var(--green)' : win > 0.33 ? 'var(--gold)' : 'var(--red)';
  doc.statProjection.textContent = projection ? `A${Math.min(projection.ante, MAX_ANTE)}` : '—';
  doc.statEnd.textContent = finalState
    ? finalState.phase === 'dead'
      ? `died A${finalState.ante}`
      : finalState.phase === 'done'
        ? 'cleared 8'
        : `A${finalState.ante} ${blink(finalState.blind)}`
    : '—';

  const statePill = doc.evalState;
  statePill.textContent = status === 'thinking' ? 'thinking' : status === 'ready' ? 'ready' : 'idle';
  statePill.className = `tag-pill ${status === 'thinking' ? 'thinking' : status === 'ready' ? 'ready' : ''}`;
}

function phraseFor(state, score) {
  if (!state) return '';
  if (state.phase === 'dead') return 'this line dies — the engine prefers another.';
  if (state.phase === 'done') return 'all eight antes cleared.';
  if (score > 400) return 'cruising — plenty of headroom for the next boss.';
  if (score > 150) return 'comfortable margin over the next boss.';
  if (score > 30) return 'thin but playable edge.';
  if (score > -80) return 'coin flip — one bad shop from dying.';
  return 'the wheels are coming off.';
}

/* ------------------------------------------------------------------ *
 * Candidates
 * ------------------------------------------------------------------ */

export function renderCandidates(el, { moves, selected, onSelect }) {
  el.innerHTML = '';
  if (!moves?.length) {
    el.appendChild(h('div', 'empty-state', 'Every first decision, scored by search.'));
    return;
  }
  const best = moves[0].score;
  const min = Math.min(...moves.map((m) => m.score));
  const max = Math.max(...moves.map((m) => m.score));
  const span = Math.max(1, max - min);

  moves.forEach((m, i) => {
    const wrap = h('button', `cand ${i === selected ? 'active' : ''}`);
    wrap.type = 'button';
    const pct = 12 + ((m.score - min) / span) * 88;
    const bar = h('div', 'cand-bar');
    bar.style.width = `${pct}%`;
    wrap.appendChild(bar);

    const row = h('div', 'cand-row');
    row.appendChild(h('span', 'cand-label', escapeHtml(short(m.label, 30))));
    const cls = m.score >= 0 ? 'pos' : m.score < -600 ? 'neg' : 'near';
    row.appendChild(h('span', `cand-score ${cls}`, fmtEval(m.score)));
    wrap.appendChild(row);

    const sub = h('div', 'cand-sub');
    const delta = i === 0 ? 'best' : `${fmtEval(m.score - best)}`;
    sub.appendChild(h('span', '', `${m.chance ? 'sampled worlds' : 'exact'} · ${delta}`));
    sub.appendChild(h('span', 'cand-flag', i === 0 ? '★' : ''));
    wrap.appendChild(sub);

    const next = (m.pv || []).slice(1, 4).map((e) => e.label).join(' → ');
    if (next) {
      wrap.appendChild(h('div', 'cand-next', `→ ${escapeHtml(short(next, 42))}`));
    }

    wrap.addEventListener('click', () => onSelect?.(i));
    el.appendChild(wrap);
  });
}

/* ------------------------------------------------------------------ *
 * Forks: decisions where the engine had a real choice
 * ------------------------------------------------------------------ */

/** Short list of the decisions that shape a line: shop buys and skips. */
function keyDecisions(steps = []) {
  const picks = steps.filter((x) => /^(Buy|Skip)/.test(x));
  if (!picks.length) return 'no buys or skips';
  const shown = picks.slice(0, 4).map((x) => escapeHtml(x));
  const more = picks.length > 4 ? ` <span class="muted">+${picks.length - 4}</span>` : '';
  return shown.join(' → ') + more;
}

/**
 * Strategic plan: strongest hand reachable before each ante on the planner's
 * best line, and the power margin against each boss.
 */
export function renderPlan(el, { plan, busy }) {
  el.innerHTML = '';
  if (!plan) {
    el.appendChild(h('div', 'empty-state', busy ? 'planning the run…' : 'Run an analysis to see the plan.'));
    return;
  }

  const win = plan.winnableThrough;
  const head = h('div', 'plan-head');
  const verdict = win >= 8 && plan.finished
    ? 'Winnable through A8'
    : win > 0 ? `Winnable through A${win}` : 'Not winnable on this line';
  head.appendChild(h('div', `plan-win ${win >= 8 ? 'good' : win >= 4 ? 'mid' : 'bad'}`, escapeHtml(verdict)));
  head.appendChild(h('div', 'plan-sub muted',
    `${plan.nodes.toLocaleString('en-US')} lines planned · ${plan.ms} ms · world 0 (replays exactly)`));
  el.appendChild(head);

  el.appendChild(h('div', 'plan-label', 'Strongest hand before each ante'));
  const list = h('ol', 'plan-rows');
  for (const row of plan.rows) {
    const li = h('li', 'plan-row');
    li.appendChild(h('span', 'plan-ante', `A${row.ante}`));
    const hand = row.hand ? `${escapeHtml(row.hand)} <span class="plan-lv">L${row.level}</span>` : '—';
    li.appendChild(h('span', 'plan-hand', hand));
    li.appendChild(h('span', 'plan-how', keyDecisions(row.steps)));
    li.title = (row.steps || []).join('\n');
    list.appendChild(li);
  }
  el.appendChild(list);

  el.appendChild(h('div', 'plan-label', 'Power against each boss (× requirement)'));
  const strip = h('div', 'plan-bosses');
  for (const b of plan.bosses) {
    const tone = !b.reached ? 'na' : b.margin >= 1.5 ? 'safe' : b.margin >= 1 ? 'tight' : 'lose';
    const cell = h('div', `plan-boss ${tone}`);
    cell.appendChild(h('span', 'pb-ante', `A${b.ante}`));
    cell.appendChild(h('span', 'pb-m', b.reached ? `${b.margin.toFixed(1)}×` : '—'));
    cell.title = b.reached
      ? `${fmtShort(b.power)} power vs ${fmtShort(b.req)} · ${b.hand} L${b.level}`
      : 'line does not reach this boss';
    strip.appendChild(cell);
  }
  el.appendChild(strip);
}

export function renderForks(el, { pv, onSelect }) {
  el.innerHTML = '';
  if (!pv?.length) {
    el.appendChild(h('div', 'empty-state', 'Each decision the engine weighed, with the runner-up.'));
    return;
  }
  let shown = 0;
  pv.forEach((entry, index) => {
    const alts = entry.alts;
    if (!alts || alts.length < 2) return;
    const runnerUp = alts.find((a) => a.label !== entry.label) || alts[1];
    if (!runnerUp) return;
    const gap = alts[0].score - runnerUp.score;
    if (gap < 1) return;

    const row = h('button', 'fork');
    row.type = 'button';
    row.appendChild(h('span', 'fork-where', `A${entry.ante} ${entry.blind === 0 ? 'SM' : entry.blind === 1 ? 'BG' : 'BS'}`));
    const body = h('div', 'fork-body');
    body.appendChild(h('span', 'fork-chose', `✓ ${escapeHtml(short(entry.label, 32))}`));
    body.appendChild(h('span', 'fork-alt', `✗ ${escapeHtml(short(runnerUp.label, 30))} · ${fmtEval(runnerUp.score)}`));
    row.appendChild(body);
    row.appendChild(h('span', 'fork-gap', `${fmtEval(gap)}`));
    row.addEventListener('click', () => onSelect?.(index));
    el.appendChild(row);
    shown++;
  });
  if (!shown) {
    el.appendChild(h('div', 'empty-state', 'No close calls yet — the engine agreed with itself on every step.'));
  }
}

/* ------------------------------------------------------------------ *
 * Principal variation / timeline
 * ------------------------------------------------------------------ */

export function renderTimeline(el, { trace, selectedFrame, onSelect, projection, onProjected }) {
  el.innerHTML = '';
  if (!trace || trace.frames.length < 2) {
    el.appendChild(h('div', 'empty-state', "The engine's best line appears here, move by move."));
    return;
  }

  trace.frames.forEach((frame, i) => {
    if (i === 0) return;
    const before = trace.frames[i - 1].state;
    const step = h('button', `tl-step ${i === selectedFrame ? 'active' : ''}`);
    step.type = 'button';

    const top = h('div', 'tl-top');
    top.appendChild(h('span', '', `A${before.ante} · ${blindName(before.blind)}`));
    top.appendChild(h('span', `tl-eval ${evalClass(frame.eval)}`, fmtEval(frame.eval)));
    step.appendChild(top);

    step.appendChild(h('div', 'tl-label', escapeHtml(frame.label)));
    const subText = frame.event
      ? frame.event.text + (frame.event.detail ? ` · ${frame.event.detail}` : '')
      : '';
    step.appendChild(h('div', 'tl-sub', escapeHtml(subText)));

    step.addEventListener('click', () => onSelect?.(i));
    el.appendChild(step);
    if (i < trace.frames.length - 1) el.appendChild(h('span', 'tl-arrow', '→'));
  });

  // greedy continuation, so the strip shows the whole run
  if (projection?.steps?.length) {
    const seen = new Set();
    trace.frames.slice(1).forEach((frame, i) => {
      const before = trace.frames[i].state;
      seen.add(`${before.ante}-${before.blind}`);
    });
    const picks = new Map();
    for (const step of projection.steps) {
      const key = `${step.ante}-${step.blind}`;
      if (seen.has(key)) continue;
      const cur = picks.get(key);
      const rank = (s) => (s.kind === 'play' ? 3 : s.kind === 'skip' ? 2 : s.kind === 'leave' ? 1 : 0);
      if (!cur || rank(step) > rank(cur)) picks.set(key, step);
    }
    let count = 0;
    for (const step of picks.values()) {
      if (count++ > 12) break;
      el.appendChild(h('span', 'tl-arrow projected', '⋯'));
      const chip = h('button', 'tl-step projected');
      chip.type = 'button';
      const top = h('div', 'tl-top');
      top.appendChild(h('span', '', `A${step.ante} · ${blindName(step.blind)}`));
      top.appendChild(h('span', 'tl-eval', 'proj'));
      chip.appendChild(top);
      chip.appendChild(h('div', 'tl-label', escapeHtml(step.label)));
      chip.appendChild(h('div', 'tl-sub', `greedy finish · $${step.money}`));
      chip.addEventListener('click', () => onProjected?.(step));
      el.appendChild(chip);
    }
    if (count > 0) {
      el.appendChild(h('div', 'tl-note', '⋯ = projected finish (greedy, not searched)'));
    }
  }

  const active = el.querySelector('.tl-step.active');
  if (active && typeof active.scrollIntoView === 'function') {
    active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function blindName(i) {
  return i === 0 ? 'Small' : i === 1 ? 'Big' : 'Boss';
}

/* ------------------------------------------------------------------ *
 * Rolls log — the "random things" feed
 * ------------------------------------------------------------------ */

export function renderRolls(el, { trace }) {
  el.innerHTML = '';
  if (!trace || trace.frames.length < 2) {
    el.appendChild(h('div', 'empty-state', 'Shops, tags, boss blinds and pack hits along the line.'));
    return;
  }

  const events = [];
  trace.frames.forEach((frame, i) => {
    if (i === 0 || !frame.event) return;
    const before = trace.frames[i - 1].state;
    events.push({ frame, before, event: frame.event, index: i });
    // surface the boss that this blind actually is
    if (before.blind === 2 && frame.event.type !== 'leave') {
      const boss = bossFor(before.seedHash, before.ante);
      events.push({
        before,
        bossLine: true,
        event: { type: 'boss', text: `${boss.glyph} ${boss.name} — ${boss.blurb}`, boss },
      });
    }
  });

  for (const item of events) {
    if (item.bossLine) {
      const row = h('div', 'roll');
      row.appendChild(h('span', 'roll-where', `A${item.before.ante} · BS`));
      row.appendChild(h('span', 'roll-icon', '☠'));
      row.appendChild(h('span', 'roll-text', `<span class="em">${escapeHtml(item.event.text)}</span>`));
      el.appendChild(row);
      continue;
    }
    const { before, event, frame } = item;
    const row = h('div', `roll ${event.type === 'fail' ? 'fail' : ''}`);

    row.appendChild(h('span', 'roll-where', `A${before.ante} · ${blink(before.blind)}`));
    row.appendChild(h('span', 'roll-icon', iconFor(event)));

    let text = escapeHtml(event.text);
    if (event.type === 'clear' || event.type === 'fail') {
      const luck = event.res.raw ? event.res.score / event.res.raw : 1;
      text += ` <span class="luck">drew ${luck.toFixed(2)}×</span>`;
    }
    if (event.detail) text += ` <span class="luck">${escapeHtml(event.detail)}</span>`;
    row.appendChild(h('span', 'roll-text', text));
    el.appendChild(row);
  }

  el.scrollTop = el.scrollHeight;
}

function iconFor(event) {
  switch (event.type) {
    case 'clear': return '✓';
    case 'fail': return '✕';
    case 'tag': return '↷';
    case 'buy': return '▣';
    case 'reroll': return '⟳';
    case 'leave': return '→';
    default: return '·';
  }
}

/* ------------------------------------------------------------------ *
 * Inspector
 * ------------------------------------------------------------------ */

export function renderInspector(el, view) {
  const { trace, selectedFrame, node, seed, deck, stake, pv } = view;
  el.innerHTML = '';

  // node-only selection (a blind the line never reached)
  if (node && (selectedFrame == null || selectedFrame < 0)) {
    const base = trace?.frames?.[0]?.state;
    const req = base ? requirement(base, node.ante, node.blind) : 0;
    el.appendChild(inspHeader(node.ante, node.blind, node.boss, 'seed'));
    const grid = h('div', 'insp-grid');
    grid.appendChild(cell('requirement', fmt(req)));
    if (node.boss) grid.appendChild(cell('boss', `${node.boss.name}`, node.boss.blurb));
    if (node.blind < 2) {
      const tag = base ? tagFor(base.seedHash, node.ante, node.blind) : null;
      if (tag) grid.appendChild(cell('skip tag', `${tag.name}`, tag.blurb));
    }
    const voucher = base ? voucherFor(base.seedHash, node.ante) : null;
    if (voucher) grid.appendChild(cell('voucher', voucher.name, voucher.blurb));
    el.appendChild(grid);
    el.appendChild(h('p', 'insp-line', node.projected
      ? 'On the projected finish — a greedy continuation from the end of this line.'
      : 'This blind is not on the selected line.'));
    return;
  }

  if (selectedFrame == null || !trace?.frames?.[selectedFrame]) {
    el.appendChild(h('div', 'empty-state', 'Click any node on the map or any move in the line.'));
    return;
  }

  const frame = trace.frames[selectedFrame];
  const before = selectedFrame > 0 ? trace.frames[selectedFrame - 1].state : frame.state;
  const state = frame.state;
  const stats = buildStats(state);
  const detail = describeState(state);
  const isDead = state.phase === 'dead';
  const eventType = frame.event?.type;
  const badgeKind = isDead ? 'dead' : before.blind === 2 ? 'boss' : before.phase === 'shop' ? 'shop' : '';

  el.appendChild(inspHeader(before.ante, before.blind, null, badgeKind === 'boss' ? 'boss' : before.phase === 'shop' ? 'shop' : '', frame.label));

  const grid = h('div', 'insp-grid');
  grid.appendChild(cell('money', `$${state.money}`));
  grid.appendChild(cell('best hand', `${escapeHtml(stats.hand)} L${stats.level}`));
  grid.appendChild(cell('power', fmt(stats.perHand)));
  grid.appendChild(cell('round score', fmt(stats.perHand * stats.hands)));
  grid.appendChild(cell('hands', `${stats.hands}`));
  grid.appendChild(cell('requirement', fmt(requirement(state, before.ante, before.blind))));
  grid.appendChild(cell('eval', fmtEval(detail.eval)));
  grid.appendChild(cell('win', `${Math.round(detail.win * 100)}%`));
  el.appendChild(grid);

  const jokerRow = h('div', 'insp-jokers');
  if (state.jokers.length === 0) jokerRow.appendChild(h('span', 'insp-line', 'no jokers yet'));
  for (const inst of state.jokers) {
    const joker = JOKER_BY_ID[inst.id];
    if (!joker) continue;
    const chip = h('span', `joker-chip ${inst.negative ? 'neg' : ''}`);
    const glyph = h('span', `joker-glyph ${joker.rare}`, escapeHtml(joker.glyph));
    chip.appendChild(glyph);
    chip.appendChild(document.createTextNode(joker.name));
    chip.title = `${joker.name} — ${joker.blurb}${inst.negative ? ' (Negative)' : ''}`;
    jokerRow.appendChild(chip);
  }
  el.appendChild(jokerRow);

  if (frame.event) {
    const line = h('p', 'insp-line', escapeHtml(frame.event.text + (frame.event.detail ? ` · ${frame.event.detail}` : '')));
    el.appendChild(line);
  }

  const alts = pv?.[selectedFrame]?.alts;
  if (alts?.length) {
    const box = h('div', 'insp-alts');
    box.appendChild(h('div', 'stat-label', 'engine considered'));
    alts.forEach((alt) => {
      const taken = alt.label === frame.label;
      const row = h('div', `alt-row ${taken ? 'taken' : ''}`);
      row.appendChild(h('span', '', escapeHtml(short(alt.label, 26))));
      row.appendChild(h('span', 'alt-score', fmtEval(alt.score)));
      box.appendChild(row);
    });
    el.appendChild(box);
  }
}

function inspHeader(ante, blind, boss, kind, name) {
  const wrap = h('div', 'insp-title');
  const badge = h('span', `insp-badge ${kind === 'boss' ? 'boss' : kind === 'dead' ? 'dead' : kind === 'shop' ? 'shop' : ''}`,
    kind === 'boss' ? 'boss' : kind === 'dead' ? 'dead' : kind === 'shop' ? 'shop' : blind === 2 ? 'boss' : 'blind');
  wrap.appendChild(badge);
  wrap.appendChild(h('span', 'insp-name', `${name || `Ante ${ante} · ${blindName(blind)}`}`));
  return wrap;
}

function cell(label, value, title) {
  const box = h('div', 'insp-cell');
  box.appendChild(h('span', 'stat-label', label));
  const v = h('span', 'stat-value', escapeHtml(value));
  if (title) v.title = title;
  box.appendChild(v);
  return box;
}

/* ------------------------------------------------------------------ *
 * Seed manifest
 * ------------------------------------------------------------------ */

export function renderManifest(el, { seed, deck, stake, trace }) {
  el.innerHTML = '';
  if (!seed) {
    el.appendChild(h('div', 'empty-state', 'Boss blinds, vouchers and skip tags for all 8 antes.'));
    return;
  }
  const base = { seedHash: hashOf(seed), stakeReqMult: 1 };
  const state = trace?.frames?.[0]?.state;
  const hash = state?.seedHash ?? base.seedHash;

  for (let ante = 1; ante <= MAX_ANTE; ante++) {
    const boss = bossFor(hash, ante);
    const voucher = voucherFor(hash, ante);
    const row = h('div', 'man-row');
    row.appendChild(h('div', 'man-ante', `A${ante}`));
    const body = h('div', 'man-body');
    const bossLine = h('div', 'man-boss');
    bossLine.innerHTML = `<span class="glyph">${boss.glyph}</span><span>${escapeHtml(boss.name)}</span>`;
    body.appendChild(bossLine);
    body.appendChild(h('div', 'man-sub', escapeHtml(boss.blurb)));

    const tags = h('div', 'man-tags');
    for (let blind = 0; blind < 2; blind++) {
      const tag = tagFor(hash, ante, blind);
      const t = h('span', 'man-tag', `${blink(blind)} ↷ ${escapeHtml(tag.name.replace(' Tag', ''))}`);
      t.title = `${tag.name} — ${tag.blurb}`;
      tags.appendChild(t);
    }
    body.appendChild(tags);
    body.appendChild(h('div', 'man-sub', `▦ ${escapeHtml(voucher.name)} — ${escapeHtml(voucher.blurb)}`));
    row.appendChild(body);
    el.appendChild(row);
  }
}

function hashOf(seed) {
  // matches sim.hashString without importing it twice in render paths
  const str = String(seed || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'BLUEPRINT';
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/* ------------------------------------------------------------------ *
 * Terminal
 * ------------------------------------------------------------------ */

export function pushTerminal(el, html, max = 160) {
  const line = document.createElement('div');
  line.innerHTML = html;
  el.appendChild(line);
  while (el.childElementCount > max) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}

export function clearTerminal(el) {
  el.innerHTML = '';
}

export function infoLine(info, result) {
  const pv = (info.pv || result?.pv || []).slice(0, 5).map((p) => p.label).join(' → ');
  const pvTail = (info.pv || []).length > 5 ? ' …' : '';
  return `<span class="ln-dim">info</span> <span class="ln-depth">depth ${info.depth}</span> ` +
    `<span class="ln-ok">score ${fmtEval(info.score)}</span> ` +
    `nodes ${fmt(info.nodes)} nps ${fmt(info.nps || 0)} ` +
    `<span class="ln-pv">pv ${escapeHtml(pv)}${pvTail}</span>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export { RARITY_COLOR };
