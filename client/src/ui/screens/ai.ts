import type { Difficulty } from '../../../../shared/types.ts';
import { lantern } from '../art.ts';
import { createClubPicker, TEAM_IDS } from '../clubs.ts';
import { h } from '../dom.ts';
import { loadPicks, savePicks } from '../store.ts';
import { button, choice, screenHead, ticket } from './shared.ts';
import type { Host, Screen } from './shared.ts';

const LEVELS: { value: Difficulty; name: string; plain: string }[] = [
  { value: 0, name: 'Slack Tide', plain: 'Easy' },
  { value: 1, name: 'Fair Wind', plain: 'Normal' },
  { value: 2, name: 'Full Gale', plain: 'Hard' },
];

export function aiScreen(host: Host): Screen {
  const picks = loadPicks(TEAM_IDS);

  const mine = createClubPicker({
    label: 'Your club',
    value: picks.team,
    detail: 'full',
    onPick: (id) => {
      picks.team = id;
      theirs.block(id);
      savePicks(picks);
    },
  });
  const theirs = createClubPicker({
    label: 'Opponent',
    value: picks.opponent,
    detail: 'full',
    onPick: (id) => {
      picks.opponent = id;
      mine.block(id);
      savePicks(picks);
    },
  });

  const level = choice<Difficulty>(
    'Difficulty',
    LEVELS.map(({ value, name, plain }) => ({
      value,
      name: `${plain}: ${name}`,
      content: [
        h('span', { class: 'level-lamps', 'aria-hidden': 'true' }, ...LEVELS.slice(0, value + 1).map(() => lantern(40, 44, 9, 4))),
        h('span', { class: 'level-name' }, name),
        h('span', { class: 'level-plain' }, plain),
      ],
    })),
    picks.difficulty,
    (value) => {
      picks.difficulty = value;
      savePicks(picks);
    },
    'levels',
  );

  const start = button(
    'Kick off',
    () => host.act({ t: 'startAi', team: picks.team, opponent: picks.opponent, difficulty: picks.difficulty }),
    { class: 'btn btn-main btn-tall', first: true },
  );

  /** The club may have been changed on the Play a friend screen. */
  function sync(): void {
    Object.assign(picks, loadPicks(TEAM_IDS));
    mine.set(picks.team);
    theirs.set(picks.opponent);
    mine.block(picks.opponent);
    theirs.block(picks.team);
  }

  const back = () => host.go('menu');
  const el = h(
    'section',
    { class: 'screen', 'aria-label': 'Play vs AI' },
    screenHead('Play vs AI', back),
    ticket([mine.el, h('div', { class: 'versus', 'aria-hidden': 'true' }, 'v'), theirs.el], [level.el, start], 'ticket-ai'),
  );
  return { el, back, shown: sync };
}
