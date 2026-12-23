import { describe, expect, it } from 'vitest';
import { Act, Key } from '../shared/types.ts';
import type { GameState, MatchEvent } from '../shared/types.ts';
import { GOAL_HALF, HX, HZ } from '../shared/constants.ts';
import { cloneState, copyState, createState, step } from '../shared/engine/index.ts';
import { config, Rig } from './helpers.ts';

const roll = (r: Rig, over: object): Rig => {
  Object.assign(r.s.ball, { owner: -1, target: -1, kickT: 0.5, noTouch: -1, vx: 0, vy: 0, vz: 0, y: 0.11, ...over });
  return r;
};

describe('restarts', () => {
  it('gives a throw-in to the other side', () => {
    const r = roll(new Rig().give(6, 0, 30), { x: 0, z: HZ - 0.3, vz: 12, lastTouch: 6 }).run(10);
    expect(r.s.phase).toBe('throwin');
    expect(r.s.restartSide).toBe(1);
  });

  it('separates corners from goal kicks', () => {
    const c = roll(new Rig().give(6, 0, 0), { x: HX - 0.3, z: 12, vx: 12, lastTouch: 13 }).run(10);
    expect([c.s.phase, c.s.restartSide]).toEqual(['corner', 0]);
    const g = roll(new Rig().give(6, 0, 0), { x: HX - 0.3, z: 12, vx: 12, lastTouch: 6 }).run(10);
    expect([g.s.phase, g.s.restartSide]).toEqual(['goalkick', 1]);
  });

  it('every restart ends by itself when a human does nothing', () => {
    const start: [string, (r: Rig) => void][] = [
      ['throwin', (r) => void roll(r, { x: 5, z: HZ - 0.2, vz: 12, lastTouch: 14 })],
      ['corner', (r) => void roll(r, { x: HX - 0.2, z: 12, vx: 12, lastTouch: 13 })],
      ['goalkick', (r) => void roll(r, { x: -HX + 0.2, z: 12, vx: -12, lastTouch: 14 })],
    ];
    for (const [phase, set] of start) {
      const r = new Rig().give(6, 0, 0);
      set(r);
      expect(r.until((s) => s.phase === phase, 30), phase).toBe(true);
      expect(r.until((s) => s.phase === 'play', 60 * 13), phase).toBe(true);
    }
    expect(new Rig().until((s) => s.phase === 'play', 60 * 10)).toBe(true);
  });

  it('a human can take a corner with A', () => {
    const r = roll(new Rig().give(6, 0, 0), { x: HX - 0.3, z: 12, vx: 12, lastTouch: 13 });
    r.until((s) => s.taker >= 0, 200);
    r.run(60);
    expect(r.s.sides[0].active).toBe(r.s.taker);
    r.tap(Key.Long, 25);
    expect(r.s.phase).toBe('play');
    expect(r.s.ball.kind).toBe('cross');
  });
});

describe('goals', () => {
  it('counts a goal, credits the shooter and hands over the kick-off', () => {
    const r = roll(new Rig().give(9, 40, 0), { x: HX - 0.4, z: 1, vx: 20, lastTouch: 9, shooter: 9 }).put(11, 51, -14).run(6);
    expect(r.s.score).toEqual([1, 0]);
    expect(r.s.goals[0]).toMatchObject({ side: 0, player: 9, own: false });
    expect(r.ev.some((e) => e.type === 'goal')).toBe(true);
    expect(r.until((s) => s.phase === 'kickoff', 60 * 8)).toBe(true);
    expect(r.s.restartSide).toBe(1);
  });

  it('still credits the shooter after a deflection, and records real own goals', () => {
    const d = roll(new Rig().give(9, 40, 0), { x: HX - 0.4, z: 1, vx: 20, lastTouch: 13, shooter: 9, kind: 'touch' }).put(11, 51, -14).run(6);
    expect(d.s.goals[0]).toMatchObject({ side: 0, player: 9, own: false });
    const o = roll(new Rig().give(9, 40, 0), { x: HX - 0.4, z: 1, vx: 20, lastTouch: 13, shooter: -1 }).put(11, 51, -14).run(6);
    expect(o.s.goals[0]).toMatchObject({ side: 0, player: 13, own: true });
  });

  it('bounces back off the post', () => {
    const r = roll(new Rig().give(9, 40, 0), { x: HX - 0.4, z: GOAL_HALF, vx: 20, lastTouch: 9 }).put(11, 51, -14).run(4);
    expect(r.s.phase).toBe('play');
    expect(r.s.ball.vx).toBeLessThan(0);
    expect(r.ev.some((e) => e.type === 'post')).toBe(true);
  });
});

describe('offside', () => {
  const play = (x: number, phase?: 'throwin'): Rig => {
    const r = new Rig().give(6, 10, 0).put(9, x, 3).put(12, 30, 10).put(13, 30, -10);
    if (phase) Object.assign(r.s, { phase, taker: 6, restartSide: 0, spotX: 10, spotZ: 0, phaseT: 3 });
    return r;
  };
  it('is called when the receiver was beyond the line at the kick', () => {
    const r = play(36).tap(Key.Pass, 10, Key.Right);
    expect(r.s.ball.target).toBe(9);
    expect(r.until((s) => s.phase === 'freekick', 300)).toBe(true);
    expect(r.s.restartSide).toBe(1);
    expect(r.s.stats[0].offsides).toBe(1);
  });
  it('is not called for a player who was level or behind the ball', () => {
    const r = play(26).tap(Key.Pass, 10, Key.Right);
    expect(r.until((s) => s.ball.owner === 9, 300)).toBe(true);
    expect(r.s.stats[0].offsides).toBe(0);
  });
});

describe('fouls and cards', () => {
  it('all outcomes occur over many slides, with penalties only for fouls in the box', () => {
    const seen = new Set<string>();
    for (let seed = 0; seed < 240; seed++) {
      const r = new Rig({ seed }).give(9, seed % 2 ? 42 : 10, 0);
      r.s.sides[1].active = 13;
      // From behind and from the front. Nobody wins the ball cleanly through the man.
      const front = seed % 4 > 1;
      r.put(13, r.s.players[9].x + (front ? 2 : -1.7), 0);
      r.run(40, 0, Key.Long | (front ? Key.Left : Key.Right));
      const { phase, spotX } = r.s;
      if (phase === 'penalty') expect(spotX).toBeCloseTo(HX - 11);
      if (phase === 'freekick' || phase === 'penalty') seen.add(phase);
      if (r.s.players[13].yellow) seen.add('yellow');
      if (r.s.players[13].off) seen.add('red');
      if (r.s.stats[1].tackles) seen.add('won');
    }
    expect([...seen].sort()).toEqual(['freekick', 'penalty', 'red', 'won', 'yellow']);
  });

  it('a penalty can be aimed and the keeper can choose a side', () => {
    const r = new Rig().give(9, 42, 0);
    Object.assign(r.s, { phase: 'penalty', phaseT: 0, taker: -1, restartSide: 0, spotX: HX - 11, spotZ: 0 });
    r.s.ball.owner = -1;
    r.run(60 * 4);
    expect(r.s.phase).toBe('penalty');
    for (let i = 0; i < 20; i++) r.run(1, Key.Shoot | Key.Down, Key.Up);
    r.run(1, Key.Down, Key.Up);
    expect(r.s.phase).toBe('play');
    expect(r.s.ball.vz).toBeGreaterThan(0);
    expect(r.s.players[11].act).toBe(Act.GkDive);
    expect(Math.sin(r.s.players[11].actDir)).toBeLessThan(0);
  });
});

describe('determinism', () => {
  const keys = (t: number, k: number): number => {
    let h = Math.imul((t >> 4) + k * 977, 0x9e3779b1);
    h ^= h >>> 13;
    return h & 16383;
  };

  it('a JSON round trip of the state changes nothing', () => {
    const cfg = config();
    let a = createState(cfg);
    let b = createState(cfg);
    for (let t = 0; t < 4000; t++) {
      const inp: [number, number] = [keys(t, 1), keys(t, 2)];
      step(cfg, a, inp);
      if (t % 25 === 0) b = JSON.parse(JSON.stringify(b)) as GameState;
      step(cfg, b, inp);
    }
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    a = cloneState(b);
    copyState(a, b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('collecting events does not change the result, and event ids increase', () => {
    const cfg = config({ control: ['ai', 'ai'] });
    const a = createState(cfg);
    const b = createState(cfg);
    const ev: MatchEvent[] = [];
    for (let t = 0; t < 6000; t++) {
      step(cfg, a, [0, 0], ev);
      step(cfg, b, [0, 0]);
    }
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (let i = 1; i < ev.length; i++) expect(ev[i].id).toBeGreaterThan(ev[i - 1].id);
  });

  it('random key mashing from both sides never breaks a match', () => {
    for (let seed = 0; seed < 4; seed++) {
      const cfg = config({ seed, halfSeconds: 45 });
      const s = createState(cfg);
      while (s.phase !== 'fulltime') {
        step(cfg, s, [keys(s.tick, seed), keys(s.tick, seed + 50)]);
        if (s.tick > 60 * 400) throw new Error(`stuck in ${s.phase}`);
      }
      for (const p of s.players) expect(Number.isFinite(p.x + p.z)).toBe(true);
    }
  });
});
