import type { MatchEvent, Side } from '../../../shared/types.ts';
import type { GameAudio } from '../contracts.ts';
import type { CrowdBed } from './crowd.ts';
import type { Mixer } from './mixer.ts';
import { createCrowdBed, createShotWatcher, easeTension, react, tensionTarget } from './crowd.ts';
import { createEventSounds } from './events.ts';
import { clamp01, createMixer } from './mixer.ts';
import { uiSound } from './sounds.ts';

const DEFAULT_VOLUME = 0.7;
/** Menu sounds may queue this long after a resume request, so the click that unlocks audio is heard. */
const RESUME_GRACE_MS = 300;

interface Engine {
  ctx: AudioContext;
  mixer: Mixer;
  play: (ev: MatchEvent, mySide: Side | -1) => void;
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/** Null when the browser has no Web Audio or refuses to give out a context. */
function createEngine(volume: number): Engine | null {
  if (typeof AudioContext === 'undefined') return null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    const mixer = createMixer(ctx, volume);
    return { ctx, mixer, play: createEventSounds(mixer) };
  } catch {
    // Contexts are a limited resource, so do not leave a half-built one open.
    ctx?.close().catch(() => {});
    return null;
  }
}

export function createAudio(): GameAudio {
  let engine: Engine | null = null;
  let bed: CrowdBed | null = null;
  let volume = DEFAULT_VOLUME;
  let ambience = false;
  let tension = 0;
  let resumeAskedAt = -Infinity;
  const newShot = createShotWatcher();

  const resume = (): void => {
    if (engine === null) return;
    resumeAskedAt = performance.now();
    // A blocked context rejects or stays pending. The next unlock() tries again.
    engine.ctx.resume().catch(() => {});
  };

  const followTab = (): void => {
    if (engine === null) return;
    if (pageHidden()) engine.ctx.suspend().catch(() => {});
    // No state check: a suspend that is still in progress reports "running".
    else resume();
  };

  /**
   * The mixer, if sound can be heard now. A suspended context has a frozen clock,
   * so anything started on it would pile up and play at once when it resumes.
   */
  const audible = (): Engine | null => (engine?.ctx.state === 'running' ? engine : null);

  const applyAmbience = (): void => {
    if (engine === null) return;
    if (ambience && bed === null) {
      bed = createCrowdBed(engine.mixer);
      bed.setTension(tension);
    }
    bed?.setOn(ambience);
    if (!ambience) engine.mixer.stopBus('crowd');
  };

  return {
    unlock() {
      if (engine === null) {
        engine = createEngine(volume);
        if (engine === null) return;
        applyAmbience();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', followTab);
      }
      if (engine.ctx.state !== 'running' && !pageHidden()) resume();
    },

    setVolume(v) {
      if (Number.isNaN(v)) return;
      volume = clamp01(v);
      engine?.mixer.setVolume(volume);
    },

    onEvent(ev, mySide) {
      audible()?.play(ev, mySide);
    },

    update(state, dt) {
      tension = easeTension(tension, tensionTarget(state), dt);
      const shot = newShot(state);
      const ready = audible();
      if (ready === null) return;
      bed?.setTension(tension);
      if (shot > 0) react(ready.mixer, 'rise', shot);
    },

    ui(kind) {
      if (engine === null) return;
      const starting = performance.now() - resumeAskedAt < RESUME_GRACE_MS;
      if (engine.ctx.state === 'running' || starting) uiSound(engine.mixer, kind);
    },

    setAmbience(on) {
      if (on === ambience) return;
      ambience = on;
      applyAmbience();
    },
  };
}
