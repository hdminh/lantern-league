# Lantern League

An original 11v11 football game for the browser. Play against the AI at three levels, or against a friend with a room code.
The game, clubs, players, stadium and sound are invented. It is not connected to any real club, league or other game.

**[Play in the browser](https://hdminh.github.io/lantern-league/)**, against the AI or online against a friend. The page
comes from GitHub Pages and the matches run on a small server on Render's free plan, which may need a minute to wake up.

## Play on your computer

You need Node 23.6 or newer.

```bash
npm install
npm run play
```

Open http://localhost:8787.

## Play with a friend on the same Wi-Fi

1. One computer runs `npm run play`. The server prints its network address, for example `http://192.168.1.20:8787`.
2. On that computer choose **Play a friend**, then **Create a room**.
3. Send the invite link or the five-character code to your friend. The friend opens the link in a browser. If the link
   does not open, the room screen offers the computer's other addresses.
4. Both press **Ready**.

If the page does not load on the other computer, allow incoming connections for Node in the firewall. Some office, school
and guest networks block traffic between devices.

A player who loses the connection has 20 seconds to come back, and 40 seconds in total per match. After that the other
player wins. A player who waits alone in a room has 10 seconds. Reloading the page returns to the match.

## Run it on a public host

Playing over the internet needs the server on a public host. It is one Node process that serves the page and the
WebSocket on the same port. Run `npm run build` once, then `npm start`.

| Variable | Meaning |
|---|---|
| `PORT` | Port to listen on. Default 8787. |
| `PUBLIC=1` | Never tell a page the addresses of this computer on its own network. |
| `TRUST_PROXY=1` | How many proxies every player comes through. The player's address is that far from the end of `X-Forwarded-For`. Needed behind a proxy or on a hosting platform, because sockets, waiting rooms and wrong codes are limited per address. The first connection logs what the header looks like, without addresses. Leave it off without a proxy. |
| `ALLOWED_ORIGINS` | Comma-separated origins, such as `https://play.example.com`, that may connect. Only needed when a proxy changes the `Host` header or the page comes from another address. |

`render.yaml` describes such a host on [Render](https://render.com)'s free plan. That server sleeps after 15 minutes
without players and needs about a minute to wake up. The page wakes it early and keeps trying until it answers.

The page can also live on a plain file host. Build it with `VITE_SERVER_URL=wss://your-server/ws` to use a server
elsewhere (and add the page to `ALLOWED_ORIGINS` there), or with `VITE_SERVER_URL=none` for play against the AI only.
Pushing to `main` publishes the second kind on GitHub Pages, see `.github/workflows/pages.yml`.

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

Combos: Q+W lofted through ball, Z+D finesse shot, Q+D chip, Z+W one-two. Esc opens the menu.
Hold a kick key for more power and release it to kick.

Skill moves depend on the direction and on your speed:

| Keys | Standing or slow | Running |
|---|---|---|
| Shift + forward | Stepovers | Stepovers, at a sprint knock it past |
| Shift + diagonal | Body feint | Body feint |
| Shift + sideways | Foot to foot | Roulette |
| Shift + back | Drag back | Cruyff turn |
| Shift + Z + arrow, not back | Elastico | Elastico |
| Shift + Q + arrow, forward or diagonal | Rainbow flick | Rainbow flick |
| Hold D, press S | Fake shot | Fake shot |

Directions count from where the player faces. For sideways and back, let go of the old arrow and press Shift with the new
one at once. The player slows down quickly, and then he does the slow move. Hold Z or Q before the rest. After a fake shot
he leaves along the arrows.

Press an arrow as the ball arrives to take it that way with the first touch, with E at a sprint. Hold C to stop it dead.

Control jumps to the receiver when you pass. S switches to the best-placed defender, and a small ring marks who is next.
Automatic switching can be turned off in Settings.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Client with hot reload on http://localhost:5173. Run `npm start` next to it for online play. |
| `npm test` | All tests |
| `npm run typecheck` | Type check |
| `npm run sim` | Simulates AI matches and prints average statistics |
| `node test/human.ts` | Plays a simple scripted keyboard player against each level |
| `node test/bot.ts CODE` | A scripted opponent that joins a room |
| `node test/relay.ts 8790 8787 50 15` | A proxy that adds 50 ms each way, plus or minus 15 ms |

- `shared/engine` is the match simulation. It runs at 60 Hz, is deterministic, and is the same code on the server and in the browser.
- `server` owns online matches. Clients send only their pressed keys and predict their own side.
- `client` holds rendering, interface, input and sound.
- `docs/DESIGN.md` describes scope, rules, controls and the visual direction. `docs/PHYSICS.md` describes how ball and players move.
- `npm run build` also writes `licenses.txt` with the licences of the bundled libraries and fonts. Settings links to it.
