import type { PlayerState } from '../types.ts';
import { Act, isSkill } from '../types.ts';
import { BOX_X, BOX_Z, DT, HX, HZ } from '../constants.ts';
import { ctx, info, lying } from './ctx.ts';
import { DIVE_LOAD, diveSpeed } from './keeper.ts';
import { angDiff, clamp, len } from './math.ts';
import { skillBody } from './skills.ts';

/** Where each player wants to go this tick. */
export interface Intent {
  x: number; // unit direction
  z: number;
  v: number; // wanted speed
  /** Facing angle, or NaN to face the way of travel. */
  face: number;
}

export const intents: Intent[] = Array.from({ length: 22 }, () => ({ x: 0, z: 0, v: 0, face: NaN }));

export function halt(p: PlayerState, face = NaN): void {
  const i = intents[p.id];
  i.x = 0;
  i.z = 0;
  i.v = 0;
  i.face = face;
}

export function run(p: PlayerState, x: number, z: number, v: number, face = NaN): void {
  const l = len(x, z);
  const i = intents[p.id];
  i.x = l > 1e-6 ? x / l : 0;
  i.z = l > 1e-6 ? z / l : 0;
  i.v = l > 1e-6 ? v : 0;
  i.face = face;
}

/** Head for a point and slow down on arrival. */
export function goTo(p: PlayerState, tx: number, tz: number, v: number, face = NaN): void {
  const dx = tx - p.x;
  const dz = tz - p.z;
  const d = len(dx, dz);
  if (d < 0.12) halt(p, face);
  else run(p, dx, dz, Math.min(v, d * 3.2), face);
}

/**
 * Run to where the ball will be in t seconds. A man who runs the way the ball goes does not brake for one that is about to
 * be there, he takes it in his stride. Coming to meet it he slows down as usual.
 */
export function goMeet(p: PlayerState, m: { x: number; z: number; t: number }, top: number, face = NaN): void {
  const b = ctx.s.ball;
  const dx = m.x - p.x;
  const dz = m.z - p.z;
  const d = len(dx, dz);
  if (d < 0.12 || dx * b.vx + dz * b.vz <= 0) goTo(p, m.x, m.z, top, face);
  else run(p, dx, dz, Math.min(top, d / clamp(m.t, 0.08, 0.31)), face);
}

export function movePlayer(p: PlayerState, i: Intent): void {
  let wx = i.x * i.v;
  let wz = i.z * i.v;
  /** Set for actions that move the body in their own way. */
  let accel = 0;
  let turn = 11;
  const ax = Math.cos(p.actDir);
  const az = Math.sin(p.actDir);
  const busy = p.act !== Act.Move && p.act !== Act.Trap && p.actT < p.actDur;
  let face = i.face;

  if (busy && isSkill(p.act)) {
    const k = skillBody(p);
    wx = Math.cos(k.dir) * k.v;
    wz = Math.sin(k.dir) * k.v;
    accel = k.accel;
    face = k.face;
    turn = k.turn;
  } else if (busy) {
    switch (p.act) {
      case Act.Kick:
      case Act.Header:
        accel = 8;
        face = p.actDir;
        break;
      case Act.StandTackle: {
        const v = p.actT < 0.2 ? 6.6 : 1.5;
        wx = ax * v;
        wz = az * v;
        accel = 45;
        face = p.actDir;
        break;
      }
      case Act.Slide: {
        const v = Math.max(0, 9 * (1 - p.actT / 0.7));
        wx = ax * v;
        wz = az * v;
        accel = 60;
        face = p.actDir;
        break;
      }
      case Act.GkDive: {
        const v = p.actT < DIVE_LOAD ? 0.5 : p.actT < 0.5 ? diveSpeed(p) : p.actT < 0.7 ? 1.6 : 0;
        wx = ax * v;
        wz = az * v;
        accel = 70;
        face = p.heading;
        break;
      }
      case Act.GkSave:
        wx = wz = 0;
        accel = 24;
        face = p.heading;
        break;
      case Act.GkHold:
        if (lying(p)) {
          wx = wz = 0;
          accel = 9;
          face = p.heading;
        } else {
          wx *= 0.55;
          wz *= 0.55;
        }
        break;
      case Act.Stumble:
      case Act.Down:
      case Act.ThrowHold:
      case Act.ThrowRelease:
      case Act.GkThrow:
        wx = 0;
        wz = 0;
        accel = p.act === Act.Stumble ? 9 : 14;
        face = p.act === Act.Stumble ? NaN : p.actDir;
        break;
      default:
        break;
    }
  }

  let dx = wx - p.vx;
  let dz = wz - p.vz;
  let limit: number;
  if (accel > 0) limit = len(dx, dz) / (accel * DT);
  else {
    // A running body has inertia. The faster it goes, the less is left to speed up with or to turn on.
    const v = len(p.vx, p.vz);
    const hx = v > 0.2 ? p.vx / v : i.x;
    const hz = v > 0.2 ? p.vz / v : i.z;
    const along = dx * hx + dz * hz;
    const across = dz * hx - dx * hz;
    const a = along > 0 ? 13.5 - 0.8 * v : 17;
    const c = 17.5 - 0.75 * v;
    limit = Math.sqrt((along * along) / (a * a) + (across * across) / (c * c)) / DT;
  }
  if (limit > 1) {
    dx /= limit;
    dz /= limit;
  }
  p.vx += dx;
  p.vz += dz;
  p.x += p.vx * DT;
  p.z += p.vz * DT;

  const speed = len(p.vx, p.vz);
  if (Number.isNaN(face) && speed > 0.5) face = Math.atan2(p.vz, p.vx);
  if (!Number.isNaN(face)) {
    const d = angDiff(face, p.heading);
    const max = turn * DT;
    p.heading += clamp(d, -max, max);
    if (p.heading > Math.PI) p.heading -= Math.PI * 2;
    else if (p.heading < -Math.PI) p.heading += Math.PI * 2;
  }

  if (p.act === Act.GkHold) {
    const g = -HX * ctx.s.attack[p.side];
    const s = Math.sign(g);
    // Off the goal line at once, but a catch at the edge of the box is walked back in.
    const u = Math.min(p.x * s, HX - 0.8);
    p.x = s * Math.max(u, Math.min(HX - BOX_X + 0.6, u + 6 * DT));
    const w = Math.abs(p.z);
    p.z = Math.sign(p.z) * Math.min(w, Math.max(BOX_Z - 0.6, w - 6 * DT));
  }
  p.x = clamp(p.x, -HX - 3.5, HX + 3.5);
  p.z = clamp(p.z, -HZ - 3.5, HZ + 3.5);

  const effort = speed > 6.3 ? 0.42 * (1.25 - info(p).ratings.physical / 200) : -0.09;
  p.stamina = clamp(p.stamina - effort * DT * 1.6, 0, 100);
}

/** Keep bodies from overlapping. Stronger players give way less. */
export function separate(): void {
  const ps = ctx.s.players;
  for (let a = 0; a < 21; a++) {
    const p = ps[a];
    if (p.off) continue;
    for (let b = a + 1; b < 22; b++) {
      const q = ps[b];
      if (q.off) continue;
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= 0.5 || d2 < 1e-9) continue; // 0.707 m squared
      const low = p.act === Act.Down || p.act === Act.Slide || q.act === Act.Down || q.act === Act.Slide;
      if (low) continue;
      const d = Math.sqrt(d2);
      const push = (0.707 - d) * 0.5;
      const wp = info(p).ratings.physical;
      const wq = info(q).ratings.physical;
      const share = wq / (wp + wq);
      p.x -= (dx / d) * push * share;
      p.z -= (dz / d) * push * share;
      q.x += (dx / d) * push * (1 - share);
      q.z += (dz / d) * push * (1 - share);
    }
  }
}
