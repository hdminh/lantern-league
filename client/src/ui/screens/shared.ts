import type { Settings, UiAction } from '../../contracts.ts';
import { h, uid } from '../dom.ts';
import type { Child } from '../dom.ts';

export type ScreenName = 'menu' | 'ai' | 'friend' | 'room' | 'controls' | 'settings' | 'pause' | 'result';

export interface Screen {
  el: HTMLElement;
  /** Esc and the back button. */
  back(): void;
  shown?(): void;
  hidden?(): void;
}

/** What screens may do to the rest of the UI. */
export interface Host {
  act(action: UiAction): void;
  go(name: ScreenName): void;
  toast(text: string): void;
  sound(kind: 'move' | 'select' | 'back' | 'error'): void;
  settings(): Settings;
  /** Saves and reports the change. */
  updateSettings(change: Partial<Settings>): void;
}

export function button(
  label: Child,
  onClick: () => void,
  props: { class?: string; first?: boolean; sound?: 'back' } = {},
): HTMLButtonElement {
  return h(
    'button',
    {
      type: 'button',
      class: props.class ?? 'btn',
      'data-first': props.first ?? false,
      'data-sound': props.sound,
      on: { click: onClick },
    },
    label,
  );
}

/**
 * Dimmed, and clicks do nothing, but unlike `disabled` the button keeps the keyboard focus.
 * Otherwise a second press of the same key would land on another control.
 */
export function setWaiting(el: HTMLButtonElement, waiting: boolean): void {
  el.setAttribute('aria-disabled', String(waiting));
}

/** Label of a radio group. Arrows only move the focus, so a hint appears on an option that is not chosen yet. */
export function groupLabel(id: string, label: string): HTMLElement {
  return h(
    'div',
    { class: 'group-top' },
    h('h2', { class: 'label', id }, label),
    h('span', { class: 'choose-hint', 'aria-hidden': 'true' }, h('kbd', {}, 'Enter'), 'choose'),
  );
}

/** Title bar over the live backdrop, used by every screen except the main menu. */
export function screenHead(title: string, onBack: () => void, note?: string): HTMLElement {
  return h(
    'header',
    { class: 'screen-head' },
    h(
      'button',
      { type: 'button', class: 'back', 'data-sound': 'back', on: { click: onBack } },
      h('kbd', {}, 'Esc'),
      'Back',
    ),
    h('h1', {}, title),
    note ? h('p', { class: 'screen-note' }, note) : null,
  );
}

/** A two-part matchday ticket. The stub tears along the perforation. */
export function ticket(body: Child[], stub: Child[], className = ''): HTMLElement {
  return h(
    'div',
    { class: `ticket ${className}` },
    h('div', { class: 'ticket-body' }, ...body),
    h('div', { class: 'ticket-stub' }, ...stub),
  );
}

export interface Choice<T> {
  el: HTMLElement;
  set(value: T): void;
}

export function choice<T extends string | number>(
  label: string,
  options: { value: T; content: Child[]; name?: string }[],
  initial: T,
  onPick: (value: T) => void,
  className = 'segmented',
): Choice<T> {
  const labelId = uid('choice');
  const buttons = options.map(({ value, content, name }) =>
    h(
      'button',
      {
        type: 'button',
        role: 'radio',
        'aria-label': name,
        on: {
          click: () => {
            set(value);
            onPick(value);
          },
        },
      },
      ...content,
    ),
  );
  function set(value: T): void {
    options.forEach((option, i) => {
      const checked = option.value === value;
      buttons[i].setAttribute('aria-checked', String(checked));
      buttons[i].tabIndex = checked ? 0 : -1;
    });
  }
  set(initial);
  return {
    el: h(
      'div',
      { class: 'field has-choice' },
      groupLabel(labelId, label),
      h('div', { class: className, role: 'radiogroup', 'aria-labelledby': labelId }, ...buttons),
    ),
    set,
  };
}
