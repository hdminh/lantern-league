import type { PlayerState, Side } from '../types.ts';
import { Act, ALL_KEYS, DIR_MASK, isSkill, Key } from '../types.ts';
import { CHARGE_TIME, DT, HX, HZ } from '../constants.ts';
import { pressCarrier, receivePoint, startTackle } from './ai.ts';
import { ctx, free, hasBall, jogSpeed, meet, other, passInFlight, sprintSpeed } from './ctx.ts';
import { atFeet } from './dribble.ts';
import { bitsToDir, humanKick } from './kicks.ts';
import { angDiff, dist, len } from './math.ts';
import { goMeet, goTo, halt, run } from './movement.ts';
import { isRestart, takerReady, walkToLine } from './rules.ts';
import { fakeShot, skillFor, startSkill } from './skills.ts';
import { switchNext, switchToward } from './switching.ts';

const KICKS = [Key.Pass, Key.Long, Key.Through, Key.Shoot] as const;
const KICK_MASK = Key.Pass | Key.Long | Key.Through | Key.Shoot;
const MODS = Key.ModQ | Key.ModZ;
/** Seconds after a whistle in which a kick key does not count for the restart. */
const WHISTLE_LAG = 0.4;

export interface HumanTick {
  /** Player steered by the human this tick, or -1. */
  id: number;
  second: boolean;
  rush: boolean;
}

/** Keys whose meaning depends on who has the ball. They keep the old meaning until released. */
const DUAL = Key.Pass | Key.Long | Key.Through | Key.Shoot | Key.ModQ | Key.Skill | Key.Tackle;

export function humanTick(side: Side, input: number): HumanTick {
  const { s } = ctx;
  const m = s.sides[side];
  const held = input & ALL_KEYS;
  const down = held & ~m.prevHeld;
  const up = m.prevHeld & ~held;
  const out: HumanTick = { id: -1, second: false, rush: false };

  const attacking = isRestart(s.phase) ? s.restartSide === side : hasBall(side);
  const flipped = attacking !== m.attacking;
  if (flipped) {
    // Only keys that were already down keep the old meaning. A press on this very tick is new.
    if (!attacking || m.chargeKey === 0) m.latch |= m.prevHeld & held & DUAL;
    if (!attacking) {
      m.chargeKey = 0;
      m.charge = 0;
      m.lostT = 0;
    }
  }
  m.attacking = attacking;
  m.defKeys = (m.defKeys & held) | (attacking ? 0 : down);
  // A key held since defending means the same again after a short spell on the ball or a stoppage.
  if (!attacking) m.latch &= ~(m.defKeys & DUAL);
  m.latch &= held;
  // Right after a whistle a kick key still belongs to the open play that was stopped.
  if (isRestart(s.phase) && s.taker < 0 && s.phaseT < WHISTLE_LAG) m.latch |= down & KICK_MASK;
  const press = down & ~m.latch;
  const on = held & ~m.latch;

  if ((held & Key.Cancel) !== 0) {
    m.chargeKey = 0;
    m.charge = 0;
  }

  if (m.active < 0) return out;
  const me = s.players[m.active];
  if (s.phase === 'penalty' && !attacking) m.dive = held & (Key.Up | Key.Down);

  if (s.phase !== 'play' && !isRestart(s.phase)) return out;
  out.id = m.active;

  // Kicks: charge while held, leave on release. A pass on its way buffers a first-time kick.
  if (attacking || (s.ball.owner < 0 && s.phase === 'play')) {
    // A loose ball only takes a first-time D. During the opponent's pass, D means press.
    const usable = attacking ? press : passInFlight(other(side)) ? 0 : press & Key.Shoot;
    if (m.chargeKey === 0) {
      for (const k of KICKS) {
        if ((usable & k) !== 0) {
          m.chargeKey = k;
          m.charge = 0;
          m.chargeMods = on & MODS;
          if (isRestart(s.phase)) m.buffer.key = 0; // a new press replaces an early one
          break;
        }
      }
    }
    if (m.chargeKey !== 0) {
      m.chargeMods |= on & MODS;
      if (m.chargeKey === Key.Shoot && (press & Key.Pass) !== 0 && s.ball.owner === me.id && free(me)) {
        if ((m.defKeys & Key.Shoot) !== 0) {
          // D is still down from chasing the ball, so this is just a pass.
          m.latch |= Key.Shoot;
          m.chargeKey = Key.Pass;
          m.charge = 0;
        } else if ((held & Key.Shoot) !== 0) {
          // Pass during the wind-up: he pulls out of the shot.
          m.chargeKey = 0;
          m.charge = 0;
          m.latch |= Key.Shoot | Key.Pass;
          const d = bitsToDir(held);
          if (atFeet(me)) fakeShot(me, d.any ? Math.atan2(d.z, d.x) : me.heading);
          else Object.assign(m.buffer, { key: Key.Skill, charge: Act.SkillFake, mods: 0, dir: held & DIR_MASK, t: 0.6 });
          return out;
        }
      }
      if ((held & m.chargeKey) !== 0) m.charge = Math.min(1, m.charge + DT / CHARGE_TIME);
      if ((up & m.chargeKey) !== 0) release(side, me, held & DIR_MASK);
    }
  } else if (!attacking) {
    m.chargeKey = 0;
    m.charge = 0;
  }

  if (isRestart(s.phase)) {
    if (!attacking && s.taker >= 0 && s.phase !== 'penalty') switchKeys(side, press, on, bitsToDir(held));
    out.id = m.active;
    restartControl(s.players[m.active], side, on);
    return out;
  }

  if (attacking) attackControl(me, held, press, on);
  else defendControl(side, press, on, held, out);
  out.id = m.active;
  return out;
}

function release(side: Side, me: PlayerState, bits: number): void {
  const { s } = ctx;
  const m = s.sides[side];
  const key = m.chargeKey;
  const power = m.charge;
  const mods = m.chargeMods;
  m.chargeKey = 0;
  m.charge = 0;
  if (isRestart(s.phase)) {
    if (s.taker >= 0 && s.taker !== me.id) return;
    if (takerReady()) {
      m.latch |= bits;
      humanKick(me, key, power, mods, bits);
      return;
    }
    // Too early: the taker is not chosen yet, still walking or waiting. Keep the kick for later.
    Object.assign(m.buffer, { key, charge: power, mods, dir: bits, t: 9 });
    return;
  }
  // The arrows still held from aiming this pass must not steer the receiver. They count again
  // once released, or when the ball arrives.
  m.latch |= bits;
  m.buffer.key = 0;
  if (atFeet(me) && (free(me) || me.act === Act.GkHold || isSkill(me.act))) {
    humanKick(me, key, power, mods, bits);
    return;
  }
  Object.assign(m.buffer, { key, charge: power, mods, dir: bits, t: 0.85 });
}

function switchKeys(side: Side, press: number, on: number, d: { x: number; z: number; any: boolean }): void {
  if ((press & Key.Pass) !== 0) switchNext(side);
  else if ((on & Key.Skill) !== 0 && d.any && (press & (Key.Skill | DIR_MASK)) !== 0) switchToward(side, d.x, d.z);
}

function restartControl(me: PlayerState, side: Side, on: number): void {
  const { s } = ctx;
  if (s.taker < 0) {
    halt(me);
    return;
  }
  if (me.id !== s.taker) {
    const d = bitsToDir(on);
    const fromSpot = Math.atan2(me.z - s.spotZ, me.x - s.spotX);
    const throwIn = s.phase === 'throwin';
    const inward = -Math.sign(s.spotZ);
    const gap = dist(me.x, me.z, s.spotX, s.spotZ);
    if (throwIn && gap < 2.1) {
      // Players keep their places at a throw-in, so one of them may stand too close. He steps away,
      // and always into the pitch, also when he ran the ball out himself.
      const nearFlag = Math.abs(s.spotX) > HX - 4;
      const along = nearFlag ? -Math.sign(s.spotX) : me.x - s.spotX;
      if ((me.z - s.spotZ) * inward > 0.6) run(me, along, me.z - s.spotZ, jogSpeed(me));
      else goTo(me, s.spotX + Math.sign(along || 1) * 1.6, s.spotZ + inward * 1.9, jogSpeed(me));
      return;
    }
    if (d.any && s.phase !== 'penalty' && s.phase !== 'kickoff') {
      // The defending human may reposition, but not crowd the ball.
      const step = throwIn ? 0.4 : 2;
      const next = dist(me.x + d.x * step, me.z + d.z * step, s.spotX, s.spotZ);
      const comingBack = Math.abs(me.z) > HZ && d.z * inward > 0;
      if (next > (throwIn ? 2.2 : 9.2) || next > gap || comingBack) run(me, d.x, d.z, jogSpeed(me));
      else halt(me);
    } else halt(me, fromSpot + Math.PI);
    return;
  }
  const kick = s.sides[side].buffer;
  if (kick.key !== 0 && takerReady()) {
    const { key, charge, mods, dir } = kick;
    kick.key = 0;
    s.sides[side].latch |= dir;
    humanKick(me, key, charge, mods, dir);
    return;
  }
  if (s.phase === 'throwin' && me.act !== Act.ThrowHold) {
    goTo(me, s.spotX, s.spotZ, walkToLine(me));
    return;
  }
  const d = bitsToDir(on);
  let face = me.heading;
  if (d.any) {
    face = Math.atan2(d.z, d.x);
    // A throw cannot go backwards over the line.
    if (s.phase === 'throwin' && d.z * Math.sign(s.spotZ) > 0) face = me.heading;
  }
  if (me.act === Act.ThrowHold) me.actDir = face;
  halt(me, face);
}

function attackControl(me: PlayerState, held: number, press: number, on: number): void {
  const { s } = ctx;
  const d = bitsToDir(held);
  const onBall = s.ball.owner === me.id;
  me.stance = onBall && (on & Key.Shield) !== 0 && me.act !== Act.GkHold ? 1 : 0;

  // Either key may come second: Shift then arrow, or arrow then Shift.
  if (onBall && (on & Key.Skill) !== 0 && d.any && (press & (Key.Skill | DIR_MASK)) !== 0 && me.coolT <= 0 && free(me)) {
    const dir = Math.atan2(d.z, d.x);
    if (atFeet(me)) startSkill(me, dir, on & MODS);
    // The ball is rolling ahead. The move starts when he gets to it.
    else Object.assign(s.sides[me.side].buffer, { key: Key.Skill, charge: skillFor(me, dir, on & MODS), mods: 0, dir: held & DIR_MASK, t: 0.6 });
  }

  if (!onBall && passInFlight(me.side)) {
    receiveAssist(me, bitsToDir(on), on);
    return;
  }
  if (!d.any) {
    halt(me);
    return;
  }
  let v = (on & Key.Sprint) !== 0 && me.stamina > 2 ? sprintSpeed(me, onBall) : jogSpeed(me, onBall);
  if (me.stance === 1) v = (on & Key.Sprint) !== 0 ? 3.6 : 2.6;
  run(me, d.x, d.z, v);
}

/** Help the receiver meet the ball unless the human clearly steers elsewhere. */
function receiveAssist(me: PlayerState, d: { x: number; z: number; any: boolean }, on: number): void {
  const m = receivePoint(me);
  const dx = m.x - me.x;
  const dz = m.z - me.z;
  const gap = len(dx, dz);
  const side = ctx.s.sides[me.side];
  // With a first-time kick lined up, the arrows aim it. They must not steer away from the pass.
  const aiming = side.chargeKey !== 0 || side.buffer.key !== 0;
  // Just before the ball arrives, fresh arrows already mean the first touch. They must not pull him away from it.
  const b = ctx.s.ball;
  const soon = len(b.x - me.x, b.z - me.z) < 0.45 * len(b.vx - me.vx, b.vz - me.vz) && gap < 1.6;
  const agree = aiming || soon || !d.any || gap < 0.6 || Math.abs(angDiff(Math.atan2(d.z, d.x), Math.atan2(dz, dx))) < 1.25;
  if (agree) {
    if (gap < 0.5 && !d.any) halt(me, Math.atan2(b.z - me.z, b.x - me.x));
    else goMeet(me, m, sprintSpeed(me));
  } else run(me, d.x, d.z, (on & Key.Sprint) !== 0 ? sprintSpeed(me) : jogSpeed(me));
}

function defendControl(side: Side, press: number, on: number, held: number, out: HumanTick): void {
  const { s } = ctx;
  const m = s.sides[side];
  const b = s.ball;
  const d = bitsToDir(held);

  switchKeys(side, press, on, d);

  const me = s.players[m.active];
  out.second = (on & Key.ModQ) !== 0;
  out.rush = (on & Key.Through) !== 0;
  me.stance = (on & Key.Shield) !== 0 ? 2 : 0;

  const c = b.owner >= 0 ? s.players[b.owner] : null;
  const toBall = Math.atan2(b.z - me.z, b.x - me.x);
  if (free(me)) {
    const aim = (): number => {
      // Tackle where the human points, but help when the ball is close to that line.
      const want = d.any ? Math.atan2(d.z, d.x) : toBall;
      const lead = c ? Math.atan2(b.z + c.vz * 0.12 - me.z, b.x + c.vx * 0.12 - me.x) : toBall;
      return dist(me.x, me.z, b.x, b.z) < 4 && Math.abs(angDiff(want, lead)) < 1.3 ? lead : want;
    };
    if ((press & Key.Tackle) !== 0) {
      startTackle(me, aim(), false);
      return halt(me);
    }
    // Just after losing the ball, A is more likely a late cross than a wish to slide.
    if ((press & Key.Long) !== 0 && m.lostT > 0.25) {
      startTackle(me, aim(), true);
      return halt(me);
    }
  }

  const sprint = (on & Key.Sprint) !== 0 && me.stamina > 2;
  if ((on & Key.Shoot) !== 0 || (m.chargeKey === Key.Shoot && b.owner < 0)) {
    if (c && c.side !== side && c.act !== Act.GkHold) {
      const keepStance = me.stance;
      pressCarrier(me, c, 1);
      if (keepStance) me.stance = 2;
      return;
    }
    if (b.owner < 0) {
      const t = meet(me);
      goTo(me, t.x, t.z, sprintSpeed(me));
      return;
    }
  }
  if (me.stance === 2) {
    // Jockey: square up to the ball. Without a direction, slide goal-side of the carrier.
    if (d.any) run(me, d.x, d.z, sprint ? 5.9 : 4.6, toBall);
    else if (c) {
      const goal = -HX * s.attack[side];
      const gx = goal - c.x;
      const gz = -c.z;
      const l = len(gx, gz) || 1;
      if (dist(me.x, me.z, c.x, c.z) < 9) goTo(me, c.x + c.vx * 0.3 + (gx / l) * 2.1, c.z + c.vz * 0.3 + (gz / l) * 2.1, 4.8, toBall);
      else halt(me, toBall);
    } else halt(me, toBall);
    return;
  }
  if (!d.any) {
    // A loose ball draws the active player when no direction is held.
    if (b.owner < 0) {
      const t = meet(me);
      if (t.t < 2.5) return goTo(me, t.x, t.z, jogSpeed(me) * 1.1);
    }
    halt(me);
    return;
  }
  run(me, d.x, d.z, sprint ? sprintSpeed(me) : jogSpeed(me));
}
