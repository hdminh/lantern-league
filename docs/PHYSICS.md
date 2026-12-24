# Ball and body physics

What moves the ball is always a force, a foot, a hand or a body. How a kick, a touch or a save turns out is read from
positions and speeds. Chance only enters there as a small error, and how large it is depends on the player and the
situation. Duels are different: whether a tackle wins the ball, is a foul, or a defender falls for a feint is rolled, with
odds that follow from positions and ratings.

Everything is deterministic, because clients replay ticks. A random number depends on the seed, the player, its purpose
and the tick. Kicks and touches use the number of the contact (`ball.touches`) instead of the tick, so a touch that comes
one tick later turns out the same.

Units: metres, seconds, radians per second. y is up.

## Ball (`shared/engine/ball.ts`)

| Effect | Model |
|---|---|
| Gravity | 9.81 |
| Air drag | quadratic, `-k v²`. k falls between 9 and 16 m/s (drag crisis of a real ball), so a fast ball flies more easily |
| Curl, dip, float | Magnus force `c (ω × v)` from a full 3D spin (`wx`, `wy`, `wz`) that fades slowly |
| Bounce | restitution drops with impact speed. Friction at the contact point trades slip for spin |
| Ground | slides with kinetic friction until it rolls, then a small constant rolling resistance plus air drag. Side spin bends it a little |
| Frame | posts and bar are round. The ball reflects about the contact normal, so it can go in off the post |

`aimAt` finds the launch velocity that takes a flying ball through a point, with the chosen spin, by running the same
flight steps as the match. For a rolling ball `rollSpeed` gives the launch speed for a distance and `rollArrive` the time
it takes. So the aim is exact and all inaccuracy comes from the kicker.

## Running (`shared/engine/movement.ts`, `shared/engine/ctx.ts`)

A body has inertia. The faster it runs, the less it can speed up or turn. `travel()` is the time a player needs to reach a
point: the distance at a sprint, plus what it costs to start or to turn round. `meet()` runs it along the coming path of a
loose ball. Chasing, switching and the next-player marker share this one estimate.

## Dribbling (`shared/engine/dribble.ts`)

The ball is never glued to the player. `ball.owner` means "this player is the one in charge of it", while the ball rolls
freely between touches. A touch is possible when the ball is within reach of a foot. Each touch (`tap`) sends the ball to
where the player will be at the next one, and `steerCarrier` makes him run to meet it there.

- Jogging: short touches, ball close. Sprinting: longer touches, ball further ahead, slower to turn.
- Close control: when an opponent will be near the ball at the next contact, the touches become shorter and the ball stays
  nearer. Good dribblers shorten them more.
- Every touch has an error. It grows with speed, turn angle, pressure, stretch and tiredness, and shrinks with the
  dribbling rating.
- A ball more than 2.3 m away, or about 3.4 m at a sprint, is loose, and anyone may take it. When it is only out of the
  carrier's reach, an opponent who is nearer already takes it.
- Shielding (`shieldBall`): the sole drags the ball to the side away from the nearest opponent and keeps it there.
- A kick needs the foot at the ball. A kick or a skill move asked for while the ball is ahead is played at the next
  contact. The move is chosen when the keys go down.

## First touch (`touchQuality` and `control` in `shared/engine/dribble.ts`)

Quality depends on: relative speed, height, bounce, spin, stretch (distance from the body), angle between body and ball,
own running speed, pressure, tiredness and the dribbling rating. The better it is, the more of the incoming speed is
killed and the closer the ball goes to where the player wants it.

The speed that the foot did not kill is left over. In about one touch out of three the ball slips on under the foot, in
the others the stiff foot sends it back like a wall. It never goes quite straight, and a bad touch also lets it pop up.
After a heavy one the player is off balance and cannot touch the ball again for up to 0.6 s.

An arrow pressed as the ball arrives gives the direction of the touch and E pushes it further into space. C kills it dead,
also with an arrow held. An arrow pressed much earlier that points away from the ball makes the receiver leave the pass.
Arrows still held from aiming the pass do not count until they are pressed again.

## Skill moves (`shared/engine/skills.ts`)

`choose` picks the move from the angle between the arrow and the way the player faces, and from his speed, at the moment
Shift and an arrow are both down. Z or Q must be held by then. Between two arrows the player brakes, so a slow change from a
jog already gives the slow move.

| Keys | Move |
|---|---|
| Shift + forward, sprinting (over 5.5 m/s) | Knock it past and chase |
| Shift + forward, slower | Stepovers |
| Shift + diagonal | Body feint |
| Shift + sideways, standing or slow | Croqueta (foot to foot) |
| Shift + sideways, running (over 4.2 m/s) | Roulette |
| Shift + back, standing or slow | Drag back |
| Shift + back, running (over 3 m/s) | Cruyff turn |
| Shift + Z + arrow, not back | Elastico |
| Shift + Q + arrow, forward or diagonal | Rainbow flick over the defender |
| S while D is held, on the ball | Fake shot. He leaves along the arrows, or straight on. D still held from the chase does not count |

In most moves the foot leads the ball. In the knock-on, the stepovers and the feint it rolls freely between touches, and
the flick sends it through the air, to come down in front of the running player. With a man dead ahead the knock goes past
him on one side, and it needs room: right in front of him it hits him. The exit touch has an error like any other touch, larger for hard moves and weak
dribblers. A machine-controlled defender close in front can be wrong-footed. After a move the player needs a moment before
the next one.

## Passing and through balls (`shared/engine/passing.ts`)

- The margin of a pass is the number of seconds by which the ball beats every opponent along its way. Negative means that
  somebody cuts it out. Each opponent gets a moment to read the pass, then the same estimate as `travel()`. A ball in the
  air can only be reached while it climbs and where it comes down.
- The arrows and the power choose the receiver. A man who cannot be reached is hardly the one meant.
- A pass is led to where the receiver meets it, on the side away from his marker, with a speed he can control. It is played
  harder when the margin is small.
- A through ball searches the space ahead of each runner. It weighs the margin, the ground gained and the arrows, and takes
  the best place. The weight of the pass matches his run, and he takes the ball in his stride.
- When the ball a human asked for would be cut out, W looks for another depth, then for the other height, then for a safe
  pass to feet. It can still be cut out when nothing better is on.
- A header reaches team-mates up to 19 m away.
- Lofted balls carry backspin and hold up. Crosses swing.

## Shooting (`shared/engine/kicks.ts`)

A shot leaves at 19 to 34 m/s, a finesse shot and a direct free kick slower. The error grows with power above 80 %, body
angle, own speed, pressure, stretch, tiredness and a bouncing or fast incoming ball. Leaning back at full power lifts the
ball over. Z+D swerves, Q+D chips, and the power of a chip decides how far it carries.

## Duels (`shared/engine/possession.ts`)

- A tackle has to reach the ball or the man. Then the odds count: ratings, the angle, how far the ball is from the
  carrier's feet, whether his body covers it, shielding and skill moves.
- With both players at the ball, the opponent may poke it away.
- An opponent has to see a fast ball coming before he can play it. That is rolled once per kick.
- A body in the way of a fast ball meets it in any case. A hard one bounces off, and the angle follows from where it hit him.

## Goalkeepers (`shared/engine/keeper.ts`)

1. Reaction time, longer when the view is blocked. A deflection starts it again, a little shorter.
2. Reads the flight. Curl is underestimated at first, and he is a little off anyway. Both shrink as the ball comes nearer.
3. Moves his feet, then dives when stepping is not enough. A dive has a real take-off speed and arm reach.
4. The save is geometric: the ball must meet the body or the hands. `handsAt()` says where the hands are during a dive. How
   cleanly they meet the ball and how fast it is decide between catch, parry and fingertip. A high ball in a crowd is
   punched. A parry reflects with damping, so rebounds and deflected goals happen.
5. An attacker who walks the ball into his reach loses it when the keeper is nearer to it.
6. After a catch in a dive he lies with the ball for about a second before he can play it.
7. At a penalty he guesses the side and leaves with the kick. The hands go to the height of the ball.
