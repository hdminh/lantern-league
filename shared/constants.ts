export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;

/** Half length and half width of the pitch. */
export const HX = 52.5;
export const HZ = 34;

export const GOAL_HALF = 3.66;
export const GOAL_H = 2.44;
export const GOAL_DEPTH = 2;
export const POST_R = 0.06;

export const BOX_X = 16.5;
export const BOX_Z = 20.16;
export const SIX_X = 5.5;
export const SIX_Z = 9.16;
export const PEN_X = 11;
export const CIRCLE_R = 9.15;

export const BALL_R = 0.11;
export const GRAVITY = 9.81;
/** Air drag: deceleration is k * v * v. A real ball slips through the air more easily once it is fast. */
export const DRAG_FAST = 0.0135;
export const DRAG_SLOW = 0.022;
export const DRAG_FROM = 9;
export const DRAG_TO = 16;
/** Magnus force: acceleration is MAGNUS * (spin x velocity). */
export const MAGNUS = 0.0046;
/** Share of the spin that is lost per second in the air. */
export const SPIN_LOSS = 0.18;
/** Rolling on grass: constant deceleration, plus drag that grows with v * v. */
export const ROLL_A = 1.15;
export const ROLL_K = 0.017;
/** Friction of a sliding ball and in a bounce, as a coefficient. */
export const SLIDE = 0.36;
export const GRIP = 0.42;
/** Speed that a ball keeps when it bounces off post or bar. */
export const FRAME_BOUNCE = 0.62;

/** The ball leaves the foot this long after a kick action begins. */
export const KICK_WINDUP = 0.1;
export const KICK_DUR = 0.34;

/** Full power after this many seconds of holding a kick key. */
export const CHARGE_TIME = 0.85;

/** Real seconds a human gets before a restart is taken for them. */
export const RESTART_TIMEOUT = 7;

export const DEFAULT_HALF_SECONDS = 240;

export const MANUAL_LOCK = 0.9;
export const CYCLE_TIME = 1.1;
