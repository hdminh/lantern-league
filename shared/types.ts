/**
 * Lantern League shared contract.
 *
 * Units: metres, seconds, radians. Fixed step: TICK_RATE per second.
 *
 * World axes:
 *   x  along the pitch length, goals at x = -52.5 and x = +52.5
 *   z  across the pitch, touchlines at z = -34 and z = +34
 *   y  up, ground at y = 0
 *
 * Heading h points along (cos h, sin h) in (x, z).
 *
 * Default camera sits on the +z side looking towards -z, so on screen
 * right = +x and up = -z. A client with a flipped view sits on the -z side;
 * it must convert arrows to world directions before building an input mask.
 *
 * Side 0 attacks +x in the first half, side 1 attacks -x. They swap at half-time.
 *
 * GameState is plain JSON: no classes, no functions, no undefined.
 * step() is deterministic, so a client can replay it from a server snapshot.
 */

export type Side = 0 | 1;

/** Held-key bitmask for one tick. Directions are in WORLD space. */
export const Key = {
  Up: 1, // -z
  Down: 2, // +z
  Left: 4, // -x
  Right: 8, // +x
  Sprint: 16, // E
  Pass: 32, // S
  Long: 64, // A
  Through: 128, // W
  Shoot: 256, // D
  Shield: 512, // C
  ModQ: 1024, // Q
  ModZ: 2048, // Z
  Tackle: 4096, // Space
  Skill: 8192, // Shift
  Cancel: 16384, // no key: the page lost the keyboard, so a kick that is still charging must not be played
} as const;

export const DIR_MASK = 15;
export const ALL_KEYS = 32767;

export type Phase =
  | 'kickoff'
  | 'play'
  | 'throwin'
  | 'corner'
  | 'goalkick'
  | 'freekick'
  | 'penalty'
  | 'goal'
  | 'halftime'
  | 'fulltime';

/** What a player's body is doing. The renderer picks an animation from it. */
export const Act = {
  Move: 0, // idle, jog or sprint, from velocity
  Kick: 1, // pass or shot; ball leaves at KICK_WINDUP
  Header: 2,
  StandTackle: 3,
  Slide: 4,
  Stumble: 5, // off balance after a missed tackle or a challenge
  Down: 6, // on the ground, then getting up
  SkillSpin: 7, // full turn on the ball
  SkillStep: 8, // sideways body feint
  SkillBurst: 9, // knock the ball on and accelerate
  SkillDrag: 10, // drag the ball back
  GkDive: 11, // direction in actDir, reach height in actPow
  GkHold: 12, // keeper has the ball in the hands
  GkThrow: 13,
  ThrowHold: 14, // throw-in taker, ball held overhead
  ThrowRelease: 15,
  Celebrate: 16,
  Dejected: 17,
  Trap: 18, // first touch, does not stop the player; ball height in actPow: 0 ground, 0.5 chest, 1 head
  SkillOver: 19, // stepovers around a slow ball
  SkillRoll: 20, // sideways from one foot to the other
  SkillElastico: 21, // out with the outside of the foot, back in with the inside
  SkillFlick: 22, // over the defender with the heel
  SkillCruyff: 23, // turn back behind the standing leg
  SkillFake: 24, // shot that is pulled out of
  GkSave: 25, // save without leaving the ground; side in actDir, height in actPow
} as const;
export type ActCode = (typeof Act)[keyof typeof Act];

/** The player is in the middle of a skill move, and the ball follows his foot. */
export const isSkill = (act: ActCode): boolean =>
  (act >= Act.SkillSpin && act <= Act.SkillDrag) || (act >= Act.SkillOver && act <= Act.SkillFake);

export type Role = 'GK' | 'DF' | 'MF' | 'FW';

/** Ratings run from 40 to 99. */
export interface PlayerRatings {
  pace: number;
  shooting: number;
  passing: number;
  dribbling: number;
  defending: number;
  physical: number;
  keeping: number;
}

export interface PlayerInfo {
  /** Invented name. Must not match a real footballer. */
  name: string;
  number: number;
  role: Role;
  /** Short position label for the UI, such as LB, CDM or ST. */
  pos: string;
  ratings: PlayerRatings;
  /** Look only, no gameplay effect. */
  look: { skin: string; hair: string; hairStyle: 0 | 1 | 2 | 3 | 4; height: number; boots: string };
}

export type KitPattern = 'plain' | 'stripes' | 'hoops' | 'sash' | 'halves' | 'chevron';

export interface Kit {
  shirt: string;
  accent: string;
  shorts: string;
  socks: string;
  text: string;
  pattern: KitPattern;
}

export interface TeamInfo {
  id: string;
  name: string;
  short: string; // three letters
  tagline: string;
  /** Primary and secondary UI colours. */
  colors: [string, string];
  /** Home, clash. Any two different teams must stay readable. */
  kits: [Kit, Kit];
  keeperKit: Kit;
  /** Base slots, index 0 is the keeper. x: -1 own goal, +1 opponent goal. z: -1 to +1. */
  formation: { name: string; slots: { x: number; z: number }[] };
  /** 11 players in the same order as the formation slots. */
  players: PlayerInfo[];
}

export type Difficulty = 0 | 1 | 2;

export interface MatchConfig {
  seed: number;
  /** Real seconds per half. Shown as 45 minutes. */
  halfSeconds: number;
  teams: [string, string];
  /** Kit index used by each side: 0 home, 1 clash. */
  kits: [0 | 1, 0 | 1];
  control: ['human' | 'ai', 'human' | 'ai'];
  difficulty: Difficulty;
  autoSwitch: [boolean, boolean];
}

export interface PlayerState {
  id: number; // side 0: 0..10, side 1: 11..21
  side: Side;
  slot: number; // 0 = keeper
  x: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  act: ActCode;
  actT: number; // seconds since the action began
  actDur: number; // seconds until the player is free again
  actDir: number; // world angle used by the action
  actPow: number; // 0..1, action strength or dive height
  stamina: number; // 0..100
  /** Forward run: seconds left and target. */
  runT: number;
  runX: number;
  runZ: number;
  /** Seconds until this player may tackle or use a skill again. */
  coolT: number;
  yellow: number;
  off: boolean;
  /** Set while shielding or jockeying, for animation. */
  stance: 0 | 1 | 2; // 0 none, 1 shield, 2 jockey
  /** Seconds since this player last touched the ball. */
  touchT: number;
  /** Seconds after that touch in which the player means to touch the ball again. */
  touchDur: number;
  /** Foot of the last touch: 1 right, -1 left. */
  foot: 1 | -1;
}

export type KickKind =
  | 'none'
  | 'pass'
  | 'through'
  | 'loftThrough'
  | 'long'
  | 'cross'
  | 'shot'
  | 'finesse'
  | 'chip'
  | 'header'
  | 'clear'
  | 'throw'
  | 'touch';

export interface BallState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Spin in radians per second around each axis. */
  wx: number;
  wy: number;
  wz: number;
  /**
   * Player in charge of the ball, or -1. Between two touches the ball rolls freely, also when it has an owner.
   * Only a keeper's hands and the foot during a skill move hold it.
   */
  owner: number;
  lastTouch: number;
  /** Player the current pass is meant for, or -1. */
  target: number;
  kind: KickKind;
  /** Seconds since the last kick. */
  kickT: number;
  /** This player cannot touch the ball again until noTouchT runs out. */
  noTouch: number;
  noTouchT: number;
  /** Bitmask of player ids that were offside when the ball was played. */
  offside: number;
  /** Last player who shot, kept through deflections so goals are credited correctly. -1 when none. */
  shooter: number;
  /** Counts every touch. Random errors depend on it instead of the tick, so a touch one tick later turns out the same. */
  touches: number;
}

export interface PendingKick {
  /** 0 none */
  key: number;
  charge: number;
  mods: number;
  dir: number; // direction bits at release
  t: number; // seconds left before the buffered action expires
}

export interface SideState {
  /** Player under human control. Also set for an AI side, for symmetry. */
  active: number;
  /** Player that the next press of S selects. -1 when there is none. */
  next: number;
  prevHeld: number;
  /** Keys that keep their old meaning until released. */
  latch: number;
  /** Held keys that were pressed while defending. They work again when the ball is lost again. */
  defKeys: number;
  /** Key being charged, or 0, and its charge 0..1. */
  chargeKey: number;
  charge: number;
  chargeMods: number;
  buffer: PendingKick;
  /** Auto-switch is off until this runs out. */
  lockT: number;
  /** Bitmask of ids already offered in this S cycle, and time left in the cycle. */
  cycle: number;
  cycleT: number;
  /** True when this side had the ball on the last tick. */
  attacking: boolean;
  lostT: number; // seconds since the ball was lost
  /** Direction chosen by a human keeper at a penalty, as direction bits. */
  dive: number;
}

export interface SideStats {
  shots: number;
  onTarget: number;
  passes: number;
  passesDone: number;
  tackles: number;
  fouls: number;
  corners: number;
  offsides: number;
  saves: number;
  yellows: number;
  reds: number;
  possessionTicks: number;
}

export interface GoalRecord {
  side: Side;
  player: number;
  /** Football count: the first minute is 1. Never above 45 or 90. */
  minute: number;
  /** Whole minutes of stoppage time, 0 in normal time. 90 and 2 read as 90+2'. */
  added: number;
  own: boolean;
}

export interface GameState {
  tick: number;
  phase: Phase;
  phaseT: number; // seconds in this phase
  /** Side that takes the current restart. */
  restartSide: Side;
  /** Player taking the restart, or -1. */
  taker: number;
  spotX: number;
  spotZ: number;
  half: 1 | 2;
  clock: number; // real seconds played in this half
  added: number; // real seconds of stoppage time
  score: [number, number];
  /** +1 when the side attacks +x, -1 when it attacks -x. */
  attack: [1 | -1, 1 | -1];
  firstKickoff: Side;
  players: PlayerState[]; // 22, index = id
  ball: BallState;
  sides: [SideState, SideState];
  stats: [SideStats, SideStats];
  goals: GoalRecord[];
  /** Goes up when players are repositioned. The renderer must snap, not interpolate. */
  cut: number;
}

export type EventType =
  | 'whistle'
  | 'kick'
  | 'bounce'
  | 'post'
  | 'tackle'
  | 'foul'
  | 'yellow'
  | 'red'
  | 'offside'
  | 'save'
  | 'goal'
  | 'miss'
  | 'corner'
  | 'throwin'
  | 'goalkick'
  | 'freekick'
  | 'penalty'
  | 'kickoff'
  | 'halftime'
  | 'fulltime'
  | 'touch';

export interface MatchEvent {
  /** Unique and increasing within a match: tick * 32 + index. */
  id: number;
  type: EventType;
  side: Side;
  player: number; // -1 when no player is involved
  x: number;
  z: number;
  power: number; // 0..1
}

/* ------------------------------------------------------------------ */
/* Network protocol. JSON text frames over a WebSocket at path /ws.     */
/* ------------------------------------------------------------------ */

export const PROTOCOL = 2;

export interface LobbyPlayer {
  name: string;
  team: string;
  ready: boolean;
  connected: boolean;
}

export interface RoomInfo {
  code: string;
  you: Side;
  players: [LobbyPlayer | null, LobbyPlayer | null];
}

export type ClientMsg =
  | { t: 'create'; v: number; name: string; team: string; autoSwitch: boolean }
  | { t: 'join'; v: number; code: string; name: string; team: string; autoSwitch: boolean }
  | { t: 'resume'; v: number; code: string; token: string }
  | { t: 'team'; team: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'autoSwitch'; on: boolean }
  /** held[i] belongs to input seq + i. Recent inputs repeat, so the server drops ones it has. */
  | { t: 'input'; seq: number; held: number[] }
  | { t: 'ping'; c: number }
  | { t: 'rematch' }
  | { t: 'leave' };

export type ServerMsg =
  | { t: 'room'; room: RoomInfo; token: string }
  | { t: 'error'; code: 'full' | 'missing' | 'version' | 'bad' | 'expired'; msg: string }
  | { t: 'start'; cfg: MatchConfig; you: Side; state: GameState }
  /** ack: last input seq of yours applied. opp: the opponent's last held mask. */
  | { t: 'snap'; state: GameState; ack: number; opp: number; ev: MatchEvent[] }
  | { t: 'pong'; c: number; s: number }
  | { t: 'peer'; connected: boolean; graceMs: number }
  /** state: the final one, only for a player who was away when the match ended. */
  | { t: 'end'; reason: 'done' | 'forfeit' | 'left'; winner: Side | -1; state?: GameState };
