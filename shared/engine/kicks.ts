import type { BallState, KickKind, PlayerState } from '../types.ts';
import { Act, Key } from '../types.ts';
import { BALL_R, BOX_X, BOX_Z, GOAL_H, GOAL_HALF, GRAVITY, HX, HZ, KICK_DUR, KICK_WINDUP } from '../constants.ts';
import { airSpeed, airTime, buildPath, rollSpeed, rollTime } from './ball.ts';
import { aimError, ctx, emit, info, jogSpeed, nearestOpponent, prog, setAct, sprintSpeed } from './ctx.ts';
import { angDiff, clamp, dist, gauss, len, lerp, segDist } from './math.ts';

const PASSES: readonly KickKind[] = ['pass', 'through', 'loftThrough', 'long', 'cross', 'throw', 'header'];

const SHOTS: readonly KickKind[] = ['shot', 'finesse', 'chip'];

/** The ball was played to a team-mate on purpose. Clearances, shots and deflections do not count. */
export const isPass = (b: BallState): boolean => PASSES.includes(b.kind) && b.shooter < 0;

function offsideMask(p: PlayerState): number {
  const { s } = ctx;
  if (s.phase === 'throwin' || s.phase === 'corner' || s.phase === 'goalkick') return 0;
  let mask = 0;
  const from = p.side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const m = s.players[i];
    if (m === p || m.off) continue;
    // Small tolerance in favour of the attacker, as with level players.
    if (prog(p.side, m.x) > ctx.line[p.side] + 0.25) mask |= 1 << i;
  }
  return mask;
}

/** A first-time kick was meant for the ball before the opponent had it. */
export function dropBuffer(by: PlayerState): void {
  const k = ctx.s.sides[by.side === 0 ? 1 : 0].buffer;
  k.key = 0;
  k.t = 0;
}

/** Send the ball away. The kick lands at once and the action plays from the contact frame. */
function launch(p: PlayerState, vx: number, vy: number, vz: number, spin: number, kind: KickKind, target: number): void {
  const { s } = ctx;
  const b = s.ball;
  dropBuffer(p);
  b.offside = offsideMask(p);
  b.owner = -1;
  b.lastTouch = p.id;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  b.spin = spin;
  b.kind = kind;
  b.kickT = 0;
  b.target = target;
  b.noTouch = p.id;
  b.noTouchT = 0.45;
  b.shooter = SHOTS.includes(kind) ? p.id : -1;
  const dir = Math.atan2(vz, vx);
  if (kind === 'throw') setAct(p, p.slot === 0 ? Act.GkThrow : Act.ThrowRelease, 0.4, dir, 0.6);
  else if (kind === 'header') setAct(p, Act.Header, 0.5, dir, 0.7);
  else {
    setAct(p, Act.Kick, KICK_DUR, dir, clamp(len(vx, vz) / 30, 0.2, 1));
    p.actT = KICK_WINDUP;
  }
  if (Math.abs(angDiff(dir, p.heading)) < 2) p.heading = dir;
  if (PASSES.includes(kind)) s.stats[p.side].passes++;
  if (s.phase !== 'play') {
    s.phase = 'play';
    s.phaseT = 0;
    s.taker = -1;
  }
  emit('kick', p.side, p.id, clamp(len(vx, vz) / 32, 0.1, 1));
  buildPath(b);
}

function pressure(p: PlayerState): number {
  return clamp(1 - (nearestOpponent(p).d - 0.8) / 2.4, 0, 1);
}

/** Aim error in radians for a kick towards dir. */
function wobble(p: PlayerState, dir: number, rating: number, base: number, salt: number): number {
  const { s, cfg } = ctx;
  const turn = Math.abs(angDiff(dir, p.heading));
  const sigma = base + (99 - rating) * 0.0007 + pressure(p) * 0.022 + turn * 0.016;
  return gauss(cfg.seed, s.tick, p.id, salt) * sigma * aimError(p.side);
}

/** Multiplies the errors of a pass: 1 at a rating of 74, half at 85, double at 63. */
const passError = (p: PlayerState): number => Math.min(3.2, 2 ** ((74 - info(p).ratings.passing) / 11));

export function groundPass(p: PlayerState, tx: number, tz: number, arrive: number, kind: KickKind, target: number): void {
  const b = ctx.s.ball;
  const d = Math.max(1.5, dist(b.x, b.z, tx, tz));
  let dir = Math.atan2(tz - b.z, tx - b.x);
  const err = passError(p);
  dir += wobble(p, dir, info(p).ratings.passing, 0.03, 1) * err;
  const v = clamp(rollSpeed(d, arrive), 7, 27) * (1 + gauss(ctx.cfg.seed, ctx.s.tick, p.id, 2) * 0.045 * err);
  launch(p, Math.cos(dir) * v, 0, Math.sin(dir) * v, 0, kind, target);
}

/** Lofted ball that lands at the target after time t. */
export function loft(p: PlayerState, tx: number, tz: number, t: number, kind: KickKind, target: number, landY = BALL_R): void {
  const b = ctx.s.ball;
  const d = Math.max(2, dist(b.x, b.z, tx, tz));
  let dir = Math.atan2(tz - b.z, tx - b.x);
  // Throws are made with the hands.
  const err = kind === 'throw' ? 1 : passError(p);
  dir += wobble(p, dir, info(p).ratings.passing, 0.012, 3) * err;
  const v = airSpeed(d, t) * (1 + gauss(ctx.cfg.seed, ctx.s.tick, p.id, 4) * 0.03 * err);
  const vy = (landY - b.y + 0.5 * GRAVITY * t * t) / t;
  launch(p, Math.cos(dir) * v, vy, Math.sin(dir) * v, 0, kind, target);
}

export const flightTime = (d: number): number => clamp(0.75 + d * 0.026, 0.9, 2.3);

export function shoot(p: PlayerState, aimZ: number, aimY: number, power: number, kind: 'shot' | 'finesse' | 'chip' | 'header'): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  const r = info(p).ratings;
  const gx = HX * s.attack[p.side];
  const d = Math.max(1, dist(b.x, b.z, gx, aimZ));
  let dir = Math.atan2(aimZ - b.z, gx - b.x);
  let v: number;
  let spin = 0;
  let base = 0.036;
  if (kind === 'finesse') {
    v = 19 + power * 5 + (r.shooting - 60) * 0.04;
    base = 0.03;
  } else if (kind === 'header') {
    v = 11 + power * 6;
    base = 0.05;
  } else {
    v = 19 + power * 10 + (r.shooting - 60) * 0.07;
    base += Math.max(0, power - 0.8) * 0.09;
  }
  // Direct free kicks are struck slower so they can climb over a wall.
  if (s.phase === 'freekick') v = Math.min(v, 17 + power * 6);
  s.stats[p.side].shots++;
  if (kind === 'chip') {
    const t = clamp(0.8 + d * 0.022, 0.9, 1.5);
    dir += wobble(p, dir, r.shooting, 0.015, 5);
    // Half power drops the ball just under the bar. A tap falls short and a full charge can fly over.
    const vh = airSpeed(d * (1 + (power - 0.5) * 0.34), t);
    launch(p, Math.cos(dir) * vh, (0.9 - b.y + 0.5 * GRAVITY * t * t) / t, Math.sin(dir) * vh, 0, 'chip', -1);
    return;
  }
  const t = airTime(d, v);
  if (kind === 'finesse') {
    // Curl towards the far post: start outside the line and bend back to it.
    const side = Math.sign(b.z - aimZ) * Math.sign(gx) || 1;
    spin = 0.42 * side * clamp(d / 16, 0.4, 1.2);
    dir -= (spin * t) / 2;
  }
  dir += wobble(p, dir, r.shooting, base, 5);
  const y = aimY + gauss(cfg.seed, s.tick, p.id, 6) * (0.12 + d * 0.012 + Math.max(0, power - 0.8) * 1.6);
  // Next to the goal the time is so short that a small rise would need a huge speed. Limit only the rise:
  // the part that makes up for gravity grows with the distance.
  const vy = clamp((Math.max(BALL_R, y) - b.y) / t, -v * 0.6, v * 0.4) + 0.5 * GRAVITY * t;
  if (kind === 'header') s.stats[p.side].passes--; // launch counts headers as passes
  launch(p, Math.cos(dir) * v, vy, Math.sin(dir) * v, spin, kind, -1);
  b.shooter = p.id;
}

export function clearBall(p: PlayerState, dir: number): void {
  const b = ctx.s.ball;
  const a = dir + gauss(ctx.cfg.seed, ctx.s.tick, p.id, 7) * 0.12;
  launch(p, Math.cos(a) * 21, b.y > 1.1 ? 6 : 10.5, Math.sin(a) * 21, 0, b.y > 1.1 ? 'header' : 'clear', -1);
}

/**
 * Knock a loose ball without starting a kick action, for blocks, parries and pokes.
 * A rebound is not played on purpose, so attackers who were offside at the kick stay offside.
 */
export function deflect(p: PlayerState, vx: number, vy: number, vz: number, rebound = false): void {
  const b = ctx.s.ball;
  if (!rebound && b.offside !== 0) {
    // A defender who plays the ball on purpose ends the offside. An attacker's touch judges it anew.
    const flagged = (b.offside & 0x7ff) !== 0 ? 0 : 1;
    b.offside = p.side === flagged ? offsideMask(p) : 0;
  }
  b.owner = -1;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  b.spin = 0;
  b.kind = 'touch';
  b.kickT = 0;
  b.target = -1;
  // A touch by the shooter's own side is a new ball, not the same shot.
  if (b.shooter >= 0 && ctx.s.players[b.shooter].side === p.side) b.shooter = -1;
  b.lastTouch = p.id;
  b.noTouch = p.id;
  b.noTouchT = 0.3;
  buildPath(b);
}

/* ---------------- choosing targets ---------------- */

/** Clearance of the lane from the ball to a point, in metres to the closest opponent. */
export function laneClear(p: PlayerState, tx: number, tz: number): number {
  const { s } = ctx;
  const b = s.ball;
  let best = 12;
  const from = p.side === 0 ? 11 : 0;
  for (let i = from; i < from + 11; i++) {
    const o = s.players[i];
    if (o.off) continue;
    if (dist(o.x, o.z, b.x, b.z) < 1.1) continue;
    const d = segDist(o.x, o.z, b.x, b.z, tx, tz);
    if (d < best) best = d;
  }
  return best;
}

type PickMode = 'pass' | 'through' | 'long';

/** Team-mate that best fits an aim direction and the power used. */
export function pickMate(p: PlayerState, dir: number, aimed: boolean, power: number, mode: PickMode): PlayerState | null {
  const { s } = ctx;
  const b = s.ball;
  const want = mode === 'long' ? lerp(18, 58, power) : lerp(7, 34, power);
  let best: PlayerState | null = null;
  let bestCost = 1e9;
  const from = p.side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const m = s.players[i];
    if (m === p || m.off || m.act === Act.Down) continue;
    const d = dist(b.x, b.z, m.x, m.z);
    if (d < 2.5 || (mode === 'long' && d < 11)) continue;
    const off = Math.abs(angDiff(Math.atan2(m.z - b.z, m.x - b.x), dir));
    if (off > (aimed ? 0.95 : 1.5)) continue;
    let cost = off * 2.1 + Math.abs(d - want) * (power < 0.25 ? 0.018 : 0.032);
    if (mode !== 'long') cost += Math.max(0, 1.6 - laneClear(p, m.x, m.z)) * 0.32;
    if (prog(p.side, m.x) > ctx.line[p.side] + 0.25) cost += 0.6;
    if (mode === 'through') cost -= clamp(prog(p.side, m.x - b.x) / 30, -0.4, 0.4);
    if (m.slot === 0) cost += 0.55;
    if (cost < bestCost) {
      bestCost = cost;
      best = m;
    }
  }
  return best;
}

export function passTo(p: PlayerState, m: PlayerState, power: number): void {
  const b = ctx.s.ball;
  // Good passers also hit the ball crisper, which leaves less time to step in.
  const arrive = 7.5 + power * 4 + clamp((info(p).ratings.passing - 72) * 0.05, -1.2, 0.8);
  let tx = m.x;
  let tz = m.z;
  // Two rounds are enough: the lead changes the distance only a little.
  for (let i = 0; i < 2; i++) {
    const d = dist(b.x, b.z, tx, tz);
    const t = rollTime(rollSpeed(d, arrive), arrive);
    tx = clamp(m.x + m.vx * t * 0.75, -HX + 0.8, HX - 0.8);
    tz = clamp(m.z + m.vz * t * 0.75, -HZ + 0.8, HZ - 0.8);
  }
  groundPass(p, tx, tz, arrive, 'pass', m.id);
}

/** Play the ball ahead of a runner. Lead grows with power. */
export function throughTo(p: PlayerState, m: PlayerState, power: number, lofted: boolean): void {
  const { s } = ctx;
  const b = s.ball;
  const fwd = s.attack[p.side];
  let dx = fwd * 1.0 + m.vx * 0.12;
  let dz = m.vz * 0.12 - Math.sign(m.z) * (Math.abs(m.z) > 18 ? 0.25 : 0.05);
  const l = len(dx, dz);
  dx /= l;
  dz /= l;
  const lead = lerp(5, 17, power);
  const run = sprintSpeed(m);
  const tx = clamp(m.x + dx * lead, -HX + 2.5, HX - 2.5);
  const tz = clamp(m.z + dz * lead, -HZ + 1.5, HZ - 1.5);
  const reach = dist(m.x, m.z, tx, tz) / run + 0.25;
  const d = dist(b.x, b.z, tx, tz);
  m.runT = 2.6;
  m.runX = tx;
  m.runZ = tz;
  if (lofted) {
    loft(p, tx, tz, clamp(reach, flightTime(d) * 0.85, 2.4), 'loftThrough', m.id);
    return;
  }
  // Slowest arrival speed that still gets the ball there as the runner does.
  let arrive = 3.5;
  while (arrive < 11 && rollTime(rollSpeed(d, arrive), arrive) > reach) arrive += 1;
  groundPass(p, tx, tz, arrive, 'through', m.id);
}

/** True when the carrier is wide and high enough for a long ball to become a cross. */
export function crossing(p: PlayerState): boolean {
  return prog(p.side, p.x) > HX - 27 && Math.abs(p.z) > BOX_Z * 0.72;
}

export function crossBall(p: PlayerState, power: number): void {
  const { s } = ctx;
  const fwd = s.attack[p.side];
  const far = -Math.sign(p.z);
  let best: PlayerState | null = null;
  let score = -1e9;
  const from = p.side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const m = s.players[i];
    if (m === p || m.off || m.slot === 0) continue;
    const u = prog(p.side, m.x);
    if (u < HX - BOX_X - 5 || Math.abs(m.z) > BOX_Z) continue;
    const space = nearestOpponent(m).d;
    const v = Math.min(space, 4) * 0.5 - Math.abs(m.z - far * lerp(-4, 9, power)) * 0.14 + (u - HX + BOX_X) * 0.05;
    if (v > score) {
      score = v;
      best = m;
    }
  }
  const t = 1.15 + dist(p.x, p.z, HX * fwd, 0) * 0.012;
  if (best) {
    const tx = clamp(best.x + best.vx * t * 0.5 + fwd * 1.2, -HX + 3, HX - 3);
    const tz = best.z + best.vz * t * 0.5;
    loft(p, tx, tz, t, 'cross', best.id, 1.7);
  } else loft(p, fwd * (HX - 8.5), far * lerp(-3, 8, power), t, 'cross', -1, 1.6);
}

export function longTo(p: PlayerState, m: PlayerState): void {
  const b = ctx.s.ball;
  let tx = m.x;
  let tz = m.z;
  for (let i = 0; i < 2; i++) {
    const t = flightTime(dist(b.x, b.z, tx, tz));
    tx = clamp(m.x + m.vx * t * 0.7, -HX + 2, HX - 2);
    tz = clamp(m.z + m.vz * t * 0.7, -HZ + 1, HZ - 1);
  }
  loft(p, tx, tz, flightTime(dist(b.x, b.z, tx, tz)), 'long', m.id, 0.5);
}

/* ---------------- a human's kick ---------------- */

export function bitsToDir(bits: number): { x: number; z: number; any: boolean } {
  const x = ((bits & Key.Right) !== 0 ? 1 : 0) - ((bits & Key.Left) !== 0 ? 1 : 0);
  const z = ((bits & Key.Down) !== 0 ? 1 : 0) - ((bits & Key.Up) !== 0 ? 1 : 0);
  const l = len(x, z) || 1;
  return { x: x / l, z: z / l, any: x !== 0 || z !== 0 };
}

export function goalDistance(p: PlayerState): number {
  return dist(p.x, p.z, HX * ctx.s.attack[p.side], 0);
}

function humanShot(p: PlayerState, power: number, mods: number, bits: number): void {
  const { s } = ctx;
  const b = s.ball;
  const d = bitsToDir(bits);
  const gx = HX * s.attack[p.side];
  let aimZ: number;
  if (d.z !== 0) aimZ = d.z * GOAL_HALF * 0.8;
  else {
    // No sideways aim: go where the body points, or across the keeper.
    const c = Math.cos(p.heading);
    const ray = Math.abs(c) > 0.2 && c * (gx - b.x) > 0 ? b.z + (Math.sin(p.heading) / c) * (gx - b.x) : 99;
    aimZ = Math.abs(ray) < GOAL_HALF ? ray : -Math.sign(b.z || 1) * GOAL_HALF * 0.6;
  }
  if (b.y > 1.15) {
    shoot(p, aimZ, 0.8, power, 'header');
    return;
  }
  if (mods & Key.ModQ) shoot(p, aimZ * 0.7, 1, power, 'chip');
  else if (mods & Key.ModZ) shoot(p, aimZ * 1.05, 0.5 + power * 1.5, power, 'finesse');
  else shoot(p, aimZ, 0.25 + Math.pow(power, 1.4) * (GOAL_H + 0.15), power, 'shot');
}

/** Turn a released kick key into a kick by player p. */
export function humanKick(p: PlayerState, key: number, power: number, mods: number, bits: number): void {
  const { s } = ctx;
  const b = s.ball;
  const d = bitsToDir(bits);
  const dir = d.any ? Math.atan2(d.z, d.x) : p.heading;
  const thrown = s.phase === 'throwin' || p.act === Act.GkHold;

  if (key === Key.Shoot) {
    if (thrown && s.phase !== 'throwin') loft(p, clamp(p.x + s.attack[p.side] * lerp(35, 62, power), -HX + 4, HX - 4), clamp(p.z + d.z * 20, -28, 28), 2.2, 'clear', -1);
    else if (s.phase === 'throwin') throwTo(p, dir, d.any, power);
    else if (goalDistance(p) < 40 && s.phase !== 'goalkick' && s.phase !== 'kickoff') humanShot(p, Math.max(power, 0.12), mods, bits);
    else {
      // Never clear towards the own goal: an arrow that points back only chooses the side.
      const fwd = s.attack[p.side];
      clearBall(p, d.x * fwd < 0.1 ? Math.atan2(d.z, fwd * 0.35) : dir);
    }
    return;
  }
  if (s.phase === 'throwin') {
    throwTo(p, dir, d.any, key === Key.Long ? Math.max(power, 0.55) : power);
    return;
  }
  if (b.y > 1.15 && !thrown) {
    // Aerial ball: nod it on instead of playing it with the foot.
    const m = pickMate(p, dir, d.any, power * 0.5, 'pass');
    const tx = m ? m.x + m.vx * 0.5 : p.x + Math.cos(dir) * 10;
    const tz = m ? m.z + m.vz * 0.5 : p.z + Math.sin(dir) * 10;
    loft(p, tx, tz, clamp(dist(b.x, b.z, tx, tz) / 13, 0.45, 1.2), 'header', m ? m.id : -1, 0.4);
    return;
  }
  if (key === Key.Long) {
    if (!thrown && (s.phase === 'corner' || crossing(p))) {
      crossBall(p, power);
      return;
    }
    const m = pickMate(p, dir, d.any, power, 'long');
    if (m) longTo(p, m);
    else {
      const l = lerp(18, 52, power);
      loft(p, clamp(b.x + Math.cos(dir) * l, -HX + 1, HX - 1), clamp(b.z + Math.sin(dir) * l, -HZ + 1, HZ - 1), flightTime(l), 'long', -1);
    }
    return;
  }
  if (key === Key.Through && !(mods & Key.ModZ)) {
    const m = pickMate(p, dir, d.any, power, 'through');
    if (m && m.slot !== 0) {
      throughTo(p, m, power, (mods & Key.ModQ) !== 0);
      return;
    }
  }
  let m = pickMate(p, dir, d.any, power, 'pass');
  // At kick-off nobody may stand ahead, so any direction finds the closest partner.
  if (!m && s.phase === 'kickoff') m = pickMate(p, s.attack[p.side] === 1 ? Math.PI : 0, false, 0, 'pass');
  if (m) {
    passTo(p, m, power);
    if (key === Key.Through && mods & Key.ModZ) startOneTwo(p);
  } else {
    const l = lerp(8, 26, power);
    groundPass(p, clamp(b.x + Math.cos(dir) * l, -HX - 1, HX + 1), clamp(b.z + Math.sin(dir) * l, -HZ - 1, HZ + 1), 3, 'pass', -1);
  }
}

/** One-two: the passer keeps running so the return ball can find them. */
export function startOneTwo(p: PlayerState): void {
  const { s } = ctx;
  p.runT = 2.8;
  p.runX = clamp(p.x + s.attack[p.side] * 20, -HX + 4, HX - 4);
  p.runZ = clamp(p.z * 0.9, -HZ + 3, HZ - 3);
}

export function throwTo(p: PlayerState, dir: number, aimed: boolean, power: number): void {
  const b = ctx.s.ball;
  const m = pickMate(p, dir, aimed, power * 0.7, 'pass');
  let tx = b.x + Math.cos(dir) * 9;
  let tz = b.z + Math.sin(dir) * 9;
  if (m) {
    tx = m.x + m.vx * 0.5;
    tz = m.z + m.vz * 0.5;
  }
  const max = 24;
  const d = dist(b.x, b.z, tx, tz);
  if (d > max) {
    tx = b.x + ((tx - b.x) / d) * max;
    tz = b.z + ((tz - b.z) / d) * max;
  }
  loft(p, clamp(tx, -HX + 0.5, HX - 0.5), clamp(tz, -HZ + 0.7, HZ - 0.7), clamp(Math.min(d, max) / 13, 0.5, 1.5), 'throw', m ? m.id : -1, 0.5);
}

/** Expected value of a shot from here, 0..1. */
export function shotValue(p: PlayerState): number {
  const { s } = ctx;
  const gx = HX * s.attack[p.side];
  const d = dist(p.x, p.z, gx, 0);
  if (d > 32) return 0;
  const a = Math.abs(angDiff(Math.atan2(GOAL_HALF - p.z, gx - p.x), Math.atan2(-GOAL_HALF - p.z, gx - p.x)));
  const block = clamp(laneClear(p, gx, clamp(p.z * 0.2, -2, 2)) / 1.4, 0.25, 1);
  return clamp(a * 0.95 * Math.exp(-d / 26), 0, 0.75) * block * (0.7 + info(p).ratings.shooting / 260);
}

export const walkPace = (p: PlayerState): number => jogSpeed(p) * 0.55;
