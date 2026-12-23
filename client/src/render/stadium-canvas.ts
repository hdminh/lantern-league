import * as THREE from 'three';
import { seeded } from './stadium-layout.ts';

export function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  return [canvas, ctx];
}

/**
 * Tileable grey value noise around `mid` (0..255), several octaves. `alpha` sets the opacity, so the result can be
 * laid over other art.
 */
export function noiseCanvas(size: number, seed: number, mid: number, spread: number, alpha = 255): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size, size);
  const rnd = seeded(seed);
  const sum = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let cells = 8; cells <= size; cells *= 2) {
    const grid = Float32Array.from({ length: cells * cells }, () => rnd() * 2 - 1);
    const step = cells / size;
    for (let y = 0; y < size; y++) {
      const gy = Math.floor(y * step);
      const fy = y * step - gy;
      const row0 = gy * cells;
      const row1 = ((gy + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const gx = Math.floor(x * step);
        const fx = x * step - gx;
        const gx1 = (gx + 1) % cells;
        const top = grid[row0 + gx] * (1 - fx) + grid[row0 + gx1] * fx;
        const bottom = grid[row1 + gx] * (1 - fx) + grid[row1 + gx1] * fx;
        sum[y * size + x] += (top * (1 - fy) + bottom * fy) * amp;
      }
    }
    total += amp;
    amp *= 0.72;
  }
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < sum.length; i++) {
    const v = mid + (sum[i] / total) * spread * 2;
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = alpha;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function canvasTexture(canvas: HTMLCanvasElement, opts: { repeat?: boolean; color?: boolean } = {}): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = opts.color === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  // The renderer lowers this to what the GPU supports.
  t.anisotropy = 16;
  return t;
}

/** Soft round glow, white in the middle. */
export function glowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.34)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.07)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return canvasTexture(canvas);
}
