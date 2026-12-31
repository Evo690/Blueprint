/**
 * Formatting and argument parsing for the standalone route engine CLI.
 *
 * Kept free of side effects so it can be imported by tests (and by the CLI
 * entry point) without running anything.
 */
import { GOAL_LABELS, formatScore } from '../../src/modules/routeEngine/evaluate';
import { think } from '../../src/modules/routeEngine/engine';
import type { EngineConfig, EngineResult, Goal } from '../../src/modules/routeEngine/types';

export type Effort = 'fast' | 'balanced' | 'deep';

/** Nothing above a minute and a half of search - deep is the ceiling, not a suggestion to idle. */
export const MAX_TIME_BUDGET_MS = 90_000;

export const EFFORT_PRESETS: Record<
    Effort,
    { breadth: number; rollouts: number; budget: number; selectiveRoots: number; branches: number }
> = {
    fast: { breadth: 4, rollouts: 3, budget: 10000, selectiveRoots: 2, branches: 2 },
    balanced: { breadth: 6, rollouts: 5, budget: 30000, selectiveRoots: 3, branches: 3 },
    deep: { breadth: 9, rollouts: 8, budget: 90000, selectiveRoots: 4, branches: 4 },
};

export interface CliOptions {
    seed: string;
    deck: string;
    stake: string;
    maxAnte: number;
    goal: Goal;
    effort: Effort;
    breadth?: number;
    rollouts?: number;
    budget?: number;
    selectiveRoots?: number;
    /** start the plan from this ante (branch mid-run) */
    startAnte: number;
    /** how many mid-route positions get re-searched */
    branches: number;
    json: boolean;
    help: boolean;
}

const GOALS: Array<Goal> = ['survive', 'score', 'naneinf', 'size'];

export function parseArgs(argv: Array<string>): CliOptions {
    const options: CliOptions = {
        seed: 'BLUEPRINT',
        deck: 'Red Deck',
        stake: 'White Stake',
        maxAnte: 8,
        goal: 'survive',
        effort: 'balanced',
        startAnte: 1,
        branches: -1,
        json: false,
        help: false,
    };

    const readValue = (index: number, flag: string): string => {
        const value = argv[index + 1];
        if (value === undefined || value.startsWith('--')) {
            throw new Error(`${flag} needs a value`);
        }
        return value;
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        switch (arg) {
            case '--seed':
            case '-s':
                options.seed = readValue(i, arg);
                i++;
                break;
            case '--deck':
                options.deck = readValue(i, arg);
                i++;
                break;
            case '--stake':
                options.stake = readValue(i, arg);
                i++;
                break;
            case '--ante':
                options.maxAnte = clampInt(Number(readValue(i, arg)), 2, 12, arg);
                i++;
                break;
            case '--goal':
            case '-g': {
                const goal = readValue(i, arg) as Goal;
                if (!GOALS.includes(goal)) {
                    throw new Error(`unknown goal "${goal}" - pick one of ${GOALS.join(', ')}`);
                }
                options.goal = goal;
                i++;
                break;
            }
            case '--effort': {
                const effort = readValue(i, arg) as Effort;
                if (!(effort in EFFORT_PRESETS)) {
                    throw new Error(`unknown effort "${effort}" - pick fast, balanced or deep`);
                }
                options.effort = effort;
                i++;
                break;
            }
            case '--time':
                options.budget = clampInt(Number(readValue(i, arg)), 200, MAX_TIME_BUDGET_MS, arg);
                i++;
                break;
            case '--breadth':
                options.breadth = clampInt(Number(readValue(i, arg)), 1, 24, arg);
                i++;
                break;
            case '--rollouts':
                options.rollouts = clampInt(Number(readValue(i, arg)), 0, 40, arg);
                i++;
                break;
            case '--selective':
                options.selectiveRoots = clampInt(Number(readValue(i, arg)), 0, 8, arg);
                i++;
                break;
            case '--from':
            case '--branch': {
                const from = clampInt(Number(readValue(i, arg)), 1, 12, arg);
                options.startAnte = from;
                options.maxAnte = Math.max(options.maxAnte, from + 1);
                i++;
                break;
            }
            case '--branches':
                options.branches = clampInt(Number(readValue(i, arg)), 0, 6, arg);
                i++;
                break;
            case '--json':
                options.json = true;
                break;
            case '--help':
            case '-h':
                options.help = true;
                break;
            default:
                if (arg.startsWith('--')) throw new Error(`unknown flag ${arg}`);
                // bare argument is treated as the seed
                options.seed = arg;
                break;
        }
    }

    return options;
}

function clampInt(value: number, min: number, max: number, flag: string): number {
    if (!Number.isFinite(value)) throw new Error(`${flag} needs a number`);
    return Math.max(min, Math.min(max, Math.round(value)));
}

export function toConfig(options: CliOptions): EngineConfig {
    const preset = EFFORT_PRESETS[options.effort];
    return {
        seed: options.seed,
        deck: options.deck,
        stake: options.stake,
        maxAnte: options.maxAnte,
        breadth: options.breadth ?? preset.breadth,
        rollouts: options.rollouts ?? preset.rollouts,
        timeBudgetMs: options.budget ?? preset.budget,
        goal: options.goal,
        selectiveRoots: options.selectiveRoots ?? preset.selectiveRoots,
        startAnte: Math.min(options.startAnte, options.maxAnte),
        branches: options.branches < 0 ? preset.branches : options.branches,
    };
}

export const USAGE = `Blueprint Route Engine - headless mode

Usage
  npm run engine -- --seed BLUEPRINT [options]

Options
  -s, --seed <seed>      Balatro seed (default BLUEPRINT)
      --deck <deck>      starting deck (default "Red Deck")
      --stake <stake>    stake (default "White Stake")
      --ante <n>         antes to plan, 2-12 (default 8)
  -g, --goal <goal>      survive | score | naneinf | size (default survive)
      --effort <level>   fast | balanced | deep (default balanced)
      --time <ms>        search budget in ms (max 90000), overrides effort; effort presets are 10s / 30s / 90s
      --breadth <n>      routes kept per ply
      --rollouts <n>     random playouts per candidate
      --selective <n>    promising openings to re-search deeper (0 disables)
      --from <ante>      start the plan at this ante (opening simulated)
      --branches <n>     mid-route positions to re-search (default 3, 0 disables)
      --json             print the raw result as JSON
  -h, --help             show this help

Examples
  npm run engine -- --seed BLUEPRINT --goal naneinf --effort deep
  npm run engine -- --seed 2K9H9HN --goal size --ante 6
  npm run engine -- --seed AAAAAAAA --json > route.json
  npm run engine -- --seed BLUEPRINT --from 6 --goal score   # plan the late game only

Goals
${GOALS.map(goal => `  ${goal.padEnd(8)} ${GOAL_LABELS[goal].blurb}`).join('\n')}
`;

function bar(value: number, min: number, max: number, width = 10): string {
    const clamped = Math.max(min, Math.min(max, value));
    const filled = Math.round(((clamped - min) / (max - min)) * width);
    return `${'#'.repeat(Math.max(0, filled))}${'-'.repeat(Math.max(0, width - filled))}`;
}

const pad = (value: string | number, width: number): string => String(value).padEnd(width);

/** Render an engine readout for the terminal. */
export function formatReport(result: EngineResult): string {
    const lines: Array<string> = [];
    const width = 74;
    const rule = '─'.repeat(width);
    const goalLabel = GOAL_LABELS[result.goal].label;
    const metrics = result.goalMetrics;

    lines.push(`Blueprint Route Engine · seed ${result.seed}  (#${result.seedHash})`);
    lines.push(
        `goal ${goalLabel} · ${result.config.deck} · ${result.config.stake} · ${result.config.maxAnte} antes · ${result.config.breadth} lanes · ${result.config.rollouts} playouts`
    );
    if (result.startAnte > 1) {
        lines.push(
            `branch    from ante ${result.startAnte} (opening simulated) · highest ante reached ${result.highestAnte}`
        );
    }
    lines.push(rule);
    lines.push(
        `objective ${fmt(result.scorePawns)}   positional ${fmt(result.evalPawns)}   peak ${formatScore(metrics.peakScore)} (10^${metrics.log10Peak.toFixed(2)})   deck ${metrics.deckSize} cards`
    );
    lines.push(`eval bar  [${bar(result.evalPawns, -8, 8, 24)}]  ${fmt(result.evalPawns)} (survival)`);
    lines.push(
        `result    ${result.outcome.toUpperCase()} · reached ante ${result.reachedAnte} · highest ante ${result.highestAnte} · ${result.pv.length} decisions · ${result.verdict}`
    );
    lines.push(
        `search    depth ${result.stats.depth} · sel-depth ${result.stats.selectiveDepth} · ${result.stats.nodes.toLocaleString()} nodes · ${result.stats.rollouts.toLocaleString()} playouts · ${result.stats.ttHits.toLocaleString()} tt hits · ${result.stats.elapsedMs} ms of ${result.config.timeBudgetMs.toLocaleString()} ms budget · ${result.stats.nodesPerSecond.toLocaleString()} n/s`
    );
    lines.push(`goal      ${metrics.headline}`);
    lines.push(
        `build     ${result.strategy.label}${result.strategy.anchor ? ` · anchor ${result.strategy.anchor}` : ''}${result.strategy.target ? ` · ${result.strategy.cards}/${result.strategy.target} cards` : ''}`
    );
    lines.push(rule);

    if (result.strategy.archetype || result.strategy.steps.length) {
        lines.push('STRATEGY');
        lines.push(` ${result.strategy.label} - ${result.strategy.blurb}`);
        lines.push(` ${result.strategy.trigger}`);
        if (result.strategy.target > 0) {
            lines.push(
                ` cards ${result.strategy.base} -> ${result.strategy.cards} of ${result.strategy.target} · composition x${result.strategy.multiplier.toFixed(2)} (ceiling x${result.strategy.potentialMultiplier.toFixed(2)})`
            );
        }
        for (const step of result.strategy.steps) {
            lines.push(`  A${step.ante} ${step.label}`);
            lines.push(`      ${step.note}`);
        }
        for (const item of result.strategy.next) lines.push(`  next: ${item}`);
        if (result.strategy.pursuit) {
            lines.push(
                `  plan pursuit ${result.strategy.pursuit.adopted ? 'ADOPTED' : 'explored'} · ${result.strategy.pursuit.plies} plies · ${result.strategy.pursuit.nodes.toLocaleString()} nodes · ${fmt(result.strategy.pursuit.score)}`
            );
        }
        lines.push(rule);
    }

    lines.push('ROUTE');
    for (const step of result.pv) {
        const ante = `A${step.ante}`;
        lines.push(
            ` ${pad(ante, 4)}${pad(step.label, 40)} ${pad(fmt(step.evalAfter), 7)} ${fmt(step.evalAfter - step.evalBefore)}`
        );
        lines.push(`      ${step.detail}`);
    }

    if (result.branches && result.branches.length) {
        lines.push(rule);
        lines.push('BRANCH POINTS · the position was re-searched, not just trusted');
        for (const branch of result.branches) {
            lines.push(
                ` ${branch.adopted ? '*' : ' '} A${branch.ante}  eval ${fmt(branch.eval)} · line ${fmt(branch.baseline)} → re-search ${fmt(branch.alternative)}  ${branch.adopted ? 'ADOPTED' : ''} ${fmt(branch.gain)}`
            );
            lines.push(`      ${branch.note}`);
            if (branch.baselineLine.length) lines.push(`      was: ${branch.baselineLine.join(' → ')}`);
            if (branch.alternativeLine.length) lines.push(`      now: ${branch.alternativeLine.join(' → ')}`);
            lines.push(`      ${branch.plies} plies · ${branch.nodes.toLocaleString()} nodes`);
        }
    }

    if (result.promisingPaths.length) {
        lines.push(rule);
        lines.push('SELECTIVE DEEPENING');
        for (const path of result.promisingPaths) {
            lines.push(
                ` ${path.adopted ? '*' : ' '} ${pad(path.label, 40)} ${pad(fmt(path.score), 7)} ${path.plies} plies · ${path.nodes.toLocaleString()} nodes${path.adopted ? ' · ADOPTED' : ''}`
            );
            if (path.line.length) lines.push(`      ${path.line.join(' → ')}`);
        }
    }

    lines.push(rule);
    lines.push('ROOT CANDIDATES');
    result.rootMoves.slice(0, 6).forEach((move, index) => {
        lines.push(
            ` ${pad(`${index + 1}.`, 4)}${pad(move.label, 40)} ${pad(fmt(move.score), 7)} ${move.best ? 'best' : fmt(move.delta)} · ${(move.winRate * 100).toFixed(0)}%`
        );
    });

    lines.push(rule);
    lines.push('RANDOM PLAYOUTS');
    for (const line of result.randomLines) {
        lines.push(` ${pad(fmt(line.score), 7)} ${line.path.join(' → ')}`);
    }

    lines.push(rule);
    lines.push('ENGINE LOG');
    for (const line of result.logs.slice(-10)) lines.push(` ${line}`);

    return lines.join('\n');
}

function fmt(value: number): string {
    return `${value > 0 ? '+' : ''}${value.toFixed(2)}`;
}

export interface RunOutput {
    code: number;
    output: string;
}

/** Run the CLI end to end without touching process.exit, for tests and scripts. */
export function run(argv: Array<string>): RunOutput {
    let options: CliOptions;
    try {
        options = parseArgs(argv);
    } catch (error) {
        return { code: 2, output: `${(error as Error).message}\n\n${USAGE}` };
    }

    if (options.help) return { code: 0, output: USAGE };

    try {
        const result = think(toConfig(options));
        if (options.json) {
            return { code: 0, output: JSON.stringify(result, null, 2) };
        }
        return { code: 0, output: formatReport(result) };
    } catch (error) {
        return { code: 1, output: `engine failed: ${(error as Error).message}` };
    }
}
