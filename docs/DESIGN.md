# Lantern League: design

An original 11v11 football game for the browser. Two players online by room code, or one player against the AI.
It uses a familiar keyboard layout for the genre. Its name, clubs, players, stadium, interface and sound are its own.

## Approved scope

- 3D, side-on broadcast camera, no install.
- Vs AI with three difficulty levels.
- Online 1v1: create a room, send the code, play. The server owns the match.
- Two 4-minute halves, offside, fouls, cards, corners, throw-ins, free kicks, penalties.
- Eight invented clubs. Ratings affect speed, dribbling and first touch, passing, shooting, tackling and goalkeeping.
- Not included: player cards, transfers, accounts, ranked play.

## Controls

| Key | With the ball | Without the ball |
|---|---|---|
| Arrows | Move | Move |
| E | Sprint | Sprint |
| S | Short pass | Switch player |
| A | Long pass, cross | Slide tackle |
| W | Through ball | Keeper rushes out |
| D | Shoot | Hold to press |
| C | Shield, stop a pass dead | Jockey |
| Q | Modifier | Hold for second-man press |
| Space | | Standing tackle |
| Z | Modifier | |
| Shift + arrows | Skill move | Switch by direction |

Combos: Q+W lofted through ball, Z+D finesse shot, Q+D chip, Z+W one-two. Esc pauses.
Kicks charge while the key is held and leave on release. While the ball rolls ahead of the player, the kick waits for his
next contact with it.

The skill move depends on the arrow, seen from where the player faces, and on his speed. Shift+Z+arrow is an elastico and
Shift+Q+arrow a rainbow flick, which only goes forward or diagonal. S pressed while D is still held is a fake shot. An arrow
pressed as the ball arrives gives the direction of the first touch. `docs/PHYSICS.md` has the full list.

## Player switching

- Control jumps to the receiver when you pass.
- S picks the best-placed defender. A marker shows who comes next, computed by the same function as the switch.
- Auto-switch covers loose balls and lost possession. A setting turns it off.

## Rules that differ from real football

- There are no substitutes, so a goalkeeper is never sent off and gets at most one yellow card.
- A goalkeeper who holds the ball for six seconds releases it automatically.
- Restarts have a time limit. The game takes the kick when the player waits too long.
- Added time is three to nine seconds of play per half. A shot on its way is always decided before the whistle.

## Difficulty

The level changes the machine's thinking time, the error of its kicks and touches, its running speed, its chances in duels,
and how fast and how far its keeper reaches (`shared/engine/ctx.ts`, `shared/engine/ai.ts`). Team-mates of a human always
play at the middle level.
`npm run sim` and `node test/human.ts` measure the effect of a change.

## Look and feel

Setting: a compact harbour ground at dusk. Water, moored boats and a low town skyline behind one end.
Strings of warm paper lanterns hang over the stands and are the main visual signature.

- World palette: ink blue-green sky, warm amber light, deep green turf with subtle mowing bands.
- Characters: stylised low-poly athletes with readable silhouettes. No likeness of any real person.
- Interface: matchday ticket stubs and lantern shapes. Paper tone panels, ink text, one amber accent.
- HUD layout: score and clock hang from the top centre like a lantern tag. The active player tag sits bottom left with
  stamina. The harbour-chart radar sits bottom right. Kick power is a ring around the active player's feet, plus a thin
  arc on the player tag.
- Sound: synthesised in the browser. No samples, no songs, no commentary.

Avoid: any real club, league, federation, sponsor, stadium, footballer or commercial game brand, and any screen that
copies another football game's layout, art or wording.
