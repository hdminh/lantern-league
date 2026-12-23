/**
 * Mixer: buses, master chain and a pool of short-lived voices.
 *
 *   match, crowd, ui buses -> compressor -> trim -> soft limit -> volume -> speakers
 *
 * It takes a BaseAudioContext, so the same graph can run in an OfflineAudioContext.
 */

/** Exponential ramps cannot reach zero, so envelopes end here instead. About -80 dB. */
const SILENCE = 0.0001;
const MAX_VOICES = 24;
/** Fade for a voice that is cut short. Long enough to hide the click. */
const CUT_FADE = 0.015;
/** Extra time before a voice is swept up in case its ended event never came. */
const SWEEP_MARGIN = 0.25;

const BUS_LEVEL = { match: 0.8, crowd: 0.7, ui: 0.55 } as const;
export type Bus = keyof typeof BUS_LEVEL;

export interface VoiceSpec {
  /** Voices with the same name share the gap below. */
  name: string;
  bus: Bus;
  /** When the pool is full, a voice can only push out one of equal or lower priority. */
  priority: number;
  level: number;
  /** Shortest time between two voices of this name, in seconds. */
  gap?: number;
}

export interface Voice {
  /** Fade out quickly and free the voice. Safe to call after it has ended. */
  stop(): void;
}

/** Times are in seconds. "at" is relative to the start of the voice. */
export interface Envelope {
  at?: number;
  peak: number;
  attack: number;
  hold?: number;
  release: number;
}

/** Building blocks for one voice. Everything made here is stopped and disconnected with it. */
export interface VoiceKit {
  readonly out: AudioNode;
  gain(level: number, dest?: AudioNode): GainNode;
  /** The cutoff moves from "from" to "to" over the given number of seconds. */
  filter(type: BiquadFilterType, q: number, from: number, to?: number, over?: number): BiquadFilterNode;
  /** Noise burst through the filters, in order, then an envelope. */
  noise(env: Envelope, filters: BiquadFilterNode[], opts?: { wide?: boolean; dest?: AudioNode }): GainNode;
  /** Enveloped oscillator that glides from one pitch to another over its length. */
  tone(wave: OscillatorType, from: number, to: number, env: Envelope, dest?: AudioNode): OscillatorNode;
  /** Steady wobble added to a parameter. */
  wobble(param: AudioParam, rate: number, depth: number, at: number, length: number): void;
}

export interface Mixer {
  readonly ctx: BaseAudioContext;
  /** Two-channel white noise, for crowd layers that should sound wide. */
  readonly wideNoise: AudioBuffer;
  /** Voices still sounding, without the ones that are fading out after a cut. */
  readonly activeVoices: number;
  bus(name: Bus): AudioNode;
  setVolume(v: number): void;
  play(spec: VoiceSpec, build: (kit: VoiceKit) => void): Voice | null;
  /** Fade out every voice on one bus. */
  stopBus(name: Bus): void;
}

export function clamp01(v: number): number {
  return Number.isNaN(v) ? 0 : Math.min(1, Math.max(0, v));
}

export function between(low: number, high: number): number {
  return low + Math.random() * (high - low);
}

interface LiveVoice {
  priority: number;
  bus: Bus;
  endsAt: number;
  cut: boolean;
  out: GainNode;
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  sounding: number;
}

function whiteNoise(ctx: BaseAudioContext, channels: number, seconds: number): AudioBuffer {
  const buffer = ctx.createBuffer(channels, Math.round(ctx.sampleRate * seconds), ctx.sampleRate);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** Straight line up to the knee, then bends towards a ceiling below full scale. */
function softLimitCurve(): Float32Array<ArrayBuffer> {
  const knee = 0.65;
  const room = 0.32;
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    const over = Math.abs(x) - knee;
    curve[i] = over <= 0 ? x : Math.sign(x) * (knee + room * Math.tanh(over / room));
  }
  return curve;
}

/** Squared, so the slider feels even to the ear. */
const loudness = (v: number): number => clamp01(v) ** 2;

export function createMixer(ctx: BaseAudioContext, startVolume = 1): Mixer {
  const volume = ctx.createGain();
  // Set at once: a slide down from full would let the first sound through.
  volume.gain.value = loudness(startVolume);
  volume.connect(ctx.destination);

  // The compressor adds make-up gain and lets fast attacks through, so it cannot prevent clipping
  // by itself. The curve after it has a fixed ceiling. No oversampling: that could overshoot it.
  const limit = ctx.createWaveShaper();
  limit.curve = softLimitCurve();
  limit.connect(volume);

  const trim = ctx.createGain();
  trim.gain.value = 0.95;
  trim.connect(limit);

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -16;
  compressor.knee.value = 12;
  compressor.ratio.value = 5;
  compressor.attack.value = 0.004;
  compressor.release.value = 0.22;
  compressor.connect(trim);

  const makeBus = (level: number): GainNode => {
    const bus = ctx.createGain();
    bus.gain.value = level;
    bus.connect(compressor);
    return bus;
  };
  const buses: Record<Bus, GainNode> = {
    match: makeBus(BUS_LEVEL.match),
    crowd: makeBus(BUS_LEVEL.crowd),
    ui: makeBus(BUS_LEVEL.ui),
  };

  const grit = whiteNoise(ctx, 1, 2);
  const wideNoise = whiteNoise(ctx, 2, 5);

  const live = new Set<LiveVoice>();
  const lastPlayed = new Map<string, number>();

  const release = (voice: LiveVoice): void => {
    if (!live.delete(voice)) return;
    for (const source of voice.sources) source.onended = null;
    for (const node of voice.nodes) node.disconnect();
  };

  const cut = (voice: LiveVoice): void => {
    if (voice.cut || !live.has(voice)) return;
    const now = ctx.currentTime;
    voice.cut = true;
    voice.endsAt = now + CUT_FADE;
    voice.out.gain.setTargetAtTime(0, now, CUT_FADE / 4);
    for (const source of voice.sources) source.stop(voice.endsAt);
  };

  const sweep = (): void => {
    for (const voice of live) {
      if (voice.endsAt + SWEEP_MARGIN < ctx.currentTime) release(voice);
    }
  };

  const countActive = (): number => {
    let count = 0;
    for (const voice of live) if (!voice.cut) count++;
    return count;
  };

  /** Make room for one more voice. False when everything playing matters more. */
  const makeRoom = (priority: number): boolean => {
    if (countActive() < MAX_VOICES) return true;
    let victim: LiveVoice | null = null;
    // The set keeps insertion order, so the oldest of equal priority wins.
    for (const voice of live) {
      if (!voice.cut && (victim === null || voice.priority < victim.priority)) victim = voice;
    }
    if (victim === null || victim.priority > priority) return false;
    cut(victim);
    return true;
  };

  const createKit = (voice: LiveVoice, t0: number): VoiceKit => {
    const own = <T extends AudioNode>(node: T): T => {
      voice.nodes.push(node);
      return node;
    };

    const run = (source: AudioScheduledSourceNode, start: () => void, stopAt: number): void => {
      own(source);
      voice.sources.push(source);
      voice.sounding++;
      voice.endsAt = Math.max(voice.endsAt, stopAt);
      source.onended = () => {
        if (--voice.sounding === 0) release(voice);
      };
      start();
      source.stop(stopAt);
    };

    /** Gain node that follows the envelope. Returns it with its start and end times. */
    const shaped = (env: Envelope, dest: AudioNode) => {
      const from = t0 + (env.at ?? 0);
      const top = from + env.attack;
      const drop = top + (env.hold ?? 0);
      const to = drop + env.release;
      const peak = Math.max(env.peak, SILENCE);
      const node = own(ctx.createGain());
      node.gain.setValueAtTime(0, from);
      node.gain.linearRampToValueAtTime(peak, top);
      node.gain.setValueAtTime(peak, drop);
      node.gain.exponentialRampToValueAtTime(SILENCE, to);
      node.connect(dest);
      return { node, from, to };
    };

    return {
      out: voice.out,
      gain(level, dest = voice.out) {
        const node = own(ctx.createGain());
        node.gain.value = level;
        node.connect(dest);
        return node;
      },
      filter(type, q, from, to = from, over = 0) {
        const node = own(ctx.createBiquadFilter());
        node.type = type;
        node.Q.value = q;
        node.frequency.setValueAtTime(from, t0);
        if (to !== from) node.frequency.exponentialRampToValueAtTime(to, t0 + over);
        return node;
      },
      noise(env, filters, opts = {}) {
        const { node, from, to } = shaped(env, opts.dest ?? voice.out);
        const buffer = opts.wide ? wideNoise : grit;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        let tail: AudioNode = source;
        for (const filter of filters) tail = tail.connect(filter);
        tail.connect(node);
        run(source, () => source.start(from, Math.random() * buffer.duration), to);
        return node;
      },
      tone(wave, from, to, env, dest = voice.out) {
        const shape = shaped(env, dest);
        const osc = ctx.createOscillator();
        osc.type = wave;
        osc.frequency.setValueAtTime(from, shape.from);
        if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, shape.to);
        osc.connect(shape.node);
        run(osc, () => osc.start(shape.from), shape.to);
        return osc;
      },
      wobble(param, rate, depth, at, length) {
        const osc = ctx.createOscillator();
        osc.frequency.value = rate;
        const amount = own(ctx.createGain());
        amount.gain.value = depth;
        osc.connect(amount);
        amount.connect(param);
        run(osc, () => osc.start(t0 + at), t0 + at + length);
      },
    };
  };

  return {
    ctx,
    wideNoise,
    get activeVoices() {
      return countActive();
    },
    bus: (name) => buses[name],
    setVolume(v) {
      volume.gain.setTargetAtTime(loudness(v), ctx.currentTime, 0.02);
    },
    play(spec, build) {
      const now = ctx.currentTime;
      const last = lastPlayed.get(spec.name);
      if (last !== undefined && now - last < (spec.gap ?? 0.04)) return null;
      sweep();
      if (!makeRoom(spec.priority)) return null;
      lastPlayed.set(spec.name, now);

      const out = ctx.createGain();
      out.gain.value = spec.level;
      out.connect(buses[spec.bus]);
      const voice: LiveVoice = {
        priority: spec.priority,
        bus: spec.bus,
        endsAt: now,
        cut: false,
        out,
        nodes: [out],
        sources: [],
        sounding: 0,
      };
      live.add(voice);
      build(createKit(voice, now));
      return { stop: () => cut(voice) };
    },
    stopBus(name) {
      for (const voice of live) if (voice.bus === name) cut(voice);
    },
  };
}
