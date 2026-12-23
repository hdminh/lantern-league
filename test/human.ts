/** Scripted key-pressing player against each AI level. Usage: node test/human.ts [matches] [level] */
import { Key } from '../shared/types.ts';
import type { Difficulty, GameState, MatchConfig } from '../shared/types.ts';
import { HX } from '../shared/constants.ts';
import { createState, step } from '../shared/engine/index.ts';
import { TEAMS } from '../shared/teams.ts';

const dirBits = (x: number, z: number): number =>
  (x > 0.38 ? Key.Right : x < -0.38 ? Key.Left : 0) | (z > 0.38 ? Key.Down : z < -0.38 ? Key.Up : 0);

/** The team-mate an average player would spot: open lane, some space, not too far. */
function openMate(s: GameState, id: number): { x: number; z: number; d: number } | null {
  const p = s.players[id];
  let best: { x: number; z: number; d: number } | null = null;
  let v = 0.4;
  for (const m of s.players.slice(1, 11)) {
    if (m.id === id || m.off) continue;
    const dx = m.x - p.x;
    const dz = m.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 5 || d > 30) continue;
    let lane = 9;
    for (const o of s.players.slice(11)) {
      const t = Math.max(0.12, Math.min(1, ((o.x - p.x) * dx + (o.z - p.z) * dz) / (d * d)));
      lane = Math.min(lane, Math.hypot(p.x + dx * t - o.x, p.z + dz * t - o.z));
    }
    const w = Math.min(lane, 5) * 0.4 + (dx * s.attack[0]) * 0.03 - d * 0.02;
    if (w > v) {
      v = w;
      best = { x: dx / d, z: dz / d, d };
    }
  }
  return best;
}

/** Reacts every 12 ticks, like a person: runs at goal, passes under pressure, holds D to defend. */
export function makePlayer(): (s: GameState) => number {
  let mask = 0;
  let hold = 0;
  let key = 0;
  return (s) => {
    const m = s.sides[0];
    const p = s.players[m.active];
    const b = s.ball;
    if (hold > 0) {
      hold--;
      return mask | key;
    }
    if (key) {
      key = 0;
      return mask;
    }
    if (s.tick % 12 !== 0) return mask;
    const g = s.attack[0] * HX;
    const near = Math.min(...s.players.slice(11).filter((o) => !o.off).map((o) => Math.hypot(o.x - p.x, o.z - p.z)));
    const l = Math.hypot(g - p.x, p.z) || 1;
    if (s.phase !== 'play') {
      if (s.taker === m.active && s.phaseT > 2) {
        mask = dirBits((g - p.x) / l, -p.z / l);
        key = s.phase === 'penalty' ? Key.Shoot : s.phase === 'corner' ? Key.Long : Key.Pass;
        hold = 14;
      } else mask = 0;
      return mask;
    }
    if (b.owner === m.active && p.slot === 0) {
      const to = openMate(s, m.active);
      mask = to ? dirBits(to.x, to.z) : 0;
      key = to ? Key.Pass : Key.Long;
      hold = 12;
    } else if (b.owner === m.active) {
      mask = dirBits((g - p.x) / l, (-p.z * 0.6) / l) | (near > 4 ? Key.Sprint : 0);
      if (l < 21) {
        key = Key.Shoot;
        hold = 16;
        mask = dirBits((g - p.x) / l, 0) | (s.tick % 24 ? Key.Up : Key.Down);
      } else if (near < 4 && b.kickT > 0.3) {
        const to = openMate(s, m.active);
        if (to) {
          mask = dirBits(to.x, to.z);
          key = Key.Pass;
          hold = Math.round(3 + to.d * 0.8);
        }
      }
    } else if (b.owner >= 11) {
      const d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d > 14 && s.tick % 48 === 0) {
        key = Key.Pass;
        hold = 1;
        mask = 0;
      } else mask = Key.Shoot | (d > 5 ? Key.Sprint : 0) | (s.tick % 5 === 0 ? Key.ModQ : 0);
      if (d < 1.5 && s.tick % 36 === 0) {
        key = Key.Tackle;
        hold = 1;
      }
    } else mask = 0;
    return mask;
  };
}

if (process.argv[1].endsWith("human.ts")) main();

function main(): void {
const n = Number(process.argv[2] ?? 6);
for (const difficulty of (process.argv[3] ? [Number(process.argv[3])] : [0, 1, 2]) as Difficulty[]) {
  const sum = { gf: 0, ga: 0, sf: 0, sa: 0, w: 0, d: 0, l: 0, pos: 0, pd: 0, p: 0, idle: 0 };
  for (let g = 0; g < n; g++) {
    const cfg: MatchConfig = { seed: g * 31 + 7, halfSeconds: 240, teams: [TEAMS[g % 8].id, TEAMS[(g + 5) % 8].id], kits: [0, 1], control: ['human', 'ai'], difficulty, autoSwitch: [true, true] };
    const s = createState(cfg);
    const play = makePlayer();
    while (s.phase !== 'fulltime') step(cfg, s, [play(s), 0]);
    const [a, b] = s.score;
    sum.gf += a; sum.ga += b; sum.sf += s.stats[0].shots; sum.sa += s.stats[1].shots;
    sum.w += +(a > b); sum.d += +(a === b); sum.l += +(a < b);
    sum.pos += s.stats[0].possessionTicks / (s.stats[0].possessionTicks + s.stats[1].possessionTicks);
    sum.p += s.stats[0].passes; sum.pd += s.stats[0].passesDone;
    const i = createState({ ...cfg, halfSeconds: 120 });
    while (i.phase !== 'fulltime') step({ ...cfg, halfSeconds: 120 }, i, [0, 0]);
    sum.idle += i.score[1] - i.score[0];
  }
  console.log(`level ${difficulty}: W${sum.w} D${sum.d} L${sum.l}  goals ${(sum.gf / n).toFixed(1)}-${(sum.ga / n).toFixed(1)}  shots ${(sum.sf / n).toFixed(1)}-${(sum.sa / n).toFixed(1)}  possession ${((sum.pos / n) * 100).toFixed(0)}%  passes ${(sum.pd / sum.p * 100).toFixed(0)}%  no-input deficit per half-length match ${(sum.idle / n).toFixed(1)}`);
}
}
