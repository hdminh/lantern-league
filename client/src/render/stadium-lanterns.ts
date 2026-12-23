import * as THREE from 'three';
import { INSTANCE_PHASE, MAST, animateVertices, cordPoint, seeded, shuffle } from './stadium-layout.ts';
import type { LanternString, Quality, SharedUniforms, V3 } from './stadium-layout.ts';
import { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Paper colours. Amber appears more often than the others. */
const PAPER = ['#ffb347', '#ffb347', '#ffc56b', '#ff9a4d', '#f97f51', '#ffe0a3', '#ffb347', '#e9d08a'];
/** Share of lanterns that are tall barrels instead of round. */
const BARREL_SHARE = 0.35;
const SIZE = 1.25;
/** Largest swing at the bottom of a lantern, as a slope. */
export const SWAY = 0.13;
const CORD = '#2a2620';
const CORD_STEPS = 14;
/** Glow around each lantern: sprite size in the renderer's point units, and strength. */
const HALO_SIZE = 5.6;
const HALO_STRENGTH = 0.4;
/** Floodlight glow: one sprite per yard of lamps. */
const FLOOD = { color: '#fff0d2', strength: 0.5, size: 2.6 };
const SHARE: Record<Quality, number> = { high: 1, low: 0.6 };

/* ---------------------------------------------------------------------- */

/** One lantern, hanging from the origin. White paper, which the instance colour and the shader paint. */
function lanternGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  const cap = '#4a2a1c';
  const paper = '#ffffff';
  m.lathe(
    [
      [-0.72, 0.012, cap],
      [-0.58, 0.012, cap],
      [-0.575, 0.1, cap],
      [-0.54, 0.1, cap],
      [-0.48, 0.19, paper],
      [-0.4, 0.246, paper],
      [-0.31, 0.262, paper],
      [-0.22, 0.246, paper],
      [-0.14, 0.19, paper],
      [-0.09, 0.11, paper],
      [-0.05, 0.11, cap],
      [-0.045, 0.012, cap],
      [0, 0.012, cap],
    ],
    10,
  );
  return m.build();
}

/** The flame sits in the middle: cream there, burnt orange towards the caps. Runs per vertex, so it blends smoothly. */
const FLAME = /* glsl */ `
  float heat = 1.0 - smoothstep(0.0, 0.25, abs(position.y + 0.31));
  vColor.rgb *= mix(vec3(0.85, 0.5, 0.36), vec3(1.08, 1.24, 1.9), heat);`;

/** Lets every sprite have its own size, from the attribute `halo`. */
function sizePoints(material: THREE.PointsMaterial): void {
  const token = 'gl_PointSize = size;';
  material.onBeforeCompile = (shader) => {
    if (!shader.vertexShader.includes(token)) throw new Error(`Shader line ${token} not found`);
    shader.vertexShader = `attribute float halo;\n${shader.vertexShader.replace(token, 'gl_PointSize = size * halo;')}`;
  };
  material.customProgramCacheKey = () => 'stadium-halo';
}

export interface Lanterns {
  objects: THREE.Object3D[];
  setQuality(q: Quality): void;
  dispose(): void;
}

export function createLanterns(strings: LanternString[], uniforms: SharedUniforms, glow: THREE.Texture): Lanterns {
  const rnd = seeded(404);
  const hooks: { at: V3; size: number }[] = [];
  const cord: number[] = [];
  for (const s of strings) {
    for (let i = 0; i < s.count; i++) hooks.push({ at: cordPoint(s, (i + 0.5) / s.count), size: s.size ?? 1 });
    for (let i = 0; i < CORD_STEPS; i++) cord.push(...cordPoint(s, i / CORD_STEPS), ...cordPoint(s, (i + 1) / CORD_STEPS));
  }
  shuffle(hooks, rnd);

  const geometry = lanternGeometry();
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  animateVertices(
    material,
    'stadium-lantern',
    { uTime: uniforms.uTime },
    'uniform float uTime;',
    `${FLAME}
    ${INSTANCE_PHASE}
    transformed.x -= transformed.y * ${SWAY.toFixed(3)} * sin(uTime * 1.15 + phase);
    transformed.z -= transformed.y * ${(SWAY * 0.7).toFixed(3)} * sin(uTime * 0.83 + phase * 1.7);`,
  );
  const mesh = new THREE.InstancedMesh(geometry, material, hooks.length);
  mesh.name = 'lanterns';

  const floods: V3[] = [];
  for (const x of [-MAST.x, MAST.x]) {
    for (const z of [-MAST.z, MAST.z]) for (const down of [1.7, 3.5]) floods.push([x * 0.99, MAST.height - down, z * 0.99]);
  }
  // Floodlights come first, so that a shorter draw range never drops them.
  const points = floods.length + hooks.length;
  const halo = new Float32Array(points * 3);
  const haloColor = new Float32Array(points * 3);
  const haloSize = new Float32Array(points);
  const matrix = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const size = new THREE.Vector3();
  const color = new THREE.Color();
  floods.forEach((f, i) => {
    halo.set(f, i * 3);
    color.set(FLOOD.color).multiplyScalar(FLOOD.strength).toArray(haloColor, i * 3);
    haloSize[i] = FLOOD.size;
  });
  hooks.forEach(({ at: h, size: scale }, i) => {
    const k = SIZE * scale * (0.88 + rnd() * 0.24);
    if (rnd() < BARREL_SHARE) size.set(k * 0.78, k * 1.12, k * 0.78);
    else size.set(k, k * 0.92, k);
    matrix.compose(new THREE.Vector3(...h), turn.setFromAxisAngle(up, rnd() * Math.PI), size);
    mesh.setMatrixAt(i, matrix);
    color.set(PAPER[Math.floor(rnd() * PAPER.length)]);
    mesh.setColorAt(i, color);
    const point = floods.length + i;
    halo.set([h[0], h[1] - 0.31 * size.y, h[2]], point * 3);
    color.multiplyScalar(HALO_STRENGTH).toArray(haloColor, point * 3);
    // Lanterns close to the pitch must not wash over it.
    haloSize[point] = scale < 1 ? 0.62 : 1;
  });

  const haloGeometry = new THREE.BufferGeometry();
  haloGeometry.setAttribute('position', new THREE.BufferAttribute(halo, 3));
  haloGeometry.setAttribute('color', new THREE.BufferAttribute(haloColor, 3));
  haloGeometry.setAttribute('halo', new THREE.BufferAttribute(haloSize, 1));
  const haloMaterial = new THREE.PointsMaterial({
    map: glow,
    size: HALO_SIZE,
    vertexColors: true,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    // Fog would add its own colour to an additive sprite.
    fog: false,
    toneMapped: false,
  });
  sizePoints(haloMaterial);
  const halos = new THREE.Points(haloGeometry, haloMaterial);
  halos.name = 'lantern halos';
  halos.renderOrder = 2;

  const cordGeometry = new THREE.BufferGeometry();
  cordGeometry.setAttribute('position', new THREE.Float32BufferAttribute(cord, 3));
  const cordMaterial = new THREE.LineBasicMaterial({ color: CORD });
  const cords = new THREE.LineSegments(cordGeometry, cordMaterial);
  cords.name = 'lantern cords';

  return {
    objects: [mesh, halos, cords],
    setQuality(q) {
      if (!mesh.boundingSphere) mesh.computeBoundingSphere();
      mesh.count = Math.round(hooks.length * SHARE[q]);
      haloGeometry.setDrawRange(0, floods.length + mesh.count);
    },
    dispose() {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
      haloGeometry.dispose();
      haloMaterial.dispose();
      cordGeometry.dispose();
      cordMaterial.dispose();
    },
  };
}
