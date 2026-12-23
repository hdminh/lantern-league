import { describe, expect, it } from 'vitest';
import { Act, Key } from '../shared/types.ts';
import type { Side } from '../shared/types.ts';
import { HX, HZ } from '../shared/constants.ts';
import { TEAMS } from '../shared/teams.ts';
import { createState, step } from '../shared/engine/index.ts';
import { config, Rig } from './helpers.ts';

const { Up, Down, Left, Right, Sprint, Pass, Long, Shoot, ModQ, Tackle, Skill } = Key;

/** A stopped phase before the players are placed. */
function restart(phase: 'penalty' | 'corner' | 'freekick' | 'throwin' | 'goalkick' | 'kickoff', side: Side, x: number, z: number, over = {}): Rig {
  const r = new Rig(over).give(9, 10, 0);
  Object.assign(r.s, { phase, phaseT: 0, taker: -1, restartSide: side, spotX: x, spotZ: z });
  r.s.ball.owner = -1;
  return r;
}

const placed = (r: Rig): Rig => {
  expect(r.until((s) => s.taker >= 0, 300)).toBe(true);
  return r;
};

const loose = (r: Rig, x: number, z: number, more: object = {}): Rig => {
  Object.assign(r.s.ball, { x, z, y: 0.11, vx: 0, vz: 0, owner: -1, target: -1, kickT: 1, kind: 'touch', noTouch: -1, ...more });
  return r;
};

describe('keepers', () => {
  it('cannot hold the ball for more than six seconds', () => {
    const r = new Rig().give(0, -46, 0);
    Object.assign(r.s.players[0], { act: Act.GkHold, actT: 0, actDur: 99 });
    r.run(5.5 * 60);
    expect(r.s.ball.owner).toBe(0);
    r.run(60);
    expect(r.s.ball.owner).not.toBe(0);
  });

  it('are never sent off, and a missing keeper does not take goal kicks', () => {
    let yellows = 0;
    for (let seed = 0; seed < 150; seed++) {
      const r = new Rig({ seed }).give(9, 40, 0).put(11, 38.2, 0);
      r.s.sides[1].active = 11;
      for (let i = 0; i < 4; i++) {
        r.give(9, 40, 0).put(11, 38.2, 0);
        r.s.sides[1].active = 11;
        r.run(40, 0, Long | Right);
      }
      yellows = Math.max(yellows, r.s.players[11].yellow);
      expect(r.s.players[11].off).toBe(false);
    }
    expect(yellows).toBe(1);

    const g = restart('goalkick', 0, -47, 5);
    g.s.players[0].off = true;
    expect(placed(g).s.taker).toBeGreaterThan(0);
  });

  it('a chosen side at a penalty is no worse than no choice', () => {
    const conceded = (hold: number): number => {
      let goals = 0;
      for (let seed = 0; seed < 160; seed++) {
        const r = restart('penalty', 1, -(HX - 11), 0, { seed: seed * 31 + 7, control: ['human', 'ai'] });
        r.until((s) => s.phase === 'play', 900, hold);
        goals += r.until((s) => s.phase === 'goal', 90, hold) ? 1 : 0;
      }
      return goals / 160;
    };
    const none = conceded(0);
    const up = conceded(Up);
    expect(up).toBeLessThan(none + 0.06);
    expect(none).toBeLessThan(0.92);
    expect(up).toBeGreaterThan(0.4);
  });
});

describe('keys around a change of possession', () => {
  it('D pressed while the opponent passes means press, not a first-time kick', () => {
    const r = new Rig().give(17, 10, 0).put(6, 2, 0).put(19, -12, 0);
    r.s.sides[0].active = 6;
    r.tap(Pass, 8, Left, 1);
    expect(r.s.ball.target).toBe(19);
    r.s.sides[0].active = 6;
    expect(r.until((s) => s.ball.owner === 6, 90, Shoot)).toBe(true);
    r.run(30, Shoot).run(30, 0);
    expect(r.s.ball.owner).toBe(6);
  });

  it('a pass right after winning a loose ball with Space is played', () => {
    for (const wait of [1, 5, 10, 15]) {
      const r = loose(new Rig().give(17, 30, 0).put(6, 0, 0).put(8, 14, 0), 0.9, 0, { lastTouch: 17 });
      r.s.players[6].heading = 0;
      r.s.sides[0].active = 6;
      r.run(1, Tackle);
      expect(r.until((s) => s.ball.owner === 6, 30, Tackle)).toBe(true);
      r.run(wait).tap(Pass, 4, Right);
      expect(r.s.ball.target).toBe(8);
    }
  });

  it('E held through a stoppage still sprints afterwards', () => {
    const r = new Rig().give(9, 0, HZ - 1).run(30, Right | Sprint);
    loose(r, r.s.players[9].x, HZ - 0.1, { vz: 14, lastTouch: 9 });
    expect(r.until((s) => s.phase === 'throwin', 30, Sprint)).toBe(true);
    expect(r.until((s) => s.phase === 'play', 900, Sprint)).toBe(true);
    r.run(5, Sprint);
    expect(r.s.sides[0].latch & Sprint).toBe(0);
  });
});

describe('restarts', () => {
  const spots = [['corner', -HX + 0.4, HZ - 0.4], ['freekick', -10, 5], ['throwin', -10, HZ], ['goalkick', 47, 5]] as const;

  it('S and Shift+arrows switch while the opponent restarts, and S gives the marked player', () => {
    for (const [phase, x, z] of spots) {
      const r = placed(restart(phase, 1, x, z));
      r.run(3);
      const next = r.s.sides[0].next;
      const was = r.s.sides[0].active;
      r.run(1, Pass);
      expect([phase, r.s.sides[0].active]).toEqual([phase, next]);
      expect(next).not.toBe(was);
      r.run(2);
      const all = [Up, Down, Left, Right].map((d) => {
        const c = r.clone();
        const before = c.s.sides[0].active;
        return c.run(2, Skill | d).s.sides[0].active !== before;
      });
      expect(all).toContain(true);
    }
  });

  it('a kick pressed before the taker is ready is played as soon as he is', () => {
    const cases = [['penalty', HX - 11, 0, Shoot], ['kickoff', 0, 0, Pass], ['corner', HX - 0.4, HZ - 0.4, Long], ['throwin', 0, HZ, Pass]] as const;
    for (const [phase, x, z, key] of cases) {
      const r = placed(restart(phase, 0, x, z)).tap(key, 6);
      // The thrower comes from 35 m away here, so he needs most of this time to walk.
      expect([phase, r.until((s) => s.phase === 'play', 220)]).toEqual([phase, true]);
    }
  });

  it('defenders keep two metres from a throw-in', () => {
    const r = placed(restart('throwin', 1, 0, HZ));
    r.s.sides[0].active = 6;
    r.put(6, 0, HZ - 8);
    r.run(150, Down);
    const { x, z } = r.s.players[6];
    expect(Math.hypot(x, z - HZ)).toBeGreaterThan(2);
    expect(Math.hypot(x, z - HZ)).toBeLessThan(4);
  });
});

describe('offside after a rebound', () => {
  const flag = { offside: 1 << 9, lastTouch: 6 };
  it('is called when the flagged player wins the ball with a tackle', () => {
    for (const key of [Tackle, Long]) {
      const r = loose(new Rig().give(6, 10, 0).put(9, 40, 0), 40.9, 0, flag);
      r.s.players[9].heading = 0;
      Object.assign(r.s.sides[0], { active: 9, attacking: false });
      expect(r.until((s) => s.phase === 'freekick', 30, key)).toBe(true);
      expect(r.s.stats[0].offsides).toBe(1);
    }
  });

  it('survives the post', () => {
    const r = loose(new Rig().give(6, 10, 0).put(11, 51, -14), HX - 0.4, 3.66, { ...flag, vx: 20, shooter: 6, kind: 'shot' });
    r.run(3);
    expect(r.s.ball.vx).toBeLessThan(0);
    expect(r.s.ball.offside & (1 << 9)).not.toBe(0);
  });
});

describe('goals and time', () => {
  it('a ball over the line is a goal and never a save as well', () => {
    for (let i = 0; i < 400; i++) {
      const r = loose(new Rig({ seed: i }).give(9, 40, 0).put(11, 51.2 + (i % 7) * 0.2, (i % 5) * 0.4 - 0.8), 44, 0.8, { vx: 26, vz: (i % 9) * 0.2 - 0.8, vy: 2, lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0.2 });
      for (let t = 0; t < 60 && r.s.phase === 'play'; t++) {
        r.ev.length = 0;
        r.run(1);
        const types = r.ev.map((e) => e.type);
        if (types.includes('goal')) expect(types).not.toContain('save');
      }
      for (const g of r.s.goals) expect(g.own).toBe(false);
    }
  });

  it('a shot on its way is decided before the whistle', () => {
    const r = loose(new Rig().give(9, 34, 0).put(11, 51, -20), 37, 0, { vx: 24, vy: 2, lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0 });
    Object.assign(r.s, { clock: 240 + 3 + 7.9, added: 3 });
    expect(r.until((s) => s.phase !== 'play', 120)).toBe(true);
    expect(r.s.phase).toBe('goal');
    expect(r.s.goals[0]).toMatchObject({ minute: 45, added: 3 });
  });
});

describe('ratings', () => {
  it('a sprinting attacker brought down as the last man can earn a red card', () => {
    let reds = 0;
    let fouls = 0;
    for (let seed = 0; seed < 400; seed++) {
      const r = new Rig({ seed }).give(9, 22, 0);
      for (const p of r.s.players) if (p.side === 1 && p.slot > 0) p.x = -10;
      r.put(13, 20.8, 1);
      r.s.players[9].vx = 6;
      r.s.players[13].vx = 8;
      r.s.sides[1].active = 13;
      r.run(30, Right | Sprint, Long | Right);
      fouls += r.s.stats[1].fouls;
      reds += r.s.stats[1].reds;
    }
    expect(fouls).toBeGreaterThan(30);
    expect(reds / fouls).toBeGreaterThan(0.25);
  });

  it('better passers complete clearly more passes', () => {
    const kept = (passing: number): number => {
      const p = TEAMS[0].players[6];
      const old = p.ratings.passing;
      p.ratings.passing = passing;
      let got = 0;
      for (let seed = 0; seed < 300; seed++) {
        const r = new Rig({ seed }).give(6, 0, 0).put(8, 24, 0).put(18, 23, 2.6);
        r.tap(Pass, 20, Right);
        got += r.until((s) => s.ball.owner >= 0, 240) && r.s.ball.owner === 8 ? 1 : 0;
      }
      p.ratings.passing = old;
      return got / 300;
    };
    expect(kept(92)).toBeGreaterThan(kept(48) + 0.1);
  });

  it('a chip flies further the longer it is charged', () => {
    const far = (ticks: number): number => {
      const r = new Rig().give(9, 30, 0).tap(Shoot, ticks, ModQ | Right);
      expect(r.s.ball.kind).toBe('chip');
      return Math.hypot(r.s.ball.vx, r.s.ball.vz);
    };
    expect(far(50)).toBeGreaterThan(far(25));
    expect(far(25)).toBeGreaterThan(far(3));
  });

  it('pass accuracy never exceeds 100 percent', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const cfg = config({ seed, control: ['ai', 'ai'], halfSeconds: 120 });
      const s = createState(cfg);
      while (s.phase !== 'fulltime') step(cfg, s, [0, 0]);
      for (const t of s.stats) expect(t.passesDone).toBeLessThanOrEqual(t.passes);
    }
  });
});
