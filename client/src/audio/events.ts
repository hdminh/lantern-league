/** Maps match events to sounds. */

import type { EventType, MatchEvent, Side } from '../../../shared/types.ts';
import type { Mixer, Voice } from './mixer.ts';
import type { WhistleCall } from './sounds.ts';
import { react } from './crowd.ts';
import { bounce, card, catchBall, kick, net, post, tackle, touch, whistle, whistleLength } from './sounds.ts';

type Handler = (ev: MatchEvent, mySide: Side | -1) => void;

/**
 * Several events of one stoppage can each ask for a whistle, in any order.
 * A higher rank replaces the whistle that is sounding, an equal or lower one is dropped.
 */
const WHISTLE_RANK: Record<WhistleCall, number> = { short: 1, long: 2, double: 3, triple: 4 };
const SAME_STOPPAGE = 0.3;

function createReferee(m: Mixer): (call: WhistleCall) => void {
  let current: { voice: Voice; rank: number; until: number } | null = null;
  return (call) => {
    const now = m.ctx.currentTime;
    const rank = WHISTLE_RANK[call];
    if (current !== null && now < current.until) {
      if (rank <= current.rank) return;
      current.voice.stop();
    }
    const voice = whistle(m, call);
    if (voice !== null) current = { voice, rank, until: now + Math.max(SAME_STOPPAGE, whistleLength(call)) };
  };
}

/** Crowd loudness for something good for "side", from the listener's point of view. */
function favour(side: Side, mySide: Side | -1): number {
  if (mySide === -1) return 0.8;
  return side === mySide ? 1 : 0.55;
}

export function createEventSounds(m: Mixer): Handler {
  const blow = createReferee(m);

  // A Record, so a new event type fails the type check until it gets a sound.
  const handlers: Record<EventType, Handler> = {
    whistle: () => blow('short'),
    kick: (ev) => kick(m, ev.power),
    touch: (ev) => touch(m, ev.power),
    bounce: (ev) => bounce(m, ev.power),
    post: (ev) => {
      post(m, ev.power);
      react(m, 'gasp', 0.8);
    },
    tackle: (ev) => tackle(m, ev.power),
    foul: () => {
      blow('short');
      react(m, 'stir', 0.3);
    },
    yellow: () => {
      card(m);
      react(m, 'stir', 0.35);
    },
    red: () => {
      card(m);
      react(m, 'gasp', 0.75);
    },
    offside: () => {
      blow('short');
      react(m, 'stir', 0.28);
    },
    save: (ev) => {
      catchBall(m, ev.power);
      react(m, 'gasp', 0.6);
    },
    goal: (ev, mySide) => {
      net(m);
      react(m, 'roar', favour(ev.side, mySide));
    },
    miss: (ev, mySide) => react(m, 'groan', 0.75 * favour(ev.side, mySide)),
    corner: (ev, mySide) => react(m, 'rise', 0.4 * favour(ev.side, mySide)),
    throwin: () => react(m, 'stir', 0.25),
    goalkick: () => react(m, 'stir', 0.25),
    freekick: (ev, mySide) => react(m, 'stir', 0.35 * favour(ev.side, mySide)),
    penalty: (ev, mySide) => {
      blow('short');
      react(m, 'rise', 0.75 * favour(ev.side, mySide));
    },
    kickoff: () => {
      blow('long');
      react(m, 'rise', 0.35);
    },
    halftime: () => {
      blow('double');
      react(m, 'stir', 0.45);
    },
    fulltime: () => {
      blow('triple');
      react(m, 'rise', 0.7);
    },
  };

  return (ev, mySide) => {
    // Events arrive over the network, so an unknown type must be ignored.
    if (Object.hasOwn(handlers, ev.type)) handlers[ev.type](ev, mySide);
  };
}
