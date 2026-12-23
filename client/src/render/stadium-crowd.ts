import * as THREE from 'three';
import { INSTANCE_PHASE, ROW_DEPTH, ROW_FLOOR, ROW_RISE, aisles, animateVertices, seeded, shuffle } from './stadium-layout.ts';
import type { Quality, SharedUniforms, StandSpec } from './stadium-layout.ts';
import { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Metres per place on a bench, and the share of places taken. */
const SEAT = 0.64;
const FILL = 0.84;
/** Share of the crowd drawn at each quality level. */
const SHARE: Record<Quality, number> = { high: 1, low: 0.42 };
/** Darkens the crowd so that players stay the brightest figures on screen. */
const DIM = 0.72;

/** Highest hop, in metres, at full excitement. */
export const HOP = 0.32;
const HOP_SPEED = 8.5;

const CLOTHES = ['#3b4c63', '#5a3f4a', '#6f5a3a', '#45604f', '#7a4b3a', '#4a4f57', '#8a7a5c', '#2f5a60', '#6a6f74', '#93643f', '#54486a', '#a39a86'];
const SKIN = ['#f0c9a4', '#dba77c', '#bd8357', '#94603c', '#6b4229', '#4a2d1e'];

/* ---------------------------------------------------------------------- */

const BODY_VERTEX = /* glsl */ `
  ${INSTANCE_PHASE}
  float keen = 0.45 + 0.55 * fract(phase * 7.31);
  float hop = abs(sin(uTime * ${HOP_SPEED.toFixed(2)} + phase)) * uCheer * keen;
  transformed.x += transformed.y * 0.022 * sin(uTime * 0.9 + phase);
  transformed.y += 0.014 * sin(uTime * 1.9 + phase * 3.0) + hop * ${HOP.toFixed(2)};
`;
const HEADER = 'uniform float uTime;\nuniform float uCheer;\n';

/** Body with loose arms. `raise` moves the hands from the sides to above the head. */
function bodyGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  const cloth = '#ffffff';
  const legs = '#6a6a6a';
  // Legs: front and sides only, the bench hides the rest.
  m.box([-0.15, 0, -0.07], [0.15, 0.56, 0.1], legs, '-y+y-z');
  // Torso, wider at the shoulders.
  const ring = (y: number, w: number, d: number) => [[-w, y, d], [w, y, d], [w, y, -d], [-w, y, -d]] as const;
  const hip = ring(0.52, 0.16, 0.1);
  const chest = ring(1.12, 0.22, 0.1);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    m.quad(hip[i], hip[j], chest[j], chest[i], cloth);
  }
  m.quad(chest[0], chest[1], chest[2], chest[3], cloth);
  const armsFrom = m.vertexCount;
  for (const s of [-1, 1]) {
    const a = [s * 0.21, 1.1, 0.05] as const;
    const b = [s * 0.31, 1.06, 0.02] as const;
    const hand = [s * 0.27, 0.6, 0.12] as const;
    // Wound both ways, so an arm is seen from either side whether it hangs or is raised.
    m.tri(a, b, hand, cloth);
    m.tri(b, a, hand, cloth);
  }
  const g = m.build();
  const raise = new Float32Array(m.vertexCount * 3);
  const pos = g.getAttribute('position');
  for (let i = armsFrom; i < m.vertexCount; i++) {
    if (pos.getY(i) < 0.9) raise.set([Math.sign(pos.getX(i)) * 0.05, 0.98, -0.06], i * 3);
  }
  g.setAttribute('raise', new THREE.BufferAttribute(raise, 3));
  return g;
}

/** Head with hair. Colours multiply the skin tone, so hair is a dark shade of it. */
function headGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  const skin = '#ffffff';
  const hair = '#5b4b40';
  m.lathe([[1.12, 0.055, skin], [1.19, 0.1, skin], [1.31, 0.115, skin], [1.42, 0.0, hair]], 5);
  return m.build();
}

export interface Crowd {
  meshes: THREE.InstancedMesh[];
  setQuality(q: Quality): void;
  dispose(): void;
}

export function createCrowd(specs: StandSpec[], uniforms: SharedUniforms): Crowd {
  const rnd = seeded(2024);
  const body = bodyGeometry();
  const head = headGeometry();
  const tint = new THREE.Color().setScalar(DIM);
  const bodyMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, color: tint });
  const headMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, color: tint });
  animateVertices(
    bodyMaterial,
    'stadium-crowd-body',
    uniforms,
    `${HEADER}attribute vec3 raise;`,
    `${BODY_VERTEX}\n  transformed += raise * smoothstep(0.1, 0.6, uCheer * keen);`,
  );
  animateVertices(headMaterial, 'stadium-crowd-head', uniforms, HEADER, BODY_VERTEX);

  const meshes: THREE.InstancedMesh[] = [];
  const totals: number[] = [];
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const size = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();

  for (const s of specs) {
    const stairs = aisles(s);
    const seats: { x: number; row: number }[] = [];
    for (let row = 0; row < s.rows; row++) {
      for (let x = -s.length / 2 + 0.6; x < s.length / 2 - 0.5; x += SEAT) {
        const blocked = stairs.some((a) => Math.abs(x - a) < 0.95);
        // Whole patches thin out a little, so empty places do not look like static.
        const patch = 0.1 * Math.sin(x * 0.31 + row * 1.7);
        if (!blocked && rnd() < FILL + patch) seats.push({ x: x + (rnd() - 0.5) * 0.14, row });
      }
    }
    // Random order lets a lower instance count thin the whole stand evenly.
    shuffle(seats, rnd);

    const bodies = new THREE.InstancedMesh(body, bodyMaterial, seats.length);
    const heads = new THREE.InstancedMesh(head, headMaterial, seats.length);
    seats.forEach(({ x, row }, i) => {
      const seated = rnd() < 0.55 ? -0.24 : 0;
      position.set(x, ROW_FLOOR + row * ROW_RISE + seated, -(row + 0.5) * ROW_DEPTH + (rnd() - 0.5) * 0.12);
      turn.setFromAxisAngle(up, (rnd() - 0.5) * 0.6);
      size.set(1, 0.94 + rnd() * 0.14, 1).multiplyScalar(0.95 + rnd() * 0.12);
      matrix.compose(position, turn, size).premultiply(s.matrix);
      bodies.setMatrixAt(i, matrix);
      heads.setMatrixAt(i, matrix);
      bodies.setColorAt(i, color.set(CLOTHES[Math.floor(rnd() * CLOTHES.length)]).multiplyScalar(0.8 + rnd() * 0.4));
      heads.setColorAt(i, color.set(SKIN[Math.floor(rnd() * SKIN.length)]));
    });
    bodies.name = 'crowd bodies';
    heads.name = 'crowd heads';
    meshes.push(bodies, heads);
    totals.push(seats.length, seats.length);
  }

  return {
    meshes,
    setQuality(q) {
      meshes.forEach((mesh, i) => {
        // Bounds must come from the full stand, not from a thinned one.
        if (!mesh.boundingSphere) mesh.computeBoundingSphere();
        mesh.count = Math.round(totals[i] * SHARE[q]);
      });
    },
    dispose() {
      for (const mesh of meshes) mesh.dispose();
      body.dispose();
      head.dispose();
      bodyMaterial.dispose();
      headMaterial.dispose();
    },
  };
}
