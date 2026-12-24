import type { EventType, GameState, MatchConfig, MatchEvent, PlayerInfo, PlayerState, Side } from '../types.ts';
import { Act } from '../types.ts';
import { HX, HZ } from '../constants.ts';
import { getTeam } from '../teams.ts';
import { path, PATH_DT, PATH_N } from './ball.ts';
import { clamp, dist, len } from './math.ts';

/** Values for the tick being computed. Nothing here survives a tick, so replay stays exact. */
export const ctx = {
  cfg: null as unknown as MatchConfig,
  s: null as unknown as GameState,
  out: undefined as MatchEvent[] | undefined,
  count: 0,
  /** Offside line for each attacking side, as progress towards the opponent goal. */
  line: [0, 0] as [number, number],
};

export const other = (side: Side): Side => (side === 0 ? 1 : 0);

export function emit(type: EventType, side: Side, player: number, power = 0): void {
  if (!ctx.out) return;
  const b = ctx.s.ball;
  ctx.out.push({ id: ctx.s.tick * 32 + (ctx.count++ & 31), type, side, player, x: b.x, z: b.z, power });
}

export const info = (p: PlayerState): PlayerInfo => getTeam(ctx.cfg.teams[p.side]).players[p.slot];

/** 0 easy, 1 normal, 2 hard. Team-mates of a human always play at normal. */
export function skill(side: Side): number {
  if (ctx.cfg.control[side] === 'human') return 1;
  // With two AI sides, side 0 is the normal yardstick and side 1 gets the chosen level.
  if (side === 0 && ctx.cfg.control[1] === 'ai') return 1;
  return ctx.cfg.difficulty;
}

/** Handicap row: 0 easy, 1 normal, 2 hard, 3 for team-mates of a human and the yardstick side. */
function row(side: Side): number {
  const { control, difficulty } = ctx.cfg;
  return control[side] === 'human' || (side === 0 && control[1] === 'ai') ? 3 : difficulty;
}
const SPEED = [0.83, 0.905, 1.02, 1];
const ERROR = [2.2, 1.6, 0.85, 1];
const EDGE = [-0.24, -0.1, 0.03, 0];
/** Multiplies aim error. */
export const aimError = (side: Side): number => ERROR[row(side)];
/** Added to interception, tackle and save chances. */
export const edge = (side: Side): number => EDGE[row(side)];

/** Progress along the attacking direction: -HX own goal, +HX opponent goal. */
export const prog = (side: Side, x: number): number => x * ctx.s.attack[side];

export function sprintSpeed(p: PlayerState, onBall = false): number {
  const r = info(p).ratings;
  const base = 6.7 + ((r.pace - 40) / 59) * 2.5;
  const tired = p.stamina < 35 ? 1 - ((35 - p.stamina) / 35) * 0.12 : 1;
  const ball = onBall ? 0.88 + (r.dribbling - 40) * 0.0011 : 1;
  return base * tired * ball * SPEED[row(p.side)];
}

export function jogSpeed(p: PlayerState, onBall = false): number {
  const r = info(p).ratings;
  return (4.9 + ((r.pace - 40) / 59) * 0.9) * (onBall ? 0.95 : 1);
}

/** A keeper who caught the ball in a dive needs this long to get up with it. */
export const LIE_TIME = 1.1;
export const lying = (p: PlayerState): boolean => p.act === Act.GkHold && p.actPow === 1 && p.actT < LIE_TIME;

export const free = (p: PlayerState): boolean => !p.off && (p.act === Act.Move || p.act === Act.Trap || p.actT >= p.actDur);

export function setAct(p: PlayerState, act: PlayerState['act'], dur: number, dir = p.heading, pow = 0): void {
  p.act = act;
  p.actT = 0;
  p.actDur = dur;
  p.actDir = dir;
  p.actPow = pow;
}

export function ownerSide(): Side | -1 {
  const o = ctx.s.ball.owner;
  return o < 0 ? -1 : o < 11 ? 0 : 1;
}

/** The ball is loose, but this side's own pass is on its way to a team-mate. */
export function passInFlight(side: Side): boolean {
  const b = ctx.s.ball;
  // A touch that ran away is only for a moment still a ball for the man who lost it.
  return b.owner < 0 && b.target >= 0 && (b.target < 11 ? 0 : 1) === side && b.kickT < (b.kind === 'touch' ? 0.8 : 3.2);
}

export const hasBall = (side: Side): boolean => ownerSide() === side || passInFlight(side);

export function nearestOpponent(p: PlayerState): { d: number; o: PlayerState | null } {
  let best: PlayerState | null = null;
  let d = 99;
  const from = p.side === 0 ? 11 : 0;
  for (let i = from; i < from + 11; i++) {
    const o = ctx.s.players[i];
    if (o.off || o.act === Act.Down) continue;
    const e = dist(p.x, p.z, o.x, o.z);
    if (e < d) {
      d = e;
      best = o;
    }
  }
  return { d, o: best };
}

/**
 * Time a player needs to cover (dx, dz) and touch something at the end of it. Starting, and turning round first,
 * cost time before he is at full speed.
 */
export function travel(p: PlayerState, dx: number, dz: number, reach = 0.6): number {
  const d = len(dx, dz) - reach;
  if (d <= 0) return 0;
  const v = sprintSpeed(p) * 0.96;
  const along = (p.vx * dx + p.vz * dz) / (d + reach);
  return d / v + clamp((v - along) / 22, 0, 0.8) * Math.min(1, d / 2.5);
}

/** Seconds until the player can run again. */
export const stuckFor = (p: PlayerState): number => (free(p) ? 0 : Math.max(0, p.actDur - p.actT));

export interface Meeting {
  t: number;
  x: number;
  z: number;
  y: number;
}

/**
 * When and where a player can first meet a loose ball. This is the only interception estimate:
 * AI chasing, auto-switch, the S pick and the next-player marker all use it.
 */
export function meet(p: PlayerState, reachY = 2.2): Meeting {
  const stuck = stuckFor(p);
  const last = PATH_N - 1;
  for (let i = 0; i < PATH_N; i++) {
    if (path.y[i] > reachY) continue;
    const need = stuck + travel(p, path.x[i] - p.x, path.z[i] - p.z);
    if (need <= i * PATH_DT + 0.02) return { t: Math.max(need, i * PATH_DT), x: path.x[i], z: path.z[i], y: path.y[i] };
  }
  const x = clamp(path.x[last], -HX - 2, HX + 2);
  const z = clamp(path.z[last], -HZ - 2, HZ + 2);
  return { t: Math.max(last * PATH_DT, stuck + travel(p, x - p.x, z - p.z, 0)), x, z, y: path.y[last] };
}

/** Recompute the offside line that limits each attacking side. */
export function updateLines(): void {
  const s = ctx.s;
  for (const side of [0, 1] as const) {
    const from = side === 0 ? 11 : 0;
    let a = -99;
    let b = -99;
    for (let i = from; i < from + 11; i++) {
      const o = s.players[i];
      if (o.off) continue;
      const u = prog(side, o.x);
      if (u > a) {
        b = a;
        a = u;
      } else if (u > b) b = u;
    }
    ctx.line[side] = Math.max(b, prog(side, s.ball.x), 0);
  }
}
