/*
 * Render harness. Not part of the game.
 *   ?mode=acts&page=0     every Act code, four rows per page, five moments of each
 *   ?mode=looks           hair, kits, stances
 *   ?mode=sprint          one player running past from the side, with footprints
 *   ?mode=match           full renderer; add &flip=1, &camera=close, &quality=low, &case=...
 *                         case=corner puts a still ball at &x=51&z=32, to look along the edges of the pitch
 *   ?mode=engine          a real match, AI against AI, drawn between ticks; add &seed=3, &side=1 and the match options
 *   ?mode=idle            menu backdrop
 *   &home=, &away= and &kits=1,1 pick the clubs and their kits in every mode
 * window.harness drives it frame by frame for screenshots.
 */
import * as THREE from 'three';
import { DT, HX } from '../../shared/constants.ts';
import { cloneState, copyState, createState, step } from '../../shared/engine/index.ts';
import { TEAMS, pickKits } from '../../shared/teams.ts';
import { Act, Key } from '../../shared/types.ts';
import type { ActCode, GameState, MatchConfig, MatchEvent, PlayerState } from '../../shared/types.ts';
import type { ViewOptions } from '../src/contracts.ts';
import { createBall } from '../src/render/ball.ts';
import type { InspectableRenderer } from '../src/render/index.ts';
import { createPlayers } from '../src/render/players.ts';
import { duskToneMapping } from '../src/render/tone.ts';

const query = new URLSearchParams(location.search);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const labels = document.querySelector<HTMLDivElement>('#labels')!;
const info = document.querySelector<HTMLDivElement>('#info')!;

const teams: [string, string] = [query.get('home') ?? TEAMS[0].id, query.get('away') ?? TEAMS[1].id];
const cfg: MatchConfig = {
  seed: Number(query.get('seed') ?? 1),
  halfSeconds: 240,
  teams,
  kits: query.has('kits') ? (query.get('kits')!.split(',').map(Number) as [0 | 1, 0 | 1]) : pickKits(...teams),
  control: ['human', 'ai'],
  difficulty: 1,
  autoSwitch: [true, true],
};

/** name, code, duration, forward speed, action angle relative to heading, power */
const ACTS: [string, ActCode, number, number, number, number][] = [
  ['Move (idle)', Act.Move, 2, 0, 0, 0],
  ['Kick: pass', Act.Kick, 0.34, 0, 0, 0.3],
  ['Kick: shot', Act.Kick, 0.34, 0, 0, 1],
  ['Header', Act.Header, 0.6, 0, 0, 0.7],
  ['StandTackle', Act.StandTackle, 0.45, 0, 0, 0.5],
  ['Slide', Act.Slide, 0.9, 0, 0, 1],
  ['Stumble', Act.Stumble, 0.6, 0, 0, 0],
  ['Down', Act.Down, 1.4, 0, 0, 0],
  ['SkillSpin', Act.SkillSpin, 0.5, 0, 0.5, 0],
  ['SkillStep', Act.SkillStep, 0.45, 0, 1.2, 0],
  ['SkillBurst', Act.SkillBurst, 0.5, 8, 0, 1],
  ['SkillDrag', Act.SkillDrag, 0.5, 0, Math.PI, 0],
  ['SkillOver', Act.SkillOver, 0.56, 2, 0, 0.5],
  ['SkillRoll', Act.SkillRoll, 0.36, 2, Math.PI / 2, 0.5],
  ['SkillElastico', Act.SkillElastico, 0.46, 4, 0.8, 0.5],
  ['SkillFlick', Act.SkillFlick, 0.55, 5, 0, 0.5],
  ['SkillCruyff', Act.SkillCruyff, 0.5, 4, Math.PI, 0.5],
  ['SkillFake', Act.SkillFake, 0.42, 3, 0.6, 0.5],
  ['Trap: foot', Act.Trap, 0.32, 0, 0, 0],
  ['Trap: chest', Act.Trap, 0.32, 0, 0, 1],
  ['GkSave', Act.GkSave, 0.55, 0, Math.PI / 2, 0.6],
  ['GkDive right, high', Act.GkDive, 1, 0, Math.PI / 2, 1],
  ['GkDive left, low', Act.GkDive, 1, 0, -Math.PI / 2, 0],
  ['GkHold', Act.GkHold, 2, 0, 0, 0],
  ['GkThrow', Act.GkThrow, 0.5, 0, 0, 0.7],
  ['ThrowHold', Act.ThrowHold, 2, 0, 0, 0],
  ['ThrowRelease', Act.ThrowRelease, 0.4, 0, 0, 0.6],
  ['Celebrate', Act.Celebrate, 3, 0, 0, 0],
  ['Dejected', Act.Dejected, 3, 0, 0, 0],
];

interface Harness {
  /** Draw one frame of dt seconds. Returns facts about the frame. */
  frame(dt?: number): unknown;
  run(seconds: number, dt?: number): unknown;
  event?(ev: Partial<MatchEvent> & { type: MatchEvent['type'] }): void;
  state?: GameState;
  view?: ViewOptions;
  renderer?: InspectableRenderer;
  /** Engine mode: advance without drawing until the test passes or the time is up. Returns whether it passed. */
  until?(test: (s: GameState) => boolean, seconds?: number): boolean;
}
declare global {
  interface Window {
    harness?: Harness;
  }
}

const parkAll = (s: GameState) => {
  for (const p of s.players) p.off = true;
};
const reset = (p: PlayerState, x: number, z: number, heading: number) =>
  Object.assign(p, { x, z, heading, vx: 0, vz: 0, act: Act.Move, actT: 0, actDur: 0, actDir: heading, actPow: 0, off: false, stance: 0 });

function label(text: string, at: THREE.Vector3, camera: THREE.Camera): void {
  const v = at.clone().project(camera);
  const el = document.createElement('span');
  el.textContent = text;
  el.style.left = `${Math.max(70, ((v.x + 1) / 2) * innerWidth)}px`;
  el.style.top = `${((1 - v.y) / 2) * innerHeight}px`;
  labels.append(el);
}

/** Plain stage for looking at bodies up close. */
function stage() {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  gl.setPixelRatio(devicePixelRatio);
  gl.setSize(innerWidth, innerHeight, false);
  gl.shadowMap.enabled = true;
  gl.toneMapping = duskToneMapping();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x23484f);
  scene.add(new THREE.HemisphereLight(0xcfe4ee, 0x35583c, 1.6));
  const sun = new THREE.DirectionalLight(0xffe2b4, 2.6);
  sun.position.set(-8, 14, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14 });
  scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2f7440 }));
  ground.receiveShadow = true;
  scene.add(ground);
  const players = createPlayers();
  players.setMatch(cfg);
  players.setShadows(true);
  scene.add(players.group);
  const camera = new THREE.PerspectiveCamera(24, innerWidth / innerHeight, 0.1, 300);
  return { gl, scene, players, camera };
}

function actsMode(): Harness {
  const { gl, scene, players, camera } = stage();
  const page = Number(query.get('page') ?? 0);
  const turn = Number(query.get('turn') ?? 0.75);
  const moments = [0.08, 0.28, 0.48, 0.7, 0.9];
  const rows = ACTS.slice(page * 4, page * 4 + 4);
  const s = createState(cfg);
  parkAll(s);
  camera.position.set(0, 13, 17);
  camera.lookAt(-0.6, 0.6, 0.1);
  camera.updateMatrixWorld();
  rows.forEach(([name, act, dur, speed, rel, pow], r) => {
    const z = -4.4 + r * 2.9;
    moments.forEach((u, c) => {
      const p = s.players[r * 5 + c + (r > 1 ? 2 : 1)];
      const x = -4.4 + c * 2.35;
      reset(p, x, z, turn);
      Object.assign(p, {
        act, actDur: dur, actT: u * dur, actDir: turn + rel, actPow: pow,
        vx: Math.cos(turn) * speed, vz: Math.sin(turn) * speed,
      });
    });
    label(name, new THREE.Vector3(-6.6, 0.9, z), camera);
  });
  const draw = (dt: number) => {
    players.update(s, s, 1, s.tick * DT, dt, true);
    gl.render(scene, camera);
    return gl.info.render;
  };
  return { frame: (dt = DT) => draw(dt), run: () => draw(DT), state: s };
}

function looksMode(): Harness {
  const { gl, scene, players, camera } = stage();
  const s = createState(cfg);
  const turn = Number(query.get('turn') ?? Math.PI / 2);
  camera.position.set(0, 3.4, 13.5);
  camera.lookAt(0, 0.7, 0);
  s.players.forEach((p, i) => {
    reset(p, -5 + (i % 11), i < 11 ? 1 : -1.6, turn);
    if (i === 9) p.stance = 1;
    if (i === 10) p.stance = 2;
  });
  const ball = createBall();
  scene.add(ball.group);
  const draw = (dt: number) => {
    s.tick++;
    players.update(s, s, 1, s.tick * DT, dt, true);
    ball.update(new THREE.Vector3(0.5, 0.11, 2.2), new THREE.Vector3(), null, dt, false, camera);
    gl.render(scene, camera);
    return gl.info.render;
  };
  return { frame: (dt = DT) => draw(dt), run: () => draw(DT), state: s };
}

/** Leaves a dot wherever a boot is on the ground, so sliding feet show up as smears. */
function sprintMode(): Harness {
  const { gl, scene, players, camera } = stage();
  const speed = Number(query.get('speed') ?? 8);
  const drift = Number(query.get('drift') ?? 0); // heading minus travel direction
  const s = createState(cfg);
  parkAll(s);
  const p = s.players[10];
  reset(p, -5, 0, drift);
  p.vx = speed;
  p.stance = query.get('stance') === '2' ? 2 : 0;
  camera.position.set(0, 1.6, 11);
  camera.lookAt(0, 0.8, 0);
  const prev = cloneState(s);
  let first = true;
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.02, 8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd060 }));
  const boots = players.group.children.filter((o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh && o.count === 44);
  const boot = boots[boots.length - 1];
  const m = new THREE.Matrix4();
  const planted: { side: number; x: number; frame: number }[] = [];
  let n = 0;
  const draw = (dt: number) => {
    Object.assign(prev.players[10], p);
    if (!first) p.x += p.vx * dt;
    s.tick++;
    players.update(prev, s, 1, s.tick * DT, dt, first);
    first = false;
    n++;
    for (const side of [0, 1]) {
      boot.getMatrixAt(20 + side, m);
      // The pivot of the planted foot is the ball of the foot.
      const toe = new THREE.Vector3(0, -0.08, 0.13).applyMatrix4(m);
      if (toe.y < 0.012) {
        planted.push({ side, x: toe.x, frame: n });
        const d = dot.clone();
        d.position.set(toe.x, 0.03, toe.z + 0.4);
        scene.add(d);
      }
    }
    gl.render(scene, camera);
    return { x: p.x, planted };
  };
  return {
    frame: (dt = DT) => draw(dt),
    run: (seconds, dt = DT) => {
      let out: unknown;
      for (let t = 0; t < seconds; t += dt) out = draw(dt);
      return out;
    },
    state: s,
  };
}

async function matchMode(): Promise<Harness> {
  const { createRenderer } = await import('../src/render/index.ts');
  const renderer = createRenderer(canvas);
  renderer.setMatch(cfg);
  renderer.resize(innerWidth, innerHeight, devicePixelRatio);
  if (query.get('quality') === 'low') renderer.setQuality('low');
  const view: ViewOptions = {
    flip: query.get('flip') === '1',
    mySide: query.get('side') === '1' ? 1 : 0,
    camera: (query.get('camera') as ViewOptions['camera'] | null) ?? 'broadcast',
  };
  const s = createState(cfg);
  const kind = query.get('case') ?? 'play';
  // A busy moment: everyone moving, side 0 going forward.
  s.players.forEach((p, i) => {
    const a = i * 1.7;
    const v = [0, 2.5, 5, 7.5][i % 4];
    const forward = p.side === 0 ? 0 : Math.PI;
    p.x += Math.sin(a) * 4 + (p.side === 0 ? 14 : 8) * (p.slot === 0 ? 0 : 1);
    p.z += Math.cos(a) * 3;
    p.heading = forward + Math.sin(a) * 0.8;
    p.vx = Math.cos(p.heading) * v;
    p.vz = Math.sin(p.heading) * v;
  });
  const me = s.players[s.sides[0].active];
  Object.assign(me, { x: 9, z: 4, heading: 0.25, vx: 7, vz: 1.8 });
  Object.assign(s.players[s.sides[0].next], { x: 15, z: -7 });
  Object.assign(s.ball, { x: 9.8, z: 4.2, vx: 7, vz: 1.8 });
  if (kind === 'charge') Object.assign(s.sides[0], { chargeKey: Key.Shoot, charge: Number(query.get('charge') ?? 0.6) });
  if (kind === 'edge') Object.assign(me, { x: -30, z: 20 });
  if (kind === 'shot') Object.assign(s.ball, { x: 30, y: 0.4, z: 2, vx: 29, vy: 4, vz: -2, owner: -1, kind: 'shot' });
  if (kind === 'corner') Object.assign(s.ball, { x: Number(query.get('x') ?? 51), z: Number(query.get('z') ?? 32), vx: 0, vz: 0, owner: -1 });
  if (kind === 'goal') {
    s.phase = 'goal';
    s.phaseT = 2;
    s.goals.push({ side: 0, player: me.id, minute: 12, added: 0, own: false });
    Object.assign(me, { x: 44, z: Number(query.get('z') ?? 14), heading: 1.2, vx: 1.6, vz: 4, act: Act.Celebrate, actDur: 3 });
    Object.assign(s.ball, { x: 53.6, z: 1, vx: 0, vz: 0, owner: -1 });
    for (const p of s.players) {
      if (p.side === 1) Object.assign(p, { act: Act.Dejected, actDur: 3, vx: 0, vz: 0 });
    }
  }
  if (kind === 'slide') Object.assign(s.players[14], { x: 13, z: 3, heading: Math.PI, vx: -6, vz: 0, act: Act.Slide, actDur: 0.9, actDir: Math.PI });
  if (kind === 'hold') {
    Object.assign(s.players[0], { x: -47, z: 0, vx: 0, vz: 0, heading: 0, act: Act.GkHold, actDur: 2 });
    Object.assign(s.ball, { x: -46.6, y: 1.1, z: 0, vx: 0, vz: 0, owner: 0 });
  }

  const prev = cloneState(s);
  const draw = (dt: number) => {
    Object.assign(prev, cloneState(s));
    s.tick++;
    for (const p of s.players) {
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      // Real players stop before the boards.
      if (Math.abs(p.z) > 36) {
        p.z = Math.sign(p.z) * 36;
        p.vx = p.vz = 0;
      }
      if (p.act !== Act.Move) p.actT += dt;
    }
    s.ball.x += s.ball.vx * dt;
    s.ball.y = Math.max(0.11, s.ball.y + s.ball.vy * dt);
    if (s.ball.y > 0.11) s.ball.vy -= 10.5 * dt;
    s.ball.z += s.ball.vz * dt;
    if (Math.abs(s.ball.x) > HX + 1.6) s.ball.vx = s.ball.vz = 0;
    renderer.draw(prev, s, 1, dt, view);
    return { x: s.ball.x };
  };
  return {
    frame: (dt = DT) => draw(dt),
    run: (seconds, dt = DT) => {
      let out: unknown;
      for (let t = 0; t < seconds; t += dt) out = draw(dt);
      return out;
    },
    event: (ev) => renderer.onEvent({ id: 1, side: 0, player: -1, x: 0, z: 0, power: 1, ...ev }),
    state: s,
    view,
    renderer,
  };
}

/** The game loop without a player: fixed ticks, drawing in between, and real events. */
async function engineMode(): Promise<Harness> {
  const { createRenderer } = await import('../src/render/index.ts');
  const renderer = createRenderer(canvas);
  const match: MatchConfig = { ...cfg, control: ['ai', 'ai'] };
  renderer.setMatch(match);
  renderer.resize(innerWidth, innerHeight, devicePixelRatio);
  if (query.get('quality') === 'low') renderer.setQuality('low');
  const view: ViewOptions = {
    flip: query.get('flip') === '1',
    mySide: query.get('side') === '1' ? 1 : 0,
    camera: (query.get('camera') as ViewOptions['camera'] | null) ?? 'broadcast',
  };
  const cur = createState(match);
  const prev = cloneState(cur);
  let bank = 0;
  const tick = (loud: boolean) => {
    copyState(prev, cur);
    const events: MatchEvent[] = [];
    step(match, cur, [0, 0], events);
    if (loud) for (const e of events) renderer.onEvent(e);
  };
  const draw = (dt: number) => {
    bank += dt;
    while (bank >= DT) {
      bank -= DT;
      tick(true);
    }
    renderer.draw(prev, cur, bank / DT, dt, view);
    return { tick: cur.tick, phase: cur.phase, x: cur.ball.x, z: cur.ball.z };
  };
  return {
    frame: (dt = DT) => draw(dt),
    run: (seconds, dt = DT) => {
      let out: unknown;
      for (let t = 0; t < seconds; t += dt) out = draw(dt);
      return out;
    },
    until: (test, seconds = 480) => {
      for (let i = 0; i < seconds * 60; i++) {
        if (test(cur)) return true;
        tick(false);
      }
      return false;
    },
    event: (ev) => renderer.onEvent({ id: 1, side: 0, player: -1, x: 0, z: 0, power: 1, ...ev }),
    state: cur,
    view,
    renderer,
  };
}

async function idleMode(): Promise<Harness> {
  const { createRenderer } = await import('../src/render/index.ts');
  const renderer = createRenderer(canvas);
  renderer.resize(innerWidth, innerHeight, devicePixelRatio);
  return {
    frame: (dt = DT) => renderer.drawIdle(dt),
    run: (seconds, dt = 0.1) => {
      for (let t = 0; t < seconds; t += dt) renderer.drawIdle(dt);
      return null;
    },
    renderer,
  };
}

const mode = query.get('mode') ?? 'acts';
const modes: Record<string, () => Harness | Promise<Harness>> = { acts: actsMode, looks: looksMode, sprint: sprintMode, match: matchMode, engine: engineMode, idle: idleMode };
window.harness = await modes[mode]();
info.textContent = location.search || '?mode=acts';
window.harness.frame();
// Vectors for code typed into the console, for example to project a player onto the screen.
Object.assign(window, { THREE });

if (query.get('live') === '1') {
  let last = performance.now();
  const loop = (now: number) => {
    window.harness?.frame((now - last) / 1000);
    last = now;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
