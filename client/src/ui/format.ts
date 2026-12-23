import type { GameState, GoalRecord, SideStats } from '../../../shared/types.ts';

export const CODE_LENGTH = 5;
export const NAME_MAX = 16;

/** Displayed minute. During added time it reads 45+2 or 90+1. */
export function clockText(state: GameState, halfSeconds: number): string {
  const base = (state.half - 1) * 45;
  const played = (state.clock / halfSeconds) * 45;
  if (played < 45) return `${base + Math.floor(played)}'`;
  return `${base + 45}+${Math.floor(played - 45) + 1}'`;
}

/** Minute of a goal, counted from 1 as in match reports. Added time reads 90+2. */
export function goalMinute({ minute, added }: GoalRecord): string {
  return added > 0 ? `${minute}+${added}'` : `${minute}'`;
}

export function halfText(state: GameState): string {
  if (state.phase === 'halftime') return 'Half-time';
  if (state.phase === 'fulltime') return 'Full-time';
  return state.half === 1 ? '1st half' : '2nd half';
}

/** Room codes typed or pasted by hand, or the end of a pasted invite link. */
export function cleanCode(raw: string): string {
  const text = raw.trim();
  const tail = /[/=#?]/.test(text) ? (/([A-Za-z0-9]{5})\/?$/.exec(text)?.[1] ?? '') : text;
  return tail.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, CODE_LENGTH);
}

export function cleanName(raw: string): string {
  const name = raw.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, NAME_MAX).join('');
}

/** Long names shrink to an initial and the last word. */
export function shortName(name: string, max = 16): string {
  if (name.length <= max) return name;
  const parts = name.split(' ');
  if (parts.length < 2) return name;
  return `${parts[0][0]}. ${parts[parts.length - 1]}`;
}

export function possession(stats: [SideStats, SideStats]): [number, number] {
  const total = stats[0].possessionTicks + stats[1].possessionTicks;
  if (total === 0) return [50, 50];
  const first = Math.round((stats[0].possessionTicks / total) * 100);
  return [first, 100 - first];
}

export function passAccuracy(stats: SideStats): number {
  return stats.passes === 0 ? 0 : Math.round((stats.passesDone / stats.passes) * 100);
}
