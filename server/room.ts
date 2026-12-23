import { randomInt } from 'node:crypto';
import { DEFAULT_HALF_SECONDS, TICK_RATE } from '../shared/constants.ts';
import { createState, step as engineStep } from '../shared/engine/index.ts';
import { pickKits } from '../shared/teams.ts';
import type { EventType, GameState, LobbyPlayer, MatchConfig, MatchEvent, RoomInfo, ServerMsg, Side } from '../shared/types.ts';
import { randomToken, sameToken } from './codes.ts';
import { InputQueue } from './inputQueue.ts';
import { toText } from './stateText.ts';

const TICK_MS = 1000 / TICK_RATE;
/** Ticks run at once after a stall. A longer backlog is dropped, so the match slows down instead of jumping. */
const MAX_CATCH_UP = 4;
/** 20 snapshots per second. */
const SNAP_EVERY = 3;
/** Skip snapshots for a client whose socket has this many bytes waiting. */
const MAX_BUFFERED = 128 * 1024;
const SIDES = [0, 1] as const;
/** Events a player must hear about even when the first copy went into a dead connection. */
const MAJOR: ReadonlySet<EventType> = new Set(['goal', 'yellow', 'red']);
/** They are repeated on resume when they are at most 10 s of play old. */
const REPEAT_TICKS = 10 * TICK_RATE;

/** One connected socket as the room sees it. */
export interface Conn {
  /** Set by the room while this socket owns a seat. */
  seat: { room: Room; side: Side } | null;
  send(text: string): void;
  buffered(): number;
  /** Close because another socket took over the seat. */
  replaced(): void;
}

export interface RoomOptions {
  /** Longest absence at a time before the seat is lost. */
  graceMs: number;
  /** All absences of a player in one match together. Without it, leaving again and again would stop the match for good. */
  graceBudgetMs: number;
  /** Longest absence from a lobby where nobody else is waiting. */
  aloneGraceMs: number;
  halfSeconds: number;
  step: typeof engineStep;
}

interface Seat {
  name: string;
  team: string;
  autoSwitch: boolean;
  ready: boolean;
  token: string;
  /** null while the player is disconnected. */
  conn: Conn | null;
  graceTimer: NodeJS.Timeout | null;
  graceEnds: number;
  /** Rest of graceBudgetMs. */
  graceLeft: number;
  /** The config changed, so this player needs it before the next snapshot. */
  cfgDirty: boolean;
  queue: InputQueue;
  /** Events that no snapshot has carried to this player yet. */
  events: MatchEvent[];
  /**
   * Result of the last match, until the next one starts. It is sent again on resume, because the
   * first copy may have gone into a connection that was already dead without anybody knowing.
   */
  lastEnd: Extract<ServerMsg, { t: 'end' }> | null;
}

interface Match {
  cfg: MatchConfig;
  state: GameState;
  major: MatchEvent[];
}

const other = (side: Side): Side => (side === 0 ? 1 : 0);

export class Room {
  readonly code: string;
  /** Client key of the player who opened the room. */
  readonly owner: string | null;
  lastActivity = performance.now();
  /** When a match last ran here. A new room counts from its creation. */
  lastPlayed = performance.now();
  private readonly opts: RoomOptions;
  private readonly onEmpty: (room: Room) => void;
  private seats: [Seat | null, Seat | null] = [null, null];
  private match: Match | null = null;
  private loopTimer: NodeJS.Timeout | null = null;
  private loopAt = 0;
  private acc = 0;

  constructor(code: string, owner: string | null, opts: RoomOptions, onEmpty: (room: Room) => void) {
    this.code = code;
    this.owner = owner;
    this.opts = opts;
    this.onEmpty = onEmpty;
  }

  /** True while a match is going on with both players present. */
  get running(): boolean {
    return this.loopTimer !== null;
  }

  /* ------------------------------ Seats ------------------------------ */

  /** Seat a new player on the first free side. Returns false when the room is full. */
  add(conn: Conn, name: string, team: string, autoSwitch: boolean): boolean {
    const side = SIDES.find((s) => this.seats[s] === null);
    if (side === undefined) return false;
    this.seats[side] = {
      name,
      team,
      autoSwitch,
      ready: false,
      token: randomToken(),
      conn,
      graceTimer: null,
      graceEnds: 0,
      graceLeft: this.opts.graceBudgetMs,
      cfgDirty: false,
      queue: new InputQueue(),
      events: [],
      lastEnd: null,
    };
    conn.seat = { room: this, side };
    this.broadcastRoom();
    return true;
  }

  /** Give a seat back to a returning player. Also takes it over from a socket that only looks alive. */
  resume(conn: Conn, token: string): boolean {
    const side = SIDES.find((s) => this.seats[s] !== null && sameToken(this.seats[s]!.token, token));
    if (side === undefined) return false;
    const seat = this.seats[side]!;
    const old = seat.conn;
    if (old) {
      old.seat = null;
      old.replaced();
    }
    this.stopGrace(seat);
    seat.conn = conn;
    conn.seat = { room: this, side };
    // A reloaded page counts its inputs from 1 again.
    const held = seat.queue.last;
    seat.queue = new InputQueue();
    seat.queue.last = held;

    if (!this.match) {
      this.broadcastRoom();
      if (seat.lastEnd) conn.send(toText(seat.lastEnd));
      return true;
    }

    const { state, major } = this.match;
    // The client drops the ones it has.
    seat.events = major.filter((e) => e.id >= (state.tick - REPEAT_TICKS) * 32);
    this.sendRoom(side);
    this.sendStart(side);
    const peer = this.seats[other(side)];
    if (peer && !peer.conn) {
      this.send(seat, { t: 'peer', connected: false, graceMs: Math.max(0, Math.round(peer.graceEnds - performance.now())) });
    } else if (peer) {
      this.send(peer, { t: 'peer', connected: true, graceMs: 0 });
      this.sendSnaps();
      this.startLoop();
    }
    return true;
  }

  /** The socket is gone. Keep the seat for a while. */
  disconnect(side: Side, conn: Conn): void {
    const seat = this.seats[side];
    if (!seat || seat.conn !== conn) return;
    conn.seat = null;
    seat.conn = null;
    seat.ready = false;
    const graceMs = this.startGrace(side, seat);
    if (this.match) {
      this.stopLoop();
      for (const s of this.seats) s?.queue.clear();
      this.sendSnaps();
      this.send(this.seats[other(side)], { t: 'peer', connected: false, graceMs: Math.round(graceMs) });
    } else {
      this.broadcastRoom();
    }
  }

  /** Free a seat for good. During a match the other side wins. */
  remove(side: Side, reason: 'forfeit' | 'left'): void {
    const seat = this.seats[side];
    if (!seat) return;
    this.stopGrace(seat);
    if (seat.conn) seat.conn.seat = null;
    this.seats[side] = null;
    const left = this.seats[other(side)];
    if (left) {
      if (this.match) this.finish(reason, other(side));
      else {
        left.ready = false;
        this.broadcastRoom();
      }
      return;
    }
    this.dispose();
    this.onEmpty(this);
  }

  /** Tell everybody the room is over and free the seats. */
  expire(): void {
    for (const seat of this.seats) {
      this.send(seat, { t: 'error', code: 'expired', msg: 'The room was closed because nobody was playing.' });
      if (seat?.conn) seat.conn.seat = null;
    }
    this.dispose();
    this.onEmpty(this);
  }

  dispose(): void {
    this.stopLoop();
    this.match = null;
    for (const seat of this.seats) if (seat) this.stopGrace(seat);
    this.seats = [null, null];
  }

  /* ------------------------------ Lobby ------------------------------ */

  setTeam(side: Side, team: string): void {
    const seat = this.seats[side];
    if (!seat || this.match || seat.team === team) return;
    seat.team = team;
    seat.ready = false;
    this.broadcastRoom();
  }

  /** Also used for a rematch: after a match both players are back in the lobby. */
  setReady(side: Side, ready: boolean): void {
    const seat = this.seats[side];
    if (!seat || this.match || seat.ready === ready) return;
    seat.ready = ready;
    this.broadcastRoom();
    if (this.seats.every((s) => s !== null && s.ready && s.conn !== null)) this.start();
  }

  setAutoSwitch(side: Side, on: boolean): void {
    const seat = this.seats[side];
    if (!seat || seat.autoSwitch === on) return;
    seat.autoSwitch = on;
    if (!this.match) return;
    const { cfg } = this.match;
    const autoSwitch: [boolean, boolean] = [cfg.autoSwitch[0], cfg.autoSwitch[1]];
    autoSwitch[side] = on;
    this.match.cfg = { ...cfg, autoSwitch };
    for (const s of this.seats) if (s) s.cfgDirty = true;
  }

  input(side: Side, seq: number, held: readonly number[]): void {
    const seat = this.seats[side];
    // Inputs that arrive during a pause were made before the player heard about it.
    if (!seat || !this.match || this.loopTimer === null) return;
    seat.queue.push(seq, held);
  }

  /* ------------------------------ Match ------------------------------ */

  private start(): void {
    const [a, b] = this.seats;
    if (!a || !b) return;
    const cfg: MatchConfig = {
      seed: randomInt(1, 2 ** 31),
      halfSeconds: this.opts.halfSeconds,
      teams: [a.team, b.team],
      kits: pickKits(a.team, b.team),
      control: ['human', 'human'],
      difficulty: 1,
      autoSwitch: [a.autoSwitch, b.autoSwitch],
    };
    this.match = { cfg, state: createState(cfg), major: [] };
    for (const side of SIDES) {
      const seat = this.seats[side]!;
      seat.ready = false;
      seat.graceLeft = this.opts.graceBudgetMs;
      seat.events = [];
      seat.lastEnd = null;
      seat.queue.reset();
      this.sendStart(side);
    }
    this.startLoop();
  }

  private finish(reason: 'done' | 'forfeit' | 'left', winner: Side | -1): void {
    this.stopLoop();
    this.sendSnaps();
    const { state } = this.match!;
    this.match = null;
    this.lastActivity = performance.now();
    // The room goes first, so the result is the last thing a client hears about.
    this.broadcastRoom();
    for (const seat of this.seats) {
      if (!seat) continue;
      seat.lastEnd = { t: 'end', reason, winner, state };
      this.send(seat, { t: 'end', reason, winner });
    }
  }

  private startLoop(): void {
    if (this.loopTimer) return;
    this.acc = 0;
    this.loopAt = performance.now();
    this.loopTimer = setTimeout(this.loop, TICK_MS);
  }

  private stopLoop(): void {
    if (!this.loopTimer) return;
    clearTimeout(this.loopTimer);
    this.loopTimer = null;
    this.lastPlayed = performance.now();
  }

  private loop = (): void => {
    const now = performance.now();
    this.acc += now - this.loopAt;
    this.loopAt = now;
    let ticks = 0;
    while (this.acc >= TICK_MS && ticks < MAX_CATCH_UP) {
      this.acc -= TICK_MS;
      ticks++;
      this.tick();
      if (!this.match) return; // finished on this tick
    }
    this.acc = Math.min(this.acc, TICK_MS);
    this.loopTimer = setTimeout(this.loop, Math.max(1, TICK_MS - this.acc));
  };

  private tick(): void {
    const match = this.match!;
    const [a, b] = this.seats;
    const events: MatchEvent[] = [];
    this.opts.step(match.cfg, match.state, [a!.queue.next(), b!.queue.next()], events);
    if (events.length > 0) {
      a!.events.push(...events);
      b!.events.push(...events);
      match.major.push(...events.filter((e) => MAJOR.has(e.type)));
    }
    if (match.state.phase === 'fulltime') {
      const [x, y] = match.state.score;
      this.finish('done', x === y ? -1 : x > y ? 0 : 1);
      return;
    }
    if (events.length > 0 || match.state.tick % SNAP_EVERY === 0) this.sendSnaps();
  }

  /* ----------------------------- Messages ---------------------------- */

  private send(seat: Seat | null, msg: ServerMsg): void {
    seat?.conn?.send(JSON.stringify(msg));
  }

  private info(you: Side): RoomInfo {
    const player = (seat: Seat | null): LobbyPlayer | null =>
      seat && { name: seat.name, team: seat.team, ready: seat.ready, connected: seat.conn !== null };
    return { code: this.code, you, players: [player(this.seats[0]), player(this.seats[1])] };
  }

  private sendRoom(side: Side): void {
    const seat = this.seats[side];
    if (seat) this.send(seat, { t: 'room', room: this.info(side), token: seat.token });
  }

  private broadcastRoom(): void {
    for (const side of SIDES) this.sendRoom(side);
  }

  private sendStart(side: Side): void {
    const seat = this.seats[side];
    if (!seat?.conn) return;
    const { cfg, state } = this.match!;
    seat.cfgDirty = false;
    seat.conn.send(toText({ t: 'start', cfg, you: side, state }));
  }

  /** Send the current state to both players. The state is turned into text once. */
  private sendSnaps(): void {
    const state = toText(this.match!.state);
    for (const side of SIDES) {
      const seat = this.seats[side];
      if (!seat?.conn || seat.conn.buffered() > MAX_BUFFERED) continue;
      if (seat.cfgDirty) this.sendStart(side);
      const opp = this.seats[other(side)]?.queue.last ?? 0;
      const ev = toText(seat.events);
      seat.events = [];
      seat.conn.send(`{"t":"snap","state":${state},"ack":${seat.queue.ack},"opp":${opp},"ev":${ev}}`);
    }
  }

  /** Free the seat unless the player comes back in time. Returns how long that is. */
  private startGrace(side: Side, seat: Seat): number {
    const lobbyMs = this.seats[other(side)] ? this.opts.graceMs : this.opts.aloneGraceMs;
    const ms = this.match ? Math.min(this.opts.graceMs, seat.graceLeft) : lobbyMs;
    seat.graceEnds = performance.now() + ms;
    seat.graceTimer = setTimeout(() => this.remove(side, 'forfeit'), ms);
    // Taken from the budget in advance. stopGrace gives back what was not used.
    seat.graceLeft -= ms;
    return ms;
  }

  private stopGrace(seat: Seat): void {
    if (!seat.graceTimer) return;
    clearTimeout(seat.graceTimer);
    seat.graceTimer = null;
    seat.graceLeft += Math.max(0, seat.graceEnds - performance.now());
  }
}
