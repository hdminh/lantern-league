import { describe, expect, it } from 'vitest';
import { TEAMS, getTeam, isTeamId, pickKits } from '../shared/teams.ts';
import type { Kit, PlayerInfo, PlayerRatings } from '../shared/types.ts';

const HEX = /^#[0-9a-f]{6}$/;
const OUTFIELD_KEYS = ['pace', 'shooting', 'passing', 'dribbling', 'defending', 'physical'] as const;
const LINE_ORDER = ['GK', 'DF', 'MF', 'FW'];

const everyPlayer = TEAMS.flatMap((team) => team.players);
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
const quality = (p: PlayerInfo) => mean(OUTFIELD_KEYS.map((key) => p.ratings[key]));

/* Colour maths is written out again here, so a mistake in teams.ts cannot hide itself. */

type Rgb = number[];

/** Linear-light channels, 0..1. */
function linear(hex: string): Rgb {
  return [1, 3, 5].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function lab([r, g, b]: Rgb): Rgb {
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = f(luminance([r, g, b]));
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function distance(a: Rgb, b: Rgb): number {
  const [p, q] = [lab(a), lab(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** CIEDE2000. Plain Lab distance overrates saturated blues, so two dark blues can pass it and still look alike. */
function perceived(a: Rgb, b: Rgb): number {
  const rad = Math.PI / 180;
  const [[l1, a1, b1], [l2, a2, b2]] = [lab(a), lab(b)];
  const pull = (c: number) => Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7));
  const g = 1.5 - 0.5 * pull((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2);
  const [c1, c2] = [Math.hypot(a1 * g, b1), Math.hypot(a2 * g, b2)];
  const hue = (x: number, y: number) => (x === 0 && y === 0 ? 0 : (Math.atan2(y, x) / rad + 360) % 360);
  const [h1, h2] = [hue(a1 * g, b1), hue(a2 * g, b2)];
  const grey = c1 * c2 === 0;
  const turn = grey ? 0 : ((h2 - h1 + 540) % 360) - 180;
  const h = grey ? h1 + h2 : (h1 + turn / 2 + 360) % 360;
  const l = (l1 + l2) / 2;
  const c = (c1 + c2) / 2;
  const t =
    1 - 0.17 * Math.cos((h - 30) * rad) + 0.24 * Math.cos(2 * h * rad) +
    0.32 * Math.cos((3 * h + 6) * rad) - 0.2 * Math.cos((4 * h - 63) * rad);
  const dl = (l2 - l1) / (1 + (0.015 * (l - 50) ** 2) / Math.sqrt(20 + (l - 50) ** 2));
  const dc = (c2 - c1) / (1 + 0.045 * c);
  const dh = (2 * Math.sqrt(c1 * c2) * Math.sin((turn / 2) * rad)) / (1 + 0.015 * c * t);
  const twist = -Math.sin(60 * Math.exp(-(((h - 275) / 25) ** 2)) * rad) * 2 * pull(c);
  return Math.sqrt(dl ** 2 + dc ** 2 + dh ** 2 + twist * dc * dh);
}

/** Base colour as the radar shows it, then the shirt blurred by distance. */
function looks(kit: Kit): Rgb[] {
  const share = { plain: 0, stripes: 0.5, hoops: 0.5, halves: 0.5, sash: 0.2, chevron: 0.2 }[kit.pattern];
  const base = linear(kit.shirt);
  const accent = linear(kit.accent);
  return [base, base.map((v, i) => v * (1 - share) + accent[i] * share)];
}

function kitDistance(a: Kit, b: Kit): number {
  const [x, y] = [looks(a), looks(b)];
  return Math.min(distance(x[0], y[0]), distance(x[1], y[1]));
}

function kitPerceived(a: Kit, b: Kit): number {
  const [x, y] = [looks(a), looks(b)];
  return Math.min(perceived(x[0], y[0]), perceived(x[1], y[1]));
}

/** Dark and light mowing bands of a deep green pitch. The renderer owns the exact values. */
const TURF = ['#1f5130', '#2f6b3a', '#3a7a42'].map(linear);
const turfDistance = (kit: Kit) => Math.min(...looks(kit).flatMap((shirt) => TURF.map((turf) => distance(shirt, turf))));

const pairs = TEAMS.flatMap((home) => TEAMS.map((away) => [home, away] as const));

describe('clubs', () => {
  it('has eight clubs with eleven players and eleven slots each', () => {
    expect(TEAMS).toHaveLength(8);
    for (const team of TEAMS) {
      expect(team.players).toHaveLength(11);
      expect(team.formation.slots).toHaveLength(11);
      expect(team.kits).toHaveLength(2);
    }
  });

  it('has unique ids, names, shorts and taglines', () => {
    for (const key of ['id', 'name', 'short', 'tagline'] as const) {
      expect(new Set(TEAMS.map((team) => team[key])).size, key).toBe(8);
    }
    for (const team of TEAMS) {
      expect(team.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(team.short).toMatch(/^[A-Z]{3}$/);
      expect(team.tagline).not.toContain('\n');
    }
  });

  it('uses valid hex colours everywhere', () => {
    for (const team of TEAMS) {
      const kits = [...team.kits, team.keeperKit].flatMap((k) => [k.shirt, k.accent, k.shorts, k.socks, k.text]);
      const bodies = team.players.flatMap((p) => [p.look.skin, p.look.hair, p.look.boots]);
      for (const colour of [...team.colors, ...kits, ...bodies]) expect(colour, team.id).toMatch(HEX);
    }
  });

  it('is plain JSON data', () => {
    expect(JSON.parse(JSON.stringify(TEAMS))).toEqual(TEAMS);
  });
});

describe('players', () => {
  it('has unique names in the league and unique numbers in each club', () => {
    expect(new Set(everyPlayer.map((p) => p.name)).size).toBe(88);
    expect(new Set(everyPlayer.map((p) => p.name.split(' ').at(-1))).size).toBe(88);
    for (const p of everyPlayer) expect(p.name.length, p.name).toBeLessThanOrEqual(18);
    for (const team of TEAMS) {
      expect(new Set(team.players.map((p) => p.number)).size, team.id).toBe(11);
      for (const p of team.players) {
        expect(Number.isInteger(p.number)).toBe(true);
        expect(p.number).toBeGreaterThanOrEqual(1);
        expect(p.number).toBeLessThanOrEqual(99);
      }
    }
  });

  it('keeps whole-number ratings between 40 and 99, with keeping above 60 only for keepers', () => {
    for (const p of everyPlayer) {
      for (const [key, value] of Object.entries(p.ratings)) {
        expect(Number.isInteger(value), `${p.name} ${key}`).toBe(true);
        expect(value, `${p.name} ${key}`).toBeGreaterThanOrEqual(40);
        expect(value, `${p.name} ${key}`).toBeLessThanOrEqual(99);
      }
      if (p.role === 'GK') expect(p.ratings.keeping, p.name).toBeGreaterThan(70);
      else expect(p.ratings.keeping, p.name).toBeLessThanOrEqual(60);
    }
  });

  it('suits ratings to the role', () => {
    const roleMean = (role: string, key: keyof PlayerRatings) =>
      mean(everyPlayer.filter((p) => p.role === role).map((p) => p.ratings[key]));
    expect(roleMean('DF', 'defending')).toBeGreaterThan(roleMean('MF', 'defending') + 5);
    expect(roleMean('MF', 'defending')).toBeGreaterThan(roleMean('FW', 'defending') + 5);
    expect(roleMean('FW', 'shooting')).toBeGreaterThan(roleMean('MF', 'shooting') + 5);
    expect(roleMean('MF', 'passing')).toBeGreaterThan(roleMean('FW', 'passing') + 5);
  });

  it('varies looks inside every squad and keeps heights in metres', () => {
    for (const team of TEAMS) {
      const distinct = (key: keyof PlayerInfo['look']) => new Set(team.players.map((p) => p.look[key])).size;
      expect(distinct('skin'), team.id).toBeGreaterThanOrEqual(5);
      expect(distinct('hair'), team.id).toBeGreaterThanOrEqual(3);
      expect(distinct('hairStyle'), team.id).toBeGreaterThanOrEqual(4);
      expect(distinct('height'), team.id).toBeGreaterThanOrEqual(6);
      for (const p of team.players) {
        expect(p.look.height).toBeGreaterThanOrEqual(1.62);
        expect(p.look.height).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe('fairness', () => {
  it('keeps mean outfield quality within two points across clubs', () => {
    const means = TEAMS.map((team) => mean(team.players.slice(1).map(quality)));
    expect(spread(means)).toBeLessThanOrEqual(2);
  });

  it('keeps keepers within three points of each other', () => {
    expect(spread(TEAMS.map((team) => team.players[0].ratings.keeping))).toBeLessThanOrEqual(3);
  });

  it('still gives clubs different styles', () => {
    for (const key of ['pace', 'passing', 'defending', 'physical'] as const) {
      const means = TEAMS.map((team) => mean(team.players.slice(1).map((p) => p.ratings[key])));
      expect(spread(means), key).toBeGreaterThan(5);
    }
  });
});

describe('formations', () => {
  it('uses at least four different shapes', () => {
    expect(new Set(TEAMS.map((team) => team.formation.name)).size).toBeGreaterThanOrEqual(4);
  });

  it('orders players keeper, defenders, midfielders, forwards and matches the formation name', () => {
    for (const { id, formation, players } of TEAMS) {
      const order = players.map((p) => LINE_ORDER.indexOf(p.role));
      expect(order, id).toEqual([...order].sort((a, b) => a - b));
      const lines = formation.name.split('-').map(Number);
      const count = (role: string) => players.filter((p) => p.role === role).length;
      expect([count('GK'), count('DF'), count('MF'), count('FW')], id).toEqual([
        1, lines[0], mean(lines.slice(1, -1)) * (lines.length - 2), lines.at(-1),
      ]);
    }
  });

  it('gives every slot a position label that fits its line', () => {
    const labels = { GK: /^GK$/, DF: /^(LB|CB|RB)$/, MF: /^(CDM|CM|CAM|LM|RM)$/, FW: /^(LW|RW|ST)$/ };
    for (const { id, formation, players } of TEAMS) {
      // Wing-backs belong to the defence in a back five and to the midfield in a back three.
      const wingBackRole = formation.name.startsWith('5') ? 'DF' : 'MF';
      for (const p of players) {
        if (/^[LR]WB$/.test(p.pos)) expect(p.role, `${id} ${p.name}`).toBe(wingBackRole);
        else expect(p.pos, `${id} ${p.name}`).toMatch(labels[p.role]);
      }
    }
  });

  it('keeps each line inside its band of the pitch', () => {
    const bands = { GK: [-0.97, -0.93], DF: [-0.7, -0.52], MF: [-0.24, 0.12], FW: [0.33, 0.52] };
    for (const { id, formation, players } of TEAMS) {
      players.forEach((p, i) => {
        const { x, z } = formation.slots[i];
        expect(x, `${id} ${p.pos}`).toBeGreaterThanOrEqual(bands[p.role][0]);
        expect(x, `${id} ${p.pos}`).toBeLessThanOrEqual(bands[p.role][1]);
        expect(Math.abs(z), `${id} ${p.pos}`).toBeLessThanOrEqual(0.85);
      });
    }
  });

  it('puts left-sided positions on negative z and right-sided ones on positive z', () => {
    for (const { id, formation, players } of TEAMS) {
      players.forEach((p, i) => {
        const { z } = formation.slots[i];
        if (/^L/.test(p.pos)) expect(z, `${id} ${p.pos}`).toBeLessThan(-0.5);
        if (/^R/.test(p.pos)) expect(z, `${id} ${p.pos}`).toBeGreaterThan(0.5);
      });
    }
  });

  it('leaves room between any two slots', () => {
    for (const { id, formation } of TEAMS) {
      formation.slots.forEach((a, i) => {
        for (const b of formation.slots.slice(i + 1)) {
          expect(Math.hypot((a.x - b.x) * 52.5, (a.z - b.z) * 34), id).toBeGreaterThan(8);
        }
      });
    }
  });
});

describe('lookup', () => {
  it('finds every club and falls back to the first for an unknown id', () => {
    for (const team of TEAMS) {
      expect(getTeam(team.id)).toBe(team);
      expect(isTeamId(team.id)).toBe(true);
    }
    for (const id of ['', 'nobody', 'constructor', '__proto__', TEAMS[0].name]) {
      expect(getTeam(id)).toBe(TEAMS[0]);
      expect(isTeamId(id)).toBe(false);
    }
  });
});

describe('kits', () => {
  it('measures perceived difference as published', () => {
    // A black and white pair is 100 apart by definition, and a colour is 0 from itself.
    expect(perceived(linear('#000000'), linear('#ffffff'))).toBeCloseTo(100, 0);
    expect(perceived(linear('#2f4fd0'), linear('#2f4fd0'))).toBeCloseTo(0, 6);
  });

  it('keeps the home side in kit 0', () => {
    for (const [home, away] of pairs) expect(pickKits(home.id, away.id)[0]).toBe(0);
  });

  it('uses the away kit 0 when it is clear, and the clash kit when it is not', () => {
    for (const [home, away] of pairs) {
      const gap = kitPerceived(home.kits[0], away.kits[0]);
      const chosen = pickKits(home.id, away.id)[1];
      if (gap > 26) expect(chosen, `${home.id} v ${away.id}`).toBe(0);
      if (gap < 24) expect(chosen, `${home.id} v ${away.id}`).toBe(1);
    }
  });

  it('separates two sides that chose the same club', () => {
    for (const team of TEAMS) expect(pickKits(team.id, team.id)).toEqual([0, 1]);
  });

  it('handles unknown ids like the fallback club', () => {
    expect(pickKits('nobody', 'nobody')).toEqual([0, 1]);
    expect(pickKits('nobody', TEAMS[2].id)).toEqual(pickKits(TEAMS[0].id, TEAMS[2].id));
  });

  it('keeps the two outfield shirts apart in every pairing', () => {
    for (const [home, away] of pairs) {
      const [h, a] = pickKits(home.id, away.id);
      const label = `${home.id} v ${away.id}`;
      expect(kitDistance(home.kits[h], away.kits[a]), label).toBeGreaterThan(38);
      expect(kitPerceived(home.kits[h], away.kits[a]), label).toBeGreaterThan(24);
    }
  });

  it('keeps both keepers apart from both outfield shirts in every pairing', () => {
    for (const [home, away] of pairs) {
      const [h, a] = pickKits(home.id, away.id);
      for (const keeper of [home.keeperKit, away.keeperKit]) {
        for (const shirt of [home.kits[h], away.kits[a]]) {
          const label = `${home.id} v ${away.id}, ${keeper.shirt}`;
          expect(kitDistance(keeper, shirt), label).toBeGreaterThan(38);
          expect(kitPerceived(keeper, shirt), label).toBeGreaterThan(24);
        }
      }
    }
  });

  it('keeps every shirt clear of the pitch', () => {
    for (const team of TEAMS) {
      for (const kit of [...team.kits, team.keeperKit]) {
        expect(turfDistance(kit), `${team.id} ${kit.shirt}`).toBeGreaterThan(30);
      }
    }
  });

  it('keeps shirt numbers legible', () => {
    for (const team of TEAMS) {
      for (const kit of [...team.kits, team.keeperKit]) {
        for (const shirt of looks(kit)) {
          expect(contrast(shirt, linear(kit.text)), `${team.id} ${kit.shirt}`).toBeGreaterThan(4);
        }
      }
    }
  });
});
