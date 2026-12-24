import type { PlayerState } from '../types.ts';
import { Act } from '../types.ts';
import { BOX_X, BOX_Z, HX, HZ } from '../constants.ts';
import { rollArrive, rollSpeed } from './ball.ts';
import { ctx, info, nearestOpponent, prog, sprintSpeed, stuckFor, travel } from './ctx.ts';
import { groundPass, loft } from './kicks.ts';
import { angDiff, clamp, dist, len, lerp, segDist } from './math.ts';

/* ---------------- can it be cut out? ---------------- */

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

/** Defenders see a pass this long after it is played. */
const READ = 0.22;

/** Ball times at evenly spaced points of the lane being checked. OVER marks a point where the ball is too high for anyone. */
const LANE_N = 8;
const OVER = -99;
const laneT = new Float64Array(LANE_N + 1);

/** Opponents of the passer as numbers, so that a search over many lanes stays cheap. Filled by scout. */
const foes = Array.from({ length: 11 }, () => ({ x: 0, z: 0, vx: 0, vz: 0, v: 8, wait: 0, reach: 0.75 }));
let foeN = 0;

function scout(p: PlayerState): void {
  foeN = 0;
  const first = p.side === 0 ? 11 : 0;
  for (let i = first; i < first + 11; i++) {
    const o = ctx.s.players[i];
    if (o.off || o.act === Act.Down) continue;
    const f = foes[foeN++];
    f.x = o.x;
    f.z = o.z;
    f.vx = o.vx;
    f.vz = o.vz;
    f.v = sprintSpeed(o) * 0.96;
    // Somebody who stands at the passer's feet is in the way before he can think about it.
    f.wait = Math.min(READ, dist(o.x, o.z, ctx.s.ball.x, ctx.s.ball.z) * 0.07) + stuckFor(o);
    f.reach = o.slot === 0 ? 1 : 0.75;
  }
}

/**
 * By how many seconds the ball beats every opponent along its way. Negative when somebody cuts it out. Lanes below
 * the given margin are of no use to the caller, so the search stops there. Needs scout and laneT first.
 */
function laneMargin(tx: number, tz: number, enough: number): number {
  const b = ctx.s.ball;
  const wx = tx - b.x;
  const wz = tz - b.z;
  const long2 = wx * wx + wz * wz || 1;
  let least = 3;
  for (let i = 0; i < foeN; i++) {
    const f = foes[i];
    // Too far from every point of the lane to matter.
    const room = f.v * (laneT[LANE_N] + least) + 1.5;
    if (segDist(f.x, f.z, b.x, b.z, tx, tz) > room) continue;
    // The evenly spaced points, and the point of the lane that is closest to him.
    const foot = clamp(((f.x - b.x) * wx + (f.z - b.z) * wz) / long2, 0, 1);
    for (let n = 0; n <= LANE_N; n++) {
      let w = n / LANE_N;
      let at = laneT[n];
      if (n === 0) {
        w = foot;
        const k = Math.min(LANE_N - 1, Math.floor(w * LANE_N));
        const a = laneT[k];
        const c = laneT[k + 1];
        at = a === OVER || c === OVER ? (w * LANE_N - k < 0.5 ? a : c) : a + (c - a) * (w * LANE_N - k);
      }
      if (at === OVER) continue;
      const dx = b.x + wx * w - f.x;
      const dz = b.z + wz * w - f.z;
      const l = Math.sqrt(dx * dx + dz * dz) || 1e-6;
      const d = l - f.reach;
      let t = f.wait - at;
      // The same estimate as travel().
      if (d > 0) t += d / f.v + clamp((f.v - (f.vx * dx + f.vz * dz) / l) / 22, 0, 0.8) * Math.min(1, d / 2.5);
      if (t < least) least = t;
    }
    if (least < enough) return least;
  }
  return least;
}

/** Seconds to spare on a pass that rolls to a point and starts at speed v0. */
function groundMargin(tx: number, tz: number, v0: number, enough = -3): number {
  const d = dist(ctx.s.ball.x, ctx.s.ball.z, tx, tz);
  for (let n = 0; n <= LANE_N; n++) laneT[n] = Math.min(9, rollArrive(v0, (d * n) / LANE_N));
  return laneMargin(tx, tz, enough);
}

/** The same for a ball through the air, which can only be reached while it climbs and where it comes down. */
function loftMargin(tx: number, tz: number, t: number, enough = -3): number {
  for (let n = 0; n <= LANE_N; n++) {
    const w = n / LANE_N;
    laneT[n] = 4.9 * t * t * w * (1 - w) > 2.4 ? OVER : t * w;
  }
  return laneMargin(tx, tz, enough);
}

/* ---------------- who is meant? ---------------- */

type PickMode = 'pass' | 'long';

/** Team-mate that best fits an aim direction and the power used. */
export function pickMate(p: PlayerState, dir: number, aimed: boolean, power: number, mode: PickMode, far = 99): PlayerState | null {
  const { s } = ctx;
  const b = s.ball;
  const want = mode === 'long' ? lerp(18, 58, power) : lerp(7, 34, power);
  let best: PlayerState | null = null;
  let bestCost = 1e9;
  scout(p);
  const from = p.side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const m = s.players[i];
    if (m === p || m.off || m.act === Act.Down) continue;
    const d = dist(b.x, b.z, m.x, m.z);
    if (d < 2.5 || d > far || (mode === 'long' && d < 11)) continue;
    const off = Math.abs(angDiff(Math.atan2(m.z - b.z, m.x - b.x), dir));
    if (off > (aimed ? 0.95 : 1.5)) continue;
    let cost = off * (aimed ? 2.1 : 0.7) + Math.abs(d - want) * (power < 0.25 ? 0.018 : 0.032);
    // A man who cannot be reached is hardly the one meant.
    if (mode === 'pass') cost += clamp(0.25 - planPass(p, m, clamp(power, 0.15, 0.8)).margin, 0, 1.2) * (aimed ? 0.9 : 1.6);
    if (prog(p.side, m.x) > ctx.line[p.side] + 0.25) cost += 0.6;
    if (m.slot === 0) cost += 0.55;
    if (cost < bestCost) {
      bestCost = cost;
      best = m;
    }
  }
  return best;
}

/** Where a player will be after time t if he keeps going. Nobody keeps one direction for long. */
const ahead = (v: number, t: number): number => v * (Math.min(t, 1) + Math.max(0, t - 1) * 0.5);

/* ---------------- passes to a man ---------------- */

/** Launch speed of a firm pass over distance d. */
const firm = (d: number, arrive: number): number => clamp(rollSpeed(d, arrive), 7, 27);

/** Speed at which a pass should reach the receiver. More power zips it in, which also makes it harder to control. */
function arrival(p: PlayerState, power: number): number {
  return 7 + power * 4.6 + clamp((info(p).ratings.passing - 72) * 0.04, -1, 0.7);
}

interface PassPlan {
  x: number;
  z: number;
  v0: number;
  margin: number;
}

/** How a pass to this team-mate is played: zipped in harder when an opponent could step in between. Needs scout first. */
function planPass(p: PlayerState, m: PlayerState, power: number): PassPlan {
  const b = ctx.s.ball;
  let best: PassPlan | null = null;
  for (let hard = 0; hard <= 5; hard += 2.5) {
    const arrive = arrival(p, power) + hard;
    const at = meetPoint(p, m, arrive);
    const v0 = firm(dist(b.x, b.z, at.x, at.z), arrive);
    const margin = groundMargin(at.x, at.z, v0);
    if (!best || margin > best.margin + 0.04) best = { x: at.x, z: at.z, v0, margin };
    if (margin > 0.3) break;
  }
  return best as PassPlan;
}

/** Point where a rolling pass meets the receiver, on the side away from his marker. */
function meetPoint(p: PlayerState, m: PlayerState, arrive: number): { x: number; z: number } {
  const b = ctx.s.ball;
  let x = m.x;
  let z = m.z;
  // Three rounds are enough: the lead changes the distance only a little.
  for (let i = 0; i < 3; i++) {
    const v0 = firm(dist(b.x, b.z, x, z), arrive);
    const t = Math.min(3, rollArrive(v0, dist(b.x, b.z, x, z)));
    x = m.x + ahead(m.vx, t) * 0.92;
    z = m.z + ahead(m.vz, t) * 0.92;
  }
  const { d, o } = nearestOpponent(m);
  if (o && d < 3 && d > 0.1) {
    x += ((m.x - o.x) / d) * 0.45;
    z += ((m.z - o.z) / d) * 0.45;
  }
  return { x: clamp(x, -HX + 0.8, HX - 0.8), z: clamp(z, -HZ + 0.8, HZ - 0.8) };
}

export function passTo(p: PlayerState, m: PlayerState, power: number): void {
  scout(p);
  const a = planPass(p, m, power);
  groundPass(p, a.x, a.z, a.v0, 'pass', m.id);
}

/** Seconds to spare on a pass to this team-mate. */
export function passMargin(p: PlayerState, m: PlayerState, power: number): number {
  scout(p);
  return planPass(p, m, power).margin;
}

/** Seconds in the air of a pass over distance d, high enough to clear a man on the way. */
export const flightTime = (d: number): number => clamp(1.02 + d * 0.027, 1.2, 2.5);

/** Point where a ball in the air meets a running team-mate. */
function landing(m: PlayerState): { x: number; z: number; t: number } {
  const b = ctx.s.ball;
  let x = m.x;
  let z = m.z;
  let t = 1;
  for (let i = 0; i < 3; i++) {
    t = flightTime(dist(b.x, b.z, x, z));
    x = clamp(m.x + ahead(m.vx, t) * 0.9, -HX + 2, HX - 2);
    z = clamp(m.z + ahead(m.vz, t) * 0.9, -HZ + 1, HZ - 1);
  }
  return { x, z, t };
}

export function longTo(p: PlayerState, m: PlayerState): void {
  const at = landing(m);
  loft(p, at.x, at.z, at.t, 'long', m.id, 0.5, 26);
}

export function longMargin(p: PlayerState, m: PlayerState): number {
  scout(p);
  const at = landing(m);
  return loftMargin(at.x, at.z, at.t);
}

/* ---------------- through balls ---------------- */

export interface Through {
  mate: PlayerState;
  x: number;
  z: number;
  /** Seconds the runner needs to get there. */
  run: number;
  /** Launch speed on the ground, or flight time through the air. */
  v: number;
  lofted: boolean;
  /** Seconds by which the runner and the ball beat every opponent. */
  margin: number;
  score: number;
}

export interface ThroughWish {
  /** Direction of the arrows, or NaN. */
  dir: number;
  /** 0..1 chooses the depth. Negative: whatever fits best. */
  power: number;
  lofted: boolean;
  /** Only this team-mate. */
  mate?: PlayerState;
}

/** With less time to spare than this an opponent will get to the ball first. */
export const CUT = 0.05;

const LEADS = [3.5, 6, 9, 12, 15.5, 19.5, 24];
const TURNS = [0, 0.3, -0.3, 0.65, -0.65];

/** Launch speed at which a rolling ball covers d in time t, within what a foot can do. */
function paceFor(d: number, t: number): number {
  let lo = rollSpeed(d, 2.6);
  // Harder than this nobody could take it in his stride.
  let hi = Math.min(25, rollSpeed(d, 12.5));
  if (lo >= hi || rollArrive(hi, d) > t) return hi;
  if (rollArrive(lo, d) < t) return lo;
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2;
    if (rollArrive(mid, d) > t) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Search the space ahead of a runner for the best place to put the ball. */
function planFor(p: PlayerState, m: PlayerState, w: ThroughWish): Through | null {
  const { s } = ctx;
  const b = s.ball;
  const fwd = s.attack[p.side];
  const u = prog(p.side, m.x);
  const speed = len(m.vx, m.vz);
  // Straight ahead, bent towards where he already runs.
  const base = Math.atan2(clamp(m.vz * 0.12, -0.6, 0.6), fwd * (1 + Math.max(0, speed * 0.05)));
  const stuck = stuckFor(m);
  let best: Through | null = null;
  for (const lead of LEADS) {
    if (w.power >= 0 && Math.abs(lead - lerp(4, 20, w.power)) > 6.5) continue;
    for (const turn of TURNS) {
      const a = base + turn;
      const x = m.x + Math.cos(a) * lead;
      const z = m.z + Math.sin(a) * lead;
      if (Math.abs(x) > HX - 2 || Math.abs(z) > HZ - 1.2) continue;
      const d = dist(b.x, b.z, x, z);
      if (d < 4 || d > (w.lofted ? 55 : 42)) continue;
      const off = Number.isNaN(w.dir) ? 0 : Math.abs(angDiff(Math.atan2(z - b.z, x - b.x), w.dir));
      if (off > 1) continue;
      const run = stuck + travel(m, x - m.x, z - m.z, 0.5);
      let v: number;
      let t: number;
      let margin: number;
      if (w.lofted) {
        t = clamp(run, flightTime(d) * 0.94, flightTime(d) * 1.2);
        v = t;
        margin = loftMargin(x, z, t, -1.2);
      } else {
        v = paceFor(d, run);
        t = rollArrive(v, d);
        margin = groundMargin(x, z, v, -1.2);
      }
      // He should reach the ball in his stride, not wait for it. Defenders use every moment it lies there.
      const late = Math.max(0, run - t);
      margin -= late;
      const slack = Math.max(0, t - run);
      const score = clamp(margin, -1.2, 0.9) * 1.5 + clamp((prog(p.side, x) - u) / 24, 0, 1) * 0.55 - Math.abs(z) * 0.006
        - Math.abs(turn) * 0.12 - slack * 0.45 - off * 0.9 - (margin < CUT ? 1.2 : 0) - (w.power < 0 ? 0 : Math.abs(lead - lerp(4, 20, w.power)) * 0.05);
      if (!best || score > best.score) best = { mate: m, x, z, run, v, lofted: w.lofted, margin, score };
    }
  }
  return best;
}

/** The most promising through ball, or null when nobody can run onto one. */
export function planThrough(p: PlayerState, w: ThroughWish): Through | null {
  const { s } = ctx;
  let best: Through | null = null;
  scout(p);
  const from = p.side === 0 ? 1 : 12;
  for (let i = from; i < from + 10; i++) {
    const m = s.players[i];
    if (m === p || m.off || m.act === Act.Down || (w.mate && w.mate !== m)) continue;
    const u = prog(p.side, m.x);
    // Nobody plays in a man who stands offside while another one is on.
    const offside = u > ctx.line[p.side] + 0.25 ? 1.1 : 0;
    // Without arrows only men who can get behind the defence are worth the search.
    if (u < Math.max(prog(p.side, p.x) - 14, Number.isNaN(w.dir) ? ctx.line[p.side] - 15 : -HX)) continue;
    const plan = planFor(p, m, w);
    if (!plan) continue;
    plan.score -= offside;
    // Towards the arrows the man counts as well as the space.
    if (!Number.isNaN(w.dir)) {
      const off = Math.abs(angDiff(Math.atan2(m.z - s.ball.z, m.x - s.ball.x), w.dir));
      if (off > 1.05) continue;
      plan.score -= off * 0.7;
    }
    if (!best || plan.score > best.score) best = plan;
  }
  return best;
}

export function playThrough(p: PlayerState, t: Through): void {
  t.mate.runT = t.run + 0.7;
  t.mate.runX = t.x;
  t.mate.runZ = t.z;
  if (t.lofted) loft(p, t.x, t.z, t.v, 'loftThrough', t.mate.id, 0.25, 34);
  else groundPass(p, t.x, t.z, t.v, 'through', t.mate.id);
}

/* ---------------- crosses ---------------- */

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
  // The ball swings away from the keeper, towards the men who run in.
  const swing = 26 * Math.sign(p.z || 1) * fwd;
  if (best) {
    const tx = clamp(best.x + best.vx * t * 0.5 + fwd * 1.2, -HX + 3, HX - 3);
    const tz = best.z + best.vz * t * 0.5;
    loft(p, tx, tz, t, 'cross', best.id, 1.7, 8, swing);
  } else loft(p, fwd * (HX - 8.5), far * lerp(-3, 8, power), t, 'cross', -1, 1.6, 8, swing);
}

/* ---------------- throws and combinations ---------------- */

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
