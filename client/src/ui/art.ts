import type { Kit, KitPattern, TeamInfo } from '../../../shared/types.ts';
import { s, uid } from './dom.ts';

/** Right edge of a lantern body at height t (0 top, 1 bottom). The body is a pair of curves. */
function bulge(t: number, inset: number, swell: number): number {
  return inset - 2 * t * (1 - t) * swell;
}

/**
 * Paper lantern: caps, body and ribs, drawn in a w by h box.
 * The lit layer sits on top of the paper so CSS can fade it in.
 */
export function lantern(w: number, h: number, inset: number, ribs: number): SVGSVGElement {
  const cap = Math.min(12, h * 0.09);
  const top = cap;
  const bottom = h - cap;
  const swell = inset * 1.9;
  const mid = (top + bottom) / 2;
  const body =
    `M${inset} ${top}H${w - inset}Q${w - inset + swell} ${mid} ${w - inset} ${bottom}` +
    `H${inset}Q${inset - swell} ${mid} ${inset} ${top}Z`;
  const glow = uid('glow');
  const shade = uid('shade');
  const ribPaths: SVGElement[] = [];
  for (let i = 1; i < ribs; i++) {
    const t = i / ribs;
    const y = top + (bottom - top) * t;
    const x = bulge(t, inset, swell);
    const dip = (bottom - top) * 0.05;
    ribPaths.push(s('path', { d: `M${x} ${y}Q${w / 2} ${y + dip} ${w - x} ${y}` }));
  }
  const capWidth = w - inset * 2 + 8;
  return s(
    'svg',
    { viewBox: `0 0 ${w} ${h}`, class: 'lantern-art', 'aria-hidden': 'true' },
    s(
      'defs',
      {},
      s(
        'radialGradient',
        { id: glow, cx: '50%', cy: '55%', r: '62%' },
        s('stop', { offset: '0', 'stop-color': '#ffe9b4' }),
        s('stop', { offset: '.55', 'stop-color': '#fbc05a' }),
        s('stop', { offset: '1', 'stop-color': '#f09a1c' }),
      ),
      s(
        'linearGradient',
        { id: shade },
        s('stop', { offset: '0', 'stop-color': '#12292f', 'stop-opacity': '.26' }),
        s('stop', { offset: '.22', 'stop-color': '#12292f', 'stop-opacity': '0' }),
        s('stop', { offset: '.78', 'stop-color': '#12292f', 'stop-opacity': '0' }),
        s('stop', { offset: '1', 'stop-color': '#12292f', 'stop-opacity': '.26' }),
      ),
    ),
    s('path', { d: body, class: 'lantern-paper' }),
    s('path', { d: body, class: 'lantern-lit', fill: `url(#${glow})` }),
    s('path', { d: body, fill: `url(#${shade})` }),
    s('g', { class: 'lantern-ribs' }, ...ribPaths),
    s('rect', { x: inset - 4, y: 0, width: capWidth, height: cap, rx: 2, class: 'lantern-cap' }),
    s('rect', { x: inset - 4, y: bottom, width: capWidth, height: cap, rx: 2, class: 'lantern-cap' }),
  );
}

/** Shapes that turn a plain area into one of the kit patterns, inside a w by h box. */
export function patternShapes(pattern: KitPattern, color: string, w: number, h: number): SVGElement[] {
  switch (pattern) {
    case 'plain':
      return [];
    case 'stripes':
      return [0, 1, 2].map((i) =>
        s('rect', { x: w * (0.1 + i * 0.32), y: 0, width: w * 0.16, height: h, fill: color }),
      );
    case 'hoops':
      return [0, 1, 2].map((i) =>
        s('rect', { x: 0, y: h * (0.12 + i * 0.32), width: w, height: h * 0.16, fill: color }),
      );
    case 'sash':
      return [s('path', { d: `M0 0H${w * 0.3}L${w} ${h * 0.72}V${h}H${w * 0.72}L0 ${h * 0.3}Z`, fill: color })];
    case 'halves':
      return [s('rect', { x: w / 2, y: 0, width: w / 2, height: h, fill: color })];
    case 'chevron':
      return [
        s('path', {
          d: `M0 ${h * 0.2}L${w / 2} ${h * 0.52}L${w} ${h * 0.2}V${h * 0.44}L${w / 2} ${h * 0.76}L0 ${h * 0.44}Z`,
          fill: color,
        }),
      ];
  }
}

export function shirt(kit: Kit): SVGSVGElement {
  const clip = uid('shirt');
  const outline = 'M20 6L4 16L11 31L17 28V62H47V28L53 31L60 16L44 6Q32 15 20 6Z';
  const patterned = s('g', { transform: 'translate(17 6)' }, ...patternShapes(kit.pattern, kit.accent, 30, 56));
  return s(
    'svg',
    { viewBox: '0 0 64 68', class: 'shirt', 'aria-hidden': 'true' },
    s('clipPath', { id: clip }, s('path', { d: outline })),
    s('path', { d: outline, fill: kit.shirt }),
    s('g', { 'clip-path': `url(#${clip})` }, patterned),
    s('path', { d: outline, class: 'art-line' }),
  );
}

/** Formation on a small upright pitch, own goal at the bottom. */
export function formationBoard(team: TeamInfo): SVGSVGElement {
  const w = 100;
  const h = 128;
  const dots = team.formation.slots.map(({ x, z }) =>
    s('circle', {
      cx: w / 2 + z * w * 0.42,
      cy: h - 9 - ((x + 1) / 2) * (h - 22),
      r: 5,
      fill: team.kits[0].shirt,
      class: 'art-line',
    }),
  );
  return s(
    'svg',
    { viewBox: `0 0 ${w} ${h}`, class: 'board', 'aria-hidden': 'true' },
    s(
      'g',
      { class: 'board-lines' },
      s('rect', { x: 1.5, y: 1.5, width: w - 3, height: h - 3 }),
      s('path', { d: `M1.5 ${h / 2}H${w - 1.5}M28 1.5V20H72V1.5M28 ${h - 1.5}V${h - 20}H72V${h - 1.5}` }),
      s('circle', { cx: w / 2, cy: h / 2, r: 13 }),
    ),
    ...dots,
  );
}
