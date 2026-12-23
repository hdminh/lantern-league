/** Small DOM helpers. Strings always become text nodes, so untrusted names cannot inject markup. */

export type Child = Node | string | null | false;

type Props = {
  class?: string;
  on?: { [K in keyof HTMLElementEventMap]?: (ev: HTMLElementEventMap[K]) => void };
  style?: Record<string, string>;
  [attr: string]: unknown;
};

function setAttributes(el: Element, attrs: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    el.setAttribute(name, value === true ? '' : String(value));
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { on, style, ...attrs } = props;
  setAttributes(el, attrs);
  if (style) for (const [name, value] of Object.entries(style)) el.style.setProperty(name, value);
  if (on) {
    for (const [type, fn] of Object.entries(on)) el.addEventListener(type, fn as EventListener);
  }
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: Child[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  setAttributes(el, attrs);
  append(el, children);
  return el;
}

function append(el: Element, children: Child[]): void {
  for (const child of children) if (child) el.append(child);
}

/** Text writer that skips the DOM when nothing changed. */
export function textCell(node: Element): (text: string) => void {
  let last: string | null = null;
  return (text) => {
    if (text === last) return;
    last = text;
    node.textContent = text;
  };
}

/** Attribute or class toggle that skips the DOM when nothing changed. */
export function flagCell(node: Element, className: string): (on: boolean) => void {
  let last: boolean | null = null;
  return (on) => {
    if (on === last) return;
    last = on;
    node.classList.toggle(className, on);
  };
}

export function restartAnimation(el: HTMLElement, className: string): void {
  el.classList.remove(className);
  void el.offsetWidth; // forces a reflow so the animation runs again
  el.classList.add(className);
}

let nextId = 0;
export function uid(prefix: string): string {
  return `${prefix}-${++nextId}`;
}
