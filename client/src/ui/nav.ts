/**
 * Arrow-key navigation by geometry: the nearest control in the pressed direction gets focus.
 * Radio groups behave as one stop. Entering one lands on its checked option. Moving inside it
 * only moves the focus: walking through a group on the way to another control must not change it.
 */

type Dir = 'up' | 'down' | 'left' | 'right';

const DIRS: Record<string, Dir> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

const FOCUSABLE = 'button:not([disabled]), input:not([disabled], [aria-hidden="true"]), a[href]';

function isVisible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0;
}

function groupOf(el: Element): Element | null {
  return el.closest('[role="radiogroup"]');
}

/** Distance from a to b in one direction, or Infinity when b is not that way. */
function distance(a: DOMRect, b: DOMRect, dir: Dir): number {
  const horizontal = dir === 'left' || dir === 'right';
  const sign = dir === 'right' || dir === 'down' ? 1 : -1;
  const centre = (r: DOMRect, x: boolean) => (x ? r.left + r.width / 2 : r.top + r.height / 2);
  const ahead = (centre(b, horizontal) - centre(a, horizontal)) * sign;
  if (ahead <= 1) return Infinity;
  const [aLo, aHi, bLo, bHi] = horizontal
    ? [a.top, a.bottom, b.top, b.bottom]
    : [a.left, a.right, b.left, b.right];
  const gap = Math.max(0, bLo - aHi, aLo - bHi);
  const offset = Math.abs(centre(b, !horizontal) - centre(a, !horizontal));
  return ahead + gap * 3 + offset * 0.15;
}

/** Up and down go from row to row, so there a radio group counts with its whole width. */
function area(el: HTMLElement, dir: Dir): DOMRect {
  const row = dir === 'up' || dir === 'down' ? groupOf(el) : null;
  return (row ?? el).getBoundingClientRect();
}

/** rows: measure radio groups as a whole. Not wanted for moves inside one. */
function nearest(from: HTMLElement, options: HTMLElement[], dir: Dir, rows: boolean): HTMLElement | null {
  const rect = (el: HTMLElement): DOMRect => (rows ? area(el, dir) : el.getBoundingClientRect());
  const origin = rect(from);
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const el of options) {
    if (el === from) continue;
    const score = distance(origin, rect(el), dir);
    if (score < bestScore) {
      best = el;
      bestScore = score;
    }
  }
  return best;
}

/** Unchecked options of a radio group are not stops of their own. */
function isStop(el: HTMLElement): boolean {
  return groupOf(el) === null || el.getAttribute('aria-checked') === 'true';
}

/** Focus the marked main action, or else the first control that is not the back button. */
export function focusFirst(scope: HTMLElement): void {
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => isVisible(el) && isStop(el));
  const target =
    all.find((el) => el.hasAttribute('data-first')) ?? all.find((el) => !el.classList.contains('back')) ?? all[0];
  target?.focus({ preventScroll: true });
}

/** Returns true when the key was used. */
export function moveFocus(scope: HTMLElement, key: string): boolean {
  const dir = DIRS[key];
  if (!dir) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !scope.contains(active)) {
    focusFirst(scope);
    return true;
  }
  const sideways = dir === 'left' || dir === 'right';
  // Text fields and sliders keep their own left and right behaviour.
  if (active instanceof HTMLInputElement && sideways) return false;

  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(isVisible);
  const group = groupOf(active);
  if (group) {
    const inside = nearest(active, all.filter((el) => group.contains(el)), dir, false);
    if (inside) {
      inside.focus();
      return true;
    }
  }
  const outside = all.filter((el) => isStop(el) && (group === null || !group.contains(el)));
  const next = nearest(active, outside, dir, true);
  if (!next) return true;
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
  return true;
}
