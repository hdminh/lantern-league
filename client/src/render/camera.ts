import * as THREE from 'three';
import { HX, HZ } from '../../../shared/constants.ts';
import type { ViewOptions } from '../contracts.ts';

interface Preset {
  dist: number;
  /** Angle above the ground, radians. */
  tilt: number;
  fov: number;
}

const PRESETS: Record<ViewOptions['camera'], Preset> = {
  broadcast: { dist: 50, tilt: 0.42, fov: 27 },
  close: { dist: 35, tilt: 0.36, fov: 27 },
  high: { dist: 62, tilt: 0.68, fov: 27 },
};

/** How far past the lines the middle of the view may let you see. */
const APRON = 6;
const MAX_LEAD = 6.5;

export interface CameraInput {
  ball: THREE.Vector3;
  vel: THREE.Vector3;
  /** Set while a goal is being celebrated: where the scorer is. */
  scorer: THREE.Vector3 | null;
  scorerVel: THREE.Vector3;
  /** Where a corner is taken, until the cross has reached the box: show the goalmouth as well as the ball. */
  corner: { x: number; z: number } | null;
  view: ViewOptions;
  dt: number;
  snap: boolean;
  /** The player asked for less motion. */
  calm: boolean;
}

export interface CameraRig {
  camera: THREE.PerspectiveCamera;
  update(input: CameraInput): void;
  idle(dt: number, calm: boolean): void;
  shake(power: number): void;
  setAspect(aspect: number): void;
}

/** Critically damped spring: smooth start, no overshoot, stable at any frame time. */
class Spring {
  value = 0;
  private speed = 0;

  set(v: number): void {
    this.value = v;
    this.speed = 0;
  }

  to(target: number, time: number, dt: number): number {
    const w = 2 / time;
    const x = w * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const gap = this.value - target;
    const push = (this.speed + w * gap) * dt;
    this.speed = (this.speed - w * push) * decay;
    this.value = target + (gap + push) * decay;
    return this.value;
  }
}

const { clamp, smoothstep } = THREE.MathUtils;

export function createCameraRig(): CameraRig {
  const camera = new THREE.PerspectiveCamera(27, 16 / 9, 1, 700);
  const x = new Spring();
  const y = new Spring();
  const z = new Spring();
  const dist = new Spring();
  const tilt = new Spring();
  const orbit = new Spring();
  const look = new THREE.Vector3();
  let started = false;
  let side = 1;
  let shakeLeft = 0;
  let clock = 0;
  /** Starts with the harbour and the sunset in view, one long stand on the left. */
  let idleAngle = 2.5;

  function update({ ball, vel, scorer, scorerVel, corner, view, dt, snap, calm }: CameraInput): void {
    const preset = PRESETS[view.camera];
    const wantSide = view.flip ? -1 : 1;
    const jump = snap || !started || wantSide !== side;
    side = wantSide;
    started = true;
    clock += dt;

    const nearGoal = smoothstep(Math.abs(ball.x), HX - 24, HX - 6);
    let tx: number;
    let ty: number;
    let tz: number;
    let td: number;
    let tt: number;
    let ta = 0;
    let time = 0.42;
    if (scorer) {
      time = 0.6;
      // The spring trails a moving target by its own time, so aim that far ahead of the runner.
      tx = scorer.x + scorerVel.x * time;
      ty = 1.15;
      // Celebrations often end on the apron, just past the line.
      tz = clamp(scorer.z + scorerVel.z * time, -HZ - 5, HZ + 5);
      td = calm ? 26 : 15;
      tt = 0.2;
      // Stay on this side of the near stand when the scorer runs to the touchline.
      const room = HZ + 3 - side * tz;
      if (calm) {
        if (room < td) tt = Math.min(0.62, Math.acos(clamp(room / td, 0, 1)));
      } else {
        // Swing towards the middle of the pitch, so that the goal end is behind the scorer: harbour or boathouse.
        // The nearer the stand, the further round, until the view runs along the touchline.
        const swing = Math.acos(clamp(room / (td * Math.cos(tt)), -1, 1));
        ta = -Math.sign(scorer.x || 1) * Math.max(0.32, swing);
      }
    } else {
      td = preset.dist * (1 - 0.1 * nearGoal * (calm ? 0 : 1));
      tt = preset.tilt;
      const halfWidth = td * Math.tan((preset.fov * Math.PI) / 360) * camera.aspect;
      const limit = Math.max(14, HX + APRON - halfWidth);
      const lead = calm ? 0.15 : 0.34;
      tx = clamp(ball.x + clamp(vel.x * lead, -MAX_LEAD, MAX_LEAD), -limit, limit);
      tz = clamp((ball.z + clamp(vel.z * lead * 0.5, -3, 3)) * 0.74, -HZ * 0.72, HZ * 0.72);
      ty = Math.min(ball.y * 0.3, 3.5);
      if (corner) {
        td *= 1.18;
        // At the far flag the goal lies low in the picture, so lift it clear of the radar.
        // At the near flag only the scoreboard is in the way.
        const far = side * corner.z < 0;
        tx = Math.sign(corner.x) * (limit + (far ? 5 : 0));
        ty = 0;
        tz = corner.z * (far ? 0.34 : 0.7);
      }
    }
    if (jump) {
      x.set(tx);
      y.set(ty);
      z.set(tz);
      dist.set(td);
      tilt.set(tt);
      orbit.set(ta);
    }
    look.set(x.to(tx, time, dt), y.to(ty, time, dt), z.to(tz, time * 1.15, dt));
    const d = dist.to(td, scorer ? 0.9 : 0.8, dt);
    const t = tilt.to(tt, 0.9, dt);
    const a = orbit.to(ta, scorer ? 1 : 1.4, dt);

    const flat = Math.cos(t) * d;
    camera.position.set(
      look.x + Math.sin(a) * flat,
      look.y + Math.sin(t) * d,
      look.z + Math.cos(a) * flat * side,
    );
    camera.fov = preset.fov;
    // Anything this close is the near stand, never the pitch. Cutting it keeps the view open.
    camera.near = Math.max(0.6, d * 0.5 - 5);
    camera.far = 700;
    camera.lookAt(look);

    if (shakeLeft > 0.001 && !calm) {
      const s = shakeLeft * d * 0.0028;
      camera.position.x += Math.sin(clock * 71) * s;
      camera.position.y += Math.sin(clock * 89 + 1.3) * s;
      camera.rotateZ(Math.sin(clock * 63) * shakeLeft * 0.0035);
    }
    shakeLeft *= Math.exp(-dt * 7);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  return {
    camera,
    update,
    idle(dt, calm) {
      started = false;
      if (!calm) idleAngle += dt * 0.035;
      camera.position.set(Math.cos(idleAngle) * 50, 6.4 + Math.sin(idleAngle * 1.7) * 1.2, Math.sin(idleAngle) * 32);
      camera.fov = 42;
      camera.near = 0.5;
      camera.far = 700;
      look.set(-Math.cos(idleAngle) * 16, 5.6, -Math.sin(idleAngle) * 12);
      camera.lookAt(look);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    },
    shake(power) {
      shakeLeft = Math.max(shakeLeft, clamp(power, 0, 1));
    },
    setAspect(aspect) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    },
  };
}
