/**
 * UI harness: every screen with fake data, no server and no renderer.
 * Pick a scene from the list on the right or from the address, such as /dev/ui.html#result.
 */
import type { EventType, GameState, MatchConfig, MatchEvent, Phase, RoomInfo } from '../../shared/types.ts';
import { createState, step } from '../../shared/engine/index.ts';
import type { GameAudio, MatchViewInfo, UiAction } from '../src/contracts.ts';
import { createUi } from '../src/ui/index.ts';

const log: UiAction[] = [];
const sounds: string[] = [];
const audio: GameAudio = {
  unlock: () => undefined,
  setVolume: () => undefined,
  onEvent: () => undefined,
  update: () => undefined,
  ui: (kind) => sounds.push(kind),
  setAmbience: () => undefined,
};

const root = document.querySelector<HTMLDivElement>('#ui')!;
const canvas = document.querySelector<HTMLCanvasElement>('#game')!;
const select = document.querySelector<HTMLSelectElement>('#scene')!;

const ui = createUi(root, onAction, audio);

let cfg = config('saltwind', 'kilnmoor');
let state = createState(cfg);
let info: MatchViewInfo = { mySide: 0, flip: false, online: false, rtt: null };
let running = false;
let frozen = false;
let tweak: (s: GameState) => void = () => undefined;

const INVITES = ['http://192.168.1.24:8787/?room=K7PQM'];
const HOSTILE = '<img src=x onerror="document.title=\'INJECTED\'">';

function config(a: string, b: string): MatchConfig {
  return {
    seed: 7,
    halfSeconds: 240,
    teams: [a, b],
    kits: [0, 0],
    control: ['human', 'ai'],
    difficulty: 1,
    autoSwitch: [true, true],
  };
}

function room(step: 'alone' | 'joined' | 'ready' | 'lost' | 'hostile'): RoomInfo {
  const name = step === 'hostile' ? HOSTILE : 'Nguyễn Thị Ánh';
  return {
    code: 'K7PQM',
    you: 0,
    players: [
      { name: ui.settings().playerName, team: 'saltwind', ready: step === 'ready', connected: true },
      step === 'alone'
        ? null
        : { name, team: 'violet-tram', ready: step === 'ready' || step === 'hostile', connected: step !== 'lost' },
    ],
  };
}

function onAction(action: UiAction): void {
  log.push(action);
  switch (action.t) {
    case 'startAi':
      cfg = config(action.team, action.opponent);
      match({});
      break;
    case 'createRoom':
      window.setTimeout(() => ui.showRoom(room('alone'), INVITES), 400);
      break;
    case 'joinRoom':
      window.setTimeout(() => ui.toast('No room has that code.'), 400);
      break;
    case 'roomReady': {
      const next = room('joined');
      next.players[0]!.ready = action.ready;
      ui.showRoom(next, INVITES);
      break;
    }
    case 'leaveRoom':
      ui.showMenu();
      break;
    case 'pause':
      frozen = !info.online;
      ui.setPaused(true, info.online);
      break;
    case 'resume':
      frozen = false;
      ui.setPaused(false, info.online);
      break;
    case 'quitMatch':
      running = false;
      ui.showMenu();
      break;
    case 'rematch':
      if (!info.online) match({});
      break;
    default:
      break;
  }
}

/** Start a fake match. Changes in `over` are reapplied after every engine step. */
function match(options: { over?: (s: GameState) => void; view?: Partial<MatchViewInfo> }): void {
  state = createState(cfg);
  tweak = options.over ?? (() => undefined);
  info = { mySide: 0, flip: false, online: false, rtt: null, ...options.view };
  running = true;
  frozen = false;
  ui.showMatch(cfg, info);
}

function inPhase(phase: Phase, restartSide: 0 | 1 = 0) {
  return (s: GameState) => {
    s.phase = phase;
    s.restartSide = restartSide;
    s.clock = 80;
  };
}

let index = 0;
function emit(type: EventType, side: 0 | 1, player: number): void {
  const ev: MatchEvent = { id: state.tick * 32 + index++, type, side, player, x: 0, z: 0, power: 1 };
  ui.onEvent(ev, cfg);
}

function finished(): GameState {
  const s = createState(cfg);
  s.phase = 'fulltime';
  s.half = 2;
  s.clock = 252;
  s.score = [3, 2];
  s.goals = [
    { side: 0, player: 10, minute: 12, added: 0, own: false },
    { side: 1, player: 20, minute: 31, added: 0, own: false },
    { side: 0, player: 10, minute: 58, added: 0, own: false },
    { side: 1, player: 3, minute: 66, added: 0, own: true },
    { side: 0, player: 8, minute: 90, added: 2, own: false },
  ];
  Object.assign(s.stats[0], {
    shots: 11, onTarget: 6, passes: 142, passesDone: 117, tackles: 14, fouls: 5, corners: 4,
    offsides: 2, saves: 3, yellows: 1, reds: 0, possessionTicks: 15800,
  });
  Object.assign(s.stats[1], {
    shots: 8, onTarget: 5, passes: 121, passesDone: 90, tackles: 19, fouls: 9, corners: 2,
    offsides: 1, saves: 3, yellows: 2, reds: 1, possessionTicks: 13000,
  });
  return s;
}

const busy = (s: GameState) => {
  s.phase = 'play';
  s.half = 2;
  s.clock = 98;
  s.score = [2, 1];
  s.sides[0].chargeKey = 256;
  s.sides[0].charge = 0.72;
  s.players[s.sides[0].active].stamina = 64;
};

const scenes: Record<string, () => void> = {
  menu: () => ui.showMenu(),
  ai: () => openFromMenu('Play vs AI'),
  friend: () => openFromMenu('Play a friend'),
  join: () => ui.showJoin('k7pqm'),
  'room-alone': () => ui.showRoom(room('alone'), INVITES),
  'room-links': () =>
    ui.showRoom(room('alone'), [...INVITES, 'http://10.0.0.7:8787/?room=K7PQM', 'http://172.28.96.1:8787/?room=K7PQM']),
  'room-closed': () => {
    ui.showRoom(room('joined'), INVITES);
    ui.showFriend('The room was closed because nobody was playing.');
  },
  'room-joined': () => ui.showRoom(room('joined'), INVITES),
  'room-ready': () => ui.showRoom(room('ready'), INVITES),
  'room-lost': () => ui.showRoom(room('lost'), INVITES),
  'room-hostile': () => ui.showRoom(room('hostile'), INVITES),
  controls: () => openFromMenu('Controls'),
  settings: () => openFromMenu('Settings'),
  hud: () => match({ over: busy }),
  'hud-flip': () => match({ over: busy, view: { mySide: 1, flip: true, online: true, rtt: 43.4 } }),
  'hud-added': () =>
    match({
      over: (s) => {
        s.phase = 'play';
        s.half = 2;
        s.clock = 252;
        s.players[s.sides[0].active].stamina = 18;
        s.players[s.sides[0].active].yellow = 1;
      },
    }),
  'prompt-corner': () => match({ over: inPhase('corner') }),
  'prompt-freekick': () => match({ over: inPhase('freekick') }),
  'prompt-penalty-against': () => match({ over: inPhase('penalty', 1) }),
  'prompt-other': () => match({ over: inPhase('throwin', 1) }),
  goal: () => goalScene(10, 71),
  'goal-added': () => goalScene(10, 90, 2),
  'own-goal': () => goalScene(14, 71),
  offside: () => bannerScene('offside', 1, 20),
  yellow: () => bannerScene('yellow', 1, 14),
  red: () => bannerScene('red', 1, 14),
  'red-penalty': () => {
    bannerScene('red', 1, 14);
    emit('penalty', 0, -1);
  },
  halftime: () => bannerScene('halftime', 0, -1),
  fulltime: () => bannerScene('fulltime', 0, -1),
  pause: () => {
    match({ over: busy });
    onAction({ t: 'pause' });
  },
  'pause-online': () => {
    match({ over: busy, view: { online: true, rtt: 61 } });
    onAction({ t: 'pause' });
  },
  status: () => {
    match({ over: busy, view: { online: true, rtt: 61 } });
    ui.setStatus('Opponent disconnected. Their seat is held for 20 seconds.');
  },
  result: () => ui.showResult(cfg, finished(), { mySide: 0, flip: false, online: false, rtt: null }),
  'result-forfeit': () => {
    const s = finished();
    s.phase = 'play';
    onlineResult(s, 'Your opponent left. You win by forfeit.');
  },
  'result-lost': () => {
    const s = finished();
    s.phase = 'play';
    onlineResult(s, 'The connection to the match was lost.');
    ui.setRematch(false, 'The room is closed.');
  },
  'result-offer': () => {
    onlineResult(finished());
    ui.setRematch(true, 'Your opponent wants a rematch.');
  },
  'result-waiting': () => {
    onlineResult(finished());
    ui.setRematch(false, 'Waiting for your opponent to accept.');
  },
  toast: () => {
    ui.showMenu();
    ui.toast('The server is full. Try again in a minute.');
  },
};

function openFromMenu(label: string): void {
  ui.showMenu();
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(label));
  button?.click();
}

function onlineResult(s: GameState, note = ''): void {
  ui.showResult(cfg, s, { mySide: 1, flip: true, online: true, rtt: 40 }, note);
}

function goalScene(player: number, minute: number, added = 0): void {
  match({ over: busy });
  tweak(state);
  state.goals = [{ side: 0, player, minute, added, own: player > 10 }];
  ui.updateHud(cfg, state, info);
  emit('goal', 0, player);
}

function bannerScene(type: EventType, side: 0 | 1, player: number): void {
  match({ over: busy });
  tweak(state);
  ui.updateHud(cfg, state, info);
  emit(type, side, player);
}

/** Dusk harbour stand-in for the 3D backdrop. */
function paintBackdrop(): void {
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const g = canvas.getContext('2d')!;
  const w = canvas.width;
  const hgt = canvas.height;
  const sky = g.createLinearGradient(0, 0, 0, hgt);
  sky.addColorStop(0, '#17414c');
  sky.addColorStop(0.34, '#5b8584');
  sky.addColorStop(0.46, '#e3a765');
  sky.addColorStop(0.47, '#24505a');
  sky.addColorStop(0.55, '#1d4a3f');
  sky.addColorStop(1, '#2f7048');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, hgt);
  g.fillStyle = '#163039';
  for (let i = 0; i < 40; i++) {
    const tall = 14 + ((i * 37) % 40);
    g.fillRect((i / 40) * w, hgt * 0.465 - tall, w / 44, tall);
  }
  g.fillStyle = 'rgba(255,255,255,.05)';
  for (let i = 0; i < 12; i += 2) g.fillRect((i / 12) * w, hgt * 0.55, w / 12, hgt);
}

function frame(): void {
  if (running && !frozen) {
    const t = state.tick / 60;
    step(cfg, state, [t % 4 < 2 ? 8 : 6, 0]);
    tweak(state);
    // Drift every marker a little, so the radar shows movement even with a bare engine.
    for (const p of state.players) p.z += Math.sin(t * 1.3 + p.id) * 0.03;
  }
  if (running) ui.updateHud(cfg, state, info);
  requestAnimationFrame(frame);
}

function play(name: string): void {
  running = false;
  ui.setStatus('');
  ui.showMenu();
  (scenes[name] ?? scenes.menu)();
  select.value = name in scenes ? name : 'menu';
  select.blur();
}

for (const name of Object.keys(scenes)) select.append(new Option(name, name));
select.addEventListener('change', () => {
  location.hash = select.value;
});
window.addEventListener('hashchange', () => play(location.hash.slice(1)));
window.addEventListener('resize', paintBackdrop);
Object.assign(window, { harness: { ui, log, sounds, play, scenes: Object.keys(scenes) } });
paintBackdrop();
play(location.hash.slice(1));
requestAnimationFrame(frame);
