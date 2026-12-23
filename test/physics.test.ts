import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Act, isSkill, Key } from '../shared/types.ts';
import type { ActCode, GameState, MatchEvent, PlayerRatings, PlayerState } from '../shared/types.ts';
import { BALL_R, DT, GOAL_HALF, GRAVITY, HX } from '../shared/constants.ts';
import { aimAt, buildPath, kickSpin, path, PATH_DT, PATH_N, rollSpin, stepBall, still } from '../shared/engine/ball.ts';
import type { Moving } from '../shared/engine/ball.ts';
import { cloneState, copyState, createState, step } from '../shared/engine/index.ts';
import { handsAt } from '../shared/engine/keeper.ts';
import { TEAMS } from '../shared/teams.ts';
import { config, Rig } from './helpers.ts';

const { Up, Down, Left, Right, Sprint, Pass, Long, Through, Shoot, Shield, ModQ, ModZ, Skill } = Key;

const len = Math.hypot;
const mean = (l: number[]): number => l.reduce((a, b) => a + b, 0) / l.length;
const share = <T>(l: T[], is: (v: T) => boolean): number => l.filter(is).length / l.length;
/** The same seeds for everything that is compared, so that both sides have the same luck. */
const seeds = <T>(n: number, f: (seed: number, i: number) => T): T[] => Array.from({ length: n }, (_, i) => f((i + 1) * 7919, i));

/** Player 9 is on the ball in most tests. Ratings are read on every tick, so a set-up has to end before the next rating. */
const man = TEAMS[0].players[9];
const { ratings } = man;
const rate = (over: Partial<PlayerRatings>): void => void (man.ratings = { ...ratings, ...over });
afterEach(() => void (man.ratings = ratings));

/** Only player 9 and the given ones are on the pitch. */
function alone(r: Rig, ...ids: number[]): Rig {
  for (const p of r.s.players) p.off = p.id !== 9 && !ids.includes(p.id);
  return r;
}

const gapTo = (r: Rig, id = 9): number => len(r.s.ball.x - r.s.players[id].x, r.s.ball.z - r.s.players[id].z);

describe('the ball', () => {
  it('only ever slows down while it rolls, and stops', () => {
    for (const v of [4, 12, 22]) {
      const b = { ...still(), y: BALL_R, vx: v };
      rollSpin(b);
      let last = v;
      for (let t = 0; t < 60 * 15 && last > 0; t++) {
        stepBall(b, DT);
        expect(b.vx).toBeLessThan(last);
        last = b.vx;
      }
      expect(last).toBe(0);
      expect(b.x).toBeGreaterThan(v);
      expect(b.x).toBeLessThan(v * 5);
    }
  });

  it('bounces lower each time when it is dropped, and comes to rest', () => {
    const b = { ...still(), y: 3 };
    const tops = [3 - BALL_R];
    for (let t = 0; t < 60 * 10; t++) {
      const { vy } = b;
      stepBall(b, DT);
      if (vy > 0 && b.vy <= 0) tops.push(b.y - BALL_R);
    }
    expect(tops.length).toBeGreaterThan(3);
    for (let i = 1; i < tops.length; i++) expect(tops[i]).toBeLessThan(tops[i - 1] * 0.7);
    expect(tops[1]).toBeGreaterThan(0.5);
    expect([b.y, b.vy]).toEqual([BALL_R, 0]);
  });

  it('bends to the side of its spin, whichever way it flies', () => {
    /** Metres off the straight line after 0.9 s, counted towards rising headings. */
    const bend = (dir: number, side: number): number => {
      const c = Math.cos(dir);
      const n = Math.sin(dir);
      const spin = kickSpin(c, n, 0, side);
      const b = { ...still(), y: BALL_R, vx: c * 22, vz: n * 22, vy: 5, wx: spin.x, wy: spin.y, wz: spin.z };
      for (let t = 0; t < 54; t++) stepBall(b, DT);
      return b.z * c - b.x * n;
    };
    for (const dir of [0, 1, 2.5, Math.PI, -2]) {
      expect(bend(dir, 45)).toBeGreaterThan(0.7);
      expect(bend(dir, -45)).toBeCloseTo(-bend(dir, 45), 6);
      expect(bend(dir, 0)).toBeCloseTo(0, 6);
    }
  });

  it('starts outside the far post and comes back in when a shot is curled', () => {
    for (const side of [1, -1]) {
      const back = seeds(20, (seed) => {
        const r = alone(new Rig({ seed }).give(9, 32, -6 * side)).tap(Shoot, 14, Right | ModZ | (side === 1 ? Down : Up));
        const b = r.s.ball;
        expect(b.kind).toBe('finesse');
        const straight = b.z + (b.vz / b.vx) * (HX - 1 - b.x);
        r.until((s) => s.ball.x > HX - 1, 200);
        return (straight - b.z) * side;
      });
      expect(Math.min(...back)).toBeGreaterThan(1);
    }
  });

  it('can go in off the inside of a post, but not off the outside', () => {
    /** A shot at a post. off is how far its line passes outside the middle of the post. */
    const strike = (goal: number, side: number, slope: number, off: number): { goal: boolean; hit: boolean } => {
      const r = alone(new Rig().give(9, 0, 0));
      const b = r.s.ball;
      Object.assign(b, {
        owner: -1, x: goal * (HX - 4), y: 0.6, z: side * (GOAL_HALF + off - 4 * slope), vx: goal * 22, vy: 0.5, vz: side * 22 * slope,
        lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0,
      });
      let hit = false;
      for (let t = 0; t < 60 && r.s.phase === 'play'; t++) {
        const before = len(b.vx, b.vy, b.vz);
        r.run(1);
        if (hit || !r.ev.some((e) => e.type === 'post')) continue;
        hit = true;
        expect(len(b.vx, b.vy, b.vz)).toBeLessThan(before);
      }
      return { goal: r.s.phase === 'goal', hit };
    };
    for (const goal of [1, -1]) {
      for (const side of [1, -1]) {
        for (const slope of [-0.12, 0, 0.12]) {
          const inside: ReturnType<typeof strike>[] = [];
          for (let off = 0.01; off < 0.165; off += 0.01) {
            inside.push(strike(goal, side, slope, -off));
            const outside = strike(goal, side, slope, off);
            expect(outside).toEqual({ goal: false, hit: true });
          }
          expect(inside.some((o) => o.hit && o.goal)).toBe(true);
          expect(inside.some((o) => o.hit && !o.goal)).toBe(true);
          expect(strike(goal, side, slope, -0.25)).toEqual({ goal: true, hit: false });
          expect(strike(goal, side, slope, 0.25)).toEqual({ goal: false, hit: false });
        }
      }
    }
  });

  it('never gains energy, neither at a bounce nor in the air', () => {
    // Speed, spin and height together: topspin may well make a ball faster when it bounces.
    const energy = (b: Moving): number =>
      (b.vx ** 2 + b.vy ** 2 + b.vz ** 2) / 2 + (BALL_R ** 2 / 3) * (b.wx ** 2 + b.wy ** 2 + b.wz ** 2) + GRAVITY * b.y;
    const between = (k: number, salt: number, lo: number, hi: number): number => {
      const x = Math.sin(k * 12.9898 + salt * 78.233) * 43758.5453;
      return lo + (x - Math.floor(x)) * (hi - lo);
    };
    let bounces = 0;
    let most = -1;
    for (let k = 0; k < 800; k++) {
      const b = {
        x: 0, z: 0, y: between(k, 1, 0.2, 3), vx: between(k, 2, -25, 25), vy: between(k, 3, -12, 8), vz: between(k, 4, -25, 25),
        wx: between(k, 5, -100, 100), wy: between(k, 6, -100, 100), wz: between(k, 7, -100, 100),
      };
      for (let t = 0; t < 120; t++) {
        const before = energy(b);
        if (stepBall(b, DT) > 0) bounces++;
        most = Math.max(most, energy(b) - before);
      }
    }
    expect(bounces).toBeGreaterThan(800);
    expect(most).toBeLessThan(1e-6);
  });

  it('goes exactly where the predicted path says', () => {
    const every = Math.round(PATH_DT / DT);
    let compared = 0;
    for (let k = 0; k < 30; k++) {
      const r = alone(new Rig({ seed: k }).give(9, -45, 30));
      const b = r.s.ball;
      Object.assign(b, {
        owner: -1, x: -20 + k, y: BALL_R + (k % 3), z: k * 0.5 - 10, vx: 6 + k * 0.3, vy: (k % 5) * 2, vz: 3 - k * 0.2,
        wx: k * 2 - 20, wy: k * 3 - 50, wz: 30 - k * 4, lastTouch: 9, kind: 'shot', kickT: 0,
      });
      buildPath(b);
      const plan = Array.from({ length: PATH_N }, (_, i) => [path.x[i], path.y[i], path.z[i]]);
      for (let i = 1; i < PATH_N && r.run(every).s.phase === 'play' && b.owner < 0; i++, compared++) {
        expect([b.x, b.y, b.z]).toEqual(plan[i]);
      }
    }
    expect(compared).toBeGreaterThan(500);
  });
});

describe('the first touch', () => {
  interface Ball {
    speed: number;
    y?: number;
    marker?: boolean;
  }
  /** How fast the ball comes off the foot, on average, and how high it was when he met it. */
  function touch({ speed, y = BALL_R, marker = false }: Ball, over: Partial<PlayerRatings> = {}): { off: number; height: number } {
    rate({ dribbling: 75, ...over });
    const all = seeds(60, (seed) => {
      const r = alone(new Rig({ seed }).give(9, 0, 0), marker ? 12 : 9);
      const { ball: b, players } = r.s;
      const p = players[9];
      p.heading = Math.PI;
      if (marker) r.put(12, 1.3, 0.3);
      Object.assign(b, { x: -8, y, z: 0, vx: speed, wz: -speed / BALL_R, owner: -1, lastTouch: 6, target: 9, kind: 'pass', kickT: 0.2 });
      let height = y;
      for (let t = 0; t < 120 && b.owner !== 9; t++) {
        height = b.y;
        r.run(1);
      }
      expect(b.owner).toBe(9);
      return { off: len(b.vx - p.vx, b.vz - p.vz), height };
    });
    return { off: mean(all.map((o) => o.off)), height: mean(all.map((o) => o.height)) };
  }

  it('is worse the harder the ball comes', () => {
    const soft = touch({ speed: 8.5 }).off;
    const firm = touch({ speed: 17 }).off;
    const hard = touch({ speed: 21.5 }).off;
    expect(firm).toBeGreaterThan(soft + 0.3);
    expect(hard).toBeGreaterThan(firm + 0.8);
  });

  it('is worse for a weak dribbler than for a good one', () => {
    for (const speed of [14.5, 21.5]) {
      const weak = touch({ speed }, { dribbling: 55 }).off;
      const good = touch({ speed }, { dribbling: 92 }).off;
      expect(weak).toBeGreaterThan(good * 1.35);
    }
  });

  it('is worse with a marker at the back', () => {
    for (const speed of [14.5, 21.5]) expect(touch({ speed, marker: true }).off).toBeGreaterThan(touch({ speed }).off + 0.25);
  });

  it('is worse for a ball that bounces up at the shins than for a flat one', () => {
    const flat = touch({ speed: 14.5 });
    const high = [0.7, 0.8, 0.9].map((y) => touch({ speed: 14.5, y }));
    expect(flat.height).toBeLessThan(0.15);
    expect(mean(high.map((o) => o.height))).toBeGreaterThan(0.25);
    expect(mean(high.map((o) => o.off))).toBeGreaterThan(flat.off + 0.35);
  });
});

describe('dribbling', () => {
  interface Run {
    lost: boolean;
    /** Largest and smallest lead of the ball over the body, in metres. */
    far: number;
    near: number;
    /** Metres between two touches. */
    stride: number;
    /** Share of the time in which the ball moves just like the body. */
    glued: number;
  }
  function go(keys: number, dribbling: number): Run[] {
    rate({ dribbling, pace: 80 });
    return seeds(40, (seed) => {
      const r = alone(new Rig({ seed }).give(9, -20, 5));
      const { ball: b, players } = r.s;
      const p = players[9];
      r.run(60, keys);
      const from = p.x;
      const { touches } = b;
      const run: Run = { lost: false, far: 0, near: 9, stride: 0, glued: 0 };
      let t = 0;
      for (; p.x < 14 && t < 900 && b.owner === 9; t++) {
        r.run(1, keys);
        run.far = Math.max(run.far, b.x - p.x);
        run.near = Math.min(run.near, b.x - p.x);
        if (len(b.vx - p.vx, b.vz - p.vz) < 0.3) run.glued += 1;
      }
      run.lost = p.x < 14;
      run.stride = (p.x - from) / (b.touches - touches);
      run.glued /= t;
      return run;
    });
  }

  it('a sprint of 30 m with nobody near never loses the ball', () => {
    for (const dribbling of [50, 70, 92]) expect(share(go(Right | Sprint, dribbling), (o) => o.lost)).toBe(0);
  });

  it('the ball rolls ahead of the feet between two touches', () => {
    const all = go(Right | Sprint, 75);
    expect(Math.min(...all.map((o) => o.far))).toBeGreaterThan(0.85);
    expect(mean(all.map((o) => o.far - o.near))).toBeGreaterThan(0.4);
    expect(mean(all.map((o) => o.glued))).toBeLessThan(0.3);
  });

  it('touches are longer at a sprint than at a jog', () => {
    const fast = go(Right | Sprint, 75);
    const slow = go(Right, 75);
    expect(mean(fast.map((o) => o.stride))).toBeGreaterThan(mean(slow.map((o) => o.stride)) * 1.5);
    expect(mean(fast.map((o) => o.far))).toBeGreaterThan(mean(slow.map((o) => o.far)) * 1.3);
  });

  it('C keeps the body between the ball and the opponent, which saves the ball', () => {
    let close = 0;
    let behind = 0;
    const kept = (keys: number): number =>
      share(seeds(48, (seed, i) => {
        // From all around him.
        const a = (i * Math.PI) / 4;
        const r = alone(new Rig({ seed, control: ['human', 'ai'], difficulty: 2 }).give(9, 0, 0), 17).put(17, 2.2 * Math.cos(a), 2.2 * Math.sin(a));
        const { ball: b, players } = r.s;
        const p = players[9];
        const o = players[17];
        r.run(15, keys);
        for (let t = 0; t < 90 && b.owner === 9; t++) {
          r.run(1, keys);
          if (keys === 0 || b.owner !== 9 || len(o.x - p.x, o.z - p.z) > 1.5) continue;
          close++;
          if ((b.x - p.x) * (o.x - p.x) + (b.z - p.z) * (o.z - p.z) < 0) behind++;
        }
        return b.owner === 9;
      }), Boolean);
    expect(kept(Shield)).toBeGreaterThan(kept(0) + 0.2);
    expect(close).toBeGreaterThan(500);
    expect(behind / close).toBeGreaterThan(0.95);
  });
});

describe('skill moves', () => {
  /** Name, what he does before it, the keys of the move, and the move. */
  const MOVES: [string, number, number, ActCode][] = [
    ['knock past, sprinting forward', Right | Sprint, Right, Act.SkillBurst],
    ['stepovers, slow forward', 0, Right, Act.SkillOver],
    ['body feint, diagonal', Right, Right | Down, Act.SkillStep],
    ['croqueta, slow sideways', 0, Down, Act.SkillRoll],
    ['roulette, running sideways', Right, Up, Act.SkillSpin],
    ['drag back, slow', 0, Left, Act.SkillDrag],
    ['Cruyff turn, running back', Right, Left, Act.SkillCruyff],
    ['elastico with Z', Right, Right | Down | ModZ, Act.SkillElastico],
    ['rainbow flick with Q', Right, Right | ModQ, Act.SkillFlick],
  ];

  it.each(MOVES)('%s: happens and keeps the ball', (_, before, keys, act) => {
    const all = seeds(40, (seed, i) => {
      const r = alone(new Rig({ seed }).give(9, -10, 0));
      const p = r.s.players[9];
      r.run(before ? 60 + i : 10, before).run(1, before | (keys & (ModQ | ModZ))).run(1, keys | (before & Sprint) | Skill);
      const done = p.act === act;
      // The knock and the flick are chased for a moment.
      r.run(75, keys & ~(ModQ | ModZ)).until((s) => s.ball.owner === 9, 45, keys & ~(ModQ | ModZ));
      return { done, kept: r.s.ball.owner === 9 };
    });
    expect(share(all, (o) => o.done)).toBeGreaterThanOrEqual(0.9);
    expect(share(all, (o) => o.kept)).toBeGreaterThanOrEqual(0.85);
  });

  it('a fake shot, standing or at a jog, does not shoot', () => {
    for (const keys of [0, Right]) {
      const kept = seeds(40, (seed, i) => {
        const r = alone(new Rig({ seed }).give(9, 12, 0));
        const { s } = r;
        r.run(30 + i, keys).run(12, keys | Shoot).run(1, keys | Shoot | Pass);
        expect(s.players[9].act).toBe(Act.SkillFake);
        r.run(3, keys | Shoot | Pass).run(60, keys);
        expect([s.stats[0].shots, s.stats[0].passes]).toEqual([0, 0]);
        return s.ball.owner === 9;
      });
      expect(share(kept, Boolean)).toBeGreaterThan(0.9);
    }
  });
});

/** Player 6 holds a kick key for some ticks and lets go at the moment everybody stands or runs as set says. */
function play(seed: number, key: number, ticks: number, set: (r: Rig) => void): Rig {
  const r = new Rig({ seed }).give(6, 0, 0);
  const place = (): void => {
    set(r);
    Object.assign(r.s.players[6], { x: 0, z: 0, vx: 0, vz: 0, heading: 0 });
    Object.assign(r.s.ball, { x: 0.5, z: 0, vx: 0, vz: 0 });
  };
  place();
  r.run(ticks, key | Right);
  place();
  return r.run(1, Right);
}

function runner(r: Rig, id: number, x: number, z: number, vx: number, vz: number): void {
  Object.assign(r.s.players[id], { x, z, vx, vz, act: Act.Move, heading: vx || vz ? Math.atan2(vz, vx) : Math.PI });
}

describe('passing', () => {
  const taken = (r: Rig): boolean => r.until((s) => s.ball.owner >= 0 || s.phase !== 'play', 360);

  it('a pass is played ahead of a team-mate who runs across, and he gets it', () => {
    for (const vz of [6, -6]) {
      const all = seeds(40, (seed) => {
        const r = play(seed, Pass, 8, (q) => runner(q, 8, 16, 0, 0, vz));
        const { ball: b, players } = r.s;
        expect(b.target).toBe(8);
        // Where the ball passes his line, against the place he has now.
        const lead = (b.vz / b.vx) * (16 - b.x) + b.z;
        taken(r);
        return { lead: lead * Math.sign(vz), got: b.owner === 8, run: players[8].z * Math.sign(vz) };
      });
      expect(Math.min(...all.map((o) => o.lead))).toBeGreaterThan(2);
      expect(share(all, (o) => o.got)).toBeGreaterThan(0.9);
      expect(mean(all.map((o) => o.run))).toBeGreaterThan(2);
    }
  });

  it('W with nobody in the way reaches the runner before the keeper', () => {
    for (const ticks of [8, 20, 35]) {
      const first = seeds(40, (seed) => {
        const r = play(seed, Through, ticks, (q) => runner(q, 9, 14, 5, 6, 0));
        expect([r.s.ball.kind, r.s.ball.target]).toEqual(['through', 9]);
        taken(r);
        return r.s.ball.owner;
      });
      expect(share(first, (id) => id === 9)).toBeGreaterThanOrEqual(0.85);
    }
  });

  it('W goes into the space ahead of a runner, S to his feet', () => {
    /** How far from his place at the kick he takes the ball. */
    const ahead = (key: number): number[] =>
      seeds(40, (seed) => {
        const r = play(seed, key, 12, (q) => runner(q, 9, 14, 5, 6, 0));
        taken(r);
        return r.s.ball.owner === 9 ? r.s.players[9].x - 14 : NaN;
      }).filter((x) => !Number.isNaN(x));
    const space = ahead(Through);
    const feet = ahead(Pass);
    expect(space.length).toBeGreaterThan(30);
    expect(feet.length).toBeGreaterThan(30);
    expect(Math.min(...space)).toBeGreaterThan(4);
    expect(mean(space)).toBeGreaterThan(mean(feet) + 4);
  });

  it('a pass is cut out more often the closer an opponent stands to its way', () => {
    const cut = (off: number): number =>
      share(seeds(40, (seed, i) => {
        const r = play(seed, Pass, 10, (q) => {
          runner(q, 8, 20, 0, 0, 0);
          runner(q, 17, 10, i % 2 ? off : -off, 0, 0);
        });
        expect(r.s.ball.target).toBe(8);
        r.until((s) => s.ball.owner >= 0 || s.ball.lastTouch !== 6 || s.phase !== 'play', 240);
        return r.s.ball.lastTouch >= 11;
      }), Boolean);
    const closed = cut(0.5);
    const half = cut(2);
    const open = cut(5);
    expect(closed).toBeGreaterThan(0.85);
    expect(open).toBeLessThan(0.15);
    expect(half).toBeLessThan(closed);
    expect(half).toBeGreaterThan(open);
  });
});

describe('keepers', () => {
  interface Shot {
    /** Metres to the goal line, and sideways from the middle of the goal. */
    d: number;
    from?: number;
    /** Where it would cross the line. */
    z: number;
    y: number;
    v: number;
  }
  interface Seen {
    goal: boolean;
    held: boolean;
    /** Highest speed of his body from the start of a dive until he holds the ball or gets up. */
    dive: number;
    /** Set when he touched the ball: how far it was from his arms or body then, and how high. */
    touch: { diving: boolean; gap: number; y: number } | null;
  }

  /** Distance between a point and the line from a to c. */
  function toLine(p: number[], a: number[], c: number[]): number {
    const e = c.map((v, i) => v - a[i]);
    const dot = e.reduce((sum, v, i) => sum + v * (p[i] - a[i]), 0);
    const w = Math.min(1, Math.max(0, dot / (len(...e) ** 2 || 1)));
    return len(...e.map((v, i) => a[i] + v * w - p[i]));
  }

  /** A true shot at a keeper who stands where he should. Only the two of them are on the pitch. */
  function face(seed: number, { d, from = 0, z, y, v }: Shot): Seen {
    const r = alone(new Rig({ seed }).give(9, HX - d - 0.5, from), 11);
    const { s } = r;
    const b = s.ball;
    const k = s.players[11];
    const l = len(d, from);
    const out = Math.min(4.2, Math.max(0.9, l * 0.1));
    r.put(11, HX - (d / l) * out, (from / l) * out);
    k.heading = Math.atan2(b.z - k.z, b.x - k.x);
    Object.assign(b, aimAt(b, HX, y, z, l / v, { x: 0, y: 0, z: 0 }, v), {
      owner: -1, lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0, noTouch: 9, noTouchT: 0.45,
    });
    const seen: Seen = { goal: false, held: false, dive: 0, touch: null };
    for (let t = 0; t < 150 && s.phase === 'play'; t++) {
      const was: PlayerState = { ...k };
      const at = [b.x, b.y, b.z];
      const by = [b.vx * DT, b.vy * DT, b.vz * DT];
      r.run(1);
      if (was.act === Act.GkDive || k.act === Act.GkDive) seen.dive = Math.max(seen.dive, len(k.x - was.x, k.z - was.z) / DT);
      if (seen.touch || b.lastTouch !== 11) continue;
      // The touch may already have changed what he does, so rebuild him as he was when the ball came.
      const diving = was.act === Act.GkDive;
      const h = handsAt({ ...was, x: k.x, z: k.z, actT: was.actT + DT });
      const hands = [h.x, h.y, h.z];
      const gaps = [0, 0.25, 0.5, 0.75, 1].map((part) => {
        const p = at.map((v0, i) => v0 + by[i] * part);
        // The body reaches from the grass up to the shoulders, and the arms begin somewhere along it.
        return diving ? Math.min(...[0.3, 0.6, 0.9, 1.2, 1.5].map((y0) => toLine(p, [k.x, y0, k.z], hands))) : len(p[0] - k.x, p[2] - k.z);
      });
      seen.touch = { diving, gap: Math.min(...gaps), y: at[1] };
      seen.held = b.owner === 11;
    }
    seen.goal = s.phase === 'goal';
    return seen;
  }

  it('hold or push away a shot at the body', () => {
    for (const v of [18, 22, 26]) {
      for (const d of [12, 18, 25]) {
        const all = seeds(24, (seed, i) => face(seed, { d, v, z: ((i % 5) - 2) * 0.15, y: 0.3 + (i % 6) * 0.25 }));
        expect(share(all, (o) => o.touch !== null && !o.goal)).toBeGreaterThan(0.95);
        expect(share(all, (o) => o.held)).toBeGreaterThan(0.6);
      }
    }
  });

  it('save more shots into the corner from 25 m than from 10 m', () => {
    for (const v of [20, 24, 28]) {
      const saved = (d: number): number =>
        share(seeds(40, (seed, i) => face(seed, { d, v, z: i % 2 ? 3.1 : -3.1, y: 0.3 + (i % 6) * 0.25 })), (o) => !o.goal);
      const far = saved(25);
      expect(far).toBeGreaterThan(0.6);
      expect(far).toBeGreaterThan(saved(10) + 0.3);
    }
  });

  describe('over shots from everywhere', () => {
    let all: Seen[] = [];
    beforeAll(() => {
      all = seeds(300, (seed, i) =>
        face(seed, { d: 9 + (i % 9) * 2, from: ((i % 5) - 2) * 4, z: (i % 13) * 0.57 - 3.4, y: 0.2 + (i % 11) * 0.2, v: 16 + (i % 7) * 2 }));
    });

    it('a dive never moves the body faster than a man can jump', () => {
      const dives = all.filter((o) => o.dive > 0);
      expect(dives.length).toBeGreaterThan(50);
      expect(Math.max(...dives.map((o) => o.dive))).toBeLessThan(6.5);
    });

    it('a ball is only saved within reach of the hands or the body', () => {
      const diving = all.flatMap((o) => (o.touch?.diving ? [o.touch] : []));
      const standing = all.flatMap((o) => (o.touch && !o.touch.diving ? [o.touch] : []));
      expect(diving.length).toBeGreaterThan(30);
      expect(standing.length).toBeGreaterThan(30);
      expect(Math.max(...diving.map((o) => o.gap))).toBeLessThan(0.55);
      // On his feet: an arm's length to the side, and as high as he can jump.
      expect(Math.max(...standing.map((o) => o.gap))).toBeLessThan(1);
      expect(Math.max(...standing.map((o) => o.y))).toBeLessThan(3);
      // And some do get past him.
      expect(all.some((o) => o.goal && !o.touch)).toBe(true);
    });
  });
});

describe('replay', () => {
  /** Keys of a busy player: something new every quarter of a second, always the same on the same tick. */
  function keysAt(tick: number, side: number): number {
    let h = Math.imul(Math.floor(tick / 15) + 1, 0x9e3779b1) ^ Math.imul(side + 7, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 13;
    const arrows = [Up, Down, Left, Right, Right | Up, Right | Down, Left | Up, Left | Down];
    const more = [0, Sprint, Sprint, Sprint | Skill, Pass, Shoot, Through, Shield, Long, Skill | ModZ, Skill | ModQ, Shoot | ModZ];
    return arrows[(h >>> 3) & 7] | more[((h >>> 8) & 0xffff) % more.length];
  }
  const tick = (cfg: Rig['cfg'], s: GameState, out?: MatchEvent[]): void => step(cfg, s, [keysAt(s.tick, 0), keysAt(s.tick, 1)], out);
  /** Another match in the same process. It shares the working memory of the engine, which must not matter. */
  const noise = (seed: number): (() => void) => {
    const r = new Rig({ seed, control: ['ai', 'ai'] });
    return () => void r.run(1);
  };

  it('the same seed and keys give the same match after 3000 ticks', () => {
    for (const control of [['human', 'human'], ['human', 'ai']] as const) {
      const match = (seed: number, between?: () => void): string => {
        const cfg = config({ seed, control: [...control] });
        const s = createState(cfg);
        const ev: MatchEvent[] = [];
        for (let t = 0; t < 3000; t++) {
          tick(cfg, s, ev);
          between?.();
        }
        return JSON.stringify([s, ev]);
      };
      const once = match(31);
      expect(match(31, noise(99)) === once).toBe(true);
      expect(match(32) === once).toBe(false);
    }
  });

  describe('a copy goes on the same way', () => {
    /** Let two seconds pass for a match and for its copy, and compare them. */
    function same(r: Rig, seed: number): void {
      const { cfg, s } = r;
      // Over the network it is JSON, and the client copies it into a state it already has.
      const c = createState(cfg);
      copyState(c, cloneState(s));
      const other = noise(seed + 1);
      const ev: MatchEvent[][] = [[], []];
      for (let t = 0; t < 120; t++) {
        tick(cfg, s, ev[0]);
        other();
        tick(cfg, c, ev[1]);
      }
      expect([seed, JSON.stringify([c, ev[1]]) === JSON.stringify([s, ev[0]])]).toEqual([seed, true]);
    }
    const rig = (seed: number, i: number, x: number, z: number): Rig => new Rig({ seed, control: ['human', i % 2 ? 'human' : 'ai'] }).give(9, x, z);

    it('in the middle of a dribble', () => {
      seeds(16, (seed, i) => {
        const r = rig(seed, i, -10, 4).run(40 + i, Right | Sprint);
        const p = r.s.players[9];
        const between = (): boolean => p.touchT > 0.1 && p.touchT < p.touchDur - 0.1 && gapTo(r) > 0.7;
        expect(r.until(between, 120, Right | Sprint)).toBe(true);
        expect(r.s.ball.owner).toBe(9);
        same(r, seed);
      });
    });

    it('in the middle of a skill move', () => {
      const met = new Set<ActCode>();
      seeds(18, (seed, i) => {
        const keys = [Down, Left, Right | Down, Right | Down | ModZ, Right | ModQ, Right][i % 6];
        const r = rig(seed, i, -10, 4).run(60, i % 4 < 2 ? Right : 0).run(1, keys).run(2 + i, keys | Skill);
        const { act } = r.s.players[9];
        expect(isSkill(act)).toBe(true);
        met.add(act);
        same(r, seed);
      });
      expect(met.size).toBeGreaterThan(4);
    });

    it('in the middle of a dive', () => {
      let dives = 0;
      seeds(24, (seed, i) => {
        const r = rig(seed, i, 28 + (i % 6), 0).run(20).tap(Shoot, 24, Right | (i % 4 < 2 ? Down : Up));
        const keeper = r.s.players[11];
        if (!r.until(() => keeper.act === Act.GkDive, 90)) return;
        r.run(i % 9);
        if (keeper.act !== Act.GkDive) return;
        dives++;
        same(r, seed);
      });
      expect(dives).toBeGreaterThan(5);
    });
  });
});
