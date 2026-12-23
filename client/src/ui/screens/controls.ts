import { h } from '../dom.ts';
import { COMBOS, CONTROLS, SKILLS } from '../controls-data.ts';
import { choice, screenHead, ticket } from './shared.ts';
import type { Screen } from './shared.ts';

type View = 'with' | 'without' | 'skills' | 'table';

interface DrawnKey {
  code: string;
  cap: string;
  /** Width in key units. */
  units: number;
  /** Row in the controls table, or labels for keys that only appear in combos. */
  row?: string;
  labels?: [string, string];
}

const LETTER_ROWS: DrawnKey[][] = [
  [
    { code: 'Tab', cap: '', units: 1.45 },
    { code: 'KeyQ', cap: 'Q', units: 1, row: 'Q' },
    { code: 'KeyW', cap: 'W', units: 1, row: 'W' },
    { code: 'KeyE', cap: 'E', units: 1, row: 'E' },
    { code: 'KeyR', cap: '', units: 0.6 },
  ],
  [
    { code: 'CapsLock', cap: '', units: 1.7 },
    { code: 'KeyA', cap: 'A', units: 1, row: 'A' },
    { code: 'KeyS', cap: 'S', units: 1, row: 'S' },
    { code: 'KeyD', cap: 'D', units: 1, row: 'D' },
    { code: 'KeyF', cap: '', units: 0.35 },
  ],
  [
    { code: 'ShiftLeft', cap: 'Shift', units: 2.05, row: 'Shift + arrows' },
    { code: 'KeyZ', cap: 'Z', units: 1, labels: ['Modifier', ''] },
    { code: 'KeyX', cap: '', units: 1 },
    { code: 'KeyC', cap: 'C', units: 1, row: 'C' },
  ],
  [
    { code: 'ControlLeft', cap: '', units: 1.45 },
    { code: 'Space', cap: 'Space', units: 3.6, row: 'Space' },
  ],
];

const ARROWS = [
  { code: 'ArrowUp', cap: '↑' },
  { code: 'ArrowLeft', cap: '←' },
  { code: 'ArrowDown', cap: '↓' },
  { code: 'ArrowRight', cap: '→' },
];

const NOTES: Record<'with' | 'without' | 'skills', string[]> = {
  with: [
    'Kicks charge while you hold the key and leave when you let go.',
    'When you pass, control jumps to the receiver.',
    'Press an arrow as the ball arrives to take it there.',
  ],
  without: [
    'S picks the best-placed defender. A marker shows who comes next.',
    'Auto-switch covers loose balls and lost possession. You can turn it off in Settings.',
  ],
  skills: [
    'Directions count from where your player faces.',
    'For sideways and back, swap the old arrow for Shift and the new one at once.',
    'Hold Z or Q first.',
  ],
};

/** The last cell of a short row fills the columns that are left. */
function controlsTable(head: string[], rows: string[][]): HTMLElement {
  return h(
    'table',
    { class: 'controls-table' },
    h('thead', {}, h('tr', {}, ...head.map((t) => h('th', { scope: 'col' }, t)))),
    h(
      'tbody',
      {},
      ...rows.map(([key, ...cells]) =>
        h(
          'tr',
          {},
          h('th', { scope: 'row' }, h('kbd', {}, key)),
          ...cells.map((t, i) => h('td', { colspan: i === cells.length - 1 && head.length - 1 - i }, t)),
        ),
      ),
    ),
  );
}

export function controlsScreen(onBack: () => void): Screen {
  let view: View = 'with';
  let visible = false;
  const drawn = new Map<string, HTMLElement>();
  const labels: { node: HTMLElement; key: HTMLElement; text: [string, string] }[] = [];

  function drawKey({ code, cap, units, row, labels: own }: DrawnKey): HTMLElement {
    const entry = CONTROLS.find((c) => c.key === row);
    const text: [string, string] = entry ? [entry.withBall, entry.without] : (own ?? ['', '']);
    const label = h('span', { class: 'key-label' });
    const key = h('div', { class: 'key', style: { '--units': String(units) } }, h('span', { class: 'key-cap' }, cap), label);
    drawn.set(code, key);
    if (code === 'ShiftLeft') drawn.set('ShiftRight', key);
    labels.push({ node: label, key, text });
    return key;
  }

  const arrows = h(
    'div',
    { class: 'arrow-keys' },
    ...ARROWS.map(({ code, cap }) => {
      const key = h('div', { class: `key is-used key-${code}` }, h('span', { class: 'key-cap' }, cap));
      drawn.set(code, key);
      return key;
    }),
    h('p', { class: 'arrow-label' }, 'Move'),
  );
  const keyboard = h(
    'div',
    { class: 'keyboard' },
    h('div', { class: 'letter-keys' }, ...LETTER_ROWS.map((row) => h('div', { class: 'key-row' }, ...row.map(drawKey)))),
    arrows,
  );

  const table = controlsTable(
    ['Key', 'With the ball', 'Without the ball'],
    CONTROLS.map(({ key, withBall, without }) => [key, withBall, without]),
  );
  const skills = controlsTable(
    ['Keys', 'Standing or slow', 'Running'],
    SKILLS.map(({ keys, move, running }) => (running ? [keys, move, running] : [keys, move])),
  );

  const notes = h('div', { class: 'control-notes' });
  const combos = h(
    'div',
    { class: 'combos' },
    h('h2', { class: 'label' }, 'Combos with the ball'),
    ...COMBOS.map(({ keys, label }) =>
      h('p', { class: 'combo' }, h('kbd', {}, keys[0]), '+', h('kbd', {}, keys[1]), h('span', {}, label)),
    ),
  );

  function refresh(): void {
    keyboard.hidden = view === 'table' || view === 'skills';
    table.hidden = view !== 'table';
    skills.hidden = view !== 'skills';
    const column = view === 'without' ? 1 : 0;
    for (const { node, key, text } of labels) {
      node.textContent = text[column];
      key.classList.toggle('is-used', text[column] !== '');
    }
    notes.replaceChildren(...NOTES[view === 'table' ? 'with' : view].map((t) => h('p', {}, t)));
  }

  const tabs = choice<View>(
    'Show',
    [
      { value: 'with', content: ['With the ball'] },
      { value: 'without', content: ['Without the ball'] },
      { value: 'skills', content: ['Skill moves'] },
      { value: 'table', content: ['Full table'] },
    ],
    view,
    (value) => {
      view = value;
      refresh();
    },
  );

  // The drawing lights up as real keys go down, so players can find them by feel.
  const releaseAll = () => {
    for (const key of drawn.values()) key.classList.remove('is-down');
  };
  const press = (down: boolean) => (ev: KeyboardEvent) => {
    if (visible) drawn.get(ev.code)?.classList.toggle('is-down', down);
  };
  window.addEventListener('keydown', press(true));
  window.addEventListener('keyup', press(false));
  // Another window gets the key-up then.
  window.addEventListener('blur', releaseAll);

  refresh();
  const el = h(
    'section',
    { class: 'screen', 'aria-label': 'Controls' },
    screenHead('Controls', onBack),
    ticket(
      [tabs.el, keyboard, skills, table],
      [
        combos,
        notes,
        h('p', { class: 'field-note' }, 'Letters show key positions on a US keyboard.'),
        h('p', { class: 'control-esc' }, h('kbd', {}, 'Esc'), 'Pause'),
      ],
      'ticket-controls',
    ),
  );
  return {
    el,
    back: onBack,
    shown: () => {
      visible = true;
    },
    hidden: () => {
      visible = false;
      releaseAll();
    },
  };
}
