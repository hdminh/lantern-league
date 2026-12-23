import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GOAL_H, GRAVITY, KICK_DUR, KICK_WINDUP } from '../../../shared/constants.ts';
import { Act, isSkill } from '../../../shared/types.ts';
import type { GameState, Kit, MatchConfig, PlayerInfo, PlayerState } from '../../../shared/types.ts';
import { handsAt } from '../../../shared/engine/keeper.ts';
import { getTeam } from '../../../shared/teams.ts';

/*
 * Model space: the athlete faces +z, up is +y and the left hand is on +x.
 * Every body part is an InstancedMesh shared by all 22 players. Only the torso is one mesh per
 * player, because each has its own cell in the shirt atlas.
 */

const COUNT = 22;
const BLEND_TIME = 0.08;

/* ------------------------------ Proportions ------------------------------ */

const HIP_X = 0.095;
const THIGH = 0.43;
const SHIN = 0.42;
const ANKLE = 0.08;
const TOE = 0.13;
const STAND = 0.905;
const TORSO_Y = 0.07;
const SHOULDER_X = 0.2;
const SHOULDER_Y = 0.42;
const NECK_Y = 0.49;
const UPPER_ARM = 0.27;
const FOREARM = 0.25;
/** From the elbow to the middle of the hand. */
const HAND = FOREARM + 0.035;

/* ----------------------------- Small helpers ----------------------------- */

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (lo: number, hi: number, v: number) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Keyframes as [time, value, time, value, ...] with eased segments. */
type Track = readonly number[];

function key(track: Track, t: number): number {
  if (t <= track[0]) return track[1];
  for (let i = 2; i < track.length; i += 2) {
    if (t < track[i]) return mix(track[i - 1], track[i + 1], ease(track[i - 2], track[i], t));
  }
  return track[track.length - 1];
}

/* ---------------------------------- Pose --------------------------------- */

/** A pose is a flat vector, so blending two poses is a plain lerp. */
type Pose = Float32Array;

const HX_ = 0; // hips, metres in root space
const HY_ = 1;
const HZ_ = 2;
const PITCH = 3; // whole body about the hips, + is forward
const ROLL = 4; // + tips to the right
const YAW = 5; // + turns left
const T_PITCH = 6;
const T_ROLL = 7;
const T_TWIST = 8;
const N_PITCH = 9;
const N_YAW = 10;
const ARM_L = 11; // flex (forward), abduct (outward), twist (inward), elbow
const ARM_R = 15;
const LEG_L = 19; // flex (forward), abduct (outward), knee, ankle (+ is toe down)
const LEG_R = 23;
const TURN_L = 27; // foot, + is toes outward
const TURN_R = 28;
const CHANNELS = 29;

const MIRROR_SIGN = [HX_, ROLL, YAW, T_ROLL, T_TWIST, N_YAW] as const;

function mirror(p: Pose): void {
  for (const c of MIRROR_SIGN) p[c] = -p[c];
  for (let i = 0; i < 4; i++) {
    const a = p[ARM_L + i];
    p[ARM_L + i] = p[ARM_R + i];
    p[ARM_R + i] = a;
    const l = p[LEG_L + i];
    p[LEG_L + i] = p[LEG_R + i];
    p[LEG_R + i] = l;
  }
  const turn = p[TURN_L];
  p[TURN_L] = p[TURN_R];
  p[TURN_R] = turn;
}

function limb(p: Pose, at: number, a: number, b: number, c: number, d: number): void {
  p[at] = a;
  p[at + 1] = b;
  p[at + 2] = c;
  p[at + 3] = d;
}

function mixPose(out: Pose, to: Pose, w: number): void {
  for (let i = 0; i < CHANNELS; i++) out[i] = mix(out[i], to[i], w);
}

/**
 * Two-bone IK. Puts the sole of one foot at (x, y, z) in root space, whatever the body is doing.
 * side is +1 for left, -1 for right. footPitch above 0 lifts the heel and pivots on the toe.
 */
function plant(p: Pose, side: 1 | -1, x: number, y: number, z: number, footPitch: number): void {
  const sinF = Math.sin(footPitch);
  const cosF = Math.cos(footPitch);
  let tx = x - p[HX_];
  let ty = y + ANKLE * cosF + TOE * sinF - p[HY_];
  let tz = z + TOE + ANKLE * sinF - TOE * cosF - p[HZ_];
  // Undo the body rotation (yaw, then pitch, then roll) to get into hip space.
  let c = Math.cos(p[YAW]);
  let s = Math.sin(p[YAW]);
  [tx, tz] = [tx * c - tz * s, tx * s + tz * c];
  c = Math.cos(p[PITCH]);
  s = Math.sin(p[PITCH]);
  [ty, tz] = [ty * c + tz * s, tz * c - ty * s];
  c = Math.cos(p[ROLL]);
  s = Math.sin(p[ROLL]);
  [tx, ty] = [tx * c + ty * s, ty * c - tx * s];
  tx -= side * HIP_X;

  const down = Math.hypot(tx, ty);
  const reach = clamp(Math.hypot(down, tz), 0.16, THIGH + SHIN - 0.003);
  const atHip = Math.acos(clamp((THIGH * THIGH + reach * reach - SHIN * SHIN) / (2 * THIGH * reach), -1, 1));
  const atKnee = Math.acos(clamp((THIGH * THIGH + SHIN * SHIN - reach * reach) / (2 * THIGH * SHIN), -1, 1));
  const flex = Math.atan2(tz, down) + atHip;
  const knee = Math.PI - atKnee;
  limb(p, side === 1 ? LEG_L : LEG_R, flex, side * Math.atan2(tx, -ty), knee, footPitch + flex - knee - p[PITCH]);
}

/** plant() with a weight: 0 leaves the leg as it is, 1 puts the foot there. turn opens the foot outwards. */
function footing(p: Pose, side: 1 | -1, x: number, y: number, z: number, pitch: number, w: number, turn = 0): void {
  if (w <= 0) return;
  const leg = side === 1 ? LEG_L : LEG_R;
  const foot = side === 1 ? TURN_L : TURN_R;
  const was = p.slice(leg, leg + 4);
  plant(p, side, x, y, z, pitch);
  for (let i = 0; i < 4; i++) p[leg + i] = mix(was[i], p[leg + i], w);
  p[foot] = mix(p[foot], turn, w);
}

/**
 * Bring one foot to the ball and leave the rest of the pose alone. The ankle stops `behind` the ball and `beside` it on
 * the foot's own side, with the sole at height up. With turn the inside of the foot meets the ball.
 */
function footToBall(p: Pose, side: 1 | -1, ball: THREE.Vector3, w: number, up: number, behind: number, beside = 0, turn = 0, pitch = 0): void {
  const x = clamp(ball.x + side * beside, side * HIP_X - 0.5, side * HIP_X + 0.5);
  footing(p, side, x, up, clamp(ball.z - behind, -0.55, 0.62), pitch, w, turn);
}

const at = new THREE.Vector3();
const bent = new THREE.Vector3();
const side3 = new THREE.Vector3();
const euler = new THREE.Euler();
const spin = new THREE.Quaternion();

/** Euler angles of the body and the torso, in the order the rig uses. */
const bodyTurn = (p: Pose) => euler.set(p[PITCH], p[YAW], p[ROLL], 'YXZ');
const torsoTurn = (p: Pose) => euler.set(p[T_PITCH], p[T_TWIST], p[T_ROLL], 'YXZ');

/** Two-bone IK for an arm. Puts the middle of one hand at a point in root space, elbow out and down. */
function reach(p: Pose, side: 1 | -1, x: number, y: number, z: number): void {
  at.set(x - p[HX_], y - p[HY_], z - p[HZ_]).applyQuaternion(spin.setFromEuler(bodyTurn(p)).invert());
  at.y -= TORSO_Y;
  at.applyQuaternion(spin.setFromEuler(torsoTurn(p)).invert());
  at.x -= side * SHOULDER_X;
  at.y -= SHOULDER_Y;
  const far = clamp(at.length(), 0.14, UPPER_ARM + HAND - 0.003);
  at.normalize();
  const elbow = Math.acos(clamp((far * far - UPPER_ARM * UPPER_ARM - HAND * HAND) / (2 * UPPER_ARM * HAND), -1, 1));
  /** Between the upper arm and the straight line to the hand. */
  const lag = Math.atan2(HAND * Math.sin(elbow), UPPER_ARM + HAND * Math.cos(elbow));
  // Overhead the elbows come round to the front.
  const over = Math.max(0, at.y);
  bent.set(side * 0.2 * (1 - over), -0.6, -0.5 + 1.5 * over);
  bent.addScaledVector(at, -bent.dot(at)).normalize();
  side3.crossVectors(at, bent);
  // Rows of the arm's rotation matrix that the Euler angles are read from.
  const c = Math.cos(lag);
  const s = Math.sin(lag);
  let flex = -Math.atan2(-c * at.z - s * bent.z, s * at.z - c * bent.z);
  let turn = Math.asin(clamp(-side3.z, -1, 1));
  let out = Math.atan2(side3.y, side3.x);
  if (Math.abs(out) > Math.PI / 2) {
    // The same rotation, written as an arm raised to the front like in all other poses. That blends better.
    out -= Math.sign(out) * Math.PI;
    turn = wrap(Math.PI - turn);
    flex = wrap(flex + Math.PI);
  }
  if (flex < -1.7) flex += 2 * Math.PI;
  limb(p, side === 1 ? ARM_L : ARM_R, flex, side * out, -side * turn, elbow);
}

/** What the gloves have to touch: a point in root space, and how much the arms obey. */
interface Grab {
  point: THREE.Vector3;
  w: number;
}

/** Half the gap between the gloves. A ball fits in. */
const GLOVES = 0.095;

/** A point between the shoulders, x to the left of the middle, as seen from the hips. */
function shoulder(p: Pose, x: number, out: THREE.Vector3): THREE.Vector3 {
  out.set(x, SHOULDER_Y, 0).applyEuler(torsoTurn(p));
  out.y += TORSO_Y;
  return out.applyEuler(bodyTurn(p));
}

/** From the point between the gloves to the left one. They lie side by side across the line of the arms. */
function gloveGap(p: Pose, g: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  shoulder(p, 0, at);
  at.set(g.x - p[HX_] - at.x, g.y - p[HY_] - at.y, g.z - p[HZ_] - at.z).normalize();
  out.set(1, 0, 0).applyEuler(bodyTurn(p));
  return out.addScaledVector(at, -out.dot(at)).normalize().multiplyScalar(GLOVES);
}

/** Both hands to one point, a ball's width apart. */
function grasp(p: Pose, g: Grab): void {
  if (g.w <= 0) return;
  const was = p.slice(ARM_L, ARM_L + 8);
  const { x, y, z } = g.point;
  const { x: ax, y: ay, z: az } = gloveGap(p, g.point, side3);
  reach(p, 1, x + ax, y + ay, z + az);
  reach(p, -1, x - ax, y - ay, z - az);
  for (let i = 0; i < 8; i++) p[ARM_L + i] = mix(was[i], p[ARM_L + i], g.w);
}

/** Where the ankle is in root space. */
function ankle(p: Pose, side: 1 | -1, out: THREE.Vector3): THREE.Vector3 {
  const leg = side === 1 ? LEG_L : LEG_R;
  const shin = p[leg] - p[leg + 2];
  const down = THIGH * Math.cos(p[leg]) + SHIN * Math.cos(shin);
  const wide = side * p[leg + 1];
  out.set(side * HIP_X + down * Math.sin(wide), -down * Math.cos(wide), THIGH * Math.sin(p[leg]) + SHIN * Math.sin(shin)).applyEuler(bodyTurn(p));
  return out.set(out.x + p[HX_], out.y + p[HY_], out.z + p[HZ_]);
}

/**
 * Draw the foot of a lying or falling player in under him: w = 0 leaves it where it is, 1 puts it at (x, z) on the
 * ground. On the way it never goes into the turf.
 */
function drawIn(p: Pose, side: 1 | -1, x: number, z: number, pitch: number, w: number): void {
  const from = ankle(p, side, at);
  if (w <= 0 && from.y >= 0.07) return;
  const bend = side === 1 ? LEG_L + 3 : LEG_R + 3;
  const was = p[bend];
  plant(p, side, mix(from.x, x, w), mix(Math.max(from.y, 0.07) - ANKLE, 0, w), mix(from.z, z, w), pitch * w);
  p[bend] = mix(was, p[bend], w);
}

/** Move the hips so that arms of the given length take the hands to g. The angles of the body stay. */
function hangFrom(p: Pose, g: THREE.Vector3, arm: number): void {
  for (let n = 0; n < 4; n++) {
    const m = shoulder(p, 0, at);
    const drop = clamp(g.y - p[HY_] - m.y, -arm * 0.97, arm * 0.97);
    p[HY_] = g.y - m.y - drop;
    const flat = Math.hypot(g.x, g.z) || 1;
    const ux = g.x / flat;
    const uz = g.z / flat;
    const along = flat - (m.x * ux + m.z * uz) - Math.sqrt(arm * arm - drop * drop);
    p[HX_] = ux * along;
    p[HZ_] = uz * along;
    // One shoulder can be further away than the other. Then the whole body has to come closer.
    let far = 0;
    gloveGap(p, g, side3);
    for (const side of [-1, 1]) {
      shoulder(p, side * SHOULDER_X, at);
      far = Math.max(far, Math.hypot(g.x + side * side3.x - p[HX_] - at.x, g.y + side * side3.y - p[HY_] - at.y, g.z + side * side3.z - p[HZ_] - at.z));
    }
    const over = far - (UPPER_ARM + HAND - 0.005);
    if (over <= 0) return;
    arm = Math.max(0.2, arm - over * 1.1);
  }
}

/* ------------------------------- Locomotion ------------------------------ */

interface Motion {
  id: number;
  /** Local velocity: forward and to the left. */
  fwd: number;
  left: number;
  speed: number;
  /** Gait phase in cycles, from distance covered. */
  phase: number;
  time: number;
  stance: 0 | 1 | 2;
  /** 0..1, keeper set for a shot. */
  ready: number;
  lookYaw: number;
  /** The ball in root space: left, up, forward. */
  ball: THREE.Vector3;
  /** The foot that leads the action: 1 right, -1 left. Noted when the action began, because a touch can change it. */
  lead: 1 | -1;
  /** Seconds since the last touch and the foot that made it. */
  touchT: number;
  foot: 1 | -1;
  /** Where the keeper's hands belong, filled by the pose. */
  grab: Grab;
  /** The last dive of a keeper: seconds into it, world angle and height. The time is below 0 when there was none. */
  dive: Dive;
  /** Where the gloves meet the ball in a standing save, in root space. */
  save: THREE.Vector3;
  scale: number;
  heading: number;
}

interface Dive {
  t: number;
  dir: number;
  pow: number;
  /** 1 to his right, -1 to his left. */
  side: 1 | -1;
}

/** Distance covered in one full cycle (two steps) for a 1.8 m athlete. Sideways steps are short, so the legs do not cross. */
const cycleLength = (speed: number, left: number) =>
  (0.95 + 0.37 * speed) * (1 - 0.5 * Math.min(1, Math.abs(left) / Math.max(speed, 0.5)));

const run01 = (speed: number) => ease(1.2, 7.8, speed);

function step(p: Pose, side: 1 | -1, q: number, m: Motion, moving: number, width: number): void {
  const run = run01(m.speed);
  const duty = mix(0.6, 0.29, run);
  // The planted foot travels back exactly as fast as the body moves on, so it stays still in the world.
  const travel = duty * cycleLength(m.speed, m.left);
  const front = travel * 0.42;
  const back = travel * -0.58;
  let along: number;
  let height = 0;
  let pitch: number;
  if (q < duty) {
    const s = q / duty;
    along = mix(front, back, s);
    pitch = ease(0.5, 1, s) * mix(0.55, 0.85, run) - (1 - ease(0, 0.18, s)) * 0.16;
  } else {
    const s = (q - duty) / (1 - duty);
    along = mix(back, front, ease(0, 1, s));
    height = Math.sin(Math.PI * Math.pow(s, 0.85)) * mix(0.07, 0.3, run);
    pitch = mix(mix(0.55, 0.85, run) + Math.sin(Math.PI * Math.min(1, s * 1.5)) * 0.5 * run, -0.16, ease(0.25, 1, s));
  }
  const speed = Math.max(m.speed, 0.001);
  const x = side * mix(width, width * 0.72, run) + (along * m.left * moving) / speed;
  const z = side * 0.035 * (1 - moving) + (along * m.fwd * moving) / speed;
  plant(p, side, x, height * moving, z, pitch * moving);
}

/** Idle, jog, sprint, backpedal and strafe, plus the shield, jockey and keeper-ready stances. */
function poseMove(p: Pose, m: Motion): void {
  const moving = ease(0.12, 1.1, m.speed);
  const run = run01(m.speed);
  const forward = clamp(m.fwd / Math.max(m.speed, 0.5), -1, 1);
  const jockey = m.stance === 2 ? 1 : 0;
  const shield = m.stance === 1 ? 1 : 0;
  const crouch = Math.max(jockey, shield * 0.8, m.ready);
  const breath = Math.sin(m.time * 1.7 + m.id * 1.9);
  const sway = Math.sin(m.time * 0.9 + m.id * 2.3) * (1 - moving);
  const duty = mix(0.6, 0.29, run);
  const beat = Math.cos(4 * Math.PI * (m.phase - duty / 2));

  p.fill(0);
  p[HX_] = sway * 0.018;
  p[HY_] = STAND - 0.035 * run - 0.1 * crouch - beat * moving * mix(0.012, 0.035, run) + breath * 0.003;
  p[T_PITCH] = 0.03 + moving * forward * mix(0.05, 0.3, run) + crouch * 0.24 - shield * 0.3 + breath * 0.012;
  p[T_ROLL] = -sway * 0.02 + (m.left / Math.max(m.speed, 1)) * 0.06 * moving;
  p[N_PITCH] = -p[T_PITCH] * 0.7;

  // The left foot lands at phase 0, so that leg is furthest forward there and the left arm is back.
  const swing = Math.cos(2 * Math.PI * (m.phase - 0.04)) * moving;
  const amp = mix(0.32, 0.95, run) * mix(0.45, 1, Math.abs(forward)) * (1 - crouch * 0.6);
  p[T_TWIST] = -swing * mix(0.08, 0.24, run);
  p[N_YAW] = clamp(m.lookYaw - p[T_TWIST], -1.1, 1.1);
  const bend = mix(0.3, mix(0.75, 1.5, run), moving);
  const out = mix(0.15, 0.2, run);
  limb(p, ARM_L, -swing * amp + 0.06, out, 0.1, bend - swing * 0.25);
  limb(p, ARM_R, swing * amp + 0.06, out, 0.1, bend + swing * 0.25);

  if (jockey > 0) {
    limb(p, ARM_L, 0.35 - swing * 0.2, 0.62, 0, 0.75);
    limb(p, ARM_R, 0.35 + swing * 0.2, 0.62, 0, 0.75);
  } else if (shield > 0) {
    // One arm out to feel the opponent, weight dropped behind the ball.
    limb(p, ARM_L, -0.35, 1.05, 0, 0.7);
    limb(p, ARM_R, 0.3, 0.7, 0, 0.9);
  } else if (m.ready > 0) {
    for (const arm of [ARM_L, ARM_R]) {
      p[arm] = mix(p[arm], 0.55, m.ready);
      p[arm + 1] = mix(p[arm + 1], 0.42, m.ready);
      p[arm + 3] = mix(p[arm + 3], 0.85, m.ready);
    }
  }

  const width = mix(0.125, 0.215, crouch);
  const q = m.phase - Math.floor(m.phase);
  step(p, 1, q, m, moving, width);
  step(p, -1, q < 0.5 ? q + 0.5 : q - 0.5, m, moving, width);
}

/* --------------------------------- Actions ------------------------------- */

const KICK_HIP: Track = [0, -0.3, 0.05, -0.95, 0.1, 0.3, 0.17, 1.3, 0.25, 0.85, 0.34, 0.15];
const KICK_KNEE: Track = [0, 0.6, 0.05, 1.55, 0.1, 0.3, 0.17, 0.12, 0.25, 0.3, 0.34, 0.3];
const KICK_TWIST: Track = [0, 0.1, 0.06, 0.38, 0.1, 0.05, 0.2, -0.4, 0.34, -0.05];
const KICK_LEAN: Track = [0, 0.05, 0.06, -0.14, 0.1, 0.12, 0.2, 0.3, 0.34, 0.1];

function poseKick(p: Pose, t: number, dur: number, pow: number): void {
  // The strike is pinned to the moment the ball leaves. Only the follow-through stretches.
  const rest = Math.max(dur - KICK_WINDUP, 0.05) / (KICK_DUR - KICK_WINDUP);
  const k = t < KICK_WINDUP ? t : KICK_WINDUP + (t - KICK_WINDUP) / rest;
  const amp = mix(0.6, 1.12, pow);
  p[HY_] = key([0, 0.86, 0.1, 0.85, 0.2, 0.9, 0.34, 0.89], k);
  p[HZ_] = 0;
  p[T_PITCH] = key(KICK_LEAN, k) * amp;
  p[T_TWIST] = key(KICK_TWIST, k) * amp;
  p[T_ROLL] = -0.1 * amp;
  p[N_PITCH] = 0.22;
  p[N_YAW] = -p[T_TWIST] * 0.8;
  limb(p, ARM_L, key([0, 0, 0.06, -0.6, 0.18, 0.9, 0.34, 0.2], k) * amp, key([0, 0.4, 0.08, 1.15, 0.34, 0.4], k), 0, 0.4);
  limb(p, ARM_R, key([0, 0, 0.06, 0.35, 0.18, -0.75, 0.34, 0], k) * amp, key([0, 0.3, 0.1, 0.6, 0.34, 0.25], k), 0, 0.55);
  plant(p, 1, 0.11, 0, key([0, 0.16, 0.1, 0.06, 0.34, -0.12], k), key([0.12, 0, 0.24, 0.35, 0.34, 0.1], k));
  limb(p, LEG_R, key(KICK_HIP, k) * amp, 0.06, key(KICK_KNEE, k), key([0, 0.5, 0.17, 0.5, 0.34, 0], k));
}

function poseHeader(p: Pose, u: number, pow: number): void {
  const lift = Math.sin(Math.PI * ease(0.12, 0.92, u)) * (0.32 + 0.28 * pow);
  const arch = key([0, 0.15, 0.36, -0.42, 0.52, 0.5, 0.75, 0.25, 1, 0.08], u);
  p[HY_] = key([0, 0.86, 0.1, 0.72, 0.24, 0.9, 0.86, 0.9, 0.94, 0.78, 1, 0.88], u) + lift;
  p[T_PITCH] = arch;
  p[T_TWIST] = 0;
  p[N_PITCH] = key([0, 0, 0.36, -0.3, 0.52, 0.45, 1, 0], u);
  const arms = key([0, 0.2, 0.15, -0.5, 0.36, 1.2, 0.55, 0.2, 1, 0.1], u);
  limb(p, ARM_L, arms, 0.85, 0, 1.0);
  limb(p, ARM_R, arms, 0.85, 0, 1.0);
  const tuck = lift * 0.55;
  plant(p, 1, 0.12, lift * 0.8 + tuck * 0.2, -0.05 - tuck * 0.7, Math.min(1, lift * 2.2));
  plant(p, -1, -0.12, lift * 0.65 + tuck * 0.5, -0.02 - tuck * 0.2, Math.min(1, lift * 2));
}

function poseStandTackle(p: Pose, u: number): void {
  const k = key([0, 0, 0.28, 1, 0.55, 1, 1, 0], u);
  p[HY_] = mix(0.87, 0.64, k);
  p[HZ_] = 0.16 * k;
  p[T_PITCH] = 0.12 + 0.1 * k;
  p[T_TWIST] = 0.3 * k;
  p[T_ROLL] = 0.1 * k;
  p[N_PITCH] = 0.25 * k;
  limb(p, ARM_L, -0.45 * k, 0.4 + 0.6 * k, 0, 0.6);
  limb(p, ARM_R, 0.6 * k, 0.4 + 0.5 * k, 0, 0.7);
  plant(p, 1, 0.14, 0, mix(0, -0.36, k), 0.6 * k);
  plant(p, -1, -0.09, 0.05 * k, mix(0.05, 0.8, k), -0.4 * k);
}

function poseSlide(p: Pose, u: number): void {
  const k = key([0, 0, 0.14, 1, 0.68, 1, 1, 0], u);
  const up = ease(0.68, 1, u);
  p[HY_] = mix(0.86, 0.19, k);
  p[PITCH] = -0.72 * k;
  p[ROLL] = -0.24 * k;
  p[T_PITCH] = -0.12 * k + 0.35 * Math.sin(Math.PI * up);
  p[T_TWIST] = 0.2 * k;
  p[N_PITCH] = 0.5 * k;
  p[N_YAW] = 0;
  limb(p, ARM_L, mix(0.1, -0.85, k), mix(0.2, 0.55, k), 0, 0.25);
  limb(p, ARM_R, mix(0.1, 0.75, k), mix(0.2, 0.95, k), 0, 0.5);
  plant(p, -1, -0.1, 0.05 * k, mix(0.05, 0.84, k), -0.5 * k);
  plant(p, 1, mix(0.12, 0.26, k), 0.02 * k, mix(-0.05, 0.24, k), 0.75 * k);
}

/** Runs on top of the locomotion pose: the legs keep going while the balance does not. */
function poseStumble(p: Pose, u: number, time: number): void {
  const k = Math.sin(Math.PI * Math.min(1, u * 1.15 + 0.12)) * 0.9;
  const flail = Math.sin(time * 17);
  p[HY_] -= 0.13 * k;
  p[HZ_] = 0.1 * k;
  p[T_PITCH] = mix(p[T_PITCH], 0.78, k);
  p[T_ROLL] = flail * 0.18 * k;
  p[N_PITCH] = -0.35 * k;
  limb(p, ARM_L, mix(0.2, 1.0 + flail * 0.7, k), mix(0.2, 0.95, k), 0, 0.45);
  limb(p, ARM_R, mix(0.2, 0.2 - flail * 0.9, k), mix(0.2, 1.1, k), 0, 0.45);
  plant(p, 1, 0.16, 0, mix(0, 0.36 + flail * 0.12, k), 0);
  plant(p, -1, -0.17, 0.03 * k, mix(0, -0.34 + flail * 0.12, k), 0.75 * k);
}

function poseDown(p: Pose, u: number): void {
  // Fall, lie on the back, sit up, squat, stand.
  p[HY_] = key([0, 0.8, 0.13, 0.16, 0.56, 0.15, 0.7, 0.2, 0.85, 0.5, 1, 0.88], u);
  p[HZ_] = key([0, 0, 0.13, -0.1, 0.7, -0.1, 1, 0], u);
  p[PITCH] = key([0, -0.35, 0.13, -1.42, 0.56, -1.42, 0.7, -0.45, 0.85, 0.3, 1, 0], u);
  p[ROLL] = key([0, 0.1, 0.13, 0.22, 0.56, 0.22, 0.7, 0, 1, 0], u);
  p[T_PITCH] = key([0, 0.1, 0.13, 0.1, 0.56, 0.1, 0.7, 0.55, 0.85, 0.5, 1, 0.06], u);
  p[N_PITCH] = key([0, 0.3, 0.13, 0.15, 0.6, 0.35, 1, 0], u);
  const spread = key([0, 1.1, 0.13, 1.25, 0.56, 1.0, 0.7, 0.5, 1, 0.2], u);
  const reach = key([0, 0.6, 0.13, -0.1, 0.56, 0.1, 0.7, -0.7, 0.85, 0.5, 1, 0.05], u);
  limb(p, ARM_L, reach, spread, 0, 0.4);
  limb(p, ARM_R, reach, spread * 0.85, 0, 0.6);
  plant(p, 1, 0.16, 0, key([0, 0.3, 0.13, 0.46, 0.6, 0.42, 0.85, 0.12, 1, 0.03], u), 0);
  plant(p, -1, -0.17, 0.01, key([0, 0.4, 0.13, 0.74, 0.56, 0.7, 0.72, 0.36, 0.85, 0.06, 1, -0.03], u), 0);
}

/** Arms out for balance. */
function balance(p: Pose, k: number, l = 0.1, r = 0.1): void {
  scratch.set(p);
  limb(scratch, ARM_L, l, 0.85, 0, 0.65);
  limb(scratch, ARM_R, r, 0.85, 0, 0.65);
  mixPose(p, scratch, k);
}

/**
 * Roulette to the right: the sole of the right foot stops the ball, he turns his back to the defender, and the left sole
 * takes the ball along. turn is how far he has turned to the left so far.
 */
function poseSpin(p: Pose, u: number, turn: number, ball: THREE.Vector3): void {
  const k = Math.sin(Math.PI * u);
  p[YAW] = turn;
  p[HY_] = STAND - 0.05 - 0.09 * k;
  p[ROLL] = -0.1 * k;
  p[T_PITCH] = 0.14;
  p[T_TWIST] = 0.35 * k;
  p[N_YAW] = 0.5 * k;
  p[N_PITCH] = 0.15 + 0.2 * k;
  limb(p, ARM_L, 0.1, 0.35 + 0.75 * k, 0, 0.55);
  limb(p, ARM_R, 0.4 * k, 0.35 + 0.7 * k, 0, 0.7);
  // Feet turn with the body, so give them body-relative spots.
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  plant(p, 1, 0.1 * c, 0, -0.1 * s, 0.35 * k);
  plant(p, -1, -0.13 * c, 0, 0.13 * s, 0.35 * k);
  footToBall(p, -1, ball, 1 - ease(0.3, 0.46, u), 0.22, 0.05);
  footToBall(p, 1, ball, ease(0.44, 0.56, u) * (1 - ease(0.78, 0.95, u)), 0.22, 0.05);
}

/** Drop the shoulder to the left, then push off the other way. Mirrored as needed. */
function poseStepFeint(p: Pose, u: number, ball: THREE.Vector3): void {
  // The engine turns the run round after 0.4 of the time and the outside of the right foot takes the ball along.
  const a = key([0, 0, 0.26, 1, 0.38, 0.85, 0.62, -0.5, 0.82, -0.45, 1, 0], u);
  const k = Math.sin(Math.PI * u);
  p[HX_] = 0.17 * a;
  p[HY_] = STAND - 0.04 - 0.16 * k;
  p[T_ROLL] = -0.3 * a;
  p[T_PITCH] = 0.22;
  p[T_TWIST] = 0.35 * a;
  p[N_YAW] = -0.3 * a;
  limb(p, ARM_L, 0.1 + 0.3 * a, 0.45 + 0.4 * k, 0, 0.8);
  limb(p, ARM_R, 0.3 - 0.4 * a, 0.45 + 0.55 * k, 0, 0.7);
  plant(p, 1, 0.14 + 0.26 * Math.max(0, a), 0.05 * Math.max(0, Math.sin(u * 9)), 0.1 * k, 0);
  plant(p, -1, -0.16 - 0.16 * Math.max(0, -a), 0, -0.06, 0.35 * Math.max(0, a));
  footToBall(p, -1, ball, ease(0.26, 0.4, u) * (1 - ease(0.52, 0.72, u)), 0.04, 0.2, -0.08, -0.35);
}

/** Knock the ball on: sprint legs from the locomotion pose with a hard forward drive. */
function poseBurst(p: Pose, u: number): void {
  const k = 1 - ease(0.45, 1, u);
  p[T_PITCH] += 0.3 * k;
  p[N_PITCH] -= 0.22 * k;
  p[HY_] -= 0.05 * k;
  // The deeper lean already carries the arms forward, so swing them back to match.
  p[ARM_L] -= 0.28 * k;
  p[ARM_R] -= 0.28 * k;
}

/** The sole pulls the ball back under the body, and he leaves backwards. Runs on top of the locomotion pose. */
function poseDrag(p: Pose, u: number, ball: THREE.Vector3): void {
  const k = Math.sin(Math.PI * u);
  p[HY_] = STAND - 0.03 - 0.1 * k;
  p[HZ_] = -0.1 * k;
  p[T_PITCH] = key([0, 0.1, 0.16, -0.04, 0.5, 0.3, 1, 0.1], u);
  p[N_PITCH] = 0.32 * k;
  balance(p, k, -0.25, 0.3);
  footing(p, 1, 0.13, 0, -0.1, 0.1, 1 - ease(0.3, 0.55, u));
  footToBall(p, -1, ball, 1 - ease(0.5, 0.72, u), 0.23, 0.07, 0, 0, -0.12);
}

/** Stepovers on top of the run: each foot goes once round the front of the ball, from the inside out. */
function poseOver(p: Pose, u: number, ball: THREE.Vector3): void {
  p[HY_] -= 0.07 * Math.sin(Math.PI * u);
  p[N_PITCH] += 0.2;
  balance(p, Math.sin(Math.PI * u), 0.15, 0.15);
  const z = clamp(ball.z, 0.12, 0.55);
  for (const side of [-1, 1] as const) {
    const v = clamp((side === -1 ? u : u - 0.47) / 0.5, 0, 1);
    const round = Math.PI * ease(0, 1, v);
    const over = Math.sin(round);
    footing(p, side, ball.x + side * (0.08 - 0.2 * Math.cos(round)), 0.02 + 0.24 * over, z - 0.16 + 0.2 * over, 0.15,
      ease(0, 0.16, v) * (1 - ease(0.84, 1, v)));
    // The weight follows the foot, which is what sells it.
    const lean = Math.sin(Math.PI * v);
    p[HX_] += side * 0.08 * lean;
    p[T_ROLL] -= side * 0.24 * lean;
    p[T_TWIST] += side * 0.2 * lean;
  }
}

/** To the right: the inside of the left foot pushes the ball across, the right foot takes it over. */
function poseCroqueta(p: Pose, u: number, ball: THREE.Vector3): void {
  const k = Math.sin(Math.PI * u);
  const over = ease(0.38, 0.58, u);
  p[HY_] = STAND - 0.05 - 0.09 * k;
  p[HX_] = mix(0.07, -0.08, over) * k;
  p[T_PITCH] = 0.24;
  p[T_ROLL] = mix(-0.12, 0.16, over) * k;
  p[N_PITCH] = 0.3;
  balance(p, 0.4 + 0.6 * k, 0.2, 0.2);
  plant(p, 1, mix(0.12, 0.02, over), 0.05 * Math.sin(Math.PI * over), -0.05, 0.3 * over);
  plant(p, -1, -0.16 - 0.22 * over, 0.09 * Math.sin(Math.PI * over), 0.02, 0);
  footToBall(p, 1, ball, ease(0, 0.12, u) * (1 - over), 0.04, 0.12, 0.09, 0.9);
  footToBall(p, -1, ball, ease(0.42, 0.62, u) * (1 - ease(0.9, 1, u)), 0.04, 0.12, 0.09, 0.9);
}

/** Away to the right: the left foot takes the ball out with its outside, hops round it and snaps it back. */
function poseElastico(p: Pose, u: number, ball: THREE.Vector3): void {
  const snap = ease(0.36, 0.48, u);
  const side = key([0, 0, 0.32, 1, 0.44, 0.7, 0.66, -0.8, 1, -0.2], u);
  p[HY_] = STAND - 0.04 - 0.13 * Math.sin(Math.PI * u);
  p[HX_] = 0.1 * side;
  p[T_ROLL] = -0.26 * side;
  p[T_TWIST] = 0.28 * side;
  p[T_PITCH] = 0.2;
  p[N_PITCH] = 0.22;
  p[N_YAW] = -0.25 * side;
  balance(p, Math.sin(Math.PI * Math.min(1, u * 1.2)), 0.2 + 0.3 * side, 0.2 - 0.3 * side);
  footing(p, -1, -0.15, 0, -0.08, 0.3 * snap, 1 - ease(0.5, 0.7, u));
  footToBall(p, 1, ball, ease(0, 0.1, u) * (1 - ease(0.72, 0.92, u)), 0.04 + 0.08 * Math.sin(Math.PI * snap), 0.14,
    mix(-0.1, 0.13, snap), mix(-0.55, 0.8, snap));
}

/** Rainbow flick on top of the run: one foot rolls the ball up the other calf, and that heel throws it over his head. */
function poseFlick(p: Pose, u: number, ball: THREE.Vector3): void {
  // The ball leaves at 0.4 of the time.
  const grip = ease(0, 0.08, u) * (1 - ease(0.36, 0.44, u));
  const kick = ease(0.32, 0.44, u) * (1 - ease(0.52, 0.8, u));
  const lean = key([0, 0.15, 0.36, 0.5, 0.5, 0.62, 0.8, 0.2, 1, 0.1], u);
  p[T_PITCH] = lean;
  p[N_PITCH] = -0.4 * ease(0.4, 0.7, u) * (1 - ease(0.8, 1, u)) - lean * 0.3;
  p[HY_] = STAND - 0.05 - 0.07 * grip + 0.1 * kick;
  balance(p, 1 - ease(0.6, 1, u), -0.35, -0.35);
  footToBall(p, -1, ball, grip, 0.01, -0.14, -0.02, 0, 0.35);
  footToBall(p, 1, ball, grip, Math.max(0.02, ball.y - 0.12), 0.22, -0.06, 0.4, 0.55);
  scratch.set(p);
  limb(scratch, LEG_R, -0.32, 0.04, 1.95, 0.3);
  mixPose(p, scratch, kick);
}

/**
 * Cruyff turn to the right: he shapes to pass with the left foot, reaches round the ball instead and pulls it through
 * behind the standing leg.
 */
function poseCruyff(p: Pose, u: number, ball: THREE.Vector3): void {
  const wind = ease(0, 0.12, u) * (1 - ease(0.16, 0.3, u));
  const hook = ease(0.18, 0.3, u) * (1 - ease(0.56, 0.76, u));
  const low = Math.sin(Math.PI * Math.min(1, u * 1.25));
  p[HY_] = STAND - 0.03 - 0.14 * low;
  p[T_PITCH] = 0.16 + 0.18 * hook;
  p[T_TWIST] = 0.34 * wind - 0.45 * hook;
  p[T_ROLL] = 0.16 * hook;
  p[N_PITCH] = 0.2;
  p[N_YAW] = -p[T_TWIST] * 0.6;
  balance(p, Math.max(wind, hook), -0.3, 0.5);
  footing(p, -1, -0.12, 0, 0.12 - 0.2 * u, 0.3 * hook, 1 - ease(0.5, 0.7, u));
  scratch.set(p);
  limb(scratch, LEG_L, -0.7, 0.1, 1.3, 0.4);
  mixPose(p, scratch, wind);
  footToBall(p, 1, ball, hook, 0.04, -0.06, 0.04, -0.85);
}

/** Everything of a shot up to the ball, then the foot stops dead on it. Runs on top of the locomotion pose. */
function poseFake(p: Pose, u: number, ball: THREE.Vector3): void {
  // The ball leaves at 0.57 of the time.
  const on = ease(0, 0.08, u) * (1 - ease(0.62, 0.9, u));
  scratch.set(p);
  const twist = key([0, 0.1, 0.24, 0.42, 0.42, -0.08, 0.6, 0.05], u);
  scratch[HY_] = key([0, 0.87, 0.24, 0.86, 0.46, 0.79, 0.62, 0.8, 0.9, 0.87], u);
  scratch[T_PITCH] = key([0, 0.06, 0.24, -0.14, 0.44, 0.3, 0.7, 0.2], u);
  scratch[T_TWIST] = twist;
  scratch[T_ROLL] = -0.08;
  scratch[N_PITCH] = 0.2;
  scratch[N_YAW] = -twist * 0.8;
  limb(scratch, ARM_L, key([0, 0, 0.24, -0.6, 0.44, 0.45, 0.7, 0.1], u), key([0, 0.4, 0.24, 1.15, 0.7, 0.7], u), 0, 0.45);
  limb(scratch, ARM_R, key([0, 0, 0.24, 0.4, 0.44, -0.4, 0.7, 0], u), 0.6, 0, 0.6);
  limb(scratch, LEG_R, key([0, -0.2, 0.24, -0.95, 0.4, 0.1], u), 0.06, key([0, 0.6, 0.24, 1.55, 0.4, 0.8], u), 0.45);
  mixPose(p, scratch, on);
  footing(p, 1, 0.12, 0, mix(0.14, -0.08, u), 0.1, on);
  footToBall(p, -1, ball, ease(0.32, 0.46, u) * (1 - ease(0.62, 0.8, u)), 0.04, 0.16, 0.02, 0.5);
}

/** First touch on top of the run, with the right side. kind says what meets the ball: 0 foot, 0.5 thigh, 1 chest. */
function poseTrap(p: Pose, t: number, dur: number, kind: number, ball: THREE.Vector3): void {
  const k = ease(0, 0.05, t) * (1 - ease(dur * 0.55, dur, t));
  /** Whatever meets the ball gives way with it. */
  const give = ease(0.03, 0.2, t);
  balance(p, k * 0.85, 0.05, 0.05);
  p[N_PITCH] = mix(p[N_PITCH], 0.32, k);
  if (kind < 0.25) {
    p[HY_] -= 0.06 * k;
    p[T_PITCH] = mix(p[T_PITCH], 0.2, k);
    footToBall(p, -1, ball, k, 0.05 * (1 - give) + 0.02, 0.13, 0.03, 0.95);
  } else if (kind < 0.75) {
    p[HZ_] += clamp(ball.z - 0.4, 0, 0.2) * k * (1 - give);
    p[T_PITCH] = mix(p[T_PITCH], mix(-0.12, 0.08, give), k);
    scratch.set(p);
    limb(scratch, LEG_R, mix(1.5, 0.95, give), 0.06, mix(1.55, 1.2, give), 0.35);
    mixPose(p, scratch, k);
  } else {
    // Up to a high ball, chest out, then it sinks in.
    p[HY_] += (clamp(ball.y - 1.45, 0, 0.35) * 0.6 - 0.07 * give) * k;
    p[HZ_] += clamp(ball.z - 0.25, 0, 0.2) * k * (1 - give);
    p[T_PITCH] = mix(p[T_PITCH], mix(-0.42, -0.12, give), k);
    scratch.set(p);
    limb(scratch, ARM_L, -0.35, 1.0, 0, mix(1.1, 0.8, give));
    limb(scratch, ARM_R, -0.35, 1.0, 0, mix(1.1, 0.8, give));
    mixPose(p, scratch, k);
  }
}

/** Seconds in which the leg that touched the ball swings through. */
const TOUCH_TIME = 0.15;

/** The foot goes to the ball for a moment. The rest of the run goes on, and the leg falls back into step. */
function poseTouch(p: Pose, m: Motion): void {
  if (m.touchT >= TOUCH_TIME || m.ball.y > 0.55 || Math.hypot(m.ball.x, m.ball.z) > 1.5) return;
  const w = ease(-0.01, 0.03, m.touchT) * (1 - ease(0.07, TOUCH_TIME, m.touchT));
  footToBall(p, m.foot === 1 ? -1 : 1, m.ball, w, 0.03, 0.26, 0, 0, 0.3);
}

/* --------------------------------- Keeper -------------------------------- */

/** Hips and tilt of a keeper who lies on his side. */
const LIE_Y = 0.21;
const LIE = 1.46;
/** Seconds to get up after a dive has ended. */
const RISE_TIME = 0.42;

/** Seconds into a dive at which the body is down. The engine keeps the hands up for half a second and lets them fall then. */
const landing = (top: number) => 0.46 + Math.sqrt((2 * Math.max(0, top - 0.16)) / GRAVITY);

/**
 * Dive to the right. The engine says where the hands are (g), so the body is hung from them: a flat stretch for a low
 * ball, a steep one for the top corner. top is the height of the hands at full stretch, yaw turns the body into the line
 * of the dive, and up goes from 0 (lying) to 1 (on his feet again).
 */
function poseDive(p: Pose, t: number, yaw: number, g: THREE.Vector3, top: number, up: number): void {
  const down = landing(top);
  const full = mix(0.4, 0.29, clamp((top - 0.3) / 1.5, 0, 1));
  const out = ease(0.02, full, t);
  const flat = ease(Math.min(0.42, down - 0.14), down, t);
  const apex = 0.18 + 0.55 * top;
  const fall = Math.max(0, t - down + Math.sqrt(Math.max(0, apex - LIE_Y) / (GRAVITY / 2)));
  const kneel = ease(0.04, 0.36, up);
  const stand = ease(0.35, 1, up);

  p.fill(0);
  p[HY_] = t < full ? key([0, 0.82, 0.07, 0.72, full, apex], t) : Math.max(LIE_Y, apex - (GRAVITY / 2) * fall * fall);
  // As long as the hands are high above the hips, he hangs from them and cannot lie flat.
  const steep = Math.acos(clamp(g.y - p[HY_], -1, 1)) + 0.2;
  p[HY_] = mix(mix(p[HY_], 0.42, kneel), 0.87, stand);
  p[ROLL] = Math.min(steep, mix(1.55 - 0.39 * top, LIE, flat)) * out * (1 - ease(0.05, 0.75, up));
  p[YAW] = yaw * ease(0, 0.2, t) * (1 - stand);
  p[PITCH] = 0.16 * out * (1 - kneel);
  p[T_ROLL] = -0.14 * out * (1 - 0.6 * flat);
  p[T_PITCH] = 0.1 + 0.45 * Math.sin(Math.PI * ease(0.2, 1, up));
  p[N_PITCH] = -0.12;
  hangFrom(p, g, mix(0.36, 0.52, ease(0.04, 0.28, t)));
  // The hands leave the ground, and from here the feet carry him.
  const off = ease(0.14, 0.6, up);
  p[HX_] *= 1 - off;
  p[HZ_] *= 1 - off;
  p[HY_] = mix(p[HY_], mix(0.42, 0.87, stand), off);

  limb(p, ARM_L, 0.55, 0.3, 0, 0.8);
  limb(p, ARM_R, 0.55, 0.3, 0, 0.8);
  limb(p, LEG_R, 0.02, -0.08, mix(0.25, 0.5, flat), 0.5 * ease(0.2, 0.35, t));
  limb(p, LEG_L, mix(0.75, 0.5, flat), mix(0.2, 0.1, flat), mix(1.1, 0.85, flat), 0.4);
  // The feet stay on the spot they push off from while the body leaves. The near foot is the last to go.
  const gone = 4.1 * Math.max(0, t - 0.1);
  footing(p, 1, 0.19 + gone, 0, 0, 0.6 * ease(0.03, 0.14, t), 1 - ease(0.1, 0.2, t));
  footing(p, -1, -0.24 + gone, 0, 0, 0.8 * ease(0.1, 0.22, t), 1 - ease(0.17, 0.28, t));
  const under = ease(0, 0.3, up);
  drawIn(p, 1, p[HX_] + 0.15, 0.2, 0, under);
  drawIn(p, -1, p[HX_] + mix(0.32, -0.13, ease(0.3, 0.8, up)), mix(0.16, -0.14, ease(0.7, 1, up)), 0.6 * (1 - stand), under);
}

/** Standing save to the right. The gloves go to g and the body gets behind them: down on one knee, or up on the toes. */
function poseSave(p: Pose, g: THREE.Vector3): void {
  const low = 1 - ease(0.35, 1.05, g.y);
  const wide = clamp(-g.x / 0.8, 0, 1);
  p[HX_] = p[HZ_] = 0;
  p[HY_] = mix(0.84, 0.5, low);
  p[PITCH] = 0.42 * low;
  p[ROLL] = 0.28 * wide;
  p[T_PITCH] = mix(0.12, 1.1, low);
  p[T_ROLL] = mix(0.2, 0.34, low) * wide;
  p[T_TWIST] = 0;
  p[N_PITCH] = mix(0.1, -0.6, low) - 0.3 * ease(1.4, 2.2, g.y);
  hangFrom(p, g, 0.47);
  const hop = Math.max(0, p[HY_] - 0.93);
  plant(p, 1, 0.17, hop, -0.2 * low, mix(0.5 * wide, 0.9, low) + hop);
  plant(p, -1, -0.2 - 0.5 * wide, hop, 0.06, hop * 1.5);
}

/** Where the engine has the hands of a diving keeper, in root space. */
function diveHands(out: THREE.Vector3, s: PlayerState, m: Motion, t: number): THREE.Vector3 {
  const h = handsAt({ ...s, x: 0, z: 0, act: Act.GkDive, actT: t, actDir: m.dive.dir, actPow: m.dive.pow });
  return toRoot(out, h.x, h.y, h.z, m);
}

/** A point relative to the player's place on the pitch, seen from his root: left, up, forward. */
function toRoot(out: THREE.Vector3, x: number, y: number, z: number, m: { heading: number; scale: number }): THREE.Vector3 {
  const c = Math.cos(m.heading);
  const s = Math.sin(m.heading);
  return out.set(x * s - z * c, y, x * c + z * s).divideScalar(m.scale);
}

const goal = new THREE.Vector3();

/** The body of a dive at time t, on either side. Leaves the place of the hands in m.grab.point. */
function layDive(p: Pose, s: PlayerState, m: Motion, t: number, up: number): void {
  const { side } = m.dive;
  diveHands(m.grab.point, s, m, t);
  const right = side * wrap(m.dive.dir - m.heading);
  const top = clamp(m.dive.pow * GOAL_H, 0.16, GOAL_H) / m.scale;
  goal.copy(m.grab.point);
  goal.x *= side;
  poseDive(p, t, -wrap(right - Math.PI / 2), goal, top, up);
  if (side < 0) mirror(p);
}

/** How far he is up again while the dive still runs. The hands stay down, so he can only draw in his legs. */
function diveRise(m: Motion, t: number, dur: number): number {
  const from = Math.max(0.92, landing((m.dive.pow * GOAL_H) / m.scale) + 0.06);
  return from < dur - 0.05 ? 0.14 * ease(from, dur, t) : 0;
}

/** After the dive the player is free to run, so getting up is laid over his run. */
function poseGetUp(p: Pose, s: PlayerState, m: Motion, since: number): void {
  const up = mix(diveRise(m, m.dive.t, m.dive.t), 1, ease(0, 1, since / RISE_TIME));
  rest.set(p);
  layDive(p, s, m, m.dive.t, up);
  m.grab.w = 1 - ease(0.16, 0.45, up);
  mixPose(p, rest, ease(0.5, 1, up));
}

/** Caught in a dive: he lands, pulls the ball to his chest, lies on it for a moment and gets up with it. */
function poseSmother(p: Pose, s: PlayerState, m: Motion): void {
  const held = s.actT;
  // With the ball in his arms he drops a little faster than in the engine's plan of the dive.
  const t = m.dive.t + held * 1.25;
  const from = Math.max(0.5, (landing((m.dive.pow * GOAL_H) / m.scale) - m.dive.t) / 1.25 + 0.08);
  const up = clamp((held - from) / 0.52, 0, 1);
  if (up >= 1) return;
  rest.set(p);
  layDive(p, s, m, t, up);
  // Against the chest, in front of the middle of the shoulders.
  goal.set(0, 0.28, 0.34).applyEuler(torsoTurn(p));
  goal.y += TORSO_Y;
  goal.applyEuler(bodyTurn(p));
  goal.set(goal.x + p[HX_], goal.y + p[HY_], goal.z + p[HZ_]);
  m.grab.point.lerp(goal, ease(0.02, 0.26, held));
  m.grab.w = 1 - ease(0.55, 1, up);
  mixPose(p, rest, ease(0.55, 1, up));
}

function poseHoldBall(p: Pose): void {
  limb(p, ARM_L, 0.62, -0.02, 0.5, 1.42);
  limb(p, ARM_R, 0.62, -0.02, 0.5, 1.42);
  p[T_TWIST] *= 0.4;
}

function poseGkThrow(p: Pose, u: number): void {
  p[HY_] = STAND - 0.05;
  p[T_TWIST] = key([0, 0, 0.3, -0.55, 0.6, 0.45, 1, 0.05], u);
  p[T_PITCH] = key([0, 0.05, 0.3, -0.18, 0.62, 0.4, 1, 0.08], u);
  p[N_YAW] = -p[T_TWIST] * 0.8;
  limb(p, ARM_R, key([0, 0.6, 0.3, 2.2, 0.45, 2.9, 0.65, 1.1, 1, 0.2], u), key([0, 0.1, 0.3, 0.7, 0.6, 0.25, 1, 0.15], u), 0,
    key([0, 1.4, 0.3, 1.5, 0.5, 0.25, 1, 0.3], u));
  limb(p, ARM_L, key([0, 0.6, 0.3, 1.45, 0.65, -0.3, 1, 0.1], u), 0.3, 0, 0.45);
  plant(p, 1, 0.13, 0, key([0, 0.05, 0.35, 0.42, 1, 0.12], u), 0);
  plant(p, -1, -0.13, 0, -0.18, key([0.3, 0, 0.6, 0.7, 1, 0.2], u));
}

function poseThrowIn(p: Pose, u: number, released: boolean): void {
  // u only matters after the release: from behind the head to full stretch in front, then the arms drop.
  const go = released ? key([0, 0, 0.35, 1], u) : 0;
  const drop = released ? ease(0.6, 1, u) : 0;
  p[HY_] = STAND - 0.02;
  p[HZ_] = 0.05 * go;
  p[T_PITCH] = mix(-0.2, 0.38, go) - 0.28 * drop;
  p[T_TWIST] = 0;
  p[N_PITCH] = mix(0.12, -0.15, go);
  p[N_YAW] = 0;
  const flex = mix(2.75, 1.75, go) - 1.45 * drop;
  const elbow = mix(1.05, 0.1, go) + 0.4 * drop;
  // Above the shoulder, abduct brings the hands together, which is what holding a ball needs.
  const together = mix(0.24, 0.1, go);
  limb(p, ARM_L, flex, together, 0.2 * go, elbow);
  limb(p, ARM_R, flex, together, 0.2 * go, elbow);
  plant(p, 1, 0.12, 0, 0.16, 0);
  plant(p, -1, -0.12, 0, -0.16, 0.25 + 0.45 * go - 0.5 * drop);
}

function poseCelebrate(p: Pose, m: Motion, t: number): void {
  const kind = m.id % 3;
  if (kind === 0) {
    // Arms out, banking from side to side like a gull.
    const bank = Math.sin(t * 3.4) * 0.24;
    limb(p, ARM_L, 0.12, 1.5 + bank, 0, 0.12);
    limb(p, ARM_R, 0.12, 1.5 - bank, 0, 0.12);
    p[T_ROLL] = -bank;
    p[N_PITCH] = -0.25;
  } else if (kind === 1) {
    const pump = 0.5 + 0.5 * Math.sin(t * 9);
    limb(p, ARM_R, 2.5 + 0.4 * pump, -0.2, 0, 0.3 + 0.9 * (1 - pump));
    limb(p, ARM_L, 0.45, 0.3, 0.2, 1.7);
    p[T_TWIST] = 0.2;
    p[N_PITCH] = -0.3;
  } else {
    const wave = Math.sin(t * 6) * 0.14;
    limb(p, ARM_L, 2.75, -0.45 - wave, 0, 0.18);
    limb(p, ARM_R, 2.75, -0.45 + wave, 0, 0.18);
    p[T_PITCH] = -0.12;
    p[N_PITCH] = -0.35;
  }
  // Players who are not running jump on the spot.
  const still = 1 - ease(0.4, 1.8, m.speed);
  if (still > 0 && kind !== 0) {
    const hop = Math.abs(Math.sin(t * 4.6)) * 0.26 * still;
    const dip = (1 - ease(0, 0.1, hop)) * 0.08 * still;
    p[HY_] += hop - dip;
    scratch.set(p);
    plant(scratch, 1, 0.13, hop * 0.9, 0.02, Math.min(0.8, hop * 4));
    plant(scratch, -1, -0.13, hop * 0.9, -0.02, Math.min(0.8, hop * 4));
    mixPose(p, scratch, still);
  }
}

function poseDejected(p: Pose, m: Motion): void {
  p[T_PITCH] = 0.24;
  p[N_PITCH] = 0.5;
  p[N_YAW] = 0;
  if (m.id % 2 === 0) {
    limb(p, ARM_L, -0.42, 0.72, 0.95, 1.65);
    limb(p, ARM_R, -0.42, 0.72, 0.95, 1.65);
  } else {
    limb(p, ARM_L, 1.95, 0.75, 0.55, 2.25);
    limb(p, ARM_R, 1.95, 0.75, 0.55, 2.25);
  }
}

/**
 * The full pose for one player at one instant. rel is actDir relative to the heading, + to the right. `began` is the
 * same angle when the action started: the engine turns the player into the action, so only that one still tells
 * which side it goes to.
 */
function poseFor(p: Pose, s: PlayerState, t: number, rel: number, began: number, m: Motion): void {
  const u = s.actDur > 0.01 ? clamp(t / s.actDur, 0, 1) : 0;
  poseMove(p, m);
  m.grab.w = 0;
  if (isSkill(s.act) || s.act === Act.Trap) {
    // Written for a move to the right. For the other side the run below is mirrored as well, and then all of it back.
    const flip = m.lead === -1;
    goal.copy(m.ball);
    if (flip) {
      mirror(p);
      goal.x = -goal.x;
    }
    switch (s.act) {
      case Act.SkillSpin:
        // The long way round, so that his back comes between the defender and the ball.
        poseSpin(p, u, ease(0, 1, u) * (2 * Math.PI - Math.abs(began)) + m.lead * wrap(began - rel), goal);
        break;
      case Act.SkillStep:
        poseStepFeint(p, u, goal);
        break;
      case Act.SkillBurst:
        poseBurst(p, u);
        break;
      case Act.SkillDrag:
        poseDrag(p, u, goal);
        break;
      case Act.SkillOver:
        poseOver(p, u, goal);
        break;
      case Act.SkillRoll:
        poseCroqueta(p, u, goal);
        break;
      case Act.SkillElastico:
        poseElastico(p, u, goal);
        break;
      case Act.SkillFlick:
        poseFlick(p, u, goal);
        break;
      case Act.SkillCruyff:
        poseCruyff(p, u, goal);
        break;
      case Act.SkillFake:
        poseFake(p, u, goal);
        break;
      case Act.Trap:
        poseTrap(p, t, s.actDur, s.actPow, goal);
        break;
    }
    if (flip) mirror(p);
    if (s.act === Act.SkillBurst) poseTouch(p, m);
    return;
  }
  switch (s.act) {
    case Act.Move:
      poseTouch(p, m);
      if (m.dive.t >= 0) poseGetUp(p, s, m, t - s.actDur);
      break;
    case Act.Kick:
      poseKick(p, t, s.actDur || KICK_DUR, clamp(s.actPow, 0, 1));
      if (m.lead === -1) mirror(p);
      p[YAW] = -clamp(rel, -1.2, 1.2) * 0.55 * Math.sin(Math.PI * Math.min(1, u * 1.3 + 0.1));
      break;
    case Act.Header:
      // The ball leaves as the action starts, so begin at the moment of contact.
      poseHeader(p, mix(0.44, 1, u), clamp(s.actPow, 0, 1));
      break;
    case Act.StandTackle:
      poseStandTackle(p, u);
      if (began > 0.35) mirror(p);
      p[YAW] = -clamp(rel, -1, 1) * 0.6 * Math.sin(Math.PI * u);
      break;
    case Act.Slide:
      poseSlide(p, u);
      if (s.id % 2 === 1) mirror(p);
      p[YAW] += -clamp(rel, -1.4, 1.4) * (1 - ease(0.7, 1, u));
      break;
    case Act.Stumble:
      poseStumble(p, u, m.time + s.id);
      break;
    case Act.Down:
      poseDown(p, u);
      if (s.id % 2 === 1) mirror(p);
      break;
    case Act.GkDive:
      layDive(p, s, m, t, diveRise(m, t, s.actDur));
      m.grab.w = ease(0, 0.05, t);
      break;
    case Act.GkSave: {
      const side = Math.sin(began) >= 0 ? 1 : -1;
      const w = ease(0, 0.09, t) * (1 - ease(0.36, s.actDur, t));
      goal.set(clamp(m.save.x * side, -0.85, 0.15), clamp(m.save.y, 0.13, 2.6), m.save.z);
      rest.set(p);
      if (side < 0) mirror(rest);
      p.set(rest);
      poseSave(p, goal);
      mixPose(p, rest, 1 - w);
      if (side < 0) mirror(p);
      m.grab.point.set(goal.x * side, goal.y, goal.z);
      m.grab.w = w;
      break;
    }
    case Act.GkHold:
      poseHoldBall(p);
      if (s.actPow === 1) poseSmother(p, { ...s, actT: t }, m);
      break;
    case Act.GkThrow:
      // As for the header: the ball is already on its way.
      poseGkThrow(p, mix(0.45, 1, u));
      break;
    case Act.ThrowHold:
      poseThrowIn(p, 0, false);
      break;
    case Act.ThrowRelease:
      poseThrowIn(p, mix(0.2, 1, u), true);
      break;
    case Act.Celebrate:
      poseCelebrate(p, m, t);
      break;
    case Act.Dejected:
      poseDejected(p, m);
      break;
  }
}

const scratch: Pose = new Float32Array(CHANNELS);
const rest: Pose = new Float32Array(CHANNELS);

/* -------------------------------- Geometry ------------------------------- */

function tube(top: number, bottom: number, from: number, to: number, seg = 9): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(top, bottom, from - to, seg, 1).translate(0, (from + to) / 2, 0);
}

function blob(rx: number, ry: number, rz: number, x: number, y: number, z: number, w = 10, h = 7): THREE.BufferGeometry {
  return new THREE.SphereGeometry(1, w, h).scale(rx, ry, rz).translate(x, y, z);
}

function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // Icosahedra have no index, so bring everything to the same form first.
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat);
  if (!merged) throw new Error('Player parts could not be merged');
  for (const g of new Set([...parts, ...flat])) g.dispose();
  return merged;
}

function torsoGeometry(): THREE.BufferGeometry {
  const profile = [
    [0.178, -0.1], [0.17, 0], [0.163, 0.1], [0.17, 0.22], [0.184, 0.33], [0.182, 0.4], [0.138, 0.455], [0.066, 0.495],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(profile, 16);
  const uv = g.getAttribute('uv');
  const pos = g.getAttribute('position');
  for (let i = 0; i < uv.count; i++) uv.setY(i, (pos.getY(i) + 0.1) / 0.595);
  g.scale(1.16, 1, 0.74);
  g.computeVertexNormals();
  smoothSeam(g);
  return g;
}

/** Lathe normals split where the ends meet, which shows as a line down the chest. */
function smoothSeam(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const byPlace = new Map<string, number>();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const at = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    const j = byPlace.get(at);
    if (j === undefined) {
      byPlace.set(at, i);
      continue;
    }
    a.fromBufferAttribute(n, i).add(b.fromBufferAttribute(n, j)).normalize();
    n.setXYZ(i, a.x, a.y, a.z);
    n.setXYZ(j, a.x, a.y, a.z);
  }
}

const HEAD_Y = 0.165;

/** One closed shape that narrows to the chin, so there is no seam along the jaw. */
function skullGeometry(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 16, 12);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const low = Math.max(0, -pos.getY(i));
    const front = Math.max(0, pos.getZ(i));
    pos.setX(i, pos.getX(i) * (1 - 0.16 * low));
    pos.setZ(i, pos.getZ(i) + 0.2 * low * front + 0.12 * low * low);
  }
  g.scale(0.122, 0.156, 0.132).translate(0, HEAD_Y - 0.004, 0.008);
  g.computeVertexNormals();
  smoothSeam(g);
  return g;
}

function headGeometry(): THREE.BufferGeometry {
  return join([
    tube(0.056, 0.064, 0.09, -0.05),
    skullGeometry(),
    blob(0.02, 0.028, 0.028, 0, HEAD_Y - 0.016, 0.142, 6, 5),
    blob(0.018, 0.034, 0.024, 0.122, HEAD_Y - 0.008, 0, 6, 5),
    blob(0.018, 0.034, 0.024, -0.122, HEAD_Y - 0.008, 0, 6, 5),
  ]);
}

function faceGeometry(): THREE.BufferGeometry {
  const brow = (s: number) => new THREE.BoxGeometry(0.04, 0.01, 0.014).rotateZ(-0.05 * s).translate(0.047 * s, HEAD_Y + 0.053, 0.122);
  return join([
    blob(0.013, 0.019, 0.01, 0.046, HEAD_Y + 0.018, 0.129, 6, 5),
    blob(0.013, 0.019, 0.01, -0.046, HEAD_Y + 0.018, 0.129, 6, 5),
    brow(1),
    brow(-1),
    new THREE.BoxGeometry(0.034, 0.006, 0.01).translate(0, HEAD_Y - 0.072, 0.135),
  ]);
}

/** A shell over the skull, tilted back so the forehead stays clear. */
function cap(r: number, depth: number, tilt: number, lift = 0): THREE.BufferGeometry {
  return new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, depth)
    .scale(0.129 * r, 0.158 * r, 0.142 * r)
    .rotateX(-tilt)
    .translate(0, HEAD_Y + 0.004 + lift, 0.002);
}

function hairGeometry(style: number): THREE.BufferGeometry {
  switch (style) {
    case 0: // short crop
      return join([cap(1.05, 1.5, 0.46), blob(0.112, 0.1, 0.06, 0, HEAD_Y - 0.004, -0.09, 10, 7)]);
    case 1: // cropped sides with a swept top
      return join([
        cap(1.02, 1.46, 0.5),
        blob(0.094, 0.066, 0.118, 0, HEAD_Y + 0.112, 0.01, 12, 8),
        blob(0.078, 0.05, 0.05, 0.012, HEAD_Y + 0.124, 0.088, 10, 7),
      ]);
    case 2: { // round curls
      const parts = [cap(1.06, 1.62, 0.5)];
      for (let i = 0; i < 26; i++) {
        const v = 1 - (i / 26) * 1.02;
        const a = i * 2.39996;
        const r = Math.sqrt(Math.max(0, 1 - v * v));
        const z = Math.cos(a) * r;
        if (z > 0.62 && v < 0.55) continue;
        parts.push(new THREE.IcosahedronGeometry(0.046, 0).translate(Math.sin(a) * r * 0.14, HEAD_Y + 0.03 + v * 0.15, z * 0.145 - 0.01));
      }
      return join(parts);
    }
    case 3: // tied back
      return join([
        cap(1.05, 1.55, 0.56),
        blob(0.052, 0.052, 0.05, 0, HEAD_Y + 0.112, -0.142, 8, 6),
        tube(0.022, 0.03, HEAD_Y + 0.13, HEAD_Y + 0.08, 6).translate(0, 0, -0.112),
      ]);
    default: // longer, to the collar
      return join([
        cap(1.09, 1.52, 0.5),
        blob(0.134, 0.15, 0.07, 0, HEAD_Y - 0.045, -0.088, 10, 7),
        blob(0.03, 0.082, 0.05, 0.118, HEAD_Y - 0.01, -0.028, 7, 6),
        blob(0.03, 0.082, 0.05, -0.118, HEAD_Y - 0.01, -0.028, 7, 6),
      ]);
  }
}

function pelvisGeometry(): THREE.BufferGeometry {
  return join([blob(0.165, 0.11, 0.108, 0, -0.03, 0, 12, 8), tube(0.118, 0.13, 0.08, -0.03, 14).scale(1.14, 1, 0.76)]);
}

function shinGeometry(): THREE.BufferGeometry {
  const profile = [
    [0.036, -SHIN - 0.01], [0.042, -SHIN + 0.05], [0.058, -SHIN + 0.2], [0.067, -0.13], [0.067, -0.06], [0.064, -0.03], [0.001, -0.022],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(profile, 9);
}

function bootGeometry(): THREE.BufferGeometry {
  return join([
    blob(0.056, 0.05, 0.085, 0, -0.034, -0.012),
    blob(0.06, 0.042, 0.115, 0, -0.04, 0.09),
    tube(0.049, 0.054, 0.02, -0.04),
    new THREE.CylinderGeometry(0.05, 0.046, 0.02, 10).scale(1, 1, 2.35).translate(0, -0.07, 0.05),
  ]);
}

/* ---------------------------------- Kits --------------------------------- */

const ATLAS = 2048;
const COLS = 6;
const ROWS = 4;
const CELL_W = Math.floor(ATLAS / COLS);
const CELL_H = ATLAS / ROWS;

/**
 * One shirt. The cell wraps once around the body: chest at both edges, back in the middle,
 * hem at the bottom, collar at the top.
 */
function drawShirt(c: CanvasRenderingContext2D, x: number, y: number, kit: Kit, number: number): void {
  const w = CELL_W;
  const h = CELL_H;
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.translate(x, y);
  c.fillStyle = kit.shirt;
  c.fillRect(0, 0, w, h);
  c.fillStyle = kit.accent;
  c.strokeStyle = kit.accent;
  switch (kit.pattern) {
    case 'plain':
      // Two thin side seams keep a plain shirt from looking blank.
      c.fillRect(w * 0.25 - 5, h * 0.3, 10, h);
      c.fillRect(w * 0.75 - 5, h * 0.3, 10, h);
      break;
    case 'stripes': {
      const n = 10;
      for (let i = 0; i < n; i++) c.fillRect(((i + 0.25) * w) / n, 0, w / n / 2, h);
      break;
    }
    case 'hoops':
      for (let i = 0; i < 4; i++) c.fillRect(0, h * (0.2 + i * 0.21), w, h * 0.095);
      break;
    case 'halves':
      c.fillRect(w / 2, 0, w / 2, h);
      break;
    case 'sash':
      c.lineWidth = h * 0.13;
      for (const cx of [0, w / 2, w]) {
        const lean = cx === w / 2 ? -1 : 1;
        c.beginPath();
        c.moveTo(cx - lean * w * 0.26, h * 0.12);
        c.lineTo(cx + lean * w * 0.26, h * 1.02);
        c.stroke();
      }
      break;
    case 'chevron':
      c.lineWidth = h * 0.1;
      c.lineJoin = 'miter';
      for (const cx of [0, w / 2, w]) {
        c.beginPath();
        c.moveTo(cx - w * 0.27, h * 0.26);
        c.lineTo(cx, h * 0.47);
        c.lineTo(cx + w * 0.27, h * 0.26);
        c.stroke();
      }
      break;
  }

  // Collar and hem.
  c.fillStyle = kit.accent;
  c.fillRect(0, 0, w, h * 0.07);
  c.fillRect(0, h * 0.965, w, h * 0.035);

  // A flat panel keeps the number clear of the pattern.
  const cx = w / 2;
  if (kit.pattern !== 'plain') {
    c.fillStyle = kit.shirt;
    c.beginPath();
    c.roundRect(cx - w * 0.185, h * 0.2, w * 0.37, h * 0.54, 16);
    c.fill();
  }
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  const label = String(number);
  // Condensed two-digit numbers, so 1 and 23 have the same height.
  c.font = `800 ${Math.round(h * 0.5)}px "Arial Narrow", Arial, sans-serif`;
  const fit = Math.min(1, (w * 0.32) / c.measureText(label).width);
  c.save();
  c.translate(cx, h * 0.485);
  c.scale(fit, 1);
  c.fillStyle = kit.text;
  c.fillText(label, 0, 0);
  c.restore();
  c.font = `800 ${Math.round(h * 0.13)}px Arial, sans-serif`;
  c.lineWidth = 8;
  c.strokeStyle = kit.shirt;
  c.fillStyle = kit.text;
  c.strokeText(label, w * 0.09, h * 0.33);
  c.fillText(label, w * 0.09, h * 0.33);
  c.restore();
}

/* ----------------------------------- Rig --------------------------------- */

interface Rig {
  root: THREE.Object3D;
  body: THREE.Object3D;
  torso: THREE.Object3D;
  head: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  foreL: THREE.Object3D;
  foreR: THREE.Object3D;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  shinL: THREE.Object3D;
  shinR: THREE.Object3D;
  footL: THREE.Object3D;
  footR: THREE.Object3D;
}

function createRig(): Rig {
  const node = (parent: THREE.Object3D | null, x: number, y: number, order: THREE.EulerOrder) => {
    const o = new THREE.Object3D();
    o.position.set(x, y, 0);
    o.rotation.order = order;
    parent?.add(o);
    return o;
  };
  const root = node(null, 0, 0, 'XYZ');
  const body = node(root, 0, 0, 'YXZ');
  const torso = node(body, 0, TORSO_Y, 'YXZ');
  const armL = node(torso, SHOULDER_X, SHOULDER_Y, 'ZYX');
  const armR = node(torso, -SHOULDER_X, SHOULDER_Y, 'ZYX');
  const legL = node(body, HIP_X, 0, 'ZYX');
  const legR = node(body, -HIP_X, 0, 'ZYX');
  const shinL = node(legL, 0, -THIGH, 'XYZ');
  const shinR = node(legR, 0, -THIGH, 'XYZ');
  return {
    root, body, torso, armL, armR, legL, legR, shinL, shinR,
    head: node(torso, 0, NECK_Y, 'YXZ'),
    foreL: node(armL, 0, -UPPER_ARM, 'XYZ'),
    foreR: node(armR, 0, -UPPER_ARM, 'XYZ'),
    footL: node(shinL, 0, -SHIN, 'XYZ'),
    footR: node(shinR, 0, -SHIN, 'XYZ'),
  };
}

function applyPose(r: Rig, p: Pose): void {
  r.body.position.set(p[HX_], p[HY_], p[HZ_]);
  r.body.rotation.set(p[PITCH], p[YAW], p[ROLL]);
  r.torso.rotation.set(p[T_PITCH], p[T_TWIST], p[T_ROLL]);
  r.head.rotation.set(p[N_PITCH], p[N_YAW], 0);
  r.armL.rotation.set(-p[ARM_L], p[ARM_L + 2] * -1, p[ARM_L + 1]);
  r.armR.rotation.set(-p[ARM_R], p[ARM_R + 2], -p[ARM_R + 1]);
  r.foreL.rotation.x = -p[ARM_L + 3];
  r.foreR.rotation.x = -p[ARM_R + 3];
  r.legL.rotation.set(-p[LEG_L], 0, p[LEG_L + 1]);
  r.legR.rotation.set(-p[LEG_R], 0, -p[LEG_R + 1]);
  r.shinL.rotation.x = p[LEG_L + 2];
  r.shinR.rotation.x = p[LEG_R + 2];
  // Undo the sideways lean of the leg, so the sole stays flat when the feet are wide.
  r.footL.rotation.set(p[LEG_L + 3], p[TURN_L], -p[LEG_L + 1]);
  r.footR.rotation.set(p[LEG_R + 3], -p[TURN_R], p[LEG_R + 1]);
}

/* --------------------------------- Players ------------------------------- */

/** What is drawn for one player. None of it feeds back into the game. */
interface Shown {
  x: number;
  z: number;
  heading: number;
  phase: number;
  act: number;
  actT: number;
  /** Direction of the action relative to the heading when it began. */
  began: number;
  /** Foot that led the action when it began. */
  lead: 1 | -1;
  dive: Dive;
  save: THREE.Vector3;
  blendT: number;
  blendTime: number;
  pose: Pose;
  from: Pose;
  scale: number;
  visible: boolean;
}

export interface Players {
  group: THREE.Group;
  setMatch(cfg: MatchConfig): void;
  /** time is match time in seconds, so a paused match stands still. */
  update(prev: GameState, cur: GameState, alpha: number, time: number, dt: number, snap: boolean): void;
  /** Ground position as drawn. */
  position(id: number, out: THREE.Vector3): THREE.Vector3;
  /** Point between the hands as drawn, for a held ball. */
  hands(id: number, out: THREE.Vector3): THREE.Vector3;
  headHeight(id: number): number;
  setShadows(on: boolean): void;
  dispose(): void;
}

/** Seconds to go from one action to the next. A keeper who has caught the ball takes it in with a softer move. */
function blendFor(from: number, to: number): number {
  return to === Act.GkHold && from === Act.GkSave ? 0.2 : BLEND_TIME;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

/** look.height is in metres. Values in centimetres or as a plain scale are accepted too. */
function bodyScale(height: number): number {
  const metres = height > 3 ? height / 100 : height > 1.4 ? height : height * 1.8;
  return clamp(metres / 1.8, 0.9, 1.12);
}

/**
 * Two lights that belong to the athletes alone. A little of the surface's own colour comes back, so faces stay readable
 * on the shaded side. And a warm edge, as if from the lanterns all round, parts dark kits from the turf. It is added
 * whatever the colour below, so it does much for a slate shirt and next to nothing for a white one.
 */
function withFill<T extends THREE.MeshStandardMaterial>(material: T): T {
  const token = '#include <emissivemap_fragment>';
  material.onBeforeCompile = (shader) => {
    if (!shader.fragmentShader.includes(token)) throw new Error(`Shader chunk ${token} not found`);
    shader.fragmentShader = shader.fragmentShader.replace(token, () => `${token}
      float edge = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
      float above = 0.5 + 0.5 * dot(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
      totalEmissiveRadiance += diffuseColor.rgb * 0.2 + vec3(1.0, 0.8, 0.52) * (0.29 * edge * edge * (0.35 + 0.65 * above));`);
  };
  return material;
}

export function createPlayers(): Players {
  const group = new THREE.Group();
  const matte = withFill(new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0 }));
  const shiny = withFill(new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0 }));
  const hairMat = withFill(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }));
  const faceMat = new THREE.MeshStandardMaterial({ roughness: 0.7, color: 0x1d1512 });

  const instanced = (g: THREE.BufferGeometry, m: THREE.Material, n: number) => {
    const mesh = new THREE.InstancedMesh(g, m, n);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Bounds would have to be rebuilt every frame, and the players are nearly always in view.
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };

  const head = instanced(headGeometry(), matte, COUNT);
  const face = instanced(faceGeometry(), faceMat, COUNT);
  const hair = [0, 1, 2, 3, 4].map((s) => instanced(hairGeometry(s), hairMat, COUNT));
  const pelvis = instanced(pelvisGeometry(), matte, COUNT);
  const sleeve = instanced(join([blob(0.071, 0.062, 0.07, 0, 0, 0), tube(0.07, 0.076, 0.0, -0.17)]), matte, COUNT * 2);
  const upperArm = instanced(join([tube(0.047, 0.041, -0.12, -UPPER_ARM), blob(0.043, 0.043, 0.043, 0, -UPPER_ARM, 0, 8, 6)]), matte, COUNT * 2);
  const forearm = instanced(tube(0.042, 0.032, 0, -FOREARM), matte, COUNT * 2);
  const hand = instanced(blob(0.04, 0.056, 0.046, 0, -FOREARM - 0.035, 0.006, 8, 6), matte, COUNT * 2);
  const shortLeg = instanced(tube(0.094, 0.112, -0.015, -0.25, 11), matte, COUNT * 2);
  const thigh = instanced(join([tube(0.08, 0.058, -0.12, -THIGH), blob(0.06, 0.06, 0.06, 0, -THIGH, 0, 8, 6)]), matte, COUNT * 2);
  const shin = instanced(shinGeometry(), matte, COUNT * 2);
  const boot = instanced(bootGeometry(), shiny, COUNT * 2);
  const parts = [head, face, ...hair, pelvis, sleeve, upperArm, forearm, hand, shortLeg, thigh, shin, boot];

  const canvas = document.createElement('canvas');
  canvas.width = ATLAS;
  canvas.height = ATLAS;
  const atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  const shirtMat = withFill(new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.8, metalness: 0 }));
  const baseTorso = torsoGeometry();
  const torsos = Array.from({ length: COUNT }, (_, i) => {
    const g = baseTorso.clone();
    const uv = g.getAttribute('uv');
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    for (let k = 0; k < uv.count; k++) {
      // Half a texel inside the cell, so neighbours do not bleed in.
      const u = clamp(uv.getX(k), 0.003, 0.997);
      const v = clamp(uv.getY(k), 0.003, 0.997);
      uv.setXY(k, ((col + u) * CELL_W) / ATLAS, 1 - ((row + 1 - v) * CELL_H) / ATLAS);
    }
    const mesh = new THREE.Mesh(g, shirtMat);
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  });
  baseTorso.dispose();

  // A soft patch under each player. It carries the grounding on its own when shadows are off.
  const patch = instanced(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), softShadowMaterial(), COUNT);
  patch.renderOrder = 1;

  const rigs = Array.from({ length: COUNT }, createRig);
  const shown: Shown[] = Array.from({ length: COUNT }, () => ({
    x: 0, z: 0, heading: 0, phase: 0, act: 0, actT: 0, began: 0, lead: 1, dive: { t: -1, dir: 0, pow: 0, side: 1 }, save: new THREE.Vector3(),
    blendT: BLEND_TIME, blendTime: BLEND_TIME,
    pose: new Float32Array(CHANNELS), from: new Float32Array(CHANNELS), scale: 1, visible: true,
  }));
  const hairOf = new Array<number>(COUNT).fill(0);
  const motion: Motion = { id: 0, fwd: 0, left: 0, speed: 0, phase: 0, time: 0, stance: 0, ready: 0, lookYaw: 0,
    ball: new THREE.Vector3(), lead: 1, touchT: 9, foot: 1, grab: { point: new THREE.Vector3(), w: 0 }, dive: { t: -1, dir: 0, pow: 0, side: 1 },
    save: new THREE.Vector3(), scale: 1, heading: 0,
  };
  const m4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const size = new THREE.Vector3();

  function setMatch(cfg: MatchConfig): void {
    const c = canvas.getContext('2d');
    if (!c) throw new Error('2D canvas is not available');
    c.clearRect(0, 0, ATLAS, ATLAS);
    const color = new THREE.Color();
    const pair = (mesh: THREE.InstancedMesh, i: number, hex: string) => {
      mesh.setColorAt(i * 2, color.set(hex));
      mesh.setColorAt(i * 2 + 1, color);
    };
    for (let i = 0; i < COUNT; i++) {
      const side = i < 11 ? 0 : 1;
      const team = getTeam(cfg.teams[side]);
      const info: PlayerInfo = team.players[i % 11];
      const keeper = i % 11 === 0;
      const kit = keeper ? team.keeperKit : team.kits[cfg.kits[side]];
      const { look } = info;
      drawShirt(c, (i % COLS) * CELL_W, Math.floor(i / COLS) * CELL_H, kit, info.number);
      head.setColorAt(i, color.set(look.skin));
      hair.forEach((mesh) => mesh.setColorAt(i, color.set(look.hair)));
      pelvis.setColorAt(i, color.set(kit.shorts));
      pair(sleeve, i, kit.pattern === 'halves' ? kit.shirt : kit.pattern === 'plain' ? kit.shirt : kit.accent);
      // Keepers wear long sleeves and gloves.
      pair(upperArm, i, keeper ? kit.shirt : look.skin);
      pair(forearm, i, keeper ? kit.shirt : look.skin);
      pair(hand, i, keeper ? '#f3efe2' : look.skin);
      pair(shortLeg, i, kit.shorts);
      pair(thigh, i, look.skin);
      pair(shin, i, kit.socks);
      pair(boot, i, look.boots);
      hairOf[i] = look.hairStyle;
      shown[i].scale = bodyScale(look.height);
    }
    for (const mesh of parts) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    atlas.needsUpdate = true;
  }

  function hide(i: number): void {
    for (const mesh of [head, face, pelvis, patch, ...hair]) mesh.setMatrixAt(i, HIDDEN);
    for (const mesh of [sleeve, upperArm, forearm, hand, shortLeg, thigh, shin, boot]) {
      mesh.setMatrixAt(i * 2, HIDDEN);
      mesh.setMatrixAt(i * 2 + 1, HIDDEN);
    }
    torsos[i].visible = false;
  }

  function place(i: number): void {
    const r = rigs[i];
    const s = shown[i];
    r.root.updateMatrixWorld(true);
    head.setMatrixAt(i, r.head.matrixWorld);
    face.setMatrixAt(i, r.head.matrixWorld);
    hair.forEach((mesh, style) => mesh.setMatrixAt(i, style === hairOf[i] ? r.head.matrixWorld : HIDDEN));
    pelvis.setMatrixAt(i, r.body.matrixWorld);
    const both = (mesh: THREE.InstancedMesh, l: THREE.Object3D, rr: THREE.Object3D) => {
      mesh.setMatrixAt(i * 2, l.matrixWorld);
      mesh.setMatrixAt(i * 2 + 1, rr.matrixWorld);
    };
    both(sleeve, r.armL, r.armR);
    both(upperArm, r.armL, r.armR);
    both(forearm, r.foreL, r.foreR);
    both(hand, r.foreL, r.foreR);
    both(shortLeg, r.legL, r.legR);
    both(thigh, r.legL, r.legR);
    both(shin, r.shinL, r.shinR);
    both(boot, r.footL, r.footR);
    torsos[i].visible = true;
    torsos[i].matrix.copy(r.torso.matrixWorld);
    torsos[i].matrixWorldNeedsUpdate = true;

    // The patch sits under the middle of the body and spreads when the player is stretched out.
    const chest = pos.setFromMatrixPosition(r.torso.matrixWorld);
    const lean = Math.hypot(chest.x - s.x, chest.z - s.z);
    const fade = 1 / (1 + Math.max(0, chest.y - 1.1) * 1.2);
    size.setScalar((1.15 + lean) * s.scale * fade);
    m4.compose(pos.set(mix(s.x, chest.x, 0.6), 0.018, mix(s.z, chest.z, 0.6)), quat.identity(), size);
    patch.setMatrixAt(i, m4);
  }

  /** Remember a dive for as long as the body still shows it: until he is on his feet, with or without the ball. */
  function followDive(s: Shown, b: PlayerState, actT: number, rel: number, restarted: boolean): void {
    const { dive } = s;
    if (b.act === Act.GkDive) {
      if (restarted || dive.t < 0) dive.side = Math.sin(rel) >= 0 ? 1 : -1;
      dive.t = actT;
      dive.dir = b.actDir;
      dive.pow = b.actPow;
    } else if (b.act === Act.GkHold && b.actPow === 1) {
      // The picture may start here, after a reload. Then nobody knows which way he went.
      if (dive.t < 0) Object.assign(dive, { t: 0.6, dir: b.heading + Math.PI / 2, pow: 0.15, side: 1 });
    } else if (b.act !== Act.Move || actT - b.actDur > RISE_TIME) dive.t = -1;
  }

  /**
   * Where a keeper who stays on his feet meets the ball. The engine lets him have it as soon as it is an arm's length away
   * on any side, so follow its flight to that point.
   */
  function meetSave(out: THREE.Vector3, b: PlayerState, ball: GameState['ball']): void {
    const { x, z } = toRoot(goal, ball.vx - b.vx, 0, ball.vz - b.vz, motion);
    const from = motion.ball;
    const speed = Math.hypot(x, z);
    const near = -(from.x * x + from.z * z) / (speed * speed);
    // Afterwards the ball is somewhere else, but the hands stay where they met it.
    if (speed < 2 || !(near > 0)) return;
    const miss = Math.hypot(from.x + x * near, from.z + z * near);
    // The engine looks once per tick, so a fast ball is a little closer by then.
    const reach = (0.8 - (speed * motion.scale) / 120) / motion.scale;
    const t = Math.max(0, near - Math.sqrt(Math.max(0, reach * reach - miss * miss)) / speed);
    out.set(from.x + x * t, from.y + (ball.vy * t - (GRAVITY / 2) * t * t) / motion.scale, from.z + z * t);
  }

  function update(prev: GameState, cur: GameState, alpha: number, time: number, dt: number, snap: boolean): void {
    const ballX = mix(prev.ball.x, cur.ball.x, alpha);
    const ballY = mix(prev.ball.y, cur.ball.y, alpha);
    const ballZ = mix(prev.ball.z, cur.ball.z, alpha);
    for (let i = 0; i < COUNT; i++) {
      const a = prev.players[i];
      const b = cur.players[i];
      const s = shown[i];
      s.visible = !b.off;
      if (b.off) {
        hide(i);
        continue;
      }
      const x = mix(a.x, b.x, alpha);
      const z = mix(a.z, b.z, alpha);
      const vx = mix(a.vx, b.vx, alpha);
      const vz = mix(a.vz, b.vz, alpha);
      const heading = a.heading + wrap(b.heading - a.heading) * alpha;
      const sameAct = a.act === b.act && b.actT >= a.actT;
      const actT = sameAct ? mix(a.actT, b.actT, alpha) : b.actT;

      const speed = Math.hypot(vx, vz);
      const moved = Math.hypot(x - s.x, z - s.z);
      // The engine may turn a player in one tick. A few hundredths of a second hides the jump.
      const turn = snap ? 1 : 1 - Math.exp(-dt / 0.045);
      s.heading = wrap(s.heading + wrap(heading - s.heading) * turn);
      const cos = Math.cos(s.heading);
      const sin = Math.sin(s.heading);
      const left = vx * sin - vz * cos;
      // Phase comes from distance, so a skipped frame moves the feet on by the right amount.
      if (!snap && moved < 3) s.phase = (s.phase + moved / (cycleLength(speed, left) * s.scale)) % 1;
      s.x = x;
      s.z = z;

      const toBall = wrap(Math.atan2(ballZ - z, ballX - x) - s.heading);
      const gap = Math.hypot(ballX - x, ballZ - z);
      motion.id = i;
      motion.fwd = vx * cos + vz * sin;
      motion.left = left;
      motion.speed = speed;
      motion.phase = s.phase;
      motion.time = time;
      motion.stance = b.stance;
      motion.ready = b.slot === 0 && b.act === Act.Move ? (1 - ease(16, 30, gap)) * (1 - ease(2.5, 5, speed)) : 0;
      // Eyes on the ball, unless it is behind the player's back.
      motion.lookYaw = -clamp(toBall, -1, 1) * (1 - ease(1.7, 2.6, Math.abs(toBall)));
      motion.scale = s.scale;
      motion.heading = s.heading;
      motion.foot = b.foot;
      motion.touchT = b.touchT < a.touchT ? b.touchT : mix(a.touchT, b.touchT, alpha);
      toRoot(motion.ball, ballX - x, ballY, ballZ - z, motion);

      const restarted = b.act !== s.act || (b.act !== Act.Move && b.actT + 0.05 < s.actT);
      if (snap) s.blendT = s.blendTime;
      else if (restarted) {
        s.from.set(s.pose);
        // A finished spin ends at a full turn, which is the same as none.
        s.from[YAW] = wrap(s.from[YAW]);
        s.blendT = 0;
        s.blendTime = blendFor(s.act, b.act);
      }
      const rel = wrap(b.actDir - s.heading);
      if (snap || restarted) {
        s.began = rel;
        s.lead = b.foot;
        // Until the flight of the ball says more: the side and the height the engine names.
        s.save.set(rel < 0 ? 0.4 : -0.4, (b.actPow * GOAL_H) / s.scale, 0.4);
      }
      if (snap) s.dive.t = -1;
      followDive(s, b, actT, rel, restarted);
      if (b.act === Act.GkSave) meetSave(s.save, b, cur.ball);
      motion.lead = s.lead;
      motion.dive = s.dive;
      motion.save = s.save;
      s.act = b.act;
      s.actT = actT;
      s.blendT += dt;
      poseFor(s.pose, b, actT, rel, s.began, motion);
      if (s.blendT < s.blendTime) {
        scratch.set(s.pose);
        s.pose.set(s.from);
        mixPose(s.pose, scratch, ease(0, s.blendTime, s.blendT));
      }
      // Last, so that no blend can pull the gloves off the ball.
      grasp(s.pose, motion.grab);

      const { root } = rigs[i];
      root.position.set(x, 0, z);
      root.rotation.y = Math.PI / 2 - s.heading;
      root.scale.setScalar(s.scale);
      applyPose(rigs[i], s.pose);
      place(i);
    }
    for (const mesh of parts) mesh.instanceMatrix.needsUpdate = true;
    patch.instanceMatrix.needsUpdate = true;
  }

  const other = new THREE.Vector3();
  return {
    group,
    setMatch,
    update,
    position: (id, out) => out.set(shown[id].x, 0, shown[id].z),
    hands(id, out) {
      out.set(0, -FOREARM - 0.07, 0.03).applyMatrix4(rigs[id].foreL.matrixWorld);
      return out.add(other.set(0, -FOREARM - 0.07, 0.03).applyMatrix4(rigs[id].foreR.matrixWorld)).multiplyScalar(0.5);
    },
    headHeight: (id) => other.setFromMatrixPosition(rigs[id].head.matrixWorld).y + 0.34 * shown[id].scale,
    setShadows(on) {
      for (const mesh of [...parts, ...torsos]) {
        mesh.castShadow = on;
        mesh.receiveShadow = on;
      }
      face.castShadow = false;
    },
    dispose() {
      for (const mesh of [...parts, patch]) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      for (const mesh of torsos) mesh.geometry.dispose();
      const ground = patch.material as THREE.MeshBasicMaterial;
      ground.map?.dispose();
      for (const m of [matte, shiny, hairMat, faceMat, shirtMat, ground]) m.dispose();
      atlas.dispose();
      group.removeFromParent();
    },
  };
}

/** Dark radial fade used for ground contact. */
export function softShadowMaterial(): THREE.MeshBasicMaterial {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d');
  if (c) {
    const g = c.createRadialGradient(32, 32, 2, 32, 32, 32);
    g.addColorStop(0, 'rgba(4,12,12,0.62)');
    g.addColorStop(0.45, 'rgba(4,12,12,0.34)');
    g.addColorStop(1, 'rgba(4,12,12,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
  }
  return new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(canvas),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}
