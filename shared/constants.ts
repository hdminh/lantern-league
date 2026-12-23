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
export const GRAVITY = 10.5;
/** Linear drag per second in the air. */
export const AIR_DRAG = 0.12;
/** Rolling: constant deceleration plus linear drag. */
export const ROLL_DECEL = 1.3;
export const ROLL_DRAG = 0.3;
export const BOUNCE = 0.56;
export const BOUNCE_GRIP = 0.78;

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
