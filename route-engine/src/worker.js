/*
 * Engine worker: runs the search off the main thread and streams `info` lines
 * back, chess-engine style. Also projects the best line forward to a finish.
 */

import { analyzeRun, traceLine } from './search.js';
import { projectRun } from './sim.js';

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
    if (best) {
      const line = best.pv.map((p) => ({ t: p.type, idx: p.idx, sample: p.sample }));
      const traced = traceLine(payload.seed, payload, line);
      const proj = projectRun(traced.state);
      projection = {
        ante: proj.ante,
        phase: proj.phase,
        reason: proj.reason || '',
        money: proj.state.money,
        level: proj.state.level,
        jokers: proj.state.jokers.map((j) => j.id),
        endAnte: traced.state.ante,
        endPhase: traced.state.phase,
        steps: proj.steps,
      };
    }

    self.postMessage({ type: 'done', result, projection });
  } catch (err) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
};
