import type { BallState } from '../types.ts';
import { AIR_DRAG, BALL_R, BOUNCE, BOUNCE_GRIP, GRAVITY, ROLL_DECEL, ROLL_DRAG } from '../constants.ts';
import { len } from './math.ts';

type Moving = Pick<BallState, 'x' | 'y' | 'z' | 'vx' | 'vy' | 'vz' | 'spin'>;

/** Advance a free ball. Returns the impact speed when it bounces, else 0. */
export function stepBall(b: Moving, dt: number): number {
  if (b.spin !== 0) {
    const a = b.spin * dt;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const vx = b.vx * c - b.vz * s;
    b.vz = b.vx * s + b.vz * c;
    b.vx = vx;
    b.spin *= 1 - 0.6 * dt;
  }
  let impact = 0;
  if (b.y > BALL_R + 0.004 || b.vy > 0.2) {
    const k = 1 - AIR_DRAG * dt;
    b.vx *= k;
    b.vz *= k;
    b.vy -= GRAVITY * dt;
    b.y += b.vy * dt;
    if (b.y <= BALL_R) {
      b.y = BALL_R;
      impact = -b.vy;
      if (impact > 1.1) b.vy = impact * BOUNCE;
      else b.vy = 0;
      b.vx *= BOUNCE_GRIP;
      b.vz *= BOUNCE_GRIP;
      b.spin *= 0.4;
    }
  } else {
    b.y = BALL_R;
    b.vy = 0;
    const v = len(b.vx, b.vz);
    if (v > 0) {
      const k = Math.max(0, 1 - ((ROLL_DECEL + ROLL_DRAG * v) * dt) / v);
      b.vx *= k;
      b.vz *= k;
    }
  }
  b.x += b.vx * dt;
  b.z += b.vz * dt;
  return impact;
}

export const PATH_N = 36;
export const PATH_DT = 0.1;

/** Sampled future of a free ball. Rebuilt every tick, so it is not part of the state. */
export const path = {
  x: new Float64Array(PATH_N),
  y: new Float64Array(PATH_N),
  z: new Float64Array(PATH_N),
};

const ghost: Moving = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 };

export function buildPath(b: BallState): void {
  ghost.x = b.x;
  ghost.y = b.y;
  ghost.z = b.z;
  ghost.vx = b.vx;
  ghost.vy = b.vy;
  ghost.vz = b.vz;
  ghost.spin = b.spin;
  for (let i = 0; i < PATH_N; i++) {
    path.x[i] = ghost.x;
    path.y[i] = ghost.y;
    path.z[i] = ghost.z;
    stepBall(ghost, PATH_DT / 2);
    stepBall(ghost, PATH_DT / 2);
  }
}

/** Rolling distance covered while slowing from v0 to v1. */
function rollDistance(v0: number, v1: number): number {
  const a = ROLL_DECEL;
  const k = ROLL_DRAG;
  return (v0 - v1) / k - (a / (k * k)) * Math.log((a + k * v0) / (a + k * v1));
}

/** Launch speed for a ground pass that covers d and arrives at speed v1. */
export function rollSpeed(d: number, v1: number): number {
  let lo = v1;
  let hi = 45;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (rollDistance(mid, v1) < d) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export function rollTime(v0: number, v1: number): number {
  return Math.log((ROLL_DECEL + ROLL_DRAG * v0) / (ROLL_DECEL + ROLL_DRAG * v1)) / ROLL_DRAG;
}

/** Horizontal launch speed that covers d in the air in time t. */
export const airSpeed = (d: number, t: number): number => (d * AIR_DRAG) / (1 - Math.exp(-AIR_DRAG * t));

/** Flight time over distance d at horizontal launch speed v. */
export function airTime(d: number, v: number): number {
  const q = 1 - (d * AIR_DRAG) / v;
  return q <= 0.05 ? 3 : -Math.log(q) / AIR_DRAG;
}
