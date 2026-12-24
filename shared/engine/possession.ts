import type { PlayerState } from '../types.ts';
import { Act, DIR_MASK, isSkill, Key } from '../types.ts';
import { BALL_R, DT, GOAL_HALF, HX } from '../constants.ts';
import { ctx, edge, emit, free, info, nearestOpponent, prog, setAct, skill } from './ctx.ts';
import { ballGap, control, own, REACH } from './dribble.ts';
import { clearBall, deflect, goalDistance, humanKick, isPass, shoot, slip } from './kicks.ts';
import { inOwnBox } from './keeper.ts';
import { angDiff, clamp, dist, gauss, len, rnd, segDist } from './math.ts';
import { passTo, pickMate } from './passing.ts';
import { callFoul, callOffside } from './rules.ts';

const roll = (id: number, salt: number): number => rnd(ctx.cfg.seed, ctx.s.tick, id, salt);

const evading = (p: PlayerState): boolean => isSkill(p.act) && p.actT < p.actDur;

/** The carrier's body is between the opponent and the ball. */
const covered = (c: PlayerState, q: PlayerState): boolean => segDist(c.x, c.z, q.x, q.z, ctx.s.ball.x, ctx.s.ball.z) < 0.34;

/** Win the ball in a challenge. It stays where it is, moving with the winner. */
function win(p: PlayerState): void {
  const b = ctx.s.ball;
  own(p);
  b.vx = b.vx * 0.2 + p.vx * 0.6;
  b.vz = b.vz * 0.2 + p.vz * 0.6;
  b.vy = 0;
  b.wx = b.wy = b.wz = 0;
  p.touchDur = 0.1;
  p.touchT = 0;
}

/** Resolve tackles that are live this tick. */
export function resolveTackles(): void {
  const { s } = ctx;
  const b = s.ball;
  for (const q of s.players) {
    if (q.off || q.actPow !== 1) continue; // power 1 marks a tackle that has not landed yet
    const slide = q.act === Act.Slide;
    if (!slide && q.act !== Act.StandTackle) continue;
    const from = slide ? 0.05 : 0.04;
    const to = slide ? 0.55 : 0.26;
    if (q.actT < from || q.actT > to) continue;
    const reach = slide ? 1.05 : 0.75;
    const fx = q.x + Math.cos(q.actDir) * reach * 0.8;
    const fz = q.z + Math.sin(q.actDir) * reach * 0.8;
    const onBall = segDist(b.x, b.z, q.x, q.z, fx, fz) < (slide ? 0.68 : 0.58) && b.y < 0.7;

    const c = b.owner >= 0 ? s.players[b.owner] : null;
    if (!c) {
      if (onBall && b.noTouch !== q.id) {
        q.actPow = 0.5;
        if ((b.offside & (1 << q.id)) !== 0) {
          callOffside(q);
          return;
        }
        if (slide) deflect(q, Math.cos(q.actDir) * 9, 1, Math.sin(q.actDir) * 9);
        else if (q.side !== (b.lastTouch < 11 ? 0 : 1) || b.kickT > 0.3) {
          win(q);
          setAct(q, Act.Move, 0);
        }
        emit('tackle', q.side, q.id, 0.5);
      }
      continue;
    }
    if (c.side === q.side) continue;
    if (c.act === Act.GkHold) continue;
    const onMan = dist(c.x, c.z, fx, fz) < (slide ? 0.62 : 0.5);
    if (!onBall && !onMan) continue;

    const r = info(q).ratings;
    const e = info(c).ratings;
    // 0 from the front, PI from behind the carrier.
    const angle = Math.abs(angDiff(Math.atan2(q.z - c.z, q.x - c.x), c.heading));
    const behind = clamp((angle - 1.6) / 1.4, 0, 1);
    let p = 0.58 + (r.defending - e.dribbling) * 0.007 - behind * 0.3;
    if (evading(c)) p -= 0.3 + (e.dribbling - 60) * 0.004;
    if (c.stance === 1) p -= 0.24 - (r.physical - e.physical) * 0.003;
    // The further the ball is from his feet, the easier it is to nick.
    if (onBall) p += clamp((ballGap(c) - 0.6) / 0.7, 0, 1) * 0.2;
    if (covered(c, q)) p -= 0.16;
    if (q.stance === 2) p += 0.08;
    if (slide) p += 0.1;
    if (!onBall) p -= 0.42;
    p += edge(q.side);
    q.actPow = 0.5;

    if (roll(q.id, 20) < p) {
      s.stats[q.side].tackles++;
      emit('tackle', q.side, q.id, slide ? 1 : 0.6);
      setAct(c, slide ? Act.Down : Act.Stumble, slide ? 0.95 : 0.4);
      if (!slide && roll(q.id, 21) < 0.72) {
        win(q);
        setAct(q, Act.Move, 0);
      } else {
        const a = q.actDir + gauss(ctx.cfg.seed, s.tick, q.id, 22) * 0.45;
        const v = slide ? 8 : 4.5;
        deflect(q, Math.cos(a) * v, slide ? 0.8 : 0, Math.sin(a) * v);
        b.noTouch = c.id;
        b.noTouchT = 0.4;
      }
      continue;
    }
    // Missed the ball. Contact with the man may be a foul.
    let foul = slide ? 0.42 + behind * 0.45 : 0.06 + behind * 0.22;
    if (!onBall && onMan) foul += slide ? 0.3 : 0.12;
    if (skill(q.side) === 2) foul *= 0.7;
    if (onMan && roll(q.id, 23) < foul) {
      callFoul(q, c, slide, behind);
      return;
    }
    if (!slide) setAct(q, Act.Stumble, 0.5);
    emit('tackle', q.side, q.id, 0.25);
  }
}

/**
 * Opponents at the ball while somebody dribbles with it. Whoever is nearer gets it: a touch that runs too far ahead is
 * simply taken away. With both at the ball it is a contest of feet and shoulders.
 */
export function resolvePokes(): void {
  const { s } = ctx;
  const b = s.ball;
  if (b.owner < 0) return;
  const c = s.players[b.owner];
  if (c.act === Act.GkHold || b.y > 1.2) return;
  /** Knocked past them on purpose: unless it hits them they have to turn before they can go for it. */
  const past = c.act === Act.SkillBurst && c.actT < 0.35;
  const mine = ballGap(c);
  const from = c.side === 0 ? 11 : 0;
  for (let i = from; i < from + 11; i++) {
    const q = s.players[i];
    if (q.off || !free(q)) continue;
    const d = ballGap(q);
    if (d > (past ? 0.42 : 0.78)) continue;
    if (mine > REACH - 0.05 && d < mine - 0.2) {
      s.stats[q.side].tackles++;
      emit('tackle', q.side, i, 0.25);
      if (q.slot === 0 && inOwnBox(q, b.x, b.z)) {
        own(q);
        setAct(q, Act.GkHold, 99);
      } else control(q);
      return;
    }
    if (d > 0.62 || (s.tick + i * 3) % 12 !== 0) continue;
    const r = info(q).ratings;
    const e = info(c).ratings;
    if (covered(c, q)) continue;
    let p = 0.16 + (r.defending - e.dribbling) * 0.004 + (r.physical - e.physical) * 0.002 + clamp((mine - 0.55) / 0.5, 0, 1) * 0.16;
    if (c.stance === 1) p -= 0.16;
    if (evading(c)) p -= 0.18;
    if (q.stance === 2) p += 0.12;
    if (roll(i, 25) >= p) continue;
    const a = Math.atan2(b.z - q.z, b.x - q.x) + gauss(ctx.cfg.seed, s.tick, i, 26) * 0.5;
    deflect(q, Math.cos(a) * 3.5, 0, Math.sin(a) * 3.5);
    b.noTouch = c.id;
    b.noTouchT = 0.3;
    s.stats[q.side].tackles++;
    emit('tackle', q.side, i, 0.35);
    return;
  }
}

/** A body in the way of the ball stops it, whether or not the player could react. */
const BODY = 0.27;

/** First touch of a loose ball by the closest player who can reach it. */
export function resolveLoose(px: number, py: number, pz: number): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  if (b.owner >= 0) return;
  let best: PlayerState | null = null;
  let score = 1e9;
  const speed = len(b.vx, b.vz);
  const kickTick = s.tick - Math.round(b.kickT / DT);
  /** Just flicked up over the opponents. Until it comes down behind them they can only watch. */
  const flicked = b.lastTouch >= 0 && b.kickT < 0.4 && s.players[b.lastTouch].act === Act.SkillFlick;
  for (const p of s.players) {
    if (p.off || p.id === b.noTouch) continue;
    const mineLast = b.lastTouch >= 0 && s.players[b.lastTouch].side === p.side;
    // Inside his box a keeper uses his hands, see keeper.ts. Only a pass back has to be played with the foot.
    if (p.slot === 0 && inOwnBox(p, b.x, b.z) && !(mineLast && b.kind === 'pass')) continue;
    if (!free(p) && p.act !== Act.Kick && p.act !== Act.Stumble && p.act !== Act.Slide && p.act !== Act.StandTackle) continue;
    if (b.y > 2.45 || (flicked && !mineLast)) continue;
    const d = segDist(p.x, p.z, px, pz, b.x, b.z);
    const body = d < BODY + BALL_R && Math.min(b.y, py) < 1.8 && speed > 8;
    if (!body) {
      if (p.act === Act.Slide || p.act === Act.StandTackle || (p.act === Act.Stumble && !free(p))) continue;
      if (d > (b.y < 0.9 ? 0.8 : b.y < 1.6 ? 0.62 : 0.72)) continue;
      const rel = len(b.vx - p.vx, b.vz - p.vz);
      // An opponent has to see it coming. One roll per kick and player, so a ball passing close by is not rolled every tick.
      if (!mineLast && rel > 11) {
        const react = clamp(0.42 + edge(p.side) + (info(p).ratings.defending - 60) * 0.006 + b.kickT * 0.5 - (rel - 11) * 0.018, 0.12, 0.95);
        if (rnd(cfg.seed, kickTick, p.id, 31) > react) continue;
      }
      // With nobody near him the receiver lets a high pass drop, and always a ball he flicked up himself.
      if (b.target === p.id && b.y > 1.4 && b.vy < 0 && s.sides[p.side].chargeKey === 0 && (b.lastTouch === p.id || nearestOpponent(p).d > 2.8)) continue;
      // Shots of the own side are left alone.
      if (mineLast && b.shooter >= 0 && b.kind !== 'touch' && speed > 12) continue;
    }
    const v = d - info(p).ratings.physical * 0.004 - roll(p.id, 30) * 0.22 + (body ? 0.1 : 0);
    if (v < score) {
      score = v;
      best = p;
    }
  }
  if (best) touch(best);
}

/** The ball comes off a body. The angle follows from where it hit him. */
function rebound(p: PlayerState): void {
  const b = ctx.s.ball;
  const gap = ballGap(p) || 1;
  const nx = (b.x - p.x) / gap;
  const nz = (b.z - p.z) / gap;
  const rx = b.vx - p.vx;
  const rz = b.vz - p.vz;
  const into = rx * nx + rz * nz;
  // Head on it comes back softly, a graze lets it fly on.
  const j = into < 0 ? 1.32 * into : 0;
  const graze = clamp(1 - Math.abs(into) / (len(rx, rz) || 1), 0, 1);
  const keep = 0.45 + graze * 0.4;
  const a = slip(p, 32) * 0.3;
  const vx = (rx - j * nx) * keep;
  const vz = (rz - j * nz) * keep;
  const c = Math.cos(a);
  const n = Math.sin(a);
  deflect(p, vx * c - vz * n + p.vx * 0.3, Math.max(0, b.vy * 0.3) + 0.8 + Math.abs(slip(p, 33)) * 2.2, vx * n + vz * c + p.vz * 0.3, true);
}

function touch(p: PlayerState): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  if ((b.offside & (1 << p.id)) !== 0) {
    callOffside(p);
    return;
  }
  const rel = len(b.vx - p.vx, b.vz - p.vz);
  const lastSide = b.lastTouch < 0 ? -1 : b.lastTouch < 11 ? 0 : 1;
  const m = s.sides[p.side];
  if (!free(p) && p.act !== Act.Kick) {
    rebound(p);
    return;
  }

  // A kick the human already asked for is played first time.
  if (cfg.control[p.side] === 'human' && m.buffer.key !== 0 && m.buffer.key !== Key.Skill && m.buffer.t > 0 && rel < 26) {
    const k = m.buffer;
    const { key, charge, mods, dir } = k;
    k.key = 0;
    k.t = 0;
    if (lastSide === p.side && isPass(b)) s.stats[p.side].passesDone++;
    humanKick(p, key, charge, mods, dir);
    return;
  }

  if (b.kind === 'throw' && lastSide === p.side && b.y < 1.9) {
    control(p);
    return;
  }
  if (b.y > 1.45) {
    if (cfg.control[p.side] === 'human' && m.chargeKey !== 0 && lastSide === p.side) {
      // Too high to control while the kick key is still down: head it with the charge so far.
      const { chargeKey, charge, chargeMods } = m;
      const dir = m.prevHeld & DIR_MASK;
      m.chargeKey = 0;
      m.charge = 0;
      m.latch |= dir;
      if (isPass(b)) s.stats[p.side].passesDone++;
      humanKick(p, chargeKey, charge, chargeMods, dir);
      return;
    }
    headBall(p, lastSide);
    if (b.owner < 0 && m.chargeKey !== 0) {
      m.chargeKey = 0;
      m.charge = 0;
    }
    return;
  }
  // Too hard for an opponent to do more than stick out a leg.
  if (lastSide !== p.side && rel > 17 + info(p).ratings.defending * 0.03) rebound(p);
  else control(p);
}

function headBall(p: PlayerState, lastSide: number): void {
  const { s } = ctx;
  const b = s.ball;
  const human = ctx.cfg.control[p.side] === 'human' && s.sides[p.side].active === p.id;
  // own() counts the pass when the ball is brought down.
  const done = (): void => void (lastSide === p.side && isPass(b) && s.stats[p.side].passesDone++);
  const own = -prog(p.side, p.x);
  if (goalDistance(p) < 17 && !human) {
    done();
    const aim = (roll(p.id, 34) < 0.5 ? -1 : 1) * GOAL_HALF * 0.72;
    shoot(p, aim, 0.4 + roll(p.id, 35) * 1.4, 0.6, 'header');
    return;
  }
  if (own > HX - 24) {
    done();
    clearBall(p, Math.atan2(Math.sign(p.z || 1) * 0.7, s.attack[p.side]));
    return;
  }
  if (roll(p.id, 36) < 0.45) {
    // Cushion the ball down to the feet.
    control(p);
    return;
  }
  const m = pickMate(p, s.attack[p.side] === 1 ? 0 : Math.PI, false, 0.2, 'pass');
  if (m) {
    done();
    b.y = Math.min(b.y, 1.9);
    passTo(p, m, 0.1);
    setAct(p, Act.Header, 0.45, p.heading, 0.6);
  } else control(p);
}
