/*
 * Engine worker: runs the search off the main thread and streams `info` lines
 * back, chess-engine style. Then projects the best line to a finish and runs
 * the strategic planner (best hand before each ante, how far the run is winnable).
 */

import { analyzeRun, planHorizon, projectLine } from './search.js';

self.onmessage = (event) => {
  const msg = event.data;
  if (msg?.type !== 'analyze') return;
  const payload = msg.payload || {};

  try {
    const result = analyzeRun(payload.seed, payload, {
      onInfo: (info) => self.postMessage({ type: 'info', info }),
    });

    let projection = null;
    const best = result.moves?.[0];
    if (best) projection = projectLine(payload.seed, payload, best.pv);

    self.postMessage({ type: 'done', result, projection });

    const planMs = Math.max(400, Math.min(1500, (payload.maxMs || 2500) * 0.5));
    const plan = planHorizon(payload.seed, payload, { planMs });
    self.postMessage({ type: 'plan', plan });
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
};
