import * as THREE from 'three';
import { GROUND_Y, MAST, ROOF, ROW_DEPTH, ROW_FLOOR, ROW_RISE, aisles } from './stadium-layout.ts';
import type { Pole, StandSpec } from './stadium-layout.ts';
import type { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

const TREAD = '#4d5a5c';
const RISER = '#38474b';
const STEP = '#8b8f82';
const AISLE_WIDTH = 1.3;
/** Bench planks change colour from bay to bay, like repainted boat timber. */
const BENCHES = ['#3f6f70', '#9a7b45', '#7f4a3c', '#56707f'];
const WALL = '#2d454c';
const WALL_TRIM = '#c79a56';
const CLADDING = ['#35525a', '#3d5d62'];
const ROOF_TOP = ['#6e4038', '#7a4a3e'];
const ROOF_UNDER = '#3a322c';
const GABLE = '#4a6a6c';
const TIMBER = '#4b3a2e';
const MAST_PAINT = '#d9d2bf';

/** Lit surfaces. These go into an unlit mesh. */
const WINDOW_GLOW = '#ffc878';
const DOOR_GLOW = '#d98f45';
const LAMP_GLOW = '#fff3da';

/* ---------------------------------------------------------------------- */

/** Terraces, walls and boathouse roof. `lit` collects surfaces that shine by themselves. */
export function buildStand(m: Mesher, lit: Mesher, s: StandSpec): void {
  m.setTransform(s.matrix);
  lit.setTransform(s.matrix);
  const half = s.length / 2;
  const depth = s.rows * ROW_DEPTH;
  const stairs = aisles(s);

  for (let i = 0; i < s.rows; i++) {
    const y = ROW_FLOOR + i * ROW_RISE;
    const below = i === 0 ? GROUND_Y : y - ROW_RISE;
    const z0 = -i * ROW_DEPTH;
    const z1 = z0 - ROW_DEPTH;
    m.quad([-half, below, z0], [half, below, z0], [half, y, z0], [-half, y, z0], RISER);
    m.quad([-half, y, z0], [half, y, z0], [half, y, z1], [-half, y, z1], TREAD);
    // Closed ends, one slice per row.
    m.quad([half, GROUND_Y, z0], [half, GROUND_Y, z1], [half, y, z1], [half, y, z0], WALL);
    m.quad([-half, GROUND_Y, z1], [-half, GROUND_Y, z0], [-half, y, z0], [-half, y, z1], WALL);

    stairs.forEach((x, k) => {
      const w = AISLE_WIDTH / 2;
      m.box([x - w, y, z1], [x + w, y + ROW_RISE / 2, z1 + ROW_DEPTH * 0.45], STEP, '-y-z');
      const next = stairs[k + 1];
      const bench = BENCHES[k % BENCHES.length];
      const zb = z1 + 0.12;
      if (k === 0) m.box([-half + 0.2, y + 0.3, zb], [x - w, y + 0.38, zb + 0.32], bench, '-y-z');
      m.box([x + w, y + 0.3, zb], [(next ?? half - 0.2 + w) - w, y + 0.38, zb + 0.32], bench, '-y-z');
    });
  }

  const top = ROW_FLOOR + (s.rows - 1) * ROW_RISE;
  // Low front wall with a painted cap.
  m.box([-half, GROUND_Y, 0.1], [half, ROW_FLOOR + 0.42, 0.24], WALL, '-y');
  m.box([-half, ROW_FLOOR + 0.42, 0.06], [half, ROW_FLOOR + 0.5, 0.28], WALL_TRIM, '-y');
  // Rear wall, closed so that the stand also looks finished from behind.
  const rear = -depth;
  m.box([-half, GROUND_Y, rear - 0.25], [half, top + 1.05, rear], WALL, '-y');
  m.box([-half, top + 1.05, rear - 0.3], [half, top + 1.14, rear + 0.05], WALL_TRIM, '-y');
  const panels = Math.round(s.length / 2.5);
  for (let i = 0; i < panels; i += 2) {
    const x = -half + (i * s.length) / panels;
    m.box([x, GROUND_Y, rear - 0.36], [x + s.length / panels, top + 0.95, rear - 0.25], CLADDING[(i / 2) % 2], '-y+z');
  }
  for (const x of stairs) {
    lit.quad([x + 0.8, 0, rear - 0.38], [x - 0.8, 0, rear - 0.38], [x - 0.8, 2.2, rear - 0.38], [x + 0.8, 2.2, rear - 0.38], DOOR_GLOW);
  }

  if (s.roofed) buildRoof(m, lit, s, top);
  m.setTransform();
  lit.setTransform();
}

/** A row of gables, like a line of boat sheds pushed together. */
function buildRoof(m: Mesher, lit: Mesher, s: StandSpec, top: number): void {
  const { front, back, eaves, ridge } = ROOF;
  const half = s.length / 2;
  const n = Math.round(s.length / s.bay);
  const w = s.bay / 2;
  for (let i = 0; i < n; i++) {
    const c = -half + s.bay * (i + 0.5);
    const paint = ROOF_TOP[i % 2];
    for (const side of [-1, 1]) {
      const valleyFront = [c + side * w, eaves, -front] as const;
      const valleyBack = [c + side * w, eaves, -back] as const;
      const ridgeFront = [c, ridge, -front] as const;
      const ridgeBack = [c, ridge, -back] as const;
      if (side > 0) {
        m.quad(valleyFront, valleyBack, ridgeBack, ridgeFront, paint);
        m.quad(ridgeFront, ridgeBack, valleyBack, valleyFront, ROOF_UNDER);
      } else {
        m.quad(ridgeFront, ridgeBack, valleyBack, valleyFront, paint);
        m.quad(valleyFront, valleyBack, ridgeBack, ridgeFront, ROOF_UNDER);
      }
    }
    m.tri([c - w, eaves, -front], [c + w, eaves, -front], [c, ridge, -front], GABLE);
    m.tri([c + w, eaves, -back], [c - w, eaves, -back], [c, ridge, -back], GABLE);
    // Round window in each gable.
    const sides = 10;
    for (let k = 0; k < sides; k++) {
      const p = (j: number) =>
        [c + Math.cos((j / sides) * Math.PI * 2) * 0.62, eaves + 0.85 + Math.sin((j / sides) * Math.PI * 2) * 0.62, -front + 0.03] as const;
      lit.tri([c, eaves + 0.85, -front + 0.03], p(k), p(k + 1), WINDOW_GLOW);
    }
  }
  m.box([-half, eaves - 0.28, -front - 0.18], [half, eaves, -front], WALL_TRIM);
  for (let i = 0; i <= n; i++) {
    const x = THREE.MathUtils.clamp(-half + s.bay * i, -half + 0.15, half - 0.15);
    const row = 6;
    m.tube([x, ROW_FLOOR + row * ROW_RISE, -(row * ROW_DEPTH + 0.3)], [x, eaves, -(row * ROW_DEPTH + 0.3)], 0.13, 0.13, 6, TIMBER);
    m.tube([x, ROW_FLOOR + row * ROW_RISE + 3, -(row * ROW_DEPTH + 0.3)], [x, eaves - 0.1, -front - 0.1], 0.08, 0.08, 5, TIMBER);
    m.tube([x, top, -back + 0.3], [x, eaves, -back + 0.3], 0.13, 0.13, 6, TIMBER);
  }
}

export function buildPoles(m: Mesher, poles: Pole[]): void {
  for (const p of poles) m.tube(p.foot, p.top, 0.07, 0.05, 6, TIMBER);
}

/** Four floodlight masts rigged like ship masts, with two yards and a cluster of lamps each. */
export function buildMasts(m: Mesher, lit: Mesher): void {
  const matrix = new THREE.Matrix4();
  for (const x of [-MAST.x, MAST.x]) {
    for (const z of [-MAST.z, MAST.z]) {
      // Local +z looks at the middle of the pitch.
      matrix.makeRotationY(Math.atan2(-x, -z)).setPosition(x, 0, z);
      m.setTransform(matrix);
      lit.setTransform(matrix);
      const h = MAST.height;
      m.tube([0, GROUND_Y, 0], [0, h, 0], 0.3, 0.12, 8, MAST_PAINT);
      m.box([-0.7, GROUND_Y, -0.7], [0.7, 0.5, 0.7], WALL, '-y');
      for (const [y, reach] of [[h - 1.4, 2.7], [h - 3.2, 3.4]] as const) {
        m.tube([-reach, y, 0.1], [reach, y, 0.1], 0.09, 0.09, 6, TIMBER);
        const lamps = 5;
        for (let i = 0; i < lamps; i++) {
          const lx = -reach + 0.4 + (i * (reach * 2 - 0.8)) / (lamps - 1);
          m.box([lx - 0.36, y - 0.62, 0.12], [lx + 0.36, y - 0.04, 0.4], WALL);
          // Tilt the lamp face down towards the turf.
          lit.quad([lx - 0.3, y - 0.6, 0.42], [lx + 0.3, y - 0.6, 0.42], [lx + 0.3, y - 0.08, 0.56], [lx - 0.3, y - 0.08, 0.56], LAMP_GLOW);
        }
        m.tube([-reach, y, 0.1], [0, h - 0.2, 0], 0.025, 0.025, 3, TIMBER);
        m.tube([reach, y, 0.1], [0, h - 0.2, 0], 0.025, 0.025, 3, TIMBER);
      }
    }
  }
  m.setTransform();
  lit.setTransform();
}
