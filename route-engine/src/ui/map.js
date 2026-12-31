/*
 * The route map: 8 autores (antes) × 3 blind slots, drawn as an SVG ladder.
 * The engine's line is drawn as a glowing path; skips, shops and deaths get
 * their own visual language.
 */

import { bossFor, createRun, fmt, requirement } from '../sim.js';
import { BLINDS, MAX_ANTE } from '../data.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function buildRouteModel({ trace, seed, deck, stake, selectedFrame = -1, projected = null }) {
  const base = createRun(seed, { deck, stake });
  const nodes = new Map();
  const path = [];
  const shopNotes = new Map();

  const ensure = (ante, blind) => {
    const key = `${ante}-${blind}`;
    if (!nodes.has(key)) {
      nodes.set(key, {
        key,
        ante,
        blind,
        status: 'idle',
        score: 0,
        req: requirement(base, ante, blind),
        tag: null,
        event: null,
        detail: '',
        selected: false,
        boss: blind === 2 ? bossFor(base.seedHash, ante) : null,
        shops: 0,
      });
    }
    return nodes.get(key);
  };

  // always seed the whole grid so the map shows the terrain, not just the line
  for (let ante = 1; ante <= MAX_ANTE; ante++) {
    for (let blind = 0; blind < 3; blind++) ensure(ante, blind);
  }

  const mark = (ante, blind, status, extra = {}) => {
    const node = ensure(ante, blind);
    if (status) node.status = status;
    Object.assign(node, extra);
    const key = node.key;
    if (path[path.length - 1] !== key && (status === 'played' || status === 'skipped' || status === 'dead')) {
      path.push(key);
    }
    return node;
  };

  if (trace) {
    trace.frames.forEach((frame, i) => {
      if (i === 0) return;
      const before = trace.frames[i - 1].state;
      const event = frame.event;
      if (!event) return;
      const { ante, blind } = before;

      if (event.type === 'clear') {
        mark(ante, blind, 'played', {
          score: event.res.score,
          req: event.res.req,
          event,
          detail: `${fmt(event.res.score)} / ${fmt(event.res.req)}`,
        });
      } else if (event.type === 'fail') {
        mark(ante, blind, 'dead', {
          score: event.res.score,
          req: event.res.req,
          event,
          detail: `died · ${fmt(event.res.score)} / ${fmt(event.res.req)}`,
        });
      } else if (event.type === 'tag') {
        mark(ante, blind, 'skipped', {
          tag: event.tag,
          event,
          detail: event.tag.name,
        });
      } else if (event.type === 'buy') {
        const node = ensure(ante, blind);
        node.shops += 1;
        const note = frame.event.text + (frame.event.detail ? ` · ${frame.event.detail}` : '');
        shopNotes.set(node.key, [...(shopNotes.get(node.key) || []), note]);
      } else if (event.type === 'reroll') {
        const node = ensure(ante, blind);
        node.shops += 1;
        shopNotes.set(node.key, [...(shopNotes.get(node.key) || []), frame.event.text]);
      }
    });
  }

  for (const node of nodes.values()) {
    node.selected = node.key === selectedFrame;
    node.shopNotes = shopNotes.get(node.key) || [];
  }

  const edges = [];
  for (let i = 1; i < path.length; i++) {
    const from = nodes.get(path[i - 1]);
    const to = nodes.get(path[i]);
    edges.push({ from, to, status: to.status === 'dead' ? 'dead' : to.status });
  }

  // greedy continuation: drawn as a ghost path so the whole run is visible
  const projPath = [];
  if (projected?.length) {
    for (const step of projected) {
      const key = `${step.ante}-${step.blind}`;
      if (projPath[projPath.length - 1] === key) continue;
      if (path.includes(key)) continue;
      projPath.push(key);
    }
  }

  const projectedSet = new Set(projPath);
  for (const node of nodes.values()) {
    node.projected = projectedSet.has(node.key);
  }

  // path anchors: connect the real line into the ghost continuation
  let anchor = path.length ? nodes.get(path[path.length - 1]) : null;
  for (const key of projPath) {
    const node = nodes.get(key);
    if (!node) continue;
    if (anchor) {
      edges.push({
        from: anchor,
        to: node,
        status: node.status === 'dead' ? 'dead' : 'projected',
      });
    }
    anchor = node;
  }

  const last = path.length ? nodes.get(path[path.length - 1]) : null;
  const projectedLast = projPath.length ? nodes.get(projPath[projPath.length - 1]) : null;
  return {
    nodes: [...nodes.values()],
    edges,
    path,
    projPath,
    last,
    projectedLast,
    base,
    seed: base.seed,
    union: new Set([...path, ...projPath]),
  };
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function el(name, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}

function nodeTagLabel(node) {
  if (node.status === 'skipped' && node.tag) return node.tag.name.replace(' Tag', '');
  return '';
}

export function renderRouteMap(container, model, opts = {}) {
  const cols = MAX_ANTE;
  const rows = 3;
  const pad = { left: 16, top: 30, right: 16, bottom: 30 };
  const colW = 96;
  const rowH = 66;
  const nodeW = 84;
  const nodeH = 46;
  const width = pad.left * 2 + cols * colW;
  const height = pad.top + rows * rowH + pad.bottom;

  container.innerHTML = '';
  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': 'Route map of the searched line',
  });
  svg.classList.add('route-svg');

  const defs = el('defs');
  const glow = el('filter', { id: 'edgeGlow', x: '-40%', y: '-40%', width: '180%', height: '180%' });
  glow.appendChild(el('feGaussianBlur', { stdDeviation: '3' }));
  defs.appendChild(glow);
  svg.appendChild(defs);

  if (opts.thinking) {
    const scan = el('rect', {
      x: 0, y: 0, width: 60, height,
      class: 'map-scan', id: 'map-scan',
    });
    svg.appendChild(scan);
  }

  const pos = (ante, blind) => ({
    x: pad.left + (ante - 1) * colW + (colW - nodeW) / 2,
    y: pad.top + blind * rowH + (rowH - nodeH) / 2,
  });

  // ante headers
  for (let ante = 1; ante <= cols; ante++) {
    const x = pad.left + (ante - 1) * colW + colW / 2;
    svg.appendChild(el('text', {
      x, y: 14, class: 'map-ante-label', 'text-anchor': 'middle',
    }, `ANTE ${ante}`));
    svg.appendChild(el('line', {
      x1: x - 26, y1: 20, x2: x + 26, y2: 20,
      stroke: '#242b3c', 'stroke-width': '1',
    }));
  }

  // edges first (behind nodes)
  for (const edge of model.edges) {
    const a = pos(edge.from.ante, edge.from.blind);
    const b = pos(edge.to.ante, edge.to.blind);
    let d;
    if (edge.from.ante === edge.to.ante) {
      // same column: straight drop through the gap between the two nodes
      const cx = a.x + nodeW / 2;
      d = `M ${cx} ${a.y + nodeH} L ${cx} ${b.y}`;
    } else if (edge.to.blind === 0) {
      // boss → next ante: rounded elbow through the gutter between columns
      const x1 = a.x + nodeW;
      const y1 = a.y + nodeH / 2;
      const x2 = b.x;
      const y2 = b.y + nodeH / 2;
      const gx = (x1 + x2) / 2;
      const r = 4;
      d = `M ${x1} ${y1} L ${gx - r} ${y1} Q ${gx} ${y1} ${gx} ${y1 - r}` +
        ` L ${gx} ${y2 + r} Q ${gx} ${y2} ${gx + r} ${y2} L ${x2} ${y2}`;
    } else {
      const x1 = a.x + nodeW;
      const y1 = a.y + nodeH / 2;
      const x2 = b.x;
      const y2 = b.y + nodeH / 2;
      const midX = (x1 + x2) / 2;
      d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
    }
    const glowPath = el('path', { d, class: `map-edge-glow ${edge.status}` });
    glowPath.setAttribute('stroke-width', '6');
    svg.appendChild(glowPath);
    const path = el('path', { d, class: `map-edge ${edge.status}` });
    path.setAttribute('stroke-width', '2');
    svg.appendChild(path);
  }

  // nodes
  for (const node of model.nodes) {
    const p = pos(node.ante, node.blind);
    const g = el('g', {
      class: [
        'map-node',
        node.status,
        node.blind === 2 ? 'boss-node' : '',
        node.selected ? 'selected' : '',
        node.projected ? 'projected' : '',
      ].filter(Boolean).join(' '),
      transform: `translate(${p.x}, ${p.y})`,
      tabindex: '0',
      role: 'button',
      'aria-label': `Ante ${node.ante} ${BLINDS[node.blind].name}`,
      'data-key': node.key,
    });

    g.appendChild(el('rect', {
      class: 'node-bg', width: nodeW, height: nodeH, rx: 10, ry: 10,
    }));

    const left = 9;
    g.appendChild(el('text', {
      class: 'node-title', x: left, y: 13,
    }, BLINDS[node.blind].short));

    // primary value + tiny auxiliary line
    let primary;
    let aux = '';
    let primaryClass = 'node-sub';
    if (node.status === 'played' || node.status === 'dead') {
      primary = fmt(node.score);
      aux = `need ${fmt(node.req)}`;
    } else if (node.status === 'skipped') {
      primary = node.tag ? node.tag.name.replace(' Tag', '') : 'skip';
      aux = 'skipped';
      primaryClass = 'node-sub skip-sub';
    } else {
      primary = fmt(node.req);
      aux = '';
    }
    g.appendChild(el('text', {
      class: primaryClass, x: left, y: 28, 'font-size': node.status === 'skipped' ? '9' : '10.5',
    }, truncate(primary, 13)));
    if (aux) {
      g.appendChild(el('text', {
        class: 'node-aux', x: left, y: 40, 'font-size': '7.5',
      }, truncate(aux, 15)));
    }

    let glyph = node.blind === 2 ? '☠' : node.blind === 1 ? '▲' : '▴';
    if (node.status === 'played') glyph = '✓';
    if (node.status === 'skipped') glyph = '↷';
    if (node.status === 'dead') glyph = '✕';
    if (node.projected && node.status === 'idle') glyph = '·';
    g.appendChild(el('text', {
      class: 'node-glyph', x: nodeW - 11, y: 26, 'text-anchor': 'middle', 'font-size': '12',
    }, glyph));

    if (node.shops > 0) {
      g.appendChild(el('circle', {
        cx: nodeW - 8, cy: 8, r: 3.2, fill: '#59a7ff', opacity: '0.95',
      }));
    }

    // boss name under the boss row
    if (node.blind === 2) {
      const hit = node.status === 'played' || node.status === 'dead';
      g.appendChild(el('text', {
        x: nodeW / 2, y: nodeH + 13,
        class: `map-boss-label${hit ? ' active' : ''}`,
        'text-anchor': 'middle',
      }, truncate(node.boss?.name?.replace('The ', '') || '', 11)));
    }

    svg.appendChild(g);
  }

  if (model.projectedLast && model.projectedLast.key !== model.last?.key) {
    const p = pos(model.projectedLast.ante, model.projectedLast.blind);
    const g = el('g', { transform: `translate(${p.x + nodeW - 4}, ${p.y - 5})`, opacity: '0.7' });
    g.appendChild(el('circle', {
      r: 7.5, fill: 'none', stroke: '#59a7ff', 'stroke-width': '1.2', 'stroke-dasharray': '2 2',
    }));
    g.appendChild(el('text', {
      'text-anchor': 'middle', y: 3, fill: '#59a7ff', 'font-size': '8px', 'font-weight': '700',
    }, '…'));
    svg.appendChild(g);
  }

  // last-node marker
  if (model.last) {
    const p = pos(model.last.ante, model.last.blind);
    const badge = el('g', { transform: `translate(${p.x + nodeW + 3}, ${p.y - 6})` });
    badge.appendChild(el('circle', { r: 9, fill: model.last.status === 'dead' ? '#ff4d6d' : '#45e0a0' }));
    badge.appendChild(el('text', {
      'text-anchor': 'middle', y: 3.2, fill: '#08110d', 'font-size': '9px',
      'font-weight': '700',
    }, model.last.status === 'dead' ? '✕' : '★'));
    svg.appendChild(badge);
  }

  container.appendChild(svg);

  // interactions + tooltip
  const tooltip = document.getElementById('map-tooltip');
  const wrap = container.closest('.map-wrap');
  const showTip = (node, target) => {
    if (!tooltip) return;
    const bossText = node.boss ? `<div>${node.boss.glyph} <strong>${node.boss.name}</strong> — ${node.boss.blurb}</div>` : '';
    const lineText = node.status === 'played'
      ? `<div>cleared ${fmt(node.score)} / ${fmt(node.req)}</div>`
      : node.status === 'skipped'
        ? `<div>skipped for ${node.tag?.name}</div>`
        : node.status === 'dead'
          ? `<div>died at ${fmt(node.score)} / ${fmt(node.req)}</div>`
          : `<div>requirement ${fmt(node.req)}</div>`;
    const shops = node.shopNotes?.length
      ? `<div style="color:#8a93a8;margin-top:4px">${node.shopNotes.slice(0, 3).map(escapeHtml).join('<br>')}</div>`
      : '';
    const projText = node.projected && node.status === 'idle'
      ? '<div style="color:#6f8bb5;margin-top:3px">projected finish (greedy)</div>'
      : '';
    tooltip.innerHTML = `
      <div class="tt-title">Ante ${node.ante} · ${BLINDS[node.blind].name}</div>
      ${projText}
      <div>${bossText}${lineText}</div>${shops}`;
    tooltip.hidden = false;
    const wrapRect = wrap.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    let x = rect.left - wrapRect.left + rect.width / 2 - tooltip.offsetWidth / 2;
    let y = rect.top - wrapRect.top - tooltip.offsetHeight - 8;
    x = clamp(x, 4, wrapRect.width - tooltip.offsetWidth - 4);
    if (y < 4) y = rect.top - wrapRect.top + rect.height + 10;
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y}px`;
  };
  const hideTip = () => {
    if (tooltip) tooltip.hidden = true;
  };

  const nodesEl = svg.querySelectorAll('.map-node');
  nodesEl.forEach((g) => {
    const key = g.getAttribute('data-key');
    const node = model.nodes.find((n) => n.key === key);
    const select = () => opts.onSelect?.(node);
    g.addEventListener('click', select);
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        select();
      }
    });
    g.addEventListener('mouseenter', () => showTip(node, g));
    g.addEventListener('focus', () => showTip(node, g));
    g.addEventListener('mouseleave', hideTip);
    g.addEventListener('blur', hideTip);
  });
}

function truncate(str, n) {
  const s = String(str ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Small eval sparkline for the line. */
export function renderSpark(container, values, { dead = false } = {}) {
  container.innerHTML = '';
  if (!values || values.length < 2) return;
  const width = 240;
  const height = 34;
  const pad = 3;
  const max = Math.max(80, ...values.map((v) => Math.abs(v)));
  const stepX = (width - pad * 2) / (values.length - 1);
  const y = (v) => height / 2 - (v / max) * (height / 2 - pad);
  const pts = values.map((v, i) => [pad + i * stepX, y(v)]);
  const line = pts.map(([x, yy], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${yy.toFixed(1)}`).join(' ');
  const area = `${line} L ${pad + (values.length - 1) * stepX} ${height / 2} L ${pad} ${height / 2} Z`;

  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' });
  svg.appendChild(el('line', {
    x1: 0, x2: width, y1: height / 2, y2: height / 2, stroke: '#242b3c', 'stroke-width': '1',
  }));
  svg.appendChild(el('path', { d: area, fill: 'rgba(69,224,160,0.10)', stroke: 'none' }));
  svg.appendChild(el('path', {
    d: line, fill: 'none',
    stroke: dead ? '#ff4d6d' : '#45e0a0',
    'stroke-width': '1.6',
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
  }));
  const last = pts[pts.length - 1];
  svg.appendChild(el('circle', { cx: last[0], cy: last[1], r: 2.6, fill: dead ? '#ff4d6d' : '#45e0a0' }));
  container.appendChild(svg);
}
