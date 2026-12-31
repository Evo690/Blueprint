import { analyzeRun, planHorizon, traceLine } from '../src/search.js';
import {
  bestHand, buildStats, createRun, describeState, evaluate, fmt, getShop, legalMoves,
  moveLabel, resolvePlay, requirement, snapshot, tagFor, bossFor, voucherFor,
} from '../src/sim.js';

const seeds = ['7LB9A1C', 'BLUEPRINT', 'AAAAAAA', 'ZZZZZZZ', 'C9EC1AA'];
let failures = 0;
const check = (name, cond, extra = '') => {
  if (!cond) {
    failures++;
    console.log(`FAIL  ${name} ${extra}`);
  } else {
    console.log(`ok    ${name} ${extra}`);
  }
};

console.log('=== seed terrain ===');
for (const seed of seeds.slice(0, 3)) {
  const s = createRun(seed);
  const shop = getShop({ ...s, phase: 'shop' });
  console.log(`${seed}: boss A1=${bossFor(s.seedHash, 1).name}, voucher A1=${voucherFor(s.seedHash, 1).name}, tag(small)=${tagFor(s.seedHash, 1, 0).name}`);
  console.log('   shop:', shop.map((i) => `${i.name}($${i.cost})`).join(', '));
  console.log('   stats:', JSON.stringify({ ...buildStats(s), boss: undefined }));
}

console.log('\n=== determinism ===');
{
  const a = analyzeRun('7LB9A1C', { depth: 4, width: 2, samples: 2, maxMs: 1500 });
  const b = analyzeRun('7LB9A1C', { depth: 4, width: 2, samples: 2, maxMs: 1500 });
  check('same best move for same seed', a.moves[0].label === b.moves[0].label, `${a.moves[0].label} vs ${b.moves[0].label}`);
  check('same score', Math.abs(a.moves[0].score - b.moves[0].score) < 1e-6);
  const other = analyzeRun('ZZZZZZZ', { depth: 4, width: 2, samples: 2, maxMs: 1500 });
  console.log('different seed best move:', other.moves[0].label, other.moves[0].score.toFixed(1));
}

console.log('\n=== replay ===');
{
  const res = analyzeRun('7LB9A1C', { depth: 6, width: 3, samples: 2, maxMs: 2000 });
  console.log('best:', res.moves[0].label, 'score', res.moves[0].score.toFixed(1));
  const trace = traceLine('7LB9A1C', {}, res.moves[0].pv.map((e) => ({ t: e.type, idx: e.idx, sample: e.sample })));
  trace.frames.forEach((f, i) => {
    const st = f.state;
    console.log(`${String(i).padStart(2)} A${st.ante}/${st.blind} $${st.money} ${f.label} :: ${f.event ? f.event.text : ''} (eval ${f.eval.toFixed(0)})`);
  });
  check('replay reaches a phase', trace.state.phase !== 'blind' || trace.frames.length > 1);
}

console.log('\n=== eval sanity ===');
{
  // a build with strong jokers should evaluate above a bare build
  const bare = createRun('7LB9A1C');
  const buff = createRun('7LB9A1C');
  buff.phase = 'shop';
  buff.jokers = [
    { id: 'blueprint', ante: 1 },
    { id: 'cavendish', ante: 1 },
    { id: 'golden', ante: 1 },
  ];
  buff.money = 20;
  check('stronger build evaluates higher', evaluate(buff) > evaluate(bare) + 100, `${evaluate(buff).toFixed(0)} vs ${evaluate(bare).toFixed(0)}`);
  check('dead run is worst', evaluate({ ...bare, phase: 'dead' }) < -1000);

  const late = createRun('7LB9A1C');
  late.ante = 6;
  late.jokers = buff.jokers.map((j) => ({ ...j, ante: 1 }));
  console.log('late-ante eval (same build):', evaluate(late).toFixed(0));
  check('same build is worse later', evaluate(late) < evaluate(buff));
}

console.log('\n=== requirement ramp ===');
{
  const s = createRun('7LB9A1C');
  const rows = [];
  for (let a = 1; a <= 8; a++) rows.push(`A${a}: ${fmt(requirement(s, a, 0))}/${fmt(requirement(s, a, 1))}/${fmt(requirement(s, a, 2))}`);
  console.log(rows.join('  '));
  check("ante 8 boss requirement is 520k", requirement(s, 8, 2) === 520000, fmt(requirement(s, 8, 2)));
}

console.log('\n=== play resolution ===');
{
  const s = createRun('7LB9A1C');
  for (let i = 0; i < 4; i++) {
    const r = resolvePlay(s, i);
    console.log(`sample ${i}: score ${fmt(r.score)} vs req ${fmt(r.req)} -> ${r.cleared ? 'clear' : 'fail'}, reward $${r.reward}`);
  }
}

console.log('\n=== speed ===');
for (const [depth, width, samples] of [[4, 3, 2], [6, 3, 2], [8, 3, 3], [10, 4, 3]]) {
  const t = Date.now();
  const res = analyzeRun('7LB9A1C', { depth, width, samples, maxMs: 4000 });
  console.log(`depth ${depth} width ${width} samples ${samples}: ${res.nodes} nodes, ${Date.now() - t}ms, score ${res.score.toFixed(1)}, depth reached ${res.depth}, aborted ${res.aborted}`);
}

console.log('\n=== route variety across seeds ===');
for (const seed of seeds) {
  const res = analyzeRun(seed, { depth: 8, width: 3, samples: 2, maxMs: 1200 });
  console.log(`${seed.padEnd(10)} best: ${res.moves[0].label.padEnd(26)} eval ${(res.moves[0].score / 100).toFixed(2)}  (d${res.depth}, ${res.nodes} nodes)`);
  console.log('   ' + res.moves.slice(0, 4).map((m) => `${m.label} ${(m.score / 100).toFixed(2)}`).join(' | '));
}

console.log('\n=== hand types ===');
{
  const base = createRun('7LB9A1C', { deck: 'red' });
  check('starts on a Pair', bestHand(base).hand.id === 'pair' && bestHand(base).level === 1);
  const flushFive = { ...base, handLevels: { ...base.handLevels, flush_five: 8 } };
  check('Flush Five at unlock level beats Pair', bestHand(flushFive).hand.id === 'flush_five');
  const short = { ...base, handLevels: { ...base.handLevels, flush_five: 7 } };
  check('Flush Five below unlock is not playable', bestHand(short).hand.id === 'pair');
  // The Arm drops every hand one level: a hand exactly at its unlock level is lost
  check('The Arm lowers the hand you can play', bestHand({ ...base, handLevels: { ...base.handLevels, flush_five: 9 } }, 1).hand.id === 'flush_five'
    && bestHand({ ...base, handLevels: { ...base.handLevels, flush_five: 8 } }, 1).hand.id === 'pair');
  const planetShop = getShop({ ...base, phase: 'shop' }).filter((i) => i.kind === 'planet');
  check('planets name the hand they level', planetShop.every((i) => i.hand && i.name.endsWith('Planet')), planetShop.map((i) => i.name).join(', ') || 'none in A1 shop');
}

console.log('\n=== strategic planner ===');
{
  const opts = { deck: 'red', stake: 'white' };
  const plan = planHorizon('7LB9A1C', opts, { planMs: 1500 });
  check('plan has a row per ante 2..8', plan.rows.length === 7 && plan.rows[0].ante === 2);
  check('plan has a boss checkpoint per ante', plan.bosses.length === 8);
  check('winnable ante is within range', plan.winnableThrough >= 0 && plan.winnableThrough <= 8, `${plan.winnableThrough}`);
  // the planner must not claim a hand its own line can't reproduce
  let replayOk = true;
  for (const row of plan.rows) {
    if (!row.line.length) continue;
    const replay = traceLine('7LB9A1C', opts, row.line).state;
    const best = bestHand(replay);
    if (!best || Math.abs(best.value - row.value) > 1e-6) replayOk = false;
  }
  check('every milestone line replays to its hand', replayOk);
  const bossRow = plan.bosses.find((b) => b.reached);
  if (bossRow) {
    const replay = traceLine('7LB9A1C', opts, bossRow.line).state;
    check('boss line replays to the same power', Math.abs(snapshot(replay).power - bossRow.power) < 1e-6);
  }
  const again = planHorizon('7LB9A1C', opts, { planMs: 1500 });
  check('planner is deterministic', again.rows.map((r) => r.hand + r.level).join() === plan.rows.map((r) => r.hand + r.level).join());
  const other = planHorizon('ZZZZZZZ', opts, { planMs: 1500 });
  check('different seeds get different plans', other.rows.map((r) => r.hand).join() !== plan.rows.map((r) => r.hand).join());
  console.log('7LB9A1C:', plan.rows.map((r) => `A${r.ante} ${r.hand || '-'} L${r.level}`).join(' | '), `winnable A${plan.winnableThrough}`);
  console.log('ZZZZZZZ:', other.rows.map((r) => `A${r.ante} ${r.hand || '-'} L${r.level}`).join(' | '), `winnable A${other.winnableThrough}`);
}

console.log('\n=== selective deepening ===');
{
  const res = analyzeRun('7LB9A1C', { depth: 6, width: 3, samples: 2, maxMs: 4000 });
  const deepened = res.moves.filter((m) => m.deep);
  check('top lines are searched deeper than the iterative pass', deepened.length > 0 && deepened[0].deep > res.depth, `d${res.depth} → ${deepened.map((m) => m.deep).join(',')}`);
  check('root moves stay sorted after deepening', res.moves.every((m, i) => i === 0 || res.moves[i - 1].score >= m.score));
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
