/** The crowd: a steady bed that follows the match, and separate voices for its reactions. */

import type { GameState, KickKind, Phase } from '../../../shared/types.ts';
import { HX, TICK_RATE } from '../../../shared/constants.ts';
import type { Mixer } from './mixer.ts';
import { between, clamp01 } from './mixer.ts';

/* ------------------------------ Tension ------------------------------ */

/** Ball further from both goals than this adds no tension. */
const CALM_DISTANCE = 40;
const FAST_BALL = 28;
/** Time constant in seconds. The level covers about 92% of a change in one second. */
const TENSION_EASE = 0.4;

/** Lowest tension while the ball is dead. Set pieces near goal keep the crowd up. */
const PHASE_FLOOR: Record<Phase, number> = {
  kickoff: 0.3,
  play: 0.1,
  throwin: 0.1,
  corner: 0.5,
  goalkick: 0.1,
  freekick: 0.3,
  penalty: 0.8,
  goal: 0.7,
  halftime: 0.05,
  fulltime: 0.2,
};

/** 0 in midfield, 1 on either goal line between the posts. */
export function goalCloseness(x: number, z: number): number {
  return clamp01(1 - Math.hypot(HX - Math.abs(x), z) / CALM_DISTANCE);
}

/** Where the tension is heading, 0..1. */
export function tensionTarget(state: GameState): number {
  const floor = PHASE_FLOOR[state.phase];
  if (state.phase !== 'play') return floor;
  const { x, z, vx, vz } = state.ball;
  const speed = clamp01(Math.hypot(vx, vz) / FAST_BALL);
  return clamp01(floor + 0.62 * goalCloseness(x, z) + 0.28 * speed);
}

export function easeTension(level: number, target: number, dt: number): number {
  if (!(dt > 0)) return level;
  return level + (target - level) * (1 - Math.exp(-dt / TENSION_EASE));
}

/* --------------------------- Shot detection --------------------------- */

const SHOT_KINDS: ReadonlySet<KickKind> = new Set<KickKind>(['shot', 'finesse', 'chip']);
/** Shots struck this close together count as one. Online prediction can replay a kick slightly shifted. */
const SAME_SHOT_TICKS = 0.8 * TICK_RATE;
/** A jump back this large is a new match, not a prediction rewind. */
const NEW_MATCH_TICKS = 2 * TICK_RATE;

/**
 * Kick events do not say what kind of kick they were, so shots are read from the ball instead.
 * Returns the strength of a new shot, 0..1, or 0 when there is none.
 */
export function createShotWatcher(): (state: GameState) => number {
  let prev: { tick: number; kind: KickKind; kickT: number } | null = null;
  let lastShotTick = -Infinity;

  return ({ tick, ball }) => {
    const before = prev;
    prev = { tick, kind: ball.kind, kickT: ball.kickT };
    if (before === null || before.tick - tick > NEW_MATCH_TICKS) {
      lastShotTick = -Infinity;
      return 0;
    }
    if (!SHOT_KINDS.has(ball.kind)) return 0;
    if (ball.kind === before.kind && ball.kickT >= before.kickT) return 0;
    const shotTick = tick - ball.kickT * TICK_RATE;
    if (Math.abs(shotTick - lastShotTick) < SAME_SHOT_TICKS) return 0;
    lastShotTick = shotTick;
    return 0.4 + 0.6 * goalCloseness(ball.x, ball.z);
  };
}

/* -------------------------------- Bed -------------------------------- */

export interface CrowdBed {
  setTension(level: number): void;
  setOn(on: boolean): void;
}

/** Keeps kicks and reactions clear of the bed, even at full tension. */
const BED_LEVEL = 0.42;
/** 8 kHz is the lowest rate every browser must accept. The signal itself moves far slower. */
const DRIFT_RATE = 8000;
const DRIFT_SECONDS = 12;
const DRIFT_POINTS = 30;

/** Smooth random curve between -1 and 1 that loops without a seam. */
function driftBuffer(ctx: BaseAudioContext): AudioBuffer {
  const points = Array.from({ length: DRIFT_POINTS }, () => between(-1, 1));
  const buffer = ctx.createBuffer(1, DRIFT_RATE * DRIFT_SECONDS, DRIFT_RATE);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    const pos = (i / data.length) * DRIFT_POINTS;
    const index = Math.floor(pos);
    const blend = (1 - Math.cos((pos - index) * Math.PI)) / 2;
    const a = points[index]!;
    const b = points[(index + 1) % DRIFT_POINTS]!;
    data[i] = a + (b - a) * blend;
  }
  return buffer;
}

/** The bed runs for the life of the context and is only ever muted, so it is not a pooled voice. */
export function createCrowdBed(m: Mixer): CrowdBed {
  const { ctx } = m;
  const drift = driftBuffer(ctx);

  const gain = (level: number, dest: AudioNode): GainNode => {
    const node = ctx.createGain();
    node.gain.value = level;
    node.connect(dest);
    return node;
  };
  const filter = (type: BiquadFilterType, freq: number, q: number, dest: AudioNode): BiquadFilterNode => {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = freq;
    node.Q.value = q;
    node.connect(dest);
    return node;
  };
  const loop = (buffer: AudioBuffer, rate: number, dest: AudioNode): void => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    source.connect(dest);
    source.start(ctx.currentTime, Math.random() * buffer.duration);
  };
  /** Let a gain wander around its level. Each layer uses its own speed, so they never line up. */
  const wander = (node: GainNode, depth: number, rate: number): void => {
    const amount = ctx.createGain();
    amount.gain.value = depth;
    amount.connect(node.gain);
    loop(drift, rate, amount);
  };

  const gate = gain(0, m.bus('crowd'));
  const base = gain(0.7, gate);

  const hush = gain(0.12, base);
  wander(hush, 0.03, 0.37);
  loop(m.wideNoise, 1, filter('highpass', 110, 0.7, filter('lowpass', 1100, 0.5, hush)));

  const murmur = gain(0.85, base);
  wander(murmur, 0.3, 0.83);
  loop(m.wideNoise, 0.91, filter('bandpass', 235, 1.1, murmur));

  // The drift curve at this rate moves at about the pace of speech.
  const chatter = gain(0.34, base);
  wander(chatter, 0.22, 2.9);
  loop(m.wideNoise, 1.07, filter('bandpass', 540, 1.8, chatter));

  const heat = gain(0, gate);
  const heatBand = filter('bandpass', 760, 0.8, heat);
  loop(m.wideNoise, 1.13, heatBand);

  let applied = -1;
  let appliedAt = -Infinity;

  return {
    setTension(level) {
      // Called every frame. A few updates a second, each smoothed, are enough to sound continuous.
      const now = ctx.currentTime;
      if (Math.abs(level - applied) < 0.002 || now - appliedAt < 0.05) return;
      applied = level;
      appliedAt = now;
      const slide = (param: AudioParam, value: number): void => {
        param.cancelScheduledValues(now);
        param.setTargetAtTime(value, now, 0.06);
      };
      slide(base.gain, 0.6 + 0.5 * level);
      slide(heat.gain, 0.6 * level ** 1.5);
      slide(heatBand.frequency, 760 + 520 * level);
    },
    setOn(on) {
      const now = ctx.currentTime;
      gate.gain.cancelScheduledValues(now);
      gate.gain.setTargetAtTime(on ? BED_LEVEL : 0, now, on ? 0.5 : 0.15);
    },
  };
}

/* ------------------------------ Reactions ------------------------------ */

interface ReactionShape {
  priority: number;
  attack: number;
  hold: number;
  release: number;
  /** Centre of the noise band, start and end, in Hz. Falling reads as a groan, rising as hope. */
  band: [number, number];
  /** Level of the bright top layer. */
  bright: number;
  /** Separate voices inside the noise, and how far each one's pitch moves. */
  throats: number;
  bend: number;
}

const REACTIONS = {
  /** Goal. */
  roar: { priority: 9, attack: 0.16, hold: 1.5, release: 3.2, band: [560, 980], bright: 0.5, throats: 9, bend: 1.12 },
  /** Shot on its way. */
  rise: { priority: 5, attack: 0.32, hold: 0.15, release: 0.85, band: [420, 860], bright: 0.18, throats: 5, bend: 1.18 },
  /** Wide or over. */
  groan: { priority: 6, attack: 0.14, hold: 0.3, release: 1.4, band: [720, 310], bright: 0.05, throats: 8, bend: 0.74 },
  /** Save, woodwork or a red card. */
  gasp: { priority: 6, attack: 0.07, hold: 0.14, release: 0.95, band: [640, 470], bright: 0.14, throats: 6, bend: 0.92 },
  /** Restarts and small decisions. */
  stir: { priority: 2, attack: 0.4, hold: 0.25, release: 1.1, band: [250, 330], bright: 0, throats: 2, bend: 1.03 },
} satisfies Record<string, ReactionShape>;

export type Reaction = keyof typeof REACTIONS;

export function react(m: Mixer, reaction: Reaction, level: number): void {
  const shape: ReactionShape = REACTIONS[reaction];
  const { attack, hold, release, bend } = shape;
  const [from, to] = shape.band;
  const length = attack + hold + release;
  const spec = { name: `crowd-${reaction}`, bus: 'crowd', priority: shape.priority, level: clamp01(level), gap: 0.35 } as const;

  m.play(spec, (k) => {
    const env = { attack, hold, release };
    const body = k.noise({ ...env, peak: 0.95 }, [k.filter('bandpass', 0.8, from, to, length * 0.6)], { wide: true });
    k.wobble(body.gain, between(5, 8), 0.1, attack, hold + release * 0.3);
    if (shape.bright > 0) {
      k.noise({ ...env, release: release * 0.7, peak: shape.bright }, [k.filter('bandpass', 0.8, 2100)], { wide: true });
    }

    // Unrelated pitches with loose starts, so they blur into a crowd and never form a chord or a tune.
    const mouth = k.filter('bandpass', 1.6, from * 1.05, to * 1.05, length * 0.6);
    mouth.connect(k.gain(0.5));
    for (let i = 0; i < shape.throats; i++) {
      const pitch = between(115, 330);
      const at = between(0, attack * 0.8);
      const voice = k.tone(
        'sawtooth',
        pitch,
        pitch * bend * between(0.95, 1.05),
        { at, attack, hold: hold * between(0.6, 1), release: release * between(0.5, 0.9), peak: 0.9 / shape.throats },
        mouth,
      );
      k.wobble(voice.frequency, between(4, 7), pitch * 0.02, at, attack + hold);
    }
  });
}
