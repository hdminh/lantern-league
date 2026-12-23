import * as THREE from 'three';
import { BALL_R } from '../../../shared/constants.ts';
import { softShadowMaterial } from './players.ts';

/** Drawn larger than the real ball so it reads from the stand. Up close it is nearly life size. */
const DRAW_R = BALL_R * 1.2;
/** From far away it grows to this share of the screen height, but never beyond MAX_GROWTH. */
const MIN_SCREEN = 0.0158;
const MAX_GROWTH = 1.9;
/** Dark edge around the ball, as a share of its radius. It parts the ball from lines, socks and boots. */
const OUTLINE = 0.15;
const INK = '#0b2a36';
const TRAIL_POINTS = 18;
const TRAIL_TIME = 0.2;
const TRAIL_MIN_SPEED = 15;
const TRAIL_FULL_SPEED = 27;

export interface BallView {
  group: THREE.Group;
  /** Centre of the ball as drawn. */
  position: THREE.Vector3;
  /**
   * held is the point between a player's hands, or null when the ball is free. spin is the angular velocity in radians
   * per second about the world axes, zero while the match stands still.
   */
  update(at: THREE.Vector3, vel: THREE.Vector3, held: THREE.Vector3 | null, dt: number, snap: boolean, camera: THREE.PerspectiveCamera, spin?: THREE.Vector3): void;
  setShadows(on: boolean): void;
  dispose(): void;
}

/** Six curved ribs running pole to pole, like the frame of a paper lantern. Ink on cream only: amber means "marker". */
function panelTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (c) {
    c.fillStyle = '#fbf7ec';
    c.fillRect(0, 0, w, h);
    const ribs = 6;
    const bend = (v: number) => Math.sin(v * Math.PI * 2) * 26;
    for (let i = -1; i <= ribs; i++) {
      const x = (i * w) / ribs;
      // Broad and narrow ribs in turn, so the roll can be seen from the stand.
      const wide = i % 2 === 0 ? 11 : 4;
      c.fillStyle = INK;
      c.beginPath();
      for (let s = 0; s <= 32; s++) c.lineTo(x + bend(s / 32) + wide * (0.8 + Math.sin((s / 32) * Math.PI)), (s / 32) * h);
      for (let s = 32; s >= 0; s--) c.lineTo(x + bend(s / 32) - wide * (0.8 + Math.sin((s / 32) * Math.PI)), (s / 32) * h);
      c.fill();
    }
    c.strokeStyle = 'rgba(20,40,50,0.4)';
    c.lineWidth = 2;
    for (const y of [h * 0.3, h * 0.7]) {
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(w, y);
      c.stroke();
    }
  }
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

export function createBall(): BallView {
  const group = new THREE.Group();
  const map = panelTexture();
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.45, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.38 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(DRAW_R, 24, 16), material);
  const outline = new THREE.Mesh(ball.geometry, new THREE.MeshBasicMaterial({ color: INK, side: THREE.BackSide, toneMapped: false }));
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), softShadowMaterial());
  shadow.renderOrder = 1;

  const trailGeo = new THREE.BufferGeometry();
  const verts = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const colors = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage);
  trailGeo.setAttribute('position', verts);
  trailGeo.setAttribute('color', colors);
  const index: number[] = [];
  for (let i = 0; i < TRAIL_POINTS - 1; i++) {
    const k = i * 2;
    index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  trailGeo.setIndex(index);
  const trailMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const trail = new THREE.Mesh(trailGeo, trailMat);
  trail.frustumCulled = false;
  trail.renderOrder = 3;
  group.add(ball, outline, shadow, trail);

  const position = new THREE.Vector3();
  const last = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const move = new THREE.Vector3();
  const side = new THREE.Vector3();
  const toEye = new THREE.Vector3();
  const free = new THREE.Vector3();
  /** Radius as drawn in this frame. */
  let radius = DRAW_R;
  /** Recent centres, newest first, each with its age in seconds. */
  const history = Array.from({ length: TRAIL_POINTS }, () => ({ p: new THREE.Vector3(), age: 9 }));

  function drawTrail(speed: number, dt: number, eye: THREE.Vector3): void {
    for (const h of history) h.age += dt;
    const newest = history.pop();
    if (newest) {
      newest.p.copy(position);
      newest.age = 0;
      history.unshift(newest);
    }
    const strength = THREE.MathUtils.smoothstep(speed, TRAIL_MIN_SPEED, TRAIL_FULL_SPEED) * 0.55;
    trail.visible = strength > 0.01 || history.some((h, i) => i > 0 && h.age < TRAIL_TIME && h.p.distanceTo(position) > 1.5);
    if (!trail.visible) return;
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const h = history[i];
      const near = history[Math.max(0, i - 1)].p;
      const far = history[Math.min(TRAIL_POINTS - 1, i + 1)].p;
      const life = Math.max(0, 1 - h.age / TRAIL_TIME);
      side.subVectors(near, far).cross(toEye.subVectors(eye, h.p));
      if (side.lengthSq() < 1e-8) side.set(0, 1, 0);
      side.normalize().multiplyScalar(radius * 0.85 * life);
      verts.setXYZ(i * 2, h.p.x + side.x, h.p.y + side.y, h.p.z + side.z);
      verts.setXYZ(i * 2 + 1, h.p.x - side.x, h.p.y - side.y, h.p.z - side.z);
      const alpha = Math.max(strength, 0.12) * life * life;
      colors.setXYZW(i * 2, 1, 0.9, 0.68, alpha);
      colors.setXYZW(i * 2 + 1, 1, 0.9, 0.68, alpha);
    }
    verts.needsUpdate = true;
    colors.needsUpdate = true;
  }

  return {
    group,
    position,
    update(at, vel, held, dt, snap, camera, spin) {
      const eye = camera.position;
      const screen = 2 * eye.distanceTo(at) * Math.tan((camera.fov * Math.PI) / 360);
      radius = THREE.MathUtils.clamp((screen * MIN_SCREEN) / 2, DRAW_R, DRAW_R * MAX_GROWTH);
      ball.scale.setScalar(radius / DRAW_R);
      outline.scale.setScalar((radius / DRAW_R) * (1 + OUTLINE));
      free.copy(at);
      // The drawn ball is bigger, so lift it to keep it resting on the turf.
      free.y = Math.max(at.y + (radius - BALL_R), radius);
      // Ease the ball in and out of the hands instead of jumping to them.
      const k = snap ? 1 : 1 - Math.exp(-dt / 0.05);
      if (held) offset.lerp(toEye.subVectors(held, free), k);
      else offset.multiplyScalar(1 - k);
      position.copy(free).add(offset);

      move.subVectors(position, last);
      if (snap || move.length() > 6) {
        for (const h of history) {
          h.p.copy(position);
          h.age = 9;
        }
      } else if (!held && spin) {
        // The real spin, whatever the path: a sliding ball lags behind a rolling one, and backspin turns against the flight.
        const rate = spin.length();
        if (rate > 1e-3) {
          axis.copy(spin).divideScalar(rate);
          ball.quaternion.premultiply(turn.setFromAxisAngle(axis, rate * dt)).normalize();
        }
      }
      last.copy(position);
      ball.position.copy(position);
      outline.position.copy(position);

      const height = Math.max(0, position.y - radius);
      shadow.position.set(position.x, 0.022, position.z);
      shadow.scale.setScalar(radius * (3.6 + Math.min(height, 12) * 0.35));
      (shadow.material as THREE.MeshBasicMaterial).opacity = 1 / (1 + height * 0.16);
      drawTrail(held ? 0 : vel.length(), dt, eye);
    },
    setShadows(on) {
      ball.castShadow = on;
    },
    dispose() {
      ball.geometry.dispose();
      shadow.geometry.dispose();
      const m = shadow.material as THREE.MeshBasicMaterial;
      m.map?.dispose();
      m.dispose();
      outline.material.dispose();
      material.dispose();
      map.dispose();
      trailGeo.dispose();
      trailMat.dispose();
      group.removeFromParent();
    },
  };
}
