import type { PlayerState, Side } from '../types.ts';
import { Act, Key } from '../types.ts';
import { BOX_X, BOX_Z, DT, GOAL_H, GOAL_HALF, HX, HZ, PEN_X } from '../constants.ts';
import { path, PATH_DT, PATH_N } from './ball.ts';
import {
  ctx, free, hasBall, info, jogSpeed, meet, nearestOpponent, ownerSide, passInFlight, prog, setAct, skill, sprintSpeed,
} from './ctx.ts';
import {
  clearBall, crossBall, crossing, flightTime, goalDistance, laneClear, loft, longTo, passTo, shoot, shotValue, startOneTwo,
  throughTo, throwTo,
} from './kicks.ts';
import { angDiff, clamp, dist, gauss, len, lerp, rnd } from './math.ts';
import { goTo, halt, run } from './movement.ts';
import { inOwnBox, onTargetAt } from './possession.ts';
import { readyT, takerReady, walkToLine } from './rules.ts';
import { openSpot, restartSpot } from './shape.ts';
import { bestDefender, defendTime } from './switching.ts';

const roll = (id: number, salt: number, every = 1): number =>
  rnd(ctx.cfg.seed, Math.floor(ctx.s.tick / every), id, salt);

/** Ticks between decisions, for easy, normal and hard. */
const THINK = [40, 19, 12];
const NOISE = [0.42, 0.16, 0.07];

/* ---------------- the player on the ball ---------------- */

export function carrierAi(p: PlayerState): void {
  const { s } = ctx;
  if (p.act === Act.GkHold) {
    keeperRelease(p);
    return;
  }
  const lvl = skill(p.side);
  const fwd = s.attack[p.side];
  const near = nearestOpponent(p);
  dribble(p, near.d);
  if (!free(p) || (s.tick + p.id * 5) % THINK[lvl] !== 0) return;

  const noise = (salt: number): number => (roll(p.id, salt) - 0.5) * 2 * NOISE[lvl];
  const u = prog(p.side, p.x);
  const tight = clamp(1 - (near.d - 1) / 3.5, 0, 1);

  // Shot
  // Settle the ball first unless an opponent is on top of it.
  if (p.coolT > 0 && tight < 0.65 && u < HX - 18) return;
  const xg = shotValue(p);
  const eager = xg * [2.4, 3.2, 3.6][lvl] + noise(60) * 0.7 + (u > HX - 12 ? 0.18 : 0) + tight * 0.1;
  if (xg > 0.05 && eager > 0.5) {
    aiShot(p, near.d);
    return;
  }

  // Cross
  if (crossing(p) && u > HX - 17 && roll(p.id, 61) < 0.4 + tight * 0.4) {
    crossBall(p, roll(p.id, 62));
    return;
  }

  // Pass options
  let best: PlayerState | null = null;
  let value = -9;
  let through = false;
  const from = p.side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const m = s.players[i];
    if (m === p || m.off || m.act === Act.Down) continue;
    const d = dist(p.x, p.z, m.x, m.z);
    if (d < 4 || d > 46) continue;
    const mu = prog(p.side, m.x);
    if (mu > ctx.line[p.side] + (roll(p.id, 105) < 0.25 ? 1.8 : 0.1)) continue;
    const lane = laneClear(p, m.x, m.z);
    const space = Math.min(nearestOpponent(m).d, 8);
    let v = clamp((mu - u) * 0.03, -0.6, 0.75) + space * 0.075 + Math.min(lane, 3) * 0.22 - Math.abs(d - 15) * 0.012 + noise(63 + (i % 11));
    if (lane < 0.9 + d * 0.035) v -= 0.75;
    if (m.slot === 0) v -= 0.55 + (u > 0 ? 1 : 0);
    if (v > value) {
      value = v;
      best = m;
      through = false;
    }
    // Ball behind the defence for a runner near the offside line.
    const room = HX - mu;
    if (lvl > 0 && info(m).role !== 'DF' && ctx.line[p.side] - mu < 5 && room > 15 && d < 30) {
      const ahead = laneClear(p, m.x + fwd * 9, m.z);
      const t = 0.42 + Math.min(ahead, 3) * 0.26 + noise(80 + (i % 11)) - tight * 0.2;
      if (ahead > 1.6 && t > value) {
        value = t;
        best = m;
        through = true;
      }
    }
  }
  const spaceAhead = openAhead(p, fwd);
  const keep = 1.02 + spaceAhead * 0.055 - tight * 0.72 + noise(74) + (u > HX - 26 ? 0.1 : 0);
  if (best && value > keep) {
    const d = dist(p.x, p.z, best.x, best.z);
    if (through) throughTo(p, best, clamp(d / 34, 0.2, 0.75), laneClear(p, best.x + fwd * 9, best.z) < 1.9 && d > 14);
    else if (d > 27 || laneClear(p, best.x, best.z) < 1.2) longTo(p, best);
    else {
      passTo(p, best, clamp(d / 34, 0.15, 0.8));
      if (lvl > 0 && u > -5 && d < 18 && roll(p.id, 75) < 0.3) startOneTwo(p);
    }
    return;
  }
  // Under heavy pressure in the own third: get rid of it.
  if (tight > 0.75 && u < -HX + 24 && roll(p.id, 76) < 0.55) {
    clearBall(p, Math.atan2(Math.sign(p.z || 1) * 0.5, fwd));
    return;
  }
  // Take a man on.
  if (near.o && near.d < 2.1 && p.coolT <= 0 && u > -10 && roll(p.id, 77) < 0.1 + lvl * 0.13) {
    const toOpp = Math.atan2(near.o.z - p.z, near.o.x - p.x);
    const side = roll(p.id, 78) < 0.5 ? 1 : -1;
    startSkill(p, toOpp + side * 1.25);
  }
}

/** Distance to the first opponent in a cone ahead, capped at 12 m. */
function openAhead(p: PlayerState, fwd: number): number {
  const from = p.side === 0 ? 11 : 0;
  let best = 12;
  for (let i = from; i < from + 11; i++) {
    const o = ctx.s.players[i];
    if (o.off || o.slot === 0) continue;
    const dx = (o.x - p.x) * fwd;
    const dz = Math.abs(o.z - p.z);
    if (dx > 0 && dz < 1.5 + dx * 0.45) best = Math.min(best, len(dx, dz));
  }
  return best;
}

function dribble(p: PlayerState, near: number): void {
  const { s } = ctx;
  const fwd = s.attack[p.side];
  const gx = HX * fwd;
  const u = prog(p.side, p.x);
  const wide = Math.abs(p.z) > 15 && u < HX - 14;
  let dx = gx - p.x;
  let dz = (wide ? p.z : p.z * 0.25) - p.z;
  const l = len(dx, dz) || 1;
  dx /= l;
  dz /= l;
  const from = p.side === 0 ? 11 : 0;
  for (let i = from; i < from + 11; i++) {
    const o = s.players[i];
    if (o.off) continue;
    const ox = p.x + dx * 1.5 - o.x;
    const oz = p.z + dz * 1.5 - o.z;
    const d = len(ox, oz);
    if (d > 5.5 || d < 0.01) continue;
    const w = ((5.5 - d) / 5.5) * 1.5;
    // Mostly sideways, so a defender in front turns the run instead of stopping it.
    dx += (ox / d) * w * 0.4;
    dz += (oz / d) * w;
  }
  dz -= Math.max(0, Math.abs(p.z) - (HZ - 4)) * 0.4 * Math.sign(p.z);
  const open = openAhead(p, fwd);
  const v = open > 6 || near > 5 ? sprintSpeed(p, true) : jogSpeed(p, true) * 1.08;
  p.stance = near < 1.5 && open < 2 && skill(p.side) > 0 && dx * fwd < 0.2 ? 1 : 0;
  run(p, dx, dz, p.stance === 1 ? 2.4 : v);
}

function aiShot(p: PlayerState, near: number): void {
  const { s } = ctx;
  const lvl = skill(p.side);
  const d = goalDistance(p);
  const k = keeperOf(p.side === 0 ? 1 : 0);
  // Aim away from the keeper. Easy sides aim closer to the middle.
  const open = k.z > 0.15 ? -1 : k.z < -0.15 ? 1 : roll(p.id, 90) < 0.5 ? -1 : 1;
  const aim = open * GOAL_HALF * lerp(0.42, 0.84, lvl / 2) + (roll(p.id, 91) - 0.5) * (2 - lvl) * 1.2;
  const out = Math.abs(k.x - HX * s.attack[p.side]);
  if (out > 5 && d > 9 && d < 24 && lvl > 0 && roll(p.id, 92) < 0.55) shoot(p, aim * 0.6, 1, 0.5, 'chip');
  else if (d > 13 && d < 24 && near > 1.6 && roll(p.id, 93) < 0.4) shoot(p, open * GOAL_HALF * 0.9, 1.1 + roll(p.id, 94) * 0.8, 0.45, 'finesse');
  else shoot(p, aim, 0.25 + roll(p.id, 95) * 1.7, clamp(0.35 + d / 45, 0.3, 0.82), 'shot');
}

export function startSkill(p: PlayerState, dir: number): void {
  const { s, cfg } = ctx;
  const r = info(p).ratings;
  const rel = Math.abs(angDiff(dir, p.heading));
  const v = len(p.vx, p.vz);
  if (rel < 0.65) setAct(p, Act.SkillBurst, 0.42, dir);
  else if (rel > 2.3) setAct(p, Act.SkillDrag, 0.42, dir);
  else setAct(p, v > 3.4 ? Act.SkillSpin : Act.SkillStep, v > 3.4 ? 0.46 : 0.36, dir);
  p.coolT = 1.15 - (r.dribbling - 60) * 0.008;
  // A clumsy dribbler sometimes loses the ball during the move.
  if (rnd(cfg.seed, s.tick, p.id, 96) < 0.16 - (r.dribbling - 55) * 0.0035) p.stamina = Math.max(0, p.stamina - 2);
}

/* ---------------- everyone without the ball ---------------- */

export const keeperOf = (side: Side): PlayerState => ctx.s.players[side === 0 ? 0 : 11];

/** Opponents already picked up this tick, one bit per id. Reset per side. */
let marked = 0;

export function teamAi(side: Side, skip: number, helpers: { second: boolean; rush: boolean }): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  const attacking = hasBall(side);
  const human = cfg.control[side] === 'human';
  const lvl = skill(side);
  const from = side === 0 ? 0 : 11;
  marked = 0;

  let first = -1;
  let second = -1;
  if (!attacking) {
    first = bestDefender(side, 0);
    const taken = human ? 1 << s.sides[side].active : 1 << Math.max(first, 0);
    second = bestDefender(side, taken);
    if (!human) s.sides[side].active = first >= 0 ? first : s.sides[side].active;
  }

  for (let i = from; i < from + 11; i++) {
    const p = s.players[i];
    if (p.off) continue;
    if (p.slot === 0) {
      if (i !== skip) keeperAi(p, helpers.rush);
      else if (p.act === Act.GkHold && p.actT >= HOLD_LIMIT) {
        dropKeys(side);
        keeperRelease(p);
      }
      continue;
    }
    if (i === skip) continue;
    if (i !== b.owner) p.stance = 0;

    if (attacking) {
      if (b.owner === i) carrierAi(p);
      else if (b.target === i && b.owner < 0) receive(p);
      else support(p);
      continue;
    }
    if (b.owner < 0) {
      // Loose ball: the closest player goes. A human side also gets help when its active player is far off.
      const chase = human ? i === first || i === second : i === first || (i === second && meet(p).t < 1.6);
      if (chase) {
        const m = meet(p);
        goTo(p, m.x, m.z, sprintSpeed(p));
        continue;
      }
    } else {
      const c = s.players[b.owner];
      if (c.act !== Act.GkHold) {
        if (human) {
          // second is the best team-mate besides the active player. Without Q they only shadow the
          // carrier, and step in by themselves only when a shot is on and the human is out of reach.
          const a = s.players[s.sides[side].active];
          const gap = dist(a.x, a.z, c.x, c.z);
          const range = dist(c.x, c.z, -HX * s.attack[side], 0);
          const beaten = gap > 4 || -prog(side, a.x) < -prog(side, c.x) - 0.3;
          if (i === second) {
            if (helpers.second) pressCarrier(p, c, 2);
            else if (beaten && range < 34) pressCarrier(p, c, 1);
            else if (beaten || range < 24) contain(p, c, 2.4);
            else if (-prog(side, c.x) > -6) contain(p, c, 3.4);
            else guard(p);
            continue;
          }
        } else if (i === first) {
          const own = -prog(side, c.x);
          // Easy sides stand off more, hard sides press early.
          if (own > -14 + (1 - lvl) * 14 || dist(p.x, p.z, c.x, c.z) < 7) pressCarrier(p, c, lvl);
          else contain(p, c, 5);
          continue;
        } else if (i === second && lvl > 0 && -prog(side, c.x) > 6 - lvl * 6) {
          contain(p, c, 3.2);
          continue;
        }
      }
    }
    guard(p);
  }
}

function receive(p: PlayerState): void {
  const m = meet(p);
  const b = ctx.s.ball;
  if (p.runT > 0 && b.kickT < 0.35 && (b.kind === 'through' || b.kind === 'loftThrough')) {
    goTo(p, p.runX, p.runZ, sprintSpeed(p));
    return;
  }
  const d = dist(p.x, p.z, m.x, m.z);
  goTo(p, m.x, m.z, sprintSpeed(p), d < 1.5 ? Math.atan2(b.z - p.z, b.x - p.x) : NaN);
}

function support(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const side = p.side;
  const fwd = s.attack[side];
  const role = info(p).role;
  const line = ctx.line[side];
  if (p.runT > 0) {
    const lim = b.owner >= 0 ? Math.min(prog(side, p.runX), line - 0.6) : prog(side, p.runX);
    goTo(p, lim * fwd, p.runZ, sprintSpeed(p));
    return;
  }
  const a = openSpot(p, true, b.x, b.z);
  let u = prog(side, a.x);
  let z = a.z;
  // Timed forward runs, decided once every 2.4 s per player.
  const wants = roll(p.id, 100, 144);
  const eager = role === 'FW' ? 0.5 : role === 'MF' ? 0.22 : Math.abs(a.z) > 14 ? 0.12 : 0;
  const running = prog(side, b.x) > -18 && wants < eager;
  if (running) {
    u += role === 'DF' ? 17 : 13;
    z *= 0.82;
  }
  if (role === 'FW' && prog(side, b.x) > HX - 24) z = lerp(z, Math.sign(z || 1) * 5, 0.6); // attack the box
  // Drift out of a marker's shadow, a little differently for each player.
  const n = nearestOpponent(p);
  if (n.o && n.d < 4.5) {
    z += Math.sign(p.z - n.o.z || roll(p.id, 101, 200) - 0.5) * (4.5 - n.d) * 0.9;
    u -= (4.5 - n.d) * 0.3;
  }
  z += (roll(p.id, 102, 170) - 0.5) * 5;
  u += (roll(p.id, 103, 170) - 0.5) * 4;
  // Runners sometimes time it badly, more often on lower levels.
  const early = running && roll(p.id, 104, 144) < 0.1 + (2 - skill(side)) * 0.05 ? 1.6 : -0.7;
  u = Math.min(u, line + early);
  const tx = clamp(u, -HX + 3, HX - 4) * fwd;
  const tz = clamp(z, -HZ + 1.2, HZ - 1.2);
  const d = dist(p.x, p.z, tx, tz);
  const offside = prog(side, p.x) > line;
  goTo(p, tx, tz, running || d > 11 || offside ? sprintSpeed(p) * 0.97 : jogSpeed(p), d < 2 ? Math.atan2(b.z - p.z, b.x - p.x) : NaN);
}

function guard(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const side = p.side;
  const goal = -HX * s.attack[side];
  const a = openSpot(p, false, b.x, b.z);
  let tx = a.x;
  let tz = a.z;
  const role = info(p).role;
  if (role !== 'FW') {
    // Pick up the most dangerous free opponent near the zone.
    const from = side === 0 ? 11 : 0;
    let best = -1;
    let cost = role === 'DF' ? 13 : 9;
    for (let i = from + 1; i < from + 11; i++) {
      const o = s.players[i];
      if (o.off || i === b.owner || (marked & (1 << i)) !== 0) continue;
      const c = dist(o.x, o.z, a.x, a.z) - clamp(-prog(side, o.x) * 0.08, -2, 3);
      if (c < cost) {
        cost = c;
        best = i;
      }
    }
    if (best >= 0) {
      marked |= 1 << best;
      const o = s.players[best];
      const gx = goal - o.x;
      const gz = -o.z;
      const l = len(gx, gz) || 1;
      const near = dist(o.x, o.z, b.x, b.z) < 22;
      const w = (role === 'DF' ? 0.72 : 0.55) * (near ? 1 : 0.6);
      const gap = near ? 1.6 : 3.2;
      tx = lerp(tx, o.x + o.vx * 0.3 + (gx / l) * gap, w);
      tz = lerp(tz, o.z + o.vz * 0.3 + (gz / l) * gap, w);
    }
  }
  if (role === 'DF') {
    // Hold a line: never deeper than needed, never ahead of the ball.
    const deep = Math.max(-prog(side, b.x) + 4, 10);
    tx = -clamp(-tx * s.attack[side], Math.min(deep, HX - 7), HX - 5) * s.attack[side];
  }
  const d = dist(p.x, p.z, tx, tz);
  const danger = -prog(side, b.x) > -5;
  goTo(p, tx, tz, d > (danger ? 5 : 9) ? sprintSpeed(p) : jogSpeed(p), d < 2.5 ? Math.atan2(b.z - p.z, b.x - p.x) : NaN);
}

/** Close the carrier down and tackle when in range. */
export function pressCarrier(p: PlayerState, c: PlayerState, lvl: number): void {
  const { s } = ctx;
  const b = s.ball;
  const goal = -HX * s.attack[p.side];
  const d = dist(p.x, p.z, c.x, c.z);
  const gx = goal - c.x;
  const gz = -c.z;
  const l = len(gx, gz) || 1;
  const lead = clamp(d / 14, 0.1, 0.7);
  const off = d > 3 ? 1.1 : 0.35;
  // Slow down only when square to the carrier. A chaser who eases off never gets there.
  const goalSide = (p.x - c.x) * Math.sign(goal) > 0.2;
  const chase = d > 2.6 || !goalSide || len(c.vx, c.vz) > jogSpeed(p);
  goTo(p, c.x + c.vx * lead + (gx / l) * off, c.z + c.vz * lead + (gz / l) * off, chase ? sprintSpeed(p) : jogSpeed(p) * 1.12, d < 2.6 ? Math.atan2(b.z - p.z, b.x - p.x) : NaN);
  p.stance = d < 3 ? 2 : 0;
  if (!free(p) || p.coolT > 0) return;
  const bd = dist(p.x, p.z, b.x, b.z);
  const chance = [0.014, 0.034, 0.055][lvl];
  // From behind, wait for a better angle most of the time.
  const patient = goalSide ? 1 : 0.35;
  if (bd < 1.35 && roll(p.id, 110) < chance * patient) startTackle(p, Math.atan2(b.z + c.vz * 0.1 - p.z, b.x + c.vx * 0.1 - p.x), false);
  else if (bd > 1.3 && bd < 2.6 && len(c.vx, c.vz) > 6.6 && roll(p.id, 111) < 0.006 * lvl) {
    startTackle(p, Math.atan2(b.z + c.vz * 0.25 - p.z, b.x + c.vx * 0.25 - p.x), true);
  }
}

export function startTackle(p: PlayerState, dir: number, slide: boolean): void {
  setAct(p, slide ? Act.Slide : Act.StandTackle, slide ? 1.05 : 0.42, dir, 1);
  p.heading = dir;
  p.coolT = slide ? 1.5 : 0.75;
}

/** Stay goal-side at a distance without diving in. */
export function contain(p: PlayerState, c: PlayerState, gap: number): void {
  const { s } = ctx;
  const goal = -HX * s.attack[p.side];
  const gx = goal - c.x;
  const gz = -c.z;
  const l = len(gx, gz) || 1;
  const tx = c.x + c.vx * 0.35 + (gx / l) * gap;
  const tz = c.z + c.vz * 0.35 + (gz / l) * gap;
  const d = dist(p.x, p.z, tx, tz);
  p.stance = d < 2 ? 2 : 0;
  goTo(p, tx, tz, d > 3 ? sprintSpeed(p) : jogSpeed(p), Math.atan2(s.ball.z - p.z, s.ball.x - p.x));
}

/* ---------------- keepers ---------------- */

function keeperAi(p: PlayerState, rush: boolean): void {
  const { s } = ctx;
  const b = s.ball;
  const dir = s.attack[p.side];
  const own = -HX * dir;
  const lvl = skill(p.side);
  const r = info(p).ratings;
  p.stance = 0;
  if (b.owner === p.id) {
    carrierAi(p);
    return;
  }
  const faceBall = Math.atan2(b.z - p.z, b.x - p.x);
  if (!free(p)) {
    halt(p);
    return;
  }
  // Told to stay in the middle at a penalty, see penaltyDive.
  if (p.coolT > 0 && b.shooter >= 0 && s.phaseT < STAY_TIME) {
    halt(p, faceBall);
    return;
  }

  const stray = b.kind === 'clear' && b.vx * dir < -3; // a team-mate's clearance going the wrong way
  const mineLast = b.lastTouch >= 0 && s.players[b.lastTouch].side === p.side;
  if (b.owner < 0 && !passInFlight(p.side) && !(mineLast && b.kind !== 'touch' && !stray)) {
    const speed = len(b.vx, b.vz);
    if (speed > 8 && b.vx * dir < -3) {
      // Shot coming: find where it crosses the keeper's plane.
      const plane = p.x;
      const t = (plane - b.x) / b.vx;
      const tg = (own - b.x) / b.vx;
      const i = Math.min(PATH_N - 1, Math.max(0, tg / PATH_DT));
      const i0 = Math.floor(i);
      const i1 = Math.min(PATH_N - 1, i0 + 1);
      const gz = lerp(path.z[i0], path.z[i1], i - i0);
      const gy = lerp(path.y[i0], path.y[i1], i - i0);
      if (tg < 2.2 && onTargetAt(gy - 0.4, gz * 0.94)) {
        const j = Math.min(PATH_N - 1, Math.max(0, t / PATH_DT));
        const j0 = Math.floor(j);
        const j1 = Math.min(PATH_N - 1, j0 + 1);
        const cz = lerp(path.z[j0], path.z[j1], j - j0);
        const cy = lerp(path.y[j0], path.y[j1], j - j0);
        const react = 0.27 - (r.keeping - 60) * 0.004 + [0.1, 0.02, 0][lvl];
        if (b.kickT < react) {
          halt(p, faceBall);
          return;
        }
        const need = cz - p.z;
        const left = Math.max(t, 0.02);
        if (Math.abs(need) > 0.85 && left < 0.24 + Math.abs(need) * 0.12) {
          setAct(p, Act.GkDive, 1.15, need > 0 ? Math.PI / 2 : -Math.PI / 2, clamp(cy / GOAL_H, 0, 1));
          return;
        }
        goTo(p, p.x, cz, 5.2, faceBall);
        return;
      }
    }
    // Claim a loose ball in or near the box when first to it.
    const m = meet(p, 2.6);
    if (inOwnBox(p, m.x, m.z) || rush) {
      const rival = bestRival(p.side);
      if (rush || m.t < rival - 0.12) {
        goTo(p, m.x, m.z, sprintSpeed(p), faceBall);
        return;
      }
    }
  }

  const c = b.owner >= 0 ? s.players[b.owner] : null;
  if (c && c.side !== p.side) {
    const d = dist(c.x, c.z, own, 0);
    const cover = dist(p.x, p.z, c.x, c.z);
    const alone = d < 21 && prog(c.side, c.x) > ctx.line[c.side] - 1.2;
    if (rush || (alone && d < 17 && cover < 13)) {
      goTo(p, b.x + c.vx * 0.15, b.z + c.vz * 0.15, sprintSpeed(p), faceBall);
      // Smother the ball at the attacker's feet.
      if (dist(p.x, p.z, b.x, b.z) < 1.5 && p.coolT <= 0 && inOwnBox(p, b.x, b.z)) startTackle(p, faceBall, false);
      return;
    }
  }

  // Set position on the line between ball and goal.
  const gx = b.x - own;
  const l = len(gx, b.z) || 1;
  const out = clamp(l * 0.1, 0.9, prog(p.side, b.x) > 0 ? 12 : 4.2);
  const tx = own + (gx / l) * out;
  const tz = clamp((b.z / l) * out, -3.1, 3.1);
  const d = dist(p.x, p.z, tx, tz);
  goTo(p, tx, tz, d > 6 ? sprintSpeed(p) : 4.8, faceBall);
}

function bestRival(side: Side): number {
  const from = side === 0 ? 11 : 0;
  let t = 9;
  for (let i = from + 1; i < from + 11; i++) {
    const o = ctx.s.players[i];
    if (!o.off) t = Math.min(t, meet(o).t);
  }
  return t;
}

/**
 * The time limit plays the ball for a human. Keys that are still held were meant for that kick,
 * so they must not kick again or steer the receiver until they are pressed anew.
 */
function dropKeys(side: Side): void {
  const m = ctx.s.sides[side];
  m.chargeKey = 0;
  m.charge = 0;
  m.buffer.key = 0;
  m.latch |= m.prevHeld & ~(Key.Sprint | Key.Shield);
}

/** Seconds a human may keep the ball in the keeper's hands. */
const HOLD_LIMIT = 6;

function keeperRelease(p: PlayerState): void {
  const { s, cfg } = ctx;
  const dir = s.attack[p.side];
  const human = cfg.control[p.side] === 'human';
  goTo(p, (-HX + 11) * dir, p.z * 0.8, 4, dir === 1 ? 0 : Math.PI);
  if (p.actT < (human ? HOLD_LIMIT : 1.3 + roll(p.id, 120, 300) * 0.9)) return;
  let best: PlayerState | null = null;
  let v = 0;
  const from = p.side === 0 ? 1 : 12;
  for (let i = from; i < from + 10; i++) {
    const m = s.players[i];
    if (m.off) continue;
    const d = dist(p.x, p.z, m.x, m.z);
    if (d < 7 || d > 32) continue;
    const w = Math.min(nearestOpponent(m).d, 10) + Math.min(laneClear(p, m.x, m.z), 4) - d * 0.12;
    if (w > v) {
      v = w;
      best = m;
    }
  }
  if (best && v > 7) throwTo(p, Math.atan2(best.z - p.z, best.x - p.x), true, clamp(dist(p.x, p.z, best.x, best.z) / 30, 0.1, 1));
  else loft(p, dir * lerp(2, 16, roll(p.id, 121)), (roll(p.id, 122) - 0.5) * 36, 2.3, 'clear', -1);
}

/* ---------------- restarts ---------------- */

/** Everyone holds the restart position. The taker is handled by takeRestart. */
export function restartAi(side: Side, skip: number): void {
  const { s } = ctx;
  const from = side === 0 ? 0 : 11;
  for (let i = from; i < from + 11; i++) {
    const p = s.players[i];
    if (p.off || i === skip) continue;
    p.stance = 0;
    if (s.taker < 0) {
      // The ball is dead but nobody is placed yet: slow down naturally.
      if (free(p)) halt(p);
      continue;
    }
    if (i === s.taker) {
      if (s.phase === 'throwin') {
        if (p.act !== Act.ThrowHold) goTo(p, s.spotX, s.spotZ, walkToLine(p));
        else halt(p);
      } else halt(p, p.heading);
      continue;
    }
    const a = restartSpot(p);
    const d = dist(p.x, p.z, a.x, a.z);
    goTo(p, a.x, a.z, d > 7 ? sprintSpeed(p) * 0.95 : jogSpeed(p), d < 1.5 ? Math.atan2(s.spotZ - p.z, s.spotX - p.x) : NaN);
  }
}

/** Play the restart for an AI side, or for a human who ran out of time. */
export function takeRestart(limit: number): void {
  const { s, cfg } = ctx;
  if (!takerReady()) return;
  const p = s.players[s.taker];
  const side = p.side;
  const human = cfg.control[side] === 'human';
  const wait = human ? limit : 0.9 + rnd(cfg.seed, s.cut + s.score[0] * 7 + Math.round(s.spotX), side, 130) * 1.1;
  if (readyT() < wait) return;
  if (human) dropKeys(side);
  const goalX = HX * s.attack[side];
  const d = dist(s.spotX, s.spotZ, goalX, 0);
  switch (s.phase) {
    case 'penalty': {
      const z = roll(p.id, 131);
      const aim = (z < 0.42 ? -1 : z < 0.84 ? 1 : 0.1) * GOAL_HALF * 0.74;
      shoot(p, aim, 0.3 + roll(p.id, 132) * 1.4, 0.5, 'shot');
      return;
    }
    case 'corner':
      if (roll(p.id, 133) < 0.85) crossBall(p, roll(p.id, 134));
      else shortest(p);
      return;
    case 'freekick':
      if (d < 28 && Math.abs(s.spotZ) < 17) {
        shoot(p, (s.spotZ > 0 ? -1 : 1) * GOAL_HALF * 0.75, 1.5 + roll(p.id, 135) * 0.7, 0.6, 'finesse');
        return;
      }
      if (d < 42) {
        crossBall(p, roll(p.id, 136));
        return;
      }
      shortest(p);
      return;
    case 'throwin': {
      let best: PlayerState | null = null;
      let v = -9;
      const from = side === 0 ? 1 : 12;
      for (let i = from; i < from + 10; i++) {
        const m = s.players[i];
        if (m === p || m.off) continue;
        const e = dist(p.x, p.z, m.x, m.z);
        if (e < 3 || e > 22) continue;
        const w = Math.min(nearestOpponent(m).d, 7) - e * 0.1 + prog(side, m.x - p.x) * 0.03;
        if (w > v) {
          v = w;
          best = m;
        }
      }
      const a = best ? Math.atan2(best.z - p.z, best.x - p.x) : Math.atan2(-Math.sign(s.spotZ), s.attack[side] * 0.4);
      throwTo(p, a, best !== null, best ? clamp(dist(p.x, p.z, best.x, best.z) / 25, 0.1, 0.9) : 0.4);
      return;
    }
    case 'goalkick': {
      if (roll(p.id, 137) < 0.45) loft(p, s.attack[side] * lerp(0, 14, roll(p.id, 138)), (roll(p.id, 139) - 0.5) * 40, flightTime(52), 'long', -1);
      else shortest(p);
      return;
    }
    default:
      shortest(p);
  }
}

/** Safest pass to a nearby team-mate. */
function shortest(p: PlayerState): void {
  const { s } = ctx;
  const from = p.side === 0 ? 1 : 12;
  let best: PlayerState | null = null;
  let v = -99;
  for (let i = from; i < from + 10; i++) {
    const m = s.players[i];
    if (m === p || m.off) continue;
    const d = dist(p.x, p.z, m.x, m.z);
    if (d < 3 || prog(p.side, m.x) > ctx.line[p.side] || info(m).role === 'GK') continue;
    const w = Math.min(nearestOpponent(m).d, 9) + Math.min(laneClear(p, m.x, m.z), 5) * 1.4 - d * 0.22;
    if (w > v) {
      v = w;
      best = m;
    }
  }
  if (best) passTo(p, best, clamp(dist(p.x, p.z, best.x, best.z) / 34, 0.1, 0.8));
  else clearBall(p, s.attack[p.side] === 1 ? 0 : Math.PI);
}

/** How long a keeper without a chosen side stays put after a penalty is struck. */
const STAY_TIME = 0.7;

/** The keeper commits at the moment a penalty is struck. */
export function penaltyDive(side: Side, choice: number): void {
  const { s, cfg } = ctx;
  const k = keeperOf(side);
  const b = s.ball;
  let z = choice;
  if (cfg.control[side] === 'ai' || choice === 9) {
    const t = PEN_X / Math.max(Math.abs(b.vx), 1);
    const real = Math.sign(b.vz * t > 0.9 ? 1 : b.vz * t < -0.9 ? -1 : 0);
    const read = [0.18, 0.3, 0.42][skill(side)];
    const g = rnd(cfg.seed, s.tick, k.id, 140);
    z = g < read ? real : Math.floor(rnd(cfg.seed, s.tick, k.id, 141) * 3) - 1;
  }
  else if (choice === 0) k.coolT = STAY_TIME;
  if (z !== 0) setAct(k, Act.GkDive, 1.2, z > 0 ? Math.PI / 2 : -Math.PI / 2, 0.3);
}

export { defendTime, ownerSide, gauss, DT, BOX_X, BOX_Z };
