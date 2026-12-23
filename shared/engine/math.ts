export const TAU = Math.PI * 2;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
export const dist = (ax: number, az: number, bx: number, bz: number): number => len(ax - bx, az - bz);

/** Signed shortest turn from b to a. */
export function angDiff(a: number, b: number): number {
  let d = (a - b) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
}

/**
 * Random number in [0, 1) hashed from its purpose instead of drawn from one stream.
 * A wrong input guess during client replay then cannot shift unrelated rolls.
 */
export function rnd(seed: number, tick: number, id: number, salt: number): number {
  let h = Math.imul((seed ^ 0x5bd1e995) + tick, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h ^ Math.imul(id + 1, 0x1f123bb5), 0x85ebca77);
  h ^= h >>> 13;
  h = Math.imul(h ^ Math.imul(salt + 1, 0x27220a95), 0xc2b2ae3d);
  h ^= h >>> 16;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Roughly normal, mean 0, deviation 1, bounded to about +-3. */
export function gauss(seed: number, tick: number, id: number, salt: number): number {
  return (rnd(seed, tick, id, salt) + rnd(seed, tick, id, salt + 101) + rnd(seed, tick, id, salt + 202) - 1.5) * 2;
}

/** Distance from point p to segment ab. */
export function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 < 1e-9 ? 0 : clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
  return dist(px, pz, ax + dx * t, az + dz * t);
}
