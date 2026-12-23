# Ball and body physics

What moves the ball is always a force or a foot. No outcome is drawn from a table when it can be read from positions and
speeds. Chance only enters as aim error: a kick, a touch or a save is a little off, and how much depends on the player and
the situation. Everything is deterministic per (seed, tick, player), because clients replay ticks.

Units: metres, seconds, radians per second. y is up.

## Ball (`shared/engine/ball.ts`)

| Effect | Model |
|---|---|
| Gravity | 9.81 |
| Air drag | quadratic, `-k v²`. k is higher below 12 m/s (drag crisis of a real ball) |
| Curl, dip, float | Magnus force `c (ω × v)` from a full 3D spin (`wx`, `wy`, `wz`) |
| Bounce | restitution drops with impact speed. Friction at the contact point trades slip for spin |
| Ground | slides with kinetic friction until it rolls, then a small constant rolling resistance plus air drag |
| Frame | posts and bar are round. The ball reflects about the contact normal, so it can go in off the post |

`solveKick` finds the launch velocity that takes the ball through a point, with the chosen spin, by running the same
stepper. So the aim is exact and all inaccuracy comes from the kicker.

## Dribbling (`shared/engine/dribble.ts`)

The ball is never glued to the player. `ball.owner` means "this player is the one in charge of it", while the ball rolls
freely between touches. A touch is possible when the ball is within reach of a foot. Each touch sends the ball to where the
player will be at the next one.

- Jogging: short touches, ball close. Sprinting: longer touches, ball further ahead, slower to turn.
- Every touch has an error. It grows with speed, turn angle, pressure and tiredness, and shrinks with the dribbling rating.
- When the ball gets out of the control radius it is loose, and anyone may take it.
- A kick needs the foot at the ball. A kick asked for while the ball is ahead is played at the next contact.

## First touch

Quality depends on: relative speed, height, bounce, spin, stretch (distance from the body), angle between body and ball,
own running speed, pressure, tiredness and the dribbling rating. The better it is, the more of the incoming speed is
killed and the closer the ball goes to where the player wants it. A poor touch runs away at a speed and angle that follow
from the incoming ball. Arrows give the direction of the touch, E pushes it further into space, C kills it dead.

## Skill moves (`shared/engine/skills.ts`)

| Keys | Move |
|---|---|
| Shift + forward, sprinting | Knock it past and chase |
| Shift + forward, slow | Stepovers |
| Shift + diagonal | Body feint |
| Shift + sideways, slow | Croqueta (foot to foot) |
| Shift + sideways, running | Roulette |
| Shift + back, slow | Drag back |
| Shift + back, running | Cruyff turn |
| Shift + Z + arrow | Elastico |
| Shift + Q + arrow | Rainbow flick over the defender |
| D, then S before letting go | Fake shot |

During a move the ball follows the foot. The exit touch has an error like any other touch, larger for hard moves and weak
dribblers. A machine-controlled defender close by can be wrong-footed.

## Passing and through balls (`shared/engine/passing.ts`)

- A pass is led to where the receiver meets it, with a speed he can control.
- A through ball searches the space ahead of each runner for the point where he arrives before any defender and before the
  keeper, on a line that no defender can cut. The weight of the pass matches his run.
- Lofted balls carry backspin and hold up. Crosses swing.

## Shooting

Speed 19 to 33 m/s. Error grows with power above 80 %, body angle, own speed, pressure, a bouncing or fast incoming ball.
Leaning back at full power lifts the ball over. Z+D swerves, Q+D chips.

## Goalkeepers (`shared/engine/keeper.ts`)

1. Reaction time, longer when the view is blocked or the ball is deflected.
2. Reads the flight. Curl and dip are underestimated at first and corrected as the ball comes nearer.
3. Moves his feet, then dives when stepping is not enough. A dive has a real take-off speed and arm reach.
4. The save is geometric: the ball must meet the hands or the body. How cleanly decides between catch, parry and fingertip.
   A parry reflects with damping, so rebounds and deflected goals happen.
