import { ALL_KEYS, PROTOCOL } from '../../../shared/types.ts';
import type { ClientMsg, RoomInfo, ServerMsg, Side } from '../../../shared/types.ts';
import type { OnlineClient, OnlineHandlers } from '../contracts.ts';
import { Pacer } from './pacer.ts';
import { Predictor } from './predictor.ts';
import type { PendingInput } from './predictor.ts';

const STORAGE_KEY = 'lantern-league.seat';
/** The server closes with this code when another tab took over the seat. */
const CLOSE_REPLACED = 4001;
/** Masks per input message, new one included. */
const REPEAT = 4;
const PING_EVERY = 500;
/** Unanswered pings after which the connection counts as dead. */
const MAX_UNANSWERED = 10;
/** Slightly longer than the seat is kept on the server. */
const RECONNECT_FOR = 22_000;
const CONNECT_TIMEOUT = 5000;
/** Pause between two tries to reach a server that is starting up. */
const WAKE_PAUSE = 1500;

interface SavedSeat {
  code: string;
  token: string;
}

/* sessionStorage can be missing or blocked. Resuming after a reload is then unavailable, nothing else. */
function loadSeat(): SavedSeat | null {
  try {
    const seat = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    return typeof seat?.code === 'string' && typeof seat.token === 'string' ? { code: seat.code, token: seat.token } : null;
  } catch {
    return null;
  }
}

function saveSeat(seat: SavedSeat | null): void {
  try {
    if (seat) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(seat));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // See above.
  }
}

/** Code of the room this tab can still go back to, or null. */
export function savedRoom(): string | null {
  return loadSeat()?.code ?? null;
}

/** wakeMs: how long create and join keep trying while the server cannot be reached. */
export function createOnline(url: string, h: OnlineHandlers, wakeMs = 0): OnlineClient {
  let ws: WebSocket | null = null;
  /** Kept in memory as well, so a reconnect does not depend on storage. */
  let seat: SavedSeat | null = null;
  let retryUntil = 0;
  let retries = 0;
  /** Until then a create or join is tried again. */
  let wakeUntil = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let unanswered = 0;

  let room: RoomInfo | null = null;
  let predictor: Predictor | null = null;
  let you: Side = 0;
  /** True from start to end of a match, also while reconnecting. */
  let live = false;
  /** False from a lost connection until the server has sent the match again. */
  let synced = false;
  let peerAway = false;
  let lastEventId = -1;

  const pacer = new Pacer();
  /** Never goes back within the life of this client, so inputs of two matches cannot be mixed up. */
  let seq = 0;
  /** Inputs up to this one were dropped, so acks below it say nothing about the queue. */
  let dropped = 0;
  let lastSent = 0;
  let recent: PendingInput[] = [];
  /** Mask of a call that produced no input, or null. */
  let skipped: number | null = null;

  function send(msg: ClientMsg): void {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  /* ---------------------------- Connection ---------------------------- */

  /** Stop listening to the current socket and close it. */
  function detach(): void {
    clearTimeout(retryTimer);
    clearTimeout(connectTimer);
    clearInterval(pingTimer);
    const old = ws;
    ws = null;
    old?.close();
  }

  function connect(hello: ClientMsg): void {
    detach();
    let opened = false;
    const socket = new WebSocket(url);
    ws = socket;
    socket.onopen = () => {
      if (ws !== socket) return;
      opened = true;
      clearTimeout(connectTimer);
      unanswered = 0;
      pingTimer = setInterval(ping, PING_EVERY);
      send(hello);
      ping();
      h.onConnection(true);
    };
    socket.onmessage = (e: MessageEvent) => {
      if (ws === socket && typeof e.data === 'string') receive(e.data);
    };
    socket.onclose = (e: CloseEvent) => {
      if (ws === socket) lost(e.code, opened, hello);
    };
    connectTimer = setTimeout(() => {
      if (ws === socket && !opened) lost(1006, false, hello);
    }, CONNECT_TIMEOUT);
  }

  function ping(): void {
    // Counting pings instead of time keeps this right in a background tab, where timers run rarely.
    if (++unanswered > MAX_UNANSWERED) {
      lost(1006, true);
      return;
    }
    send({ t: 'ping', c: performance.now() });
  }

  /** hello: what this connection was opened for. */
  function lost(code: number, opened: boolean, hello?: ClientMsg): void {
    detach();
    if (code === CLOSE_REPLACED) {
      // No onConnection(false) here: that reads as "reconnecting", and this client will not.
      forget();
      h.onError('replaced', 'This match was opened in another tab.');
      return;
    }
    if (!seat && !opened && hello && performance.now() < wakeUntil) {
      h.onWaking?.();
      retryTimer = setTimeout(() => connect(hello), WAKE_PAUSE);
      return;
    }
    if (!seat) {
      h.onConnection(false);
      if (!opened) h.onError('connection', 'Could not reach the server.');
      return;
    }
    if (retryUntil === 0) {
      retryUntil = performance.now() + RECONNECT_FOR;
      retries = 0;
      synced = false;
      resetInputs();
      h.onConnection(false);
    }
    if (performance.now() > retryUntil) {
      giveUp('connection', 'The connection was lost.');
      return;
    }
    const resume: ClientMsg = { t: 'resume', v: PROTOCOL, code: seat.code, token: seat.token };
    retryTimer = setTimeout(() => connect(resume), Math.min(2000, 200 * 2 ** retries++));
  }

  /** Nothing is left to come back to. By now the server has given the match to the opponent. */
  function giveUp(code: string, message: string): void {
    const lostMatch = live && predictor !== null;
    forget();
    detach();
    h.onError(code, message);
    if (lostMatch) h.onEnd('forfeit', you === 0 ? 1 : 0);
  }

  /** The seat is gone for good. */
  function forget(): void {
    seat = null;
    room = null;
    live = false;
    retryUntil = 0;
    saveSeat(null);
  }

  /* ------------------------------ Messages ------------------------------ */

  function receive(text: string): void {
    unanswered = 0;
    let msg: ServerMsg;
    try {
      msg = JSON.parse(text);
    } catch {
      // The stream is damaged and later messages would be too. A new connection starts clean.
      lost(1002, true);
      return;
    }
    switch (msg.t) {
      case 'room':
        seat = { code: msg.room.code, token: msg.token };
        saveSeat(seat);
        room = msg.room;
        retryUntil = 0;
        // During a match the result screen decides what comes next. The room follows with 'end'.
        if (!live) h.onRoom(room);
        break;
      case 'start':
        onStart(msg);
        break;
      case 'snap':
        onSnap(msg);
        break;
      case 'pong':
        pacer.onRtt(Math.max(0, performance.now() - msg.c));
        break;
      case 'peer':
        peerAway = !msg.connected;
        // The server stopped at its last snapshot, so go back to exactly that state.
        if (peerAway) resetInputs();
        h.onPeer(msg.connected, msg.graceMs);
        break;
      case 'end':
        // After a reload there is no match on screen that could end. The room screen is enough.
        if (!live) break;
        live = false;
        peerAway = false;
        if (msg.state) predictor?.reconcile(msg.state, seq, 0);
        resetInputs();
        if (room) h.onRoom(room);
        h.onEnd(msg.reason, msg.winner);
        break;
      case 'error':
        if (msg.code === 'expired') {
          giveUp(msg.code, msg.msg);
          break;
        }
        if (!seat) detach();
        h.onError(msg.code, msg.msg);
        break;
    }
  }

  function onStart(msg: Extract<ServerMsg, { t: 'start' }>): void {
    if (live && predictor && predictor.cfg.seed === msg.cfg.seed) {
      // Same match: either a reconnect or changed settings. The app does not need to hear about it.
      predictor.cfg = msg.cfg;
      if (!synced) predictor.reconcile(msg.state, seq, 0);
      synced = true;
      // The server says so again right after this if the opponent is still away.
      if (peerAway) h.onPeer(true, 0);
      peerAway = false;
      return;
    }
    you = msg.you;
    predictor = new Predictor(msg.cfg, you, msg.state);
    live = true;
    synced = true;
    peerAway = false;
    // After a reload the server repeats recent goals and cards. This state already contains them.
    lastEventId = msg.state.tick * 32 + 31;
    lastSent = 0;
    resetInputs();
    h.onStart(msg.cfg, you);
  }

  function onSnap(msg: Extract<ServerMsg, { t: 'snap' }>): void {
    if (!live || !synced || !predictor) return;
    predictor.reconcile(msg.state, msg.ack, msg.opp);
    if (!peerAway && msg.ack > dropped) pacer.onSnapshot(seq - msg.ack);
    const fresh = msg.ev.filter((e) => e.id > lastEventId);
    if (fresh.length === 0) return;
    lastEventId = fresh.reduce((max, e) => Math.max(max, e.id), lastEventId);
    h.onEvents(fresh);
  }

  /* ------------------------------- Input ------------------------------- */

  function resetInputs(): void {
    recent = [];
    skipped = null;
    dropped = seq;
    pacer.reset();
    predictor?.dropPending();
  }

  /** Current mask, plus keys that changed during a call that produced no input. */
  function withSkipped(held: number): number {
    if (skipped === null) return held;
    const changed = skipped ^ lastSent;
    return (skipped & changed) | (held & ~changed);
  }

  function tick(rawHeld: number): void {
    if (!predictor) return;
    if (!live || !synced || peerAway) {
      predictor.idle();
      return;
    }
    const held = rawHeld & ALL_KEYS;
    const first = withSkipped(held);
    const steps = pacer.steps();
    if (steps === 0) {
      skipped = first;
      predictor.advance([]);
      return;
    }
    skipped = null;
    const inputs: PendingInput[] = [];
    for (let i = 0; i < steps; i++) inputs.push({ seq: ++seq, mask: i === 0 ? first : held });
    lastSent = inputs[inputs.length - 1].mask;
    recent = [...recent, ...inputs].slice(-REPEAT);
    send({ t: 'input', seq: recent[0].seq, held: recent.map((r) => r.mask) });
    predictor.advance(inputs);
  }

  function enter(hello: ClientMsg): void {
    leave();
    wakeUntil = performance.now() + wakeMs;
    connect(hello);
  }

  /** Give up a seat while no connection is open, so the opponent does not wait for nothing. One try. */
  function giveBack({ code, token }: SavedSeat): void {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => socket.close(), CONNECT_TIMEOUT);
    socket.onopen = () => {
      for (const msg of [{ t: 'resume', v: PROTOCOL, code, token }, { t: 'leave' }] satisfies ClientMsg[]) {
        socket.send(JSON.stringify(msg));
      }
      socket.close();
    };
    socket.onclose = () => clearTimeout(timer);
  }

  function leave(): void {
    // Also without a seat: the answer to a join may still be on its way.
    if (ws?.readyState === WebSocket.OPEN) send({ t: 'leave' });
    else if (seat) giveBack(seat);
    detach();
    forget();
    predictor = null;
  }

  return {
    create: (name, team, autoSwitch) => enter({ t: 'create', v: PROTOCOL, name, team, autoSwitch }),
    join: (code, name, team, autoSwitch) =>
      enter({ t: 'join', v: PROTOCOL, code: code.trim().toUpperCase(), name, team, autoSwitch }),
    tryResume: () => {
      const saved = loadSeat();
      if (!saved) return false;
      seat = saved;
      retryUntil = 0;
      connect({ t: 'resume', v: PROTOCOL, code: saved.code, token: saved.token });
      return true;
    },
    setTeam: (team) => send({ t: 'team', team }),
    setReady: (ready) => send({ t: 'ready', ready }),
    setAutoSwitch: (on) => send({ t: 'autoSwitch', on }),
    rematch: () => send({ t: 'rematch' }),
    leave,
    tick,
    view: () => {
      if (!predictor) return null;
      predictor.markSeen();
      return { prev: predictor.prev, cur: predictor.cur };
    },
    rtt: () => Math.round(pacer.rtt),
    close: detach,
  };
}
