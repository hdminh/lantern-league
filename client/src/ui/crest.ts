import type { TeamInfo } from '../../../shared/types.ts';
import { patternShapes } from './art.ts';
import { s, uid } from './dom.ts';

/** Outlines in a 100 by 100 box. */
const SHAPES = [
  'M50 4L93 50L50 96L7 50Z', // kite
  'M50 4A46 46 0 1 1 49.9 4Z', // roundel
  'M12 8H88V52Q88 80 50 96Q12 80 12 52Z', // shield
  'M28 6H72Q108 50 72 94H28Q-8 50 28 6Z', // lantern
  'M12 94V46Q12 6 50 6Q88 6 88 46V94Z', // arch
  'M24 8H76L94 26V74L76 92H24L6 74V26Z', // plate
  'M28 6H72L96 50L72 94H28L4 50Z', // hexagon
  'M50 3Q92 52 84 72Q74 97 50 97Q26 97 16 72Q8 52 50 3Z', // drop
];

type Emblem = (ink: string) => SVGElement[];

const line = (d: string, color: string, width = 6) =>
  s('path', { d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
const solid = (d: string, color: string) => s('path', { d, fill: color });

/** Simple motifs, centred on 50,50 and about 50 wide. The key is a word looked for in the club name. */
const EMBLEMS: [string, Emblem][] = [
  ['kite', (c) => [solid('M50 22L68 44L50 66L32 44Z', c), line('M50 66Q42 72 50 77Q58 82 50 88', c, 4)]],
  [
    'rain',
    (c) => [
      solid('M24 48Q26 26 50 26Q74 26 76 48Q67 42 58 48Q50 42 42 48Q33 42 24 48Z', c),
      line('M50 46V68Q50 76 42 74', c, 5),
    ],
  ],
  ['wind', (c) => [solid('M47 22V62H24Q42 46 47 22Z', c), solid('M53 30Q70 46 74 62H53Z', c), solid('M22 68H78L68 80H32Z', c)]],
  [
    'kiln',
    (c) => [solid('M52 20Q74 42 70 60Q66 78 50 78Q32 78 30 60Q30 48 40 40Q40 50 47 52Q56 40 52 20Z', c)],
  ],
  [
    'mangrove',
    (c) => [
      solid('M26 42Q28 22 50 22Q72 22 74 42Q62 50 50 46Q38 50 26 42Z', c),
      line('M50 46V58M50 56Q34 58 30 78M50 56Q66 58 70 78M50 56Q44 66 44 78M50 56Q56 66 56 78', c, 5),
    ],
  ],
  [
    'tram',
    (c) => [
      line('M38 22H62M50 22V31', c, 4),
      s('path', {
        d: 'M34 31H66Q72 31 72 38V68H28V38Q28 31 34 31ZM35 39V52H47V39ZM53 39V52H65V39Z',
        fill: c,
        'fill-rule': 'evenodd',
      }),
      s('circle', { cx: 38, cy: 74, r: 5, fill: c }),
      s('circle', { cx: 62, cy: 74, r: 5, fill: c }),
    ],
  ],
  ['quarry', (c) => [solid('M26 28H66L76 38V46H26Z', c), solid('M43 46H54V80H43Z', c)]],
  [
    'glass',
    (c) => [
      line('M26 38Q34 28 42 38T58 38T74 38', c),
      line('M26 53Q34 43 42 53T58 53T74 53', c),
      line('M34 68Q42 58 50 68T66 68', c),
    ],
  ],
];

function hash(text: string): number {
  let n = 7;
  for (const ch of text) n = (n * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return n;
}

/** Club crest from the club's own colours, kit pattern and name. The same club always gets the same crest. */
export function crest(team: TeamInfo): SVGSVGElement {
  const [main, second] = team.colors;
  const name = team.name.toLowerCase();
  const named = EMBLEMS.findIndex(([word]) => name.includes(word));
  const pick = named === -1 ? hash(team.id) % EMBLEMS.length : named;
  const outline = SHAPES[named === -1 ? hash(team.short) % SHAPES.length : named];
  const clip = uid('crest');
  const pattern = team.kits[0].pattern === 'plain' ? 'halves' : team.kits[0].pattern;
  return s(
    'svg',
    { viewBox: '0 0 100 100', class: 'crest', 'aria-hidden': 'true' },
    s('clipPath', { id: clip }, s('path', { d: outline })),
    s('path', { d: outline, fill: main }),
    s('g', { 'clip-path': `url(#${clip})`, opacity: 0.2 }, ...patternShapes(pattern, second, 100, 100)),
    s('path', { d: outline, class: 'crest-rim', fill: 'none', stroke: second }),
    s('path', { d: outline, class: 'crest-line' }),
    ...EMBLEMS[pick][1](second),
  );
}
