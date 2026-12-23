import * as THREE from 'three';

const MAX = 260;

export interface Effects {
  group: THREE.Group;
  /** Throw up bits of turf at a point. dirX and dirZ point where most of it flies. */
  turf(x: number, z: number, dirX: number, dirZ: number, amount: number): void;
  update(dt: number): void;
  clear(): void;
  dispose(): void;
}

interface Bit {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  size: number;
  life: number;
}

const TURF = [0x2f7a3a, 0x3f9148, 0x275f30, 0x5b4128, 0x6d5133];

export function createEffects(): Effects {
  const group = new THREE.Group();
  const mesh = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1), new THREE.MeshLambertMaterial(), MAX);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  const color = new THREE.Color();
  for (let i = 0; i < MAX; i++) mesh.setColorAt(i, color.set(TURF[i % TURF.length]));
  group.add(mesh);

  const bits: Bit[] = Array.from({ length: MAX }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, size: 0, life: 0 }));
  let next = 0;
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();

  return {
    group,
    turf(x, z, dirX, dirZ, amount) {
      const n = Math.max(1, Math.round(amount));
      for (let i = 0; i < n; i++) {
        const b = bits[next];
        next = (next + 1) % MAX;
        const a = Math.random() * Math.PI * 2;
        const wide = Math.random() * 1.3;
        const push = 0.4 + Math.random() * 0.6;
        b.x = x + Math.cos(a) * 0.14;
        b.y = 0.04;
        b.z = z + Math.sin(a) * 0.14;
        b.vx = dirX * push + Math.cos(a) * wide;
        b.vy = 1.1 + Math.random() * 2.3;
        b.vz = dirZ * push + Math.sin(a) * wide;
        b.spin = (Math.random() - 0.5) * 26;
        b.size = 0.026 + Math.random() * 0.042;
        b.life = 0.45 + Math.random() * 0.4;
      }
    },
    update(dt) {
      let alive = false;
      for (let i = 0; i < MAX; i++) {
        const b = bits[i];
        b.life -= dt;
        if (b.life <= 0) {
          mesh.setMatrixAt(i, m.makeScale(0, 0, 0));
          continue;
        }
        alive = true;
        b.vy -= 10.5 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        if (b.y < 0.02) {
          b.y = 0.02;
          b.vx = b.vy = b.vz = 0;
        }
        const size = b.size * Math.min(1, b.life / 0.15);
        m.compose(p.set(b.x, b.y, b.z), q.setFromEuler(e.set(b.life * b.spin, b.spin, b.life * b.spin * 0.7)), s.setScalar(size));
        mesh.setMatrixAt(i, m);
      }
      mesh.visible = alive;
      mesh.instanceMatrix.needsUpdate = true;
    },
    clear() {
      for (const b of bits) b.life = 0;
    },
    dispose() {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
      group.removeFromParent();
    },
  };
}
