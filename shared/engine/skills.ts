import type { ActCode, PlayerState } from '../types.ts';
import { Act, Key } from '../types.ts';
import { DT } from '../constants.ts';
import { buildPath } from './ball.ts';
import { ctx, edge, emit, info, jogSpeed, nearestOpponent, setAct, sprintSpeed } from './ctx.ts';
import { ballGap, clumsy, draw, lose, newBall, REACH, tap } from './dribble.ts';
import { dropBuffer, judgeOffside, touched } from './kicks.ts';
import { angDiff, clamp, dist, len, lerp, rnd } from './math.ts';

interface Move {
  dur: number;
  /** Spread of the touch that ends the move, before the dribbling rating. */
  risk: number;
  /** Chance to wrong-foot a machine-controlled defender. */
  trick: number;
  /** Seconds before the next move. */
  rest: number;
}

const MOVES: Partial<Record<ActCode, Move>> = {
  [Act.SkillBurst]: { dur: 0.42, risk: 0.05, trick: 0, rest: 1 },
  [Act.SkillOver]: { dur: 0.56, risk: 0.04, trick: 0.34, rest: 0.75 },
  [Act.SkillStep]: { dur: 0.42, risk: 0.05, trick: 0.3, rest: 0.95 },
  [Act.SkillRoll]: { dur: 0.36, risk: 0.05, trick: 0.2, rest: 0.8 },
  [Act.SkillSpin]: { dur: 0.6, risk: 0.09, trick: 0.18, rest: 1.2 },
  [Act.SkillDrag]: { dur: 0.42, risk: 0.04, trick: 0.14, rest: 0.8 },
  [Act.SkillCruyff]: { dur: 0.5, risk: 0.08, trick: 0.36, rest: 1.1 },
  [Act.SkillElastico]: { dur: 0.46, risk: 0.11, trick: 0.46, rest: 1.25 },
  [Act.SkillFlick]: { dur: 0.55, risk: 0.1, trick: 0.1, rest: 1.6 },
  [Act.SkillFake]: { dur: 0.42, risk: 0.05, trick: 0.42, rest: 0.9 },
};

/** Seconds until a flicked ball is down at the height of the thigh again. */
const AIR = 1.08;

/** Which move the keys mean at this speed and angle. */
function choose(rel: number, v: number, mods: number): ActCode {
  if ((mods & Key.ModQ) !== 0 && rel < 1.6) return Act.SkillFlick;
  if ((mods & Key.ModZ) !== 0 && rel < 1.95) return Act.SkillElastico;
  // Halfway between straight on and a diagonal. The body is never quite in line with the arrows.
  if (rel < 0.42) return v > 5.5 ? Act.SkillBurst : Act.SkillOver;
  if (rel < 1.2) return Act.SkillStep;
  if (rel < 2.3) return v > 4.2 ? Act.SkillSpin : Act.SkillRoll;
  return v > 3 ? Act.SkillCruyff : Act.SkillDrag;
}

/** The move that the keys mean for this player now. mods may hold Q or Z. */
export const skillFor = (p: PlayerState, dir: number, mods = 0): ActCode =>
  choose(Math.abs(angDiff(dir, p.heading)), len(p.vx, p.vz), mods);

/** Begin a skill move towards a direction. */
export function startSkill(p: PlayerState, dir: number, mods = 0): void {
  startMove(p, skillFor(p, dir, mods), dir);
}

/** Begin a move that was chosen before, see the buffer of a side. */
export function startMove(p: PlayerState, act: ActCode, dir: number): void {
  begin(p, act, dir, angDiff(dir, p.heading));
}

/** Pull out of a shot and take the ball past the man who throws himself in front of it. */
export function fakeShot(p: PlayerState, dir: number): void {
  begin(p, Act.SkillFake, dir, angDiff(dir, p.heading));
}

function begin(p: PlayerState, act: ActCode, dir: number, turn: number): void {
  const move = MOVES[act]!;
  setAct(p, act, move.dur, dir, 0.5);
  // The foot on the side he goes to leads the move.
  p.foot = turn < 0 ? -1 : 1;
  p.coolT = move.rest + move.dur - (info(p).ratings.dribbling - 60) * 0.006;
  p.stamina = Math.max(0, p.stamina - 1.5);
  if (act === Act.SkillBurst) knock(p, dir);
}

/** Knock the ball well ahead and run after it. With a man right in the way it goes past him on the open side. */
function knock(p: PlayerState, to: number): void {
  let dir = to;
  const { d, o } = nearestOpponent(p);
  if (o && d < 4) {
    const off = angDiff(Math.atan2(o.z - p.z, o.x - p.x), to);
    const need = Math.asin(Math.min(1, 0.85 / Math.max(d, 1)));
    if (Math.abs(off) < need) {
      // Dead ahead there is no open side, so the foot decides.
      const past = Math.abs(off) < 0.06 ? p.foot : -Math.sign(off);
      dir = to + off + past * Math.min(need, 0.5);
      p.actDir = dir;
    }
  }
  const x = Math.cos(dir);
  const z = Math.sin(dir);
  const v = sprintSpeed(p) * 1.02;
  tap(p, { x, z, v }, { t: 1.05, lead: 2.2 }, { x, z }, MOVES[Act.SkillBurst]!.risk * clumsy(p));
}

/** Velocity of the body during a move, as speed along the heading of the move and the way he faces. */
export function skillBody(p: PlayerState): { dir: number; v: number; accel: number; face: number; turn: number } {
  const t = p.actT;
  const u = t / p.actDur;
  const go = p.actDir;
  const old = p.heading;
  switch (p.act) {
    case Act.SkillBurst:
      return { dir: go, v: sprintSpeed(p) * 1.06, accel: 22, face: go, turn: 11 };
    case Act.SkillOver:
      return { dir: old, v: Math.min(3.6, len(p.vx, p.vz) + 0.6), accel: 14, face: old, turn: 8 };
    case Act.SkillStep:
      // The shoulder drops to one side, then he goes to the other.
      return u < 0.4
        ? { dir: go - p.foot * 1.5, v: 2.8, accel: 18, face: old, turn: 8 }
        : { dir: go, v: 6.2, accel: 26, face: go, turn: 14 };
    case Act.SkillRoll:
      return { dir: go, v: 4.8, accel: 30, face: old, turn: 8 };
    case Act.SkillSpin:
      return { dir: go, v: 5.4, accel: 24, face: go, turn: 14 };
    case Act.SkillDrag:
      return { dir: go, v: 3.8, accel: 30, face: old, turn: 8 };
    case Act.SkillCruyff:
      return u < 0.36
        ? { dir: old, v: 1.6, accel: 20, face: old, turn: 8 }
        : { dir: go, v: 5.2, accel: 24, face: go, turn: 15 };
    case Act.SkillElastico:
      return u < 0.42
        ? { dir: go - p.foot * 1.3, v: 3.4, accel: 22, face: old, turn: 8 }
        : { dir: go, v: 6.2, accel: 30, face: go, turn: 14 };
    case Act.SkillFlick:
      return { dir: go, v: u < 0.4 ? 5 : sprintSpeed(p), accel: 16, face: go, turn: 11 };
    default:
      // Fake shot: he checks, then leaves.
      return u < 0.55 ? { dir: old, v: 1.8, accel: 18, face: old, turn: 6 } : { dir: go, v: 5.8, accel: 26, face: go, turn: 14 };
  }
}

/**
 * Move the ball during a skill move. Returns false when it rolls freely at this moment, and true when the foot has
 * already moved it.
 */
export function skillBall(p: PlayerState): boolean {
  const { s } = ctx;
  const b = s.ball;
  newBall(p);
  const move = MOVES[p.act]!;
  const t = p.actT;
  const u = Math.min(1, t / p.actDur);
  const x = Math.cos(p.actDir);
  const z = Math.sin(p.actDir);
  const fx = Math.cos(p.heading);
  const fz = Math.sin(p.heading);
  /** True on the one tick that passes the given moment. */
  const at = (when: number): boolean => t >= when && t - DT < when;
  if (at(0.12)) wrongFoot(p, move);
  if (ballGap(p) > REACH + 0.35 && p.act !== Act.SkillBurst && p.act !== Act.SkillFlick) return false;
  const leave = (v: number): void => {
    const body = Math.min(v, sprintSpeed(p, true));
    tap(p, { x, z, v: body }, { t: 0.36, lead: 0.6 }, { x, z }, move.risk * clumsy(p));
  };
  switch (p.act) {
    case Act.SkillBurst:
    case Act.SkillOver:
      if (p.act === Act.SkillOver && at(0.02)) {
        const v = Math.min(3.6, len(p.vx, p.vz) + 0.6);
        tap(p, { x: fx, z: fz, v }, { t: 0.5, lead: 0.5 }, { x: fx, z: fz }, 0.03 * clumsy(p));
      }
      return false;
    case Act.SkillStep:
      // The ball comes along for the drop of the shoulder.
      if (at(0.02)) tap(p, { x: fx, z: fz, v: 3.2 }, { t: 0.16, lead: 0.55 }, { x: fx, z: fz }, 0.03 * clumsy(p));
      if (at(0.17)) leave(6.2);
      return false;
    case Act.SkillRoll:
      draw(p, x * lerp(-0.1, 0.5, u) + fx * 0.38, z * lerp(-0.1, 0.5, u) + fz * 0.38, 18);
      break;
    case Act.SkillSpin: {
      // The sole keeps the ball under the body while it turns round it.
      const w = p.actDir + p.foot * Math.sin(u * Math.PI) * 1.1;
      draw(p, Math.cos(w) * 0.42, Math.sin(w) * 0.42, 16);
      break;
    }
    case Act.SkillDrag:
      draw(p, x * 0.45, z * 0.45, 13);
      break;
    case Act.SkillCruyff: {
      // Across the body, then through behind the standing leg.
      if (u < 0.3) draw(p, fx * 0.45, fz * 0.45, 14);
      else draw(p, x * 0.5 - z * 0.12 * p.foot, z * 0.5 + x * 0.12 * p.foot, 12);
      break;
    }
    case Act.SkillElastico: {
      const w = u < 0.42 ? p.actDir - p.foot * 1.15 : p.actDir;
      draw(p, Math.cos(w) * 0.56, Math.sin(w) * 0.56, u < 0.42 ? 15 : 20);
      break;
    }
    case Act.SkillFlick:
      if (t < 0.22) {
        // Rolled up the calf first.
        draw(p, fx * lerp(0.35, -0.1, t / 0.22), fz * lerp(0.35, -0.1, t / 0.22), 16);
        b.y = lerp(0.11, 0.45, t / 0.22);
        return true;
      }
      if (at(0.22)) {
        // It comes down in front of him, one step ahead of the pace he will have by then.
        const m = s.sides[p.side];
        const hurry = ctx.cfg.control[p.side] !== 'human' || m.active !== p.id || (m.prevHeld & Key.Sprint) !== 0;
        const top = sprintSpeed(p);
        const start = clamp((top - len(p.vx, p.vz)) / 22, 0, 0.2);
        const path = top * (0.33 - start) + (hurry ? top : jogSpeed(p) + 0.5) * (AIR - 0.33);
        const v = (path + (p.x - b.x) * x + (p.z - b.z) * z + 0.35) / AIR;
        const e = move.risk * clumsy(p);
        const a = p.actDir + (rnd(ctx.cfg.seed, b.touches, p.id, 81) - 0.5) * 2 * e;
        judgeOffside(p);
        lose(p, true);
        dropBuffer(p);
        b.lastTouch = p.id;
        b.vx = Math.cos(a) * v;
        b.vz = Math.sin(a) * v;
        b.vy = 5.9 + (rnd(ctx.cfg.seed, b.touches, p.id, 82) - 0.5) * 4 * e;
        b.noTouch = p.id;
        b.noTouchT = 0.5;
        touched(p);
        buildPath(b);
        emit('touch', p.side, p.id, 0.7);
      }
      return false;
    default:
      if (t < 0.24) {
        draw(p, fx * 0.46, fz * 0.46, 14);
        return true;
      }
      if (at(0.24)) leave(5.8);
      return false;
  }
  if (t + DT >= p.actDur) leave(len(p.vx, p.vz) + 0.6);
  return true;
}

/** A defender close in front may shift his weight to the wrong side. A human decides that for himself. */
function wrongFoot(p: PlayerState, move: Move): void {
  const { s, cfg } = ctx;
  if (move.trick === 0) return;
  const from = p.side === 0 ? 11 : 0;
  for (let i = from + 1; i < from + 11; i++) {
    const o = s.players[i];
    if (o.off || o.act !== Act.Move) continue;
    if (cfg.control[o.side] === 'human' && s.sides[o.side].active === i) continue;
    const d = dist(p.x, p.z, o.x, o.z);
    if (d > 2.7 || Math.abs(angDiff(Math.atan2(o.z - p.z, o.x - p.x), p.heading)) > 1.5) continue;
    const chance = move.trick + (info(p).ratings.dribbling - info(o).ratings.defending) * 0.008 - edge(o.side) * 0.6;
    if (rnd(cfg.seed, s.ball.touches, i, 80) < chance) setAct(o, Act.Stumble, 0.42, o.heading, 0.3);
  }
}
