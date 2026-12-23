import * as THREE from 'three';
import { BOX_X, BOX_Z, CIRCLE_R, HX, HZ, PEN_X, SIX_X, SIX_Z } from '../../../shared/constants.ts';
import { canvasTexture, makeCanvas, noiseCanvas } from './stadium-canvas.ts';
import { insertAfter, seeded } from './stadium-layout.ts';
import type { Quality } from './stadium-layout.ts';

/* ------------------------------ Tunables ------------------------------ */

/** Half size of the turf plane. The perimeter boards stand just inside its edge. */
export const TURF_HX = 58.5;
export const TURF_HZ = 39;

/** Texture width in pixels. 4096 gives about 4 pixels across a 12 cm line. */
const TEXTURE_WIDTH: Record<Quality, number> = { high: 4096, low: 3072 };

const TURF = '#33704e';
const TURF_RUNOFF = '#1f4c3f';
/** Strength of the darker mowing bands along the pitch and of the faint ones across it. */
const BAND_ALPHA = 0.17;
const CROSS_BAND_ALPHA = 0.04;
/** Twenty bands from goal line to goal line. */
const BAND_WIDTH = HX / 10;
const NOISE_ALPHA = 24;
/** Lantern light that spills over the edge of the turf: colour, strength at the boards, and reach into the pitch. */
const SPILL = '255,170,84';
const SPILL_ALPHA = 0.17;
const SPILL_REACH = 7;
/** Grass blades, drawn over the turf texture so that close views stay sharp. Metres per tile, and contrast. */
const BLADE_TILE = 2.6;
const BLADE_CONTRAST = 0.62;
const WEAR = 'rgba(146,126,74,';
const WEAR_ALPHA = 0.16;

const LINE = '#f1f5ea';
const LINE_W = 0.12;
/** Larger than life, so that it reads as a spot from the stand. */
const SPOT_R = 0.16;
const CORNER_R = 1;

/* ---------------------------------------------------------------------- */

export interface Pitch {
  mesh: THREE.Mesh;
  setQuality(q: Quality): void;
  dispose(): void;
}

/** Draws the turf from above in metres: canvas x is world x, canvas y is world z. */
function drawTurf(width: number): HTMLCanvasElement {
  const scale = width / (TURF_HX * 2);
  const [canvas, ctx] = makeCanvas(width, Math.round(TURF_HZ * 2 * scale));
  ctx.scale(scale, scale);
  ctx.translate(TURF_HX, TURF_HZ);

  ctx.fillStyle = TURF_RUNOFF;
  ctx.fillRect(-TURF_HX, -TURF_HZ, TURF_HX * 2, TURF_HZ * 2);
  ctx.fillStyle = TURF;
  ctx.fillRect(-HX, -HZ, HX * 2, HZ * 2);

  ctx.fillStyle = `rgba(4,30,22,${BAND_ALPHA})`;
  for (let x = -HX; x < HX - 0.01; x += BAND_WIDTH * 2) ctx.fillRect(x, -HZ, BAND_WIDTH, HZ * 2);
  ctx.fillStyle = `rgba(232,240,170,${CROSS_BAND_ALPHA})`;
  const cross = HZ / 6;
  for (let z = -HZ; z < HZ - 0.01; z += cross * 2) ctx.fillRect(-HX, z, HX * 2, cross);

  drawWear(ctx);
  drawNoise(ctx);
  drawSpill(ctx);
  drawLines(ctx);
  return canvas;
}

function drawWear(ctx: CanvasRenderingContext2D): void {
  const patch = (x: number, z: number, rx: number, rz: number, strength: number) => {
    ctx.save();
    ctx.translate(x, z);
    ctx.scale(rx, rz);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `${WEAR}${WEAR_ALPHA * strength})`);
    g.addColorStop(0.5, `${WEAR}${WEAR_ALPHA * strength * 0.5})`);
    g.addColorStop(1, `${WEAR}0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  patch(0, 0, 7, 5, 0.5);
  for (const s of [-1, 1]) {
    patch(s * (HX - 2.4), 0, 3.4, 6.5, 1);
    patch(s * (HX - PEN_X), 0, 2.2, 2.2, 0.8);
  }
}

/** Warm light from the lantern ring. All four sides match, so neither camera side is brighter. */
function drawSpill(ctx: CanvasRenderingContext2D): void {
  const fade = (x0: number, z0: number, x1: number, z1: number) => {
    const g = ctx.createLinearGradient(x0, z0, x1, z1);
    g.addColorStop(0, `rgba(${SPILL},${SPILL_ALPHA})`);
    g.addColorStop(0.35, `rgba(${SPILL},${SPILL_ALPHA * 0.42})`);
    g.addColorStop(0.7, `rgba(${SPILL},${SPILL_ALPHA * 0.1})`);
    g.addColorStop(1, `rgba(${SPILL},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-TURF_HX, -TURF_HZ, TURF_HX * 2, TURF_HZ * 2);
  };
  ctx.save();
  // Light adds up, so this is an addition and not a tint.
  ctx.globalCompositeOperation = 'lighter';
  for (const s of [-1, 1]) {
    fade(0, s * TURF_HZ, 0, s * (HZ - SPILL_REACH));
    fade(s * TURF_HX, 0, s * (HX - SPILL_REACH), 0);
  }
  ctx.restore();
}

/** Short strokes around mid grey. Seen from afar they average out to no change at all. */
function drawBlades(): HTMLCanvasElement {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  const rnd = seeded(58);
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, size, size);
  ctx.lineCap = 'round';
  for (let i = 0; i < 9000; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const lean = (rnd() - 0.5) * 7;
    const long = 5 + rnd() * 11;
    ctx.strokeStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.1 + rnd() * 0.3})` : `rgba(0,0,0,${0.1 + rnd() * 0.3})`;
    ctx.lineWidth = 0.9 + rnd() * 1.3;
    // Strokes that cross an edge come back in on the other side, so the tile has no seam.
    for (const dx of x < 16 ? [0, size] : x > size - 16 ? [0, -size] : [0]) {
      for (const dy of y > size - 24 ? [0, -size] : [0]) {
        ctx.beginPath();
        ctx.moveTo(x + dx, y + dy);
        ctx.lineTo(x + dx + lean, y + dy + long);
        ctx.stroke();
      }
    }
  }
  return canvas;
}

/** Two noise layers at unrelated scales, so the repeat does not show. */
function drawNoise(ctx: CanvasRenderingContext2D): void {
  const layers: [seed: number, metres: number][] = [
    [11, 17],
    [23, 4.3],
  ];
  for (const [seed, metres] of layers) {
    const pattern = ctx.createPattern(noiseCanvas(256, seed, 118, 118, NOISE_ALPHA), 'repeat');
    if (!pattern) continue;
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    // Pattern pixels follow the metre transform, so shrink 256 of them to the tile size.
    const k = metres / 256;
    ctx.scale(k, k);
    ctx.fillStyle = pattern;
    ctx.fillRect(-TURF_HX / k, -TURF_HZ / k, (TURF_HX * 2) / k, (TURF_HZ * 2) / k);
    ctx.restore();
  }
}

/** Lines belong to the areas they bound, so every constant is the outer edge of its line. */
function drawLines(ctx: CanvasRenderingContext2D): void {
  const half = LINE_W / 2;
  ctx.strokeStyle = LINE;
  ctx.fillStyle = LINE;
  ctx.lineWidth = LINE_W;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  ctx.strokeRect(-HX + half, -HZ + half, HX * 2 - LINE_W, HZ * 2 - LINE_W);
  ctx.fillRect(-half, -HZ, LINE_W, HZ * 2);
  const arc = (x: number, z: number, r: number, from: number, to: number) => {
    ctx.beginPath();
    ctx.arc(x, z, r - half, from, to);
    ctx.stroke();
  };
  const spot = (x: number) => {
    ctx.beginPath();
    ctx.arc(x, 0, SPOT_R, 0, Math.PI * 2);
    ctx.fill();
  };
  arc(0, 0, CIRCLE_R, 0, Math.PI * 2);
  spot(0);

  // The penalty arc is the part of its circle that lies outside the box.
  const open = Math.acos((BOX_X - PEN_X) / (CIRCLE_R - half));
  for (const s of [-1, 1]) {
    const area = (depth: number, halfWidth: number) => {
      const inner = HX - depth + half;
      const outer = HX - half;
      ctx.strokeRect(s > 0 ? inner : -outer, -halfWidth + half, outer - inner, halfWidth * 2 - LINE_W);
    };
    area(BOX_X, BOX_Z);
    area(SIX_X, SIX_Z);
    spot(s * (HX - PEN_X));
    const facing = s > 0 ? Math.PI : 0;
    arc(s * (HX - PEN_X), 0, CIRCLE_R, facing - open, facing + open);
    for (const t of [-1, 1]) {
      // Quarter circle that opens from the corner towards the centre of the pitch.
      const mid = Math.atan2(-t, -s);
      arc(s * HX, t * HZ, CORNER_R, mid - Math.PI / 4, mid + Math.PI / 4);
    }
  }
}

export function createPitch(): Pitch {
  const geometry = new THREE.PlaneGeometry(TURF_HX * 2, TURF_HZ * 2);
  geometry.rotateX(-Math.PI / 2);
  let width = TEXTURE_WIDTH.high;
  let texture = canvasTexture(drawTurf(width));
  const material = new THREE.MeshLambertMaterial({ map: texture });
  const blades = canvasTexture(drawBlades(), { repeat: true, color: false });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uBlades = { value: blades };
    shader.vertexShader = insertAfter(shader.vertexShader, '#include <common>', 'varying vec2 vTurf;');
    shader.vertexShader = insertAfter(shader.vertexShader, '#include <begin_vertex>', `vTurf = position.xz / ${BLADE_TILE.toFixed(2)};`);
    shader.fragmentShader = insertAfter(shader.fragmentShader, '#include <common>', 'uniform sampler2D uBlades;\nvarying vec2 vTurf;');
    // The second layer is turned and larger, which hides the repeat.
    shader.fragmentShader = insertAfter(shader.fragmentShader, '#include <map_fragment>', `
      float blade = texture2D(uBlades, vTurf).r + 0.6 * texture2D(uBlades, vTurf.yx * vec2(0.37, -0.37)).r - 0.8032;
      diffuseColor.rgb *= 1.0 + blade * ${BLADE_CONTRAST.toFixed(2)};`);
  };
  material.customProgramCacheKey = () => 'stadium-turf';
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'turf';
  mesh.receiveShadow = true;

  return {
    mesh,
    setQuality(q) {
      if (TEXTURE_WIDTH[q] === width) return;
      width = TEXTURE_WIDTH[q];
      texture.dispose();
      texture = canvasTexture(drawTurf(width));
      material.map = texture;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      blades.dispose();
      texture.dispose();
    },
  };
}
