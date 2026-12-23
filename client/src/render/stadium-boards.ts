import * as THREE from 'three';
import { canvasTexture, makeCanvas } from './stadium-canvas.ts';
import { GROUND_Y, seeded } from './stadium-layout.ts';
import type { V3 } from './stadium-layout.ts';
import type { Mesher } from './stadium-mesher.ts';

/* ------------------------------ Tunables ------------------------------ */

const BOARD_Z = 38.1;
const BOARD_X = 57.6;
const PANEL_W = 7.2;
const PANEL_H = 0.9;
const LONG_PANELS = 16;
const END_PANELS = 10;
/** The top edge leans back by this much. */
const LEAN = 0.16;
const BACK_COLOR = '#2a3a3d';
/** Part of the art that shines by itself, so the boards stay legible at dusk. */
const SELF_LIT = 0.22;

const INK = '#12323c';
const TEAL = '#2f6f74';
const CREAM = '#efe2c2';
const AMBER = '#e9a23f';
const RUST = '#a9492f';

/** Order of the panels around the pitch, as rows of the art sheet. */
const ORDER = [0, 1, 3, 0, 4, 2, 0, 5];

/* ---------------------------------------------------------------------- */

const ART_W = 1024;
const ART_H = 128;

type Art = (ctx: CanvasRenderingContext2D) => void;

function lanternShape(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, paper: string, cap: string): void {
  ctx.fillStyle = paper;
  ctx.beginPath();
  ctx.ellipse(x, y, r, r * 1.05, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = cap;
  ctx.fillRect(x - r * 0.45, y - r * 1.25, r * 0.9, r * 0.28);
  ctx.fillRect(x - r * 0.45, y + r * 0.97, r * 0.9, r * 0.28);
  ctx.strokeStyle = cap;
  ctx.lineWidth = r * 0.06;
  for (const k of [0.35, 0.75]) {
    ctx.beginPath();
    ctx.ellipse(x, y, r * k, r * 1.03, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

const ART: Art[] = [
  // The only words in the ground: the name of the game.
  (ctx) => {
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, ART_W, ART_H);
    ctx.fillStyle = CREAM;
    ctx.font = '700 84px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Lantern League', ART_W / 2, ART_H / 2 + 5, 700);
    for (const x of [80, 944]) lanternShape(ctx, x, ART_H / 2, 38, AMBER, CREAM);
  },
  // Long swells.
  (ctx) => {
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 0, ART_W, ART_H);
    [TEAL, '#235a62', INK].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, ART_H);
      for (let x = 0; x <= ART_W; x += 8) {
        ctx.lineTo(x, 34 + i * 30 + 13 * Math.sin((x / ART_W) * Math.PI * 2 * (6 - i) + i * 1.9));
      }
      ctx.lineTo(ART_W, ART_H);
      ctx.fill();
    });
  },
  // Twisted mooring rope.
  (ctx) => {
    ctx.fillStyle = RUST;
    ctx.fillRect(0, 0, ART_W, ART_H);
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 34, ART_W, 60);
    ctx.strokeStyle = '#8c6a44';
    ctx.lineWidth = 7;
    for (let x = -32; x < ART_W + 32; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 94);
      ctx.bezierCurveTo(x + 10, 70, x + 34, 58, x + 44, 34);
      ctx.stroke();
    }
  },
  // Bunting.
  (ctx) => {
    ctx.fillStyle = TEAL;
    ctx.fillRect(0, 0, ART_W, ART_H);
    const colors = [CREAM, AMBER, RUST, INK];
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath();
      ctx.moveTo(i * 64 + 5, 14);
      ctx.lineTo(i * 64 + 59, 14);
      ctx.lineTo(i * 64 + 32, 112);
      ctx.fill();
    }
  },
  // A shoal, all swimming one way except for one fish.
  (ctx) => {
    ctx.fillStyle = AMBER;
    ctx.fillRect(0, 0, ART_W, ART_H);
    const rnd = seeded(9);
    for (let i = 0; i < 24; i++) {
      const x = 34 + (i % 12) * 86 + (i >= 12 ? 40 : 0);
      const y = (i < 12 ? 38 : 90) + (rnd() - 0.5) * 14;
      const dir = i === 17 ? -1 : 1;
      ctx.fillStyle = i === 17 ? RUST : INK;
      ctx.beginPath();
      ctx.ellipse(x, y, 24, 10, 0, 0, Math.PI * 2);
      ctx.moveTo(x - dir * 18, y);
      ctx.lineTo(x - dir * 36, y - 11);
      ctx.lineTo(x - dir * 36, y + 11);
      ctx.fill();
    }
  },
  // Lanterns on a cord.
  (ctx) => {
    ctx.fillStyle = '#3d2a3d';
    ctx.fillRect(0, 0, ART_W, ART_H);
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 14, ART_W, 4);
    for (let i = 0; i < 12; i++) lanternShape(ctx, 43 + i * 85.3, 68, 32, i % 3 === 1 ? '#e8733f' : AMBER, CREAM);
  },
];

function drawSheet(): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(ART_W, ART_H * ART.length);
  ART.forEach((draw, row) => {
    ctx.save();
    ctx.translate(0, row * ART_H);
    ctx.beginPath();
    ctx.rect(0, 0, ART_W, ART_H);
    ctx.clip();
    draw(ctx);
    ctx.restore();
  });
  return canvas;
}

export interface Boards {
  mesh: THREE.Mesh;
  dispose(): void;
}

/** Printed fronts go into their own mesh. Plain backs go into the shared scenery mesh. */
export function createBoards(scenery: Mesher): Boards {
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  let shown = 0;
  const up = new THREE.Vector3(0, 1, 0);

  /** A run of panels whose fronts face `front`, centred on `centre`. */
  const run = (centre: V3, front: THREE.Vector3, panels: number) => {
    // Someone on the pitch looks along -front, so this is their right-hand side.
    const right = new THREE.Vector3().crossVectors(up, front);
    const c = new THREE.Vector3(...centre);
    const normal = new THREE.Vector3().copy(front).multiplyScalar(PANEL_H).addScaledVector(up, LEAN).normalize();
    const at = (along: number, y: number, back: number): V3 => {
      const p = c.clone().addScaledVector(right, along).addScaledVector(front, -back);
      return [p.x, GROUND_Y + 0.14 + y, p.z];
    };
    for (let i = 0; i < panels; i++) {
      const a = (i - panels / 2) * PANEL_W + 0.03;
      const b = a + PANEL_W - 0.06;
      const row = ORDER[shown++ % ORDER.length];
      // Half a pixel row is left out at each side, so that neighbours on the sheet do not bleed in.
      const v1 = 1 - (row * ART_H + 1.5) / (ART_H * ART.length);
      const v0 = 1 - ((row + 1) * ART_H - 1.5) / (ART_H * ART.length);
      const base = pos.length / 3;
      pos.push(...at(a, 0, 0), ...at(b, 0, 0), ...at(b, PANEL_H, LEAN), ...at(a, PANEL_H, LEAN));
      for (let k = 0; k < 4; k++) nrm.push(normal.x, normal.y, normal.z);
      uvs.push(0, v0, 1, v0, 1, v1, 0, v1);
      index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      scenery.quad(at(b, -0.14, LEAN + 0.12), at(a, -0.14, LEAN + 0.12), at(a, PANEL_H, LEAN + 0.05), at(b, PANEL_H, LEAN + 0.05), BACK_COLOR);
      scenery.quad(at(a, PANEL_H, LEAN), at(b, PANEL_H, LEAN), at(b, PANEL_H, LEAN + 0.05), at(a, PANEL_H, LEAN + 0.05), BACK_COLOR);
    }
  };
  run([0, 0, -BOARD_Z], new THREE.Vector3(0, 0, 1), LONG_PANELS);
  run([0, 0, BOARD_Z], new THREE.Vector3(0, 0, -1), LONG_PANELS);
  run([-BOARD_X, 0, 0], new THREE.Vector3(1, 0, 0), END_PANELS);
  run([BOARD_X, 0, 0], new THREE.Vector3(-1, 0, 0), END_PANELS);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const map = canvasTexture(drawSheet());
  const material = new THREE.MeshLambertMaterial({ map, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: SELF_LIT });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'perimeter boards';
  return {
    mesh,
    dispose() {
      geometry.dispose();
      material.dispose();
      map.dispose();
    },
  };
}
