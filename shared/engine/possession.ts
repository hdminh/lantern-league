import type { PlayerState } from '../types.ts';
import { Act, DIR_MASK, Key } from '../types.ts';
import { BALL_R, BOX_X, BOX_Z, DT, GOAL_H, GOAL_HALF, HX } from '../constants.ts';
import { ctx, edge, emit, free, info, nearestOpponent, prog, setAct, skill } from './ctx.ts';
import { clearBall, deflect, dropBuffer, goalDistance, humanKick, isPass, passTo, pickMate, shoot } from './kicks.ts';
import { angDiff, clamp, dist, gauss, len, rnd, segDist } from './math.ts';
import { callFoul, callOffside } from './rules.ts';

const roll = (id: number, salt: number): number => rnd(ctx.cfg.seed, ctx.s.tick, id, salt);

export function inOwnBox(p: PlayerState, x: number, z: number): boolean {
  return -prog(p.side, x) > HX - BOX_X && Math.abs(z) < BOX_Z;
}

/** Take the ball under control. */
export function gain(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const from = b.lastTouch;
  if (from >= 0 && from !== p.id && s.players[from].side === p.side && isPass(b)) s.stats[p.side].passesDone++;
  b.owner = p.id;
  b.lastTouch = p.id;
  b.target = -1;
  b.kind = 'none';
  b.spin = 0;
  b.vy = 0;
  b.offside = 0;
  // Stopping a shot from behind the own goal line drags the ball in. That stays the shooter's goal.
  const behind = -prog(p.side, p.x) > HX;
  if (!behind || b.shooter < 0 || s.players[b.shooter].side === p.side) b.shooter = -1;
  b.noTouch = -1;
  dropBuffer(p);
  p.runT = 0;
  if (ctx.cfg.control[p.side] === 'ai') p.coolT = Math.max(p.coolT, 0.38);
  if (p.act === Act.Kick || p.act === Act.Header) p.actT = p.actDur;
}

export function dropBall(p: PlayerState, vx: number, vz: number): void {
  if (ctx.s.ball.owner !== p.id) return;
  if (p.act === Act.GkHold) p.actT = p.actDur;
  deflect(p, vx, 0, vz);
}

/** Keep an owned ball at the carrier's feet or in the keeper's hands. */
export function carryBall(p: PlayerState): void {
  const { s } = ctx;
  const b = s.ball;
  const fx = Math.cos(p.heading);
  const fz = Math.sin(p.heading);
  if (p.act === Act.GkHold) {
    b.x = p.x + fx * 0.36;
    b.z = p.z + fz * 0.36;
    b.y = 1.12;
    b.vx = p.vx;
    b.vz = p.vz;
    b.vy = 0;
    return;
  }
  const v = len(p.vx, p.vz);
  let ahead = 0.5 + v * 0.045;
  if (v > 6.2) ahead += 0.3 * (0.5 + 0.5 * Math.sin(s.tick * 0.21 + p.id)); // longer touches at a sprint
  let tx = p.x + fx * ahead;
  let tz = p.z + fz * ahead;
  if (p.stance === 1) {
    const { d, o } = nearestOpponent(p);
    if (o && d < 4) {
      // Shield: keep the body between the ball and the opponent.
      tx = p.x + ((p.x - o.x) / d) * 0.62;
      tz = p.z + ((p.z - o.z) / d) * 0.62;
    }
  } else if (p.act === Act.SkillDrag) {
    tx = p.x + Math.cos(p.actDir) * 0.5;
    tz = p.z + Math.sin(p.actDir) * 0.5;
  }
  const px = b.x;
  const pz = b.z;
  const k = clamp(DT * 20, 0, 1);
  b.x += p.vx * DT + (tx - b.x) * k;
  b.z += p.vz * DT + (tz - b.z) * k;
  b.y += (BALL_R - b.y) * clamp(DT * 14, 0, 1);
  b.vx = (b.x - px) / DT;
  b.vz = (b.z - pz) / DT;
  b.vy = 0;
}

const evading = (p: PlayerState): boolean => p.act >= Act.SkillSpin && p.act <= Act.SkillDrag && p.actT < p.actDur;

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
    const onBall = segDist(b.x, b.z, q.x, q.z, fx, fz) < (slide ? 0.72 : 0.62) && b.y < 0.7;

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
          gain(q);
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
    let p = 0.66 + (r.defending - e.dribbling) * 0.007 - behind * 0.34;
    if (evading(c)) p -= 0.3 + (e.dribbling - 60) * 0.004;
    if (c.stance === 1) p -= 0.24 - (r.physical - e.physical) * 0.003;
    if (len(c.vx, c.vz) > 6.8) p += 0.08;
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
        gain(q);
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

/** Shoulder-to-shoulder contests without a tackle key. */
export function resolvePokes(): void {
  const { s } = ctx;
  const b = s.ball;
  if (b.owner < 0) return;
  const c = s.players[b.owner];
  if (c.act === Act.GkHold || b.y > 0.7) return;
  const from = c.side === 0 ? 11 : 0;
  for (let i = from; i < from + 11; i++) {
    const q = s.players[i];
    if (q.off || !free(q) || (s.tick + i * 3) % 12 !== 0) continue;
    if (dist(q.x, q.z, b.x, b.z) > 0.62) continue;
    const r = info(q).ratings;
    const e = info(c).ratings;
    let p = 0.24 + (r.defending - e.dribbling) * 0.004 + (r.physical - e.physical) * 0.002;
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

/** First touch of a loose ball by the closest player who can reach it. */
export function resolveLoose(px: number, pz: number): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  if (b.owner >= 0) return;
  let best: PlayerState | null = null;
  let score = 1e9;
  for (const p of s.players) {
    if (p.off || p.id === b.noTouch) continue;
    const keeper = p.slot === 0 && inOwnBox(p, b.x, b.z);
    const diving = p.act === Act.GkDive && p.actT < 0.7;
    if (!free(p) && !diving && p.act !== Act.Kick && p.act !== Act.Stumble) continue;
    if (b.y > (keeper ? 2.75 : 2.45)) continue;
    let reach = b.y < 0.9 ? 0.78 : b.y < 1.6 ? 0.62 : 0.72;
    let bx = p.x;
    let bz = p.z;
    if (diving) {
      // The body stretches along the dive.
      const st = clamp(p.actT / 0.3, 0, 1) * 0.75;
      bx += Math.cos(p.actDir) * st;
      bz += Math.sin(p.actDir) * st;
      reach = 0.98;
    } else if (keeper) reach = 1.0;
    const d = segDist(bx, bz, px, pz, b.x, b.z);
    if (d > reach) continue;
    const v = d - info(p).ratings.physical * 0.004 - roll(p.id, 30) * 0.22 - (keeper ? 0.5 : 0);
    if (v < score) {
      score = v;
      best = p;
    }
  }
  if (!best) return;
  touch(best);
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
  const r = info(p).ratings;

  if (p.slot === 0 && inOwnBox(p, b.x, b.z) && !(lastSide === p.side && b.kind === 'pass')) {
    keeperTouch(p, rel, lastSide);
    return;
  }

  // One roll per kick and player, so a ball passing close by is not rolled for every tick.
  const kickTick = s.tick - Math.round(b.kickT / DT);
  const once = (salt: number): number => rnd(cfg.seed, kickTick, p.id, salt);

  if (lastSide !== p.side && rel > 11) {
    const react = clamp(0.42 + edge(p.side) + (r.defending - 60) * 0.006 + b.kickT * 0.5 - (rel - 11) * 0.018, 0.12, 0.95);
    if (once(31) > react) return;
  }

  // A kick the human already asked for is played first time.
  const m = s.sides[p.side];
  if (cfg.control[p.side] === 'human' && m.buffer.key !== 0 && m.buffer.t > 0 && rel < 26) {
    const k = m.buffer;
    const { key, charge, mods, dir } = k;
    k.key = 0;
    k.t = 0;
    if (lastSide === p.side && isPass(b)) s.stats[p.side].passesDone++;
    humanKick(p, key, charge, mods, dir);
    return;
  }

  if (b.kind === 'throw' && lastSide === p.side && b.y < 1.9) {
    gain(p);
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
  const limit = 13.5 + (r.dribbling - 60) * 0.12 - (b.y > 0.7 ? 2.5 : 0);
  if (rel < limit) {
    gain(p);
    return;
  }
  if (lastSide === p.side && rel < limit + 7) {
    // Heavy touch: the ball runs on, but it can be chased.
    deflect(p, b.vx * 0.32 + p.vx * 0.5, 0, b.vz * 0.32 + p.vz * 0.5);
    b.noTouchT = 0.16;
    return;
  }
  // Block: some balls come back, others skid on with a new angle.
  const on = once(37) < 0.45;
  const a = Math.atan2(on ? b.vz : -b.vz, on ? b.vx : -b.vx) + gauss(cfg.seed, s.tick, p.id, 32) * (on ? 0.4 : 0.7);
  const v = rel * (on ? 0.48 : 0.3);
  deflect(p, Math.cos(a) * v, 1.5 + once(33) * 2.5, Math.sin(a) * v, true);
}

function headBall(p: PlayerState, lastSide: number): void {
  const { s } = ctx;
  const b = s.ball;
  const human = ctx.cfg.control[p.side] === 'human' && s.sides[p.side].active === p.id;
  // gain() counts the pass when the ball is brought down.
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
    b.y = Math.min(b.y, 1.2);
    gain(p);
    return;
  }
  const m = pickMate(p, s.attack[p.side] === 1 ? 0 : Math.PI, false, 0.2, 'pass');
  if (m) {
    done();
    b.y = Math.min(b.y, 1.9);
    passTo(p, m, 0.1);
    setAct(p, Act.Header, 0.45, p.heading, 0.6);
  } else gain(p);
}

function keeperTouch(p: PlayerState, rel: number, lastSide: number): void {
  const { s, cfg } = ctx;
  const b = s.ball;
  const r = info(p).ratings;
  const speed = len(b.vx, b.vz, );
  const danger = lastSide !== p.side && rel > 9 && b.shooter >= 0;
  if (danger) {
    // How far the keeper had to stretch makes the difference between a save and a goal.
    const kickTick = s.tick - Math.round(b.kickT / DT);
    const stretch = clamp(dist(p.x, p.z, b.x, b.z) - 0.35, 0, 1.4);
    let save = 0.97 + (r.keeping - 78) * 0.006 - stretch * 0.2 - Math.max(0, speed - 20) * 0.014;
    if (b.kickT < 0.42) save -= (0.42 - b.kickT) * 0.8;
    if (b.y > 1.9) save -= 0.08;
    save += edge(p.side) * 0.8;
    if (rnd(cfg.seed, kickTick, p.id, 40) > clamp(save, 0.08, 0.985)) return;
    s.stats[p.side].saves++;
    s.stats[p.side === 0 ? 1 : 0].onTarget++;
    emit('save', p.side, p.id, clamp(speed / 30, 0.2, 1));
  }
  const holdable = speed < 15 + (r.keeping - 60) * 0.18 && roll(p.id, 41) < 0.9;
  if (holdable || rel < 9) {
    gain(p);
    setAct(p, Act.GkHold, 99);
    return;
  }
  // Parry wide, away from the goal mouth.
  const out = s.attack[p.side];
  const side = Math.sign(b.z || b.vz || 1);
  if (b.y > 1.4 && roll(p.id, 45) < 0.6) {
    // Tip it over the bar.
    b.y = Math.max(b.y, 1.9);
    deflect(p, -out * 5, 6.5, side * 1.5, true);
    b.noTouchT = 0.6;
    return;
  }
  if (Math.abs(b.z) > 2.1 && roll(p.id, 46) < 0.55) {
    // Push it round the post.
    b.z = side * Math.max(Math.abs(b.z), 3.1);
    deflect(p, -out * 3.5, 1, side * 9, true);
    b.noTouchT = 0.6;
    return;
  }
  deflect(p, out * (2 + roll(p.id, 42) * 3), 1 + roll(p.id, 43) * 2.5, side * (6 + roll(p.id, 44) * 4), true);
  b.noTouchT = 0.5;
}

/** True when a loose ball is on its way into this side's goal. */
export function onTargetAt(y: number, z: number): boolean {
  return Math.abs(z) < GOAL_HALF + 0.15 && y < GOAL_H + 0.1;
}
