import type { BallState } from '../types.ts';
import {
  BALL_R, DRAG_FAST, DRAG_FROM, DRAG_SLOW, DRAG_TO, DT, FRAME_BOUNCE, GOAL_H, GOAL_HALF, GRAVITY, GRIP, HX, MAGNUS, POST_R,
  ROLL_A, ROLL_K, SLIDE, SPIN_LOSS,
} from '../constants.ts';
import { clamp, len } from './math.ts';

export type Moving = Pick<BallState, 'x' | 'y' | 'z' | 'vx' | 'vy' | 'vz' | 'wx' | 'wy' | 'wz'>;

export const still = (): Moving => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 });

export function copyBall(to: Moving, from: Moving): void {
  to.x = from.x;
  to.y = from.y;
  to.z = from.z;
  to.vx = from.vx;
  to.vy = from.vy;
  to.vz = from.vz;
  to.wx = from.wx;
  to.wy = from.wy;
  to.wz = from.wz;
}

const ghost = still();

/** Slower than this after a bounce, the ball stays down. */
const SETTLE = 0.75;

/** Air drag, gravity and Magnus force for one step. Ignores the ground. */
function fly(b: Moving, dt: number): void {
  const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
  const share = clamp((v - DRAG_FROM) / (DRAG_TO - DRAG_FROM), 0, 1);
  const k = (DRAG_SLOW + (DRAG_FAST - DRAG_SLOW) * share) * v;
  const ax = MAGNUS * (b.wy * b.vz - b.wz * b.vy) - k * b.vx;
  const ay = MAGNUS * (b.wz * b.vx - b.wx * b.vz) - k * b.vy - GRAVITY;
  const az = MAGNUS * (b.wx * b.vy - b.wy * b.vx) - k * b.vz;
  b.x += (b.vx + ax * dt * 0.5) * dt;
  b.y += (b.vy + ay * dt * 0.5) * dt;
  b.z += (b.vz + az * dt * 0.5) * dt;
  b.vx += ax * dt;
  b.vy += ay * dt;
  b.vz += az * dt;
  const keep = 1 - SPIN_LOSS * dt;
  b.wx *= keep;
  b.wy *= keep;
  b.wz *= keep;
}

/**
 * Friction where the ball meets the ground. It slows the slip at the contact point by trading speed for spin:
 * backspin checks a pass, topspin shoots it on. The factor 2.5 follows from a hollow sphere.
 */
function rub(b: Moving, most: number): void {
  const ux = b.vx + b.wz * BALL_R;
  const uz = b.vz - b.wx * BALL_R;
  const u = len(ux, uz);
  if (u < 1e-4) return;
  const j = Math.min(most, u / 2.5) / u;
  b.vx -= ux * j;
  b.vz -= uz * j;
  b.wz -= (1.5 * ux * j) / BALL_R;
  b.wx += (1.5 * uz * j) / BALL_R;
}

/** Advance a free ball. Returns the impact speed when it bounces, else 0. */
export function stepBall(b: Moving, dt: number): number {
  if (b.y > BALL_R + 0.003 || b.vy > 0.15) {
    fly(b, dt);
    if (b.y > BALL_R) return 0;
    b.y = BALL_R;
    const impact = -b.vy;
    if (impact <= 0) return 0;
    // Grass swallows more of a hard impact than of a soft one.
    const e = clamp(0.68 - 0.012 * impact, 0.45, 0.66);
    b.vy = impact * e > SETTLE ? impact * e : 0;
    rub(b, GRIP * (1 + e) * impact);
    b.wy *= 0.8;
    return impact;
  }
  b.y = BALL_R;
  b.vy = 0;
  const x0 = b.vx;
  const z0 = b.vz;
  rub(b, SLIDE * GRAVITY * dt);
  const v = len(b.vx, b.vz);
  if (v > 0) {
    const k = Math.max(0, 1 - ((ROLL_A + ROLL_K * v * v) * dt) / v);
    b.vx *= k;
    b.vz *= k;
    b.wx *= k;
    b.wz *= k;
    // Side spin still bends a rolling ball a little.
    const a = MAGNUS * 0.6 * b.wy * dt;
    const vx = b.vx + a * b.vz;
    b.vz -= a * b.vx;
    b.vx = vx;
  }
  b.wy *= 1 - 1.1 * dt;
  b.x += (x0 + b.vx) * 0.5 * dt;
  b.z += (z0 + b.vz) * 0.5 * dt;
  return 0;
}

/** Give the ball the spin of a clean roll at its present speed. */
export function rollSpin(b: Moving, share = 1): void {
  b.wx = (b.vz / BALL_R) * share;
  b.wz = (-b.vx / BALL_R) * share;
}

/** Launch speed that takes a ball on the ground over distance d in time t. share is the part of a clean roll it starts with. */
export function rollTo(d: number, t: number, share: number): number {
  const n = Math.max(1, Math.round(t / DT));
  let v = d / t + 1.2;
  for (let i = 0; i < 4; i++) {
    ghost.x = ghost.z = ghost.vy = ghost.vz = ghost.wx = ghost.wy = 0;
    ghost.y = BALL_R;
    ghost.vx = v;
    ghost.wz = (-v / BALL_R) * share;
    for (let k = 0; k < n; k++) stepBall(ghost, t / n);
    v += (d - ghost.x) / t;
  }
  return Math.max(0, v);
}

/* ---------------- the goal frame ---------------- */

/** First time in 0..1 at which a point moving by (dx, dy) gets within r of the origin, or 2. */
function reach(ox: number, oy: number, dx: number, dy: number, r: number): number {
  const a = dx * dx + dy * dy;
  const b = ox * dx + oy * dy;
  const c = ox * ox + oy * oy - r * r;
  if (b >= 0 || a < 1e-12) return 2;
  if (c <= 0) return 0;
  const q = b * b - a * c;
  return q < 0 ? 2 : (-b - Math.sqrt(q)) / a;
}

/** Bounce off posts and bar on the way from the given point. Returns the impact speed, or 0. */
export function hitFrame(b: Moving, px: number, py: number, pz: number): number {
  if (Math.abs(b.x) < HX - 0.5 && Math.abs(px) < HX - 0.5) return 0;
  const g = Math.sign(b.x) * HX;
  const r = BALL_R + POST_R;
  const dx = b.x - px;
  const dy = b.y - py;
  const dz = b.z - pz;
  const side = Math.sign(pz + dz * 0.5) || 1;
  let t = reach(px - g, pz - side * GOAL_HALF, dx, dz, r);
  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (t <= 1 && py + dy * t < GOAL_H + POST_R) {
    nx = px + dx * t - g;
    nz = pz + dz * t - side * GOAL_HALF;
  } else t = 2;
  const tb = reach(px - g, py - GOAL_H, dx, dy, r);
  if (tb < t && tb <= 1 && Math.abs(pz + dz * tb) < GOAL_HALF + POST_R) {
    t = tb;
    nx = px + dx * t - g;
    ny = py + dy * t - GOAL_H;
    nz = 0;
  }
  if (t > 1) return 0;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  const into = -(b.vx * nx + b.vy * ny + b.vz * nz);
  if (into <= 0) return 0;
  const j = (1 + FRAME_BOUNCE) * into;
  b.vx = (b.vx + j * nx) * 0.96;
  b.vy = (b.vy + j * ny) * 0.96;
  b.vz = (b.vz + j * nz) * 0.96;
  b.wx *= 0.4;
  b.wy *= 0.4;
  b.wz *= 0.4;
  const rest = (1 - t) * DT;
  b.x = px + dx * t + nx * 1e-3 + b.vx * rest;
  b.y = Math.max(BALL_R, py + dy * t + ny * 1e-3 + b.vy * rest);
  b.z = pz + dz * t + nz * 1e-3 + b.vz * rest;
  return into;
}

/* ---------------- looking ahead ---------------- */

export const PATH_N = 36;
export const PATH_DT = 0.1;
const PATH_STEPS = Math.round(PATH_DT / DT);

/** Sampled future of a free ball. Rebuilt every tick, so it is not part of the state. */
export const path = {
  x: new Float64Array(PATH_N),
  y: new Float64Array(PATH_N),
  z: new Float64Array(PATH_N),
};

/** Uses the steps of the match itself, so the ball really goes where everyone expects it. */
export function buildPath(b: Moving): void {
  copyBall(ghost, b);
  for (let i = 0; i < PATH_N; i++) {
    path.x[i] = ghost.x;
    path.y[i] = ghost.y;
    path.z[i] = ghost.z;
    for (let n = 0; n < PATH_STEPS; n++) stepBall(ghost, DT);
  }
}

/** Launch speed for a rolling ball that covers d and still has speed v1. */
export function rollSpeed(d: number, v1: number): number {
  return Math.sqrt(((ROLL_A + ROLL_K * v1 * v1) * Math.exp(2 * ROLL_K * d) - ROLL_A) / ROLL_K);
}

const ROLL_Q = Math.sqrt(ROLL_K / ROLL_A);

/** Time in which a rolling ball slows from v0 to v1. */
export function rollTime(v0: number, v1: number): number {
  return (Math.atan(v0 * ROLL_Q) - Math.atan(v1 * ROLL_Q)) / Math.sqrt(ROLL_A * ROLL_K);
}

/** Distance and speed of a rolling ball after time t. */
export function rollAfter(v0: number, t: number): { d: number; v: number } {
  const angle = Math.atan(v0 * ROLL_Q) - t * Math.sqrt(ROLL_A * ROLL_K);
  const v = angle <= 0 ? 0 : Math.tan(angle) / ROLL_Q;
  return { d: Math.log((ROLL_A + ROLL_K * v0 * v0) / (ROLL_A + ROLL_K * v * v)) / (2 * ROLL_K), v };
}

/** Time a rolling ball needs for distance d, or Infinity when it stops before. */
export function rollArrive(v0: number, d: number): number {
  const q = ((ROLL_A + ROLL_K * v0 * v0) * Math.exp(-2 * ROLL_K * d) - ROLL_A) / ROLL_K;
  return q <= 0 ? Infinity : rollTime(v0, Math.sqrt(q));
}

export interface Launch {
  vx: number;
  vy: number;
  vz: number;
}

/**
 * Launch velocity that brings a flying ball through a point after time t. It corrects its aim with the same steps
 * that move the real ball, so curl, dip and drag are all paid for. Any inaccuracy has to come from the kicker.
 * With a speed, the time adapts until the ball leaves the foot that fast.
 */
export function aimAt(from: Moving, x: number, y: number, z: number, t: number, spin: { x: number; y: number; z: number }, speed = 0): Launch {
  const v: Launch = { vx: (x - from.x) / t, vy: (y - from.y) / t + 0.5 * GRAVITY * t, vz: (z - from.z) / t };
  const rounds = speed > 0 ? 9 : 5;
  for (let i = 0; i < rounds; i++) {
    const n = Math.max(1, Math.round(t / DT));
    copyBall(ghost, from);
    Object.assign(ghost, v);
    ghost.wx = spin.x;
    ghost.wy = spin.y;
    ghost.wz = spin.z;
    for (let k = 0; k < n; k++) fly(ghost, t / n);
    v.vx += (x - ghost.x) / t;
    v.vy += (y - ghost.y) / t;
    v.vz += (z - ghost.z) / t;
    if (speed > 0 && i < rounds - 2) {
      const now = Math.sqrt(v.vx * v.vx + v.vy * v.vy + v.vz * v.vz);
      const next = clamp(t * clamp(now / speed, 0.6, 1.5), 0.02, 2.6);
      const c = t / next;
      // Keep the path while the time changes: speed scales, and gravity needs less or more lift.
      v.vy = (v.vy - 0.5 * GRAVITY * t) * c + 0.5 * GRAVITY * next;
      v.vx *= c;
      v.vz *= c;
      t = next;
    }
  }
  return v;
}

/** Spin axis for a kick towards (cx, cz): back lifts the ball, side bends it towards rising headings. */
export function kickSpin(cx: number, cz: number, back: number, side: number): { x: number; y: number; z: number } {
  return { x: -back * cz, y: -side, z: back * cx };
}
