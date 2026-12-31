/*
 * Play panel: you make the decisions of a run; the engine offers hints.
 * Stateless renderer: main.js owns the run history and passes it in.
 */

import { BLINDS, JOKER_BY_ID, MAX_ANTE } from '../data.js';
import {
  bestHand, bossFor, describeState, fmt, getShop, legalMoves, rerollCost, tagFor,
} from '../sim.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
};

const btn = (label, act, attrs = '', { disabled = false, primary = false, title = '' } = {}) =>
  `<button type="button" class="gbtn${primary ? ' primary' : ''}" data-act="${act}" ${attrs}` +
  `${disabled ? ' disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${label}</button>`;

export function renderGame(root, { game }) {
  root.innerHTML = '';
  if (!game) {
    root.innerHTML = `
      <div class="game-intro">
        <p>Play the run yourself. You choose every blind and every shop purchase,
        and the engine can suggest the next move.</p>
        <div class="game-actions">${btn('Start a run on this seed', 'new', '', { primary: true })}</div>
      </div>`;
    return;
  }

  const s = game.states[game.states.length - 1];
  const over = s.phase === 'dead' || s.phase === 'done';
  const best = bestHand(s);
  const detail = describeState(s);

  const top = el('div', 'game-top');
  const where = over
    ? (s.phase === 'done' ? 'Run won' : 'Run over')
    : s.phase === 'shop' ? `A${s.ante} · Shop` : `A${s.ante} · ${BLINDS[s.blind].name}`;
  top.innerHTML = `
    <div class="game-where">${esc(where)}</div>
    <div class="game-stats">
      <span>$${s.money}</span>
      <span>${esc(best?.hand.name || '—')} <b>L${best?.level || 0}</b></span>
      <span>${s.jokers.length}/${s.slots} jokers</span>
      <span>win ${Math.round(detail.win * 100)}%</span>
    </div>`;
  root.appendChild(top);

  const body = el('div', 'game-body');
  if (over) {
    body.appendChild(el('div', `game-banner ${s.phase === 'done' ? 'won' : 'lost'}`,
      s.phase === 'done'
        ? `Cleared all ${MAX_ANTE} antes.`
        : esc(s.reason || 'Blind failed.')));
  } else if (s.phase === 'blind') {
    body.appendChild(blindCard(s, detail));
  } else {
    body.appendChild(shopCard(s));
  }

  if (game.hintBusy) {
    body.appendChild(el('div', 'game-hint muted', 'Engine is thinking…'));
  } else if (game.hint && !over) {
    body.appendChild(hintCard(game.hint));
  }
  root.appendChild(body);

  const log = el('div', 'game-log');
  const entries = game.log.slice(-8);
  log.innerHTML = entries.length
    ? entries.map((e) => `<div class="game-log-line"><span>${esc(e.text)}</span>${e.detail ? ` <span class="muted">${esc(e.detail)}</span>` : ''}</div>`).join('')
    : '<div class="muted">No decisions yet.</div>';
  root.appendChild(log);

  const foot = el('div', 'game-actions');
  foot.innerHTML = [
    btn('Undo', 'undo', '', { disabled: game.states.length < 2 }),
    btn('Ask engine', 'hint', '', { disabled: over || game.hintBusy || !legalMoves(s).length }),
    btn('New run', 'new', '', { primary: over }),
  ].join('');
  root.appendChild(foot);
}

function blindCard(s, detail) {
  const blind = BLINDS[s.blind];
  const boss = s.blind === 2 ? bossFor(s.seedHash, s.ante) : null;
  const tag = blind.skippable ? tagFor(s.seedHash, s.ante, s.blind) : null;
  const ok = detail.power >= detail.req;
  const card = el('div', 'game-card');
  card.innerHTML = `
    <div class="game-card-title">${esc(blind.name)}${boss ? ` · ${esc(boss.name)}` : ''}</div>
    ${boss ? `<div class="muted small">${esc(boss.blurb)}</div>` : ''}
    <div class="game-numbers">
      <div><span class="muted">need</span> <b>${fmt(detail.req)}</b></div>
      <div><span class="muted">your round score</span> <b class="${ok ? 'good' : 'warn'}">${fmt(detail.power)}</b></div>
      <div><span class="muted">reward</span> <b>$${blind.reward}</b></div>
    </div>
    <div class="game-actions">
      ${btn(`Play ${esc(blind.name)}`, 'play', '', { primary: true })}
      ${tag ? btn(`Skip for ${esc(tag.name)}`, 'skip', '', { title: tag.blurb }) : ''}
    </div>
    ${tag ? `<div class="muted small">Skip: ${esc(tag.blurb)}</div>` : ''}`;
  return card;
}

function shopCard(s) {
  const card = el('div', 'game-card');
  const legal = legalMoves(s);
  const shop = getShop(s);
  const canBuy = (i) => legal.some((m) => m.t === 'buy' && m.idx.length === 1 && m.idx[0] === i);
  const rows = shop.map((item, i) => {
    const can = canBuy(i);
    const reason = !can
      ? (item.cost > s.money ? 'not enough money' : s.buysThisShop >= 2 ? 'two buys per shop' : 'no room')
      : '';
    return `<div class="game-item">
      <div class="game-item-main">
        <div class="game-item-name">${esc(item.name)}${item.free ? ' <span class="tag-free">free</span>' : ''}</div>
        <div class="muted small">${esc(item.blurb || '')}</div>
      </div>
      ${btn(item.cost ? `$${item.cost}` : 'free', 'buy', `data-i="${i}"`, { disabled: !can, title: reason })}
    </div>`;
  });
  card.innerHTML = `
    <div class="game-card-title">Shop</div>
    <div class="game-items">${rows.join('') || '<div class="muted">Sold out.</div>'}</div>
    <div class="game-actions">
      ${btn(`Reroll $${rerollCost(s)}`, 'reroll', '', { disabled: !legal.some((m) => m.t === 'reroll') })}
      ${btn('Leave shop', 'leave', '', { primary: true })}
    </div>
    ${s.jokers.length ? `<div class="game-owned">${s.jokers.map((j) => esc(JOKER_BY_ID[j.id]?.name || j.id)).join(' · ')}</div>` : ''}`;
  return card;
}

function hintCard(hint) {
  const card = el('div', 'game-card hint');
  const rows = hint.moves.map((m, i) => `
    <div class="game-item">
      <div class="game-item-main">
        <div class="game-item-name">${i === 0 ? '★ ' : ''}${esc(m.label)}</div>
        <div class="muted small">eval ${(m.score / 100).toFixed(2)}</div>
      </div>
      ${btn('Play', 'hint-move', `data-i="${i}"`, { primary: i === 0 })}
    </div>`);
  card.innerHTML = `<div class="game-card-title">Engine suggests</div>${rows.join('')}`;
  return card;
}

/** Event delegation target helpers used by main.js. */
export function gameActionFrom(target) {
  const b = target.closest?.('[data-act]');
  if (!b || b.disabled) return null;
  return { act: b.dataset.act, i: b.dataset.i != null ? Number(b.dataset.i) : null };
}

