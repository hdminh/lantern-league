/** Measures the physics in small set-ups. Usage: node test/lab.ts [dribble|touch|through|shots|all] */
import { Key } from '../shared/types.ts';
import { createState, step } from '../shared/engine/index.ts';
import { TEAMS } from '../shared/teams.ts';
import { Rig } from './helpers.ts';

const what = process.argv[2] ?? 'all';
const on = (name: string): boolean => what === 'all' || what === name;
const { Right, Down, Sprint, Through, Shoot, ModZ, ModQ } = Key;
const pct = (a: number, b: number): string => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
const mean = (l: number[]): string => (l.reduce((a, b) => a + b, 0) / Math.max(1, l.length)).toFixed(2);
/** A rig with the ratings of one player replaced. */
function rated(seed: number, id: number, over: object): Rig {
  const r = new Rig({ seed: seed * 7919 });
  const t = TEAMS[id < 11 ? 0 : 1].players[id % 11];
  t.ratings = { ...t.ratings, ...over };
  return r;
}

/** Nobody else on the pitch. */
function alone(r: Rig, but = -1): Rig {
  for (const p of r.s.players) if (p.id !== 9 && p.id !== but) p.off = true;
  return r;
}

if (on('dribble')) {
  for (const dribbling of [55, 75, 92]) {
    let lost = 0;
    const time: number[] = [];
    const far: number[] = [];
    const touches: number[] = [];
    let turnLost = 0;
    const lag: number[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const r = alone(rated(seed, 9, { dribbling, pace: 80 }).give(9, -20, 5));
      const n = r.s.ball.touches;
      let max = 0;
      let t = 0;
      while (r.s.players[9].x < 10 && t++ < 600 && r.s.ball.owner === 9) {
        r.run(1, Right | Sprint);
        max = Math.max(max, Math.hypot(r.s.ball.x - r.s.players[9].x, r.s.ball.z - r.s.players[9].z));
      }
      if (r.s.ball.owner !== 9) lost++;
      else time.push(t / 60);
      far.push(max);
      touches.push(r.s.ball.touches - n);
      // Then turn by 90 degrees at full speed.
      if (r.s.ball.owner === 9) {
        let k = 0;
        while (k++ < 90 && r.s.ball.owner === 9 && !(r.s.players[9].vz > 4)) r.run(1, Down | Sprint);
        if (r.s.ball.owner !== 9) turnLost++;
        else lag.push(k / 60);
      }
    }
    console.log(`dribbling ${dribbling}: 30 m sprint ${mean(time)} s, lost ${pct(lost, 60)}, furthest ball ${mean(far)} m, touches ${mean(touches)}; 90 degree turn done after ${mean(lag)} s, lost ${pct(turnLost, 60)}`);
  }
}

if (on('touch')) {
  const run = (label: string, speed: number, dribbling: number, o: { y?: number; vy?: number; side?: number; marker?: boolean; run?: number } = {}): void => {
    let gone = 0;
    let clean = 0;
    const dist: number[] = [];
    const off: number[] = [];
    for (let seed = 1; seed <= 80; seed++) {
      const r = alone(rated(seed, 9, { dribbling }).give(9, 0, 0), o.marker ? 12 : -1);
      const { s } = r;
      Object.assign(s.players[9], { heading: Math.PI, vx: o.run ?? 0 });
      if (o.marker) r.put(12, 1.6, 0.5);
      Object.assign(s.ball, {
        x: -8, y: o.y ?? 0.11, z: o.side ?? 0, vx: speed, vz: 0, vy: o.vy ?? 0, wz: -speed / 0.11, owner: -1, lastTouch: 6, target: 9, kind: 'pass', kickT: 0.2,
      });
      r.until((q) => q.ball.owner === 9, 120);
      off.push(Math.hypot(s.ball.vx - s.players[9].vx, s.ball.vz - s.players[9].vz));
      let d = 0;
      for (let k = 0; k < 30; k++) {
        r.run(1);
        d = Math.max(d, Math.hypot(s.ball.x - s.players[9].x, s.ball.z - s.players[9].z));
      }
      dist.push(d);
      if (s.ball.owner !== 9) gone++;
      if (d < 1) clean++;
    }
    console.log(`${label.padEnd(34)} rating ${dribbling}: clean ${pct(clean, 80).padStart(4)}, ran away ${pct(gone, 80).padStart(4)}, furthest ${mean(dist)} m, comes off at ${mean(off)} m/s, 1 in 10 above ${off.sort((a, b) => a - b)[71].toFixed(1)}`);
  };
  for (const d of [60, 75, 92]) {
    run('soft pass 8 m/s', 8.5, d);
    run('firm pass 14 m/s', 14.5, d);
    run('hard pass 21 m/s', 21.5, d);
  }
  run('firm pass, marker behind', 14.5, 75, { marker: true });
  run('firm pass, 0.7 m to the side', 14.5, 75, { side: 0.7 });
  run('chest height 12 m/s', 12, 75, { y: 1.3, vy: 2.5 });
  run('bouncing 12 m/s', 12, 75, { y: 0.9, vy: 0 });
}

if (on('through')) {
  // Real match positions: play the best through ball at regular moments and see who gets it.
  const got = [0, 0, 0, 0];
  let n = 0;
  const { planThrough, playThrough } = await import('../shared/engine/passing.ts');
  const { ctx, updateLines } = await import('../shared/engine/ctx.ts');
  for (let seed = 1; seed <= 6; seed++) {
    const cfg = { ...new Rig().cfg, seed: seed * 977, control: ['ai', 'ai'] as ['ai', 'ai'], teams: [TEAMS[seed].id, TEAMS[7 - seed].id] as [string, string] };
    const s = createState(cfg);
    for (let t = 0; t < 60 * 200; t++) {
      step(cfg, s, [0, 0]);
      if (t % 90 !== 0 || s.phase !== 'play' || s.ball.owner < 0) continue;
      const c = structuredClone(s);
      ctx.cfg = cfg;
      ctx.s = c;
      updateLines();
      const p = c.players[c.ball.owner];
      if (p.slot === 0 || p.x * c.attack[p.side] < -15) continue;
      const plan = planThrough(p, { dir: NaN, power: -1, lofted: seed % 2 === 0 });
      if (!plan || plan.margin < 0) continue;
      n++;
      ctx.out = undefined;
      playThrough(p, plan);
      for (let k = 0; k < 300 && c.ball.owner < 0 && c.phase === 'play'; k++) step(cfg, c, [0, 0]);
      const o = c.ball.owner;
      got[c.phase !== 'play' ? 3 : o === plan.mate.id ? 0 : o >= 0 && c.players[o].side === p.side ? 1 : 2]++;
    }
  }
  console.log(`through balls with a positive plan: ${n}, runner ${pct(got[0], n)}, other team-mate ${pct(got[1], n)}, opponent ${pct(got[2], n)}, out or offside ${pct(got[3], n)}`);
}

if (on('shots')) {
  const shoot = (d: number, z: number, mask: number, ticks: number): { goal: number; save: number; miss: number; block: number } => {
    const res = { goal: 0, save: 0, miss: 0, block: 0 };
    for (let seed = 1; seed <= 60; seed++) {
      const r = new Rig({ seed: seed * 7919, control: ['human', 'ai'] }).give(9, 52.5 - d, z);
      r.run(30);
      const saves = r.s.stats[1].saves;
      r.tap(Shoot, ticks, mask);
      r.until((q) => q.phase !== 'play' || q.ball.owner >= 0, 240);
      if (r.s.phase === 'goal') res.goal++;
      else if (r.s.stats[1].saves > saves) res.save++;
      else if (r.s.phase !== 'play') res.miss++;
      else res.block++;
    }
    return res;
  };
  for (const d of [8, 12, 18, 25, 32]) {
    const line = (name: string, x: ReturnType<typeof shoot>): string => `${name} goal ${pct(x.goal, 60).padStart(4)} save ${pct(x.save, 60).padStart(4)} miss ${pct(x.miss, 60).padStart(4)}`;
    console.log(`${String(d).padStart(2)} m: ${line('corner', shoot(d, 3, Right | Down, 26))} | ${line('middle', shoot(d, 0, Right, 26))} | ${line('curl', shoot(d, -5, Right | Down | ModZ, 26))} | ${line('chip', shoot(d, 0, Right | ModQ, 22))}`);
  }
}
void Through;
