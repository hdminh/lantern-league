import type { GameState, Phase, Side } from '../../../shared/types.ts';

export interface PromptKey {
  key: string;
  label: string;
}

export interface Prompt {
  title: string;
  keys: PromptKey[];
}

const NAMES: Partial<Record<Phase, string>> = {
  kickoff: 'Kick-off',
  throwin: 'Throw-in',
  corner: 'Corner',
  goalkick: 'Goal kick',
  freekick: 'Free kick',
  penalty: 'Penalty',
};

const MINE: Partial<Record<Phase, PromptKey[]>> = {
  kickoff: [{ key: 'S', label: 'pass' }],
  throwin: [
    { key: 'S', label: 'short' },
    { key: 'A', label: 'long' },
  ],
  corner: [
    { key: 'A', label: 'cross' },
    { key: 'S', label: 'short' },
  ],
  goalkick: [
    { key: 'A', label: 'long' },
    { key: 'S', label: 'short' },
  ],
  freekick: [
    { key: 'D', label: 'shoot' },
    { key: 'A', label: 'cross' },
    { key: 'S', label: 'short' },
  ],
  penalty: [
    { key: 'Arrows', label: 'aim' },
    { key: 'D', label: 'shoot' },
  ],
};

/** Restart help for the player on mySide, or null while the ball is in play. */
export function restartPrompt(state: GameState, mySide: Side | -1, teamName: string): Prompt | null {
  const name = NAMES[state.phase];
  if (!name) return null;
  if (state.restartSide === mySide) return { title: name, keys: MINE[state.phase] ?? [] };
  if (state.phase === 'penalty' && mySide !== -1) {
    return { title: 'Penalty against you', keys: [{ key: 'Arrows', label: 'hold to dive' }] };
  }
  return { title: `${name} to ${teamName}`, keys: [] };
}
