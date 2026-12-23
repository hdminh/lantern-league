/** Headless AI matches. Usage: node test/batch.ts [matches] [difficulty] [halfSeconds] [firstSeed] */
import type { Difficulty, MatchConfig, MatchEvent } from '../shared/types.ts';
import { createState, step } from '../shared/engine/index.ts';
import { TEAMS } from '../shared/teams.ts';

const [n = '12', diff = '1', half = '240', first = '1'] = process.argv.slice(2);
const total: Record<string, number[]> = {};
const add = (k: string, a: number, b: number): void => {
  const t = (total[k] ??= [0, 0]);
  t[0] += a;
  t[1] += b;
};
let ticks = 0;
let worst = 0;
const wins = [0, 0, 0];
const phases: Record<string, number> = {};
const t0 = performance.now();

for (let g = 0; g < Number(n); g++) {
  const seed = Number(first) + g;
  const cfg: MatchConfig = {
    seed: seed * 7919,
    halfSeconds: Number(half),
    teams: [TEAMS[seed % 8].id, TEAMS[(seed * 3 + 1) % 8].id],
    kits: [0, 1],
    control: ['ai', 'ai'],
    difficulty: Number(diff) as Difficulty,
    autoSwitch: [true, true],
  };
  const s = createState(cfg);
  const ev: MatchEvent[] = [];
  let same = 0;
  let last = '';
  const limit = (Number(half) * 2 + 400) * 60;
  while (s.phase !== 'fulltime' && s.tick < limit) {
    step(cfg, s, [0, 0], ev);
    phases[s.phase] = (phases[s.phase] ?? 0) + 1;
    same = s.phase === last && s.phase !== 'play' ? same + 1 : 0;
    last = s.phase;
    if (same > 15 * 60) throw new Error(`seed ${seed}: stuck in ${s.phase} at tick ${s.tick}`);
    const b = s.ball;
    if (!Number.isFinite(b.x + b.y + b.z + b.vx + b.vy + b.vz)) throw new Error(`seed ${seed}: bad ball at tick ${s.tick}`);
    for (const p of s.players) if (!Number.isFinite(p.x + p.z + p.vx + p.vz + p.heading)) throw new Error(`seed ${seed}: bad player ${p.id}`);
  }
  if (s.phase !== 'fulltime') throw new Error(`seed ${seed}: never finished`);
  ticks += s.tick;
  worst = Math.max(worst, s.tick);
  wins[s.score[0] > s.score[1] ? 0 : s.score[0] < s.score[1] ? 2 : 1]++;
  add('goals', s.score[0], s.score[1]);
  for (const k of Object.keys(s.stats[0]) as (keyof (typeof s.stats)[0])[]) add(k, s.stats[0][k], s.stats[1][k]);
  for (const e of ev) add(`ev:${e.type}`, e.side === 0 ? 1 : 0, e.side === 1 ? 1 : 0);
}
const ms = performance.now() - t0;
console.log(`${n} matches, difficulty ${diff}: wins ${wins[0]} / draws ${wins[1]} / losses ${wins[2]} (side 0 is normal)`);
console.log(`${(ms / ticks * 1000).toFixed(1)} us per step, longest match ${(worst / 60).toFixed(0)} s`);
for (const [k, [a, b]] of Object.entries(total)) console.log(k.padEnd(18), (a / Number(n)).toFixed(2).padStart(9), (b / Number(n)).toFixed(2).padStart(9));
const all = Object.values(phases).reduce((x, y) => x + y, 0);
console.log(Object.entries(phases).map(([k, v]) => `${k} ${((v / all) * 100).toFixed(1)}%`).join(', '));
