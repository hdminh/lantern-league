import type { GameState, MatchConfig, MatchEvent, PlayerState, Side, SideState, SideStats } from '../types.ts';
import { Act, isSkill } from '../types.ts';
import { BALL_R, DT, HX, HZ, RESTART_TIMEOUT } from '../constants.ts';
import { restartAi, takeRestart, teamAi } from './ai.ts';
import { buildPath, stepBall } from './ball.ts';
import { ctx, emit, hasBall, ownerSide, passInFlight, updateLines } from './ctx.ts';
import { carryInHands, dribble, lose, steerCarrier, shieldBall } from './dribble.ts';
import { humanTick } from './human.ts';
import type { HumanTick } from './human.ts';
import { halt, intents, movePlayer, run, separate } from './movement.ts';
import { penaltyDive, resolveKeepers } from './keeper.ts';
import { resolveLoose, resolvePokes, resolveTackles } from './possession.ts';
import { checkBounds, isRestart, startRestart, tickClock, tickPhase } from './rules.ts';
import { skillBall } from './skills.ts';
import { autoSwitch, updateNext } from './switching.ts';

const newStats = (): SideStats => ({
  shots: 0, onTarget: 0, passes: 0, passesDone: 0, tackles: 0, fouls: 0, corners: 0,
  offsides: 0, saves: 0, yellows: 0, reds: 0, possessionTicks: 0,
});

const newSide = (first: number): SideState => ({
  active: first + 10, next: first + 9, prevHeld: 0, latch: 0, defKeys: 0, chargeKey: 0, charge: 0, chargeMods: 0,
  buffer: { key: 0, charge: 0, mods: 0, dir: 0, t: 0 },
  lockT: 0, cycle: 0, cycleT: 0, attacking: false, lostT: 9, dive: 0,
});

export function createState(cfg: MatchConfig): GameState {
  const players: PlayerState[] = Array.from({ length: 22 }, (_, id) => ({
    id, side: (id < 11 ? 0 : 1) as Side, slot: id % 11, x: 0, z: 0, vx: 0, vz: 0,
    heading: id < 11 ? 0 : Math.PI, act: Act.Move, actT: 0, actDur: 0, actDir: 0, actPow: 0,
    stamina: 100, runT: 0, runX: 0, runZ: 0, coolT: 0, yellow: 0, off: false, stance: 0,
    touchT: 9, touchDur: 0, foot: 1,
  }));
  const firstKickoff = ((cfg.seed >>> 3) & 1) as Side;
  const s: GameState = {
    tick: 0, phase: 'kickoff', phaseT: 0, restartSide: firstKickoff, taker: -1, spotX: 0, spotZ: 0,
    half: 1, clock: 0, added: 0, score: [0, 0], attack: [1, -1], firstKickoff, players,
    ball: {
      x: 0, y: BALL_R, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, owner: -1, lastTouch: -1, target: -1,
      kind: 'none', kickT: 9, noTouch: -1, noTouchT: 0, offside: 0, shooter: -1, touches: 0,
    },
    sides: [newSide(0), newSide(11)], stats: [newStats(), newStats()], goals: [], cut: 0,
  };
  ctx.cfg = cfg;
  ctx.s = s;
  ctx.out = undefined;
  startRestart('kickoff', firstKickoff, 0, 0);
  tickPhase();
  updateNext(0);
  updateNext(1);
  return s;
}

const idle: HumanTick = { id: -1, second: false, rush: false };

/** Advance one tick in place. inputs are world-space held masks. Events go to out when given. */
export function step(cfg: MatchConfig, s: GameState, inputs: readonly [number, number], out?: MatchEvent[]): void {
  ctx.cfg = cfg;
  ctx.s = s;
  ctx.out = out;
  ctx.count = 0;
  s.tick++;
  s.phaseT += DT;
  if (s.phase === 'fulltime') {
    for (const p of s.players) {
      halt(p);
      p.actT += DT;
      movePlayer(p, intents[p.id]);
    }
    // The ball still falls and rolls out behind the final whistle.
    const { x, y, z } = s.ball;
    stepBall(s.ball, DT);
    checkBounds(x, y, z);
    return;
  }

  const b = s.ball;
  if (b.owner < 0) buildPath(b);
  updateLines();
  tickPhase();

  for (const p of s.players) {
    p.actT += DT;
    if (p.act !== Act.Move && p.actT >= p.actDur) {
      p.act = Act.Move;
      p.actPow = 0;
    }
    p.runT = Math.max(0, p.runT - DT);
    p.coolT = Math.max(0, p.coolT - DT);
    p.touchT = Math.min(9, p.touchT + DT);
    halt(p);
  }

  const before = s.phase;
  for (const side of [0, 1] as const) {
    const m = s.sides[side];
    const human = cfg.control[side] === 'human';
    m.lockT = Math.max(0, m.lockT - DT);
    m.cycleT = Math.max(0, m.cycleT - DT);
    if (m.cycleT === 0) m.cycle = 0;
    m.lostT += DT;
    // A first-time kick waits for as long as our own pass is still on its way, or until the foot is back at the ball.
    if ((!passInFlight(side) || b.kind === 'touch') && b.owner !== m.active) m.buffer.t = Math.max(0, m.buffer.t - DT);
    if (m.buffer.t === 0) m.buffer.key = 0;

    const had = m.attacking;
    const live = s.phase === 'play';
    if (human) {
      if (live) autoSwitch(side, had && !hasBall(side));
      const h = humanTick(side, inputs[side]);
      m.prevHeld = inputs[side];
      if (s.phase === 'play') teamAi(side, h.id, h);
      else if (isRestart(s.phase)) restartAi(side, h.id);
      else afterWhistle(side);
    } else {
      m.prevHeld = 0;
      m.attacking = isRestart(s.phase) ? s.restartSide === side : hasBall(side);
      if (live) {
        teamAi(side, -1, idle);
        if (b.owner >= 0 && ownerSide() === side) m.active = b.owner;
        else if (b.target >= 0 && s.players[b.target].side === side) m.active = b.target;
      } else if (isRestart(s.phase)) restartAi(side, -1);
      else afterWhistle(side);
    }
  }
  if (isRestart(s.phase)) takeRestart(RESTART_TIMEOUT);
  if (before === 'penalty' && s.phase === 'play') {
    const def: Side = s.restartSide === 0 ? 1 : 0;
    const d = s.sides[def].dive;
    penaltyDive(def, (d & 2) !== 0 ? 1 : (d & 1) !== 0 ? -1 : 0);
  }

  if (s.phase === 'play' && b.owner >= 0) steerCarrier(s.players[b.owner]);
  for (const p of s.players) if (!p.off) movePlayer(p, intents[p.id]);
  separate();

  // Ball
  b.kickT += DT;
  b.noTouchT = Math.max(0, b.noTouchT - DT);
  if (b.noTouchT === 0) b.noTouch = -1;
  const px = b.x;
  const py = b.y;
  const pz = b.z;
  /** A hand or a foot has already moved the ball. */
  let held = isRestart(s.phase) && s.taker >= 0;
  if (s.phase === 'play' && b.owner >= 0) {
    const o = s.players[b.owner];
    if (o.act === Act.GkHold) {
      carryInHands(o);
      held = true;
    } else if (o.off || o.act === Act.Down || o.act === Act.Stumble || o.act === Act.Slide) lose(o, false);
    else held = isSkill(o.act) ? skillBall(o) : shieldBall(o);
  }
  if (!held) {
    const hit = stepBall(b, DT);
    if (hit > 1.8) emit('bounce', 0, -1, Math.min(1, hit / 12));
  }
  // The line comes first: a ball that is already in cannot be tackled or saved on the same tick.
  checkBounds(px, py, pz);
  if (s.phase === 'play') resolveTackles();
  if (s.phase === 'play') resolvePokes();
  if (s.phase === 'play' && b.owner >= 0) dribble(s.players[b.owner]);
  else if (s.phase === 'play' && !resolveKeepers(px, py, pz)) resolveLoose(px, py, pz);
  tickClock();

  const own = ownerSide();
  if (s.phase === 'play' && own >= 0) s.stats[own as Side].possessionTicks++;
  for (const side of [0, 1] as const) {
    if (cfg.control[side] === 'human' && s.phase === 'play') autoSwitch(side, false);
    updateNext(side);
  }
}

/** Celebrations and the walk back while the ball is dead. */
function afterWhistle(side: Side): void {
  const { s } = ctx;
  const from = side === 0 ? 0 : 11;
  const goal = s.phase === 'goal' ? s.goals[s.goals.length - 1] : undefined;
  for (let i = from; i < from + 11; i++) {
    const p = s.players[i];
    if (p.off) continue;
    p.stance = 0;
    if (!goal || goal.side !== side) {
      halt(p);
      continue;
    }
    // The scorer runs to the nearest corner flag and team-mates follow.
    const hero = s.players[goal.player];
    const cx = Math.sign(hero.x || 1) * (HX - 4);
    const cz = Math.sign(hero.z || 1) * (HZ - 4);
    if (p === hero && !goal.own) {
      if (Math.hypot(cx - p.x, cz - p.z) > 2) run(p, cx - p.x, cz - p.z, 6);
    } else if (p.slot !== 0 && Math.hypot(hero.x - p.x, hero.z - p.z) > 2.4) run(p, hero.x - p.x, hero.z - p.z, 5.4);
  }
}

/** Copy src into dst without allocating. dst must have the same shape. */
export function copyState(dst: GameState, src: GameState): void {
  const { players, ball, sides, stats, goals, score, attack, ...flat } = src;
  Object.assign(dst, flat);
  for (let i = 0; i < 22; i++) Object.assign(dst.players[i], players[i]);
  Object.assign(dst.ball, ball);
  for (let i = 0; i < 2; i++) {
    const { buffer, ...rest } = sides[i];
    Object.assign(dst.sides[i], rest);
    Object.assign(dst.sides[i].buffer, buffer);
    Object.assign(dst.stats[i], stats[i]);
    dst.score[i] = score[i];
    dst.attack[i] = attack[i];
  }
  dst.goals.length = 0;
  for (const g of goals) dst.goals.push({ ...g });
}

export const cloneState = (src: GameState): GameState => JSON.parse(JSON.stringify(src)) as GameState;
