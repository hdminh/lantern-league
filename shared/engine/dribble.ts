import type { ActCode, PlayerState } from '../types.ts';
import { Act, DIR_MASK, isSkill, Key } from '../types.ts';
import { BALL_R, DT, HX } from '../constants.ts';
import { carryOn } from './ai.ts';
import { buildPath, rollAfter, rollSpin, rollTo } from './ball.ts';
import { aimError, ctx, emit, free, info, jogSpeed, lying, nearestOpponent, prog, setAct, sprintSpeed } from './ctx.ts';
import { bitsToDir, dropBuffer, humanKick, isPass, pressure, slip, touched } from './kicks.ts';
import { angDiff, clamp, dist, len, lerp } from './math.ts';
import { halt, intents, run } from './movement.ts';
import { startMove } from './skills.ts';

/** A foot gets to a ball this close. */
export const REACH = 0.95;
/** Shortest time between two touches of the same player. */
const QUICKEST = 0.14;

export const ballGap = (p: PlayerState): number => dist(p.x, p.z, ctx.s.ball.x, ctx.s.ball.z);

/** The owner has the ball where he can play it now. While it rolls ahead of him he has to catch up first. */
export function atFeet(p: PlayerState): boolean {
  const b = ctx.s.ball;
  if (b.owner !== p.id) return false;
  if (p.act === Act.GkHold) return !lying(p);
  return b.noTouch !== p.id && ballGap(p) < REACH + (kickAsked(p) ? 0.35 : 0.1) && b.y < 1.9;
}

/** A human has let go of a kick key and waits for the foot. He stretches for the ball then. */
function kickAsked(p: PlayerState): boolean {
  const m = ctx.s.sides[p.side];
  return ctx.cfg.control[p.side] === 'human' && m.active === p.id && m.buffer.key !== 0;
}

/** The wanted direction is far from the way the ball rolls. */
function turning(w: Wish): boolean {
  const b = ctx.s.ball;
  return w.v > 0.5 && len(b.vx, b.vz) > 0.8 && Math.abs(angDiff(Math.atan2(b.vz, b.vx), Math.atan2(w.z, w.x))) > 0.45;
}

/** Direction (unit) and speed the carrier wants. */
interface Wish {
  x: number;
  z: number;
  v: number;
}

/** Filled by steerCarrier and read by dribble on the same tick. */
const wish: Wish = { x: 1, z: 0, v: 0 };

/** 0 for a rating of 45, 1 for 95. */
const grade = (rating: number): number => clamp((rating - 45) / 50, 0, 1);

interface Plan {
  /** Seconds until the next touch. */
  t: number;
  /** Where the ball should be then, relative to the body. */
  lead: number;
}

/** Length of a touch. At a sprint the ball goes further ahead, close to an opponent or before a kick it stays near. */
function planTouch(p: PlayerState, v: number): Plan {
  const { s, cfg } = ctx;
  const m = s.sides[p.side];
  const charging = cfg.control[p.side] === 'human' && m.active === p.id && (m.chargeKey !== 0 || m.buffer.key !== 0);
  let t: number;
  let lead: number;
  if (v < 0.5) {
    t = 0.24;
    lead = 0.4;
  } else if (v < 4) {
    t = 0.28;
    lead = 0.42;
  } else {
    const fast = clamp((v - 5.2) / 2.6, 0, 1);
    t = lerp(0.34, 0.56, fast);
    lead = lerp(0.5, 0.78, fast);
  }
  if (charging) {
    t = Math.min(t, 0.3);
    lead = Math.min(lead, 0.55);
  }
  // With an opponent close to where the ball will go, the touches become short. Good dribblers keep it closer.
  const { d, o } = nearestOpponent(p);
  if (o && v > 0.5 && d < 8) {
    // Where both will be about when the ball is met again.
    const soon = 0.4;
    const reach = dist(p.x + wish.x * v * soon, p.z + wish.z * v * soon, o.x + o.vx * soon, o.z + o.vz * soon);
    const crowd = clamp((3.6 - reach) / 1.8, 0, 1) * lerp(0.6, 1, grade(info(p).ratings.dribbling));
    t *= 1 - 0.42 * crowd;
    lead *= 1 - 0.3 * crowd;
  }
  return { t, lead };
}

/** Which way the ball goes from the body: ahead, or away from the opponent while shielding. */
function leadDir(p: PlayerState): { x: number; z: number } {
  if (p.stance === 1) {
    const { d, o } = nearestOpponent(p);
    if (o && d < 4 && d > 0.05) return { x: (p.x - o.x) / d, z: (p.z - o.z) / d };
  }
  return wish.v > 0.3 ? { x: wish.x, z: wish.z } : { x: Math.cos(p.heading), z: Math.sin(p.heading) };
}

/**
 * Turn what the carrier wants into a run that meets the ball. He runs where the ball will be at the next touch,
 * so a heavy touch makes him stretch his legs and a turn takes him round the ball.
 */
export function steerCarrier(p: PlayerState): void {
  const b = ctx.s.ball;
  const i = intents[p.id];
  wish.x = i.x;
  wish.z = i.z;
  wish.v = i.v;
  if (!free(p) || p.act === Act.GkHold) return;
  const gap = ballGap(p);
  const speed = len(b.vx, b.vz);
  if (wish.v < 0.3 && gap < 0.8 && speed < 0.5) return;
  if (gap > REACH && (turning(wish) || kickAsked(p))) {
    // Straight to the ball: nothing else can be done before the foot is there.
    run(p, b.x + b.vx * 0.12 - p.x, b.z + b.vz * 0.12 - p.z, sprintSpeed(p), i.face);
    return;
  }
  const left = clamp(p.touchDur - p.touchT, 0.1, 0.45);
  // Where the ball will be by then.
  let cx = b.x + b.vx * left;
  let cz = b.z + b.vz * left;
  if (b.y < 0.2 && speed > 0.05) {
    const { d } = rollAfter(speed, left);
    cx = b.x + (b.vx / speed) * d;
    cz = b.z + (b.vz / speed) * d;
  }
  const { lead } = planTouch(p, wish.v);
  const to = leadDir(p);
  let vx = (cx - to.x * lead - p.x) / left;
  let vz = (cz - to.z * lead - p.z) / left;
  if (gap < REACH) {
    // The next touch puts the ball right, so the arrows count for more than the present place of the ball.
    vx = lerp(wish.x * wish.v, vx, 0.35);
    vz = lerp(wish.z * wish.v, vz, 0.35);
  }
  const v = len(vx, vz);
  const top = gap > REACH ? sprintSpeed(p) : Math.max(wish.v * 1.12, 3.2);
  if (v < 0.25) halt(p, i.face);
  else run(p, vx, vz, Math.min(v, top), i.face);
}

/** Where the body will be after time t if it now speeds up towards the wanted velocity. */
function bodyAfter(p: PlayerState, w: Wish, t: number): { x: number; z: number } {
  const dx = w.x * w.v - p.vx;
  const dz = w.z * w.v - p.vz;
  const d = len(dx, dz);
  const a = 10.5;
  const t1 = Math.min(t, d / a);
  const k = d < 1e-6 ? 0 : (a * (t * t1 - (t1 * t1) / 2)) / d;
  return { x: p.x + p.vx * t + dx * k, z: p.z + p.vz * t + dz * k };
}

/** Multiplies the errors of dribbling touches: 1 at a rating of 74. */
export const clumsy = (p: PlayerState): number =>
  lerp(1.55, 0.6, grade(info(p).ratings.dribbling)) * Math.sqrt(aimError(p.side)) * (1 + Math.max(0, 40 - p.stamina) * 0.01);

/**
 * Push the ball to where the foot will meet it again after time t. The body has inertia and the ball slows down,
 * both are part of the sum. error is the spread of a bad touch in radians and as a share of the speed.
 */
export function tap(p: PlayerState, w: Wish, plan: Plan, to: { x: number; z: number }, error: number): void {
  const b = ctx.s.ball;
  const body = bodyAfter(p, w, plan.t);
  const dx = body.x + to.x * plan.lead - b.x;
  const dz = body.z + to.z * plan.lead - b.z;
  const d = len(dx, dz);
  const a = Math.atan2(dz, dx) + slip(p, 70) * error;
  // A soft touch leaves half of the roll out: the ball drags at first and waits for the runner.
  const v = d < 0.03 ? 0 : rollTo(d, plan.t, 0.5) * Math.max(0.3, 1 + slip(p, 71) * error * 0.9);
  b.vx = Math.cos(a) * v;
  b.vz = Math.sin(a) * v;
  b.vy = b.y > 0.3 ? Math.min(b.vy, 0) * 0.3 : 0;
  rollSpin(b, 0.5);
  b.wy = 0;
  b.lastTouch = p.id;
  touched(p);
  p.touchDur = plan.t;
  emit('touch', p.side, p.id, clamp(v / 14, 0.1, 1));
}

/** Give up the ball that ran away. The same player is still the first to go after it. */
export function lose(p: PlayerState, mine: boolean): void {
  const b = ctx.s.ball;
  b.owner = -1;
  b.kind = 'touch';
  b.kickT = 0;
  b.target = mine ? p.id : -1;
  buildPath(b);
}

/** Shielding: the sole drags the ball to the side away from the opponent and keeps it there. True when it did. */
export function shieldBall(p: PlayerState): boolean {
  if (p.stance !== 1 || !free(p) || ctx.s.ball.noTouch === p.id || ballGap(p) > REACH || ctx.s.ball.y > 0.5) return false;
  const { d, o } = nearestOpponent(p);
  if (!o || d > 4 || d < 0.05) return false;
  draw(p, ((p.x - o.x) / d) * 0.52, ((p.z - o.z) / d) * 0.52, 9);
  ctx.s.ball.lastTouch = p.id;
  newBall(p);
  return true;
}

/** The carrier's feet and the ball, after both have moved. */
export function dribble(p: PlayerState): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  const gap = ballGap(p);
  const v = len(p.vx, p.vz);
  if (gap > 2.3 + v * 0.14 || (gap > REACH && b.y > 1.2)) {
    lose(p, true);
    return;
  }
  const inHands = p.act === Act.GkHold;
  if (!free(p) && !inHands) return;
  const m = s.sides[p.side];
  const human = cfg.control[p.side] === 'human' && m.active === p.id;
  if (human && m.buffer.key !== 0 && atFeet(p)) {
    // Asked for while the ball was rolling ahead. Now the foot is there.
    const { key, charge, mods, dir } = m.buffer;
    m.buffer.key = 0;
    m.buffer.t = 0;
    if (key !== Key.Skill) humanKick(p, key, charge, mods, dir);
    else if (!inHands) {
      const d = bitsToDir(dir);
      // For a skill key the charge holds the move. He may have turned since, so it is not chosen again.
      startMove(p, charge as ActCode, d.any ? Math.atan2(d.z, d.x) : p.heading);
    }
    return;
  }
  if (inHands) return;
  if (gap > REACH + (turning(wish) ? 0.35 : 0) || b.y > 0.8 || b.noTouch === p.id || p.touchT < QUICKEST) return;
  const bv = len(b.vx, b.vz);
  let due = p.touchT >= p.touchDur;
  let turn = 0;
  if (wish.v > 0.5) {
    turn = bv > 0.8 ? Math.abs(angDiff(Math.atan2(b.vz, b.vx), Math.atan2(wish.z, wish.x))) : 0;
    // A new direction, a new pace, or the ball lies on the wrong side of the body.
    due ||= turn > 0.45 || bv < wish.v * 0.55 || bv > wish.v * 1.7;
  } else due = bv > 0.45 || (due && gap > 0.75);
  if (p.stance === 1) due ||= gap > 0.75;
  if (!due) return;
  if (wish.v <= 0.5 && bv <= 0.45 && gap <= 0.75) return;
  newBall(p);
  const plan = planTouch(p, wish.v);
  if (turn > 0.9) plan.t *= 0.8;
  const spread = 0.035 + v * 0.006 + Math.min(turn, 2.2) * 0.045 + pressure(p) * 0.045 + Math.max(0, gap - 0.7) * 0.25;
  tap(p, wish, plan, leadDir(p), spread * clumsy(p));
}

/* ---------------- first touch ---------------- */

/** A touch by p ends the shot that the ball was. */
export function newBall(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  if (b.shooter < 0) return;
  // Stopping a shot from behind the own goal line drags the ball in. That stays the shooter's goal.
  const behind = -Math.min(prog(p.side, p.x), prog(p.side, b.x)) > HX - 0.3;
  if (!behind || s.players[b.shooter].side === p.side) b.shooter = -1;
}

/** Make p the player in charge. The ball itself does not change. */
export function own(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const from = b.lastTouch;
  if (from >= 0 && from !== p.id && s.players[from].side === p.side && isPass(b)) s.stats[p.side].passesDone++;
  b.owner = p.id;
  b.lastTouch = p.id;
  b.target = -1;
  b.kind = 'none';
  b.offside = 0;
  newBall(p);
  b.noTouch = -1;
  dropBuffer(p);
  p.runT = 0;
  if (ctx.cfg.control[p.side] === 'ai') p.coolT = Math.max(p.coolT, 0.3);
  if (p.act === Act.Kick || p.act === Act.Header) p.actT = p.actDur;
}

/**
 * How well a player can kill the ball, 0..1. Every part of it can be seen on the pitch: how hard and how high the ball
 * comes, whether it bounces or spins, how far he has to stretch, whether it comes from behind him, how fast he runs,
 * who is at his back, how tired he is, and how good he is.
 */
export function touchQuality(p: PlayerState): number {
  const b = ctx.s.ball;
  const rel = Math.sqrt((b.vx - p.vx) ** 2 + (b.vz - p.vz) ** 2);
  const y = b.y - BALL_R;
  // The thigh and the chest give way more than a boot does.
  const hard = clamp((rel - 5.5) / 15.5, 0, 1.5) ** 1.2 * (y > 0.6 && y < 1.35 ? 0.7 : 0.88);
  // On the ground is easiest, the thigh and the chest are fine, shin height and the head are not.
  const height = y < 0.12 ? 0 : y < 0.6 ? 0.13 : y < 1.35 ? 0.06 : 0.17;
  const bounce = clamp(Math.abs(b.vy) / 12, 0, 1) * (y < 0.6 ? 0.16 : 0.1);
  const spin = clamp(Math.abs(b.wy) / 60, 0, 1) * 0.08;
  const gap = dist(p.x, p.z, b.x, b.z);
  const stretch = clamp((gap - 0.5) / 0.4, 0, 1) * 0.16;
  // The angle between where he looks and where the ball comes from.
  const blind = rel > 3 ? clamp(Math.abs(angDiff(Math.atan2(p.vz - b.vz, p.vx - b.vx), p.heading)) - 1.4, 0, 1.4) * 0.12 : 0;
  const pace = clamp((len(p.vx, p.vz) - 4) / 5, 0, 1) * 0.08;
  const tired = clamp((40 - p.stamina) / 40, 0, 1) * 0.12;
  const load = hard + height + bounce + spin + stretch + blind + pace + tired + pressure(p) * 0.13;
  const skill = grade(info(p).ratings.dribbling);
  return clamp(1.02 - load * lerp(1.35, 0.6, skill) * Math.sqrt(aimError(p.side)) + slip(p, 72) * 0.08, 0.04, 1);
}

/** What the receiver wants to do with his first touch. */
function touchWish(p: PlayerState): Wish {
  const { s, cfg } = ctx;
  const m = s.sides[p.side];
  if (cfg.control[p.side] === 'human' && m.active === p.id) {
    // Arrows still held from aiming the pass say nothing about this touch.
    const keys = m.prevHeld & ~m.latch;
    if ((keys & Key.Shield) !== 0) return { x: 0, z: 0, v: 0 };
    const d = bitsToDir(keys & DIR_MASK);
    if (d.any) return { x: d.x, z: d.z, v: (keys & Key.Sprint) !== 0 ? sprintSpeed(p, true) : jogSpeed(p, true) };
    const v = len(p.vx, p.vz);
    // A man who ran onto a through ball goes on with it.
    const on = s.ball.kind === 'through' || s.ball.kind === 'loftThrough' ? 0.92 : 0.6;
    return v > 2.5 ? { x: p.vx / v, z: p.vz / v, v: v * on } : { x: 0, z: 0, v: 0 };
  }
  if (p.slot === 0) return { x: s.attack[p.side], z: 0, v: 1.5 };
  carryOn(p, nearestOpponent(p).d);
  const i = intents[p.id];
  return { x: i.x, z: i.z, v: i.v };
}

/** Bring a loose ball under control, as well as the player can. */
export function control(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const q = touchQuality(p);
  const inX = b.vx - p.vx;
  const inZ = b.vz - p.vz;
  const rel = len(inX, inZ);
  const { y } = b;
  const w = touchWish(p);
  const { shooter } = b;
  own(p);
  // A shot that slips through this touch is still the shooter's. The next touch makes it a new ball.
  if (shooter >= 0 && s.players[shooter].side !== p.side) b.shooter = shooter;
  const kick = s.sides[p.side];
  const human = ctx.cfg.control[p.side] === 'human' && kick.active === p.id;
  // The push that a perfect touch would give.
  const plan: Plan = { t: w.v > 6 ? 0.5 : w.v > 0.5 ? 0.38 : 0.26, lead: w.v > 6 ? 0.75 : 0.48 };
  const face = Math.atan2(-inZ, -inX);
  const to = w.v > 0.3 ? { x: w.x, z: w.z } : { x: Math.cos(rel > 2 ? face : p.heading), z: Math.sin(rel > 2 ? face : p.heading) };
  tap(p, w, plan, to, 0.04 * clumsy(p));
  // What the foot did not take off the ball is left over. Either it slips on under the foot, or a stiff foot sends it
  // back like a wall. Never quite straight.
  const loose = (1 - q) ** 1.2;
  const under = slip(p, 75) > 0.35;
  const left = loose * (under ? 0.7 : -0.5);
  const a = slip(p, 73) * 0.6;
  const c = Math.cos(a);
  const n = Math.sin(a);
  b.vx += (inX * c - inZ * n) * left;
  b.vz += (inX * n + inZ * c) * left;
  // A good touch takes the ball down, a bad one lets it pop up.
  const up = rel * loose * 0.16 * (1 + slip(p, 74) * 0.5);
  b.vy = y > 0.5 ? Math.max(-1, up + 0.4) : up > 0.6 ? up : 0;
  if (p.act === Act.Move || p.act === Act.Trap) setAct(p, Act.Trap, 0.32, face, y > 1.35 ? 1 : y > 0.5 ? 0.5 : 0);
  if (human && kick.buffer.key === 0 && w.v < 0.3) p.touchDur = 0.2;
  // Off balance after a bad touch, it takes a moment to get a foot to the ball again.
  const heavy = rel * Math.abs(left);
  if (heavy > 1.8) {
    b.noTouch = p.id;
    b.noTouchT = clamp((heavy - 1) * 0.13, 0, 0.6);
  }
}

/** Hold the ball in the hands. */
export function carryInHands(p: PlayerState): void {
  const b = ctx.s.ball;
  b.x = p.x + Math.cos(p.heading) * 0.36;
  b.z = p.z + Math.sin(p.heading) * 0.36;
  b.y = 1.12;
  b.vx = p.vx;
  b.vz = p.vz;
  b.vy = 0;
  b.wx = b.wy = b.wz = 0;
}

/** Move the ball with the foot towards a point beside the body, for skill moves. */
export function draw(p: PlayerState, tx: number, tz: number, grip: number): void {
  const b = ctx.s.ball;
  const px = b.x;
  const pz = b.z;
  const k = clamp(DT * grip, 0, 1);
  b.x += p.vx * DT + (p.x + tx - b.x) * k;
  b.z += p.vz * DT + (p.z + tz - b.z) * k;
  b.y += (BALL_R - b.y) * clamp(DT * 14, 0, 1);
  b.vx = (b.x - px) / DT;
  b.vz = (b.z - pz) / DT;
  b.vy = 0;
  rollSpin(b);
  b.wy = 0;
}

