import type { GameState, MatchConfig, Side } from '../../../shared/types.ts';
import { BOX_X, BOX_Z, CIRCLE_R, HX, HZ, SIX_X, SIX_Z } from '../../../shared/constants.ts';
import { getTeam } from '../../../shared/teams.ts';
import { h } from './dom.ts';

const INK = '#12292f';
const AMBER = '#f5a623';
const WIDTH = 240; // CSS pixels at the base size; the element scales with rem
const HEIGHT = 166;
const PAD = 12;

export interface Radar {
  el: HTMLElement;
  setMatch(cfg: MatchConfig): void;
  draw(state: GameState, mySide: Side | -1, flip: boolean): void;
}

/** Harbour-chart radar: a printed pitch with round markers for side 0 and diamonds for side 1. */
export function createRadar(): Radar {
  const canvas = h('canvas', { class: 'radar-canvas', 'aria-hidden': 'true' });
  const ratio = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
  canvas.width = WIDTH * ratio;
  canvas.height = HEIGHT * ratio;
  const ctx = canvas.getContext('2d');
  const chart = drawChart(ratio);
  const el = h('div', { class: 'radar' }, canvas);
  const colors: [string, string] = ['#fff', '#000'];
  let lastTick = -1;
  let lastFlip = false;

  const sx = (x: number) => PAD + ((x + HX) / (HX * 2)) * (WIDTH - PAD * 2);
  const sy = (z: number) => PAD + ((z + HZ) / (HZ * 2)) * (HEIGHT - PAD * 2);

  function setMatch(cfg: MatchConfig): void {
    for (const side of [0, 1] as const) colors[side] = getTeam(cfg.teams[side]).kits[cfg.kits[side]].shirt;
    lastTick = -1;
  }

  function draw(state: GameState, mySide: Side | -1, flip: boolean): void {
    if (!ctx || (state.tick === lastTick && flip === lastFlip)) return;
    lastTick = state.tick;
    lastFlip = flip;
    // The flipped camera sits on the other touchline, so both axes turn round.
    const m = flip ? -1 : 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    ctx.drawImage(chart, 0, 0, WIDTH, HEIGHT);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = INK;

    const active = mySide === -1 ? -1 : state.sides[mySide].active;
    for (const p of state.players) {
      if (p.off) continue;
      const x = sx(p.x * m);
      const y = sy(p.z * m);
      if (p.id === active) ring(ctx, x, y);
      ctx.beginPath();
      if (p.side === 0) {
        ctx.arc(x, y, 4.1, 0, Math.PI * 2);
      } else {
        ctx.moveTo(x, y - 5.2);
        ctx.lineTo(x + 5.2, y);
        ctx.lineTo(x, y + 5.2);
        ctx.lineTo(x - 5.2, y);
        ctx.closePath();
      }
      ctx.fillStyle = colors[p.side];
      ctx.fill();
      ctx.stroke();
    }

    const bx = sx(state.ball.x * m);
    const by = sy(state.ball.z * m);
    ctx.beginPath();
    ctx.arc(bx, by, 3.3, 0, Math.PI * 2);
    ctx.fillStyle = AMBER;
    ctx.lineWidth = 1.8;
    ctx.fill();
    ctx.stroke();
  }

  return { el, setMatch, draw };
}

/** Marks the active player without hiding the shirt colour. */
function ring(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 9, 0, Math.PI * 2);
  ctx.lineWidth = 5;
  ctx.stroke();
  ctx.strokeStyle = AMBER;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  ctx.restore();
}

/** The static part, drawn once. */
function drawChart(ratio: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * ratio;
  canvas.height = HEIGHT * ratio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.scale(ratio, ratio);
  const kx = (WIDTH - PAD * 2) / (HX * 2);
  const ky = (HEIGHT - PAD * 2) / (HZ * 2);
  const w = WIDTH - PAD * 2;
  const hgt = HEIGHT - PAD * 2;

  ctx.fillStyle = 'rgba(94, 142, 128, .34)';
  ctx.fillRect(PAD, PAD, w, hgt);
  ctx.strokeStyle = 'rgba(18, 41, 47, .62)';
  ctx.lineWidth = 1.1;
  ctx.strokeRect(PAD, PAD, w, hgt);
  ctx.beginPath();
  ctx.moveTo(WIDTH / 2, PAD);
  ctx.lineTo(WIDTH / 2, HEIGHT - PAD);
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(WIDTH / 2, HEIGHT / 2, CIRCLE_R * kx, CIRCLE_R * ky, 0, 0, Math.PI * 2);
  ctx.stroke();
  for (const [depth, half] of [[BOX_X, BOX_Z], [SIX_X, SIX_Z]]) {
    const y = HEIGHT / 2 - half * ky;
    ctx.strokeRect(PAD, y, depth * kx, half * 2 * ky);
    ctx.strokeRect(WIDTH - PAD - depth * kx, y, depth * kx, half * 2 * ky);
  }

  // Scale ticks along the border, as on a sea chart.
  ctx.fillStyle = INK;
  for (let i = 0; i < 12; i += 2) {
    ctx.fillRect(PAD + (w / 12) * i, 4, w / 12, 2.4);
    ctx.fillRect(PAD + (w / 12) * (i + 1), HEIGHT - 6.4, w / 12, 2.4);
  }
  return canvas;
}
