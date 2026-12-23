import { DIR_MASK, Key } from '../../shared/types.ts';

/** Physical key codes, so the layout works with any input method or Caps Lock. */
const CODES: Record<string, number> = {
  ArrowUp: Key.Up,
  ArrowDown: Key.Down,
  ArrowLeft: Key.Left,
  ArrowRight: Key.Right,
  KeyE: Key.Sprint,
  KeyS: Key.Pass,
  KeyA: Key.Long,
  KeyW: Key.Through,
  KeyD: Key.Shoot,
  KeyC: Key.Shield,
  KeyQ: Key.ModQ,
  KeyZ: Key.ModZ,
  Space: Key.Tackle,
  ShiftLeft: Key.Skill,
  ShiftRight: Key.Skill,
};

/** Keys that only say where to run and how fast. They may stay down through a pause. */
const RUNNING = DIR_MASK | Key.Sprint;

export interface Input {
  /** Held mask in world space. Taps shorter than a tick are still reported once. */
  read(flip: boolean): number;
  /** Forget everything except running, so the player moves on at once after a pause. */
  keepRunning(): void;
  clear(): void;
  dispose(): void;
}

/** Turn view directions into world directions for a camera on the far side. */
export function toWorld(mask: number, flip: boolean): number {
  if (!flip) return mask;
  let d = 0;
  if (mask & Key.Up) d |= Key.Down;
  if (mask & Key.Down) d |= Key.Up;
  if (mask & Key.Left) d |= Key.Right;
  if (mask & Key.Right) d |= Key.Left;
  return (mask & ~DIR_MASK) | d;
}

export function createInput(active: () => boolean): Input {
  const held = new Set<string>();
  let tapped = 0;
  /** Keys were dropped, not released. The next tick says so, or a charging kick would be played. */
  let dropped = false;

  const onDown = (e: KeyboardEvent): void => {
    // Leave browser and system shortcuts alone.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const playing = active();
    // Tab sits next to Q and A. It would move the focus out of the page and drop every held key.
    if (playing && e.code === 'Tab') e.preventDefault();
    const bit = CODES[e.code];
    if (bit === undefined) return;
    if (!playing) {
      if (bit & RUNNING) held.add(e.code);
      return;
    }
    e.preventDefault();
    if (e.repeat) return;
    held.add(e.code);
    tapped |= bit;
  };
  const onUp = (e: KeyboardEvent): void => {
    held.delete(e.code);
    // macOS drops key-up events for other keys while Command is held.
    if (e.key === 'Meta') clear();
  };
  const clear = (): void => {
    dropped = true;
    held.clear();
    tapped = 0;
  };
  const onHide = (): void => {
    if (document.hidden) clear();
  };
  window.addEventListener('keydown', onDown);
  window.addEventListener('keyup', onUp);
  window.addEventListener('blur', clear);
  document.addEventListener('visibilitychange', onHide);

  return {
    read(flip) {
      let mask = tapped | (dropped ? Key.Cancel : 0);
      tapped = 0;
      dropped = false;
      for (const c of held) mask |= CODES[c];
      return toWorld(mask, flip);
    },
    keepRunning() {
      tapped = 0;
      for (const c of held) if (!(CODES[c] & RUNNING)) held.delete(c);
    },
    clear,
    dispose() {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', onHide);
    },
  };
}
