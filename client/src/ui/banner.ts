import type { GameState, MatchConfig, MatchEvent, Side } from '../../../shared/types.ts';
import { getTeam } from '../../../shared/teams.ts';
import { lantern } from './art.ts';
import { h, restartAnimation } from './dom.ts';
import { goalMinute } from './format.ts';

export interface Banner {
  el: HTMLElement;
  onEvent(ev: MatchEvent, cfg: MatchConfig, state: GameState | null): void;
  clear(): void;
}

/** Event ids are tick * 32 + index, so events of one foul share the tick. */
const tickOf = (ev: MatchEvent): number => Math.floor(ev.id / 32);

const HOLD_MS = { goal: 3600, card: 2600, period: 3400, note: 1900 } as const;

/** Event banners. A goal hangs four lit lanterns; everything else drops in as a small ticket. */
export function createBanner(): Banner {
  const letters = h(
    'div',
    { class: 'goal-row', 'aria-hidden': 'true' },
    ...[...'GOAL'].map((letter, i) =>
      h(
        'div',
        { class: 'goal-lantern', style: { '--i': String(i) } },
        lantern(120, 128, 26, 6),
        h('span', { class: 'goal-letter' }, letter),
      ),
    ),
  );
  const chip = h('span', { class: 'banner-chip' });
  const title = h('span', { class: 'banner-title' });
  const detail = h('span', { class: 'banner-detail' });
  const ticket = h('div', { class: 'banner-ticket' }, chip, h('div', { class: 'banner-text' }, title, detail));
  const el = h('div', { class: 'banner', role: 'status', hidden: true }, letters, ticket);
  let timer = 0;
  let goalUntil = 0;
  /** The last card, until its banner goes. A penalty for the same foul joins it. */
  let card: { tick: number; heading: string; text: string; tone: string } | null = null;

  function show(kind: keyof typeof HOLD_MS, heading: string, text: string, tone = ''): void {
    const now = performance.now();
    // A whistle right after a goal must not cut the celebration short.
    if (kind === 'note' && now < goalUntil) return;
    goalUntil = kind === 'goal' ? now + HOLD_MS.goal : 0;
    title.textContent = heading;
    detail.textContent = text;
    el.dataset.kind = kind;
    el.dataset.tone = tone;
    el.hidden = false;
    restartAnimation(el, 'is-in');
    window.clearTimeout(timer);
    timer = window.setTimeout(clear, HOLD_MS[kind]);
  }

  function clear(): void {
    window.clearTimeout(timer);
    goalUntil = 0;
    card = null;
    el.hidden = true;
    el.classList.remove('is-in');
  }

  function showCard(tick: number, heading: string, text: string, tone: string): void {
    card = { tick, heading, text, tone };
    show('card', heading, text, tone);
  }

  function playerName(cfg: MatchConfig, id: number): string {
    if (id < 0 || id > 21) return '';
    return getTeam(cfg.teams[id < 11 ? 0 : 1]).players[id % 11].name;
  }

  function onEvent(ev: MatchEvent, cfg: MatchConfig, state: GameState | null): void {
    const team = getTeam(cfg.teams[ev.side]);
    const who = playerName(cfg, ev.player);
    const byline = [who, team.name].filter(Boolean).join(', ');
    const score = state ? scoreLine(cfg, state.score) : '';
    switch (ev.type) {
      case 'goal': {
        const scorerSide: Side = ev.player < 11 ? 0 : 1;
        const own = ev.player >= 0 && scorerSide !== ev.side;
        const record = state?.goals.findLast((g) => g.side === ev.side && g.player === ev.player);
        const minute = record ? goalMinute(record) : '';
        show('goal', team.name, [who && `${who}${own ? ' (own goal)' : ''}`, minute].filter(Boolean).join(' '));
        break;
      }
      case 'offside':
        show('note', 'Offside', byline);
        break;
      case 'yellow':
        showCard(tickOf(ev), 'Yellow card', byline, 'yellow');
        break;
      case 'red':
        showCard(tickOf(ev), 'Red card', byline, 'red');
        break;
      case 'penalty':
        if (card?.tick === tickOf(ev)) show('card', card.heading, `${card.text}. Penalty to ${team.name}`, card.tone);
        else show('card', 'Penalty', team.name);
        break;
      case 'halftime':
        show('period', 'Half-time', score);
        break;
      case 'fulltime':
        show('period', 'Full-time', score);
        break;
      default:
        break;
    }
  }

  return { el, onEvent, clear };
}

function scoreLine(cfg: MatchConfig, score: [number, number]): string {
  return `${getTeam(cfg.teams[0]).name} ${score[0]} – ${score[1]} ${getTeam(cfg.teams[1]).name}`;
}
