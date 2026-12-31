import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Badge,
    Box,
    Button,
    CopyButton,
    Divider,
    Group,
    Loader,
    Paper,
    Progress,
    ScrollArea,
    SegmentedControl,
    Select,
    SimpleGrid,
    Stack,
    Table,
    Text,
    TextInput,
    ThemeIcon,
    Title,
    Tooltip,
} from '@mantine/core';
import {
    IconBolt,
    IconChartLine,
    IconChevronDown,
    IconChevronRight,
    IconCrown,
    IconDice5,
    IconPlayerPlayFilled,
    IconRoute,
    IconTerminal2,
} from '@tabler/icons-react';
import { normalizeSeed } from '../../../modules/routeEngine/rng';
import { GOAL_LABELS, formatScore } from '../../../modules/routeEngine/evaluate';
import { useCardStore } from '../../../modules/state/store.ts';
import classes from './RouteEngine.module.css';
import type {
    EngineConfig,
    EngineProgress,
    EngineResult,
    Goal,
    MoveAnalysis,
    PromisingPath,
    RouteStep,
    StrategyPlan,
} from '../../../modules/routeEngine/types';

type Effort = 'fast' | 'balanced' | 'deep';

const EFFORT: Record<
    Effort,
    { label: string; breadth: number; rollouts: number; budget: number; selectiveRoots: number; blurb: string }
> = {
    fast: { label: 'Fast', breadth: 4, rollouts: 3, budget: 1400, selectiveRoots: 2, blurb: '4 lanes · 3 playouts · 2 deep checks' },
    balanced: { label: 'Balanced', breadth: 6, rollouts: 5, budget: 3000, selectiveRoots: 3, blurb: '6 lanes · 5 playouts · 3 deep checks' },
    deep: { label: 'Deep', breadth: 9, rollouts: 8, budget: 7000, selectiveRoots: 4, blurb: '9 lanes · 8 playouts · 4 deep checks' },
};

const GOAL_ORDER: Array<{ value: Goal; label: string }> = [
    { value: 'survive', label: 'Survive' },
    { value: 'score', label: 'Max score' },
    { value: 'naneinf', label: 'Naneinf' },
    { value: 'size', label: 'Deck size' },
];

const DECKS = [
    'Red Deck',
    'Blue Deck',
    'Yellow Deck',
    'Green Deck',
    'Black Deck',
    'Magic Deck',
    'Nebula Deck',
    'Ghost Deck',
    'Abandoned Deck',
    'Checkered Deck',
    'Zodiac Deck',
    'Painted Deck',
    'Anaglyph Deck',
    'Plasma Deck',
    'Erratic Deck',
];

const STAKES = [
    'White Stake',
    'Red Stake',
    'Green Stake',
    'Black Stake',
    'Blue Stake',
    'Purple Stake',
    'Orange Stake',
    'Gold Stake',
];

const BLIND_LABEL = ['Small Blind', 'Big Blind', 'Boss Blind'];

const fmtScore = (value: number): string => `${value > 0 ? '+' : ''}${value.toFixed(2)}`;

const scoreColor = (value: number): string => {
    if (value >= 2) return 'teal';
    if (value >= 0.5) return 'lime';
    if (value >= -1) return 'yellow';
    return 'red';
};

function randomSeed(): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let out = '';
    for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    return out;
}

function EvalBar({ score }: { score: number }) {
    const clamped = Math.max(-8, Math.min(8, score));
    const position = ((clamped + 8) / 16) * 100;
    return (
        <div className={classes.evalBar}>
            <div className={classes.evalCenter} />
            <div
                className={classes.evalFill}
                style={{
                    left: score >= 0 ? '50%' : `${position}%`,
                    width: `${Math.abs(position - 50)}%`,
                    background:
                        score >= 0
                            ? 'linear-gradient(90deg, rgba(32,201,151,0.25), rgba(32,201,151,0.85))'
                            : 'linear-gradient(90deg, rgba(255,107,107,0.85), rgba(255,107,107,0.25))',
                }}
            />
            <div className={classes.evalMarker} style={{ left: `${position}%` }} />
        </div>
    );
}

function EvalChart({ points }: { points: Array<{ ply: number; eval: number }> }) {
    if (points.length < 2) return null;
    const width = 100;
    const height = 42;
    const min = -6;
    const max = 6;
    const x = (index: number) => (index / (points.length - 1)) * width;
    const y = (value: number) => height - ((Math.max(min, Math.min(max, value)) - min) / (max - min)) * height;
    const line = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(2)},${y(point.eval).toFixed(2)}`).join(' ');
    const area = `${line} L${width},${height} L0,${height} Z`;
    const last = points[points.length - 1].eval;
    return (
        <svg className={classes.chart} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="engine evaluation over the route">
            <line x1={0} x2={width} y1={y(0)} y2={y(0)} className={classes.chartZero} />
            <path d={area} className={classes.chartArea} />
            <path d={line} className={classes.chartLine} />
            <circle cx={x(points.length - 1)} cy={y(last)} r={1.6} className={classes.chartDot} />
        </svg>
    );
}

function MoveTable({ moves, title }: { moves: Array<MoveAnalysis>; title: string }) {
    if (!moves.length) return null;
    return (
        <Stack gap={6}>
            <Text fz="xs" fw={700} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.08em' }}>
                {title}
            </Text>
            <Table highlightOnHover withRowBorders={false} verticalSpacing={2} horizontalSpacing="xs">
                <Table.Thead>
                    <Table.Tr>
                        <Table.Th style={{ width: 28 }}>#</Table.Th>
                        <Table.Th>Move</Table.Th>
                        <Table.Th ta="right" style={{ width: 70 }}>Eval</Table.Th>
                        <Table.Th ta="right" style={{ width: 66 }}>Δ</Table.Th>
                        <Table.Th ta="right" style={{ width: 78 }}>Win</Table.Th>
                    </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                    {moves.map((move, index) => (
                        <Table.Tr key={`${move.key}-${index}`} className={move.best ? classes.bestRow : undefined}>
                            <Table.Td>
                                <Text fz="xs" c="dimmed">
                                    {index + 1}
                                </Text>
                            </Table.Td>
                            <Table.Td>
                                <Text fz="sm" fw={move.best ? 700 : 500} lineClamp={1}>
                                    {move.label}
                                </Text>
                                <Text fz="xs" c="dimmed" lineClamp={1}>
                                    {move.detail}
                                </Text>
                            </Table.Td>
                            <Table.Td ta="right">
                                <Text fz="sm" ff="monospace" c={scoreColor(move.score)} fw={600}>
                                    {fmtScore(move.score)}
                                </Text>
                            </Table.Td>
                            <Table.Td ta="right">
                                <Text fz="xs" ff="monospace" c="dimmed">
                                    {move.best ? '—' : fmtScore(move.delta)}
                                </Text>
                            </Table.Td>
                            <Table.Td ta="right">
                                <Text fz="xs" ff="monospace" c="dimmed">
                                    {(move.winRate * 100).toFixed(0)}%
                                </Text>
                            </Table.Td>
                        </Table.Tr>
                    ))}
                </Table.Tbody>
            </Table>
        </Stack>
    );
}

function AnteGroup({
    ante,
    steps,
    boss,
    opened,
    onToggle,
}: {
    ante: number;
    steps: Array<RouteStep>;
    boss: string;
    opened: string | null;
    onToggle: (key: string | null) => void;
}) {
    const score = steps[steps.length - 1].evalAfter;
    const last = steps[steps.length - 1];
    return (
        <Paper className={classes.anteCard} radius="md">
            <Group justify="space-between" wrap="nowrap" className={classes.anteHeader}>
                <Group gap="xs" wrap="nowrap">
                    <ThemeIcon size="md" radius="sm" variant="light" color="teal">
                        <IconCrown size={16} />
                    </ThemeIcon>
                    <Box>
                        <Text fw={800} fz="sm">
                            Ante {ante}
                        </Text>
                        <Text fz="xs" c="dimmed">
                            {boss}
                        </Text>
                    </Box>
                </Group>
                <Group gap="xs" wrap="nowrap">
                    <Tooltip label="Strength vs the next blind target">
                        <Badge variant="light" color="gray" size="sm" ff="monospace">
                            {last.strength.toFixed(1)} / {last.requirement.toFixed(1)}
                        </Badge>
                    </Tooltip>
                    <Text fz="sm" ff="monospace" fw={700} c={scoreColor(score)}>
                        {fmtScore(score)}
                    </Text>
                </Group>
            </Group>

            <Stack gap={0} mt={4}>
                {steps.map(step => {
                    const key = `${ante}-${step.ply}`;
                    const isOpen = opened === key;
                    return (
                        <div key={key} className={classes.stepWrap}>
                            <button
                                type="button"
                                className={`${classes.stepRow} ${isOpen ? classes.stepRowOpen : ''}`}
                                onClick={() => onToggle(isOpen ? null : key)}
                            >
                                <Text className={classes.stepIndex}>{String(step.ply).padStart(2, '0')}</Text>
                                <Box className={classes.stepBody}>
                                    <Group gap={6} wrap="nowrap">
                                        <Badge size="xs" variant="default" className={classes.blindBadge}>
                                            {BLIND_LABEL[step.blind]}
                                        </Badge>
                                        <Text fz="sm" fw={600} lineClamp={1}>
                                            {step.label}
                                        </Text>
                                    </Group>
                                    <Text fz="xs" c="dimmed" lineClamp={1}>
                                        {step.detail} · ${step.money} in pocket
                                    </Text>
                                </Box>
                                <Group gap={8} wrap="nowrap" className={classes.stepScore}>
                                    <Text fz="sm" ff="monospace" fw={700} c={scoreColor(step.evalAfter)}>
                                        {fmtScore(step.evalAfter)}
                                    </Text>
                                    {isOpen ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                                </Group>
                            </button>
                            {isOpen && (
                                <div className={classes.stepDetail}>
                                    <Text fz="xs" c="dimmed" className={classes.note}>
                                        {step.note}
                                    </Text>
                                    <MoveTable
                                        moves={step.alternatives.slice(0, 5)}
                                        title={`What the engine considered at ply ${step.ply}`}
                                    />
                                </div>
                            )}
                        </div>
                    );
                })}
            </Stack>
        </Paper>
    );
}

function StatsStrip({ result, progress }: { result: EngineResult | null; progress: EngineProgress | null }) {
    const stats = result?.stats;
    const items = [
        { label: 'Depth', value: stats ? `${stats.plies} plies` : progress ? `${progress.plies} plies` : '—' },
        { label: 'Nodes', value: (stats?.nodes ?? progress?.nodes ?? 0).toLocaleString() },
        { label: 'Playouts', value: (stats?.rollouts ?? progress?.rollouts ?? 0).toLocaleString() },
        { label: 'Nodes/s', value: (stats?.nodesPerSecond ?? progress?.nodesPerSecond ?? 0).toLocaleString() },
        { label: 'TT hits', value: (stats?.ttHits ?? 0).toLocaleString() },
        { label: 'Sel-depth', value: stats ? `${stats.selectiveDepth} plies` : '—' },
        { label: 'Time', value: `${stats?.elapsedMs ?? progress?.elapsedMs ?? 0} ms` },
    ];
    return (
        <div className={classes.statsStrip}>
            {items.map(item => (
                <div key={item.label} className={classes.statCell}>
                    <Text fz={10} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.08em' }}>
                        {item.label}
                    </Text>
                    <Text fz="sm" ff="monospace" fw={600}>
                        {item.value}
                    </Text>
                </div>
            ))}
        </div>
    );
}

function GoalHud({ result }: { result: EngineResult }) {
    const metrics = result.goalMetrics;
    const label = GOAL_LABELS[metrics.goal];
    const progress = (() => {
        switch (metrics.goal) {
            case 'naneinf':
                return { value: metrics.naneinfProgress * 100, note: `${metrics.ordersToNaneinf.toFixed(1)} orders of magnitude to naneinf` };
            case 'score':
                return { value: Math.min(100, (metrics.log10Peak / 12) * 100), note: 'log scale · 10^12 is a monster score' };
            case 'size':
                return { value: Math.min(100, (metrics.deckSize / 200) * 100), note: 'target 200 cards' };
            default:
                return {
                    value: (metrics.antesCleared / Math.max(1, result.config.maxAnte)) * 100,
                    note: `${metrics.antesCleared}/${result.config.maxAnte} antes cleared`,
                };
        }
    })();

    const cells = [
        { label: 'Peak score', value: formatScore(metrics.peakScore) },
        { label: 'Peak exponent', value: `10^${metrics.log10Peak.toFixed(2)}` },
        { label: 'Deck size', value: `${metrics.deckSize} cards` },
        { label: 'Banked', value: `$${metrics.money}` },
    ];

    return (
        <Paper className={classes.goalCard} radius="md">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
                <Box>
                    <Text fz={11} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.1em' }}>
                        Goal · {label.label}
                    </Text>
                    <Text fz="lg" fw={700} ff="monospace">
                        {metrics.headline}
                    </Text>
                    <Text fz="xs" c="dimmed">
                        {label.blurb}
                    </Text>
                </Box>
                {metrics.naneinf && (
                    <Badge color="grape" variant="light" size="lg">
                        naneinf
                    </Badge>
                )}
            </Group>
            <Progress mt="sm" value={progress.value} color={metrics.goal === 'naneinf' ? 'grape' : 'teal'} size={10} radius="xl" />
            <Text fz={10} c="dimmed" mt={4}>
                {progress.note}
            </Text>
            <div className={classes.metricRow}>
                {cells.map(cell => (
                    <div key={cell.label} className={classes.metricCell}>
                        <Text fz={10} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.08em' }}>
                            {cell.label}
                        </Text>
                        <Text fz="sm" ff="monospace" fw={700}>
                            {cell.value}
                        </Text>
                    </div>
                ))}
            </div>
        </Paper>
    );
}

function StrategyCard({ plan }: { plan: StrategyPlan }) {
    const progress = plan.target > 0 ? Math.min(100, (plan.cards / plan.target) * 100) : 0;
    const cells = [
        { label: 'Anchor', value: plan.anchor ?? '—' },
        { label: 'Cards', value: plan.target > 0 ? `${plan.cards} / ${plan.target}` : `${plan.cards}` },
        { label: 'Composition', value: `x${plan.multiplier.toFixed(2)}` },
        { label: 'Ceiling', value: `x${plan.potentialMultiplier.toFixed(2)}` },
    ];

    return (
        <Paper className={classes.planCard} radius="md">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
                <Box style={{ minWidth: 0 }}>
                    <Text fz={11} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.1em' }}>
                        Strategy · the plan it is running
                    </Text>
                    <Text fz="lg" fw={700} ff="monospace">
                        {plan.label}
                    </Text>
                    <Text fz="xs" c="dimmed" maw={640}>
                        {plan.blurb}
                    </Text>
                </Box>
                <Badge color={plan.pursuit?.adopted ? 'teal' : 'grape'} variant="light" size="lg" style={{ flexShrink: 0 }}>
                    {plan.pursuit ? (plan.pursuit.adopted ? 'plan line adopted' : 'plan line explored') : 'plan only'}
                </Badge>
            </Group>

            <Text fz="xs" mt={6} c="dimmed" ff="monospace">
                {plan.trigger}
            </Text>

            {plan.target > 0 && (
                <>
                    <Progress mt="sm" value={progress} color="grape" size={10} radius="xl" />
                    <Text fz={10} c="dimmed" mt={4}>
                        {plan.base} at the start → {plan.cards} now · target {plan.target}
                    </Text>
                </>
            )}

            <div className={classes.metricRow}>
                {cells.map(cell => (
                    <div key={cell.label} className={classes.metricCell}>
                        <Text fz={10} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.08em' }}>
                            {cell.label}
                        </Text>
                        <Text fz="sm" ff="monospace" fw={700} lineClamp={1}>
                            {cell.value}
                        </Text>
                    </div>
                ))}
            </div>

            {plan.steps.length > 0 && (
                <Stack gap={4} mt="sm">
                    <Text fz={10} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.08em' }}>
                        Plan moves
                    </Text>
                    {plan.steps.map((step, index) => (
                        <div key={`${step.label}-${index}`} className={classes.planStep}>
                            <Badge size="xs" variant="light" color="grape" style={{ flexShrink: 0 }}>
                                A{step.ante}
                            </Badge>
                            <Box style={{ minWidth: 0 }}>
                                <Text fz="xs" fw={600} lineClamp={1}>
                                    {step.label}
                                </Text>
                                <Text fz={10} c="dimmed" lineClamp={2}>
                                    {step.note}
                                </Text>
                            </Box>
                        </div>
                    ))}
                </Stack>
            )}

            {plan.next.length > 0 && (
                <Box mt="sm">
                    <Text fz={10} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.08em' }}>
                        Next
                    </Text>
                    <Stack gap={2} mt={4}>
                        {plan.next.map(item => (
                            <Text key={item} fz="xs" c="dimmed">
                                · {item}
                            </Text>
                        ))}
                    </Stack>
                </Box>
            )}

            {plan.pursuit && (
                <Text fz={10} c="dimmed" mt={6} ff="monospace">
                    plan pursuit · {plan.pursuit.plies} plies · {plan.pursuit.nodes.toLocaleString()} nodes · score{' '}
                    {fmtScore(plan.pursuit.score)}
                </Text>
            )}
        </Paper>
    );
}

function PromisingPaths({ paths }: { paths: Array<PromisingPath> }) {
    if (!paths.length) return null;
    return (
        <Paper className={classes.panel} radius="md">
            <Group gap={6} mb={4}>
                <IconBolt size={16} color="var(--mantine-color-grape-4)" />
                <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                    Selective deepening
                </Text>
            </Group>
            <Text fz={10} c="dimmed" mb={8}>
                The opening moves closest to the leader were re-searched with a wider beam and a bigger rollout budget.
            </Text>
            <Stack gap={8}>
                {paths.map(path => (
                    <div key={path.key} className={classes.pathRow}>
                        <Box style={{ minWidth: 0, flex: 1 }}>
                            <Group gap={6} wrap="nowrap">
                                <Text fz="sm" fw={600} lineClamp={1}>
                                    {path.label}
                                </Text>
                                {path.adopted && (
                                    <Badge size="xs" color="teal" variant="light">
                                        adopted
                                    </Badge>
                                )}
                            </Group>
                            <Text fz="xs" c="dimmed" lineClamp={1}>
                                {path.line.join(' → ')}
                            </Text>
                            <Text fz={10} c="dimmed" ff="monospace">
                                {path.plies} plies · {path.nodes.toLocaleString()} nodes · {path.visits.toLocaleString()} playouts
                            </Text>
                        </Box>
                        <Text fz="sm" ff="monospace" fw={700} c={scoreColor(path.score)}>
                            {fmtScore(path.score)}
                        </Text>
                    </div>
                ))}
            </Stack>
        </Paper>
    );
}

export function RouteEngine() {
    const storeSeed = useCardStore(state => state.immolateState.seed);
    const [seed, setSeed] = useState(() => normalizeSeed(storeSeed || '') || 'BLUEPRINT');
    const [deck, setDeck] = useState('Red Deck');
    const [stake, setStake] = useState('White Stake');
    const [maxAnte, setMaxAnte] = useState<number | string>(8);
    const [effort, setEffort] = useState<Effort>('balanced');
    const [goal, setGoal] = useState<Goal>('survive');
    const [result, setResult] = useState<EngineResult | null>(null);
    const [progress, setProgress] = useState<EngineProgress | null>(null);
    const [status, setStatus] = useState<'idle' | 'thinking' | 'done' | 'error'>('idle');
    const [error, setError] = useState<string | null>(null);
    const [opened, setOpened] = useState<string | null>(null);
    const workerRef = useRef<Worker | null>(null);
    const autoRan = useRef(false);
    const lastGoal = useRef(goal);

    const run = useCallback(
        (nextSeed?: string) => {
            const resolvedSeed = normalizeSeed(nextSeed ?? seed) || 'BLUEPRINT';
            const anteCount = Math.min(12, Math.max(2, Number(maxAnte) || 8));
            const preset = EFFORT[effort];
            const config: EngineConfig = {
                seed: resolvedSeed,
                deck,
                stake,
                maxAnte: anteCount,
                breadth: preset.breadth,
                rollouts: preset.rollouts,
                timeBudgetMs: preset.budget,
                goal,
                selectiveRoots: preset.selectiveRoots,
            };
            setSeed(resolvedSeed);
            setError(null);
            setResult(null);
            setProgress(null);
            setOpened(null);
            setStatus('thinking');

            workerRef.current?.terminate();
            const worker = new Worker(new URL('../../../modules/routeEngine/worker.ts', import.meta.url), {
                type: 'module',
            });
            workerRef.current = worker;
            worker.onmessage = (event: MessageEvent<{ type: string; result?: EngineResult; progress?: EngineProgress; message?: string }>) => {
                if (workerRef.current !== worker) return;
                if (event.data.type === 'progress' && event.data.progress) {
                    setProgress(event.data.progress);
                } else if (event.data.type === 'result' && event.data.result) {
                    setResult(event.data.result);
                    setProgress(null);
                    setStatus('done');
                    worker.terminate();
                } else if (event.data.type === 'error') {
                    setError(event.data.message ?? 'The engine crashed.');
                    setStatus('error');
                    worker.terminate();
                }
            };
            worker.onerror = event => {
                if (workerRef.current !== worker) return;
                setError(event.message || 'The engine crashed.');
                setStatus('error');
            };
            worker.postMessage({ config });
        },
        [seed, deck, stake, maxAnte, effort, goal]
    );

    useEffect(() => {
        if (autoRan.current) return;
        autoRan.current = true;
        run();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Switching goals is a strong signal that you want a new answer.
    useEffect(() => {
        if (lastGoal.current === goal) return;
        lastGoal.current = goal;
        run();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [goal]);

    useEffect(() => () => workerRef.current?.terminate(), []);

    const grouped = useMemo(() => {
        if (!result) return [] as Array<{ ante: number; boss: string; steps: Array<RouteStep> }>;
        const groups: Array<{ ante: number; boss: string; steps: Array<RouteStep> }> = [];
        for (const step of result.pv) {
            const existing = groups.find(group => group.ante === step.ante);
            if (existing) existing.steps.push(step);
            else {
                groups.push({
                    ante: step.ante,
                    boss: result.anteSummaries.find(ante => ante.ante === step.ante)?.boss ?? 'Blind',
                    steps: [step],
                });
            }
        }
        return groups;
    }, [result]);

    const thinking = status === 'thinking';
    const score = result?.scorePawns ?? progress?.score ?? 0;
    const logs = result?.logs ?? progress?.logs ?? [];

    const outcomeBadge = (() => {
        if (!result) return null;
        if (result.outcome === 'cleared') {
            return (
                <Badge color="teal" variant="light" size="lg">
                    Cleared ante {result.config.maxAnte}
                </Badge>
            );
        }
        if (result.outcome === 'died') {
            return (
                <Badge color="red" variant="light" size="lg">
                    Run ended · ante {result.reachedAnte}
                </Badge>
            );
        }
        return (
            <Badge color="yellow" variant="light" size="lg">
                No surviving line past ante {result.collapsedAtAnte ?? result.reachedAnte}
            </Badge>
        );
    })();

    return (
        <Stack gap="lg" className={classes.root}>
            <Paper className={classes.hero} radius="md">
                <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <Group gap="sm" wrap="nowrap" align="flex-start">
                        <ThemeIcon size={44} radius="md" variant="light" color="teal">
                            <IconRoute size={26} />
                        </ThemeIcon>
                        <Box>
                            <Title order={2} className={classes.title}>
                                Route Engine
                            </Title>
                            <Text fz="sm" c="dimmed" maw={620}>
                                Type a seed and pick a goal. The engine builds a deterministic route space, plays random
                                lines through it, then re-searches the most promising openings deeper before it commits to a
                                route — scored in centipawns, chess-engine style.
                            </Text>
                        </Box>
                    </Group>
                    <Badge variant="outline" color="gray" visibleFrom="sm">
                        deterministic
                    </Badge>
                </Group>

                <Divider my="md" />

                <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing="sm">
                    <TextInput
                        label="Seed"
                        placeholder="BLUEPRINT"
                        value={seed}
                        onChange={event => setSeed(normalizeSeed(event.currentTarget.value).slice(0, 20))}
                        onKeyDown={event => {
                            if (event.key === 'Enter') run();
                        }}
                        leftSection={<IconDice5 size={16} />}
                        styles={{ input: { fontFamily: 'monospace', letterSpacing: '0.08em' } }}
                    />
                    <Select label="Deck" data={DECKS} value={deck} onChange={value => value && setDeck(value)} allowDeselect={false} />
                    <Select label="Stake" data={STAKES} value={stake} onChange={value => value && setStake(value)} allowDeselect={false} />
                    <Select
                        label="Antes to plan"
                        data={['3', '4', '5', '6', '7', '8', '9', '10', '11', '12']}
                        value={String(maxAnte)}
                        onChange={value => value && setMaxAnte(Number(value))}
                        allowDeselect={false}
                    />
                    <Box>
                        <Text fz="sm" fw={500} mb={4}>
                            Goal
                        </Text>
                        <SegmentedControl
                            fullWidth
                            size="xs"
                            value={goal}
                            onChange={value => setGoal(value as Goal)}
                            data={GOAL_ORDER}
                        />
                    </Box>
                    <Box>
                        <Text fz="sm" fw={500} mb={4}>
                            Search effort
                        </Text>
                        <SegmentedControl
                            fullWidth
                            value={effort}
                            onChange={value => setEffort(value as Effort)}
                            data={[
                                { value: 'fast', label: EFFORT.fast.label },
                                { value: 'balanced', label: EFFORT.balanced.label },
                                { value: 'deep', label: EFFORT.deep.label },
                            ]}
                        />
                    </Box>
                </SimpleGrid>

                <Group mt="md" gap="sm">
                    <Button
                        leftSection={thinking ? <Loader size={16} color="white" /> : <IconPlayerPlayFilled size={16} />}
                        color="teal"
                        onClick={() => run()}
                        loading={false}
                    >
                        {thinking ? 'Thinking…' : 'Find best route'}
                    </Button>
                    <Button
                        variant="default"
                        leftSection={<IconDice5 size={16} />}
                        onClick={() => {
                            const next = randomSeed();
                            setSeed(next);
                            run(next);
                        }}
                    >
                        Random seed
                    </Button>
                    <Text fz="xs" c="dimmed">
                        {EFFORT[effort].blurb} · goal: {GOAL_LABELS[goal].blurb}
                    </Text>
                </Group>
            </Paper>

            {error && (
                <Paper className={classes.errorCard} radius="md">
                    <Text fz="sm" c="red">
                        {error}
                    </Text>
                </Paper>
            )}

            {!result && thinking && (
                <Paper className={classes.panel} radius="md">
                    <Group gap="sm">
                        <Loader size="sm" color="teal" />
                        <Text fz="sm" fw={600}>
                            Pondering…
                        </Text>
                        <Text fz="xs" c="dimmed">
                            depth {progress?.depth ?? 0} · {progress?.nodes ?? 0} nodes · {progress?.rollouts ?? 0} playouts
                        </Text>
                    </Group>
                    <Progress
                        mt="sm"
                        value={progress ? Math.min(96, (progress.depth / (Number(maxAnte) * 3)) * 100) : 4}
                        color="teal"
                        striped
                        animated
                        size="sm"
                    />
                    <Box mt="sm" className={classes.logBox}>
                        {logs.slice(-8).map((line, index) => (
                            <Text key={index} fz="xs" ff="monospace" c="dimmed">
                                {line}
                            </Text>
                        ))}
                    </Box>
                </Paper>
            )}

            {result && (
                <>
                    <div className={classes.mainGrid}>
                        <Paper className={classes.evalCard} radius="md">
                            <Group justify="space-between" align="flex-start" wrap="nowrap">
                                <Box>
                                    <Text fz={11} tt="uppercase" c="dimmed" fw={700} style={{ letterSpacing: '0.1em' }}>
                                        {GOAL_LABELS[result.goal].label} objective
                                    </Text>
                                    <Group gap="xs" align="baseline">
                                        <Text className={classes.scoreBig} c={scoreColor(score)}>
                                            {fmtScore(score)}
                                        </Text>
                                        <Text fz="xs" c="dimmed">
                                            {result.scoreCentipawns > 0 ? '+' : ''}
                                            {result.scoreCentipawns} cp
                                        </Text>
                                    </Group>
                                    <Text fz="sm" c="dimmed" maw={420}>
                                        {result.verdict}
                                    </Text>
                                    <Text fz="xs" c="dimmed" mt={2}>
                                        {result.goalMetrics.headline} · position eval {fmtScore(result.evalPawns)}
                                    </Text>
                                </Box>
                                <Stack gap={6} align="flex-end">
                                    {outcomeBadge}
                                    <Badge variant="light" color={scoreColor(score)}>
                                        {(result.winRate * 100).toFixed(0)}% win
                                    </Badge>
                                    <Text fz="xs" c="dimmed" ff="monospace">
                                        seed #{result.seedHash}
                                    </Text>
                                </Stack>
                            </Group>

                            <EvalBar score={result.evalPawns} />
                            <Text fz={10} c="dimmed" mt={4}>
                                positional eval {fmtScore(result.evalPawns)} · the bar tracks survival, not the goal
                            </Text>

                            <StatsStrip result={result} progress={progress} />
                        </Paper>

                        <Paper className={classes.panel} radius="md">
                            <Group justify="space-between" mb={6}>
                                <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                    Eval curve
                                </Text>
                                <Text fz="xs" c="dimmed">
                                    {result.pv.length} decisions
                                </Text>
                            </Group>
                            <EvalChart points={result.evalHistory} />
                            <Divider my="sm" />
                            <Text fz="xs" fw={700} tt="uppercase" c="dimmed" mb={6} style={{ letterSpacing: '0.08em' }}>
                                Eval terms
                            </Text>
                            <div className={classes.termsGrid}>
                                {[
                                    { label: 'Survival', value: result.breakdown.margin },
                                    { label: 'Economy', value: result.breakdown.economy },
                                    { label: 'Synergy', value: result.breakdown.synergy },
                                    { label: 'Lives', value: result.breakdown.consistency },
                                    { label: 'Pressure', value: result.breakdown.risk },
                                    { label: 'Position', value: result.breakdown.position },
                                ].map(term => (
                                    <div key={term.label} className={classes.term}>
                                        <Text fz={10} c="dimmed" tt="uppercase" fw={700}>
                                            {term.label}
                                        </Text>
                                        <Text fz="sm" ff="monospace" fw={700} c={scoreColor(term.value * 2)}>
                                            {fmtScore(term.value)}
                                        </Text>
                                    </div>
                                ))}
                            </div>
                        </Paper>
                    </div>

                    <GoalHud result={result} />

                    <StrategyCard plan={result.strategy} />

                    <div className={classes.lowerGrid}>
                        <Stack gap="md">
                            <Group justify="space-between">
                                <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                    Principal variation
                                </Text>
                                <Group gap="sm">
                                    <Text fz="xs" c="dimmed" visibleFrom="sm">
                                        click any step to see what else it considered
                                    </Text>
                                    <CopyButton
                                        value={result.pv
                                            .map(
                                                (step, index) =>
                                                    `${index + 1}. Ante ${step.ante} · ${BLIND_LABEL[step.blind]} · ${step.label} (${fmtScore(step.evalAfter)})`
                                            )
                                            .join('\n')}
                                    >
                                        {({ copied, copy }) => (
                                            <Button size="compact-xs" variant="subtle" color="teal" onClick={copy}>
                                                {copied ? 'Copied route' : 'Copy route'}
                                            </Button>
                                        )}
                                    </CopyButton>
                                </Group>
                            </Group>
                            {grouped.map(group => (
                                <AnteGroup
                                    key={group.ante}
                                    ante={group.ante}
                                    steps={group.steps}
                                    boss={group.boss}
                                    opened={opened}
                                    onToggle={setOpened}
                                />
                            ))}
                        </Stack>

                        <Stack gap="md">
                            <Paper className={classes.panel} radius="md">
                                <Group gap={6} mb={8}>
                                    <IconBolt size={16} color="var(--mantine-color-teal-4)" />
                                    <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                        Opening move analysis
                                    </Text>
                                </Group>
                                <MoveTable moves={result.rootMoves.slice(0, 6)} title="Root candidates" />
                            </Paper>

                            <Paper className={classes.panel} radius="md">
                                <Group gap={6} mb={8}>
                                    <IconChartLine size={16} color="var(--mantine-color-teal-4)" />
                                    <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                        Route at a glance
                                    </Text>
                                </Group>
                                <Stack gap={6}>
                                    {result.anteSummaries.map(summary => {
                                        const ratio = summary.requirement > 0 ? summary.strength / summary.requirement : 0;
                                        return (
                                            <div key={summary.ante}>
                                                <Group justify="space-between" gap="xs">
                                                    <Text fz="xs" fw={600}>
                                                        Ante {summary.ante}
                                                    </Text>
                                                    <Text fz="xs" ff="monospace" c="dimmed">
                                                        {summary.strength.toFixed(0)} / {summary.requirement.toFixed(0)} · score {formatScore(summary.blindScore)}
                                                    </Text>
                                                </Group>
                                                <Progress
                                                    value={Math.min(100, ratio * 100)}
                                                    color={ratio >= 1.05 ? 'teal' : ratio >= 0.95 ? 'yellow' : 'red'}
                                                    size={6}
                                                    radius="xl"
                                                    mt={2}
                                                />
                                            </div>
                                        );
                                    })}
                                </Stack>
                            </Paper>

                            <PromisingPaths paths={result.promisingPaths} />

                            <Paper className={classes.panel} radius="md">
                                <Group gap={6} mb={8}>
                                    <IconDice5 size={16} color="var(--mantine-color-teal-4)" />
                                    <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                        Random playouts
                                    </Text>
                                </Group>
                                <Stack gap={8}>
                                    {result.randomLines.map((line, index) => (
                                        <div key={index} className={classes.playoutRow}>
                                            <Text
                                                fz="xs"
                                                ff="monospace"
                                                fw={700}
                                                c={scoreColor(line.score)}
                                                className={classes.playoutScore}
                                            >
                                                {fmtScore(line.score)}
                                            </Text>
                                            <Text fz="xs" c="dimmed" lineClamp={2}>
                                                {line.path.join(' → ')}
                                            </Text>
                                        </div>
                                    ))}
                                </Stack>
                                <Text fz={10} c="dimmed" mt="xs">
                                    Six uniform-random lines from the opening position, before pruning.
                                </Text>
                            </Paper>

                            <Paper className={classes.panel} radius="md">
                                <Group gap={6} mb={8}>
                                    <IconTerminal2 size={16} color="var(--mantine-color-teal-4)" />
                                    <Text fz="xs" fw={700} tt="uppercase" c="dimmed" style={{ letterSpacing: '0.08em' }}>
                                        Engine log
                                    </Text>
                                </Group>
                                <ScrollArea h={210} type="auto">
                                    <Box className={classes.logBox}>
                                        {logs.map((line, index) => (
                                            <Text key={index} fz="xs" ff="monospace" c="dimmed" className={classes.logLine}>
                                                {line}
                                            </Text>
                                        ))}
                                    </Box>
                                </ScrollArea>
                            </Paper>
                        </Stack>
                    </div>

                    <Text fz={11} c="dimmed" ta="center" px="md">
                        Scores are in pawns (1.00 = 100 centipawns), positive means the route is winning. The route space is a
                        deterministic simulation built from the seed, covering shops, packs, tags and bosses — it is a
                        planning model, not a dump of your save file.
                    </Text>
                </>
            )}
        </Stack>
    );
}

export default RouteEngine;
