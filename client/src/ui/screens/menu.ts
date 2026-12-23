import { lantern } from '../art.ts';
import { SERVER_URL } from '../../server.ts';
import { h, s } from '../dom.ts';
import type { Host, Screen, ScreenName } from './shared.ts';

const ITEMS: { to: ScreenName; label: string; note: string; x: number; drop: number; big: boolean }[] = [
  { to: 'ai', label: 'Play vs AI', note: 'Three levels', x: 0.16, drop: 2.2, big: true },
  { to: 'friend', label: 'Play a friend', note: SERVER_URL ? 'Online, by room code' : 'Needs the game server', x: 0.41, drop: 3.6, big: true },
  { to: 'controls', label: 'Controls', note: '', x: 0.645, drop: 1.6, big: false },
  { to: 'settings', label: 'Settings', note: '', x: 0.85, drop: 3, big: false },
];

const ROPE_SAG = 4.4; // rem at the middle of the window
const ropeY = (x: number) => 4 * ROPE_SAG * x * (1 - x);

/** Main menu: four lanterns on a rope. The chosen one lights up. */
export function menuScreen(host: Host): Screen {
  const lanterns = ITEMS.map(({ to, label, note, x, drop, big }, i) =>
    h(
      'div',
      {
        class: `menu-hang ${big ? 'is-big' : 'is-small'}`,
        style: {
          left: `${x * 100}%`,
          top: `${ropeY(x).toFixed(2)}rem`,
          '--drop': `${drop}rem`,
          '--i': String(i),
        },
      },
      h(
        'button',
        {
          type: 'button',
          class: 'menu-lantern',
          'data-first': i === 0,
          'data-hover': true,
          on: { click: () => host.go(to) },
        },
        lantern(200, 190, 44, 8),
        h(
          'span',
          { class: 'menu-text' },
          h('span', { class: 'menu-label' }, label),
          note ? h('span', { class: 'menu-note' }, note) : null,
        ),
      ),
    ),
  );
  const rope = s(
    'svg',
    { class: 'menu-rope', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    s('path', { d: 'M0 0Q50 200 100 0', 'vector-effect': 'non-scaling-stroke' }),
  );
  const el = h(
    'section',
    { class: 'screen menu', 'aria-label': 'Main menu' },
    h('nav', { class: 'menu-line', style: { '--sag': `${ROPE_SAG}rem` } }, rope, ...lanterns),
    h(
      'footer',
      { class: 'menu-foot' },
      h('h1', { class: 'menu-title' }, h('span', {}, 'Lantern'), h('span', {}, 'League')),
      h('p', { class: 'hint' }, h('kbd', {}, 'Arrows'), 'choose', h('kbd', {}, 'Enter'), 'open'),
    ),
  );
  return { el, back: () => undefined };
}
