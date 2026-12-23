import type { PlayerRatings, TeamInfo } from '../../../shared/types.ts';
import { getTeam, TEAMS } from '../../../shared/teams.ts';
import { formationBoard, shirt } from './art.ts';
import { crest } from './crest.ts';
import { h, uid } from './dom.ts';
import { groupLabel } from './screens/shared.ts';

type Skill = Exclude<keyof PlayerRatings, 'keeping'>;

const SKILLS: [Skill, string, string][] = [
  ['pace', 'Pace', 'pace'],
  ['shooting', 'Shooting', 'shooting'],
  ['passing', 'Passing', 'passing'],
  ['dribbling', 'Dribbling', 'dribbling'],
  ['defending', 'Defending', 'defending'],
  ['physical', 'Strength', 'strength'],
];

type Averages = Record<Skill, number>;

function averages(team: TeamInfo): Averages {
  const outfield = team.players.slice(1);
  const mean = (skill: Skill) => outfield.reduce((sum, p) => sum + p.ratings[skill], 0) / outfield.length;
  return Object.fromEntries(SKILLS.map(([skill]) => [skill, mean(skill)])) as Averages;
}

const byTeam = new Map(TEAMS.map((team) => [team.id, averages(team)]));
const league = Object.fromEntries(
  SKILLS.map(([skill]) => [skill, [...byTeam.values()].reduce((sum, a) => sum + a[skill], 0) / byTeam.size]),
) as Averages;

export const TEAM_IDS: string[] = TEAMS.map((team) => team.id);

/** Best and worst areas compared with the other clubs, not in absolute numbers. */
function styleLine(team: TeamInfo): string {
  const own = byTeam.get(team.id) ?? averages(team);
  const ranked = SKILLS.map(([skill, , word]) => ({ word, edge: own[skill] - league[skill] })).sort(
    (a, b) => b.edge - a.edge,
  );
  return `Best at ${ranked[0].word} and ${ranked[1].word}. Weakest at ${ranked[ranked.length - 1].word}.`;
}

function ratingBars(team: TeamInfo): HTMLElement {
  const own = byTeam.get(team.id) ?? averages(team);
  // Team averages sit in a narrow band, so the bar starts at 50 to make differences visible.
  const share = (v: number) => `${Math.max(4, Math.min(100, ((v - 50) / 45) * 100))}%`;
  return h(
    'dl',
    { class: 'bars' },
    ...SKILLS.map(([skill, label]) =>
      h(
        'div',
        { class: 'bar-row' },
        h('dt', {}, label),
        h(
          'dd',
          {},
          h(
            'span',
            { class: 'bar', 'aria-hidden': 'true' },
            h('span', { class: 'bar-fill', style: { width: share(own[skill]) } }),
            h('span', { class: 'bar-mean', style: { left: share(league[skill]) } }),
          ),
          h('span', { class: 'bar-value' }, String(Math.round(own[skill]))),
        ),
      ),
    ),
  );
}

export interface ClubPicker {
  el: HTMLElement;
  value(): string;
  /** Show a club without reporting it as a choice. */
  set(id: string): void;
  /** A club that cannot be chosen, such as the one on the other side of an AI match. */
  block(id: string | null): void;
  setDisabled(disabled: boolean): void;
}

export interface ClubPickerOptions {
  label: string;
  value: string;
  /** Full adds ratings and formation. */
  detail: 'full' | 'brief';
  first?: boolean;
  onPick(id: string): void;
}

export function createClubPicker(options: ClubPickerOptions): ClubPicker {
  let current = options.value;
  /** Club on the card. */
  let shown = '';
  let blocked: string | null = null;
  let disabled = false;
  const labelId = uid('club');

  const buttons = TEAMS.map((team) =>
    h(
      'button',
      {
        type: 'button',
        class: 'club-tab',
        role: 'radio',
        'aria-label': team.name,
        title: team.name,
        on: {
          click: () => {
            if (team.id === current) return;
            set(team.id);
            options.onPick(team.id);
          },
        },
      },
      crest(team),
    ),
  );
  const card = h('div', { class: 'club-card' });
  const rail = h(
    'div',
    {
      class: 'club-rail',
      role: 'radiogroup',
      'aria-labelledby': labelId,
      on: {
        // The card follows the focus, so clubs can be compared before one is chosen.
        focusin: (ev) => showCard(TEAMS[buttons.indexOf(ev.target as HTMLButtonElement)].id),
        focusout: () => showCard(current),
      },
    },
    ...buttons,
  );
  const el = h(
    'section',
    { class: `club has-choice club-${options.detail}` },
    groupLabel(labelId, options.label),
    rail,
    card,
  );

  function refreshTabs(): void {
    TEAMS.forEach((team, i) => {
      const checked = team.id === current;
      const button = buttons[i];
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
      button.disabled = disabled || (team.id === blocked && !checked);
      button.toggleAttribute('data-first', Boolean(options.first) && checked);
    });
  }

  function showCard(id: string): void {
    if (id === shown) return;
    shown = id;
    const team = getTeam(id);
    const heading = h(
      'div',
      { class: 'club-id' },
      crest(team),
      h('div', {}, h('p', { class: 'club-name' }, team.name), h('p', { class: 'club-tagline' }, team.tagline)),
    );
    if (options.detail === 'brief') {
      card.replaceChildren(heading, h('p', { class: 'club-style' }, styleLine(team)));
      return;
    }
    card.replaceChildren(
      heading,
      h('p', { class: 'club-style' }, styleLine(team)),
      h(
        'div',
        { class: 'club-facts' },
        ratingBars(team),
        h(
          'div',
          { class: 'club-shape' },
          formationBoard(team),
          h('p', { class: 'formation' }, team.formation.name),
        ),
        h(
          'div',
          { class: 'club-kits' },
          ...team.kits.map((kit, i) => h('p', { class: 'club-kit' }, shirt(kit), i === 0 ? 'Home kit' : 'Second kit')),
        ),
      ),
    );
  }

  function set(id: string): void {
    if (id === current) return;
    current = id;
    refreshTabs();
    showCard(id);
  }

  refreshTabs();
  showCard(current);
  return {
    el,
    value: () => current,
    set,
    block(id) {
      blocked = id;
      refreshTabs();
    },
    setDisabled(value) {
      if (value === disabled) return;
      disabled = value;
      refreshTabs();
    },
  };
}
