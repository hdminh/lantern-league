import type { Difficulty } from '../../../shared/types.ts';
import type { Settings } from '../contracts.ts';
import { cleanName } from './format.ts';

const SETTINGS_KEY = 'lantern.settings';
const PICKS_KEY = 'lantern.picks';

export const DEFAULT_SETTINGS: Settings = {
  playerName: 'Player',
  autoSwitch: true,
  volume: 0.7,
  quality: 'high',
  camera: 'broadcast',
};

/** Last clubs and difficulty, so a rematch from the menu takes one key. */
export interface Picks {
  team: string;
  opponent: string;
  difficulty: Difficulty;
}

/** Picks of this visit. They hold even when storage is blocked. */
let latestPicks: Picks | null = null;

function read(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {}; // storage blocked or damaged: fall back to defaults
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full disk. The choice still holds for this visit.
  }
}

function oneOf<T extends string>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

export function loadSettings(): Settings {
  const raw = read(SETTINGS_KEY);
  const d = DEFAULT_SETTINGS;
  const volume = typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? raw.volume : d.volume;
  return {
    playerName: (typeof raw.playerName === 'string' && cleanName(raw.playerName)) || d.playerName,
    autoSwitch: typeof raw.autoSwitch === 'boolean' ? raw.autoSwitch : d.autoSwitch,
    volume: Math.min(1, Math.max(0, volume)),
    quality: oneOf(raw.quality, ['low', 'high'], d.quality),
    camera: oneOf(raw.camera, ['broadcast', 'close', 'high'], d.camera),
  };
}

export function saveSettings(settings: Settings): void {
  write(SETTINGS_KEY, settings);
}

export function loadPicks(ids: string[]): Picks {
  const raw = latestPicks ?? read(PICKS_KEY);
  const team = oneOf(raw.team, ids, ids[0]);
  const rivals = ids.filter((id) => id !== team);
  return {
    team,
    opponent: oneOf(raw.opponent, rivals, rivals[0]),
    difficulty: raw.difficulty === 0 || raw.difficulty === 2 ? raw.difficulty : 1,
  };
}

export function savePicks(picks: Picks): void {
  latestPicks = { ...picks };
  write(PICKS_KEY, picks);
}
