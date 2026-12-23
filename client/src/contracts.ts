import type {
  Difficulty,
  GameState,
  MatchConfig,
  MatchEvent,
  RoomInfo,
  Side,
} from '../../shared/types.ts';

/* ---------------- Renderer: client/src/render/index.ts ---------------- */

export interface ViewOptions {
  /** True puts the camera on the -z side, so side 1 attacks to the right in the first half. */
  flip: boolean;
  /** Side whose active and next markers are shown. -1 shows none. */
  mySide: Side | -1;
  camera: 'broadcast' | 'close' | 'high';
}

export interface GameRenderer {
  /** Build kits and players for a match. May be called again for a new match. */
  setMatch(cfg: MatchConfig): void;
  /**
   * Draw one frame between two engine states. alpha is 0..1 from prev to cur.
   * When cur.cut differs from prev.cut, snap to cur. dt is the real frame time in seconds.
   */
  draw(prev: GameState, cur: GameState, alpha: number, dt: number, view: ViewOptions): void;
  /** Menu backdrop: slow camera move around the empty stadium. */
  drawIdle(dt: number): void;
  /** Visual effects only: net ripple, turf spray, camera shake. */
  onEvent(ev: MatchEvent): void;
  resize(width: number, height: number, pixelRatio: number): void;
  setQuality(q: 'low' | 'high'): void;
  dispose(): void;
}

/** export function createRenderer(canvas: HTMLCanvasElement): GameRenderer */

/* ---------------- Audio: client/src/audio/index.ts ---------------- */

export interface GameAudio {
  /** Call from a user gesture. Safe to call many times. */
  unlock(): void;
  setVolume(v: number): void; // 0..1
  onEvent(ev: MatchEvent, mySide: Side | -1): void;
  /** Every frame during a match. Drives crowd tension from ball position. */
  update(state: GameState, dt: number): void;
  ui(kind: 'move' | 'select' | 'back' | 'error'): void;
  /** Crowd bed on or off. */
  setAmbience(on: boolean): void;
}

/** export function createAudio(): GameAudio */

/* ---------------- UI: client/src/ui/index.ts ---------------- */

export interface Settings {
  playerName: string;
  autoSwitch: boolean;
  volume: number;
  quality: 'low' | 'high';
  camera: 'broadcast' | 'close' | 'high';
}

export type UiAction =
  | { t: 'startAi'; team: string; opponent: string; difficulty: Difficulty }
  | { t: 'createRoom'; team: string }
  | { t: 'joinRoom'; code: string; team: string }
  | { t: 'roomTeam'; team: string }
  | { t: 'roomReady'; ready: boolean }
  | { t: 'leaveRoom' }
  | { t: 'pause' }
  | { t: 'resume' }
  | { t: 'quitMatch' }
  | { t: 'rematch' }
  | { t: 'settings'; settings: Settings };

export interface MatchViewInfo {
  mySide: Side | -1;
  flip: boolean;
  online: boolean;
  /** Round-trip time in ms, or null when offline. */
  rtt: number | null;
}

export interface GameUi {
  /** Current settings, loaded from localStorage. */
  settings(): Settings;
  showMenu(): void;
  /** Online room screen. Called again on every room update. The best invite link comes first. */
  showRoom(room: RoomInfo, inviteUrls: string[]): void;
  /** Prefill the join screen from an invite link. */
  showJoin(code: string): void;
  /** The Play a friend screen with a message that stays, for example why a room is gone. */
  showFriend(note: string): void;
  /** The server is starting up, so a request made on the Play a friend screen takes longer. */
  setWaking(): void;
  showMatch(cfg: MatchConfig, info: MatchViewInfo): void;
  /** Every frame during a match. Must be cheap: touch the DOM only when a value changes. */
  updateHud(cfg: MatchConfig, state: GameState, info: MatchViewInfo): void;
  onEvent(ev: MatchEvent, cfg: MatchConfig): void;
  setPaused(paused: boolean, online: boolean): void;
  showResult(cfg: MatchConfig, state: GameState, info: MatchViewInfo, note?: string): void;
  /** Online only, after showResult: whether a rematch can be asked for, and a line about it. */
  setRematch(enabled: boolean, note: string): void;
  /** Persistent status such as "Opponent disconnected". Empty string hides it. */
  setStatus(text: string): void;
  toast(text: string): void;
  /** True while a text field has focus, so game keys must be ignored. */
  capturing(): boolean;
}

/** export function createUi(root: HTMLElement, act: (a: UiAction) => void, audio: GameAudio): GameUi */

/* ---------------- Online: client/src/net/online.ts ---------------- */

export interface OnlineHandlers {
  onRoom(room: RoomInfo): void;
  onStart(cfg: MatchConfig, you: Side): void;
  /** Authoritative events, each delivered exactly once. */
  onEvents(events: MatchEvent[]): void;
  onPeer(connected: boolean, graceMs: number): void;
  onEnd(reason: 'done' | 'forfeit' | 'left', winner: Side | -1): void;
  onError(code: string, message: string): void;
  onConnection(up: boolean): void;
  /** The server has not answered yet and may be starting up. Called again on every new try. */
  onWaking?(): void;
}

export interface OnlineClient {
  create(name: string, team: string, autoSwitch: boolean): void;
  join(code: string, name: string, team: string, autoSwitch: boolean): void;
  /** Try to resume a match saved in sessionStorage. Returns false when there is none. */
  tryResume(): boolean;
  setTeam(team: string): void;
  setReady(ready: boolean): void;
  setAutoSwitch(on: boolean): void;
  rematch(): void;
  leave(): void;
  /** Call once per fixed tick with the current world-space held mask. */
  tick(held: number): void;
  /** Predicted states for the renderer, or null before the match starts. */
  view(): { prev: GameState; cur: GameState } | null;
  rtt(): number;
  close(): void;
}

/** export function createOnline(url: string, h: OnlineHandlers, wakeMs?: number): OnlineClient */
