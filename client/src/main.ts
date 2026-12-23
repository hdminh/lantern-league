import type { GameState, MatchConfig, MatchEvent, RoomInfo, Side } from '../../shared/types.ts';
import { Key } from '../../shared/types.ts';
import { DEFAULT_HALF_SECONDS, DT } from '../../shared/constants.ts';
import { pickKits } from '../../shared/teams.ts';
import { createAudio } from './audio/index.ts';
import type { GameRenderer, MatchViewInfo, OnlineClient, UiAction, ViewOptions } from './contracts.ts';
import { createInput } from './input.ts';
import { createLocal } from './local.ts';
import type { LocalMatch } from './local.ts';
import { createOnline, savedRoom } from './net/online.ts';
import { createRenderer } from './render/index.ts';
import { SERVER_URL, WAKE_MS, wakeServer } from './server.ts';
import { createUi, showProblem } from './ui/index.ts';

type Mode = 'menu' | 'local' | 'online';

const RECONNECTING = 'Connection lost. Reconnecting…';

const uiRoot = document.querySelector<HTMLElement>('#ui')!;
const renderer = openRenderer(document.querySelector<HTMLCanvasElement>('#game')!);
const audio = createAudio();
const ui = createUi(uiRoot, act, audio);

let mode: Mode = 'menu';
let local: LocalMatch | null = null;
let net: OnlineClient | null = null;
let cfg: MatchConfig | null = null;
let me: Side = 0;
let paused = false;
let ended = false;
let bank = 0;
let last = performance.now();
let endNote = '';
/** Last room update, which tells who is still there after a match. */
let room: RoomInfo | null = null;
/** False while the connection is being restored. */
let linked = true;
let endTimer: ReturnType<typeof setTimeout> | undefined;

const playing = (): boolean => mode !== 'menu' && !paused && !ended && !ui.capturing();
const input = createInput(playing);

function openRenderer(canvas: HTMLCanvasElement): GameRenderer {
  try {
    return createRenderer(canvas);
  } catch (err) {
    showProblem(uiRoot, 'This game needs WebGL. Turn on hardware acceleration in the browser settings, or use another browser.');
    throw err;
  }
}

const info = (): MatchViewInfo => ({
  mySide: me,
  // Side 1 watches from the other touchline, so everyone attacks to the right in the first half.
  flip: me === 1,
  online: mode === 'online',
  rtt: mode === 'online' && net ? Math.round(net.rtt()) : null,
});

function begin(next: MatchConfig, side: Side, m: Mode): void {
  clearTimeout(endTimer);
  cfg = next;
  me = side;
  mode = m;
  paused = false;
  ended = false;
  endNote = '';
  bank = 0;
  input.clear();
  renderer.setMatch(next);
  ui.setPaused(false, m === 'online');
  ui.setStatus('');
  ui.showMatch(next, info());
  audio.setAmbience(true);
}

function startLocal(next: MatchConfig): void {
  local = createLocal(next);
  begin(next, 0, 'local');
}

function toMenu(): void {
  clearTimeout(endTimer);
  mode = 'menu';
  local = null;
  cfg = null;
  paused = false;
  ended = false;
  audio.setAmbience(false);
  ui.setStatus('');
  ui.showMenu();
}

/** Addresses for invite links, best first. On localhost the server knows those in the local network. */
let shareOrigins = [location.origin];
if (SERVER_URL && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  fetch('/lan.json')
    .then((res) => (res.ok ? res.json() : []))
    .then((addresses: string[]) => {
      if (addresses.length === 0) return;
      const port = location.port ? `:${location.port}` : '';
      shareOrigins = addresses.map((address) => `${location.protocol}//${address}${port}`);
      if (room && mode === 'menu') showRoom(room);
    })
    .catch(() => {});
}

function showRoom(next: RoomInfo): void {
  ui.showRoom(next, shareOrigins.map((origin) => `${origin}${location.pathname}?room=${next.code}`));
}

const newSeed = (): number => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;

function online(): OnlineClient {
  if (net) return net;
  // Without a server the interface offers nothing that leads here.
  net = createOnline(SERVER_URL ?? '', {
    onRoom: (next) => {
      room = next;
      // Reloading the page then leads back to this room, and an invite to another one can be told apart.
      history.replaceState(null, '', `?room=${next.code}`);
      if (mode === 'menu') showRoom(next);
      else if (ended) showRematch();
    },
    onStart: (c, you) => begin(c, you, 'online'),
    onEvents: (events) => {
      for (const e of events) dispatch(e);
    },
    onPeer: (up, grace) => {
      if (!ended) ui.setStatus(up ? '' : `Opponent disconnected. Waiting ${Math.ceil(grace / 1000)} s for them to return.`);
    },
    onEnd: (reason, winner) => {
      if (reason !== 'done') endNote = stoppedNote(reason, winner);
      // Leave the final whistle on screen for a moment before the statistics.
      if (reason === 'done') endTimer = setTimeout(finish, 3000);
      else finish();
    },
    onError: (code, message) => {
      const gone = code === 'expired' || code === 'connection';
      if (mode === 'menu' && room && gone) {
        closeNet();
        forgetAddress();
        ui.showFriend(message);
        return;
      }
      ui.toast(message);
      if (code === 'replaced') {
        // The match goes on in the other tab.
        closeNet();
        forgetAddress();
        toMenu();
      } else if (gone && mode === 'online') {
        // The result screen still needs the last state, so the client stays.
        room = null;
        if (ended) showRematch();
      } else if (mode === 'menu' && !room) {
        closeNet();
        // The seat of a reloaded page is gone, but the room may still be there.
        if (code === 'expired' && invite) ui.showJoin(invite);
      }
    },
    onConnection: (up) => {
      linked = up;
      if (!ended && (mode === 'online' || room)) ui.setStatus(up ? '' : RECONNECTING);
      // Once the connection is back, the server sends the room again.
      else if (ended && !up) showRematch();
    },
    onWaking: () => ui.setWaking(),
  }, WAKE_MS);
  return net;
}

function closeNet(): void {
  net?.close();
  net = null;
  room = null;
  linked = true;
  ui.setStatus('');
}

/** Give up the seat too, so nobody waits for this player. */
function leaveNet(): void {
  net?.leave();
  closeNet();
  forgetAddress();
}

function forgetAddress(): void {
  history.replaceState(null, '', location.pathname);
}

/** Only the player who stayed hears from the server. Without a win, it was the connection that ended the match here. */
function stoppedNote(reason: 'forfeit' | 'left', winner: Side | -1): string {
  if (winner !== me) return 'The connection to the match was lost.';
  return reason === 'left'
    ? 'Your opponent left. You win by forfeit.'
    : 'Your opponent did not come back in time. You win by forfeit.';
}

/** Both players are back in the room after a match. A rematch starts once both ask for it. */
function showRematch(): void {
  if (!room) return ui.setRematch(false, 'The room is closed.');
  if (!linked) return ui.setRematch(false, RECONNECTING);
  const mine = room.players[room.you];
  const theirs = room.players[room.you === 0 ? 1 : 0];
  if (!theirs) ui.setRematch(false, endNote ? '' : 'Your opponent is no longer in the room.');
  else if (!theirs.connected) ui.setRematch(false, 'Your opponent is offline.');
  else if (mine?.ready) ui.setRematch(false, 'Waiting for your opponent to accept.');
  else ui.setRematch(true, theirs.ready ? 'Your opponent wants a rematch.' : '');
}

function act(a: UiAction): void {
  audio.unlock();
  const s = ui.settings();
  switch (a.t) {
    case 'startAi':
      // A reloaded page may still be asking for its old seat. The answer must not end this match.
      leaveNet();
      startLocal({
        seed: newSeed(),
        halfSeconds: DEFAULT_HALF_SECONDS,
        teams: [a.team, a.opponent],
        kits: pickKits(a.team, a.opponent),
        control: ['human', 'ai'],
        difficulty: a.difficulty,
        autoSwitch: [s.autoSwitch, true],
      });
      break;
    case 'createRoom':
      leaveNet();
      online().create(s.playerName, a.team, s.autoSwitch);
      break;
    case 'joinRoom':
      // The address stays, so a reload can try the invite again.
      net?.leave();
      closeNet();
      online().join(a.code, s.playerName, a.team, s.autoSwitch);
      break;
    case 'roomTeam':
      net?.setTeam(a.team);
      break;
    case 'roomReady':
      net?.setReady(a.ready);
      break;
    case 'leaveRoom':
      leaveNet();
      toMenu();
      break;
    case 'pause':
      if (mode !== 'menu' && !ended) {
        paused = true;
        input.keepRunning();
        local?.dropCharge();
        ui.setPaused(true, mode === 'online');
      }
      break;
    case 'resume':
      paused = false;
      ui.setPaused(false, mode === 'online');
      break;
    case 'quitMatch':
      if (mode === 'online') leaveNet();
      toMenu();
      break;
    case 'rematch':
      if (mode === 'online') net?.rematch();
      else if (cfg) startLocal({ ...cfg, seed: newSeed() });
      break;
    case 'settings':
      applySettings();
      break;
  }
}

function applySettings(): void {
  const s = ui.settings();
  audio.setVolume(s.volume);
  renderer.setQuality(s.quality);
  resize();
  if (mode === 'online') net?.setAutoSwitch(s.autoSwitch);
  if (local) local.cfg.autoSwitch[0] = s.autoSwitch;
}

function dispatch(e: MatchEvent): void {
  if (!cfg) return;
  renderer.onEvent(e);
  audio.onEvent(e, me);
  ui.onEvent(e, cfg);
}

function current(): { prev: GameState; cur: GameState } | null {
  return mode === 'local' && local ? local.view() : mode === 'online' && net ? net.view() : null;
}

function finish(): void {
  if (ended || !cfg) return;
  ended = true;
  const v = current();
  ui.setStatus('');
  if (v) ui.showResult(cfg, v.cur, info(), endNote || undefined);
  if (mode === 'online') showRematch();
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (mode === 'menu') {
    renderer.drawIdle(dt);
    return;
  }

  // Online play never pauses: the server keeps running, so keep sending a mask without keys.
  const frozen = mode === 'local' && paused;
  if (!frozen) {
    bank += dt;
    while (bank >= DT) {
      bank -= DT;
      const held = playing() ? input.read(me === 1) : Key.Cancel;
      if (mode === 'local' && local) {
        for (const e of local.tick(held)) dispatch(e);
      } else net?.tick(held);
    }
  }
  const v = current();
  if (!v || !cfg) return;
  const s = ui.settings();
  const view: ViewOptions = { flip: me === 1, mySide: me, camera: s.camera };
  renderer.draw(v.prev, v.cur, frozen ? 1 : bank / DT, dt, view);
  audio.update(v.cur, dt);
  ui.updateHud(cfg, v.cur, info());
  if (mode === 'local' && !ended && v.cur.phase === 'fulltime' && v.cur.phaseT > 3) finish();
}

function resize(): void {
  const low = ui.settings().quality === 'low';
  renderer.resize(window.innerWidth, window.innerHeight, low ? 1 : Math.min(window.devicePixelRatio || 1, 2));
}

window.addEventListener('resize', resize);
window.addEventListener('keydown', (e) => {
  audio.unlock();
  if (e.code !== 'Escape' || e.repeat || mode === 'menu' || ended || paused) return;
  e.preventDefault();
  // The menu listens for Escape too. Without this the same press would close it again.
  e.stopImmediatePropagation();
  act({ t: 'pause' });
}, true);
window.addEventListener('pointerdown', () => audio.unlock());
window.addEventListener('blur', () => {
  // The AI would play on against a team that gets no keys. Online the server decides, so nothing stops there.
  if (mode === 'local' && !ended && !paused) act({ t: 'pause' });
});

applySettings();
ui.showMenu();
const invite = SERVER_URL ? (new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '') : '';
// An invite to another room goes before the seat that this tab still has.
const invitedElsewhere = invite !== '' && invite !== savedRoom();
if (SERVER_URL && (invitedElsewhere || !online().tryResume())) {
  closeNet();
  if (invite) ui.showJoin(invite);
}
wakeServer();
requestAnimationFrame(frame);

// Read-only view for automated play tests in development builds.
if (import.meta.env.DEV) Object.assign(window, { __game: () => ({ mode, me, paused, ended, state: current()?.cur ?? null }) });
