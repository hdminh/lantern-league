import { describe, expect, it } from 'vitest';
import { Act, Key } from '../shared/types.ts';
import type { GameState } from '../shared/types.ts';
import { DT, HX } from '../shared/constants.ts';
import { ctx } from '../shared/engine/ctx.ts';
import { startRestart, takerReady } from '../shared/engine/rules.ts';
import { Rig } from './helpers.ts';

const { Down, Right, Sprint, Pass, Through, Shoot, ModQ, Skill } = Key;
const len = Math.hypot;
const seeds = <T>(n: number, f: (seed: number, i: number) => T): T[] => Array.from({ length: n }, (_, i) => f((i + 1) * 7919, i));
const share = <T>(l: T[], is: (v: T) => boolean): number => l.filter(is).length / l.length;

/** Only these players are on the pitch. */
function only(r: Rig, ...ids: number[]): Rig {
  for (const p of r.s.players) p.off = !ids.includes(p.id);
  return r;
}

function loose(r: Rig, over: Partial<GameState['ball']>): void {
  Object.assign(r.s.ball, { owner: -1, target: -1, kind: 'touch', kickT: 9, noTouch: -1, noTouchT: 0, wx: 0, wy: 0, wz: 0, vy: 0, ...over });
}

describe('the keeper', () => {
  it('takes the ball off an attacker who walks straight at him', () => {
    const goals = seeds(40, (seed) => {
      const r = new Rig({ seed, control: ['human', 'ai'], difficulty: 2 }).give(9, HX - 22, 0);
      r.until((s) => s.phase !== 'play' || s.ball.owner >= 11, 400, Right | Sprint);
      return r.s.phase === 'goal';
    });
    expect(share(goals, Boolean)).toBeLessThan(0.3);
  });

  it('lies still for a moment after a dive that ends with the ball in his hands', () => {
    const r = only(new Rig().give(11, 50, 0), 11, 9).put(9, 0, 0);
    const p = r.s.players[11];
    Object.assign(p, { act: Act.GkHold, actT: 0, actDur: 99, actPow: 1, vz: 3 });
    const { z } = p;
    r.run(6, 0, Pass).run(48);
    expect(p.act).toBe(Act.GkHold);
    expect(Math.abs(p.z - z)).toBeLessThan(0.9);
    // The kick that was asked for in the meantime comes as soon as he is up.
    expect(r.until((s) => s.ball.owner !== 11, 30)).toBe(true);
  });

  it('dives for a penalty at the height of the ball', () => {
    /** Height of the dives to the right side, per time D was held. */
    const heights = (hold: number): number[] =>
      seeds(24, (seed) => {
        const r = new Rig({ seed, control: ['human', 'ai'] }).run(30);
        ctx.cfg = r.cfg;
        ctx.s = r.s;
        ctx.out = undefined;
        startRestart('penalty', 0, HX - 11, 0);
        for (let i = 0; i < 400; i++) {
          ctx.cfg = r.cfg;
          ctx.s = r.s;
          if (r.s.taker >= 0 && takerReady()) break;
          r.run(1);
        }
        r.tap(Shoot, hold, Down).run(2);
        const k = r.s.players[11];
        return k.act === Act.GkDive ? k.actPow : NaN;
      }).filter((y) => !Number.isNaN(y));
    const low = heights(6);
    const high = heights(36);
    expect(low.length).toBeGreaterThan(8);
    const mean = (l: number[]): number => l.reduce((a, b) => a + b, 0) / l.length;
    expect(mean(high) - mean(low)).toBeGreaterThan(0.3);
  });
});

describe('shots', () => {
  it('one that slips through the first touch of a defender stays the goal of the shooter', () => {
    const own = seeds(200, (seed, i) => {
      const r = only(new Rig({ seed }).give(9, 20, 0), 9, 13).put(13, HX - 1.4 + (i % 4) * 0.3, 0.2);
      loose(r, { x: HX - 7, y: 0.11, z: 0, vx: 15 + (i % 3) * 2, vz: 0, lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0.3 });
      r.until((s) => s.phase !== 'play', 60);
      return r.s.goals.map((g) => [g.own, g.player]);
    }).flat();
    expect(own.length).toBeGreaterThan(2);
    for (const g of own) expect(g).toEqual([false, 9]);
  });
});

describe('passes', () => {
  it('a header to a far team-mate is never faster than a head can make it', () => {
    for (const far of [12, 20, 32, 45]) {
      const r = only(new Rig().give(9, -20, 0), 9, 8).put(8, -20 + far, 0);
      loose(r, { x: -20.4, y: 1.9, z: 0, vx: 1, vy: 0, vz: 0, target: 9, lastTouch: 8, kind: 'long', kickT: 1 });
      Object.assign(r.s.sides[0].buffer, { key: Pass, charge: 0.9, mods: 0, dir: Right, t: 0.5 });
      expect(r.until((s) => s.ball.kind === 'header', 20, Right)).toBe(true);
      expect(len(r.s.ball.vx, r.s.ball.vz)).toBeLessThan(23);
    }
  });

  it('W does not play a ball into the feet of a man who stands in the lane', () => {
    // The runner is marked by a line of defenders between him and the passer. Another mate is free.
    const lost = seeds(30, (seed, i) => {
      const r = only(new Rig({ seed }).give(6, -10, 0), 6, 9, 8, 13, 14, 15).put(9, 12, 2).put(8, -2, 9);
      r.put(13, 0, 1).put(14, 4, 2).put(15, 9, 2);
      r.tap(Through, 6 + (i % 12), Right);
      r.until((s) => s.ball.owner >= 0 || s.phase !== 'play', 180);
      return r.s.ball.owner >= 11;
    });
    expect(share(lost, Boolean)).toBeLessThan(0.4);
  });

  it('a runner takes a through ball in his stride', () => {
    const v = seeds(24, (seed) => {
      // The two defenders far out only keep him onside.
      const r = only(new Rig({ seed }).give(6, -10, 0), 6, 9, 11, 13).put(9, 0, 3).put(13, 22, -28);
      Object.assign(r.s.players[9], { vx: 6, heading: 0 });
      r.tap(Through, 14, Right);
      r.until((s) => s.ball.owner === 9, 240);
      return r.s.ball.owner === 9 ? r.s.players[9].vx : 0;
    }).sort((a, b) => a - b);
    expect(v[12]).toBeGreaterThan(4.5);
  });
});

describe('asked for while the ball rolls ahead', () => {
  /** At a sprint, with the ball out of reach of the foot. */
  function ahead(seed: number): Rig {
    const r = only(new Rig({ seed }).give(9, -20, 0), 9);
    r.run(50, Right | Sprint);
    r.until((s) => len(s.ball.x - s.players[9].x, s.ball.z - s.players[9].z) > 1.12, 90, Right | Sprint);
    return r;
  }

  it('a skill move starts at the next touch', () => {
    const acts = seeds(20, (seed) => {
      const r = ahead(seed).run(2, Right | Down | Sprint | Skill);
      return r.until((s) => s.players[9].act === Act.SkillStep, 45, Right | Down | Sprint);
    });
    expect(share(acts, Boolean)).toBeGreaterThan(0.9);
  });

  it('a fake shot too, and it does not become a shot', () => {
    const acts = seeds(20, (seed) => {
      const r = ahead(seed).run(8, Right | Sprint | Shoot).run(3, Right | Sprint | Shoot | Pass);
      const done = r.until((s) => s.players[9].act === Act.SkillFake, 45, Right | Sprint);
      return done && r.s.stats[0].shots === 0;
    });
    expect(share(acts, Boolean)).toBeGreaterThan(0.9);
  });

  it('D still down from the chase does not turn S into a fake shot', () => {
    const r = only(new Rig().give(9, 0, 0), 9, 8).put(8, 12, 0).put(9, -4, 0);
    loose(r, { x: 0, y: 0.11, z: 0, lastTouch: 13, vx: 0, vz: 0 });
    r.s.sides[0].attacking = false;
    expect(r.until((s) => s.ball.owner === 9, 150, Shoot)).toBe(true);
    r.run(20, Shoot).run(6, Shoot | Pass | Right).run(4, Shoot | Right);
    expect(r.s.players[9].act).not.toBe(Act.SkillFake);
    expect(r.s.stats[0].passes).toBe(1);
  });
});

describe('past a man', () => {
  const MAN = 13;
  /** Share of tries after which the ball is still his and he is past the man. */
  const beaten = (keys: number, d: number, side: number): number =>
    share(seeds(40, (seed, i) => {
      const r = only(new Rig({ seed, control: ['human', 'ai'] }).give(9, -20, 0), 9, MAN).run(50 + (i % 20), Right | Sprint);
      const p = r.s.players[9];
      r.put(MAN, p.x + d, p.z + side).run(6, keys).run(90, Right | Sprint);
      return p.x > r.s.players[MAN].x && (r.s.ball.owner === 9 || (r.s.ball.owner < 0 && r.s.ball.lastTouch === 9));
    }), Boolean);

  it('knocking it past works with room and seldom right in front of him', () => {
    const keys = Right | Sprint | Skill;
    expect(beaten(keys, 3, 2.2)).toBeGreaterThan(0.85);
    expect(beaten(keys, 1.2, 0)).toBeLessThan(0.5);
  });

  it('a rainbow flick goes over a man close by', () => {
    expect(beaten(Right | Sprint | Skill | ModQ, 1.8, 0)).toBeGreaterThan(0.45);
  });
});

it('control does not jump to another man and straight back', () => {
  const cfg = { control: ['human', 'ai'] as ['human', 'ai'] };
  let back = 0;
  for (const seed of [311, 977]) {
    const r = new Rig({ ...cfg, seed, halfSeconds: 120 });
    let last = { from: -1, to: -1, tick: -999 };
    while (r.s.phase !== 'fulltime') {
      const was = r.s.sides[0].active;
      r.run(1);
      const { active } = r.s.sides[0];
      if (active === was) continue;
      // Our own ball always takes control along.
      const ours = r.s.ball.owner >= 0 && r.s.ball.owner < 11;
      if (!ours && r.s.phase === 'play' && active === last.from && r.s.tick - last.tick < 0.7 / DT) back++;
      last = { from: was, to: active, tick: r.s.tick };
    }
  }
  expect(back).toBeLessThan(6);
});
