import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BallState, EventType, GameState, MatchEvent, Phase } from '../shared/types.ts';
import { createAudio } from '../client/src/audio/index.ts';
import { createShotWatcher, easeTension, tensionTarget } from '../client/src/audio/crowd.ts';
import { createMixer } from '../client/src/audio/mixer.ts';
import { kick, touch, whistle, whistleLength } from '../client/src/audio/sounds.ts';

/* ------------------------- Strict fake Web Audio ------------------------- */

function finite(...values: number[]): void {
  for (const v of values) if (!Number.isFinite(v)) throw new TypeError(`non-finite value: ${v}`);
}

/** Rejects what a real AudioParam rejects. "settled" is where the automation ends up. */
class FakeParam {
  settled: number;
  constructor(initial: number) {
    this.settled = initial;
  }
  get value(): number {
    return this.settled;
  }
  set value(v: number) {
    finite(v);
    this.settled = v;
  }
  private schedule(v: number, t: number): this {
    finite(v, t);
    if (t < 0) throw new RangeError('negative time');
    this.settled = v;
    return this;
  }
  setValueAtTime(v: number, t: number): this {
    return this.schedule(v, t);
  }
  linearRampToValueAtTime(v: number, t: number): this {
    return this.schedule(v, t);
  }
  exponentialRampToValueAtTime(v: number, t: number): this {
    if (v <= 0 || this.settled <= 0) throw new RangeError('exponential ramp touches zero');
    return this.schedule(v, t);
  }
  setTargetAtTime(v: number, t: number, tau: number): this {
    finite(tau);
    if (tau < 0) throw new RangeError('negative time constant');
    return this.schedule(v, t);
  }
  cancelScheduledValues(t: number): this {
    finite(t);
    return this;
  }
}

class FakeNode {
  readonly outputs = new Set<FakeNode | FakeParam>();
  readonly context: FakeContext;
  readonly kind: string;
  constructor(context: FakeContext, kind: string) {
    this.context = context;
    this.kind = kind;
    context.nodes.push(this);
  }
  connect(dest: FakeNode | FakeParam): FakeNode | undefined {
    if (dest instanceof FakeParam) {
      this.outputs.add(dest);
      return undefined;
    }
    if (!(dest instanceof FakeNode) || dest.context !== this.context) throw new TypeError('bad connect target');
    this.outputs.add(dest);
    return dest;
  }
  disconnect(): void {
    this.outputs.clear();
  }
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam(1);
}

class FakeFilter extends FakeNode {
  type = 'lowpass';
  readonly frequency = new FakeParam(350);
  readonly Q = new FakeParam(1);
}

class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam(-24);
  readonly knee = new FakeParam(30);
  readonly ratio = new FakeParam(12);
  readonly attack = new FakeParam(0.003);
  readonly release = new FakeParam(0.25);
}

class FakeShaper extends FakeNode {
  curve: Float32Array | null = null;
}

class FakeBuffer {
  readonly duration: number;
  private readonly channels: Float32Array[];
  constructor(channels: number, length: number, rate: number) {
    if (rate < 8000 || rate > 96000) throw new RangeError('unsupported sample rate');
    this.duration = length / rate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }
  getChannelData(c: number): Float32Array {
    const data = this.channels[c];
    if (data === undefined) throw new RangeError('no such channel');
    return data;
  }
}

class FakeSource extends FakeNode {
  type = 'sine';
  loop = false;
  buffer: FakeBuffer | null = null;
  readonly frequency = new FakeParam(440);
  readonly playbackRate = new FakeParam(1);
  onended: (() => void) | null = null;
  startAt: number | null = null;
  stopAt = Infinity;
  ended = false;
  start(t = 0, offset = 0): void {
    finite(t, offset);
    if (t < 0 || offset < 0) throw new RangeError('negative start');
    if (this.startAt !== null) throw new Error('started twice');
    this.startAt = t;
  }
  stop(t = 0): void {
    finite(t);
    if (this.startAt === null) throw new Error('stopped before start');
    this.stopAt = t;
  }
}

class FakeContext {
  static made: FakeContext[] = [];
  /** State a new context starts in, and what resume() does. */
  static initial = 'running';
  static resumeMode: 'ok' | 'reject' | 'pending' = 'ok';

  state = FakeContext.initial;
  currentTime = 0;
  readonly sampleRate = 8000;
  readonly nodes: FakeNode[] = [];
  readonly destination: FakeNode;
  resumes = 0;

  constructor() {
    this.destination = new FakeNode(this, 'destination');
    FakeContext.made.push(this);
  }
  createGain = () => new FakeGain(this, 'gain');
  createBiquadFilter = () => new FakeFilter(this, 'filter');
  createDynamicsCompressor = () => new FakeCompressor(this, 'compressor');
  createWaveShaper = () => new FakeShaper(this, 'shaper');
  createOscillator = () => new FakeSource(this, 'osc');
  createBufferSource = () => new FakeSource(this, 'buffer');
  createBuffer = (channels: number, length: number, rate: number) => new FakeBuffer(channels, length, rate);

  resume(): Promise<void> {
    this.resumes++;
    if (FakeContext.resumeMode === 'reject') return Promise.reject(new Error('blocked'));
    if (FakeContext.resumeMode === 'pending') return new Promise(() => {});
    this.state = 'running';
    return Promise.resolve();
  }
  suspend(): Promise<void> {
    this.state = 'suspended';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  /** Move the clock and end the sources that are due. A suspended clock stands still. */
  advance(seconds: number): void {
    if (this.state !== 'running') return;
    this.currentTime += seconds;
    for (const s of this.sources()) {
      if (!s.ended && s.stopAt <= this.currentTime) {
        s.ended = true;
        s.onended?.();
      }
    }
  }
  sources(): FakeSource[] {
    return this.nodes.filter((n): n is FakeSource => n instanceof FakeSource);
  }
  /** Sources with a planned end. The crowd bed loops forever, so it is not counted. */
  oneShots(): FakeSource[] {
    return this.sources().filter((s) => s.stopAt < Infinity);
  }
  connected(): FakeNode[] {
    return this.nodes.filter((n) => n.outputs.size > 0);
  }
}

/* ------------------------------- Fixtures ------------------------------- */

const EVENT_TYPES = Object.keys({
  whistle: true, kick: true, bounce: true, post: true, tackle: true, foul: true, yellow: true, red: true,
  offside: true, save: true, goal: true, miss: true, corner: true, throwin: true, goalkick: true,
  freekick: true, penalty: true, kickoff: true, halftime: true, fulltime: true, touch: true,
} satisfies Record<EventType, true>) as EventType[];

let nextId = 1;
function event(type: EventType, over: Partial<MatchEvent> = {}): MatchEvent {
  return { id: nextId++, type, side: 0, player: 3, x: 10, z: 2, power: 0.6, ...over };
}

/** Only the fields audio reads. The engine is not involved in these tests. */
function match(tick: number, ball: Partial<BallState> = {}, phase: Phase = 'play'): GameState {
  return {
    tick,
    phase,
    ball: { x: 0, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0, kind: 'none', kickT: 5, ...ball },
  } as unknown as GameState;
}

function lastContext(): FakeContext {
  const ctx = FakeContext.made.at(-1);
  if (ctx === undefined) throw new Error('no context was created');
  return ctx;
}

function unlocked() {
  const audio = createAudio();
  audio.unlock();
  return { audio, ctx: lastContext() };
}

/** The last gain before the speakers. */
function masterGain(ctx: FakeContext): number {
  const node = ctx.nodes.find((n) => n.outputs.has(ctx.destination));
  if (!(node instanceof FakeGain)) throw new Error('no master gain');
  return node.gain.settled;
}

/** Oscillators that belong to a whistle blast, by their pitch. */
function reeds(ctx: FakeContext): FakeSource[] {
  return ctx.oneShots().filter((s) => s.type === 'triangle' && s.frequency.settled > 2000);
}

beforeEach(() => {
  FakeContext.made = [];
  FakeContext.initial = 'running';
  FakeContext.resumeMode = 'ok';
  vi.stubGlobal('AudioContext', FakeContext);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/* --------------------------------- Tests --------------------------------- */

function useEverything(audio: ReturnType<typeof createAudio>): void {
  audio.setVolume(0.5);
  audio.setAmbience(true);
  audio.update(match(1), 1 / 60);
  for (const type of EVENT_TYPES) audio.onEvent(event(type), 0);
  for (const kind of ['move', 'select', 'back', 'error'] as const) audio.ui(kind);
  audio.setAmbience(false);
}

describe('without a usable context', () => {
  it('stays silent and creates nothing before unlock', () => {
    expect(() => useEverything(createAudio())).not.toThrow();
    expect(FakeContext.made).toHaveLength(0);
  });

  it('survives a browser with no AudioContext', () => {
    vi.stubGlobal('AudioContext', undefined);
    const audio = createAudio();
    expect(() => audio.unlock()).not.toThrow();
    expect(() => useEverything(audio)).not.toThrow();
  });

  it('survives a constructor that throws, and tries again on the next unlock', () => {
    vi.stubGlobal('AudioContext', class {
      constructor() {
        throw new Error('not allowed');
      }
    });
    const audio = createAudio();
    expect(() => audio.unlock()).not.toThrow();
    expect(() => useEverything(audio)).not.toThrow();
    vi.stubGlobal('AudioContext', FakeContext);
    audio.unlock();
    expect(FakeContext.made).toHaveLength(1);
  });

  it('closes the context when the graph cannot be built', () => {
    vi.stubGlobal('AudioContext', class extends FakeContext {
      override createDynamicsCompressor = () => {
        throw new Error('no compressor');
      };
    });
    expect(() => createAudio().unlock()).not.toThrow();
    expect(lastContext().state).toBe('closed');
  });

  it('survives a rejected resume', async () => {
    FakeContext.initial = 'suspended';
    FakeContext.resumeMode = 'reject';
    const { audio } = unlocked();
    expect(() => useEverything(audio)).not.toThrow();
    // An unhandled rejection would fail the run here.
    await new Promise((done) => setTimeout(done, 0));
  });
});

describe('unlock', () => {
  it('makes one context however often it is called', () => {
    const { audio } = unlocked();
    for (let i = 0; i < 5; i++) audio.unlock();
    expect(FakeContext.made).toHaveLength(1);
  });

  it('applies volume and ambience that were set earlier', () => {
    const audio = createAudio();
    audio.setVolume(0.5);
    audio.setAmbience(true);
    audio.unlock();
    const ctx = lastContext();
    expect(masterGain(ctx)).toBeCloseTo(0.25);
    expect(ctx.sources().filter((s) => s.loop && s.stopAt === Infinity).length).toBeGreaterThan(0);
  });

  it('plays the menu click that unlocked it, but queues no match sounds', () => {
    FakeContext.initial = 'suspended';
    FakeContext.resumeMode = 'pending';
    const { audio, ctx } = unlocked();
    for (let i = 0; i < 20; i++) audio.onEvent(event('goal'), 0);
    expect(ctx.oneShots()).toHaveLength(0);
    audio.ui('select');
    expect(ctx.oneShots().length).toBeGreaterThan(0);
  });

  it('pauses with the tab and resumes when it returns', () => {
    const listeners: (() => void)[] = [];
    const page = {
      visibilityState: 'visible',
      addEventListener: (_: string, listener: () => void) => listeners.push(listener),
    };
    vi.stubGlobal('document', page);
    const { audio, ctx } = unlocked();
    audio.unlock();
    expect(listeners).toHaveLength(1);

    page.visibilityState = 'hidden';
    listeners[0]!();
    expect(ctx.state).toBe('suspended');
    audio.onEvent(event('goal'), 0);
    expect(ctx.oneShots()).toHaveLength(0);

    page.visibilityState = 'visible';
    listeners[0]!();
    expect(ctx.state).toBe('running');
  });
});

describe('volume', () => {
  it.each([[-1, 0], [0, 0], [1, 1], [2, 1], [Infinity, 1]])('clamps %s to %s', (input, expected) => {
    const { audio, ctx } = unlocked();
    audio.setVolume(input);
    expect(masterGain(ctx)).toBe(expected);
  });

  it('is already set when the first sound plays', () => {
    const slide = vi.spyOn(FakeParam.prototype, 'setTargetAtTime');
    const audio = createAudio();
    audio.setVolume(0);
    audio.unlock();
    expect(masterGain(lastContext())).toBe(0);
    expect(slide).not.toHaveBeenCalled();
    slide.mockRestore();
  });

  it('ignores NaN', () => {
    const { audio, ctx } = unlocked();
    audio.setVolume(1);
    audio.setVolume(NaN);
    expect(masterGain(ctx)).toBe(1);
  });

  it('is clamped by the mixer as well', () => {
    const ctx = new FakeContext();
    const mixer = createMixer(ctx as unknown as BaseAudioContext);
    for (const [input, expected] of [[-2, 0], [3, 1], [NaN, 0]] as const) {
      mixer.setVolume(input);
      expect(masterGain(ctx)).toBe(expected);
    }
  });

  it('puts a compressor and a bounded curve before the speakers', () => {
    const { ctx } = unlocked();
    expect(ctx.nodes.some((n) => n instanceof FakeCompressor && n.outputs.size > 0)).toBe(true);
    const shaper = ctx.nodes.find((n): n is FakeShaper => n instanceof FakeShaper)!;
    const curve = [...shaper.curve!];
    expect(Math.max(...curve.map(Math.abs))).toBeLessThan(1);
    expect(curve.every((v, i) => i === 0 || v >= curve[i - 1]!)).toBe(true);
  });
});

describe('events', () => {
  it.each(EVENT_TYPES)('%s makes a sound for every viewer', (type) => {
    for (const mySide of [0, 1, -1] as const) {
      const { audio, ctx } = unlocked();
      audio.onEvent(event(type), mySide);
      expect(ctx.oneShots().length).toBeGreaterThan(0);
    }
  });

  it('ignores unknown types and copes with odd power values', () => {
    const { audio, ctx } = unlocked();
    audio.onEvent(event('nonsense' as EventType), 0);
    audio.onEvent(event('toString' as EventType), 0);
    expect(ctx.oneShots()).toHaveLength(0);
    for (const power of [NaN, -3, 0, 50, Infinity]) {
      for (const type of EVENT_TYPES) audio.onEvent(event(type, { power }), 0);
      ctx.advance(10);
    }
  });

  it('plays all four menu sounds', () => {
    const { audio, ctx } = unlocked();
    for (const kind of ['move', 'select', 'back', 'error'] as const) {
      const before = ctx.oneShots().length;
      audio.ui(kind);
      expect(ctx.oneShots().length).toBeGreaterThan(before);
    }
  });

  it('cheers louder when my side scores', () => {
    const roar = (mySide: 0 | 1 | -1): number => {
      const { audio, ctx } = unlocked();
      // Buses are the gains that feed the compressor. A voice is a gain that feeds a bus.
      const compressor = ctx.nodes.find((n) => n instanceof FakeCompressor)!;
      const buses = ctx.nodes.filter((n) => n.outputs.has(compressor));
      const crowdBus = buses[1]!;
      audio.onEvent(event('goal', { side: 0 }), mySide);
      const voices = ctx.nodes.filter((n): n is FakeGain => n instanceof FakeGain && n.outputs.has(crowdBus));
      expect(voices).toHaveLength(1);
      return voices[0]!.gain.settled;
    };
    expect(roar(0)).toBeGreaterThan(roar(-1));
    expect(roar(-1)).toBeGreaterThan(roar(1));
  });

  /** Loudness of the one voice that a recipe plays on the match bus. */
  const level = (recipe: typeof kick, power: number): number => {
    const ctx = new FakeContext();
    const mixer = createMixer(ctx as unknown as BaseAudioContext);
    const matchBus = mixer.bus('match') as unknown as FakeNode;
    recipe(mixer, power);
    return ctx.nodes.find((n): n is FakeGain => n instanceof FakeGain && n.outputs.has(matchBus))!.gain.settled;
  };

  it('scales the kick with power', () => {
    expect(level(kick, 1)).toBeGreaterThan(level(kick, 0.2) * 1.5);
  });

  it('keeps the hardest dribble touch far below the softest kick', () => {
    expect(level(touch, 1)).toBeGreaterThan(level(touch, 0));
    expect(level(touch, 1)).toBeLessThan(level(kick, 0) * 0.5);
  });

  it('still plays a kick right after a dribble touch', () => {
    const { audio, ctx } = unlocked();
    audio.onEvent(event('touch'), 0);
    const before = ctx.oneShots().length;
    ctx.advance(1 / 60);
    audio.onEvent(event('kick'), 0);
    expect(ctx.oneShots().length).toBeGreaterThan(before);
  });

  it('drops some of the touches when they come in a quick burst', () => {
    const { audio, ctx } = unlocked();
    const starts = (): number => new Set(ctx.oneShots().map((s) => s.startAt)).size;
    for (let i = 0; i < 60; i++) {
      audio.onEvent(event('touch'), 0);
      ctx.advance(1 / 60);
    }
    expect(starts()).toBeGreaterThan(3);
    expect(starts()).toBeLessThan(9);
  });
});

describe('whistle', () => {
  it('has four calls of growing length', () => {
    const lengths = (['short', 'long', 'double', 'triple'] as const).map(whistleLength);
    expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    const blasts = (['short', 'long', 'double', 'triple'] as const).map((call) => {
      const ctx = new FakeContext();
      whistle(createMixer(ctx as unknown as BaseAudioContext), call);
      return new Set(reeds(ctx).map((s) => s.startAt)).size;
    });
    expect(blasts).toEqual([1, 1, 2, 3]);
  });

  it('keeps the full-time call whichever event comes first', () => {
    for (const order of [['whistle', 'fulltime'], ['fulltime', 'whistle']] as const) {
      const { audio, ctx } = unlocked();
      for (const type of order) audio.onEvent(event(type), 0);
      const sounding = reeds(ctx).filter((s) => s.stopAt > 0.05);
      expect(new Set(sounding.map((s) => s.startAt)).size).toBe(3);
    }
  });

  it('blows once when a foul and its whistle arrive together', () => {
    const { audio, ctx } = unlocked();
    audio.onEvent(event('foul'), 0);
    const once = reeds(ctx).length;
    audio.onEvent(event('whistle'), 0);
    audio.onEvent(event('penalty'), 0);
    expect(reeds(ctx)).toHaveLength(once);
    ctx.advance(3);
    audio.onEvent(event('foul'), 0);
    expect(reeds(ctx)).toHaveLength(once * 2);
  });
});

describe('voices', () => {
  it('disconnects every node once its voice has ended', () => {
    const { audio, ctx } = unlocked();
    const idle = ctx.connected().length;
    for (const type of EVENT_TYPES) audio.onEvent(event(type), 0);
    audio.ui('select');
    expect(ctx.connected().length).toBeGreaterThan(idle);
    ctx.advance(20);
    expect(ctx.connected().length).toBe(idle);
  });

  it('caps the pool, lets important sounds in, and drains to zero', () => {
    const ctx = new FakeContext();
    const mixer = createMixer(ctx as unknown as BaseAudioContext);
    const play = (name: string, priority: number) =>
      mixer.play({ name, bus: 'match', priority, level: 1 }, (k) => {
        k.tone('sine', 200, 100, { peak: 1, attack: 0.01, release: 5 });
      });
    for (let i = 0; i < 100; i++) play(`low-${i}`, 1);
    expect(mixer.activeVoices).toBe(24);
    expect(play('high', 9)).not.toBeNull();
    expect(mixer.activeVoices).toBe(24);

    for (let i = 0; i < 100; i++) play(`top-${i}`, 9);
    expect(play('late', 1)).toBeNull();

    ctx.advance(10);
    expect(mixer.activeVoices).toBe(0);
    expect(ctx.oneShots().every((s) => s.outputs.size === 0)).toBe(true);
  });

  it('never lets a dribble touch push out another sound', () => {
    const ctx = new FakeContext();
    const mixer = createMixer(ctx as unknown as BaseAudioContext);
    for (let i = 0; i < 24; i++) {
      mixer.play({ name: `bounce-${i}`, bus: 'match', priority: 1, level: 1 }, (k) => {
        k.tone('sine', 200, 100, { peak: 1, attack: 0.01, release: 5 });
      });
    }
    const before = ctx.oneShots().length;
    touch(mixer, 1);
    expect(ctx.oneShots()).toHaveLength(before);
  });

  it('frees a voice whose ended event never fires', () => {
    const ctx = new FakeContext();
    const mixer = createMixer(ctx as unknown as BaseAudioContext);
    kick(mixer, 1);
    ctx.currentTime = 5;
    kick(mixer, 1);
    expect(mixer.activeVoices).toBe(1);
  });

  it('can be stopped twice, and after it has ended', () => {
    const ctx = new FakeContext();
    const voice = whistle(createMixer(ctx as unknown as BaseAudioContext), 'long')!;
    voice.stop();
    voice.stop();
    ctx.advance(3);
    expect(() => voice.stop()).not.toThrow();
  });

  it('drops repeats of one sound inside its gap', () => {
    const { audio, ctx } = unlocked();
    audio.onEvent(event('bounce'), 0);
    const one = ctx.oneShots().length;
    audio.onEvent(event('bounce'), 0);
    expect(ctx.oneShots()).toHaveLength(one);
  });
});

describe('crowd', () => {
  it('builds the bed once, however often ambience changes', () => {
    const { audio, ctx } = unlocked();
    audio.setAmbience(true);
    const nodes = ctx.nodes.length;
    for (let i = 0; i < 6; i++) audio.setAmbience(i % 2 === 1);
    expect(ctx.nodes).toHaveLength(nodes);
  });

  it('raises tension near either goal and with ball speed', () => {
    const calm = tensionTarget(match(0));
    const right = tensionTarget(match(0, { x: 46 }));
    const left = tensionTarget(match(0, { x: -46 }));
    expect(right).toBeGreaterThan(calm + 0.3);
    expect(left).toBeCloseTo(right);
    expect(tensionTarget(match(0, { vx: 25 }))).toBeGreaterThan(calm + 0.2);
    expect(tensionTarget(match(0, { x: 52, vx: 90 }))).toBeLessThanOrEqual(1);
  });

  it('eases tension over about a second at any frame rate', () => {
    const after = (fps: number, seconds: number): number => {
      let level = 0;
      for (let i = 0; i < fps * seconds; i++) level = easeTension(level, 1, 1 / fps);
      return level;
    };
    expect(after(60, 0.1)).toBeLessThan(0.3);
    expect(after(60, 1)).toBeGreaterThan(0.85);
    expect(after(30, 1)).toBeCloseTo(after(120, 1), 5);
    for (const dt of [0, -1, NaN]) expect(easeTension(0.4, 1, dt)).toBe(0.4);
  });

  it('swells once per shot and not for passes', () => {
    const watch = createShotWatcher();
    expect(watch(match(100, { kind: 'pass', kickT: 0.5 }))).toBe(0);
    expect(watch(match(102, { kind: 'pass', kickT: 0.01 }))).toBe(0);
    expect(watch(match(200, { kind: 'shot', kickT: 0.02, x: 40 }))).toBeGreaterThan(0);
    expect(watch(match(201, { kind: 'shot', kickT: 0.03, x: 41 }))).toBe(0);
    // Prediction rewinds and replays the same kick, a little later.
    expect(watch(match(196, { kind: 'pass', kickT: 1 }))).toBe(0);
    expect(watch(match(202, { kind: 'shot', kickT: 0.01, x: 41 }))).toBe(0);
    // A different shot, then a new match that starts again from tick 0.
    expect(watch(match(400, { kind: 'finesse', kickT: 0.02, x: 40 }))).toBeGreaterThan(0);
    expect(watch(match(0))).toBe(0);
    expect(watch(match(390, { kind: 'chip', kickT: 0.01, x: 40 }))).toBeGreaterThan(0);
  });

  it('plays the swell through update()', () => {
    const { audio, ctx } = unlocked();
    audio.update(match(10), 1 / 60);
    expect(ctx.oneShots()).toHaveLength(0);
    audio.update(match(11, { kind: 'shot', kickT: 0, x: 38 }), 1 / 60);
    expect(ctx.oneShots().length).toBeGreaterThan(0);
  });

  it('runs a long stretch of frames without leaving nodes behind', () => {
    const { audio, ctx } = unlocked();
    audio.setAmbience(true);
    const idle = ctx.connected().length;
    for (let i = 0; i < 1200; i++) {
      audio.update(match(i, { x: 50 * Math.sin(i / 90), vx: 12, kind: i % 200 < 100 ? 'shot' : 'pass', kickT: (i % 100) / 60 }), 1 / 60);
      if (i % 7 === 0) audio.onEvent(event(EVENT_TYPES[(i / 7) % EVENT_TYPES.length]!), 1);
      ctx.advance(1 / 60);
    }
    ctx.advance(20);
    expect(ctx.connected()).toHaveLength(idle);
  });
});
