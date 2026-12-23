import '@fontsource/phudu/latin-800.css';
import '@fontsource/phudu/latin-ext-800.css';
import '@fontsource/phudu/vietnamese-800.css';
import '@fontsource/be-vietnam-pro/latin-500.css';
import '@fontsource/be-vietnam-pro/latin-ext-500.css';
import '@fontsource/be-vietnam-pro/vietnamese-500.css';
import '@fontsource/be-vietnam-pro/latin-700.css';
import '@fontsource/be-vietnam-pro/latin-ext-700.css';
import '@fontsource/be-vietnam-pro/vietnamese-700.css';
import './styles.css';

import type { GameAudio, GameUi, Settings, UiAction } from '../contracts.ts';
import { h } from './dom.ts';
import { createHud } from './hud.ts';
import { focusFirst, moveFocus } from './nav.ts';
import { aiScreen } from './screens/ai.ts';
import { controlsScreen } from './screens/controls.ts';
import { friendScreen } from './screens/friend.ts';
import { menuScreen } from './screens/menu.ts';
import { pauseScreen } from './screens/pause.ts';
import { resultScreen } from './screens/result.ts';
import { roomScreen } from './screens/room.ts';
import { settingsScreen } from './screens/settings.ts';
import type { Host, Screen, ScreenName } from './screens/shared.ts';
import { loadSettings, saveSettings } from './store.ts';

const TOAST_MS = 3600;

/** One message in place of the whole game, for a browser that cannot run it. */
export function showProblem(root: HTMLElement, text: string): void {
  root.replaceChildren(h('div', { class: 'll' }, h('p', { class: 'problem', role: 'alert' }, text)));
}

export function createUi(root: HTMLElement, act: (a: UiAction) => void, audio: GameAudio): GameUi {
  let settings: Settings = loadSettings();
  let current: ScreenName | null = null;
  /** True between showMatch and the result or the menu. */
  let inMatch = false;
  let paused = false;
  let toastTimer = 0;
  let marked: Element | null = null;

  const host: Host = {
    act: perform,
    go: open,
    toast,
    sound,
    settings: () => settings,
    updateSettings(change) {
      settings = { ...settings, ...change };
      saveSettings(settings);
      act({ t: 'settings', settings: { ...settings } });
    },
  };

  /** Controls and Settings open from the main menu and from the pause panel. */
  const leaveSubScreen = () => open(paused ? 'pause' : 'menu');
  const friend = friendScreen(host);
  const room = roomScreen(host);
  const pause = pauseScreen(host);
  const result = resultScreen(host);
  const screens: Record<ScreenName, Screen> = {
    menu: menuScreen(host),
    ai: aiScreen(host),
    friend,
    room,
    controls: controlsScreen(leaveSubScreen),
    settings: settingsScreen(host, leaveSubScreen),
    pause,
    result,
  };

  const hud = createHud(() => perform({ t: 'pause' }));
  const status = h('p', { class: 'status', role: 'status', hidden: true });
  const toastBox = h('p', { class: 'toast', role: 'status', hidden: true });
  const stage = h('div', { class: 'stage' });
  const ui = h('div', { class: 'll', 'data-input': 'keys' }, hud.el, stage, status, toastBox);
  root.append(ui);

  function sound(kind: 'move' | 'select' | 'back' | 'error'): void {
    try {
      audio.ui(kind);
    } catch {
      // A sound must never stop a menu from working.
    }
  }

  /** Highlights the focused control. The lit lantern on the main menu depends on it too. */
  function markCurrent(): void {
    const el = document.activeElement;
    if (marked === el) return;
    marked?.classList.remove('is-current');
    marked = el && stage.contains(el) ? el : null;
    marked?.classList.add('is-current');
  }

  function open(name: ScreenName | null): void {
    if (name === current) return;
    const old = current;
    current = name;
    if (old) {
      screens[old].hidden?.();
      if (old === 'room') room.reset();
    }
    stage.replaceChildren(...(name ? [screens[name].el] : []));
    ui.dataset.screen = name ?? 'none';
    hud.el.inert = name !== null;
    if (!name) return;
    screens[name].shown?.();
    focusFirst(screens[name].el);
    markCurrent();
  }

  function perform(action: UiAction): void {
    const before = current;
    act(action);
    // The game normally answers with showMenu(). If it did not, never leave the player stuck.
    if (action.t === 'quitMatch' && current === before && before !== null) showMenu();
  }

  function toast(text: string): void {
    friend.settle(); // errors from the server arrive as toasts and end any waiting state
    toastBox.textContent = text;
    toastBox.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastBox.hidden = true;
    }, TOAST_MS);
  }

  function leaveMatch(): void {
    inMatch = false;
    paused = false;
    hud.clear();
    hud.el.hidden = true;
    ui.classList.remove('is-frozen');
  }

  function showMenu(): void {
    leaveMatch();
    open('menu');
  }

  function capturing(): boolean {
    const el = document.activeElement;
    return el instanceof HTMLInputElement && el.type === 'text' && ui.contains(el);
  }

  function unlock(): void {
    try {
      audio.unlock();
    } catch {
      // Audio stays off. The game is still playable.
    }
  }

  window.addEventListener('keydown', (ev) => {
    unlock();
    if (ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (!current) {
      if (ev.key === 'Escape' && inMatch && !ev.repeat) {
        ev.preventDefault();
        perform({ t: 'pause' });
      }
      return;
    }
    ui.dataset.input = 'keys';
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (ev.repeat || current === 'menu') return;
      sound('back');
      screens[current].back();
      return;
    }
    // A held key must not confirm what its own first press asked, nor press a button on a new screen.
    if (ev.repeat && (ev.key === 'Enter' || ev.key === ' ') && !(ev.target instanceof HTMLInputElement)) {
      ev.preventDefault();
      return;
    }
    const before = document.activeElement;
    const used = moveFocus(screens[current].el, ev.key);
    markCurrent();
    if (!used) return;
    ev.preventDefault();
    if (document.activeElement !== before) sound('move');
  });

  window.addEventListener('pointerdown', () => {
    unlock();
    ui.dataset.input = 'pointer';
  });

  // A waiting button keeps the focus, so another press must do nothing at all.
  ui.addEventListener('click', (ev) => {
    if (ev.target instanceof Element && ev.target.closest('[aria-disabled="true"]')) ev.stopPropagation();
  }, true);
  ui.addEventListener('click', (ev) => {
    if (!(ev.target instanceof Element)) return;
    const button = ev.target.closest<HTMLElement>('button');
    if (button) sound(button.dataset.sound === 'back' ? 'back' : 'select');
  });

  ui.addEventListener('focusin', markCurrent);
  ui.addEventListener('pointerover', (ev) => {
    if (!(ev.target instanceof Element)) return;
    const target = ev.target.closest<HTMLElement>('[data-hover]');
    if (!target) return;
    target.focus({ preventScroll: true });
    markCurrent();
  });

  return {
    settings: () => ({ ...settings }),
    showMenu,
    showRoom(info, inviteUrls) {
      leaveMatch();
      friend.settle();
      room.update(info, inviteUrls);
      open('room');
    },
    showJoin(code) {
      leaveMatch();
      open('friend');
      friend.prefill(code);
      markCurrent();
    },
    showFriend(note) {
      leaveMatch();
      open('friend');
      friend.tell(note);
    },
    setWaking: () => friend.waking(),
    showMatch(cfg, info) {
      inMatch = true;
      paused = false;
      hud.setMatch(cfg, info);
      hud.el.hidden = false;
      ui.classList.remove('is-frozen');
      open(null);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    updateHud: hud.update,
    onEvent: hud.onEvent,
    setPaused(value, online) {
      if (!inMatch) return;
      paused = value;
      pause.setOnline(online);
      ui.classList.toggle('is-frozen', value && !online);
      open(value ? 'pause' : null);
    },
    showResult(cfg, state, info, note = '') {
      leaveMatch();
      result.update(cfg, state, info, note);
      open('result');
    },
    setRematch: result.setRematch,
    setStatus(text) {
      if (status.textContent !== text) status.textContent = text;
      status.hidden = text === '';
    },
    toast,
    capturing,
  };
}
