import type { BallState, KickKind, PlayerState } from '../types.ts';
import { Act, Key } from '../types.ts';
import { BALL_R, GOAL_H, GOAL_HALF, HX, HZ, KICK_DUR, KICK_WINDUP } from '../constants.ts';
import { aimAt, buildPath, kickSpin, rollSpeed, rollSpin } from './ball.ts';
import { aimError, ctx, emit, info, jogSpeed, nearestOpponent, prog, setAct } from './ctx.ts';
import { angDiff, clamp, dist, gauss, len, lerp } from './math.ts';
import {
  crossBall, crossing, CUT, flightTime, laneClear, longTo, passMargin, passTo, pickMate, planThrough, playThrough, startOneTwo, throwTo,
} from './passing.ts';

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
function launch(p: PlayerState, vx: number, vy: number, vz: number, kind: KickKind, target: number, spin?: { x: number; y: number; z: number }): void {
  const { s } = ctx;
  const b = s.ball;
  dropBuffer(p);
  b.offside = offsideMask(p);
  b.owner = -1;
  b.lastTouch = p.id;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  if (spin) {
    b.wx = spin.x;
    b.wy = spin.y;
    b.wz = spin.z;
  } else {
    rollSpin(b);
    b.wy = 0;
  }
  b.kind = kind;
  b.kickT = 0;
  b.target = target;
  b.noTouch = p.id;
  b.noTouchT = 0.45;
  b.shooter = SHOTS.includes(kind) ? p.id : -1;
  touched(p);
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

/** Book-keeping for every contact: which foot it was, and a new number for the random errors. */
export function touched(p: PlayerState): void {
  const b = ctx.s.ball;
  b.touches++;
  p.touchT = 0;
  const across = (b.z - p.z) * Math.cos(p.heading) - (b.x - p.x) * Math.sin(p.heading);
  if (Math.abs(across) > 0.08) p.foot = across > 0 ? 1 : -1;
}

/** Normal random number for the present touch. */
export const slip = (p: PlayerState, salt: number): number => gauss(ctx.cfg.seed, ctx.s.ball.touches, p.id, salt);

export function pressure(p: PlayerState): number {
  return clamp(1 - (nearestOpponent(p).d - 0.8) / 2.4, 0, 1);
}

/**
 * How awkward the ball and the body are for a clean strike, in radians of extra error.
 * A ball at rest beside a standing player costs nothing.
 */
function awkward(p: PlayerState, dir: number): number {
  const { s } = ctx;
  const b = s.ball;
  if (s.phase !== 'play') return 0;
  const turn = Math.abs(angDiff(dir, p.heading));
  const closing = len(b.vx - p.vx, b.vz - p.vz);
  const far = dist(p.x, p.z, b.x, b.z);
  return (
    pressure(p) * 0.022 +
    turn * 0.016 +
    // Running flat out, the standing foot cannot be planted.
    Math.max(0, len(p.vx, p.vz) - 5) * 0.004 +
    // First time: the ball still moves against the foot, or bounces.
    clamp((closing - 5) / 20, 0, 1) * 0.034 +
    (b.y > 0.3 && b.y < 1.15 ? 0.016 + Math.min(0.02, Math.abs(b.vy) * 0.003) : 0) +
    Math.max(0, far - 0.75) * 0.05 +
    Math.max(0, 45 - p.stamina) * 0.0003
  );
}

/** Aim error in radians for a kick towards dir. */
function wobble(p: PlayerState, dir: number, rating: number, base: number, salt: number, ease = 1): number {
  return slip(p, salt) * (base + (99 - rating) * 0.0006 + awkward(p, dir) * ease) * aimError(p.side);
}

/** Multiplies the errors of a pass: 1 at a rating of 74, half at 87, double at 61. */
const passError = (p: PlayerState): number => Math.min(2.4, 2 ** ((74 - info(p).ratings.passing) / 13));

/** Rolling pass towards a point with launch speed v0. */
export function groundPass(p: PlayerState, tx: number, tz: number, v0: number, kind: KickKind, target: number): void {
  const b = ctx.s.ball;
  let dir = Math.atan2(tz - b.z, tx - b.x);
  const err = passError(p);
  dir += wobble(p, dir, info(p).ratings.passing, 0.014, 1, 0.55) * err;
  const v = v0 * (1 + slip(p, 2) * 0.03 * err);
  launch(p, Math.cos(dir) * v, 0, Math.sin(dir) * v, kind, target);
}

/** Lofted ball that lands at the target after time t. back and side are spin in rad/s, see kickSpin. */
export function loft(
  p: PlayerState, tx: number, tz: number, t: number, kind: KickKind, target: number, landY = BALL_R, back = 0, side = 0,
): void {
  const b = ctx.s.ball;
  const dir = Math.atan2(tz - b.z, tx - b.x);
  const d = Math.max(2, dist(b.x, b.z, tx, tz));
  // Throws are made with the hands.
  const err = kind === 'throw' ? 1 : passError(p);
  const spin = kickSpin(Math.cos(dir), Math.sin(dir), back, side);
  const v = aimAt(b, b.x + Math.cos(dir) * d, landY, b.z + Math.sin(dir) * d, t, spin);
  const turn = wobble(p, dir, info(p).ratings.passing, 0.01, 3, 0.55) * err;
  const c = Math.cos(turn);
  const n = Math.sin(turn);
  const f = 1 + slip(p, 4) * 0.02 * err;
  launch(p, (v.vx * c - v.vz * n) * f, v.vy * (1 + slip(p, 8) * 0.01 * err), (v.vx * n + v.vz * c) * f, kind, target, spin);
}

export function shoot(p: PlayerState, aimZ: number, aimY: number, power: number, kind: 'shot' | 'finesse' | 'chip' | 'header'): void {
  const { s } = ctx;
  const b = s.ball;
  const r = info(p).ratings;
  const gx = HX * s.attack[p.side];
  const d = Math.max(1, dist(b.x, b.z, gx, aimZ));
  const dir = Math.atan2(aimZ - b.z, gx - b.x);
  const cx = Math.cos(dir);
  const cz = Math.sin(dir);
  let v: number;
  let base = 0.025;
  let spin = kickSpin(cx, cz, 0, 0);
  if (kind === 'finesse') {
    v = 18.5 + power * 6 + (r.shooting - 60) * 0.05;
    base = 0.021;
    // Curl towards the far post: start outside the line and bend back to it.
    const side = Math.sign(b.z - aimZ) * Math.sign(gx) || 1;
    spin = kickSpin(cx, cz, 4, 52 * side * clamp(d / 16, 0.5, 1));
  } else if (kind === 'header') {
    v = 10.5 + power * 7;
    base = 0.04;
  } else {
    v = 19.5 + power * 10.5 + (r.shooting - 60) * 0.1;
    base += Math.max(0, power - 0.8) * 0.09;
    // Struck through the middle it stays true. Hit very hard, it dips a little.
    spin = kickSpin(cx, cz, -14 * power, slip(p, 9) * 6);
  }
  // Direct free kicks are struck slower so they can climb over a wall.
  if (s.phase === 'freekick') v = Math.min(v, 18 + power * 6.5);
  s.stats[p.side].shots++;
  const turn = wobble(p, dir, r.shooting, kind === 'chip' ? 0.015 : base, 5, 0.75);
  if (kind === 'chip') {
    const t = clamp(1.25 + d * 0.022, 1.45, 2);
    // Half power drops the ball just under the bar. A tap falls short and a full charge can fly over.
    const l = d * (1 + (power - 0.5) * 0.34);
    spin = kickSpin(cx, cz, 30, 0);
    const k = aimAt(b, b.x + cx * l, 0.9, b.z + cz * l, t, spin);
    send(p, k, turn, slip(p, 6) * 0.02 * aimError(p.side), 'chip', spin);
    return;
  }
  // Next to the goal a small rise would need a steep kick, which nobody manages at that speed.
  const y = clamp(aimY, Math.max(BALL_R + 0.02, b.y - d * 0.6), b.y + d * 0.38);
  const k = aimAt(b, gx, y, aimZ, d / v, spin, v);
  // Leaning back into a full-power shot lifts it.
  const lean = kind === 'shot' ? Math.max(0, power - 0.8) * 0.17 : 0;
  const rise = (slip(p, 6) * (0.014 + awkward(p, dir) * 0.6 + (99 - r.shooting) * 0.0004) + Math.abs(slip(p, 10)) * lean) * aimError(p.side);
  if (kind === 'header') s.stats[p.side].passes--; // launch counts headers as passes
  send(p, k, turn, rise, kind, spin);
  b.shooter = p.id;
}

/** Launch a solved kick, turned sideways and upwards by the kicker's errors. */
function send(p: PlayerState, k: { vx: number; vy: number; vz: number }, turn: number, rise: number, kind: KickKind, spin: { x: number; y: number; z: number }): void {
  const flat = len(k.vx, k.vz);
  const v = Math.sqrt(flat * flat + k.vy * k.vy);
  const a = Math.atan2(k.vz, k.vx) + turn;
  // From a ball on the ground nothing goes downwards.
  const low = ctx.s.ball.y < 0.3 ? 0 : -0.9;
  const up = clamp(Math.atan2(k.vy, flat) + rise, low, 1.2);
  launch(p, Math.cos(a) * Math.cos(up) * v, Math.sin(up) * v, Math.sin(a) * Math.cos(up) * v, kind, -1, spin);
}

export function clearBall(p: PlayerState, dir: number): void {
  const b = ctx.s.ball;
  const a = dir + slip(p, 7) * 0.12;
  const c = Math.cos(a);
  const z = Math.sin(a);
  launch(p, c * 22, b.y > 1.1 ? 6 : 10.5, z * 22, b.y > 1.1 ? 'header' : 'clear', -1, kickSpin(c, z, 18, 0));
}

/**
 * Knock a loose ball without starting a kick action, for blocks, parries and pokes.
 * A rebound is not played on purpose, so attackers who were offside at the kick stay offside.
 */
export function deflect(p: PlayerState, vx: number, vy: number, vz: number, rebound = false): void {
  const b = ctx.s.ball;
  if (!rebound) judgeOffside(p);
  b.owner = -1;
  b.vx = vx;
  b.vy = vy;
  b.vz = vz;
  b.wx = b.wy = b.wz = 0;
  b.kind = 'touch';
  b.kickT = 0;
  b.target = -1;
  // A touch by the shooter's own side is a new ball, not the same shot.
  if (b.shooter >= 0 && ctx.s.players[b.shooter].side === p.side) b.shooter = -1;
  b.lastTouch = p.id;
  b.noTouch = p.id;
  b.noTouchT = 0.3;
  touched(p);
  buildPath(b);
}

/** A defender who plays the ball on purpose ends the offside. An attacker's touch judges it anew. */
export function judgeOffside(p: PlayerState): void {
  const b = ctx.s.ball;
  if (b.offside === 0) return;
  const flagged = (b.offside & 0x7ff) !== 0 ? 0 : 1;
  b.offside = p.side === flagged ? offsideMask(p) : 0;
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
    // A head cannot send it any further than this.
    const m = pickMate(p, dir, d.any, power * 0.5, 'pass', 19);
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
      loft(p, clamp(b.x + Math.cos(dir) * l, -HX + 1, HX - 1), clamp(b.z + Math.sin(dir) * l, -HZ + 1, HZ - 1), flightTime(l), 'long', -1, BALL_R, 26);
    }
    return;
  }
  if (key === Key.Through && !(mods & Key.ModZ)) {
    const ask = { dir: d.any ? dir : NaN, power, lofted: (mods & Key.ModQ) !== 0 };
    let plan = planThrough(p, ask);
    // It would be cut out there. Look for another depth, then over their heads instead of between them, or the reverse.
    for (const lofted of [ask.lofted, !ask.lofted]) {
      if (plan && plan.margin > CUT) break;
      const other = planThrough(p, { ...ask, power: -1, lofted });
      if (other && (!plan || other.margin > Math.max(plan.margin, CUT))) plan = other;
    }
    // Still nothing on: to feet, if at least that is safe.
    const mate = plan && plan.margin <= CUT ? pickMate(p, dir, d.any, power, 'pass') : null;
    if (plan && !(mate && passMargin(p, mate, power) > Math.max(plan.margin, CUT))) {
      playThrough(p, plan);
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
    groundPass(p, clamp(b.x + Math.cos(dir) * l, -HX - 1, HX + 1), clamp(b.z + Math.sin(dir) * l, -HZ - 1, HZ + 1), rollSpeed(l, 2.5), 'pass', -1);
  }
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
