import type { GameState, GoalRecord, MatchConfig, Side, SideStats } from '../../../../shared/types.ts';
import { getTeam } from '../../../../shared/teams.ts';
import type { MatchViewInfo } from '../../contracts.ts';
import { crest } from '../crest.ts';
import { h } from '../dom.ts';
import { goalMinute, passAccuracy, possession } from '../format.ts';
import { button, setWaiting } from './shared.ts';
import type { Host, Screen } from './shared.ts';

export interface ResultScreen extends Screen {
  update(cfg: MatchConfig, state: GameState, info: MatchViewInfo, note: string): void;
  setRematch(enabled: boolean, note: string): void;
}

/** The result can open between two taps of a game key. Presses within this time were meant for the match. */
const SETTLE_MS = 700;

const COUNTS: [keyof SideStats, string][] = [
  ['shots', 'Shots'],
  ['onTarget', 'On target'],
  ['passes', 'Passes'],
];
const MORE_COUNTS: [keyof SideStats, string][] = [
  ['tackles', 'Tackles'],
  ['saves', 'Saves'],
  ['corners', 'Corners'],
  ['offsides', 'Offsides'],
  ['fouls', 'Fouls'],
  ['yellows', 'Yellow cards'],
  ['reds', 'Red cards'],
];

function statRow(label: string, a: number, b: number, unit = ''): HTMLElement {
  const total = a + b;
  const share = total === 0 ? 50 : (a / total) * 100;
  return h(
    'tr',
    {},
    h('td', { class: a > b ? 'is-more' : '' }, `${a}${unit}`),
    h(
      'th',
      { scope: 'row' },
      label,
      h('span', { class: `split ${total === 0 ? 'is-empty' : ''}`, 'aria-hidden': 'true', style: { '--share': `${share}%` } }),
    ),
    h('td', { class: b > a ? 'is-more' : '' }, `${b}${unit}`),
  );
}

/** One line per scorer, with every minute they scored in. */
function scorers(cfg: MatchConfig, goals: GoalRecord[], side: Side): HTMLElement {
  const byPlayer = new Map<string, { name: string; minutes: string[] }>();
  for (const goal of goals) {
    if (goal.side !== side) continue;
    const key = `${goal.player}${goal.own}`;
    const team = getTeam(cfg.teams[goal.player < 11 ? 0 : 1]);
    const name = team.players[goal.player % 11]?.name ?? team.name;
    const entry = byPlayer.get(key) ?? { name: goal.own ? `${name} (own goal)` : name, minutes: [] };
    entry.minutes.push(goalMinute(goal));
    byPlayer.set(key, entry);
  }
  return h(
    'ul',
    { class: 'scorers' },
    ...[...byPlayer.values()].map(({ name, minutes }) =>
      h('li', {}, h('span', { class: 'scorer' }, name), h('span', { class: 'minutes' }, minutes.join(', '))),
    ),
  );
}

function verdict(state: GameState, mySide: Side | -1): string {
  if (state.phase !== 'fulltime') return 'Match over';
  if (mySide === -1) return 'Full-time';
  const diff = state.score[mySide] - state.score[mySide === 0 ? 1 : 0];
  return diff > 0 ? 'You win' : diff < 0 ? 'You lose' : 'A draw';
}

export function resultScreen(host: Host): ResultScreen {
  const heading = h('h1', { class: 'result-verdict' });
  const note = h('p', { class: 'result-note' });
  const board = h('div', { class: 'result-board' });
  const stats = h('tbody', {});
  const tableHead = h('tr', {});
  const waiting = h('p', { class: 'field-note', role: 'status' });
  let openedAt = -Infinity;
  const settled = () => performance.now() - openedAt > SETTLE_MS;

  const rematch = button(
    'Rematch',
    () => host.act({ t: 'rematch' }),
    { class: 'btn btn-main btn-tall', first: true },
  );
  const back = () => {
    if (settled()) host.act({ t: 'quitMatch' });
  };
  const menu = button('Main menu', back, { class: 'btn btn-wide', sound: 'back' });

  const el = h(
    'section',
    { class: 'screen screen-result', 'aria-label': 'Result' },
    h(
      'div',
      { class: 'ticket ticket-result' },
      h(
        'div',
        { class: 'ticket-body' },
        board,
        h('table', { class: 'stats' }, h('thead', {}, tableHead), stats),
      ),
      h('div', { class: 'ticket-stub' }, heading, note, rematch, menu, waiting),
    ),
  );
  el.addEventListener('click', (ev) => {
    if (!settled()) ev.stopPropagation();
  }, true);

  return {
    el,
    back,
    setRematch(enabled, text) {
      setWaiting(rematch, !enabled);
      waiting.textContent = text;
    },
    update(cfg, state, info, text) {
      openedAt = performance.now();
      setWaiting(rematch, false);
      waiting.textContent = '';
      heading.textContent = verdict(state, info.mySide);
      note.textContent = text;
      note.hidden = text === '';
      board.replaceChildren(
        ...([0, 1] as const).map((side) => {
          const team = getTeam(cfg.teams[side]);
          return h(
            'div',
            { class: 'result-team' },
            crest(team),
            h(
              'div',
              { class: 'result-club' },
              h('p', { class: 'club-name' }, team.name),
              info.mySide === side ? h('p', { class: 'you-mark' }, 'You') : null,
            ),
            h('span', { class: 'result-goals' }, String(state.score[side])),
            scorers(cfg, state.goals, side),
          );
        }),
      );
      const [a, b] = state.stats;
      const [homeBall, awayBall] = possession(state.stats);
      const row = ([key, label]: [keyof SideStats, string]) => statRow(label, a[key], b[key]);
      tableHead.replaceChildren(
        h('th', { scope: 'col' }, getTeam(cfg.teams[0]).short),
        h('td', {}),
        h('th', { scope: 'col' }, getTeam(cfg.teams[1]).short),
      );
      stats.replaceChildren(
        statRow('Possession', homeBall, awayBall, '%'),
        ...COUNTS.map(row),
        statRow('Pass accuracy', passAccuracy(a), passAccuracy(b), '%'),
        ...MORE_COUNTS.map(row),
      );
    },
  };
}
