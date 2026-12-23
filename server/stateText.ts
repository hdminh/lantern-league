import type { GameState, MatchEvent, ServerMsg } from '../shared/types.ts';

/**
 * Timers stay exact. The engine compares them with fixed limits, and even a tiny rounding error can
 * move a kick or a restart by a tick, which the client would see as a wrong prediction.
 */
const TIMERS = new Set([
  'phaseT', 'clock', 'added', 'actT', 'actDur', 'runT', 'coolT', 'kickT', 'noTouchT', 't', 'lockT', 'cycleT', 'lostT', 'charge',
]);

/** Everything else keeps 4 decimals. 0.1 mm is invisible, and short numbers save bandwidth. */
function shorten(key: string, value: unknown): unknown {
  if (typeof value !== 'number' || Number.isInteger(value) || TIMERS.has(key)) return value;
  return Math.round(value * 1e4) / 1e4;
}

/** JSON text with shortened numbers. The value itself is not changed. */
export const toText = (value: GameState | MatchEvent[] | ServerMsg): string => JSON.stringify(value, shorten);
