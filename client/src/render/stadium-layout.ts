import * as THREE from 'three';

/* ------------------------------ Tunables ------------------------------ */

/** Lowest, farthest camera that must still see the whole pitch over the near stand. */
export const SIGHT_CAM_Y = 20;
export const SIGHT_CAM_Z = 70;
/** Sight lines are kept clear down to the ground at this |z|, one metre outside the touchline. */
export const SIGHT_EDGE_Z = 35;

/** Everything around the pitch stands on this level. The turf plane is at y = 0. */
export const GROUND_Y = -0.12;

/** One row of terracing: depth, rise, and floor height of the front row. */
export const ROW_DEPTH = 0.85;
export const ROW_RISE = 0.42;
export const ROW_FLOOR = 0.35;

/** Front edge of the long stands (|z|) and of the end stand (-x). */
export const LONG_FRONT = 40.6;
export const END_FRONT = 60;

/** Row that carries the short lantern poles in the long stands, and their height above ground. */
const MID_POLE_ROW = 5;
const MID_POLE_Y = 5.1;
const REAR_POLE_Y = 7.5;

/**
 * Low ring of lanterns between the perimeter boards and the stands. It is the only part of the rigging that the match
 * cameras always see. The posts stay under the sight line, see sightLimit().
 */
const RING = { x: 59.3, z: 39.6, height: 2.3, sag: 0.28, bay: 7, perBay: 3, size: 0.92 };

/** Boathouse roof over the end stand. */
export const ROOF = { front: 3.4, back: 11.2, eaves: 8.4, ridge: 10.7 };

/** Floodlight masts at the four corners. */
export const MAST = { x: 62, z: 44.5, height: 21 };

/** Quay edge and water level at the harbour end. */
export const QUAY_X = 64;
export const WATER_Y = -2.2;

/* ---------------------------------------------------------------------- */

export type Quality = 'low' | 'high';
export type V3 = readonly [number, number, number];

/**
 * Highest point allowed at a given |z| beside the pitch. A sight line rises linearly in z whatever the camera x is,
 * so one line covers every view. Low cameras far back are the tightest case.
 */
export function sightLimit(z: number): number {
  return (SIGHT_CAM_Y * (Math.abs(z) - SIGHT_EDGE_Z)) / (SIGHT_CAM_Z - SIGHT_EDGE_Z);
}

/** Small seeded generator, so the ground looks the same on every load. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], rnd: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

/** A stand in local space: it faces +z, runs along x, and climbs towards -z. */
export interface StandSpec {
  rows: number;
  length: number;
  /** Distance between aisles. Aisles sit in the middle of each bay. */
  bay: number;
  roofed: boolean;
  matrix: THREE.Matrix4;
}

function place(yaw: number, x: number, z: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(x, 0, z);
}

export function standSpecs(): StandSpec[] {
  return [
    { rows: 10, length: 100, bay: 12.5, roofed: false, matrix: place(0, 0, -LONG_FRONT) },
    { rows: 10, length: 100, bay: 12.5, roofed: false, matrix: place(Math.PI, 0, LONG_FRONT) },
    { rows: 12, length: 72, bay: 12, roofed: true, matrix: place(Math.PI / 2, -END_FRONT, 0) },
  ];
}

export function aisles(s: StandSpec): number[] {
  const n = Math.round(s.length / s.bay);
  return Array.from({ length: n }, (_, i) => -s.length / 2 + s.bay * (i + 0.5));
}

export interface Pole {
  foot: V3;
  top: V3;
}

/** A cord between two points with lanterns spread along it. */
export interface LanternString {
  a: V3;
  b: V3;
  sag: number;
  count: number;
  /** Lantern size, 1 when left out. Smaller ones also glow over a smaller area. */
  size?: number;
}

/** Point at t = 0..1 on a sagging cord. */
export function cordPoint(s: LanternString, t: number): V3 {
  const mix = (i: 0 | 1 | 2) => s.a[i] + (s.b[i] - s.a[i]) * t;
  return [mix(0), mix(1) - s.sag * 4 * t * (1 - t), mix(2)];
}

export function lanternRig(specs: StandSpec[]): { poles: Pole[]; strings: LanternString[] } {
  const poles: Pole[] = [];
  const strings: LanternString[] = [];
  const v = new THREE.Vector3();
  const world = (s: StandSpec, x: number, y: number, z: number): V3 => {
    v.set(x, y, z).applyMatrix4(s.matrix);
    return [v.x, v.y, v.z];
  };

  for (const s of specs) {
    const bays = Math.round(s.length / s.bay);
    const edge = (i: number) => -s.length / 2 + s.bay * i;
    if (s.roofed) {
      for (let i = 0; i < bays; i++) {
        const front = -ROOF.front + 0.25;
        strings.push({ a: world(s, edge(i), 8.2, front), b: world(s, edge(i + 1), 8.2, front), sag: 0.8, count: 5 });
        strings.push({ a: world(s, edge(i), 8.2, -7.4), b: world(s, edge(i + 1), 8.2, -7.4), sag: 0.6, count: 4 });
      }
      continue;
    }
    const rearZ = -(s.rows * ROW_DEPTH + 0.6);
    const midZ = -(MID_POLE_ROW * ROW_DEPTH + 0.2);
    const rear = (i: number) => world(s, edge(i), REAR_POLE_Y, rearZ);
    for (let i = 0; i <= bays; i++) poles.push({ foot: world(s, edge(i), GROUND_Y, rearZ), top: rear(i) });
    for (let i = 0; i < bays; i++) {
      const mid = world(s, edge(i) + s.bay / 2, MID_POLE_Y, midZ);
      poles.push({ foot: world(s, edge(i) + s.bay / 2, ROW_FLOOR + MID_POLE_ROW * ROW_RISE, midZ), top: mid });
      strings.push({ a: rear(i), b: rear(i + 1), sag: 0.7, count: 5 });
      strings.push({ a: rear(i), b: mid, sag: 0.35, count: 3 });
      strings.push({ a: mid, b: rear(i + 1), sag: 0.35, count: 3 });
    }
  }

  // The ring. Its long and short sides stop short of the corners, and one more span closes each corner.
  const { size } = RING;
  const endX = RING.x - 3.3;
  const endZ = RING.z - 3.6;
  const top = (x: number, z: number): V3 => [x, RING.height, z];
  const side = (from: V3, to: V3) => {
    const length = Math.hypot(to[0] - from[0], to[2] - from[2]);
    const bays = Math.max(1, Math.round(length / RING.bay));
    const at = (i: number) => top(from[0] + ((to[0] - from[0]) * i) / bays, from[2] + ((to[2] - from[2]) * i) / bays);
    for (let i = 0; i <= bays; i++) {
      const p = at(i);
      if (length > RING.bay) poles.push({ foot: [p[0], GROUND_Y, p[2]], top: p });
      if (i > 0) strings.push({ a: at(i - 1), b: p, sag: RING.sag, count: length > RING.bay ? RING.perBay : 2, size });
    }
  };
  for (const s of [-1, 1]) {
    side(top(-endX, s * RING.z), top(endX, s * RING.z));
    side(top(s * RING.x, -endZ), top(s * RING.x, endZ));
    for (const t of [-1, 1]) side(top(s * endX, t * RING.z), top(s * RING.x, t * endZ));
  }

  // The long swag that frames the harbour view, and links from the masts to the stands.
  strings.push({ a: [MAST.x, 12.5, -MAST.z], b: [MAST.x, 12.5, MAST.z], sag: 4.6, count: 34 });
  const long = specs[0];
  const rearZ = LONG_FRONT + long.rows * ROW_DEPTH + 0.6;
  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) {
      strings.push({
        a: [sx * (long.length / 2), REAR_POLE_Y, sz * rearZ],
        b: [sx * MAST.x, 9.2, sz * MAST.z],
        sag: 1.1,
        count: 5,
      });
    }
    strings.push({ a: [-MAST.x, 9.2, sz * MAST.z], b: [-END_FRONT - ROOF.front, 8.2, sz * 36], sag: 0.6, count: 3 });
  }
  return { poles, strings };
}

/* ------------------------------- Shaders ------------------------------ */

export interface SharedUniforms {
  uTime: { value: number };
  /** Crowd excitement, 0..1. */
  uCheer: { value: number };
}

export function insertAfter(source: string, token: string, code: string): string {
  // A missing token would silently drop the animation, so fail loudly instead.
  if (!source.includes(token)) throw new Error(`Shader chunk ${token} not found`);
  return source.replace(token, () => `${token}\n${code}`);
}

/** Add vertex animation to a built-in material. `body` may change `transformed`, in instance-local space. */
export function animateVertices(
  material: THREE.Material,
  key: string,
  uniforms: Partial<SharedUniforms>,
  header: string,
  body: string,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = insertAfter(shader.vertexShader, '#include <common>', header);
    shader.vertexShader = insertAfter(shader.vertexShader, '#include <begin_vertex>', body);
  };
  // The default key is the text of onBeforeCompile, which is the same for every caller of this function.
  material.customProgramCacheKey = () => key;
}

/** GLSL: a steady random phase per instance, from its position. */
export const INSTANCE_PHASE =
  'float phase = 6.2832 * fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 4375.85);';
