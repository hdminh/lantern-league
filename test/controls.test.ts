import { describe, expect, it } from 'vitest';
import { Act, Key } from '../shared/types.ts';
import { HX } from '../shared/constants.ts';
import { Rig } from './helpers.ts';

const { Up, Down, Left, Right, Sprint, Pass, Long, Through, Shoot, Shield, ModQ, ModZ, Tackle, Skill } = Key;

describe('with the ball', () => {
  it('moves with the arrows and faster with E', () => {
    const jog = new Rig().give(6, -10, 0).run(90, Right);
    const fast = new Rig().give(6, -10, 0).run(90, Right | Sprint);
    expect(jog.s.players[6].x).toBeGreaterThan(-7);
    expect(fast.s.players[6].x - jog.s.players[6].x).toBeGreaterThan(0.8);
    expect(new Rig().give(6, 0, 0).run(40, Up).s.players[6].z).toBeLessThan(-1);
    expect(new Rig().give(6, 0, 0).run(40, Down).s.players[6].z).toBeGreaterThan(1);
    expect(new Rig().give(6, 0, 0).run(40, Left).s.players[6].x).toBeLessThan(-1);
  });

  it('S passes to the aimed team-mate and control follows the ball', () => {
    const r = new Rig().give(6, 0, 0).put(8, 14, 0).put(7, 0, 14);
    r.tap(Pass, 8, Right);
    expect(r.s.ball.kind).toBe('pass');
    expect(r.s.ball.target).toBe(8);
    expect(r.s.sides[0].active).toBe(8);
    expect(r.until((s) => s.ball.owner === 8, 240)).toBe(true);

    const d = new Rig().give(6, 0, 0).put(8, 14, 0).put(7, 0, 14).tap(Pass, 8, Down);
    expect(d.s.ball.target).toBe(7);
  });

  it('the aim direction still held after a pass does not steer the receiver away', () => {
    const r = new Rig().give(6, 0, 0).put(8, 14, 0).tap(Pass, 8, Right);
    const x = r.s.players[8].x;
    r.run(30, Right);
    expect(r.s.players[8].x).toBeLessThan(x + 0.5);
    expect(r.until((s) => s.ball.owner === 8, 200, Right)).toBe(true);
    // With the ball under control the same key moves the player again.
    const at = r.s.players[8].x;
    expect(r.run(40, Right).s.players[8].x).toBeGreaterThan(at + 1.5);
  });

  it('a kick-off aimed forwards still goes to a team-mate', () => {
    const r = new Rig();
    const side = r.s.restartSide;
    const fwd = side === 0 ? Right : Left;
    r.run(120).tap(Pass, 6, fwd, side);
    expect(r.s.ball.target).toBeGreaterThanOrEqual(0);
    expect(r.s.players[r.s.ball.target].side).toBe(side);
  });

  it('a longer hold kicks harder', () => {
    const speed = (t: number): number => {
      const r = new Rig().give(9, 25, 0).tap(Shoot, t, Right);
      return Math.hypot(r.s.ball.vx, r.s.ball.vz);
    };
    expect(speed(45)).toBeGreaterThan(speed(5) + 3);
  });

  it('A lofts a long pass, and crosses from wide areas', () => {
    const r = new Rig().give(6, -10, 0).put(9, 28, 2).tap(Long, 25, Right);
    expect(r.s.ball.kind).toBe('long');
    expect(r.s.ball.vy).toBeGreaterThan(4);
    const c = new Rig().give(7, 40, 26).put(9, 43, 0).tap(Long, 20, Up);
    expect(c.s.ball.kind).toBe('cross');
  });

  it('W plays a through ball and Q+W lofts it', () => {
    const r = new Rig().give(6, 0, 0).put(9, 14, 4).put(12, 30, 0).tap(Through, 15, Right);
    expect(r.s.ball.kind).toBe('through');
    expect(r.s.ball.target).toBe(9);
    expect(r.s.players[9].runX).toBeGreaterThan(17);
    const q = new Rig().give(6, 0, 0).put(9, 14, 4).put(12, 30, 0).tap(Through, 15, Right | ModQ);
    expect(q.s.ball.kind).toBe('loftThrough');
    expect(q.s.ball.vy).toBeGreaterThan(3);
  });

  it('D shoots, Z+D curls and Q+D chips', () => {
    const shot = new Rig().give(9, 34, 0).tap(Shoot, 20, Right | Down);
    expect(shot.s.ball.kind).toBe('shot');
    expect(shot.s.ball.vx).toBeGreaterThan(15);
    expect(shot.s.ball.vz).toBeGreaterThan(0);
    expect(shot.s.stats[0].shots).toBe(1);
    const curl = new Rig().give(9, 34, -6).tap(Shoot, 20, Right | Down | ModZ);
    expect(curl.s.ball.kind).toBe('finesse');
    expect(Math.abs(curl.s.ball.wy)).toBeGreaterThan(0.1);
    const chip = new Rig().give(9, 34, 0).tap(Shoot, 12, Right | ModQ);
    expect(chip.s.ball.kind).toBe('chip');
    expect(chip.s.ball.vy).toBeGreaterThan(4);
  });

  it('Z+W plays a one-two: the passer keeps running', () => {
    const r = new Rig().give(6, 0, 0).put(8, 10, 5).tap(Through, 8, Right | ModZ);
    expect(r.s.ball.kind).toBe('pass');
    expect(r.s.players[6].runT).toBeGreaterThan(2);
    expect(r.s.players[6].runX).toBeGreaterThan(12);
  });

  it('C shields and slows the carrier', () => {
    const r = new Rig().give(6, 0, 0).put(17, 1.8, 0.4).run(10, Shield);
    expect(r.s.players[6].stance).toBe(1);
    expect(r.s.ball.x).toBeLessThan(r.s.players[6].x);
  });

  it('Shift+arrow performs a skill in either press order', () => {
    const slow = new Rig().give(6, 0, 0).run(5, Right).run(2, Right | Skill);
    expect(slow.s.players[6].act).toBe(Act.SkillOver);
    const a = new Rig().give(6, 0, 0).run(60, Right | Sprint).run(2, Right | Skill);
    expect(a.s.players[6].act).toBe(Act.SkillBurst);
    const b = new Rig().give(6, 0, 0).run(3, Skill).run(2, Skill | Up);
    expect(b.s.players[6].act).toBe(Act.SkillRoll);
    const c = new Rig().give(6, 0, 0).run(3, Skill).run(2, Skill | Left);
    expect(c.s.players[6].act).toBe(Act.SkillDrag);
  });

  it('Space does nothing', () => {
    expect(new Rig().give(6, 0, 0).run(3, Tackle).s.players[6].act).toBe(Act.Move);
  });
});

describe('without the ball', () => {
  const defend = (): Rig => {
    const r = new Rig().give(20, 0, 0).put(3, -5, 0).put(4, -9, 3).put(2, -12, -6);
    r.s.sides[0].active = 2;
    return r.run(1);
  };

  it('S selects exactly the marked player and cycles on repeat', () => {
    const r = defend();
    const seen = [r.s.sides[0].active];
    for (let i = 0; i < 3; i++) {
      const next = r.s.sides[0].next;
      r.tap(Pass, 1);
      expect(r.s.sides[0].active).toBe(next);
      seen.push(next);
    }
    expect(new Set(seen).size).toBe(4);
  });

  it('S picks the best-placed defender first', () => {
    expect(defend().tap(Pass, 1).s.sides[0].active).toBe(3);
  });

  it('Shift+arrow switches by direction', () => {
    const r = defend().put(1, -12, 8).run(3, Skill).run(1, Skill | Down);
    expect(r.s.sides[0].active).toBe(1);
  });

  it('Space tackles standing and A slides', () => {
    const r = defend();
    r.s.sides[0].active = 3;
    expect(r.clone().run(1, Tackle).s.players[3].act).toBe(Act.StandTackle);
    expect(r.clone().run(1, Long).s.players[3].act).toBe(Act.Slide);
  });

  it('D presses the carrier and C jockeys facing the ball', () => {
    const r = defend();
    r.s.sides[0].active = 2;
    const gap = (q: Rig): number => Math.hypot(q.s.players[2].x - q.s.players[20].x, q.s.players[2].z - q.s.players[20].z);
    const before = gap(r);
    expect(gap(r.clone().run(50, Shoot))).toBeLessThan(before - 3);
    const j = r.clone().run(20, Shield | Up);
    expect(j.s.players[2].stance).toBe(2);
    expect(Math.abs(j.s.players[2].heading)).toBeLessThan(1.4);
  });

  it('Q sends a second player to the carrier', () => {
    const near = (held: number): number => {
      const r = new Rig().give(20, 12, 0).put(3, 9, 0).put(4, -4, 6);
      r.s.sides[0].active = 3;
      r.run(70, held);
      return Math.min(...r.s.players.slice(1, 11).filter((p) => p.id !== r.s.sides[0].active).map((p) => Math.hypot(p.x - r.s.ball.x, p.z - r.s.ball.z)));
    };
    expect(near(ModQ)).toBeLessThan(near(0) - 1);
  });

  it('W brings the keeper out', () => {
    const r = new Rig().give(20, -28, 4);
    const start = r.s.players[0].x;
    expect(r.run(60, Through).s.players[0].x).toBeGreaterThan(start + 4);
  });
});

describe('possession changes', () => {
  it('keys held through a turnover keep their old meaning until released', () => {
    // D pressed to close down must not become a shot when the ball is won.
    const r = new Rig().give(20, 20, 0);
    r.s.sides[0].active = 9;
    r.put(9, 15, 0).run(5, Shoot);
    const { s } = r;
    Object.assign(s.ball, { owner: 9, lastTouch: 9, x: s.players[9].x + 0.5, z: s.players[9].z });
    r.run(20, Shoot).run(3, 0);
    expect(s.stats[0].shots).toBe(0);
    expect(s.ball.owner).toBe(9);
    r.tap(Shoot, 10, Right);
    expect(s.stats[0].shots).toBe(1);
  });

  it('a key pressed on the same tick as a turnover counts at once', () => {
    const r = new Rig().give(6, 0, 0).run(5);
    Object.assign(r.s.ball, { owner: 17, lastTouch: 17, x: 5.5, z: 0, vx: 0, vz: 0 });
    Object.assign(r.s.players[17], { x: 6, z: 0 });
    const before = r.s.players[6].x;
    r.run(30, Shoot);
    expect(r.s.players[r.s.sides[0].active].x).toBeGreaterThan(before + 1);
    expect(r.s.sides[0].latch & Shoot).toBe(0);
  });

  it('losing the ball does not turn a held A into a slide', () => {
    const r = new Rig().give(6, 0, 0).run(5, Long);
    Object.assign(r.s.ball, { owner: 17, lastTouch: 17 });
    Object.assign(r.s.players[17], { x: 1, z: 0 });
    r.run(10, Long);
    expect(r.s.players.slice(0, 11).every((p) => p.act !== Act.Slide)).toBe(true);
  });

  it('a kick asked for while the pass is coming is played first time', () => {
    const r = new Rig().give(6, 22, 8).put(9, 36, 0).put(12, 45, -20).tap(Pass, 6, Right | Up);
    expect(r.s.sides[0].active).toBe(9);
    r.tap(Shoot, 12, Right);
    expect(r.s.sides[0].buffer.key).toBe(Shoot);
    expect(r.until((s) => s.stats[0].shots === 1, 200, Right)).toBe(true);
    expect(r.s.ball.lastTouch).toBe(9);
  });

  it('auto-switch moves control on a loose ball, and the setting turns it off', () => {
    const loose = (on: boolean): number => {
      const r = new Rig({ autoSwitch: [on, true] }).give(20, 0, 0).put(3, -3, 6).put(2, -30, -20);
      r.s.sides[0].active = 2;
      Object.assign(r.s.ball, { owner: -1, x: -2, z: 5, lastTouch: 20, kickT: 1 });
      r.s.players[20].x = 25;
      return r.run(2).s.sides[0].active;
    };
    expect(loose(true)).toBe(3);
    expect(loose(false)).toBe(2);
  });

  it('a manual switch is not undone at once by auto-switch', () => {
    const r = new Rig().give(20, 0, 0).put(3, -3, 6).put(4, -8, 2);
    r.s.sides[0].active = 3;
    Object.assign(r.s.ball, { owner: -1, x: -2, z: 5, lastTouch: 20, kickT: 1, noTouch: 3, noTouchT: 2 });
    r.s.players[20].x = 25;
    r.run(1).tap(Pass, 1);
    const picked = r.s.sides[0].active;
    expect(picked).not.toBe(3);
    r.run(20);
    expect([picked, r.s.ball.owner]).toContain(r.s.sides[0].active);
  });
});

it('attacks the other way after half-time', () => {
  const r = new Rig({ halfSeconds: 5, control: ['ai', 'ai'] });
  expect(r.until((s) => s.half === 2 && s.phase === 'play', 60 * 60)).toBe(true);
  expect(r.s.attack).toEqual([-1, 1]);
  expect(r.s.players[0].x).toBeGreaterThan(HX - 20);
});
