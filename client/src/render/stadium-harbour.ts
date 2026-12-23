import * as THREE from 'three';
import { FOG_FAR, HAZE } from './sky.ts';
import { canvasTexture, makeCanvas } from './stadium-canvas.ts';
import { GROUND_Y, QUAY_X, WATER_Y, seeded } from './stadium-layout.ts';
import type { V3 } from './stadium-layout.ts';
import { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

const PAVING = '#4c5a59';
const COPING = '#8d8c7c';
const LAND = '#2f4a45';
const PIER = '#5a4a3b';
const ROCK = '#46575a';

/** Water near the quay, far out, and in the lane under the last light. */
const WATER_NEAR = '#1b4650';
const WATER_FAR = HAZE;
const WATER_LANE = '#c08a58';
const WATER_TILE = 26;
const WATER_DRIFT: [number, number] = [0.006, 0.013];

const HOUSE_WALLS = ['#6d6a5c', '#7b5b4a', '#4e6468', '#85775a', '#5b5562', '#6a7568'];
const HOUSE_ROOFS = ['#4a2f2b', '#33424a', '#53403a', '#3a3a40'];
const WINDOWS = ['#ffcf87', '#ffb766', '#ffe2ae'];
const LIT_WINDOWS = 0.6;
const TREES = ['#22453a', '#2a5142', '#1d3c38'];

const HULLS = ['#b5533a', '#2f6e78', '#e0d3b2', '#38506e', '#c98d3d', '#4d7a5c'];
const BOB = 0.08;
const ROLL = 0.035;

/** Small lights over the water, and their stretched reflections. */
const LAMP = '#ffc27a';
const LAMP_SIZE = 6;
const REFLECTIONS: [stretch: number, strength: number][] = [
  [1, 0.4],
  [1.9, 0.24],
  [3, 0.12],
];
const BEACON: V3 = [176, 13.4, -26];

/* ---------------------------------------------------------------------- */

interface BoatSpot {
  x: number;
  z: number;
  yaw: number;
  sail: boolean;
  size: number;
}

const BOATS: BoatSpot[] = [
  { x: 72, z: -52, yaw: 1.5, sail: false, size: 1.1 },
  { x: 80, z: -33, yaw: 0.05, sail: true, size: 1 },
  { x: 91, z: -33.4, yaw: 0.02, sail: false, size: 0.95 },
  { x: 78, z: -20, yaw: 3.1, sail: false, size: 1 },
  { x: 90, z: -20.2, yaw: 3.2, sail: true, size: 1.15 },
  { x: 71, z: -4, yaw: 1.62, sail: true, size: 0.9 },
  { x: 71, z: 9, yaw: 1.5, sail: false, size: 0.85 },
  { x: 79, z: 20, yaw: 0.08, sail: false, size: 1.05 },
  { x: 91, z: 20.3, yaw: 0, sail: true, size: 1 },
  { x: 80, z: 33, yaw: 3.15, sail: true, size: 1.1 },
  { x: 91, z: 33.2, yaw: 3.05, sail: false, size: 1 },
  { x: 72, z: 53, yaw: 1.6, sail: true, size: 1.05 },
  { x: 128, z: -58, yaw: 0.7, sail: true, size: 1.2 },
  { x: 142, z: 30, yaw: -0.5, sail: false, size: 1.3 },
  { x: 120, z: 74, yaw: 2.3, sail: true, size: 1.1 },
];
const PIERS = [-26.5, 26.5];
const PIER_END = 100;

function buildGround(m: Mesher): void {
  const y = GROUND_Y;
  const rect = (x0: number, x1: number, z0: number, z1: number, color: string) =>
    m.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0], color);
  const far = FOG_FAR + 20;
  // Paved apron, then land around it without any overlap.
  rect(-84, QUAY_X - 0.8, -66, 66, PAVING);
  rect(-far, -84, -far, far, LAND);
  rect(-84, QUAY_X - 0.8, -far, -66, LAND);
  rect(-84, QUAY_X - 0.8, 66, far, LAND);
  rect(QUAY_X - 0.8, QUAY_X, -far, far, COPING);
  m.quad([QUAY_X, WATER_Y, far], [QUAY_X, WATER_Y, -far], [QUAY_X, y, -far], [QUAY_X, y, far], ROCK);

  for (let z = -60; z <= 60; z += 8) m.tube([QUAY_X - 0.45, y, z], [QUAY_X - 0.45, y + 0.6, z], 0.16, 0.2, 7, '#20282a');

  for (const z of PIERS) {
    m.box([QUAY_X, y - 0.3, z - 1.3], [PIER_END, y, z + 1.3], PIER);
    for (let x = QUAY_X + 4; x <= PIER_END; x += 6) {
      for (const s of [-1.35, 1.35]) m.tube([x, WATER_Y, z + s], [x, y + 0.8, z + s], 0.14, 0.14, 5, '#3b3027');
    }
  }

  // Breakwater: a line of rough blocks with a harbour light at the open end.
  const rnd = seeded(31);
  for (let i = 0; i < 46; i++) {
    const t = i / 45;
    const x = BEACON[0] + 34 * t * t + (rnd() - 0.5) * 2;
    const z = BEACON[2] - 6 - t * 170;
    const w = 2.4 + rnd() * 1.6;
    m.box([x - w, WATER_Y, z - 2.3], [x + w, WATER_Y + 1.5 + rnd() * 1.1, z + 2.3], ROCK, '-y');
  }
  const [bx, by, bz] = BEACON;
  m.box([bx - 4, WATER_Y, bz - 5], [bx + 4, WATER_Y + 2.2, bz + 4], ROCK, '-y');
  const bands = ['#e6dcc2', '#2f6e78', '#e6dcc2', '#2f6e78'];
  const base = WATER_Y + 2.2;
  const step = (by - 1.1 - base) / bands.length;
  bands.forEach((color, i) => m.tube([bx, base + i * step, bz], [bx, base + (i + 1) * step, bz], 1.5 - i * 0.16, 1.34 - i * 0.16, 10, color));
  m.tube([bx, by - 1.1, bz], [bx, by - 0.9, bz], 1.3, 1.3, 10, '#38474b');
  m.tube([bx, by + 0.8, bz], [bx, by + 1.9, bz], 0.95, 0, 10, '#7a4a3e');
}

/** Gabled house with some lit windows. */
function house(m: Mesher, lit: Mesher, matrix: THREE.Matrix4, w: number, d: number, h: number, rnd: () => number): void {
  m.setTransform(matrix);
  lit.setTransform(matrix);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
  const wall = pick(HOUSE_WALLS);
  const roof = pick(HOUSE_ROOFS);
  const x = w / 2;
  const z = d / 2;
  const peak = h + d * 0.36;
  m.box([-x, 0, -z], [x, h, z], wall, '-y+y');
  m.tri([x, h, z], [x, h, -z], [x, peak, 0], wall);
  m.tri([-x, h, -z], [-x, h, z], [-x, peak, 0], wall);
  const e = 0.35;
  m.quad([-x - e, h - 0.2, z + e], [x + e, h - 0.2, z + e], [x + e, peak, 0], [-x - e, peak, 0], roof);
  m.quad([x + e, h - 0.2, -z - e], [-x - e, h - 0.2, -z - e], [-x - e, peak, 0], [x + e, peak, 0], roof);
  const columns = Math.max(2, Math.round(w / 2.6));
  for (let floor = 0; floor * 2.9 + 2.4 < h; floor++) {
    for (let c = 0; c < columns; c++) {
      for (const s of [-1, 1]) {
        if (rnd() > LIT_WINDOWS) continue;
        const cx = -x + (w * (c + 0.5)) / columns;
        const y = floor * 2.9 + 1.1;
        const zz = s * (z + 0.03);
        lit.quad([cx - s * 0.42, y, zz], [cx + s * 0.42, y, zz], [cx + s * 0.42, y + 1.15, zz], [cx - s * 0.42, y + 1.15, zz], pick(WINDOWS));
      }
    }
  }
}

function buildTown(m: Mesher, lit: Mesher): void {
  const rnd = seeded(1212);
  const matrix = new THREE.Matrix4();
  // Streets behind the two long stands and the boathouse end. Match cameras never go farther out than 70 m.
  for (const s of [-1, 1]) {
    for (const row of [92, 110, 130]) {
      for (let x = -122 + rnd() * 6; x < 52; x += 13 + rnd() * 4) {
        matrix.makeRotationY((rnd() - 0.5) * 0.12).setPosition(x, GROUND_Y, s * (row + rnd() * 4));
        house(m, lit, matrix, 8 + rnd() * 3.5, 7, 4.6 + rnd() * (row > 100 ? 5 : 2.4), rnd);
      }
    }
  }
  for (const x of [-104, -122]) {
    for (let z = -72; z <= 72; z += 14 + rnd() * 3) {
      matrix.makeRotationY(Math.PI / 2).setPosition(x, GROUND_Y, z);
      house(m, lit, matrix, 9 + rnd() * 3, 7, 5 + rnd() * 4, rnd);
    }
  }
  // Low skyline across the water.
  m.setTransform();
  m.box([330, WATER_Y, -420], [430, WATER_Y + 1.6, 420], LAND, '-y');
  for (let z = -330; z < 330; z += 11 + rnd() * 8) {
    matrix.makeRotationY(Math.PI / 2).setPosition(338 + rnd() * 26, WATER_Y + 1.6, z);
    house(m, lit, matrix, 9 + rnd() * 9, 9, 5 + rnd() ** 2 * 7, rnd);
  }
  // Landmarks that break the roof line: bell towers with pointed roofs and a lit clock face.
  for (const [z, h] of [[-196, 27], [-64, 21], [88, 31], [214, 22]] as const) {
    matrix.makeRotationY(-Math.PI / 2).setPosition(336, WATER_Y + 1.6, z);
    m.setTransform(matrix);
    lit.setTransform(matrix);
    m.box([-2.6, 0, -2.6], [2.6, h, 2.6], '#6b6558', '-y');
    m.box([-3.1, h, -3.1], [3.1, h + 0.8, 3.1], '#8d8c7c', '-y');
    m.lathe([[h + 0.8, 3.2, '#4a2f2b'], [h + 9, 0, '#4a2f2b']], 4);
    lit.quad([-1.3, h - 4.4, 2.7], [1.3, h - 4.4, 2.7], [1.3, h - 1.8, 2.7], [-1.3, h - 1.8, 2.7], WINDOWS[2]);
  }

  // Trees between the ground and the streets.
  for (let i = 0; i < 74; i++) {
    const alongSide = i < 52;
    const s = i % 2 === 0 ? 1 : -1;
    const x = alongSide ? -72 + rnd() * 124 : -88 - rnd() * 8;
    const z = alongSide ? s * (73 + rnd() * 9) : (rnd() - 0.5) * 120;
    const r = 1.7 + rnd() * 1.5;
    matrix.makeScale(r, r * 1.15, r).setPosition(x, GROUND_Y, z);
    m.setTransform(matrix);
    const leaf = TREES[i % TREES.length];
    m.tube([0, 0, 0], [0, 0.9, 0], 0.13, 0.1, 5, '#3b3027');
    m.lathe([[0.55, 0.2, leaf], [0.95, 0.95, leaf], [1.65, 0.8, leaf], [2.25, 0.0, leaf]], 6);
  }
  m.setTransform();
  lit.setTransform();
}

/** Hull along +x with its waterline at y = 0. White, so the instance colour paints it. */
function hullGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  const stations = 8;
  const rail = (i: number, s: number): [V3, V3] => {
    const t = i / stations;
    const beam = 1.35 * (t < 0.55 ? 0.86 + 0.25 * t : Math.cos(((t - 0.55) / 0.45) * (Math.PI / 2)) ** 0.7);
    const sheer = 1 + 0.75 * t * t;
    const x = -4 + 8 * t;
    return [[x - (t > 0.6 ? (t - 0.6) * 1.6 : 0), -0.25, s * beam * 0.78], [x, sheer, s * beam]];
  };
  for (let i = 0; i < stations; i++) {
    const [aLow, aTop] = rail(i, 1);
    const [bLow, bTop] = rail(i + 1, 1);
    const [cLow, cTop] = rail(i, -1);
    const [dLow, dTop] = rail(i + 1, -1);
    m.quad(aLow, bLow, bTop, aTop, '#ffffff');
    m.quad(dLow, cLow, cTop, dTop, '#ffffff');
    // The deck sits a little below the rail.
    const down = (p: V3): V3 => [p[0], p[1] - 0.22, p[2]];
    m.quad(down(aTop), down(bTop), down(dTop), down(cTop), '#8a8478');
  }
  const [lowR, topR] = rail(0, 1);
  const [lowL, topL] = rail(0, -1);
  m.quad(lowL, lowR, topR, topL, '#ffffff');
  return m.build();
}

function rigGeometry(sail: boolean): THREE.BufferGeometry {
  const m = new Mesher();
  if (sail) {
    m.box([-1.6, 0.8, -0.7], [1.3, 1.65, 0.7], '#d9cfb6', '-y');
    m.tube([1.5, 0.9, 0], [1.5, 10.2, 0], 0.09, 0.05, 6, '#c2a878');
    m.tube([1.5, 2.3, 0], [-3.3, 2.3, 0], 0.06, 0.06, 5, '#c2a878');
    // Furled sail along the boom, then the stays.
    m.tube([1.35, 2.5, 0], [-3.1, 2.44, 0], 0.2, 0.12, 6, '#d8c9a4');
    m.tube([1.5, 10.1, 0], [4, 1.75, 0], 0.02, 0.02, 3, '#39444a');
    m.tube([1.5, 10.1, 0], [-3.9, 1.1, 0], 0.02, 0.02, 3, '#39444a');
  } else {
    m.box([-0.4, 0.8, -0.85], [1.6, 2.7, 0.85], '#e2d7bd', '-y');
    m.box([-0.6, 2.7, -1], [1.8, 2.84, 1], '#a9553d');
    m.box([1.6, 1.85, -0.7], [1.63, 2.5, 0.7], '#ffcf87', '-x');
    for (const s of [-1, 1]) m.box([0, 1.85, s * 0.86 - 0.01], [1.2, 2.45, s * 0.86 + 0.01], '#ffcf87');
    m.tube([-1, 0.8, 0], [-1, 5.4, 0], 0.08, 0.05, 6, '#7c6a52');
    m.tube([-1, 4.6, 0], [-3.6, 2.6, 0], 0.05, 0.05, 5, '#7c6a52');
    m.box([-3, 0.8, -0.6], [-1.6, 1.35, 0.6], '#5c7270', '-y');
  }
  return m.build();
}

function waterTexture(): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = '#d2d2d2';
  ctx.fillRect(0, 0, size, size);
  const rnd = seeded(66);
  // Broken bright and dark dashes. Long axis along z, across the view to the open sea.
  for (let i = 0; i < 900; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const long = 8 + rnd() * 34;
    ctx.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.1 + rnd() * 0.3})` : `rgba(90,105,110,${0.08 + rnd() * 0.22})`;
    for (const dx of [0, -size]) {
      for (const dy of [0, -size]) {
        ctx.beginPath();
        ctx.ellipse(x + dx, y + dy, 1 + long * 0.07, long / 2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return canvasTexture(canvas, { repeat: true });
}

function waterGeometry(): THREE.BufferGeometry {
  const length = FOG_FAR + 20 - QUAY_X;
  const g = new THREE.PlaneGeometry(length, (FOG_FAR + 20) * 2, 28, 40);
  g.rotateX(-Math.PI / 2);
  g.translate(QUAY_X + length / 2, WATER_Y, 0);
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  const colors = new Float32Array(pos.count * 3);
  const near = new THREE.Color(WATER_NEAR);
  const far = new THREE.Color(WATER_FAR);
  const lane = new THREE.Color(WATER_LANE);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    uv.setXY(i, x / WATER_TILE, z / WATER_TILE);
    c.copy(near).lerp(far, THREE.MathUtils.smoothstep(x, 90, 340));
    const inLane = Math.exp(-((z / (30 + (x - QUAY_X) * 0.32)) ** 2)) * THREE.MathUtils.smoothstep(x, 70, 240);
    c.lerp(lane, inLane * 0.62).toArray(colors, i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

export interface Harbour {
  objects: THREE.Object3D[];
  update(time: number): void;
  dispose(): void;
}

/** Adds land, town and quay to the shared scenery meshes, and returns the parts that move or glow. */
export function createHarbour(scenery: Mesher, lit: Mesher, glow: THREE.Texture): Harbour {
  buildGround(scenery);
  buildTown(scenery, lit);

  const map = waterTexture();
  // No tone mapping, so the far edge matches the haze colour of the backdrop. No depth, so the light reflections
  // that hang below the surface are drawn over it.
  const waterMaterial = new THREE.MeshBasicMaterial({ map, vertexColors: true, toneMapped: false, depthWrite: false });
  const water = new THREE.Mesh(waterGeometry(), waterMaterial);
  water.name = 'water';
  water.renderOrder = -1;

  const paint = new THREE.MeshLambertMaterial({ vertexColors: true });
  const hull = hullGeometry();
  const rigs = { sail: rigGeometry(true), motor: rigGeometry(false) };
  const sailing = BOATS.filter((b) => b.sail);
  const motor = BOATS.filter((b) => !b.sail);
  const hulls = new THREE.InstancedMesh(hull, paint, BOATS.length);
  const sailRigs = new THREE.InstancedMesh(rigs.sail, paint, sailing.length);
  const motorRigs = new THREE.InstancedMesh(rigs.motor, paint, motor.length);
  hulls.name = 'boat hulls';
  sailRigs.name = 'sailing rigs';
  motorRigs.name = 'boat cabins';
  BOATS.forEach((_, i) => hulls.setColorAt(i, new THREE.Color(HULLS[(i * 5 + 1) % HULLS.length])));

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const angles = new THREE.Euler(0, 0, 0, 'YXZ');
  const size = new THREE.Vector3();
  const moveBoats = (time: number) => {
    let s = 0;
    let m = 0;
    BOATS.forEach((b, i) => {
      const phase = i * 2.4;
      position.set(b.x, WATER_Y + BOB * Math.sin(time * 0.9 + phase), b.z);
      angles.set(ROLL * Math.sin(time * 0.7 + phase * 1.3), b.yaw, ROLL * 0.4 * Math.sin(time * 0.55 + phase));
      matrix.compose(position, turn.setFromEuler(angles), size.setScalar(b.size));
      hulls.setMatrixAt(i, matrix);
      if (b.sail) sailRigs.setMatrixAt(s++, matrix);
      else motorRigs.setMatrixAt(m++, matrix);
    });
    for (const mesh of [hulls, sailRigs, motorRigs]) mesh.instanceMatrix.needsUpdate = true;
  };
  moveBoats(0);

  // Lamps on boats, piers and the quay, each with a broken reflection below the water line.
  const lamps: V3[] = BOATS.map((b) => [b.x + (b.sail ? 1.5 * Math.cos(b.yaw) : 0) * b.size, WATER_Y + (b.sail ? 10.3 : 3.4) * b.size, b.z - (b.sail ? 1.5 * Math.sin(b.yaw) : 0) * b.size]);
  for (const z of PIERS) for (let x = QUAY_X + 6; x <= PIER_END; x += 11) lamps.push([x, 2.3, z]);
  const post = '#2a3336';
  for (let z = -56; z <= 56; z += 16) {
    lamps.push([QUAY_X - 1.6, 4.1, z]);
    scenery.tube([QUAY_X - 1.6, GROUND_Y, z], [QUAY_X - 1.6, 4, z], 0.07, 0.05, 5, post);
  }
  for (const [x, y, z] of lamps.slice(BOATS.length, -8)) scenery.tube([x, GROUND_Y, z], [x, y - 0.1, z], 0.06, 0.04, 5, post);
  const points: number[] = [];
  const colors: number[] = [];
  const lampColor = new THREE.Color(LAMP);
  const c = new THREE.Color();
  for (const [x, y, z] of lamps) {
    points.push(x, y, z);
    c.copy(lampColor).multiplyScalar(0.8).toArray(colors, colors.length);
    if (x < QUAY_X) continue;
    for (const [stretch, strength] of REFLECTIONS) {
      points.push(x, WATER_Y - (y - WATER_Y) * stretch, z);
      c.copy(lampColor).multiplyScalar(strength).toArray(colors, colors.length);
    }
  }
  const lampGeometry = new THREE.BufferGeometry();
  lampGeometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  lampGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const lampMaterial = new THREE.PointsMaterial({
    map: glow,
    size: LAMP_SIZE,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const lampPoints = new THREE.Points(lampGeometry, lampMaterial);
  lampPoints.name = 'harbour lamps';
  lampPoints.renderOrder = 1;

  const beaconMaterial = new THREE.SpriteMaterial({
    map: glow,
    color: '#ffd9a0',
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const beacon = new THREE.Sprite(beaconMaterial);
  beacon.name = 'harbour light';
  beacon.position.set(...BEACON);
  beacon.scale.setScalar(13);

  return {
    objects: [water, hulls, sailRigs, motorRigs, lampPoints, beacon],
    update(time) {
      map.offset.set((time * WATER_DRIFT[0]) % 1, (time * WATER_DRIFT[1]) % 1);
      moveBoats(time);
      // Two slow flashes, then a pause.
      const t = (time % 7) / 7;
      const flash = Math.max(0, Math.sin(t * Math.PI * 4)) * (t < 0.5 ? 1 : 0);
      beaconMaterial.opacity = 0.18 + 0.82 * flash ** 2;
    },
    dispose() {
      for (const mesh of [hulls, sailRigs, motorRigs]) mesh.dispose();
      for (const g of [hull, rigs.sail, rigs.motor, water.geometry, lampGeometry]) g.dispose();
      for (const mat of [paint, waterMaterial, lampMaterial, beaconMaterial]) mat.dispose();
      map.dispose();
    },
  };
}
