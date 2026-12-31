/**
 * Browser entry point for the standalone engine page.
 *
 * `npm run engine:web` bundles this into `public/engine/route-engine.web.mjs`.
 * The standalone page (`public/engine/index.html`) imports that file - or a
 * bundle you drag and drop onto it - and calls `think()` from here.
 */

export { think, planOverview, preludeState, initialState, legalMoves, applyMove } from '../src/modules/routeEngine/engine';
export {
    GOAL_LABELS,
    blindScore,
    evaluate,
    formatScore,
    goalMetrics,
    goalObjective,
    strength,
    verdictFor,
} from '../src/modules/routeEngine/evaluate';
export { ARCHETYPES } from '../src/modules/routeEngine/content';
export { focusOf, matchingCards } from '../src/modules/routeEngine/build';
export type { EngineConfig, EngineResult, Goal } from '../src/modules/routeEngine/types';

/** Shown in the page header so you can tell which build is loaded. */
export const ENGINE_API = 3;
