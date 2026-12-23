/** One-shot recipes for the pitch and the menus. Each call plays one voice. */

import type { GameAudio } from '../contracts.ts';
import type { Mixer, Voice } from './mixer.ts';
import { between, clamp01 } from './mixer.ts';

export type UiSound = Parameters<GameAudio['ui']>[0];
export type WhistleCall = 'short' | 'long' | 'double' | 'triple';

/** Boot on leather: a dropping thump, plus a slap that gets brighter with power. */
export function kick(m: Mixer, power: number): void {
  const p = clamp01(power);
  m.play({ name: 'kick', bus: 'match', priority: 5, level: 0.55 + 0.55 * p }, (k) => {
    const pitch = between(0.94, 1.06);
    k.tone('sine', (125 + 45 * p) * pitch, 46, { peak: 0.9, attack: 0.003, release: 0.11 + 0.08 * p });
    k.noise({ peak: 0.35 + 0.5 * p, attack: 0.001, release: 0.03 + 0.03 * p }, [
      k.filter('bandpass', 0.9, 900 + 1500 * p),
    ]);
  });
}

/**
 * Dribble touch: a dull pat without the slap of a kick. It repeats all the time, so it stays far below a kick, varies a
 * little, and skips a beat when the feet are quick. Its own name keeps it from using up the gap of a kick that follows.
 */
export function touch(m: Mixer, power: number): void {
  const p = clamp01(power);
  const level = (0.13 + 0.13 * p) * between(0.75, 1);
  m.play({ name: 'touch', bus: 'match', priority: 0, level, gap: 0.2 }, (k) => {
    k.tone('sine', between(100, 125), 60, { peak: 0.8, attack: 0.008, release: 0.07 });
    k.noise({ peak: 0.45, attack: 0.006, release: 0.035 }, [k.filter('lowpass', 0.6, between(420, 560) + 350 * p)]);
  });
}

export function bounce(m: Mixer, power: number): void {
  const p = clamp01(power);
  m.play({ name: 'bounce', bus: 'match', priority: 1, level: 0.35 + 0.6 * p, gap: 0.07 }, (k) => {
    k.tone('sine', between(165, 195), 90, { peak: 0.8, attack: 0.002, release: 0.07 });
    k.noise({ peak: 0.4, attack: 0.001, release: 0.025 }, [k.filter('bandpass', 0.8, 1300)]);
  });
}

/** Goal frame: partials of a struck metal bar, which are not whole multiples of the lowest one. */
const BAR_PARTIALS = [
  { ratio: 1, peak: 0.5, ring: 1.1 },
  { ratio: 2.76, peak: 0.34, ring: 0.7 },
  { ratio: 5.4, peak: 0.2, ring: 0.4 },
  { ratio: 8.93, peak: 0.09, ring: 0.2 },
];

export function post(m: Mixer, power: number): void {
  m.play({ name: 'post', bus: 'match', priority: 8, level: 0.5 + 0.5 * clamp01(power), gap: 0.12 }, (k) => {
    const base = between(395, 430);
    for (const { ratio, peak, ring } of BAR_PARTIALS) {
      const f = base * ratio;
      k.tone('sine', f, f * 0.995, { peak, attack: 0.001, release: ring });
    }
    k.noise({ peak: 0.6, attack: 0.001, release: 0.035 }, [k.filter('bandpass', 0.7, 2200)]);
  });
}

/** Studs dragging through turf, with a dull body knock underneath. */
export function tackle(m: Mixer, power: number): void {
  const p = clamp01(power);
  m.play({ name: 'tackle', bus: 'match', priority: 4, level: 0.4 + 0.45 * p, gap: 0.1 }, (k) => {
    const scrape = k.noise({ peak: 0.8, attack: 0.02, hold: 0.04, release: 0.2 }, [
      k.filter('highpass', 0.7, 220),
      k.filter('bandpass', 0.8, 1500, 420, 0.24),
    ]);
    k.wobble(scrape.gain, between(26, 38), 0.2, 0, 0.12);
    k.tone('sine', 95, 52, { at: 0.012, peak: 0.7, attack: 0.004, release: 0.1 });
  });
}

/** Gloves closing on the ball. */
export function catchBall(m: Mixer, power: number): void {
  m.play({ name: 'catch', bus: 'match', priority: 6, level: 0.55 + 0.35 * clamp01(power), gap: 0.12 }, (k) => {
    k.tone('sine', 150, 68, { peak: 0.75, attack: 0.002, release: 0.1 });
    k.noise({ peak: 0.9, attack: 0.002, release: 0.05 }, [k.filter('bandpass', 1.1, 620)]);
    // The second hand lands a moment later.
    k.noise({ at: 0.035, peak: 0.5, attack: 0.002, release: 0.05 }, [k.filter('bandpass', 1, 980)]);
  });
}

export function net(m: Mixer): void {
  m.play({ name: 'net', bus: 'match', priority: 9, level: 0.75, gap: 0.3 }, (k) => {
    const swish = k.noise({ peak: 0.6, attack: 0.035, hold: 0.05, release: 0.45 }, [
      k.filter('highpass', 0.7, 700),
      k.filter('bandpass', 0.7, 4200, 1500, 0.5),
    ]);
    k.wobble(swish.gain, 17, 0.12, 0.03, 0.2);
    k.tone('triangle', 82, 58, { at: 0.02, peak: 0.4, attack: 0.01, release: 0.16 });
  });
}

const BLASTS: Record<WhistleCall, { at: number; hold: number }[]> = {
  short: [{ at: 0, hold: 0.16 }],
  long: [{ at: 0, hold: 0.75 }],
  double: [
    { at: 0, hold: 0.2 },
    { at: 0.42, hold: 0.6 },
  ],
  triple: [
    { at: 0, hold: 0.2 },
    { at: 0.42, hold: 0.2 },
    { at: 0.84, hold: 0.95 },
  ],
};
const BLAST_ATTACK = 0.018;
const BLAST_RELEASE = 0.07;

export function whistleLength(call: WhistleCall): number {
  const last = BLASTS[call][BLASTS[call].length - 1]!;
  return last.at + BLAST_ATTACK + last.hold + BLAST_RELEASE;
}

/** Pea whistle: two close tones that beat, a fast flutter from the pea, and some breath. */
export function whistle(m: Mixer, call: WhistleCall): Voice | null {
  // No gap here. The caller decides when one whistle may replace another.
  return m.play({ name: 'whistle', bus: 'match', priority: 10, level: 0.3, gap: 0 }, (k) => {
    for (const { at, hold } of BLASTS[call]) {
      const env = { at, attack: BLAST_ATTACK, hold, release: BLAST_RELEASE };
      const length = BLAST_ATTACK + hold + BLAST_RELEASE;
      const flutter = k.gain(0.72);
      k.wobble(flutter.gain, 41, 0.26, at, length);
      for (const [pitch, peak] of [[2540, 0.5], [2765, 0.42]] as const) {
        const reed = k.tone('triangle', pitch * 0.985, pitch, { ...env, peak }, flutter);
        k.wobble(reed.frequency, 41, 46, at, length);
      }
      k.noise({ ...env, peak: 0.3 }, [k.filter('bandpass', 3, 2700)], { dest: flutter });
    }
  });
}

/** A referee's card leaving the pocket. */
export function card(m: Mixer): void {
  m.play({ name: 'card', bus: 'match', priority: 5, level: 0.4, gap: 0.2 }, (k) => {
    k.noise({ peak: 0.5, attack: 0.012, release: 0.05 }, [k.filter('bandpass', 1.2, 2600, 4200, 0.06)]);
    k.noise({ at: 0.07, peak: 0.7, attack: 0.001, release: 0.025 }, [k.filter('bandpass', 0.9, 3400)]);
  });
}

/** Evens out how loud the four sounds are. "move" repeats the most, so it stays the quietest. */
const UI_LEVEL: Record<UiSound, number> = { move: 0.9, select: 1.3, back: 0.9, error: 0.6 };

/** Wood blocks for structure, paper for the ticket theme. Pitches are kept apart from any tune. */
export function uiSound(m: Mixer, kind: UiSound): void {
  m.play({ name: `ui-${kind}`, bus: 'ui', priority: 8, level: UI_LEVEL[kind], gap: 0.03 }, (k) => {
    const wood = (at: number, pitch: number, peak: number, ring: number): void => {
      k.tone('sine', pitch * 1.04, pitch, { at, peak, attack: 0.001, release: ring });
      k.tone('sine', pitch * 2.63, pitch * 2.6, { at, peak: peak * 0.3, attack: 0.001, release: ring * 0.45 });
      k.noise({ at, peak: peak * 0.35, attack: 0.001, release: 0.012 }, [k.filter('bandpass', 1.2, pitch * 3)]);
    };
    const paper = (at: number, from: number, to: number, peak: number, length: number): void => {
      k.noise({ at, peak, attack: length * 0.4, release: length * 0.6 }, [
        k.filter('highpass', 0.7, 1200),
        k.filter('bandpass', 0.9, from, to, at + length),
      ]);
    };
    switch (kind) {
      case 'move':
        wood(0, between(610, 650), 0.5, 0.045);
        break;
      case 'select':
        wood(0, 470, 0.7, 0.09);
        paper(0.03, 2400, 5200, 0.35, 0.11);
        break;
      case 'back':
        paper(0, 4600, 1900, 0.35, 0.1);
        wood(0.05, 330, 0.6, 0.08);
        break;
      case 'error':
        wood(0, 205, 0.8, 0.07);
        wood(0.11, 190, 0.8, 0.09);
        break;
    }
  });
}
