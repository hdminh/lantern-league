import type { GameState, MatchConfig, MatchEvent, Side } from '../../../shared/types.ts';
import { getTeam } from '../../../shared/teams.ts';
import type { MatchViewInfo } from '../contracts.ts';
import { lantern } from './art.ts';
import { createBanner } from './banner.ts';
import { crest } from './crest.ts';
import { flagCell, h, restartAnimation, s, textCell } from './dom.ts';
import { clockText, halfText, shortName } from './format.ts';
import { restartPrompt } from './prompts.ts';
import { createRadar } from './radar.ts';

const TIRED = 30;
const PING_EVERY_MS = 500;

export interface Hud {
  el: HTMLElement;
  setMatch(cfg: MatchConfig, info: MatchViewInfo): void;
  update(cfg: MatchConfig, state: GameState, info: MatchViewInfo): void;
  onEvent(ev: MatchEvent, cfg: MatchConfig): void;
  clear(): void;
}

function scoreSide() {
  const badge = h('span', { class: 'score-crest' });
  const short = h('span', { class: 'score-short' });
  const goals = h('span', { class: 'score-goals' }, '0');
  const el = h('div', { class: 'score-side' }, badge, short, goals);
  return { el, badge, short, goals };
}

/** Last values written to the page. Anything equal to these is skipped. */
function nothingShown(side: Side | -1) {
  return { side, goals: [-1, -1], active: -1, stamina: -1, power: -1, card: false, prompt: '', pingAt: 0 };
}

export function createHud(onPause: () => void): Hud {
  /* Score lantern */
  const sides = [scoreSide(), scoreSide()] as const;
  const clock = h('span', { class: 'clock' });
  const half = h('span', { class: 'half' });
  const scoreEl = h(
    'div',
    { class: 'score' },
    h(
      'div',
      { class: 'score-lantern' },
      lantern(340, 74, 16, 5),
      h('div', { class: 'score-row' }, sides[0].el, h('span', { class: 'score-dash', 'aria-hidden': 'true' }), sides[1].el),
    ),
    h('div', { class: 'score-tag' }, clock, half),
  );

  /* Active player tag */
  const number = h('span', { class: 'tag-number' });
  const name = h('p', { class: 'tag-name' });
  const pos = h('span', { class: 'tag-pos' });
  const card = h('span', { class: 'tag-card', hidden: true, title: 'Yellow card' });
  const staminaFill = h('span', { class: 'stamina-fill' });
  const staminaLabel = h('span', { class: 'stamina-label' });
  // 270 degree arc, open at the bottom. pathLength makes the dash array read as percent.
  const arcPath = 'M17.4 62.6A32 32 0 1 1 62.6 62.6';
  const power = s('path', { d: arcPath, class: 'power-fill', pathLength: 100, 'stroke-dasharray': '0 100' });
  const tag = h(
    'div',
    { class: 'tag' },
    h(
      'div',
      { class: 'tag-badge' },
      s('svg', { viewBox: '0 0 80 80', 'aria-hidden': 'true' }, s('path', { d: arcPath, class: 'power-track' }), power),
      number,
    ),
    h(
      'div',
      { class: 'tag-body' },
      name,
      h('p', { class: 'tag-line' }, pos, card),
      h('div', { class: 'stamina' }, staminaLabel, h('span', { class: 'stamina-bar' }, staminaFill)),
    ),
  );

  /* Restart prompt, ping, pause */
  const promptTitle = h('span', { class: 'prompt-title' });
  const promptKeys = h('span', { class: 'prompt-keys' });
  const prompt = h('div', { class: 'prompt', hidden: true }, promptTitle, promptKeys);
  const ping = h('span', { class: 'ping', hidden: true });
  const pause = h('button', { type: 'button', class: 'pause-button', on: { click: onPause } }, h('kbd', {}, 'Esc'), 'Menu');
  // Focus must not stay here, or Space would open the menu in the middle of a tackle.
  pause.addEventListener('focus', () => pause.blur());
  pause.tabIndex = -1;

  const radar = createRadar();
  const banner = createBanner();
  const el = h(
    'div',
    { class: 'hud', hidden: true },
    scoreEl,
    h('div', { class: 'corner' }, ping, pause),
    tag,
    prompt,
    radar.el,
    banner.el,
  );

  const setClock = textCell(clock);
  const setHalf = textCell(half);
  const setNumber = textCell(number);
  const setName = textCell(name);
  const setPos = textCell(pos);
  const setPing = textCell(ping);
  const setStaminaLabel = textCell(staminaLabel);
  const setTired = flagCell(tag, 'is-tired');
  const setCharging = flagCell(tag, 'is-charging');

  let latest: GameState | null = null;
  let matchCfg: MatchConfig | null = null;
  let shown = nothingShown(-1);

  function setMatch(cfg: MatchConfig, info: MatchViewInfo): void {
    matchCfg = cfg;
    latest = null;
    shown = nothingShown(info.mySide);
    prompt.hidden = true;
    card.hidden = true;
    ping.hidden = !info.online;
    for (const side of [0, 1] as const) {
      const team = getTeam(cfg.teams[side]);
      const kit = team.kits[cfg.kits[side]];
      const cell = sides[side];
      cell.badge.replaceChildren(crest(team));
      cell.short.textContent = team.short;
      cell.el.style.setProperty('--kit', kit.shirt);
      cell.el.setAttribute('aria-label', team.name);
      cell.el.classList.toggle('is-mine', info.mySide === side);
    }
    tag.hidden = info.mySide === -1;
    if (info.mySide !== -1) {
      const kit = getTeam(cfg.teams[info.mySide]).kits[cfg.kits[info.mySide]];
      tag.style.setProperty('--kit', kit.shirt);
      tag.style.setProperty('--kit-text', kit.text);
    }
    radar.setMatch(cfg);
    banner.clear();
  }

  function updateTag(cfg: MatchConfig, state: GameState, side: Side): void {
    const { active, charge, chargeKey } = state.sides[side];
    const player = state.players[active];
    if (!player) return;
    if (active !== shown.active) {
      shown.active = active;
      const info = getTeam(cfg.teams[side]).players[player.slot];
      setNumber(String(info.number));
      setName(shortName(info.name));
      setPos(info.pos);
    }
    const stamina = Math.round(player.stamina);
    if (stamina !== shown.stamina) {
      shown.stamina = stamina;
      staminaFill.style.transform = `scaleX(${stamina / 100})`;
      setTired(stamina < TIRED);
      setStaminaLabel(stamina < TIRED ? 'Tired' : 'Stamina');
    }
    const filled = chargeKey === 0 ? 0 : Math.round(charge * 50) * 2;
    if (filled !== shown.power) {
      shown.power = filled;
      power.setAttribute('stroke-dasharray', `${filled} 100`);
      setCharging(filled > 0);
    }
    const booked = player.yellow > 0;
    if (booked !== shown.card) {
      shown.card = booked;
      card.hidden = !booked;
    }
  }

  function updatePrompt(cfg: MatchConfig, state: GameState, info: MatchViewInfo): void {
    const key = `${state.phase}${state.restartSide}${info.mySide}`;
    if (key === shown.prompt) return;
    shown.prompt = key;
    const next = restartPrompt(state, info.mySide, getTeam(cfg.teams[state.restartSide]).name);
    prompt.hidden = next === null;
    if (!next) return;
    promptTitle.textContent = next.title;
    promptKeys.replaceChildren(
      ...next.keys.map(({ key: cap, label }) => h('span', { class: 'prompt-key' }, h('kbd', {}, cap), label)),
    );
  }

  function update(cfg: MatchConfig, state: GameState, info: MatchViewInfo): void {
    if (cfg !== matchCfg || info.mySide !== shown.side) setMatch(cfg, info);
    latest = state;
    for (const side of [0, 1] as const) {
      if (state.score[side] === shown.goals[side]) continue;
      const cell = sides[side].goals;
      cell.textContent = String(state.score[side]);
      if (shown.goals[side] !== -1) restartAnimation(cell, 'is-new');
      shown.goals[side] = state.score[side];
    }
    setClock(clockText(state, cfg.halfSeconds));
    setHalf(halfText(state));
    if (info.mySide !== -1) updateTag(cfg, state, info.mySide);
    updatePrompt(cfg, state, info);
    radar.draw(state, info.mySide, info.flip);

    if (info.online && info.rtt !== null) {
      const now = performance.now();
      if (now - shown.pingAt >= PING_EVERY_MS) {
        shown.pingAt = now;
        setPing(`Ping ${Math.round(info.rtt)} ms`);
      }
    }
  }

  return {
    el,
    setMatch,
    update,
    onEvent: (ev, cfg) => banner.onEvent(ev, cfg, latest),
    clear: () => banner.clear(),
  };
}
