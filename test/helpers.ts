import type { GameState, MatchConfig, MatchEvent } from '../shared/types.ts';
import { cloneState, createState, step } from '../shared/engine/index.ts';
import { TEAMS } from '../shared/teams.ts';

export const config = (over: Partial<MatchConfig> = {}): MatchConfig => ({
  seed: 4242,
  halfSeconds: 240,
  teams: [TEAMS[0].id, TEAMS[1].id],
  kits: [0, 1],
  control: ['human', 'human'],
  difficulty: 1,
  autoSwitch: [true, true],
  ...over,
});

export class Rig {
  cfg: MatchConfig;
  s: GameState;
  ev: MatchEvent[] = [];
  constructor(over: Partial<MatchConfig> = {}) {
    this.cfg = config(over);
    this.s = createState(this.cfg);
  }
  run(ticks: number, a = 0, b = 0): this {
    for (let i = 0; i < ticks; i++) step(this.cfg, this.s, [a, b], this.ev);
    return this;
  }
  until(done: (s: GameState) => boolean, max: number, a = 0, b = 0): boolean {
    for (let i = 0; i < max; i++) {
      if (done(this.s)) return true;
      this.run(1, a, b);
    }
    return done(this.s);
  }
  /** Open play with the ball at a player's feet. Everyone else stands far from the action. */
  give(id: number, x: number, z: number): this {
    const { s } = this;
    s.phase = 'play';
    s.phaseT = 0;
    s.taker = -1;
    for (const p of s.players) {
      p.vx = p.vz = 0;
      p.act = 0;
      p.actT = p.actDur = p.actPow = 0;
      p.coolT = 0;
      p.x = (p.side === 0 ? -30 : 30) + (p.slot % 4) * 3 * (p.side === 0 ? 1 : -1);
      p.z = -30 + p.slot * 1.2;
      if (p.slot === 0) {
        p.x = p.side === 0 ? -51 : 51;
        p.z = 0;
      }
    }
    const p = s.players[id];
    p.x = x;
    p.z = z;
    p.heading = p.side === 0 ? 0 : Math.PI;
    Object.assign(s.ball, { x: x + Math.cos(p.heading) * 0.5, y: 0.11, z, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, owner: id, lastTouch: id, target: -1, kind: 'none', kickT: 9, noTouch: -1, noTouchT: 0, offside: 0, shooter: -1 });
    s.sides[p.side].active = id;
    s.sides[p.side].attacking = true;
    s.sides[p.side === 0 ? 1 : 0].attacking = false;
    for (const m of s.sides) Object.assign(m, { latch: 0, defKeys: 0, prevHeld: 0, chargeKey: 0, charge: 0, lockT: 0, cycle: 0, cycleT: 0, lostT: 9 });
    return this;
  }
  put(id: number, x: number, z: number): this {
    Object.assign(this.s.players[id], { x, z, vx: 0, vz: 0 });
    return this;
  }
  /** Press a key for some ticks with others held, then release it. */
  tap(key: number, ticks = 6, held = 0, side: 0 | 1 = 0): this {
    const one = (m: number): void => void this.run(1, side === 0 ? m : 0, side === 1 ? m : 0);
    for (let i = 0; i < ticks; i++) one(key | held);
    one(held);
    return this;
  }
  clone(): Rig {
    const r = new Rig(this.cfg);
    r.s = cloneState(this.s);
    return r;
  }
}
