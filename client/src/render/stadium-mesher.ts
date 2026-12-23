import * as THREE from 'three';
import type { V3 } from './stadium-layout.ts';

/** Metres covered by one repeat of the surface grain texture. */
const GRAIN_TILE = 6;

/**
 * Collects flat-shaded, vertex-coloured triangles into one geometry, so that all static scenery that shares a
 * material costs one draw call. Faces are counter-clockwise when seen from outside.
 */
export class Mesher {
  private pos: number[] = [];
  private nrm: number[] = [];
  private col: number[] = [];
  private uvs: number[] = [];
  private matrix = new THREE.Matrix4();
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private c = new THREE.Vector3();
  private n = new THREE.Vector3();
  private e = new THREE.Vector3();
  private tint = new THREE.Color();

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** Following shapes are given in this local space. Rotation, translation and uniform scale only. */
  setTransform(m?: THREE.Matrix4): this {
    if (m) this.matrix.copy(m);
    else this.matrix.identity();
    return this;
  }

  tri(p: V3, q: V3, r: V3, color: THREE.ColorRepresentation): void {
    this.a.set(...p).applyMatrix4(this.matrix);
    this.b.set(...q).applyMatrix4(this.matrix);
    this.c.set(...r).applyMatrix4(this.matrix);
    this.n.subVectors(this.b, this.a).cross(this.e.subVectors(this.c, this.a)).normalize();
    this.tint.set(color);
    const { x: nx, y: ny, z: nz } = this.n;
    for (const v of [this.a, this.b, this.c]) {
      this.pos.push(v.x, v.y, v.z);
      this.nrm.push(nx, ny, nz);
      this.col.push(this.tint.r, this.tint.g, this.tint.b);
      if (Math.abs(ny) > 0.7) this.uvs.push(v.x / GRAIN_TILE, v.z / GRAIN_TILE);
      else if (Math.abs(nx) > Math.abs(nz)) this.uvs.push(v.z / GRAIN_TILE, v.y / GRAIN_TILE);
      else this.uvs.push(v.x / GRAIN_TILE, v.y / GRAIN_TILE);
    }
  }

  quad(p: V3, q: V3, r: V3, s: V3, color: THREE.ColorRepresentation): void {
    this.tri(p, q, r, color);
    this.tri(p, r, s, color);
  }

  /** Axis-aligned box from min to max. `skip` lists faces to leave out, for example '-y' or '-y-z'. */
  box(min: V3, max: V3, color: THREE.ColorRepresentation, skip = ''): void {
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    if (!skip.includes('+x')) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color);
    if (!skip.includes('-x')) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color);
    if (!skip.includes('+z')) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color);
    if (!skip.includes('-z')) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color);
    if (!skip.includes('+y')) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], color);
    if (!skip.includes('-y')) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color);
  }

  /** Tapered tube between two points, open at both ends. */
  tube(from: V3, to: V3, r0: number, r1: number, sides: number, color: THREE.ColorRepresentation): void {
    const w = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]).normalize();
    const u = new THREE.Vector3(0, 1, 0);
    if (Math.abs(w.y) > 0.9) u.set(1, 0, 0);
    u.cross(w).normalize();
    const v = new THREE.Vector3().crossVectors(w, u);
    const at = (o: V3, r: number, i: number): V3 => {
      const c = Math.cos((i / sides) * Math.PI * 2) * r;
      const s = Math.sin((i / sides) * Math.PI * 2) * r;
      return [o[0] + u.x * c + v.x * s, o[1] + u.y * c + v.y * s, o[2] + u.z * c + v.z * s];
    };
    for (let i = 0; i < sides; i++) {
      if (r0 > 0) this.tri(at(from, r0, i), at(from, r0, i + 1), at(to, r1, i + 1), color);
      if (r1 > 0) this.tri(at(from, r0, i), at(to, r1, i + 1), at(to, r1, i), color);
    }
  }

  /** Horizontal ring segment stack: [y, radius, colour] from bottom to top, around the y axis. */
  lathe(profile: readonly (readonly [number, number, THREE.ColorRepresentation])[], sides: number): void {
    for (let i = 0; i + 1 < profile.length; i++) {
      const [y0, r0] = profile[i];
      const [y1, r1, color] = profile[i + 1];
      if (y1 - y0 > 1e-6) this.tube([0, y0, 0], [0, y1, 0], r0, r1, sides, color);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    return g;
  }
}
