import type { PlayerState, Side } from '../types.ts';
import { Act } from '../types.ts';
import { BALL_R, BOX_X, BOX_Z, GOAL_H, GOAL_HALF, GRAVITY, HX, PEN_X } from '../constants.ts';
import { carrierAi, startTackle } from './ai.ts';
import { path, PATH_DT, PATH_N } from './ball.ts';
import { ctx, edge, emit, free, info, meet, other, passInFlight, prog, setAct, skill, sprintSpeed } from './ctx.ts';
import { own } from './dribble.ts';
import { deflect, pressure, slip } from './kicks.ts';
import { clamp, dist, len, lerp, rnd, segDist } from './math.ts';
import { goTo, halt } from './movement.ts';

export const keeperOf = (side: Side): PlayerState => ctx.s.players[side === 0 ? 0 : 11];

export function inOwnBox(p: PlayerState, x: number, z: number): boolean {
  return -prog(p.side, x) > HX - BOX_X && Math.abs(z) < BOX_Z;
}

/** 0 for a keeper rated 60, 1 for 95. */
const grade = (p: PlayerState): number => clamp((info(p).ratings.keeping - 60) / 35, 0, 1.1);

/* ---------------- the body ---------------- */

/** The push-off takes this long before a dive leaves the ground. */
export const DIVE_LOAD = 0.09;
/** Sideways speed of a diving body. */
export const diveSpeed = (p: PlayerState): number => (3.65 + grade(p) * 1.05) * (1 + edge(p.side) * 0.5);
/** Arm's length beyond the middle of the body, once stretched. */
const ARMS = 1.02;
/** How far the arms are out after time t of a dive. */
const stretchAt = (t: number): number => ARMS * clamp((t - 0.04) / 0.24, 0.25, 1);
/** Height of the hands before a dive or a save. */
const READY_Y = 1.05;
/** Highest point the hands reach from a standing jump. */
const jumpReach = (p: PlayerState): number => 2.5 + grade(p) * 0.16;
/** Sideways reach of a save without leaving the ground. */
const SIDE_STEP = 0.82;

export interface Hands {
  x: number;
  y: number;
  z: number;
}
const hands: Hands = { x: 0, y: 0, z: 0 };

/**
 * Where the hands of a keeper are. The ball has to meet this point or the body behind it, so the picture on screen
 * should put the gloves here too.
 */
export function handsAt(p: PlayerState): Hands {
  const out = p.act === Act.GkDive ? stretchAt(p.actT) : 0.3;
  const k = p.act === Act.GkDive ? clamp((p.actT - 0.03) / 0.26, 0, 1) : 0;
  hands.x = p.x + Math.cos(p.act === Act.GkDive ? p.actDir : p.heading) * out;
  hands.z = p.z + Math.sin(p.act === Act.GkDive ? p.actDir : p.heading) * out;
  hands.y = lerp(READY_Y, clamp(p.actPow * GOAL_H, 0.16, GOAL_H - 0.02), k);
  if (p.act === Act.GkDive && p.actT > 0.5) hands.y = Math.max(0.16, hands.y - GRAVITY * 0.5 * (p.actT - 0.5) ** 2);
  return hands;
}

/** Sideways distance a dive covers with the hands after time t. */
const coverAt = (p: PlayerState, t: number): number => diveSpeed(p) * Math.max(0, t - DIVE_LOAD) + stretchAt(t);

/* ---------------- reading a shot ---------------- */

interface Read {
  /** Seconds until the ball reaches the keeper's plane. */
  t: number;
  /** Where he expects it there. */
  y: number;
  z: number;
}

function sample(axis: Float64Array, t: number): number {
  const i = clamp(t / PATH_DT, 0, PATH_N - 1);
  const a = Math.floor(i);
  return lerp(axis[a], axis[Math.min(PATH_N - 1, a + 1)], i - a);
}

/** Time at which the ball crosses a plane across the pitch, or -1. */
function crossTime(x: number): number {
  const from = Math.sign(path.x[0] - x);
  for (let i = 1; i < PATH_N; i++) {
    if (Math.sign(path.x[i] - x) !== from) {
      const d = path.x[i] - path.x[i - 1];
      return (i - 1 + (Math.abs(d) < 1e-9 ? 0 : (x - path.x[i - 1]) / d)) * PATH_DT;
    }
  }
  return -1;
}

/** Seconds from the strike until the keeper moves. */
function reaction(p: PlayerState): number {
  const { s } = ctx;
  const b = s.ball;
  let t = 0.285 - grade(p) * 0.075 - edge(p.side) * 0.22;
  // Somebody stands in his line of sight, so he sees the ball late.
  const from = p.side === 0 ? 0 : 11;
  const bx = b.x - b.vx * b.kickT;
  const bz = b.z - b.vz * b.kickT;
  for (let i = 0; i < 22; i++) {
    const o = s.players[i];
    if (o === p || o.off || i === from || o.id === b.lastTouch) continue;
    if (dist(o.x, o.z, bx, bz) > 1.2 && segDist(o.x, o.z, bx, bz, p.x, p.z) < 0.45) {
      t += 0.06;
      break;
    }
  }
  // A deflection finds him on the move already.
  return b.kind === 'touch' ? t * 0.85 : t;
}

/**
 * What the keeper thinks will happen. He underrates curl and dip while the ball is far away, and is a little off anyway.
 * The error melts as the ball comes closer.
 */
function readShot(p: PlayerState): Read | null {
  const b = ctx.s.ball;
  const t = crossTime(p.x);
  if (t < 0) return null;
  const far = clamp(t / 0.7, 0, 1);
  const naive = 0.95 - grade(p) * 0.35;
  const z = sample(path.z, t);
  const y = sample(path.y, t);
  const straight = b.z + b.vz * t;
  const off = (0.26 - grade(p) * 0.13) * (1 - edge(p.side) * 1.6) * far;
  return { t, z: lerp(z, straight, naive * far) + slip(p, 60) * off, y: Math.max(BALL_R, y + slip(p, 61) * off * 0.7) };
}

/** True when a ball at this height and width is worth a save. */
const nearGoal = (y: number, z: number): boolean => Math.abs(z) < GOAL_HALF + 0.35 && y < GOAL_H + 0.3;

/* ---------------- what he does ---------------- */

/** Speed of quick side steps, square to the ball. */
const SHUFFLE = 3.4;

/** The hands must be nearer to a ball at an attacker's feet by this much. */
const OFF_FOOT = 0;

/** How long a keeper without a chosen side stays put after a penalty is struck. */
const STAY_TIME = 0.7;

export function keeperAi(p: PlayerState, rush: boolean): void {
  const { s } = ctx;
  const b = s.ball;
  const dir = s.attack[p.side];
  const line = -HX * dir;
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
    if (len(b.vx, b.vz) > 7 && b.vx * dir < -3 && faceShot(p, faceBall, line)) return;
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
    const d = dist(c.x, c.z, line, 0);
    const cover = dist(p.x, p.z, c.x, c.z);
    const alone = d < 21 && prog(c.side, c.x) > ctx.line[c.side] - 1.2;
    // A touch that runs too far ahead of the attacker is his cue.
    const heavy = inOwnBox(p, b.x, b.z) && dist(c.x, c.z, b.x, b.z) > dist(p.x, p.z, b.x, b.z) - 0.6;
    if (rush || heavy || (alone && d < 17 && cover < 13)) {
      goTo(p, b.x + b.vx * 0.12, b.z + b.vz * 0.12, sprintSpeed(p), faceBall);
      // Smother the ball at the attacker's feet.
      if (dist(p.x, p.z, b.x, b.z) < 1.6 && p.coolT <= 0 && inOwnBox(p, b.x, b.z)) startTackle(p, faceBall, false);
      return;
    }
  }

  // Set position on the line between ball and goal: further out the further away the ball is.
  const gx = b.x - line;
  const l = len(gx, b.z) || 1;
  const out = clamp(l * 0.1, 0.9, prog(p.side, b.x) > 0 ? 12 : 4.2);
  const tx = line + (gx / l) * out;
  const tz = clamp((b.z / l) * out, -3.1, 3.1);
  goTo(p, tx, tz, dist(p.x, p.z, tx, tz) > 6 ? sprintSpeed(p) : 4.8, faceBall);
}

/** Deal with a ball on its way to the goal. Returns false when it is not one. */
function faceShot(p: PlayerState, faceBall: number, line: number): boolean {
  const b = ctx.s.ball;
  const tg = crossTime(line);
  if (tg < 0 || tg > 2.4 || !nearGoal(sample(path.y, tg) - 0.35, sample(path.z, tg) * 0.94)) return false;
  if (b.kickT < reaction(p)) {
    halt(p, faceBall);
    return true;
  }
  const r = readShot(p);
  if (!r) return false;
  if (r.y > jumpReach(p) + 0.1) {
    // It will pass over him. Back to the line, where it comes down.
    goTo(p, line - Math.sign(line) * 0.4, sample(path.z, tg), sprintSpeed(p), faceBall);
    return true;
  }
  const need = r.z - p.z;
  const gap = Math.abs(need);
  const side = need > 0 ? Math.PI / 2 : -Math.PI / 2;
  if (gap < SIDE_STEP - 0.05) {
    if (r.t < 0.2) setAct(p, Act.GkSave, 0.55, side, clamp(r.y / GOAL_H, 0, 1));
    else goTo(p, p.x, r.z, SHUFFLE, faceBall);
    return true;
  }
  // Steps come first, as long as they get him there. Otherwise he dives at the last moment that still suffices.
  const steps = (gap - SIDE_STEP) / (SHUFFLE - 0.3) + 0.14;
  if (steps < r.t - 0.12) {
    goTo(p, p.x, r.z, SHUFFLE, faceBall);
    return true;
  }
  if (coverAt(p, r.t) + 0.1 < gap + 0.35 || r.t < 0.32) {
    if (gap < coverAt(p, r.t) + 1.5) setAct(p, Act.GkDive, 1.15, side, clamp(r.y / GOAL_H, 0, 1));
    else halt(p, faceBall);
    return true;
  }
  goTo(p, p.x, r.z, SHUFFLE, faceBall);
  return true;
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

/* ---------------- ball meets keeper ---------------- */

/** Distance between the ball's way in this tick and the line from a to c. Also tells where along that line. */
function wayToLine(px: number, py: number, pz: number, a: Hands, c: Hands): { d: number; w: number } {
  const b = ctx.s.ball;
  const ex = c.x - a.x;
  const ey = c.y - a.y;
  const ez = c.z - a.z;
  const e2 = ex * ex + ey * ey + ez * ez || 1;
  let best = { d: 99, w: 0 };
  for (let k = 1; k <= 4; k++) {
    const x = lerp(px, b.x, k / 4);
    const y = lerp(py, b.y, k / 4);
    const z = lerp(pz, b.z, k / 4);
    const w = clamp(((x - a.x) * ex + (y - a.y) * ey + (z - a.z) * ez) / e2, 0, 1);
    const d = Math.sqrt((x - a.x - ex * w) ** 2 + (y - a.y - ey * w) ** 2 + (z - a.z - ez * w) ** 2);
    if (d < best.d) best = { d, w };
  }
  return best;
}

/**
 * Let the hands and the body of both keepers meet the ball. How cleanly the hands meet it, how fast it is and how good
 * the keeper is decide whether he holds it, pushes it away or only gets a fingertip to it. Returns true on contact.
 */
export function resolveKeepers(px: number, py: number, pz: number): boolean {
  const { s } = ctx;
  const b = s.ball;
  for (const side of [0, 1] as const) {
    const p = keeperOf(side);
    if (p.off || b.noTouch === p.id || !inOwnBox(p, b.x, b.z)) continue;
    if (Math.abs(p.x - b.x) > 2.2 || Math.abs(p.z - b.z) > 3) continue;
    const mineLast = b.lastTouch >= 0 && s.players[b.lastTouch].side === side;
    if (b.owner >= 0) {
      // He takes the ball off the attacker's foot when he is nearer to it.
      const c = s.players[b.owner];
      if (c.side === side || dist(c.x, c.z, b.x, b.z) < dist(p.x, p.z, b.x, b.z) + OFF_FOOT) continue;
    }
    // A pass back may not be handled, see resolveLoose.
    if (mineLast && b.kind === 'pass') continue;
    const diving = p.act === Act.GkDive && p.actT < 0.95;
    const saving = p.act === Act.GkSave && p.actT < 0.45;
    if (!diving && !saving && !free(p) && p.act !== Act.StandTackle && p.act !== Act.Stumble) continue;
    /** 1 when the ball meets the middle of the gloves, 0 at the last fingertip, below 0 for the body. */
    let clean = -1;
    let touchW = 0;
    if (diving) {
      const h = handsAt(p);
      const glove = 0.36 + edge(side) * 0.2;
      const own = { x: p.x, y: Math.max(0.3, lerp(0.85, h.y, 0.7)), z: p.z };
      const w = wayToLine(px, py, pz, own, { x: h.x, y: h.y, z: h.z });
      if (w.d > glove) continue;
      touchW = w.w;
      if (w.w > 0.72) clean = 1 - w.d / glove;
      else if (w.d > 0.34) continue;
    } else {
      // On his feet the hands go to the ball, if there is time.
      const lat = segDist(p.x, p.z, px, pz, b.x, b.z);
      const reach = saving ? SIDE_STEP : free(p) ? 0.72 : 0.5;
      if (lat > reach || b.y > (saving || b.kickT > 0.5 ? jumpReach(p) : 2.1)) continue;
      clean = 1 - (lat / reach) ** 2 * (saving ? 0.75 : 0.9);
      if (b.kickT < 0.2) clean -= (0.2 - b.kickT) * 3;
      if (clean < 0 && lat > 0.38) continue;
      touchW = 1;
    }
    meetBall(p, clean, diving, touchW, mineLast);
    return true;
  }
  return false;
}

function meetBall(p: PlayerState, clean: number, diving: boolean, along: number, mineLast: boolean): void {
  const { s } = ctx;
  const b = s.ball;
  const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy + b.vz * b.vz);
  const danger = !mineLast && speed > 9 && b.shooter >= 0;
  const g = grade(p);
  const high = b.y > 1.7;
  const crowd = pressure(p);
  const catching = 1.05 + g * 0.22 + (clean - 0.5) * 0.75 - Math.max(0, speed - 11) * 0.047 - (diving ? 0.22 : 0) - (high ? crowd * 0.35 : 0)
    + edge(p.side) * 0.5 + slip(p, 62) * 0.12;
  if (danger) {
    s.stats[p.side].saves++;
    s.stats[other(p.side)].onTarget++;
    emit('save', p.side, p.id, clamp(speed / 30, 0.2, 1));
  }
  if (clean >= 0 && catching > 0.5) {
    own(p);
    if (!diving) setAct(p, Act.GkHold, 99);
    else {
      // He lands with it and gets up, see LIE_TIME.
      setAct(p, Act.GkHold, 99);
      p.actPow = 1;
    }
    return;
  }
  const out = s.attack[p.side];
  const side = Math.sign(diving ? Math.sin(p.actDir) : b.z - p.z || b.z || 1);
  if (clean >= 0 && clean < 0.26 && speed > 13) {
    // Fingertips: the ball keeps most of its speed and only changes its line, away from the middle of the goal.
    const push = 2.2 + clean * 14;
    const up = b.y > 1.3 ? 1.5 + clean * 8 : 0.4;
    deflect(p, b.vx * 0.78, b.vy * 0.8 + up, b.vz * 0.78 + side * push, true);
    b.noTouchT = 0.6;
    return;
  }
  if (clean >= 0 && high && !danger) {
    // Too crowded to catch: punch it clear.
    const a = Math.atan2(clamp(b.z - p.z, -1, 1) * 0.8 + slip(p, 63) * 0.3, out);
    deflect(p, Math.cos(a) * 11, 5, Math.sin(a) * 11, true);
    b.noTouchT = 0.5;
    return;
  }
  // Pushed away. Firm hands steer it wide, a body just lets it bounce off.
  const firm = clean < 0 ? 0 : clamp(0.35 + clean * 0.5 + g * 0.25, 0, 1);
  const back = speed * lerp(0.34, 0.2, firm);
  const wide = firm * (4.5 + speed * 0.1);
  const vx = out * (back * 0.8 + 0.8);
  const vz = side * wide + b.vz * 0.2 + slip(p, 64) * 2 * (1 - firm);
  const vy = clean >= 0 ? 1 + b.y * 0.9 : 0.6 + Math.abs(slip(p, 65)) * 1.6;
  deflect(p, vx, vy, vz, true);
  b.noTouchT = along > 0.5 ? 0.5 : 0.35;
}

/* ---------------- penalties ---------------- */

/** The keeper commits at the moment a penalty is struck. */
export function penaltyDive(side: Side, choice: number): void {
  const { s, cfg } = ctx;
  const k = keeperOf(side);
  const b = s.ball;
  let z = choice;
  const human = cfg.control[side] === 'human' && choice !== 9;
  if (!human) {
    const t = PEN_X / Math.max(Math.abs(b.vx), 1);
    const real = Math.sign(b.vz * t > 0.9 ? 1 : b.vz * t < -0.9 ? -1 : 0);
    const read = [0.18, 0.3, 0.42][skill(side)];
    const g = rnd(cfg.seed, s.tick, k.id, 140);
    z = g < read ? real : Math.floor(rnd(cfg.seed, s.tick, k.id, 141) * 3) - 1;
  } else if (choice === 0) k.coolT = STAY_TIME;
  if (z === 0) return;
  // The side is a guess. The height is not: the hands go for the ball once it is on its way.
  const t = crossTime(k.x);
  const y = t < 0 ? 0.7 : sample(path.y, t) + slip(k, 66) * 0.3;
  setAct(k, Act.GkDive, 1.2, z > 0 ? Math.PI / 2 : -Math.PI / 2, clamp(y / GOAL_H, 0.05, 1));
  // He leaves with the kick, not after it.
  k.actT = DIVE_LOAD;
}

