import * as THREE from 'three';
import { DT, HX } from '../../../shared/constants.ts';
import { Act } from '../../../shared/types.ts';
import type { GameState, MatchConfig, MatchEvent } from '../../../shared/types.ts';
import type { GameRenderer, ViewOptions } from '../contracts.ts';
import { createBall } from './ball.ts';
import { createCameraRig } from './camera.ts';
import { createEffects } from './effects.ts';
import { createMarkers } from './markers.ts';
import { createPlayers } from './players.ts';
import { createStadium } from './stadium.ts';
import { duskToneMapping } from './tone.ts';

const WIPE_TIME = 0.38;
/** Seconds after a goal before the camera leaves the net and goes to the scorer. */
const NET_TIME = 0.95;
/** Most pixels drawn per frame. Beyond this a dense screen gains little and a weak graphics chip loses a lot. */
const MAX_PIXELS = 5.2e6;
/** Longest step fed to springs and particles, so a stalled tab does not explode on return. */
const MAX_DT = 0.1;

/** Full-screen cover for cuts: a diagonal wipe, or a plain fade when less motion is wanted. */
function createWipe() {
  const uniforms = { uT: { value: 1 }, uFade: { value: 0 } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uT;
      uniform float uFade;
      varying vec2 vUv;
      void main() {
        vec3 ink = vec3(0.004, 0.022, 0.03);
        vec3 amber = vec3(1.0, 0.46, 0.06);
        float edge = mix(-0.1, 1.4, uT);
        float d = vUv.x + vUv.y * 0.3 - edge;
        float cover = smoothstep(0.0, 0.004, d);
        float line = smoothstep(-0.018, -0.014, d) * (1.0 - cover);
        vec4 wipe = vec4(mix(ink, amber, line), max(cover, line));
        vec4 fade = vec4(ink, (1.0 - uT) * 0.85);
        gl_FragColor = mix(wipe, fade, uFade);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.visible = false;
  let left = 0;
  return {
    mesh,
    start(calm: boolean) {
      left = WIPE_TIME;
      uniforms.uFade.value = calm ? 1 : 0;
    },
    update(dt: number) {
      mesh.visible = left > 0;
      const t = 1 - left / WIPE_TIME;
      uniforms.uT.value = t * t * (3 - 2 * t);
      left = Math.max(0, left - dt);
    },
    stop() {
      left = 0;
      mesh.visible = false;
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

/** The game uses only GameRenderer. The render harness also needs to measure frames and find things on screen. */
export interface InspectableRenderer extends GameRenderer {
  readonly internals: { gl: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera };
}

export function createRenderer(canvas: HTMLCanvasElement): InspectableRenderer {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  gl.toneMapping = duskToneMapping();
  gl.toneMappingExposure = 1;
  gl.shadowMap.enabled = true;
  gl.autoClear = false;
  gl.info.autoReset = false;

  const scene = new THREE.Scene();
  const stadium = createStadium(scene);
  // The stadium may or may not add itself. Either way it must be in the scene once.
  if (!stadium.group.parent) scene.add(stadium.group);
  const players = createPlayers();
  const ball = createBall();
  const markers = createMarkers();
  const effects = createEffects();
  const rig = createCameraRig();
  const wipe = createWipe();
  scene.add(players.group, ball.group, markers.group, effects.group);
  markers.overlay.add(wipe.mesh);
  const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let quality: 'low' | 'high' = 'high';
  let deviceRatio = 1;
  let width = 1;
  let height = 1;
  let clock = 0;
  /** Match time of the last frame. */
  let shownTime = -1;
  let shownCut = -1;
  let hasMatch = false;
  let turfDebt = 0;
  /** A goal is given on the line, a moment before the ball meets the net. */
  let ripple: { sign: 1 | -1; z: number; power: number; wait: number } | null = null;

  /** Kept from the corner flag until the cross arrives. */
  let corner: { x: number; z: number } | null = null;

  const ballAt = new THREE.Vector3();
  const ballVel = new THREE.Vector3();
  const ballSpin = new THREE.Vector3();
  const handsAt = new THREE.Vector3();
  const activeAt = new THREE.Vector3();
  const nextAt = new THREE.Vector3();
  const scorerAt = new THREE.Vector3();
  const scorerVel = new THREE.Vector3();

  function applySize(): void {
    const densest = Math.sqrt(MAX_PIXELS / (width * height));
    gl.setPixelRatio(quality === 'high' ? Math.min(deviceRatio, 2, Math.max(1, densest)) : 1);
    gl.setSize(width, height, false);
  }

  function applyQuality(): void {
    const high = quality === 'high';
    applySize();
    if (gl.shadowMap.enabled !== high) {
      gl.shadowMap.enabled = high;
      // Shaders are compiled with or without shadow code.
      scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const one of Array.isArray(m) ? m : m ? [m] : []) one.needsUpdate = true;
      });
    }
    players.setShadows(high);
    ball.setShadows(high);
    stadium.setQuality(quality);
  }

  function show(on: boolean): void {
    players.group.visible = on;
    ball.group.visible = on;
    effects.group.visible = on;
  }

  function render(): void {
    gl.info.reset();
    gl.clear();
    gl.render(scene, rig.camera);
    gl.clearDepth();
    gl.render(markers.overlay, flat);
  }

  function spraySlides(state: GameState, dt: number): void {
    for (const p of state.players) {
      if (p.off || p.act !== Act.Slide || p.actT > p.actDur * 0.65) continue;
      const speed = Math.hypot(p.vx, p.vz);
      if (speed < 1.5) continue;
      turfDebt += dt * speed * 9;
      const n = Math.floor(turfDebt);
      if (n < 1) continue;
      turfDebt -= n;
      const ux = p.vx / speed;
      const uz = p.vz / speed;
      effects.turf(p.x + ux * 0.6, p.z + uz * 0.6, ux * speed * 0.35, uz * speed * 0.35, n);
    }
  }

  function rippleNet(dt: number): void {
    if (!ripple) return;
    ripple.wait -= dt;
    const inNet = ball.position.x * ripple.sign > HX + 1.1;
    if (!inNet && ripple.wait > 0) return;
    stadium.ripple(ripple.sign, ball.position.y, inNet ? ball.position.z : ripple.z, ripple.power);
    ripple = null;
  }

  function draw(prev: GameState, cur: GameState, alpha: number, frame: number, view: ViewOptions): void {
    const dt = Math.min(Math.max(frame, 0), MAX_DT);
    const calm = motionQuery.matches;
    clock += dt;
    const snap = cur.cut !== prev.cut || cur.cut !== shownCut;
    if (snap) {
      wipe.start(calm);
      effects.clear();
      shownCut = cur.cut;
    }
    const a = cur.cut !== prev.cut ? 1 : Math.min(1, Math.max(0, alpha));
    show(true);

    const time = (cur.tick - 1 + a) * DT;
    players.update(prev, cur, a, time, dt, snap);

    const from = prev.ball;
    const to = cur.ball;
    ballAt.set(from.x + (to.x - from.x) * a, from.y + (to.y - from.y) * a, from.z + (to.z - from.z) * a);
    ballVel.set(to.vx, to.vy, to.vz);
    // The turn is summed up over the frames, so it must stop when the match does: on pause, or while the opponent is away.
    const still = time === shownTime || (from.x === to.x && from.y === to.y && from.z === to.z && prev.tick === cur.tick);
    shownTime = time;
    if (still) ballSpin.set(0, 0, 0);
    else ballSpin.set(from.wx + (to.wx - from.wx) * a, from.wy + (to.wy - from.wy) * a, from.wz + (to.wz - from.wz) * a);
    const holder = to.owner >= 0 ? cur.players[to.owner] : null;
    const inHands = holder !== null && !holder.off && (holder.act === Act.GkHold || holder.act === Act.ThrowHold);
    if (inHands) players.hands(holder.id, handsAt);
    ball.update(ballAt, ballVel, inHands ? handsAt : null, dt, snap, rig.camera, ballSpin);

    const goal = cur.phase === 'goal' ? cur.goals[cur.goals.length - 1] : undefined;
    const scorer = goal && cur.phaseT > NET_TIME && goal.player >= 0 && !cur.players[goal.player].off ? players.position(goal.player, scorerAt) : null;
    if (goal && scorer) scorerVel.set(cur.players[goal.player].vx, 0, cur.players[goal.player].vz);
    if (cur.phase === 'corner') corner = cur.taker >= 0 ? { x: cur.spotX, z: cur.spotZ } : null;
    else if (cur.phase !== 'play' || cur.phaseT > 1.5 || to.owner >= 0 || Math.abs(to.z) < 9) corner = null;
    rig.update({ ball: ballAt, vel: ballVel, scorer, scorerVel, corner, view, dt, snap, calm });

    if (view.mySide === -1 || goal) markers.hide();
    else {
      const mine = cur.sides[view.mySide];
      const marked = (id: number) => id >= 0 && !cur.players[id].off;
      const hasActive = marked(mine.active);
      const hasNext = marked(mine.next) && mine.next !== mine.active;
      markers.update({
        active: hasActive ? players.position(mine.active, activeAt) : null,
        activeHead: hasActive ? players.headHeight(mine.active) : 0,
        heading: hasActive ? cur.players[mine.active].heading : 0,
        ball: ball.position,
        next: hasNext ? players.position(mine.next, nextAt) : null,
        nextHead: hasNext ? players.headHeight(mine.next) : 0,
        charge: mine.chargeKey !== 0 ? mine.charge : -1,
        time: calm ? 0 : clock,
        camera: rig.camera,
      });
    }

    if (!calm) spraySlides(cur, dt);
    rippleNet(dt);
    effects.update(dt);
    wipe.update(dt);
    stadium.update(dt, clock);
    render();
  }

  applyQuality();
  return {
    internals: { gl, camera: rig.camera },
    setMatch(cfg: MatchConfig) {
      players.setMatch(cfg);
      hasMatch = true;
      shownCut = -1;
      ripple = null;
      effects.clear();
    },
    draw(prev, cur, alpha, dt, view) {
      if (!hasMatch) throw new Error('setMatch must be called before draw');
      draw(prev, cur, alpha, dt, view);
    },
    drawIdle(frame) {
      const dt = Math.min(Math.max(frame, 0), MAX_DT);
      clock += dt;
      // The next match frame counts as a cut.
      shownCut = -1;
      show(false);
      markers.hide();
      wipe.stop();
      rig.idle(dt, motionQuery.matches);
      stadium.update(dt, clock);
      render();
    },
    onEvent(ev: MatchEvent) {
      const calm = motionQuery.matches;
      switch (ev.type) {
        case 'tackle':
        case 'foul':
          if (!calm) effects.turf(ev.x, ev.z, 0, 0, 8 + ev.power * 14);
          break;
        case 'kick':
          if (!calm && ev.power > 0.7) effects.turf(ev.x, ev.z, 0, 0, 5);
          break;
        case 'post':
          if (ev.power > 0.35) rig.shake(ev.power);
          break;
        case 'goal':
          ripple = { sign: ev.x >= 0 ? 1 : -1, z: ev.z, power: Math.max(0.35, ev.power), wait: 0.35 };
          break;
      }
    },
    resize(w, h, pixelRatio) {
      width = Math.max(1, Math.round(w));
      height = Math.max(1, Math.round(h));
      deviceRatio = pixelRatio;
      flat.left = -width / 2;
      flat.right = width / 2;
      flat.top = height / 2;
      flat.bottom = -height / 2;
      flat.updateProjectionMatrix();
      markers.resize(width, height);
      rig.setAspect(width / height);
      applySize();
    },
    setQuality(q) {
      if (q === quality) return;
      quality = q;
      applyQuality();
    },
    dispose() {
      players.dispose();
      ball.dispose();
      markers.dispose();
      effects.dispose();
      wipe.dispose();
      stadium.dispose();
      gl.dispose();
    },
  };
}
