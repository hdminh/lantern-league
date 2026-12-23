import { TICK_RATE } from '../../../shared/constants.ts';

/** Largest change of the local tick rate. Too small to notice, enough to drain a queue in seconds. */
const MAX_ADJUST = 0.02;
const GAIN = 0.01;
/** No adjustment while the server queue is this close to the target. */
const DEAD_BAND = 0.75;
const MIN_TARGET = 2;
const MAX_TARGET = 4;

/**
 * Keeps the number of inputs waiting on the server short and steady.
 *
 * The app calls tick() at its own 60 Hz. The pacer turns each call into one input, and now and then
 * into none or two, so clocks that drift apart do not fill or starve the queue.
 */
export class Pacer {
  /** Inputs per call, 0.98 to 1.02. */
  rate = 1;
  private phase = 0.5;
  private rttMs = 0;
  private jitterMs = 0;
  private depth: number | null = null;

  get rtt(): number {
    return this.rttMs;
  }

  /** Inputs to produce for this call: 0, 1 or 2. */
  steps(): number {
    this.phase += this.rate;
    const n = Math.floor(this.phase);
    this.phase -= n;
    return n;
  }

  onRtt(sample: number): void {
    if (this.rttMs === 0) {
      this.rttMs = sample;
      return;
    }
    this.jitterMs += (Math.abs(sample - this.rttMs) - this.jitterMs) * 0.1;
    this.rttMs += (sample - this.rttMs) * 0.15;
  }

  /** unacked: inputs made locally that the snapshot does not contain. */
  onSnapshot(unacked: number): void {
    if (this.rttMs === 0) return;
    const ticks = (ms: number) => (ms / 1000) * TICK_RATE;
    // Inputs of the last round trip were still travelling when the snapshot was made. The rest waited.
    const waiting = unacked - ticks(this.rttMs);
    this.depth = this.depth === null ? waiting : this.depth + (waiting - this.depth) * 0.1;
    const target = Math.min(MAX_TARGET, Math.max(MIN_TARGET, 1.5 + ticks(this.jitterMs)));
    const error = target - this.depth;
    this.rate = Math.abs(error) < DEAD_BAND ? 1 : 1 + Math.max(-MAX_ADJUST, Math.min(MAX_ADJUST, error * GAIN));
  }

  /** Start over after a pause or a new connection. The round-trip time stays known. */
  reset(): void {
    this.rate = 1;
    this.phase = 0.5;
    this.depth = null;
  }
}
