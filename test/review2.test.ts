import { describe, expect, it } from 'vitest';
import { Act, Key } from '../shared/types.ts';
import type { Side } from '../shared/types.ts';
import { HX, HZ } from '../shared/constants.ts';
import { createState, step } from '../shared/engine/index.ts';
import { config, Rig } from './helpers.ts';

const { Up, Down, Left, Right, Sprint, Pass, Long, Shoot, Tackle } = Key;
type Stopped = 'penalty' | 'corner' | 'freekick' | 'throwin' | 'goalkick' | 'kickoff';

/** A stopped phase before the players are placed. */
function restart(phase: Stopped, side: Side, x: number, z: number, over = {}): Rig {
  const r = new Rig(over).give(9, 10, 0);
  Object.assign(r.s, { phase, phaseT: 0, taker: -1, restartSide: side, spotX: x, spotZ: z });
  r.s.ball.owner = -1;
  return r;
}

const loose = (r: Rig, x: number, z: number, more: object = {}): Rig => {
  Object.assign(r.s.ball, { x, z, y: 0.11, vx: 0, vz: 0, owner: -1, target: -1, kickT: 1, kind: 'touch', noTouch: -1, ...more });
  return r;
};

describe('throw-ins', () => {
  it('stay in play when the taker comes from behind the line', () => {
    for (const human of [true, false]) {
      for (let x = -40; x <= 40; x += 8) {
        const r = restart('throwin', 0, x, HZ, { control: human ? ['human', 'human'] : ['ai', 'human'], seed: x + 99 }).put(6, x, HZ + 2);
        expect(r.until((s) => s.taker >= 0, 90)).toBe(true);
        if (human) r.tap(Pass, 5, Up);
        expect(r.until((s) => s.phase === 'play', 300)).toBe(true);
        r.run(2);
        expect(r.s.phase).toBe('play');
      }
    }
  });

  it('let the player who ran the ball out walk back onto the pitch', () => {
    for (const keys of [Up, 0]) {
      const r = new Rig({ control: ['human', 'ai'] }).give(6, 0, 29);
      expect(r.until((s) => s.phase === 'throwin', 200, Down | Sprint)).toBe(true);
      expect(r.until((s) => s.taker >= 0, 90, keys)).toBe(true);
      r.run(75, keys);
      expect(Math.abs(r.s.players[6].z)).toBeLessThan(HZ);
      expect(Math.hypot(r.s.players[6].x - r.s.spotX, r.s.players[6].z - r.s.spotZ)).toBeGreaterThan(1.9);
    }
  });

  it('have a taker who arrives without a jump and lowers his arms at the whistle', () => {
    const r = restart('throwin', 0, 0, HZ);
    for (const p of r.s.players) if (p.side === 0 && p.slot > 0) Object.assign(p, { x: -14 - p.slot, z: 16 });
    r.until((s) => s.taker >= 0, 90);
    let far = 0;
    for (let i = 0; i < 200; i++) {
      const p = r.s.players[r.s.taker];
      const { x, z } = p;
      r.run(1);
      far = Math.max(far, Math.hypot(p.x - x, p.z - z));
    }
    expect(far).toBeLessThan(0.25);
    expect(r.s.players[r.s.taker].act).toBe(Act.ThrowHold);
    Object.assign(r.s, { clock: 260, added: 3 });
    r.run(3);
    expect(r.s.phase).toBe('halftime');
    expect(r.s.players.some((p) => p.act === Act.ThrowHold)).toBe(false);
  });
});

describe('throw-in positions', () => {
  it('the taker stops on the spot, so a key pressed then is played at once', () => {
    for (let gap = 8; gap <= 32; gap += 4) {
      const r = restart('throwin', 0, 0, HZ);
      for (const p of r.s.players) if (p.side === 0 && p.slot > 0) Object.assign(p, { x: -Math.sqrt(gap * gap - 49) - p.slot * 0.01, z: HZ - 7 });
      expect(r.until((s) => s.taker >= 0 && s.players[s.taker].act === Act.ThrowHold, 400)).toBe(true);
      r.run(20).tap(Pass, 6, Up);
      expect([gap, r.until((s) => s.phase === 'play', 4)]).toEqual([gap, true]);
    }
  });

  it('beside the corner flag a defender steps back onto the pitch', () => {
    for (const keys of [0, Up]) {
      const r = new Rig().give(6, 48, 31);
      expect(r.until((s) => s.phase === 'throwin', 200, Down | Right | Sprint)).toBe(true);
      expect(r.until((s) => s.taker >= 0, 90, keys)).toBe(true);
      r.run(90, keys);
      expect(Math.abs(r.s.players[6].x)).toBeLessThan(HX);
      expect(Math.abs(r.s.players[6].z)).toBeLessThan(HZ);
    }
  });
});

describe('keys', () => {
  it('a charging kick is dropped, not played, when the page loses the keyboard', () => {
    for (const key of [Pass, Shoot, Long]) {
      const r = new Rig().give(9, 20, 0).run(12, key).run(1, Key.Cancel).run(20);
      expect(r.s.ball.owner).toBe(9);
      expect(r.s.sides[0].chargeKey).toBe(0);
      expect(r.tap(key, 5).s.ball.owner).not.toBe(9);
    }
  });

  it('D towards the own goal clears the ball forward', () => {
    for (let seed = 0; seed < 40; seed++) {
      const r = new Rig({ seed }).give(6, -20, 0).run(10, Left).tap(Shoot, 8, Left);
      expect(r.s.ball.kind).toBe('clear');
      expect(r.s.ball.vx).toBeGreaterThan(0);
      const w = new Rig({ seed }).give(6, -20, 0).run(10, Left).tap(Shoot, 8, Left | Up);
      expect(w.s.ball.vz).toBeLessThan(0);
      expect(w.s.ball.vx).toBeGreaterThan(0);
    }
  });

  it('D held in defence still presses after a brief touch by the own side', () => {
    const r = new Rig().give(20, 0, 0).put(6, -7, 0);
    r.s.sides[0].active = 6;
    r.run(10, Shoot);
    r.s.ball.owner = 6;
    r.run(3, Shoot);
    r.s.ball.owner = 20;
    r.s.sides[0].active = 6;
    const gap = (): number => Math.hypot(r.s.players[6].x - r.s.players[20].x, r.s.players[6].z - r.s.players[20].z);
    const before = gap();
    r.run(40, Shoot);
    expect(gap()).toBeLessThan(before - 1.5);
  });

  it('W held to pass does not send the keeper out when the ball is lost', () => {
    const r = new Rig().give(6, 0, 0).run(10, Key.Through);
    r.s.ball.owner = 17;
    r.run(2, Key.Through);
    expect(r.s.sides[0].latch & Key.Through).not.toBe(0);
  });

  it('a restart played by the time limit does not kick or steer again', () => {
    for (const [phase, x, z] of [['kickoff', 0, 0], ['freekick', -20, 5], ['throwin', 0, HZ], ['goalkick', -47, 5]] as const) {
      const r = restart(phase, 0, x, z);
      r.until((s) => s.taker >= 0, 200);
      expect(r.until((s) => s.phase === 'play', 700, Pass | Left)).toBe(true);
      const m = r.s.sides[0];
      expect(m.latch & (Pass | Left)).toBe(Pass | Left);
      r.run(10, Pass | Left).run(1);
      expect([phase, m.buffer.key]).toEqual([phase, 0]);
    }
  });

  it('a first-time pass is forgotten once the opponent had the ball', () => {
    const r = new Rig().give(6, 0, 0).put(9, 20, 0).put(17, 10, 0);
    Object.assign(r.s.sides[0].buffer, { key: Pass, charge: 0.2, mods: 0, dir: Right, t: 0.8 });
    loose(r, 9.2, 0, { vx: 6, target: 9, lastTouch: 6, kind: 'pass', kickT: 0.5 });
    expect(r.until((s) => s.ball.owner === 17, 60)).toBe(true);
    expect(r.s.sides[0].buffer.key).toBe(0);
  });

  it('a kick pressed between the whistle and the placing is kept, but not one from open play', () => {
    const cases = [['penalty', HX - 11, 0, Shoot], ['corner', HX - 0.4, HZ - 0.4, Long], ['freekick', 10, 5, Pass], ['goalkick', -47, 5, Long]] as const;
    for (const [phase, x, z, key] of cases) {
      const kept = restart(phase, 0, x, z).run(40).tap(key, 6);
      expect(kept.s.taker).toBe(-1);
      expect([phase, kept.until((s) => s.phase === 'play', 240)]).toEqual([phase, true]);
      const late = restart(phase, 0, x, z).run(5).tap(key, 6);
      expect([phase, late.until((s) => s.phase === 'play', 240)]).toEqual([phase, false]);
    }
  });

  it('a high ball that arrives while the kick key is down is headed once, by that key', () => {
    let headed = 0;
    for (let seed = 0; seed < 30; seed++) {
      const r = new Rig({ seed }).give(6, -10, 0).put(9, 24, 2).put(13, 27, 3).tap(Long, 25, Right);
      const before = r.ev.filter((e) => e.type === 'kick' && e.side === 0).length;
      r.until((s) => s.ball.owner >= 0 || s.ball.lastTouch === 9, 200, Pass | Right);
      if (r.s.ball.owner >= 0 || r.s.ball.lastTouch !== 9) continue;
      headed++;
      expect(r.s.sides[0].chargeKey).toBe(0);
      r.run(10, Pass | Right).run(5);
      expect(r.s.sides[0].buffer.key).toBe(0);
      expect(r.ev.filter((e) => e.type === 'kick' && e.side === 0).length).toBe(before + 1);
    }
    expect(headed).toBeGreaterThan(3);
  });
});

describe('rules', () => {
  it('no shot is cut off by the whistle, also from outside the last 24 metres', () => {
    for (const x of [14, 18, 22]) {
      const r = new Rig().give(9, x, 0).put(11, 51, -20);
      Object.assign(r.s, { clock: 240 + 3 - 26 / 60 - 0.1, added: 3 });
      r.run(26, Shoot | Right).run(1);
      expect(r.s.ball.shooter).toBe(9);
      const { x: bx } = r.s.ball;
      expect(bx).toBeLessThan(HX - 24);
      expect(r.until((s) => s.phase !== 'play', 400)).toBe(true);
      expect(['goal', 'goalkick', 'corner', 'halftime']).toContain(r.s.phase);
      if (r.s.phase === 'halftime') expect(Math.abs(r.s.ball.x)).toBeGreaterThan(HX - 12);
    }
  });

  it('a defender who plays a parried ball ends the offside', () => {
    const r = new Rig().give(6, 20, 0).put(9, 48, 8).put(13, 40, 0);
    r.s.players[13].heading = 0;
    r.s.sides[1].active = 13;
    loose(r, 40.9, 0, { offside: 1 << 9, lastTouch: 11 });
    r.until((s) => s.ball.lastTouch === 13, 40, 0, Long | Right);
    expect(r.s.ball.lastTouch).toBe(13);
    expect(r.s.ball.offside).toBe(0);
  });

  it('a tackle on the line does not turn a goal into an own goal', () => {
    let goals = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = new Rig({ seed }).give(9, 40, 0).put(11, 51, -20).put(13, HX, 1.6 + (seed % 5) * 0.2);
      r.s.sides[1].active = 13;
      loose(r, 46, 1.6 + (seed % 7) * 0.2, { vx: 25, lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0.2 });
      for (let i = 0; i < 40 && r.s.phase === 'play'; i++) r.run(1, 0, i > 6 + (seed % 9) ? Tackle : 0);
      for (const g of r.s.goals) {
        goals++;
        expect(g.own).toBe(false);
      }
    }
    expect(goals).toBeGreaterThan(20);
  });

  it('a last man who fouls from the front can be sent off', () => {
    let reds = 0;
    let fouls = 0;
    for (let seed = 0; seed < 400; seed++) {
      const r = new Rig({ seed }).give(9, 22, 0);
      for (const p of r.s.players) if (p.side === 1 && p.slot > 0) p.x = -10;
      r.put(13, 25, 2.6);
      r.s.sides[1].active = 13;
      r.run(40, Right | Sprint, Long | Up);
      fouls += r.s.stats[1].fouls;
      reds += r.s.stats[1].reds;
    }
    expect(fouls).toBeGreaterThan(15);
    expect(reds / fouls).toBeGreaterThan(0.2);
  });

  it('the ball falls to the ground after the final whistle', () => {
    const r = loose(new Rig().give(9, 0, 0), 0, 0, { y: 3, vx: 6 });
    Object.assign(r.s, { phase: 'fulltime', phaseT: 0 });
    r.run(180);
    expect(r.s.ball.y).toBeLessThan(0.3);
  });

  it('a defender behind his goal line cannot turn a shot into an own goal', () => {
    let goals = 0;
    for (let seed = 0; seed < 300; seed++) {
      const r = new Rig({ seed }).give(9, 40, 0).put(11, 51, -20).put(13, HX + 0.4 + (seed % 5) * 0.2, 0);
      loose(r, 50, (seed % 5) * 0.2, { vx: 8 + (seed % 6), lastTouch: 9, shooter: 9, kind: 'shot', kickT: 0.4 });
      r.until((s) => s.phase !== 'play', 60);
      for (const g of r.s.goals) {
        goals++;
        expect(g).toMatchObject({ own: false, player: 9 });
      }
    }
    expect(goals).toBeGreaterThan(20);
  });

  it('there are never more shots on target than shots', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const cfg = config({ seed: seed * 977, control: ['ai', 'ai'], difficulty: (seed % 3) as 0 | 1 | 2, halfSeconds: 60 });
      const s = createState(cfg);
      while (s.phase !== 'fulltime') {
        step(cfg, s, [0, 0]);
        for (const t of s.stats) expect(t.onTarget).toBeLessThanOrEqual(t.shots);
      }
    }
  });

  it('a soft shot or free kick from far away still arrives at goal height', () => {
    for (const phase of ['play', 'freekick'] as const) {
      let high = 0;
      for (let seed = 0; seed < 40; seed++) {
        const r = new Rig({ seed }).give(9, HX - 28, 0);
        // Nobody may touch the ball on the way.
        for (const p of r.s.players) if (p.id !== 9) p.z = -33;
        if (phase === 'freekick') {
          Object.assign(r.s, { phase, phaseT: 2, taker: 9, restartSide: 0, spotX: HX - 28, spotZ: 0 });
          r.s.ball.owner = -1;
        }
        r.tap(Shoot, 8, Up);
        let y = 0;
        for (let i = 0; i < 180 && r.s.phase !== 'goal' && r.s.ball.x < HX - 1; i++) y = r.run(1).s.ball.y;
        if (y > 0.6) high++;
      }
      expect([phase, high >= 20]).toEqual([phase, true]);
    }
  });

  it('a point-blank shot does not fly into the sky', () => {
    for (let seed = 0; seed < 30; seed++) {
      const r = new Rig({ seed }).give(9, 51, -2.5).tap(Shoot, 50, Up);
      let top = 0;
      for (let i = 0; i < 90; i++) top = Math.max(top, r.run(1).s.ball.y);
      expect(top).toBeLessThan(9);
    }
  });

  it('every completed pass is counted once', () => {
    for (const seed of [219, 30418, 7]) {
      const cfg = config({ seed, control: ['ai', 'ai'], halfSeconds: 90 });
      const s = createState(cfg);
      while (s.phase !== 'fulltime') {
        const was = s.stats.map((t) => t.passesDone);
        step(cfg, s, [0, 0]);
        s.stats.forEach((t, i) => expect(t.passesDone - was[i]).toBeLessThan(2));
      }
    }
  });
});
