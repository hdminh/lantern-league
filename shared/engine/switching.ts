import type { PlayerState, Side } from '../types.ts';
import { Act } from '../types.ts';
import { CYCLE_TIME, HX, MANUAL_LOCK } from '../constants.ts';
import { ctx, free, meet, ownerSide, passInFlight, sprintSpeed } from './ctx.ts';
import { angDiff, dist, len } from './math.ts';
import { isRestart } from './rules.ts';

/** Seconds until a player is useful in defence. Lower is better. */
export function defendTime(p: PlayerState): number {
  const { s } = ctx;
  const b = s.ball;
  if (b.owner < 0) return meet(p).t + (p.slot === 0 ? 1.5 : 0);
  const c = s.players[b.owner];
  const goal = -HX * s.attack[p.side];
  const gx = goal - c.x;
  const gz = -c.z;
  const gl = len(gx, gz) || 1;
  // Aim at the space between the carrier and our goal, a moment ahead.
  const tx = c.x + c.vx * 0.4 + (gx / gl) * 1.4;
  const tz = c.z + c.vz * 0.4 + (gz / gl) * 1.4;
  let t = dist(p.x, p.z, tx, tz) / sprintSpeed(p);
  const behind = (c.x - p.x) * Math.sign(goal);
  if (behind > 0.5) t += Math.min(1.1, 0.25 + behind * 0.06);
  if (!free(p)) t += Math.max(0, p.actDur - p.actT);
  if (p.slot === 0) t += 3;
  return t;
}

/** The one function behind the S key, the next-player marker and auto-switch. */
export function bestDefender(side: Side, exclude: number): number {
  const { s } = ctx;
  let best = -1;
  let time = 1e9;
  const from = side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const p = s.players[i];
    if (p.off || p.slot === 0 || p.act === Act.Down || (exclude & (1 << i)) !== 0) continue;
    const t = defendTime(p);
    if (t < time) {
      time = t;
      best = i;
    }
  }
  return best;
}

/** Refresh the marker. The next press of S selects exactly this player. */
export function updateNext(side: Side): void {
  const { s } = ctx;
  const m = s.sides[side];
  // No marker while S cannot switch: at a penalty, and until the players are placed.
  if (s.phase === 'penalty' || (s.taker < 0 && isRestart(s.phase))) {
    m.next = -1;
    return;
  }
  const self = 1 << m.active;
  let n = bestDefender(side, self | m.cycle);
  if (n < 0) n = bestDefender(side, self);
  m.next = n;
}

function take(side: Side, id: number): void {
  const m = ctx.s.sides[side];
  if (id < 0 || id === m.active) return;
  m.active = id;
}

export function switchNext(side: Side): void {
  const m = ctx.s.sides[side];
  m.cycle |= 1 << m.active;
  take(side, m.next);
  m.cycle |= 1 << m.active;
  m.cycleT = CYCLE_TIME;
  m.lockT = MANUAL_LOCK;
  updateNext(side);
}

export function switchToward(side: Side, x: number, z: number): void {
  const { s } = ctx;
  const m = s.sides[side];
  const me = s.players[m.active];
  const dir = Math.atan2(z, x);
  let best = -1;
  let cost = 1e9;
  const from = side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const p = s.players[i];
    if (p === me || p.off || p.slot === 0) continue;
    const off = Math.abs(angDiff(Math.atan2(p.z - me.z, p.x - me.x), dir));
    if (off > 1.1) continue;
    const c = off * 9 + dist(p.x, p.z, me.x, me.z) * 0.45;
    if (c < cost) {
      cost = c;
      best = i;
    }
  }
  if (best < 0) return;
  take(side, best);
  m.lockT = MANUAL_LOCK;
  m.cycle = 1 << best;
  m.cycleT = CYCLE_TIME;
  updateNext(side);
}

/** Control changes that happen without a key press. lost is true on the tick possession goes. */
export function autoSwitch(side: Side, lost: boolean): void {
  const { s, cfg } = ctx;
  const m = s.sides[side];
  const b = s.ball;
  // Control always follows our own ball: the carrier, then the receiver of a pass.
  if (ownerSide() === side) {
    take(side, b.owner);
    return;
  }
  if (passInFlight(side)) {
    take(side, b.target);
    return;
  }
  const me = s.players[m.active];
  if (me.off || (me.slot === 0 && b.owner >= 0)) {
    take(side, bestDefender(side, 0));
    return;
  }
  if (!cfg.autoSwitch[side] || m.lockT > 0) return;
  // Let a shot play out before moving control. Jumping away at the strike feels random.
  if (b.owner < 0 && b.shooter >= 0 && b.kind !== 'touch' && b.kickT < 1.2) return;
  // While the opponent keeps the ball, only the moment of losing it moves control.
  if (!lost && b.owner >= 0) return;
  const best = bestDefender(side, 0);
  if (best < 0 || best === m.active) return;
  const margin = lost ? 0.15 : 0.4;
  if (defendTime(me) - defendTime(s.players[best]) > margin) {
    take(side, best);
    m.lockT = 0.35;
  }
}
