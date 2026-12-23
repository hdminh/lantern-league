import { BALL_R, TICK_RATE } from '../../../shared/constants.ts';
import { cloneState, copyState, step } from '../../../shared/engine/index.ts';
import type { GameState, MatchConfig, Side } from '../../../shared/types.ts';

/** Longest stretch that is predicted ahead of the server, in ticks. */
export const MAX_REPLAY = 24;
/** Unacknowledged inputs kept at most. Reached only when the server goes silent. */
const MAX_PENDING = 240;
/** Corrections up to this many metres are spread over time. Larger ones snap. */
const SNAP_DISTANCE = 3;
/** Anything that moves further than this in one tick was placed there, not moving. */
const MAX_STEP = 1.5;
/** Share of the visual error left after 120 ms. */
const LEFT_AFTER_120_MS = 0.05;
const DECAY = LEFT_AFTER_120_MS ** (1 / (0.12 * TICK_RATE));
/** Index of the ball in the offset table, after the 22 players. */
const BALL = 22;

export interface PendingInput {
  seq: number;
  mask: number;
}

/**
 * Client-side copy of the match that runs ahead of the server by the unacknowledged inputs.
 *
 * `sim` is the honest prediction. `prev` and `cur` are what the renderer sees: the prediction plus
 * a shrinking offset that hides corrections. Offsets never flow back into `sim`.
 */
export class Predictor {
  cfg: MatchConfig;
  prev: GameState;
  cur: GameState;
  private readonly me: Side;
  /** Last state from the server. */
  private base: GameState;
  private readonly sim: GameState;
  /** `sim` one step earlier. */
  private readonly simPrev: GameState;
  private pending: PendingInput[] = [];
  private oppHeld = 0;
  /** x, y, z per entity. */
  private readonly offset = new Float64Array((BALL + 1) * 3);
  private cutSeen: number;

  constructor(cfg: MatchConfig, me: Side, state: GameState) {
    this.cfg = cfg;
    this.me = me;
    this.base = state;
    this.sim = cloneState(state);
    this.simPrev = cloneState(state);
    this.prev = cloneState(state);
    this.cur = cloneState(state);
    this.cutSeen = state.cut;
  }

  /** The prediction without smoothing. Read only. */
  get predicted(): GameState {
    return this.sim;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * Advance the picture by one tick. Usually there is one input. With none or two, the client is
   * adjusting its pace, and the offsets absorb the missing or extra step so motion stays even.
   */
  advance(inputs: readonly PendingInput[]): void {
    this.beginTick();
    const cut = this.sim.cut;
    const stalled = this.pending.length >= MAX_REPLAY;
    let steps = 0;
    for (const input of inputs) {
      this.pending.push(input);
      if (this.pending.length > MAX_REPLAY) continue;
      copyState(this.simPrev, this.sim);
      this.stepSim(input.mask);
      steps++;
    }
    if (this.pending.length > MAX_PENDING) this.pending.splice(0, this.pending.length - MAX_PENDING);
    if (this.sim.cut !== cut) this.offset.fill(0);
    else if (steps === 0 && inputs.length === 0 && !stalled) this.shiftByLastStep(1);
    else if (steps === 2) this.shiftByLastStep(-1);
    this.show();
  }

  /** Let offsets fade while the simulation stands still, for example during a pause. */
  idle(): void {
    this.beginTick();
    this.show();
  }

  /** Take over the server's state and replay the inputs it does not contain yet. */
  reconcile(state: GameState, ack: number, oppHeld: number): void {
    this.base = state;
    this.oppHeld = oppHeld;
    this.pending = this.pending.filter((p) => p.seq > ack);
    const cut = this.sim.cut;
    copyState(this.sim, state);
    copyState(this.simPrev, state);
    const count = Math.min(this.pending.length, MAX_REPLAY);
    for (let i = 0; i < count; i++) {
      if (i === count - 1) copyState(this.simPrev, this.sim);
      this.stepSim(this.pending[i].mask);
    }
    if (this.sim.cut !== cut) this.offset.fill(0);
    else this.absorbCorrection();
    this.show();
  }

  /** Forget unacknowledged inputs and go back to the last state from the server. */
  dropPending(): void {
    this.pending = [];
    this.reconcile(this.base, 0, this.oppHeld);
  }

  /** Call when the renderer picks up prev and cur. */
  markSeen(): void {
    this.cutSeen = this.cur.cut;
  }

  private stepSim(mask: number): void {
    // No event list: events come from the server only.
    step(this.cfg, this.sim, this.me === 0 ? [mask, this.oppHeld] : [this.oppHeld, mask]);
  }

  private beginTick(): void {
    const old = this.prev;
    this.prev = this.cur;
    this.cur = old;
    // When a cut was never drawn, keep reporting it so the renderer still snaps.
    this.prev.cut = this.cutSeen;
    for (let i = 0; i < this.offset.length; i++) this.offset[i] *= DECAY;
  }

  private shiftByLastStep(sign: 1 | -1): void {
    for (let i = 0; i <= BALL; i++) {
      const now = i === BALL ? this.sim.ball : this.sim.players[i];
      const before = i === BALL ? this.simPrev.ball : this.simPrev.players[i];
      const dx = now.x - before.x;
      const dz = now.z - before.z;
      if (Math.hypot(dx, dz) > MAX_STEP) continue;
      this.offset[i * 3] += dx * sign;
      this.offset[i * 3 + 2] += dz * sign;
    }
    this.offset[BALL * 3 + 1] += (this.sim.ball.y - this.simPrev.ball.y) * sign;
  }

  /** Choose offsets so that nothing on screen moves because of the correction itself. */
  private absorbCorrection(): void {
    for (let i = 0; i <= BALL; i++) {
      const isBall = i === BALL;
      const shown = isBall ? this.cur.ball : this.cur.players[i];
      const now = isBall ? this.sim.ball : this.sim.players[i];
      const dx = shown.x - now.x;
      const dz = shown.z - now.z;
      const dy = isBall ? this.cur.ball.y - this.sim.ball.y : 0;
      const keep = Math.hypot(dx, dy, dz) < SNAP_DISTANCE;
      this.offset[i * 3] = keep ? dx : 0;
      this.offset[i * 3 + 1] = keep ? dy : 0;
      this.offset[i * 3 + 2] = keep ? dz : 0;
      if (keep) continue;
      const from = isBall ? this.simPrev.ball : this.simPrev.players[i];
      const to = isBall ? this.prev.ball : this.prev.players[i];
      to.x = from.x;
      to.z = from.z;
      if (isBall) this.prev.ball.y = this.simPrev.ball.y;
    }
  }

  /** Write the prediction plus offsets into `cur`. */
  private show(): void {
    copyState(this.cur, this.sim);
    for (let i = 0; i < BALL; i++) {
      this.cur.players[i].x += this.offset[i * 3];
      this.cur.players[i].z += this.offset[i * 3 + 2];
    }
    const ball = this.cur.ball;
    const floor = Math.min(ball.y, BALL_R);
    ball.x += this.offset[BALL * 3];
    ball.y = Math.max(floor, ball.y + this.offset[BALL * 3 + 1]);
    ball.z += this.offset[BALL * 3 + 2];
  }
}
