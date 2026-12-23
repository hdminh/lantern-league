import * as THREE from 'three';
import { GOAL_DEPTH, GOAL_H, GOAL_HALF, HX, HZ, POST_R } from '../../../shared/constants.ts';
import { canvasTexture, makeCanvas } from './stadium-canvas.ts';
import { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Net mesh: spacing of the cords, their thickness, and the spacing of the points that move. */
const NET_CELL = 0.16;
const NET_CORD = 0.022;
const NET_STEP = 0.24;
const NET_COLOR = '#eaf1ee';
const NET_OPACITY = 0.85;
/** The net hangs in by this much in the middle of each panel. */
const NET_SAG = 0.05;

/** Ripple: push at full power, reach of a hit, decay per second, swing and wave speed. */
const PUSH = 0.62;
const REACH = 1.15;
const DAMPING = 2.9;
const SWING = 13;
const WAVE = 2.6;
/** The net rises to a hit over this time. */
const ATTACK = 0.05;
const MAX_PUSH = 0.7;
/** Cords near the frame are tied, so movement fades in over this distance. */
const TIED = 0.7;
/** Hits kept at once per goal. */
const SLOTS = 4;

const FRAME_COLOR = '#ffffff';
const STAY_COLOR = '#7d8b8c';
const STAY_R = 0.035;
const FLAG_COLOR = '#f2a63b';
const FLAG_H = 1.5;

/* ---------------------------------------------------------------------- */

interface Hit {
  age: number;
  power: number;
  x: number;
  y: number;
  z: number;
}

export class GoalNet {
  readonly geometry = new THREE.BufferGeometry();
  private rest: Float32Array;
  private normals: Float32Array;
  /** 0 where the net is tied to the frame, 1 where it moves freely. */
  private loose: Float32Array;
  private position: THREE.BufferAttribute;
  private hits: Hit[] = [];
  private moving = false;
  private sign: 1 | -1;

  constructor(sign: 1 | -1) {
    this.sign = sign;
    const rest: number[] = [];
    const normals: number[] = [];
    const loose: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];

    // One panel: corner, then two edge directions with lengths. x here is depth behind the goal line.
    const panel = (
      corner: THREE.Vector3,
      u: THREE.Vector3,
      lu: number,
      v: THREE.Vector3,
      lv: number,
      normal: THREE.Vector3,
    ) => {
      const nu = Math.ceil(lu / NET_STEP);
      const nv = Math.ceil(lv / NET_STEP);
      const base = rest.length / 3;
      const p = new THREE.Vector3();
      for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
          const a = (i / nu) * lu;
          const b = (j / nv) * lv;
          const free = Math.min(1, Math.min(a, lu - a, b, lv - b) / TIED);
          p.copy(corner).addScaledVector(u, a).addScaledVector(v, b).addScaledVector(normal, -NET_SAG * free);
          rest.push(sign * (HX + p.x), p.y, p.z);
          normals.push(sign * normal.x, normal.y, normal.z);
          loose.push(free * free * (3 - 2 * free));
          uvs.push(a / NET_CELL, b / NET_CELL);
          if (i < nu && j < nv) {
            const k = base + j * (nu + 1) + i;
            index.push(k, k + 1, k + nu + 2, k, k + nu + 2, k + nu + 1);
          }
        }
      }
    };
    const vec = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const width = GOAL_HALF * 2;
    panel(vec(GOAL_DEPTH, 0, -GOAL_HALF), vec(0, 0, 1), width, vec(0, 1, 0), GOAL_H, vec(1, 0, 0));
    panel(vec(0, GOAL_H, -GOAL_HALF), vec(0, 0, 1), width, vec(1, 0, 0), GOAL_DEPTH, vec(0, 1, 0));
    for (const s of [-1, 1]) {
      panel(vec(0, 0, s * GOAL_HALF), vec(1, 0, 0), GOAL_DEPTH, vec(0, 1, 0), GOAL_H, vec(0, 0, s));
    }

    this.rest = Float32Array.from(rest);
    this.normals = Float32Array.from(normals);
    this.loose = Float32Array.from(loose);
    this.position = new THREE.BufferAttribute(this.rest.slice(), 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    this.geometry.setIndex(index);
    this.geometry.computeBoundingSphere();
    if (this.geometry.boundingSphere) this.geometry.boundingSphere.radius += MAX_PUSH;
  }

  get atRest(): boolean {
    return !this.moving;
  }

  hit(y: number, z: number, power: number): void {
    if (![y, z, power].every(Number.isFinite)) return;
    const beside = Math.abs(z) > GOAL_HALF;
    if (this.hits.length >= SLOTS) this.hits.shift();
    this.hits.push({
      age: 0,
      power: THREE.MathUtils.clamp(power, 0.15, 1),
      // A ball beside the goal meets the side net, otherwise it reaches the back.
      x: this.sign * (HX + (beside ? GOAL_DEPTH * 0.5 : GOAL_DEPTH)),
      y: THREE.MathUtils.clamp(y, 0.25, GOAL_H),
      z: THREE.MathUtils.clamp(z, -GOAL_HALF, GOAL_HALF),
    });
    this.moving = true;
  }

  /** Damped waves written straight from time, so any frame rate gives a stable result. */
  update(dt: number): void {
    if (!this.moving) return;
    for (const h of this.hits) h.age += Math.max(0, dt);
    this.hits = this.hits.filter((h) => Math.exp(-DAMPING * h.age) > 0.004);
    const out = this.position.array as Float32Array;
    if (this.hits.length === 0) {
      out.set(this.rest);
      this.moving = false;
      this.position.needsUpdate = true;
      return;
    }
    const waves = this.hits.map((h) => {
      const spread = REACH * (1 + h.age * 0.8);
      return { h, k: -1 / (2 * spread * spread), a: PUSH * h.power * Math.exp(-DAMPING * h.age) * Math.min(1, h.age / ATTACK) };
    });
    for (let i = 0; i < this.loose.length; i++) {
      const j = i * 3;
      const x = this.rest[j];
      const y = this.rest[j + 1];
      const z = this.rest[j + 2];
      let push = 0;
      if (this.loose[i] > 0) {
        for (const { h, k, a } of waves) {
          const d2 = (x - h.x) ** 2 + (y - h.y) ** 2 + (z - h.z) ** 2;
          push += a * Math.exp(d2 * k) * Math.cos(SWING * h.age - WAVE * Math.sqrt(d2));
        }
        push = THREE.MathUtils.clamp(push, -MAX_PUSH * 0.5, MAX_PUSH) * this.loose[i];
      }
      out[j] = x + this.normals[j] * push;
      out[j + 1] = y + this.normals[j + 1] * push;
      out[j + 2] = z + this.normals[j + 2] * push;
    }
    this.position.needsUpdate = true;
  }
}

function netTexture(): THREE.CanvasTexture {
  const size = 64;
  const [canvas, ctx] = makeCanvas(size, size);
  const w = (NET_CORD / NET_CELL) * size;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, w);
  ctx.fillRect(0, 0, w, size);
  return canvasTexture(canvas, { repeat: true, color: false });
}

/** The +x goal frame. The other goal is the same shape turned half a turn. */
function frameGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  const back = HX + GOAL_DEPTH;
  // The engine tests the ball against posts centred on GOAL_HALF and a bar centred on GOAL_H.
  for (const s of [-1, 1]) {
    const z = s * GOAL_HALF;
    m.tube([HX, 0, z], [HX, GOAL_H + POST_R, z], POST_R, POST_R, 10, FRAME_COLOR);
    m.tube([back, 0, z], [back, GOAL_H, z], STAY_R, STAY_R, 6, STAY_COLOR);
    m.tube([HX, GOAL_H, z], [back, GOAL_H, z], STAY_R, STAY_R, 6, STAY_COLOR);
    m.tube([HX, STAY_R, z], [back, STAY_R, z], STAY_R, STAY_R, 6, STAY_COLOR);
  }
  m.tube([HX, GOAL_H, -GOAL_HALF - POST_R], [HX, GOAL_H, GOAL_HALF + POST_R], POST_R, POST_R, 10, FRAME_COLOR);
  m.tube([back, GOAL_H, -GOAL_HALF], [back, GOAL_H, GOAL_HALF], STAY_R, STAY_R, 6, STAY_COLOR);
  m.tube([back, STAY_R, -GOAL_HALF], [back, STAY_R, GOAL_HALF], STAY_R, STAY_R, 6, STAY_COLOR);
  return m.build();
}

function flagGeometry(): THREE.BufferGeometry {
  const m = new Mesher();
  m.tube([0, 0, 0], [0, FLAG_H, 0], 0.025, 0.02, 6, '#f4f0e2');
  const flag: [number, number, number][] = [
    [0, FLAG_H - 0.34, 0],
    [0.42, FLAG_H - 0.2, 0.06],
    [0, FLAG_H - 0.03, 0],
  ];
  m.tri(flag[0], flag[1], flag[2], FLAG_COLOR);
  m.tri(flag[2], flag[1], flag[0], FLAG_COLOR);
  return m.build();
}

export interface Goals {
  objects: THREE.Object3D[];
  nets: Record<1 | -1, GoalNet>;
  update(dt: number): void;
  dispose(): void;
}

export function createGoals(): Goals {
  const nets = { 1: new GoalNet(1), [-1]: new GoalNet(-1) } as Record<1 | -1, GoalNet>;
  const alphaMap = netTexture();
  const netMaterial = new THREE.MeshBasicMaterial({
    color: NET_COLOR,
    alphaMap,
    transparent: true,
    opacity: NET_OPACITY,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const paint = new THREE.MeshLambertMaterial({ vertexColors: true });

  const frames = new THREE.InstancedMesh(frameGeometry(), paint, 2);
  frames.name = 'goal frames';
  frames.setMatrixAt(0, new THREE.Matrix4());
  frames.setMatrixAt(1, new THREE.Matrix4().makeRotationY(Math.PI));
  frames.castShadow = true;

  const flags = new THREE.InstancedMesh(flagGeometry(), paint, 4);
  flags.name = 'corner flags';
  let n = 0;
  for (const x of [-HX, HX]) {
    for (const z of [-HZ, HZ]) flags.setMatrixAt(n++, new THREE.Matrix4().makeTranslation(x, 0, z));
  }
  flags.castShadow = true;

  const netMeshes = [nets[1], nets[-1]].map((net) => {
    const mesh = new THREE.Mesh(net.geometry, netMaterial);
    mesh.name = 'goal net';
    return mesh;
  });

  return {
    objects: [frames, flags, ...netMeshes],
    nets,
    update(dt) {
      nets[1].update(dt);
      nets[-1].update(dt);
    },
    dispose() {
      for (const mesh of [frames, flags]) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      nets[1].geometry.dispose();
      nets[-1].geometry.dispose();
      netMaterial.dispose();
      paint.dispose();
      alphaMap.dispose();
    },
  };
}
