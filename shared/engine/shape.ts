import type { PlayerState } from '../types.ts';
import { BOX_Z, HX, HZ } from '../constants.ts';
import { getTeam } from '../teams.ts';
import { ctx, info, prog } from './ctx.ts';
import { clamp, dist, len } from './math.ts';

export interface Spot {
  x: number;
  z: number;
}

const slotOf = (p: PlayerState): Spot => getTeam(ctx.cfg.teams[p.side]).formation.slots[p.slot];

/** Open-play position for a player, before marking and runs are added. */
export function shapeSpot(p: PlayerState, attacking: boolean, ballX: number, ballZ: number): Spot {
  const dir = ctx.s.attack[p.side];
  const slot = slotOf(p);
  const role = info(p).role;
  const u = clamp((ballX * dir) / HX, -1, 1);
  let n: number;
  let w: number;
  if (attacking) {
    n = slot.x * 0.74 + u * 0.46 + 0.13;
    if (role === 'DF') n = Math.min(n, 0.16 + Math.abs(slot.z) * 0.3);
    if (role === 'FW') n = Math.max(n, u * 0.5 + 0.18);
    w = slot.z * 0.92 + (ballZ / HZ) * 0.14;
  } else {
    n = slot.x * 0.6 + u * 0.4 - 0.13;
    if (role === 'FW') n = Math.max(n, -0.22);
    w = slot.z * 0.62 + (ballZ / HZ) * 0.34;
  }
  return {
    x: clamp(n, -0.9, 0.88) * HX * dir,
    z: clamp(w * HZ * (attacking ? 1 : 1), -HZ + 1.5, HZ - 1.5) * 1,
  };
}

/** Formation z is written for a side attacking +x, so mirror it with the attack direction. */
export function sideZ(p: PlayerState): number {
  return slotOf(p).z * ctx.s.attack[p.side];
}

export function openSpot(p: PlayerState, attacking: boolean, ballX: number, ballZ: number): Spot {
  const a = shapeSpot(p, attacking, ballX, ballZ);
  const slot = slotOf(p);
  // shapeSpot adds slot.z unmirrored; swap that part for the mirrored one.
  const k = (attacking ? 0.92 : 0.62) * HZ;
  a.z = clamp(a.z - slot.z * k + slot.z * k * ctx.s.attack[p.side], -HZ + 1.2, HZ - 1.2);
  return a;
}

/** Rank of a player among the outfielders of the side, skipping one id. Highest slots first when desc. */
function rank(p: PlayerState, skip: number, desc: boolean): number {
  const from = p.side === 0 ? 0 : 11;
  let r = 0;
  for (let k = 1; k < 11; k++) {
    const i = from + (desc ? 11 - k : k);
    const q = ctx.s.players[i];
    if (q.off || i === skip) continue;
    if (i === p.id) return r;
    r++;
  }
  return r;
}

const CORNER_ATT: readonly [number, number][] = [
  [5, 2.6], [7.5, -1.2], [10.5, 4.5], [9, -5.6], [13, 0.4], // depth from the goal line, lateral towards the corner side
];

function away(x: number, z: number, d: number): Spot {
  const { s } = ctx;
  const dx = x - s.spotX;
  const dz = z - s.spotZ;
  const l = len(dx, dz);
  if (l >= d) return { x, z };
  if (l < 0.01) return { x: x - Math.sign(s.spotX || 1) * d, z };
  return { x: s.spotX + (dx / l) * d, z: s.spotZ + (dz / l) * d };
}

/** Where a player stands during the current restart. Placement and waiting use the same answer. */
export function restartSpot(p: PlayerState): Spot {
  const { s } = ctx;
  const dir = s.attack[p.side];
  const att = p.side === s.restartSide;
  const slot = slotOf(p);
  const mz = slot.z * dir;
  const goalX = HX * s.attack[s.restartSide]; // goal under attack in this restart
  const g = Math.sign(goalX);
  const taker = s.taker;
  if (p.id === taker) {
    const back = s.phase === 'penalty' ? 2.2 : s.phase === 'throwin' ? 0 : 0.7;
    const ax = goalX - s.spotX;
    const az = s.phase === 'corner' ? 0 : -s.spotZ;
    const l = len(ax, az) || 1;
    if (s.phase === 'corner') return { x: s.spotX + g * 0.3, z: s.spotZ + Math.sign(s.spotZ) * 0.7 };
    if (s.phase === 'kickoff') return { x: -0.5 * dir, z: 0 };
    return { x: s.spotX - (ax / l) * back, z: s.spotZ - (az / l) * back };
  }
  if (p.slot === 0 && !(att && s.phase === 'goalkick')) {
    const own = -HX * dir;
    if (s.phase === 'penalty' && !att) return { x: own + dir * 0.15, z: 0 };
    if (att) return { x: own + dir * 12, z: 0 };
    return { x: own + dir * 1.1, z: clamp(s.spotZ * 0.06, -2, 2) };
  }

  switch (s.phase) {
    case 'kickoff': {
      const n = Math.min(slot.x * 0.82 - 0.04, -0.03);
      let x = n * HX * dir;
      let z = mz * HZ * 0.86;
      if (att && rank(p, taker, true) === 0) {
        x = -4.5 * dir;
        z = 3.5;
      } else if (!att && dist(x, z, 0, 0) < 10) x = -10 * dir;
      return { x, z };
    }
    case 'corner': {
      const cz = Math.sign(s.spotZ);
      if (att) {
        const r = rank(p, taker, true);
        if (r < 5) return { x: goalX - g * CORNER_ATT[r][0], z: CORNER_ATT[r][1] * cz };
        if (r === 5) return { x: goalX - g * 8, z: s.spotZ - cz * 7 };
        if (r === 6) return { x: goalX - g * 20, z: cz * 6 };
        if (r === 7) return { x: goalX - g * 23, z: -cz * 10 };
        return { x: g * 2, z: (r === 8 ? 9 : -9) * cz };
      }
      const r = rank(p, -1, false);
      if (r < 5) return { x: goalX - g * (CORNER_ATT[r][0] - 1.1), z: CORNER_ATT[r][1] * cz * 0.92 };
      if (r === 5) return { x: goalX - g * 0.9, z: cz * 3.2 };
      if (r === 6) return { x: goalX - g * 16.5, z: cz * 5 };
      if (r === 7) return { x: goalX - g * 18, z: -cz * 8 };
      if (r === 8) return { x: goalX - g * 12, z: s.spotZ - cz * 11.5 };
      return { x: g * 9, z: 0 };
    }
    case 'penalty': {
      const r = rank(p, taker, true);
      const z = -17 + r * 3.7 + (att ? 0 : 1.7);
      return { x: goalX - g * (18.6 + (r % 3) * 1.4), z };
    }
    case 'freekick': {
      const d = dist(s.spotX, s.spotZ, goalX, 0);
      if (!att && d < 33) {
        const n = d < 25 ? 4 : 3;
        const r = rank(p, -1, true);
        // Forwards and midfielders make the wall, defenders keep marking.
        if (r >= 1 && r <= n) {
          const ux = (goalX - s.spotX) / d;
          const uz = -s.spotZ / d;
          const o = (r - 1 - (n - 1) / 2) * 0.62 + Math.sign(s.spotZ || 1) * 0.5;
          return { x: s.spotX + ux * 9.2 - uz * o, z: s.spotZ + uz * 9.2 + ux * o };
        }
      }
      const a = openSpot(p, att, s.spotX, s.spotZ);
      const u = prog(s.restartSide, a.x);
      if (att && d < 45) {
        const r = rank(p, taker, true);
        if (r < 5) return away(goalX - g * (12 + (r % 2) * 3), (r - 2) * 5.2, 5);
      }
      if (!att && d < 45 && rank(p, -1, false) < 5) {
        const r = rank(p, -1, false);
        return away(goalX - g * (11 + (r % 2) * 3), (r - 2) * 5.2 + 0.8, 9.3);
      }
      if (att) a.x = Math.min(u, Math.max(ctx.line[p.side] - 0.5, 0)) * s.attack[p.side];
      return away(a.x, a.z, att ? 4 : 9.3);
    }
    case 'goalkick': {
      const a = openSpot(p, att, s.spotX * 0.55, 0);
      if (!att) {
        // Opponents wait outside the box.
        const u = prog(p.side, a.x);
        a.x = Math.min(u, HX - 20) * dir;
      } else if (info(p).role === 'DF' && Math.abs(mz) < 0.5) a.z = Math.sign(mz || 1) * (BOX_Z * 0.75);
      return a;
    }
    default: {
      const a = openSpot(p, att, s.spotX, s.spotZ);
      if (s.phase === 'throwin' && att) {
        // Two team-mates come close to offer a short throw.
        const d = dist(a.x, a.z, s.spotX, s.spotZ);
        const pull = clamp(1 - (d - 8) / 22, 0, 0.55);
        a.x += (s.spotX - a.x) * pull;
        a.z += (s.spotZ - Math.sign(s.spotZ) * 7 - a.z) * pull;
      }
      return away(a.x, a.z, att ? 3 : 4);
    }
  }
}
