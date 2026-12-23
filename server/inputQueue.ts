import { ALL_KEYS, Key } from '../shared/types.ts';

/** Entries to hold before consuming again after the queue ran dry. */
const JITTER_TICKS = 2;
/** A single waiting entry is used after this many ticks even if no second one arrives. */
const MAX_WAIT = 3;
/** Above this length the queue is adding visible delay, so it is shortened. */
const COLLAPSE_ABOVE = 6;
const COLLAPSE_TO = 3;
/** After this many ticks without input the keys count as released. A hidden tab sends nothing at all. */
const RELEASE_AFTER = 30;
/** Hard bound on memory for a client that floods. */
const HARD_CAP = 64;

interface Entry {
  seq: number;
  mask: number;
}

/**
 * Inputs of one side, applied one per server tick.
 *
 * `ack` is the last applied seq. It does not move while the last mask is being repeated,
 * so the client knows exactly which of its inputs are part of a snapshot.
 */
export class InputQueue {
  /** Last applied mask. */
  last = 0;
  ack = 0;
  private entries: Entry[] = [];
  private newest = 0;
  private buffering = true;
  private waited = 0;
  private dry = 0;

  get length(): number {
    return this.entries.length;
  }

  /** Add masks for seq, seq + 1, ... Entries that were already received are skipped. */
  push(seq: number, held: readonly number[]): void {
    for (let i = 0; i < held.length; i++) {
      const s = seq + i;
      if (s <= this.newest) continue;
      this.newest = s;
      this.entries.push({ seq: s, mask: held[i] & ALL_KEYS });
    }
    while (this.entries.length > HARD_CAP) {
      const dropped = this.entries.shift()!;
      this.entries[0].mask |= dropped.mask;
    }
  }

  /** Mask to apply on this tick. */
  next(): number {
    if (this.entries.length === 0) {
      this.buffering = true;
      this.waited = 0;
      // A hidden tab or a lost network sends nothing. Let go of the keys without playing a charging kick.
      if (++this.dry >= RELEASE_AFTER) this.last = Key.Cancel;
      return this.last;
    }
    this.dry = 0;
    if (this.buffering && this.entries.length < JITTER_TICKS && this.waited < MAX_WAIT) {
      this.waited++;
      return this.last;
    }
    this.buffering = false;
    this.waited = 0;
    if (this.entries.length > COLLAPSE_ABOVE) this.collapse();
    const e = this.entries.shift()!;
    this.last = e.mask;
    this.ack = e.seq;
    return e.mask;
  }

  /** Drop waiting inputs, for example while the match is paused. The last mask stays held. */
  clear(): void {
    this.entries.length = 0;
    this.buffering = true;
    this.waited = 0;
    this.dry = 0;
  }

  /** Forget the held keys too. Used when a new match starts on the same connection. */
  reset(): void {
    this.clear();
    this.last = 0;
  }

  /**
   * Shorten the queue by merging neighbours. Repeats go first because they carry no edge.
   * After that, pairs merge only where every press and release stays visible for a tick.
   */
  private collapse(): void {
    for (const repeatsOnly of [true, false]) {
      let i = 0;
      while (this.entries.length > COLLAPSE_TO && i + 1 < this.entries.length) {
        const a = this.entries[i].mask;
        const b = this.entries[i + 1];
        const merged = a === b.mask ? a : repeatsOnly ? -1 : this.mergeAt(i);
        if (merged < 0) {
          i++;
          continue;
        }
        b.mask = merged;
        this.entries.splice(i, 1);
      }
    }
  }

  /** Mask that can stand in for entries i and i + 1, or -1 when merging would hide an edge. */
  private mergeAt(i: number): number {
    const before = i === 0 ? this.last : this.entries[i - 1].mask;
    const a = this.entries[i].mask;
    const b = this.entries[i + 1].mask;
    // Nothing is known about the input after the last entry, so assume it flips every key.
    const after = i + 2 < this.entries.length ? this.entries[i + 2].mask : ~b & ALL_KEYS;
    const pressedOrReleased = a ^ before;
    if ((pressedOrReleased & (a ^ b) & (b ^ after)) !== 0) return -1;
    // Keys that changed at `a` keep a's value for one tick. The others can jump ahead to b.
    return (a & pressedOrReleased) | (b & ~pressedOrReleased);
  }
}
