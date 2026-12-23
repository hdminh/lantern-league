import type { Phase, PlayerState, Side } from '../types.ts';
import { Act, DIR_MASK, Key } from '../types.ts';
import { BALL_R, BOX_X, BOX_Z, DT, GOAL_DEPTH, GOAL_H, GOAL_HALF, HX, HZ, PEN_X, POST_R, SIX_X } from '../constants.ts';
import { buildPath } from './ball.ts';
import { ctx, emit, info, other, prog, setAct, sprintSpeed, updateLines } from './ctx.ts';
import { clamp, dist, len, rnd } from './math.ts';
import { restartSpot } from './shape.ts';
import { bestDefender } from './switching.ts';

/** Dead time between the whistle and the moment players are placed. */
const DEAD: Partial<Record<Phase, number>> = {
  kickoff: 0, throwin: 0.55, corner: 1.1, goalkick: 1.1, freekick: 1.4, penalty: 1.8,
};
const GOAL_PAUSE = 5;
const HALF_PAUSE = 4;

export const isRestart = (ph: Phase): boolean => DEAD[ph] !== undefined;

export function startRestart(phase: Phase, side: Side, x: number, z: number): void {
  const { s } = ctx;
  s.phase = phase;
  s.phaseT = 0;
  s.restartSide = side;
  s.taker = -1;
  s.spotX = x;
  s.spotZ = z;
  const b = s.ball;
  if (b.owner >= 0) {
    const o = s.players[b.owner];
    if (o.act === Act.GkHold) setAct(o, Act.Move, 0);
  }
  for (const p of s.players) if (p.act === Act.ThrowHold) setAct(p, Act.Move, 0);
  b.owner = -1;
  b.target = -1;
  b.offside = 0;
  b.shooter = -1;
  for (const m of s.sides) {
    // Arrows, sprint and shield mean the same before and after the whistle.
    m.latch |= m.prevHeld & ~(DIR_MASK | Key.Sprint | Key.Shield);
    m.chargeKey = 0;
    m.charge = 0;
    m.buffer.key = 0;
    m.buffer.t = 0;
    m.dive = 0;
  }
}

/** Seconds since the taker was placed, or -1 before that. */
export function readyT(): number {
  const { s } = ctx;
  if (s.taker < 0 || !isRestart(s.phase)) return -1;
  return s.phaseT - (DEAD[s.phase] ?? 0);
}

/** The taker is in place and may play the ball. */
export function takerReady(): boolean {
  const { s } = ctx;
  const t = readyT();
  if (t < (s.phase === 'penalty' ? 1.2 : s.phase === 'kickoff' ? 0.9 : 0.35)) return false;
  const p = s.players[s.taker];
  return s.phase !== 'throwin' || dist(p.x, p.z, s.spotX, s.spotZ) < 0.6;
}

/** A thrower should reach the line in this time. */
const WALK_LIMIT = 2.6;

/** Speed of a thrower on the way to the line. Far away he hurries, so he is there in time. */
export function walkToLine(p: PlayerState): number {
  const { s } = ctx;
  const left = Math.max(0.25, WALK_LIMIT - 0.35 - readyT());
  const d = dist(p.x, p.z, s.spotX, s.spotZ);
  // Slow down in time, or he slides past the spot.
  return Math.min(clamp(d / left, sprintSpeed(p) * 1.1, 13), 1.5 + Math.sqrt(20 * d));
}

function chooseTaker(): number {
  const { s } = ctx;
  const from = s.restartSide === 0 ? 0 : 11;
  if (s.phase === 'goalkick' && !s.players[from].off) return from;
  const goalX = HX * s.attack[s.restartSide];
  const shotRange = dist(s.spotX, s.spotZ, goalX, 0) < 30;
  let best = -1;
  let score = -1e9;
  for (let i = from + 1; i < from + 11; i++) {
    const p = s.players[i];
    if (p.off) continue;
    const r = info(p).ratings;
    const d = dist(p.x, p.z, s.spotX, s.spotZ);
    let v: number;
    if (s.phase === 'penalty') v = r.shooting;
    else if (s.phase === 'kickoff') v = p.slot;
    else if (s.phase === 'corner') v = r.passing + (info(p).role === 'DF' ? -25 : 0) + (info(p).pos === 'ST' ? -20 : 0);
    else if (s.phase === 'freekick') v = shotRange ? r.shooting + r.passing * 0.4 : r.passing * 0.5 - d * 1.2;
    else v = -d - (info(p).pos === 'ST' ? 6 : 0);
    if (v > score) {
      score = v;
      best = i;
    }
  }
  return best;
}

function placeBall(): void {
  const b = ctx.s.ball;
  b.x = ctx.s.spotX;
  b.z = ctx.s.spotZ;
  b.y = BALL_R;
  b.vx = b.vy = b.vz = b.spin = 0;
  b.kind = 'none';
  b.kickT = 9;
  b.noTouch = -1;
  b.noTouchT = 0;
  buildPath(b);
}

function snap(p: PlayerState): void {
  const { s } = ctx;
  const a = restartSpot(p);
  p.x = a.x;
  p.z = a.z;
  p.vx = p.vz = 0;
  p.runT = 0;
  setAct(p, Act.Move, 0);
  p.stance = 0;
  p.heading = Math.atan2(s.spotZ - p.z, s.spotX - p.x);
  if (p.id === s.taker) {
    const goalX = HX * s.attack[p.side];
    p.heading = s.phase === 'corner' ? Math.atan2(-Math.sign(s.spotZ), -Math.sign(s.spotX) * 0.35) : Math.atan2(-p.z, goalX - p.x);
  }
}

function place(): void {
  const { s, cfg } = ctx;
  s.taker = chooseTaker();
  placeBall();
  updateLines();
  if (s.phase !== 'throwin') {
    for (const p of s.players) if (!p.off) snap(p);
    s.cut++;
  }
  updateLines();
  for (const side of [0, 1] as const) {
    const m = s.sides[side];
    m.attacking = side === s.restartSide;
    m.active = m.attacking ? s.taker : bestDefender(side, 0);
    m.cycle = 0;
    m.lockT = 0;
  }
  void cfg;
}

/** Advance a stopped phase. Returns true when the ball is still dead. */
export function tickPhase(): void {
  const { s, cfg } = ctx;
  if (isRestart(s.phase)) {
    if (s.phase === 'kickoff' && s.phaseT >= 0.6 && s.phaseT < 0.6 + DT) emit('kickoff', s.restartSide, s.taker, 1);
    if (s.taker < 0 && s.phaseT >= (DEAD[s.phase] ?? 0)) place();
    else if (s.phase === 'throwin' && s.taker >= 0) {
      const p = s.players[s.taker];
      // Never wait long for the walk to the line.
      if (readyT() > WALK_LIMIT + 1.2 && dist(p.x, p.z, s.spotX, s.spotZ) >= 0.6) {
        p.x = s.spotX;
        p.z = s.spotZ;
        p.vx = p.vz = 0;
      }
      if (takerReady()) {
        if (p.act !== Act.ThrowHold) setAct(p, Act.ThrowHold, 99, Math.atan2(-Math.sign(s.spotZ), 0));
        const b = s.ball;
        b.x = p.x;
        // On the line even when he stands behind it: outside, the throw would count as out again.
        b.z = clamp(p.z, -HZ, HZ);
        b.y = 2.15;
      } else if (p.act === Act.ThrowHold) setAct(p, Act.Move, 0); // pushed off the spot: walk back
    }
    return;
  }
  if (s.phase === 'goal' && s.phaseT > GOAL_PAUSE) {
    startRestart('kickoff', s.restartSide, 0, 0);
  } else if (s.phase === 'halftime' && s.phaseT > HALF_PAUSE) {
    s.half = 2;
    s.clock = 0;
    s.added = 0;
    s.attack = [s.attack[1], s.attack[0]];
    for (const p of s.players) p.stamina = Math.min(100, p.stamina + 25);
    startRestart('kickoff', other(s.firstKickoff), 0, 0);
  }
  void cfg;
}

/** Advance the clock and end the half when play allows it. */
export function tickClock(): void {
  const { s, cfg } = ctx;
  if (s.phase === 'goal' || s.phase === 'halftime' || s.phase === 'fulltime' || s.phase === 'kickoff' || s.phase === 'penalty') return;
  s.clock += DT;
  if (s.clock < cfg.halfSeconds) return;
  if (s.added === 0) s.added = 3 + rnd(cfg.seed, s.half, 0, 50) * 6;
  const over = s.clock - cfg.halfSeconds - s.added;
  if (over < 0) return;
  const inPlay = s.phase === 'play';
  const danger = Math.abs(s.ball.x) > HX - 24 || (s.ball.owner < 0 && s.ball.y > 1);
  // A shot on its way is always decided, also a penalty that was given late.
  const b = s.ball;
  const flying = b.owner < 0 && b.shooter >= 0 && (b.kind !== 'touch' || b.kickT < 1.5) && len(b.vx, b.vz) > 2;
  if (inPlay && flying && over < 12) return;
  if ((inPlay && !danger) || over > 8) {
    const end = s.half === 2;
    const side = s.restartSide;
    startRestart(end ? 'fulltime' : 'halftime', side, 0, 0);
    s.ball.vx *= 0.3;
    s.ball.vz *= 0.3;
    emit(end ? 'fulltime' : 'halftime', side, -1, 1);
  }
}

function scoreGoal(goalSign: number): void {
  const { s, cfg } = ctx;
  const side: Side = s.attack[0] === goalSign ? 0 : 1;
  const b = s.ball;
  const shooter = b.shooter;
  const last = b.lastTouch;
  const mine = (id: number): boolean => id >= 0 && s.players[id].side === side;
  const own = !mine(shooter) && !mine(last);
  const player = mine(shooter) ? shooter : last;
  s.score[side]++;
  const minute = Math.min(s.half * 45, Math.floor((s.half - 1) * 45 + (s.clock / cfg.halfSeconds) * 45) + 1);
  const late = s.clock - cfg.halfSeconds;
  const added = late < 0 ? 0 : Math.floor((late / cfg.halfSeconds) * 45) + 1;
  s.goals.push({ side, player, minute, added, own });
  if (!own) {
    // A parry that still went in was counted with the save.
    const parried = mine(shooter) && b.kind === 'touch' && last >= 0 && !mine(last) && s.players[last].slot === 0;
    if (!parried) s.stats[side].onTarget++;
    if (!mine(shooter)) s.stats[side].shots = Math.max(s.stats[side].shots, s.stats[side].onTarget);
  }
  s.phase = 'goal';
  s.phaseT = 0;
  s.restartSide = other(side);
  s.taker = -1;
  b.owner = -1;
  b.target = -1;
  for (const m of s.sides) {
    m.chargeKey = 0;
    m.charge = 0;
    m.buffer.key = 0;
  }
  emit('goal', side, player, own ? 0.5 : 1);
  for (const p of s.players) {
    if (p.off) continue;
    if (p.side === side) {
      if (p.id === player || rnd(cfg.seed, s.tick, p.id, 51) < 0.55) setAct(p, Act.Celebrate, GOAL_PAUSE, p.heading, 1);
    } else setAct(p, Act.Dejected, GOAL_PAUSE, p.heading, 1);
  }
}

/** Posts, bar, goals and the ball leaving the pitch. Call with the position before the ball moved. */
export function checkBounds(px: number, py: number, pz: number): void {
  const { s } = ctx;
  const b = s.ball;
  const live = s.phase === 'play';

  if (Math.abs(b.x) > HX && Math.abs(px) <= HX) {
    const g = Math.sign(b.x);
    const t = (g * HX - px) / (b.x - px);
    const z = pz + (b.z - pz) * t;
    const y = py + (b.y - py) * t;
    const r = BALL_R + POST_R;
    const post = Math.abs(Math.abs(z) - GOAL_HALF) < r && y < GOAL_H + r;
    const bar = Math.abs(y - GOAL_H) < r && Math.abs(z) < GOAL_HALF + r;
    if (b.owner < 0 && (post || bar)) {
      b.x = g * (HX - 0.02);
      b.vx = -b.vx * 0.55;
      if (post) b.vz += Math.sign(Math.abs(z) - GOAL_HALF) * Math.sign(z) * 3.5;
      else b.vy = y < GOAL_H ? -Math.abs(b.vy) * 0.4 - 1 : Math.abs(b.vy) * 0.5 + 1.5;
      buildPath(b);
      if (live) emit('post', s.attack[0] === g ? 0 : 1, b.lastTouch, clamp(Math.abs(b.vx) / 16, 0.2, 1));
      return;
    }
    if (live && Math.abs(z) < GOAL_HALF && y < GOAL_H) {
      scoreGoal(g);
      return;
    }
  }

  // Net and boards only shape the look of a dead ball.
  if (!live) {
    const inGoal = Math.abs(b.z) < GOAL_HALF + 0.1 && b.y < GOAL_H + 0.1 && Math.abs(b.x) > HX;
    if (inGoal && s.phase === 'goal') {
      const g = Math.sign(b.x);
      if (Math.abs(b.x) > HX + GOAL_DEPTH - 0.25) {
        b.x = g * (HX + GOAL_DEPTH - 0.25);
        b.vx *= -0.12;
        b.vz *= 0.4;
      }
      b.z = clamp(b.z, -GOAL_HALF + 0.15, GOAL_HALF - 0.15);
    }
    if (Math.abs(b.x) > HX + 4.4) {
      b.x = Math.sign(b.x) * (HX + 4.4);
      b.vx *= -0.3;
    }
    if (Math.abs(b.z) > HZ + 4.2) {
      b.z = Math.sign(b.z) * (HZ + 4.2);
      b.vz *= -0.3;
    }
    return;
  }

  const lastSide: Side = b.lastTouch >= 11 ? 1 : 0;
  if (Math.abs(b.x) > HX + BALL_R) {
    const g = Math.sign(b.x);
    const attackers: Side = s.attack[0] === g ? 0 : 1;
    const shot = b.shooter >= 0;
    const cz = Math.sign(b.z || 1);
    if (lastSide === attackers) {
      if (shot && Math.abs(b.z) < 14) emit('miss', attackers, b.lastTouch, clamp(1 - Math.abs(b.z) / 14, 0.2, 1));
      startRestart('goalkick', other(attackers), g * (HX - SIX_X), cz * 5);
      emit('goalkick', other(attackers), -1, 0.3);
    } else {
      s.stats[attackers].corners++;
      startRestart('corner', attackers, g * (HX - 0.4), cz * (HZ - 0.4));
      emit('corner', attackers, -1, 0.5);
    }
    return;
  }
  if (Math.abs(b.z) > HZ + BALL_R) {
    const side = other(lastSide);
    startRestart('throwin', side, clamp(b.x, -HX + 0.6, HX - 0.6), Math.sign(b.z) * HZ);
    emit('throwin', side, -1, 0.3);
  }
}

export function callOffside(p: PlayerState): void {
  const { s } = ctx;
  s.stats[p.side].offsides++;
  emit('offside', p.side, p.id, 0.6);
  startRestart('freekick', other(p.side), clamp(p.x, -HX + 6, HX - 6), clamp(p.z, -HZ + 1, HZ - 1));
}

export function callFoul(q: PlayerState, victim: PlayerState, slide: boolean, behind: number): void {
  const { s, cfg } = ctx;
  s.stats[q.side].fouls++;
  setAct(victim, Act.Down, 1.3);
  emit('foul', q.side, q.id, slide ? 1 : 0.6);

  // Denying a clear run at goal: only the keeper and the man who fouls are left to beat.
  const u = prog(victim.side, victim.x);
  const cover = s.players.some((o) => o.side === q.side && o !== q && o.slot !== 0 && !o.off && prog(victim.side, o.x) > u + 0.8);
  const last = u > HX - 38 && !cover && Math.abs(victim.z) < 18;
  const inBox = u > HX - BOX_X && Math.abs(victim.z) < BOX_Z;
  const r = rnd(cfg.seed, s.tick, q.id, 52);
  // A penalty already gives the chance back, so a red is rarer there.
  let red = last && r < (inBox ? 0.2 : 0.5);
  let yellow = !red && r < (slide ? 0.3 + behind * 0.35 : 0.07 + behind * 0.12);
  if (slide && behind > 0.8 && r > 0.95) {
    red = true;
    yellow = false;
  }
  if (q.slot === 0) {
    // There are no substitutes, so a keeper stays on with at most one yellow card.
    yellow = (yellow || red) && q.yellow === 0;
    red = false;
  }
  if (yellow) {
    q.yellow++;
    s.stats[q.side].yellows++;
    emit('yellow', q.side, q.id, 0.7);
    if (q.yellow >= 2) red = true;
  }
  if (red) {
    q.off = true;
    s.stats[q.side].reds++;
    emit('red', q.side, q.id, 1);
  }

  const side = victim.side;
  const goalX = HX * s.attack[side];
  if (inBox) {
    startRestart('penalty', side, goalX - Math.sign(goalX) * PEN_X, 0);
    emit('penalty', side, -1, 1);
  } else {
    startRestart('freekick', side, clamp(victim.x, -HX + 1, HX - 1), clamp(victim.z, -HZ + 1, HZ - 1));
    emit('freekick', side, -1, 0.5);
  }
}
