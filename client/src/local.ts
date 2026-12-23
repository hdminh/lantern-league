import type { GameState, MatchConfig, MatchEvent } from '../../shared/types.ts';
import { cloneState, copyState, createState, step } from '../../shared/engine/index.ts';

/** A match that runs entirely in this browser. The human is side 0. */
export interface LocalMatch {
  cfg: MatchConfig;
  tick(held: number): MatchEvent[];
  /** Forget a kick that is being charged. Otherwise a key let go during a pause would play it. */
  dropCharge(): void;
  view(): { prev: GameState; cur: GameState };
}

export function createLocal(cfg: MatchConfig): LocalMatch {
  const cur = createState(cfg);
  const prev = cloneState(cur);
  const events: MatchEvent[] = [];
  return {
    cfg,
    tick(held) {
      copyState(prev, cur);
      events.length = 0;
      step(cfg, cur, [held, 0], events);
      return events;
    },
    dropCharge() {
      cur.sides[0].chargeKey = 0;
      cur.sides[0].charge = 0;
    },
    view: () => ({ prev, cur }),
  };
}
